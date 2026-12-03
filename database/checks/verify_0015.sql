-- NEXA — Verificación (SOLO LECTURA) después de aplicar 0015. Un único SELECT.
-- Todas las filas con "ok" deben ser true; null = comparar con preflight_0015.sql.

with checks(orden, comprobacion, valor, ok) as (
  select 10, 'Tablas con RLS', (select string_agg(relname, ', ' order by relname) from pg_class where relnamespace = 'public'::regnamespace
      and relname in ('whatsapp_sends', 'receipt_share_links') and relrowsecurity),
    (select count(*) = 2 from pg_class where relnamespace = 'public'::regnamespace
      and relname in ('whatsapp_sends', 'receipt_share_links') and relrowsecurity)
  union all select 11, 'anon no puede tocar las tablas', '',
    not (has_table_privilege('anon', 'public.whatsapp_sends', 'SELECT, INSERT, UPDATE, DELETE')
      or has_table_privilege('anon', 'public.receipt_share_links', 'SELECT, INSERT, UPDATE, DELETE'))
  union all select 12, 'authenticated solo lee whatsapp_sends', '',
    has_table_privilege('authenticated', 'public.whatsapp_sends', 'SELECT')
      and not has_table_privilege('authenticated', 'public.whatsapp_sends', 'INSERT, UPDATE, DELETE')
      and not has_table_privilege('authenticated', 'public.receipt_share_links', 'SELECT, INSERT, UPDATE, DELETE')
  union all select 13, 'anon solo ejecuta get_shared_receipt', '',
    has_function_privilege('anon', 'public.get_shared_receipt(text)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.create_receipt_share_link(uuid, text)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.log_whatsapp_send(public.whatsapp_send_kind, text, text, uuid, uuid, uuid, uuid)', 'EXECUTE')
  union all select 14, 'Tablas vacías',
    (select count(*) from public.whatsapp_sends) || ' / ' || (select count(*) from public.receipt_share_links),
    not exists (select 1 from public.whatsapp_sends) and not exists (select 1 from public.receipt_share_links)
  union all select 20, 'Filas: clientes / préstamos / cuotas / pagos / recibos',
    (select count(*) from public.clients) || ' / ' || (select count(*) from public.loans) || ' / ' || (select count(*) from public.installments)
      || ' / ' || (select count(*) from public.payments) || ' / ' || (select count(*) from public.receipts), null
  union all select 22, 'Capital disponible',
    (select coalesce(sum(case when type in ('aporte', 'pago', 'ajuste') then amount else -amount end), 0)::text from public.capital_transactions), null
)
select orden, comprobacion, valor, ok from checks order by orden;
