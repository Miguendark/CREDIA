-- NEXA — Migración 0016: cancelación con motivo, gastos con comprobante e
-- historial con antes/después.
--
-- ADITIVA en estructura (columnas, funciones, bucket). Cambia datos solo en
-- la sección 6 (préstamos ya cancelados) y guarda copia de todo lo que toca
-- en migration_backup.m0016 para que 0016_down.sql lo deje como estaba.
--
-- 1) audit_logs.old_data / new_data: antes y después de cada acción sensible.
-- 2) loans: cancel_reason (reembolso | incobrable), cancel_note,
--    cancelled_at, cancelled_by, refund_amount, refund_transaction_id.
-- 3) cancel_loan (admin/supervisor) y uncancel_loan (solo admin):
--      reembolso  → movimiento de Capital 'ajuste' "Reembolso préstamo PR-X"
--                   por el monto que volvió a caja. El desembolso original
--                   no se toca. No es pérdida.
--      incobrable → clasificación 'incobrable' en loan_writeoffs (pérdida,
--                   como funciona hoy). No entra dinero.
--    Deshacer ("Quitar"): borra el movimiento de reembolso, quita la
--    clasificación incobrable y el préstamo vuelve a activo (o pagado).
-- 4) Gastos: expenses.receipt_path (foto del recibo en el bucket privado
--    expense-receipts) y expenses.source_transaction_id (gasto que viene de
--    convertir un Retiro: el dinero ya salió de Capital con el retiro, así
--    que "Caja después de gastos" no lo vuelve a restar; la ganancia neta sí
--    lo resta, como cualquier gasto).
-- 5) Lecturas de Finanzas actualizadas: finance_loans (fecha de cancelación
--    desde loans.cancelled_at), finance_cancelled_loans (+ motivo y
--    reembolso), finance_expenses (+ recibo y origen), finance_expenses_total
--    (sin los gastos convertidos de un retiro).
-- 6) Datos: los cancelados que hoy están clasificados como "error" pasan a
--    Reembolso con su movimiento (capital desembolsado − capital cobrado);
--    los clasificados "incobrable" pasan a motivo Incobrable. En producción
--    se reemplaza el aporte manual de RD$15,000 del 2026-11-21 que ya
--    reversaba esos desembolsos (si no, contaría doble).
--
-- Reversa: 0016_down.sql.

begin;

-- =========================================================================
-- Respaldo interno de la migración (no expuesto por la API)
-- =========================================================================
create schema if not exists migration_backup;
revoke all on schema migration_backup from public, anon, authenticated;

create table migration_backup.m0016 (
  id bigserial primary key,
  kind text not null,          -- capital_tx_created | capital_tx_deleted | writeoff_voided | loan_updated
  ref_id uuid not null,
  data jsonb,
  created_at timestamptz not null default now()
);

-- =========================================================================
-- 1) Historial con antes/después
-- =========================================================================
alter table public.audit_logs
  add column old_data jsonb,
  add column new_data jsonb;

comment on column public.audit_logs.old_data is 'Estado antes de la acción (acciones sensibles).';
comment on column public.audit_logs.new_data is 'Estado después de la acción (acciones sensibles).';

-- =========================================================================
-- 2) Motivo de cancelación
-- =========================================================================
create type public.loan_cancel_reason as enum ('reembolso', 'incobrable');

alter table public.loans
  add column cancel_reason public.loan_cancel_reason,
  add column cancel_note text,
  add column cancelled_at timestamptz,
  add column cancelled_by uuid references public.users (id),
  add column refund_amount numeric(14, 2) check (refund_amount is null or refund_amount >= 0),
  add column refund_transaction_id uuid references public.capital_transactions (id) on delete set null;

comment on column public.loans.cancel_reason is 'reembolso: el dinero volvió (o nunca salió) de caja; incobrable: pérdida. NULL en cancelados antiguos sin clasificar.';
comment on column public.loans.refund_amount is 'Monto que volvió a caja (solo reembolso).';

-- =========================================================================
-- 3) cancel_loan / uncancel_loan
-- =========================================================================
create or replace function public.loan_audit_snapshot(p_loan public.loans)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'status', p_loan.status,
    'cancel_reason', p_loan.cancel_reason,
    'cancel_note', p_loan.cancel_note,
    'cancelled_at', p_loan.cancelled_at,
    'refund_amount', p_loan.refund_amount,
    'refund_transaction_id', p_loan.refund_transaction_id,
    'outstanding_principal', p_loan.outstanding_principal,
    'outstanding_interest', p_loan.outstanding_interest,
    'next_payment_date', p_loan.next_payment_date
  );
$$;

create or replace function public.cancel_loan(
  p_loan_id uuid,
  p_reason public.loan_cancel_reason,
  p_note text,
  p_refund_amount numeric
)
returns public.loans
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_loan public.loans;
  v_new public.loans;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_principal_paid numeric;
  v_interest_paid numeric;
  v_unrecovered numeric;
  v_refund numeric;
  v_tx public.capital_transactions;
begin
  if coalesce(public.current_user_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Solo un admin o supervisor puede cancelar préstamos';
  end if;
  if p_reason is null then
    raise exception 'Elige el motivo: Reembolso o Incobrable';
  end if;
  if v_note is null or length(v_note) < 3 then
    raise exception 'Escribe una nota explicando la cancelación';
  end if;
  if length(v_note) > 255 then
    raise exception 'La nota no puede pasar de 255 caracteres';
  end if;

  select * into v_loan from public.loans where id = p_loan_id for update;
  if not found then
    raise exception 'El préstamo no existe';
  end if;
  if v_loan.status <> 'activo' then
    raise exception 'Solo se puede cancelar un préstamo activo (estado: %)', v_loan.status;
  end if;

  select coalesce(sum(principal_applied), 0), coalesce(sum(interest_applied), 0)
    into v_principal_paid, v_interest_paid
    from public.payments where loan_id = p_loan_id;
  v_unrecovered := greatest(v_loan.principal_amount - v_principal_paid, 0);

  if p_reason = 'reembolso' then
    v_refund := coalesce(p_refund_amount, v_unrecovered);
    if v_refund < 0 then
      raise exception 'El monto que volvió a caja no puede ser negativo';
    end if;
    if round(v_refund, 2) <> v_refund then
      raise exception 'El monto no puede tener más de 2 decimales';
    end if;
    if v_refund > v_unrecovered then
      raise exception 'El monto que volvió a caja (RD$%) no puede pasar del capital no recuperado (RD$%)',
        v_refund, v_unrecovered;
    end if;
    if v_refund > 0 then
      insert into public.capital_transactions (type, amount, description, reference_id, transaction_date, created_by)
      values ('ajuste', v_refund, 'Reembolso préstamo ' || v_loan.loan_number, v_loan.id, public.today_rd(), auth.uid())
      returning * into v_tx;
    end if;
  else
    -- Incobrable: pérdida, como clasify_loan. Si ya estaba marcado
    -- incobrable mientras estaba activo, se reutiliza esa clasificación.
    if not exists (
      select 1 from public.loan_writeoffs w where w.loan_id = p_loan_id and w.voided_at is null
    ) then
      insert into public.loan_writeoffs (loan_id, kind, writeoff_date, reason, capital_lost, interest_lost, created_by)
      values (p_loan_id, 'incobrable', public.today_rd(), v_note, v_unrecovered,
        greatest(v_loan.total_interest - v_interest_paid, 0), auth.uid());
    end if;
  end if;

  update public.loans set
    status = 'cancelado',
    cancel_reason = p_reason,
    cancel_note = v_note,
    cancelled_at = now(),
    cancelled_by = auth.uid(),
    refund_amount = case when p_reason = 'reembolso' then v_refund end,
    refund_transaction_id = v_tx.id
  where id = p_loan_id
  returning * into v_new;

  insert into public.audit_logs (user_id, action, entity, entity_id, description, old_data, new_data)
  values (auth.uid(), 'cancelar_prestamo', 'loans', p_loan_id,
    'Préstamo ' || v_loan.loan_number || ' cancelado (' || p_reason || '): ' || v_note
      || case when v_refund > 0 then '. Volvieron a caja RD$' || v_refund else '' end,
    public.loan_audit_snapshot(v_loan), public.loan_audit_snapshot(v_new));

  return v_new;
end;
$$;

create or replace function public.uncancel_loan(p_loan_id uuid, p_note text)
returns public.loans
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_loan public.loans;
  v_new public.loans;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_tx public.capital_transactions;
begin
  if coalesce(public.current_user_role()::text, '') <> 'admin' then
    raise exception 'Solo un admin puede deshacer una cancelación';
  end if;
  if v_note is null or length(v_note) < 3 then
    raise exception 'Escribe el motivo';
  end if;

  select * into v_loan from public.loans where id = p_loan_id for update;
  if not found then
    raise exception 'El préstamo no existe';
  end if;
  if v_loan.status <> 'cancelado' then
    raise exception 'El préstamo % no está cancelado', v_loan.loan_number;
  end if;

  if v_loan.refund_transaction_id is not null then
    select * into v_tx from public.capital_transactions where id = v_loan.refund_transaction_id;
  end if;

  if v_loan.cancel_reason = 'incobrable' then
    update public.loan_writeoffs
      set voided_at = now(), voided_by = auth.uid(), void_reason = 'Se deshizo la cancelación: ' || v_note
      where loan_id = p_loan_id and voided_at is null and kind = 'incobrable';
  end if;

  update public.loans set
    status = case
      when exists (select 1 from public.installments i where i.loan_id = p_loan_id and i.status in ('pendiente', 'parcial', 'vencida'))
        then 'activo'::public.loan_status
      else 'pagado'::public.loan_status
    end,
    cancel_reason = null,
    cancel_note = null,
    cancelled_at = null,
    cancelled_by = null,
    refund_amount = null,
    refund_transaction_id = null
  where id = p_loan_id
  returning * into v_new;

  if v_tx.id is not null then
    delete from public.capital_transactions where id = v_tx.id;
  end if;

  insert into public.audit_logs (user_id, action, entity, entity_id, description, old_data, new_data)
  values (auth.uid(), 'deshacer_cancelacion', 'loans', p_loan_id,
    'Se deshizo la cancelación del préstamo ' || v_loan.loan_number || ': ' || v_note
      || case when v_tx.id is not null then '. Se borró el reembolso de RD$' || v_tx.amount else '' end,
    public.loan_audit_snapshot(v_loan) || jsonb_build_object('refund_transaction', to_jsonb(v_tx)),
    public.loan_audit_snapshot(v_new));

  return v_new;
end;
$$;

-- =========================================================================
-- 4) Gastos con comprobante y retiros convertidos en gasto
-- =========================================================================
alter table public.expenses
  add column receipt_path text,
  add column source_transaction_id uuid references public.capital_transactions (id) on delete restrict;

comment on column public.expenses.receipt_path is 'Ruta del recibo en el bucket privado expense-receipts.';
comment on column public.expenses.source_transaction_id is 'Retiro de Capital convertido en este gasto. El dinero ya salió con el retiro: no se vuelve a restar de la caja.';

create unique index expenses_one_active_per_source_idx
  on public.expenses (source_transaction_id)
  where source_transaction_id is not null and voided_at is null;

create or replace function public.convert_withdrawal_to_expense(
  p_transaction_id uuid,
  p_category public.expense_category,
  p_description text
)
returns public.expenses
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tx public.capital_transactions;
  v_expense public.expenses;
  v_description text := nullif(btrim(coalesce(p_description, '')), '');
begin
  if coalesce(public.current_user_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Solo un admin o supervisor puede convertir retiros en gastos';
  end if;
  if p_category is null then
    raise exception 'La categoría es obligatoria';
  end if;
  select * into v_tx from public.capital_transactions where id = p_transaction_id for update;
  if not found then
    raise exception 'El movimiento no existe';
  end if;
  if v_tx.type <> 'retiro' then
    raise exception 'Solo un retiro se puede convertir en gasto';
  end if;
  if exists (
    select 1 from public.expenses e where e.source_transaction_id = p_transaction_id and e.voided_at is null
  ) then
    raise exception 'Este retiro ya está registrado como gasto';
  end if;

  -- Sin descripción: se usa la del retiro.
  v_description := coalesce(v_description, nullif(btrim(coalesce(v_tx.description, '')), ''));
  if p_category = 'otros' and v_description is null then
    raise exception 'Describe el gasto cuando la categoría es "Otros"';
  end if;
  if v_description is not null and length(v_description) > 255 then
    raise exception 'La descripción no puede pasar de 255 caracteres';
  end if;

  insert into public.expenses (expense_date, category, amount, description, created_by, source_transaction_id)
  values (v_tx.transaction_date, p_category, v_tx.amount, v_description, auth.uid(), v_tx.id)
  returning * into v_expense;

  insert into public.audit_logs (user_id, action, entity, entity_id, description, old_data, new_data)
  values (auth.uid(), 'convertir_retiro_en_gasto', 'expenses', v_expense.id,
    'Retiro de RD$' || v_tx.amount || ' del ' || v_tx.transaction_date || ' convertido en gasto ' || p_category,
    jsonb_build_object('capital_transaction', to_jsonb(v_tx)), to_jsonb(v_expense));

  return v_expense;
end;
$$;

create or replace function public.set_expense_receipt(p_expense_id uuid, p_path text)
returns public.expenses
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.expenses;
  v_expense public.expenses;
  v_path text := nullif(btrim(coalesce(p_path, '')), '');
begin
  if coalesce(public.current_user_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Solo un admin o supervisor puede adjuntar recibos';
  end if;
  if v_path is null or v_path not like p_expense_id::text || '/%' then
    raise exception 'Ruta de recibo inválida';
  end if;

  select * into v_old from public.expenses where id = p_expense_id for update;
  if not found then
    raise exception 'El gasto no existe';
  end if;
  if v_old.voided_at is not null then
    raise exception 'El gasto está anulado';
  end if;

  update public.expenses set receipt_path = v_path where id = p_expense_id returning * into v_expense;

  insert into public.audit_logs (user_id, action, entity, entity_id, description, old_data, new_data)
  values (auth.uid(), 'adjuntar_recibo_gasto', 'expenses', p_expense_id,
    'Recibo adjuntado al gasto de RD$' || v_expense.amount,
    jsonb_build_object('receipt_path', v_old.receipt_path), jsonb_build_object('receipt_path', v_path));

  return v_expense;
end;
$$;

-- Bucket privado para los recibos (5 MB, imágenes o PDF).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('expense-receipts', 'expense-receipts', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'])
on conflict (id) do nothing;

create policy expense_receipts_select on storage.objects
  for select to authenticated
  using (bucket_id = 'expense-receipts' and public.current_user_role() in ('admin', 'supervisor'));
create policy expense_receipts_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'expense-receipts' and public.current_user_role() in ('admin', 'supervisor'));
create policy expense_receipts_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'expense-receipts' and public.current_user_role() = 'admin');

-- =========================================================================
-- 5) Lecturas de Finanzas
-- =========================================================================

-- finance_loans: igual que 0014, pero la fecha de cancelación sale de
-- loans.cancelled_at (si se deshace y se vuelve a cancelar, cuenta la última).
create or replace function public.finance_loans()
returns table (
  id uuid,
  loan_number text,
  client_id uuid,
  frequency public.loan_frequency,
  status public.loan_status,
  start_date date,
  principal_amount numeric,
  total_interest numeric,
  cancelled_on date
)
language plpgsql
stable
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  perform public.finance_require_role();
  return query
  select
    l.id,
    l.loan_number::text,
    l.client_id,
    l.frequency,
    l.status,
    l.start_date,
    l.principal_amount::numeric,
    l.total_interest::numeric,
    case
      when l.status = 'cancelado' then
        coalesce(
          (l.cancelled_at at time zone 'America/Santo_Domingo')::date,
          (select min((a.created_at at time zone 'America/Santo_Domingo')::date)
             from public.audit_logs a
            where a.entity = 'loans' and a.entity_id = l.id and a.action = 'cancelar_prestamo'),
          (l.updated_at at time zone 'America/Santo_Domingo')::date
        )
      else
        (select w.writeoff_date from public.loan_writeoffs w
          where w.loan_id = l.id and w.voided_at is null and w.kind = 'incobrable')
    end
  from public.loans l;
end;
$$;

drop function public.finance_cancelled_loans();
create function public.finance_cancelled_loans()
returns table (
  loan_id uuid,
  loan_number text,
  client_id uuid,
  client_name text,
  frequency public.loan_frequency,
  start_date date,
  cancelled_on date,
  principal_amount numeric,
  principal_collected numeric,
  interest_collected numeric,
  payments integer,
  capital_lost numeric,
  notes text,
  cancel_reason public.loan_cancel_reason,
  refund_amount numeric
)
language plpgsql
stable
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  perform public.finance_require_role();
  return query
  select
    fl.id,
    fl.loan_number,
    fl.client_id,
    c.full_name::text,
    fl.frequency,
    fl.start_date,
    fl.cancelled_on,
    fl.principal_amount,
    coalesce(p.principal, 0)::numeric,
    coalesce(p.interest, 0)::numeric,
    coalesce(p.n, 0)::integer,
    greatest(fl.principal_amount - coalesce(p.principal, 0), 0)::numeric,
    coalesce(l.cancel_note, l.notes)::text,
    l.cancel_reason,
    l.refund_amount::numeric
  from public.finance_loans() fl
  join public.loans l on l.id = fl.id
  join public.clients c on c.id = fl.client_id
  left join (
    select pm.loan_id, sum(pm.principal_applied) as principal, sum(pm.interest_applied) as interest,
      count(distinct (pm.loan_id, pm.created_at)) as n
    from public.payments pm
    group by pm.loan_id
  ) p on p.loan_id = fl.id
  where fl.status = 'cancelado'
  order by fl.cancelled_on desc, fl.loan_number;
end;
$$;

drop function public.finance_expenses(date, date);
create function public.finance_expenses(p_from date, p_to date)
returns table (
  id uuid,
  expense_date date,
  category public.expense_category,
  amount numeric,
  description text,
  created_by_name text,
  created_at timestamptz,
  voided_at timestamptz,
  voided_by_name text,
  void_reason text,
  receipt_path text,
  source_transaction_id uuid
)
language plpgsql
stable
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  perform public.finance_require_role();
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Período inválido';
  end if;
  return query
  select e.id, e.expense_date, e.category, e.amount::numeric, e.description,
    coalesce(uc.name, 'Sin usuario')::text, e.created_at, e.voided_at, uv.name::text, e.void_reason,
    e.receipt_path, e.source_transaction_id
  from public.expenses e
  left join public.users uc on uc.id = e.created_by
  left join public.users uv on uv.id = e.voided_by
  where e.expense_date between p_from and p_to
  order by e.expense_date desc, e.created_at desc;
end;
$$;

-- Gastos que todavía no salieron de la caja (los convertidos de un retiro
-- ya salieron con el retiro).
create or replace function public.finance_expenses_total(p_date date)
returns numeric
language plpgsql
stable
set search_path = public, pg_temp
as $$
begin
  perform public.finance_require_role();
  return coalesce((
    select sum(e.amount) from public.expenses e
    where e.voided_at is null and e.expense_date <= p_date and e.source_transaction_id is null
  ), 0);
end;
$$;

-- =========================================================================
-- 6) Datos: cancelados existentes
-- =========================================================================
do $$
declare
  r record;
  v_tx_id uuid;
  v_refund numeric;
  v_created integer := 0;
  v_aporte public.capital_transactions;
begin
  for r in
    select l.*, w.id as w_id, w.kind as w_kind, w.reason as w_reason,
      coalesce((select sum(p.principal_applied) from public.payments p where p.loan_id = l.id), 0) as principal_paid,
      coalesce(
        (select min(a.created_at) from public.audit_logs a
          where a.entity = 'loans' and a.entity_id = l.id and a.action = 'cancelar_prestamo'),
        l.updated_at
      ) as cancelled_ts
    from public.loans l
    join public.loan_writeoffs w on w.loan_id = l.id and w.voided_at is null
    where l.status = 'cancelado' and l.cancel_reason is null
    order by l.loan_number
  loop
    insert into migration_backup.m0016 (kind, ref_id, data) values ('loan_updated', r.id,
      jsonb_build_object('cancel_reason', null, 'cancel_note', null, 'cancelled_at', null,
        'refund_amount', null, 'refund_transaction_id', null));

    if r.w_kind = 'error' then
      v_refund := greatest(r.principal_amount - r.principal_paid, 0);
      v_tx_id := null;
      if v_refund > 0 then
        insert into public.capital_transactions (type, amount, description, reference_id, transaction_date, created_by)
        values ('ajuste', v_refund, 'Reembolso préstamo ' || r.loan_number, r.id,
          (r.cancelled_ts at time zone 'America/Santo_Domingo')::date, null)
        returning id into v_tx_id;
        insert into migration_backup.m0016 (kind, ref_id) values ('capital_tx_created', v_tx_id);
        v_created := v_created + 1;
      end if;

      update public.loan_writeoffs
        set voided_at = now(), void_reason = 'Migración 0016: pasa a motivo de cancelación Reembolso'
        where id = r.w_id;
      insert into migration_backup.m0016 (kind, ref_id) values ('writeoff_voided', r.w_id);

      update public.loans set
        cancel_reason = 'reembolso', cancel_note = r.w_reason, cancelled_at = r.cancelled_ts,
        refund_amount = v_refund, refund_transaction_id = v_tx_id
      where id = r.id;
    else
      update public.loans set
        cancel_reason = 'incobrable', cancel_note = r.w_reason, cancelled_at = r.cancelled_ts
      where id = r.id;
    end if;

    insert into public.audit_logs (user_id, action, entity, entity_id, description, new_data)
    values (null, 'migracion_motivo_cancelacion', 'loans', r.id,
      'Migración 0016: ' || r.loan_number || ' pasa a motivo '
        || case when r.w_kind = 'error' then 'Reembolso (RD$' || v_refund || ' vuelven a caja)' else 'Incobrable' end,
      jsonb_build_object('cancel_reason', case when r.w_kind = 'error' then 'reembolso' else 'incobrable' end,
        'refund_amount', case when r.w_kind = 'error' then v_refund end));
  end loop;

  -- Producción: el aporte manual que ya reversaba los 3 desembolsos se
  -- reemplaza por los reembolsos creados arriba. Solo si coincide exacto.
  select * into v_aporte from public.capital_transactions
    where id = '36b588c7-ac1a-4043-b49c-17c9ec2cf036' and type = 'aporte' and amount = 15000;
  if found then
    if (select count(*) from migration_backup.m0016 b
          join public.capital_transactions t on t.id = b.ref_id
          join public.loans l on l.id = t.reference_id
         where b.kind = 'capital_tx_created'
           and l.loan_number in ('PR-00018', 'PR-00033', 'PR-00034')) <> 3
       or (select sum(t.amount) from migration_backup.m0016 b
          join public.capital_transactions t on t.id = b.ref_id
          join public.loans l on l.id = t.reference_id
         where b.kind = 'capital_tx_created'
           and l.loan_number in ('PR-00018', 'PR-00033', 'PR-00034')) <> 15000 then
      raise exception 'Migración 0016: los reembolsos de PR-00018/33/34 no suman RD$15,000; no se toca el aporte manual. Nada se aplicó.';
    end if;
    insert into migration_backup.m0016 (kind, ref_id, data) values ('capital_tx_deleted', v_aporte.id, to_jsonb(v_aporte));
    delete from public.capital_transactions where id = v_aporte.id;
    insert into public.audit_logs (user_id, action, entity, entity_id, description, old_data)
    values (null, 'migracion_borrar_movimiento', 'capital_transactions', v_aporte.id,
      'Migración 0016: aporte manual de RD$15,000 reemplazado por los reembolsos de PR-00018, PR-00033 y PR-00034',
      to_jsonb(v_aporte));
  end if;

  raise notice 'Migración 0016: % reembolsos creados', v_created;
end;
$$;

-- =========================================================================
-- Permisos
-- =========================================================================
revoke execute on function public.loan_audit_snapshot(public.loans) from public, anon;
revoke execute on function public.cancel_loan(uuid, public.loan_cancel_reason, text, numeric) from public, anon;
revoke execute on function public.uncancel_loan(uuid, text) from public, anon;
revoke execute on function public.convert_withdrawal_to_expense(uuid, public.expense_category, text) from public, anon;
revoke execute on function public.set_expense_receipt(uuid, text) from public, anon;
revoke execute on function public.finance_cancelled_loans() from public, anon;
revoke execute on function public.finance_expenses(date, date) from public, anon;

grant execute on function public.cancel_loan(uuid, public.loan_cancel_reason, text, numeric) to authenticated;
grant execute on function public.uncancel_loan(uuid, text) to authenticated;
grant execute on function public.convert_withdrawal_to_expense(uuid, public.expense_category, text) to authenticated;
grant execute on function public.set_expense_receipt(uuid, text) to authenticated;
grant execute on function public.finance_cancelled_loans() to authenticated;
grant execute on function public.finance_expenses(date, date) to authenticated;

commit;
