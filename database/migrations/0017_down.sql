-- NEXA — Reversa de la migración 0017.
--
-- Vuelve a insertar, idénticas (mismos ids, códigos y fechas), todas las
-- filas que borró la 0017, en orden inverso, y quita el gasto de la caja
-- fuerte que creó. Correr ANTES de 0016_down.sql.
--
-- Se niega a correr si el gasto de la caja fuerte ya tiene recibo o fue
-- anulado (eso lo hizo un usuario después de la 0017).

begin;

do $$
begin
  if exists (
    select 1 from public.expenses e
    join migration_backup.m0017 b on b.table_name = 'expenses_created' and (b.row_data ->> 'id')::uuid = e.id
    where e.receipt_path is not null or e.voided_at is not null
  ) then
    raise exception '0017_down: el gasto de la caja fuerte fue modificado (recibo o anulación) después de la 0017. No se revierte.';
  end if;
end;
$$;

delete from public.expenses e
  using migration_backup.m0017 b
  where b.table_name = 'expenses_created' and (b.row_data ->> 'id')::uuid = e.id;

insert into public.clients
  select (jsonb_populate_record(null::public.clients, row_data)).* from migration_backup.m0017 where table_name = 'clients';

-- Las conversaciones existen todavía (client_id quedó en NULL): se restaura el vínculo.
update public.whatsapp_conversations c
  set client_id = (b.row_data ->> 'client_id')::uuid
  from migration_backup.m0017 b
  where b.table_name = 'whatsapp_conversations' and (b.row_data ->> 'id')::uuid = c.id;

insert into public.loans
  select (jsonb_populate_record(null::public.loans, row_data)).* from migration_backup.m0017 where table_name = 'loans';
insert into public.loan_writeoffs
  select (jsonb_populate_record(null::public.loan_writeoffs, row_data)).* from migration_backup.m0017 where table_name = 'loan_writeoffs';
insert into public.installments
  select (jsonb_populate_record(null::public.installments, row_data)).* from migration_backup.m0017 where table_name = 'installments';
insert into public.capital_transactions
  select (jsonb_populate_record(null::public.capital_transactions, row_data)).* from migration_backup.m0017 where table_name = 'capital_transactions';
insert into public.payments
  select (jsonb_populate_record(null::public.payments, row_data)).* from migration_backup.m0017 where table_name = 'payments';
insert into public.receipts
  select (jsonb_populate_record(null::public.receipts, row_data)).* from migration_backup.m0017 where table_name = 'receipts';
insert into public.receipt_share_links
  select (jsonb_populate_record(null::public.receipt_share_links, row_data)).* from migration_backup.m0017 where table_name = 'receipt_share_links';
insert into public.whatsapp_sends
  select (jsonb_populate_record(null::public.whatsapp_sends, row_data)).* from migration_backup.m0017 where table_name = 'whatsapp_sends';

delete from public.audit_logs
  where description like 'Migración 0017:%'
    and action in ('convertir_retiro_en_gasto', 'migracion_borrar_cliente_prueba');

drop table migration_backup.m0017;

commit;
