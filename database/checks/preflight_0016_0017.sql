-- NEXA — Revisión previa (SOLO LECTURA) antes de aplicar 0016 y 0017 en producción.
-- Un único SELECT. No modifica nada.
--   ok = true  → listo para aplicar
--   ok = false → NO aplicar; revisar primero
--   ok = null  → informativo (guardar para comparar con verify_0016_0017.sql)

with
cash as (
  select coalesce(sum(case when type in ('aporte', 'pago', 'ajuste') then amount else -amount end), 0) as v
  from public.capital_transactions
),
err as (  -- cancelados clasificados "error": pasan a Reembolso
  select l.id, l.loan_number, l.principal_amount,
    greatest(l.principal_amount - coalesce((select sum(p.principal_applied) from public.payments p where p.loan_id = l.id), 0), 0) as refund
  from public.loans l
  join public.loan_writeoffs w on w.loan_id = l.id and w.voided_at is null and w.kind = 'error'
  where l.status = 'cancelado'
),
test_client as (select * from public.clients where client_code = 'CLI-00016'),
test_loans as (select l.* from public.loans l join test_client c on c.id = l.client_id),
test_receipts as (select r.id from public.receipts r where r.loan_id in (select id from test_loans) or r.client_id in (select id from test_client)),
test_cap as (select * from public.capital_transactions where reference_id in (select id from test_loans)),
checks(orden, comprobacion, valor, esperado, ok) as (
  select 1, 'Base de datos', current_database() || ' · ' || split_part(version(), ',', 1), '(informativo)', null::boolean
  union all select 2, 'Hoy (hora RD)', (now() at time zone 'America/Santo_Domingo')::date::text, '(informativo)', null

  -- Requisitos
  union all select 10, 'expenses y loan_writeoffs existen (0014 aplicada)',
    (to_regclass('public.expenses') is not null and to_regclass('public.loan_writeoffs') is not null)::text, 'true',
    to_regclass('public.expenses') is not null and to_regclass('public.loan_writeoffs') is not null
  union all select 11, 'whatsapp_sends existe (0015 aplicada)', (to_regclass('public.whatsapp_sends') is not null)::text, 'true',
    to_regclass('public.whatsapp_sends') is not null
  union all select 12, 'Nada de 0016 existe todavía (loans.cancel_reason, migration_backup.m0016, bucket)',
    ((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'loans' and column_name = 'cancel_reason')
      + (case when to_regclass('migration_backup.m0016') is null then 0 else 1 end)
      + (select count(*) from storage.buckets where id = 'expense-receipts'))::text,
    '0',
    (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'loans' and column_name = 'cancel_reason') = 0
      and to_regclass('migration_backup.m0016') is null
      and not exists (select 1 from storage.buckets where id = 'expense-receipts')

  -- Capital
  union all select 20, 'Capital disponible ANTES', (select v from cash)::text, '(informativo) 15268.66 el 2026-11-22', null
  union all select 21, 'Cancelados "error" que pasan a Reembolso',
    coalesce((select string_agg(loan_number || ' RD$' || refund, ', ' order by loan_number) from err), '(ninguno)'),
    'PR-00018 RD$5000.00, PR-00033 RD$5000.00, PR-00034 RD$5000.00',
    (select string_agg(loan_number || ' RD$' || refund, ', ' order by loan_number) from err)
      = 'PR-00018 RD$5000.00, PR-00033 RD$5000.00, PR-00034 RD$5000.00'
  union all select 22, 'Aporte manual de RD$15,000 del 2026-11-21 (se reemplaza)',
    coalesce((select type || ' RD$' || amount || ' ' || transaction_date from public.capital_transactions
              where id = '36b588c7-ac1a-4043-b49c-17c9ec2cf036'), '(no existe)'),
    'aporte RD$15000.00 2026-11-21',
    (select type = 'aporte' and amount = 15000 from public.capital_transactions where id = '36b588c7-ac1a-4043-b49c-17c9ec2cf036')
  union all select 23, 'Cancelados "incobrable" que pasan a motivo Incobrable',
    coalesce((select string_agg(l.loan_number, ', ' order by l.loan_number) from public.loans l
      join public.loan_writeoffs w on w.loan_id = l.id and w.voided_at is null and w.kind = 'incobrable'
      where l.status = 'cancelado'), '(ninguno)'),
    '(informativo) PR-00009, PR-00011, PR-00012', null
  union all select 24, 'Cancelados sin clasificar (quedan "por clasificar")',
    (select count(*)::text from public.loans l where l.status = 'cancelado'
      and not exists (select 1 from public.loan_writeoffs w where w.loan_id = l.id and w.voided_at is null)),
    '(informativo) 0', null

  -- Caja fuerte
  union all select 30, 'Retiro de la caja fuerte',
    coalesce((select type || ' RD$' || amount || ' ' || transaction_date || ' «' || coalesce(description, '') || '»'
              from public.capital_transactions where id = '672b86eb-fae6-46ad-a96e-e9afe3230046'), '(no existe)'),
    'retiro RD$1850.00 2026-10-12',
    (select type = 'retiro' and amount = 1850 and transaction_date = date '2026-10-12'
       from public.capital_transactions where id = '672b86eb-fae6-46ad-a96e-e9afe3230046')
  union all select 31, 'Gastos registrados (no anulados)', (select count(*)::text from public.expenses where voided_at is null),
    '(informativo)', null

  -- Cliente de prueba
  union all select 40, 'Cliente CLI-00016', coalesce((select full_name from test_client), '(no existe)'), 'prueva',
    (select full_name = 'prueva' from test_client)
  union all select 41, 'Sus préstamos y estado',
    coalesce((select string_agg(loan_number || ':' || status, ', ' order by loan_number) from test_loans), '(ninguno)'),
    'PR-00020:pagado, PR-00021:pagado, PR-00022:pagado',
    (select string_agg(loan_number || ':' || status, ', ' order by loan_number) from test_loans)
      = 'PR-00020:pagado, PR-00021:pagado, PR-00022:pagado'
  union all select 42, 'Cuotas / pagos / comprobantes a borrar',
    (select count(*) from public.installments where loan_id in (select id from test_loans))::text || ' / '
      || (select count(*) from public.payments where loan_id in (select id from test_loans) or client_id in (select id from test_client))::text || ' / '
      || (select count(*) from test_receipts)::text,
    '9 / 14 / 10',
    (select count(*) from public.installments where loan_id in (select id from test_loans)) = 9
      and (select count(*) from public.payments where loan_id in (select id from test_loans) or client_id in (select id from test_client)) = 14
      and (select count(*) from test_receipts) = 10
  union all select 43, 'Movimientos de Capital a borrar (cantidad · desembolsado · cobrado)',
    (select count(*) || ' · RD$' || coalesce(sum(amount) filter (where type = 'prestamo'), 0)
       || ' · RD$' || coalesce(sum(amount) filter (where type = 'pago'), 0) from test_cap),
    '17 · RD$30.00 · RD$32.00',
    (select count(*) = 17 and sum(amount) filter (where type = 'prestamo') = 30 and sum(amount) filter (where type = 'pago') = 32
       and count(*) filter (where type not in ('prestamo', 'pago')) = 0 from test_cap)
  union all select 44, 'Enlaces de comprobante / envíos WhatsApp / conversaciones del cliente de prueba',
    (select count(*) from public.receipt_share_links where receipt_id in (select id from test_receipts))::text || ' / '
      || (select count(*) from public.whatsapp_sends where client_id in (select id from test_client) or loan_id in (select id from test_loans))::text || ' / '
      || (select count(*) from public.whatsapp_conversations where client_id in (select id from test_client))::text,
    '(informativo; también se borran / desvinculan)', null

  union all select 50, 'Capital disponible esperado DESPUÉS (0016 no cambia; 0017 −RD$2.00)',
    ((select v from cash) - 2)::text, '(informativo) 15266.66', null
)
select orden, comprobacion, valor, esperado, ok from checks order by orden;
