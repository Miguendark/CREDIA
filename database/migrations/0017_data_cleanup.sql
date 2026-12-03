-- NEXA — Migración 0017: correcciones de datos de producción (Fase 1).
--
-- SOLO DATOS. Requiere 0016. Apunta a filas exactas de producción por su id;
-- donde esas filas no existen (por ejemplo, en nexa-pruebas) no hace nada.
-- Si existen pero no coinciden con lo revisado, se detiene sin cambiar nada.
--
-- 1) Retiro "Compra de la caja fuerte" (RD$1,850, 2026-10-12) → gasto
--    "Otros" enlazado al retiro (source_transaction_id). El retiro se queda:
--    el dinero ya salió de Capital; Finanzas lo resta de la ganancia neta y
--    no lo vuelve a restar de la caja. No había foto del recibo guardada.
--
-- 2) Borra el cliente de prueba "prueva" (CLI-00016) con sus préstamos
--    PR-00020, PR-00021, PR-00022 y todo lo que cuelga de ellos: cuotas,
--    pagos, comprobantes (y sus enlaces / envíos de WhatsApp si hubiera) y
--    sus movimientos de Capital (desembolsos y pagos). Conteos revisados el
--    2026-11-22: 1 cliente, 3 préstamos, 9 cuotas, 14 pagos, 10 comprobantes,
--    17 movimientos (RD$30 desembolsados, RD$32 cobrados). Efecto en el
--    disponible: −RD$2.00. La bitácora (audit_logs) se conserva.
--
-- Cada fila borrada se copia a migration_backup.m0017 antes de borrarla;
-- 0017_down.sql la vuelve a insertar idéntica (mismos ids y códigos).

begin;

create table migration_backup.m0017 (
  id bigserial primary key,
  step integer not null,       -- orden de borrado (la reversa inserta al revés)
  table_name text not null,
  row_data jsonb not null,
  created_at timestamptz not null default now()
);

-- Ids y conteos esperados (revisados en producción el 2026-11-22).
create temporary table m0017_params on commit drop as
select
  '672b86eb-fae6-46ad-a96e-e9afe3230046'::uuid as safe_tx_id,
  1850.00::numeric as safe_amount,
  date '2026-10-12' as safe_date,
  'Compra de la caja fuerte'::text as safe_description,
  'CLI-00016'::text as test_client_code,
  'prueva'::text as test_client_name,
  array['PR-00020', 'PR-00021', 'PR-00022']::text[] as test_loans,
  9 as n_installments,
  14 as n_payments,
  10 as n_receipts,
  17 as n_capital,
  30.00::numeric as capital_disbursed,
  32.00::numeric as capital_collected;

-- =========================================================================
-- 1) Caja fuerte → gasto
-- =========================================================================
do $$
declare
  p m0017_params;
  v_tx public.capital_transactions;
  v_expense public.expenses;
begin
  select * into p from m0017_params;
  select * into v_tx from public.capital_transactions where id = p.safe_tx_id for update;
  if not found then
    raise notice 'Migración 0017: no existe el retiro de la caja fuerte; se omite.';
    return;
  end if;
  if v_tx.type <> 'retiro' or v_tx.amount <> p.safe_amount or v_tx.transaction_date <> p.safe_date then
    raise exception 'Migración 0017: el retiro % no coincide (tipo %, RD$%, %). Nada se aplicó.',
      v_tx.id, v_tx.type, v_tx.amount, v_tx.transaction_date;
  end if;
  if exists (select 1 from public.expenses where source_transaction_id = v_tx.id and voided_at is null) then
    raise notice 'Migración 0017: el retiro de la caja fuerte ya es un gasto; se omite.';
    return;
  end if;

  insert into public.expenses (expense_date, category, amount, description, created_by, source_transaction_id)
  values (v_tx.transaction_date, 'otros', v_tx.amount, p.safe_description, v_tx.created_by, v_tx.id)
  returning * into v_expense;

  insert into migration_backup.m0017 (step, table_name, row_data)
  values (0, 'expenses_created', to_jsonb(v_expense));

  insert into public.audit_logs (user_id, action, entity, entity_id, description, old_data, new_data)
  values (null, 'convertir_retiro_en_gasto', 'expenses', v_expense.id,
    'Migración 0017: retiro de RD$1,850 del 2026-10-12 (Compra de la caja fuerte) convertido en gasto Otros',
    jsonb_build_object('capital_transaction', to_jsonb(v_tx)), to_jsonb(v_expense));

  raise notice 'Migración 0017: caja fuerte convertida en gasto %', v_expense.id;
end;
$$;

-- =========================================================================
-- 2) Cliente de prueba
-- =========================================================================
do $$
declare
  p m0017_params;
  v_client public.clients;
  v_loan_ids uuid[];
  v_payment_ids uuid[];
  v_receipt_ids uuid[];
  v_n integer;
  v_disbursed numeric;
  v_collected numeric;
begin
  select * into p from m0017_params;
  select * into v_client from public.clients where client_code = p.test_client_code for update;
  if not found or v_client.full_name <> p.test_client_name then
    raise notice 'Migración 0017: no existe el cliente de prueba % "%"; se omite.', p.test_client_code, p.test_client_name;
    return;
  end if;

  select array_agg(id order by loan_number) into v_loan_ids from public.loans where client_id = v_client.id;
  if (select array_agg(loan_number::text order by loan_number) from public.loans where client_id = v_client.id) is distinct from p.test_loans then
    raise exception 'Migración 0017: el cliente % no tiene exactamente los préstamos %. Nada se aplicó.', p.test_client_code, p.test_loans;
  end if;
  if exists (select 1 from public.loans where id = any(v_loan_ids) and status <> 'pagado') then
    raise exception 'Migración 0017: algún préstamo del cliente de prueba no está pagado. Nada se aplicó.';
  end if;

  select array_agg(id) into v_payment_ids from public.payments where loan_id = any(v_loan_ids) or client_id = v_client.id;
  select array_agg(id) into v_receipt_ids from public.receipts where loan_id = any(v_loan_ids) or client_id = v_client.id;

  select count(*) into v_n from public.installments where loan_id = any(v_loan_ids);
  if v_n <> p.n_installments then raise exception 'Migración 0017: % cuotas (se esperaban %). Nada se aplicó.', v_n, p.n_installments; end if;
  if coalesce(array_length(v_payment_ids, 1), 0) <> p.n_payments then
    raise exception 'Migración 0017: % pagos (se esperaban %). Nada se aplicó.', coalesce(array_length(v_payment_ids, 1), 0), p.n_payments;
  end if;
  if coalesce(array_length(v_receipt_ids, 1), 0) <> p.n_receipts then
    raise exception 'Migración 0017: % comprobantes (se esperaban %). Nada se aplicó.', coalesce(array_length(v_receipt_ids, 1), 0), p.n_receipts;
  end if;

  select count(*),
      coalesce(sum(amount) filter (where type = 'prestamo'), 0),
      coalesce(sum(amount) filter (where type = 'pago'), 0)
    into v_n, v_disbursed, v_collected
    from public.capital_transactions where reference_id = any(v_loan_ids);
  if v_n <> p.n_capital or v_disbursed <> p.capital_disbursed or v_collected <> p.capital_collected
     or exists (select 1 from public.capital_transactions where reference_id = any(v_loan_ids) and type not in ('prestamo', 'pago')) then
    raise exception 'Migración 0017: movimientos de Capital no coinciden (% movimientos, RD$% desembolsado, RD$% cobrado). Nada se aplicó.',
      v_n, v_disbursed, v_collected;
  end if;

  -- Copia de respaldo, en orden de borrado.
  insert into migration_backup.m0017 (step, table_name, row_data)
  select 1, 'whatsapp_sends', to_jsonb(w) from public.whatsapp_sends w
    where w.client_id = v_client.id or w.loan_id = any(v_loan_ids) or w.receipt_id = any(v_receipt_ids)
  union all
  select 2, 'receipt_share_links', to_jsonb(s) from public.receipt_share_links s where s.receipt_id = any(v_receipt_ids)
  union all
  select 3, 'receipts', to_jsonb(r) from public.receipts r where r.id = any(v_receipt_ids)
  union all
  select 4, 'payments', to_jsonb(pm) from public.payments pm where pm.id = any(v_payment_ids)
  union all
  select 5, 'capital_transactions', to_jsonb(t) from public.capital_transactions t where t.reference_id = any(v_loan_ids)
  union all
  select 6, 'installments', to_jsonb(i) from public.installments i where i.loan_id = any(v_loan_ids)
  union all
  select 7, 'loan_writeoffs', to_jsonb(w) from public.loan_writeoffs w where w.loan_id = any(v_loan_ids)
  union all
  select 8, 'loans', to_jsonb(l) from public.loans l where l.id = any(v_loan_ids)
  union all
  select 9, 'whatsapp_conversations', to_jsonb(c) from public.whatsapp_conversations c where c.client_id = v_client.id
  union all
  select 10, 'clients', to_jsonb(v_client);

  delete from public.whatsapp_sends where client_id = v_client.id or loan_id = any(v_loan_ids) or receipt_id = any(v_receipt_ids);
  delete from public.receipt_share_links where receipt_id = any(v_receipt_ids);
  delete from public.receipts where id = any(v_receipt_ids);
  delete from public.payments where id = any(v_payment_ids);
  delete from public.capital_transactions where reference_id = any(v_loan_ids);
  delete from public.installments where loan_id = any(v_loan_ids);
  delete from public.loan_writeoffs where loan_id = any(v_loan_ids);
  delete from public.loans where id = any(v_loan_ids);
  -- whatsapp_conversations.client_id es "on delete set null": ya quedó respaldado arriba.
  delete from public.clients where id = v_client.id;

  insert into public.audit_logs (user_id, action, entity, entity_id, description, old_data)
  values (null, 'migracion_borrar_cliente_prueba', 'clients', v_client.id,
    'Migración 0017: borrado el cliente de prueba ' || p.test_client_code || ' "' || p.test_client_name
      || '" con ' || array_to_string(p.test_loans, ', ') || '. Disponible: −RD$' || (v_collected - v_disbursed),
    jsonb_build_object('client', to_jsonb(v_client),
      'counts', (select jsonb_object_agg(table_name, n) from (
        select table_name, count(*) as n from migration_backup.m0017 where step between 1 and 10 group by table_name) x)));

  raise notice 'Migración 0017: cliente de prueba borrado (% filas respaldadas)',
    (select count(*) from migration_backup.m0017 where step between 1 and 10);
end;
$$;

commit;
