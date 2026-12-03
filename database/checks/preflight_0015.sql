-- NEXA — Revisión previa (SOLO LECTURA) antes de aplicar 0015 en producción.
-- Un único SELECT. No modifica nada.
--   ok = true  → listo   ·   ok = false → NO aplicar   ·   ok = null → informativo

with
need_col(t, c) as (
  values
    ('users','id'), ('clients','id'), ('loans','id'), ('loans','client_id'),
    ('installments','id'), ('installments','loan_id'), ('receipts','id'), ('receipts','client_id'),
    ('receipts','loan_id'), ('receipts','collector_id'), ('receipts','created_by'), ('receipts','status'),
    ('receipts','receipt_number'), ('receipts','client_name'), ('receipts','loan_number'),
    ('receipts','amount_paid'), ('receipts','installments_label'), ('receipts','total_installments'),
    ('receipts','installments_paid_count'), ('receipts','outstanding_balance'),
    ('receipts','next_payment_date'), ('receipts','collector_name'), ('receipts','payment_date'),
    ('receipts','created_at'), ('audit_logs','user_id'), ('audit_logs','action'),
    ('audit_logs','entity'), ('audit_logs','entity_id'), ('audit_logs','description')
),
missing as (
  select t || '.' || c as m from need_col n
  where not exists (select 1 from information_schema.columns i
    where i.table_schema = 'public' and i.table_name = n.t and i.column_name = n.c)
),
existing as (
  select 'tabla ' || relname as o from pg_class where relnamespace = 'public'::regnamespace
    and relname in ('whatsapp_sends', 'receipt_share_links')
  union all select 'tipo ' || typname from pg_type where typnamespace = 'public'::regnamespace
    and typname in ('whatsapp_send_kind', 'whatsapp_send_status', 'whatsapp_channel')
  union all select 'función ' || proname from pg_proc where pronamespace = 'public'::regnamespace
    and proname in ('log_whatsapp_send', 'create_receipt_share_link', 'get_shared_receipt')
),
owners as (
  select relname from pg_class where relnamespace = 'public'::regnamespace
    and relname in ('users', 'clients', 'loans', 'installments', 'receipts')
    and not has_table_privilege(oid, 'REFERENCES')
),
checks(orden, comprobacion, valor, esperado, ok) as (
  select 1, 'Base de datos y usuario', current_database() || ' · ' || current_user || ' · ' || split_part(version(), ' on ', 1), '(informativo)', null::boolean
  union all select 2, 'Transacción de solo lectura', current_setting('transaction_read_only'), 'on', current_setting('transaction_read_only') = 'on'
  union all select 10, 'Nada de 0015 existe todavía (2 tablas, 3 tipos, 3 funciones)',
    coalesce((select string_agg(o, ', ') from existing), 'nada'), 'nada', not exists (select 1 from existing)
  union all select 11, 'Columnas que usa 0015 y faltan',
    coalesce((select string_agg(m, ', ') from missing), 'ninguna'), 'ninguna', not exists (select 1 from missing)
  union all select 12, 'current_user_role() existe', (to_regprocedure('public.current_user_role()') is not null)::text, 'true',
    to_regprocedure('public.current_user_role()') is not null
  union all select 13, 'receipts.status: valores usados',
    coalesce((select string_agg(distinct status::text, ', ') from public.receipts), '(ninguno)'), 'solo activo / anulado',
    not exists (select 1 from public.receipts where status::text not in ('activo', 'anulado'))
  union all select 14, 'Permiso para crear en public y referenciar tablas',
    has_schema_privilege('public', 'CREATE')::text || ' · sin permiso: ' || coalesce((select string_agg(relname, ', ') from owners), 'ninguna'),
    'true · sin permiso: ninguna', has_schema_privilege('public', 'CREATE') and not exists (select 1 from owners)
  union all select 15, 'Roles anon y authenticated existen', (select count(*)::text from pg_roles where rolname in ('anon', 'authenticated')), '2',
    (select count(*) = 2 from pg_roles where rolname in ('anon', 'authenticated'))
  union all select 16, 'Transacciones abiertas hace más de 1 minuto (podrían bloquear)',
    (select count(*)::text from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()
       and backend_type = 'client backend' and xact_start < now() - interval '1 minute'), '0',
    (select count(*) = 0 from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()
       and backend_type = 'client backend' and xact_start < now() - interval '1 minute')
  union all select 20, 'Filas: clientes / préstamos / cuotas / pagos / recibos',
    (select count(*) from public.clients) || ' / ' || (select count(*) from public.loans) || ' / ' || (select count(*) from public.installments)
      || ' / ' || (select count(*) from public.payments) || ' / ' || (select count(*) from public.receipts),
    '(informativo; iguales después)', null
  union all select 21, 'Bandeja 0008: conversaciones / mensajes',
    (select count(*) from public.whatsapp_conversations) || ' / ' || (select count(*) from public.whatsapp_messages), '(informativo; iguales después)', null
  union all select 22, 'Capital disponible (0015 no lo cambia)',
    (select coalesce(sum(case when type in ('aporte', 'pago', 'ajuste') then amount else -amount end), 0)::text from public.capital_transactions),
    '(informativo; igual después)', null
)
select orden, comprobacion, valor, esperado, ok from checks order by orden;
