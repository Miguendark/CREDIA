-- NEXA — Reversa de la migración 0015 (WhatsApp fase A: envío manual y
-- enlace seguro del comprobante)
--
-- Elimina lo agregado por 0015_whatsapp_manual.sql. No hace DELETE ni
-- TRUNCATE.
--
-- SALVAGUARDA: si existe CUALQUIER envío registrado o enlace de comprobante
-- (incluidos los vencidos, que también son historial), el script se DETIENE
-- sin cambiar nada. Borrar las tablas haría perder esos registros.
--
-- Los registros de audit_logs no se borran.
--
-- No ejecutar contra producción sin respaldo previo y aprobación explícita.

begin;

do $$
declare
  v_sends integer;
  v_links integer;
begin
  -- Bloquea las tablas para que nadie registre algo entre la revisión y el borrado.
  lock table public.whatsapp_sends, public.receipt_share_links in exclusive mode;
  select count(*) into v_sends from public.whatsapp_sends;
  select count(*) into v_links from public.receipt_share_links;
  if v_sends > 0 or v_links > 0 then
    raise exception 'Reversa cancelada: hay % envío(s) por WhatsApp y % enlace(s) de comprobante registrados. No se cambió nada.',
      v_sends, v_links;
  end if;
end;
$$;

drop function if exists public.log_whatsapp_send(public.whatsapp_send_kind, text, text, uuid, uuid, uuid, uuid);
drop function if exists public.get_shared_receipt(text);
drop function if exists public.create_receipt_share_link(uuid, text);

drop table if exists public.receipt_share_links;
drop table if exists public.whatsapp_sends;

drop type if exists public.whatsapp_channel;
drop type if exists public.whatsapp_send_status;
drop type if exists public.whatsapp_send_kind;

commit;
