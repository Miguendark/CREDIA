-- NEXA — Verificación (SOLO LECTURA) después de aplicar 0016 y 0017 en producción.
--   ok = true → correcto; ok = false → revisar (y considerar 0017_down / 0016_down)

with
cash as (
  select coalesce(sum(case when type in ('aporte', 'pago', 'ajuste') then amount else -amount end), 0) as v
  from public.capital_transactions
),
checks(orden, comprobacion, valor, esperado, ok) as (
  select 1, 'Capital disponible', (select v from cash)::text, '15266.66 si no hubo movimientos nuevos desde la revisión previa', null::boolean
  union all select 2, 'dashboard_metrics.available_capital = suma de movimientos',
    (select available_capital::text from public.dashboard_metrics), (select v from cash)::text,
    (select available_capital from public.dashboard_metrics) = (select v from cash)

  union all select 10, 'Reembolsos creados',
    coalesce((select string_agg(l.loan_number || ' ' || l.cancel_reason || ' RD$' || l.refund_amount || ' tx:' || (t.id is not null), ', ' order by l.loan_number)
      from public.loans l left join public.capital_transactions t on t.id = l.refund_transaction_id
      where l.loan_number in ('PR-00018', 'PR-00033', 'PR-00034')), '(ninguno)'),
    'PR-00018 reembolso RD$5000.00 tx:true, PR-00033 reembolso RD$5000.00 tx:true, PR-00034 reembolso RD$5000.00 tx:true',
    (select string_agg(l.loan_number || ' ' || l.cancel_reason || ' RD$' || l.refund_amount || ' tx:' || (t.id is not null), ', ' order by l.loan_number)
      from public.loans l left join public.capital_transactions t on t.id = l.refund_transaction_id
      where l.loan_number in ('PR-00018', 'PR-00033', 'PR-00034'))
      = 'PR-00018 reembolso RD$5000.00 tx:true, PR-00033 reembolso RD$5000.00 tx:true, PR-00034 reembolso RD$5000.00 tx:true'
  union all select 11, 'Movimientos "Reembolso préstamo PR-X" (ajuste)',
    (select count(*) || ' · RD$' || coalesce(sum(amount), 0) from public.capital_transactions where type = 'ajuste' and description like 'Reembolso préstamo PR-%'),
    '3 · RD$15000.00',
    (select count(*) = 3 and sum(amount) = 15000 from public.capital_transactions where type = 'ajuste' and description like 'Reembolso préstamo PR-%')
  union all select 12, 'Aporte manual de RD$15,000 ya no existe (respaldado)',
    (select count(*)::text from public.capital_transactions where id = '36b588c7-ac1a-4043-b49c-17c9ec2cf036') || ' / respaldo '
      || (select count(*)::text from migration_backup.m0016 where kind = 'capital_tx_deleted'),
    '0 / respaldo 1',
    not exists (select 1 from public.capital_transactions where id = '36b588c7-ac1a-4043-b49c-17c9ec2cf036')
      and (select count(*) from migration_backup.m0016 where kind = 'capital_tx_deleted') = 1
  union all select 13, 'Clasificaciones "error" vigentes', (select count(*)::text from public.loan_writeoffs where kind = 'error' and voided_at is null), '0',
    not exists (select 1 from public.loan_writeoffs where kind = 'error' and voided_at is null)
  union all select 14, 'Cancelados con motivo Incobrable',
    coalesce((select string_agg(loan_number, ', ' order by loan_number) from public.loans where cancel_reason = 'incobrable'), '(ninguno)'),
    'PR-00009, PR-00011, PR-00012', null

  union all select 20, 'Caja fuerte como gasto (enlazado al retiro)',
    coalesce((select category || ' RD$' || amount || ' ' || expense_date from public.expenses
      where source_transaction_id = '672b86eb-fae6-46ad-a96e-e9afe3230046' and voided_at is null), '(no existe)'),
    'otros RD$1850.00 2026-10-12',
    (select category = 'otros' and amount = 1850 and expense_date = date '2026-10-12' from public.expenses
      where source_transaction_id = '672b86eb-fae6-46ad-a96e-e9afe3230046' and voided_at is null)
  union all select 21, 'El retiro de la caja fuerte sigue en Capital',
    (select count(*)::text from public.capital_transactions where id = '672b86eb-fae6-46ad-a96e-e9afe3230046'), '1',
    exists (select 1 from public.capital_transactions where id = '672b86eb-fae6-46ad-a96e-e9afe3230046')

  union all select 30, 'Cliente de prueba CLI-00016 borrado', (select count(*)::text from public.clients where client_code = 'CLI-00016'), '0',
    not exists (select 1 from public.clients where client_code = 'CLI-00016')
  union all select 31, 'Préstamos PR-00020/21/22 borrados',
    (select count(*)::text from public.loans where loan_number in ('PR-00020', 'PR-00021', 'PR-00022')), '0',
    not exists (select 1 from public.loans where loan_number in ('PR-00020', 'PR-00021', 'PR-00022'))
  union all select 32, 'Filas respaldadas en migration_backup.m0017 (por tabla)',
    (select string_agg(table_name || ':' || n, ', ' order by table_name) from (
       select table_name, count(*) as n from migration_backup.m0017 group by table_name) x),
    '(informativo) capital_transactions:17, clients:1, expenses_created:1, installments:9, loans:3, payments:14, receipts:10…', null

  union all select 40, 'Bucket expense-receipts privado',
    coalesce((select (not public)::text from storage.buckets where id = 'expense-receipts'), '(no existe)'), 'true',
    (select not public from storage.buckets where id = 'expense-receipts')
  union all select 41, 'Funciones nuevas',
    (select count(*)::text from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('cancel_loan', 'uncancel_loan', 'convert_withdrawal_to_expense', 'set_expense_receipt', 'loan_audit_snapshot')),
    '5',
    (select count(*) = 5 from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('cancel_loan', 'uncancel_loan', 'convert_withdrawal_to_expense', 'set_expense_receipt', 'loan_audit_snapshot'))
)
select orden, comprobacion, valor, esperado, ok from checks order by orden;
