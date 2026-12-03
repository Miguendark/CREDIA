-- NEXA — Reversa de la migración 0016.
--
-- Deja la base como estaba después de la 0015:
--   * borra los reembolsos que creó la 0016, restaura el aporte manual que
--     reemplazó y reactiva las clasificaciones "error" que anuló;
--   * restaura finance_loans (0014), finance_cancelled_loans (0013),
--     finance_expenses y finance_expenses_total (0014);
--   * quita funciones, columnas, el tipo loan_cancel_reason, el bucket y sus
--     políticas.
--
-- Se NIEGA a correr si después de la 0016 se usaron sus funciones nuevas
-- (cancelaciones con motivo, cancelaciones deshechas, retiros convertidos o
-- recibos adjuntos): esos datos no tienen dónde guardarse en el esquema
-- anterior. No borra datos de negocio creados por usuarios.

begin;

do $$
begin
  if exists (select 1 from public.loans where cancelled_by is not null)
     or exists (select 1 from public.loans l where l.cancel_reason is not null
                and not exists (select 1 from migration_backup.m0016 b where b.kind = 'loan_updated' and b.ref_id = l.id))
     or exists (select 1 from public.audit_logs where action in ('cancelar_prestamo', 'deshacer_cancelacion') and new_data is not null)
  then
    raise exception '0016_down: hay cancelaciones hechas con motivo después de la 0016. No se revierte.';
  end if;
  if exists (select 1 from public.expenses where receipt_path is not null or source_transaction_id is not null) then
    raise exception '0016_down: hay gastos con recibo o convertidos de un retiro. No se revierte.';
  end if;
  if exists (select 1 from storage.objects where bucket_id = 'expense-receipts') then
    raise exception '0016_down: el bucket expense-receipts tiene archivos. No se revierte.';
  end if;
end;
$$;

-- Datos
delete from public.capital_transactions t
  using migration_backup.m0016 b
  where b.kind = 'capital_tx_created' and b.ref_id = t.id;

insert into public.capital_transactions
  select (jsonb_populate_record(null::public.capital_transactions, b.data)).*
  from migration_backup.m0016 b
  where b.kind = 'capital_tx_deleted';

update public.loan_writeoffs w
  set voided_at = null, voided_by = null, void_reason = null
  from migration_backup.m0016 b
  where b.kind = 'writeoff_voided' and b.ref_id = w.id;

delete from public.audit_logs
  where action in ('migracion_motivo_cancelacion', 'migracion_borrar_movimiento')
    and description like 'Migración 0016:%';

-- Funciones nuevas
drop function public.cancel_loan(uuid, public.loan_cancel_reason, text, numeric);
drop function public.uncancel_loan(uuid, text);
drop function public.loan_audit_snapshot(public.loans);
drop function public.convert_withdrawal_to_expense(uuid, public.expense_category, text);
drop function public.set_expense_receipt(uuid, text);

-- Storage
drop policy if exists expense_receipts_select on storage.objects;
drop policy if exists expense_receipts_insert on storage.objects;
drop policy if exists expense_receipts_delete on storage.objects;
-- Ya se verificó arriba que el bucket está vacío; Supabase exige este
-- permiso explícito (solo dentro de esta transacción) para borrarlo.
set local storage.allow_delete_query = 'true';
delete from storage.buckets where id = 'expense-receipts';

-- Finanzas: versiones anteriores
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
  notes text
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
    l.notes::text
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
  void_reason text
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
    coalesce(uc.name, 'Sin usuario')::text, e.created_at, e.voided_at, uv.name::text, e.void_reason
  from public.expenses e
  left join public.users uc on uc.id = e.created_by
  left join public.users uv on uv.id = e.voided_by
  where e.expense_date between p_from and p_to
  order by e.expense_date desc, e.created_at desc;
end;
$$;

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
    where e.voided_at is null and e.expense_date <= p_date
  ), 0);
end;
$$;

revoke execute on function public.finance_cancelled_loans() from public, anon;
revoke execute on function public.finance_expenses(date, date) from public, anon;
grant execute on function public.finance_cancelled_loans() to authenticated;
grant execute on function public.finance_expenses(date, date) to authenticated;

-- Columnas y tipo
drop index if exists public.expenses_one_active_per_source_idx;
alter table public.expenses drop column receipt_path, drop column source_transaction_id;
alter table public.loans
  drop column cancel_reason,
  drop column cancel_note,
  drop column cancelled_at,
  drop column cancelled_by,
  drop column refund_amount,
  drop column refund_transaction_id;
drop type public.loan_cancel_reason;
alter table public.audit_logs drop column old_data, drop column new_data;

drop table migration_backup.m0016;

commit;
