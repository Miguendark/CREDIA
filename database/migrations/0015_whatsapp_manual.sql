-- NEXA — Migración 0015: WhatsApp fase A — envío manual (wa.me) y enlace
-- seguro del comprobante
--
-- ADITIVA. Crea tipos, dos tablas nuevas y tres funciones. No modifica
-- tablas, vistas ni funciones existentes: no toca whatsapp_conversations ni
-- whatsapp_messages (bandeja de la 0008), receipts, create_receipt,
-- register_payment ni ninguna otra. Solo LEE de clients/loans/installments/
-- receipts. No borra datos.
--
-- 1) whatsapp_sends: registro de cada envío por WhatsApp. En la fase A el
--    canal es "manual" (se abre wa.me con el mensaje escrito) y el estado
--    queda "generado": NEXA no puede saber si el usuario pulsó Enviar en
--    WhatsApp. Las columnas de la fase B (Cloud API: estado de entrega,
--    reintentos, id de Meta) ya existen para no alterar la tabla después.
--    Nadie escribe directo: solo log_whatsapp_send (y en la fase B, el
--    servidor con service_role).
-- 2) receipt_share_links: enlace público al comprobante, que expira a los
--    7 días. El token lo genera el servidor (256 bits aleatorios) y aquí
--    solo se guarda su hash SHA-256: ni un admin con acceso a la base puede
--    reconstruir un enlace. Nadie lee esta tabla directamente.
-- 3) get_shared_receipt(token): la ÚNICA función que puede llamar un
--    visitante sin sesión (anon). Devuelve solo los datos impresos en el
--    comprobante (sin cédula, teléfono, dirección, código interno ni otros
--    préstamos) y nada si el enlace no existe, expiró o fue revocado.
--
-- Permisos: igual que los recibos (0010). Admin/supervisor pueden compartir
-- cualquier comprobante; un cobrador solo los que cobró o generó. Cualquier
-- usuario del staff puede registrar un envío manual de cobro o de préstamo
-- (todos ven Cobros y los préstamos).
--
-- Reversa: 0015_down.sql (se niega si ya hay envíos o enlaces registrados).

begin;

-- =========================================================================
-- Tipos
-- =========================================================================
create type public.whatsapp_send_kind as enum (
  -- Fase A (manual)
  'comprobante',
  'cobro_manual',
  'prestamo_manual',
  -- Fase B (automáticos, plantillas de Meta)
  'prestamo_nuevo',
  'recordatorio_previo',
  'recordatorio_hoy',
  'atraso_1',
  'atraso_3',
  'atraso_7',
  'cambio_fecha',
  'prestamo_pagado'
);

create type public.whatsapp_send_status as enum (
  'generado',   -- manual: se abrió wa.me con el mensaje
  'pendiente',  -- fase B: en cola
  'enviado',
  'entregado',
  'leido',
  'fallido'
);

create type public.whatsapp_channel as enum ('manual', 'api');

-- =========================================================================
-- 1) whatsapp_sends
-- =========================================================================
create table public.whatsapp_sends (
  id uuid primary key default gen_random_uuid(),
  kind public.whatsapp_send_kind not null,
  channel public.whatsapp_channel not null,
  status public.whatsapp_send_status not null,
  client_id uuid not null references public.clients (id) on delete restrict,
  loan_id uuid references public.loans (id) on delete restrict,
  installment_id uuid references public.installments (id) on delete restrict,
  receipt_id uuid references public.receipts (id) on delete restrict,
  -- Número normalizado: 1 + 809/829/849 + 7 dígitos.
  phone text not null check (phone ~ '^1(809|829|849)[0-9]{7}$'),
  -- Texto enviado. El enlace del comprobante se guarda sin su token.
  body text not null check (length(btrim(body)) between 1 and 2000),
  created_by uuid references public.users (id),
  created_at timestamptz not null default now(),
  -- Fase B (Cloud API)
  template_name text,
  meta_message_id text,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  scheduled_for timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  failed_at timestamptz,
  constraint whatsapp_sends_manual_status check (channel <> 'manual' or status = 'generado')
);

comment on table public.whatsapp_sends is 'Envíos por WhatsApp (manual con wa.me en la fase A; Cloud API en la fase B). No se edita a mano ni se borra.';
comment on column public.whatsapp_sends.status is 'generado = manual (se abrió wa.me). pendiente/enviado/entregado/leido/fallido = Cloud API (fase B).';

create index whatsapp_sends_created_at_idx on public.whatsapp_sends (created_at desc);
create index whatsapp_sends_client_id_idx on public.whatsapp_sends (client_id);
create index whatsapp_sends_loan_id_idx on public.whatsapp_sends (loan_id);
create index whatsapp_sends_created_by_idx on public.whatsapp_sends (created_by);
create index whatsapp_sends_queue_idx on public.whatsapp_sends (status) where status in ('pendiente', 'fallido');
create unique index whatsapp_sends_meta_message_id_idx on public.whatsapp_sends (meta_message_id)
  where meta_message_id is not null;

alter table public.whatsapp_sends enable row level security;

create policy whatsapp_sends_select_admin_supervisor on public.whatsapp_sends
  for select using (public.current_user_role() in ('admin', 'supervisor'));

create policy whatsapp_sends_select_own_cobrador on public.whatsapp_sends
  for select using (public.current_user_role() = 'cobrador' and created_by = auth.uid());

revoke all on public.whatsapp_sends from anon, authenticated;
grant select on public.whatsapp_sends to authenticated;

-- =========================================================================
-- 2) receipt_share_links
-- =========================================================================
create table public.receipt_share_links (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null references public.receipts (id) on delete restrict,
  token_hash bytea not null unique check (length(token_hash) = 32),
  expires_at timestamptz not null,
  created_by uuid references public.users (id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.users (id),
  constraint receipt_share_links_expiry check (expires_at > created_at)
);

comment on table public.receipt_share_links is 'Enlaces públicos a comprobantes (expiran). Solo se guarda el SHA-256 del token. Nadie la lee directo: get_shared_receipt.';

create index receipt_share_links_receipt_id_idx on public.receipt_share_links (receipt_id);

alter table public.receipt_share_links enable row level security;
-- Sin políticas: nadie la lee ni la escribe directamente.
revoke all on public.receipt_share_links from anon, authenticated;

-- =========================================================================
-- create_receipt_share_link — guarda el hash del token que generó el
-- servidor y devuelve la fecha de expiración (7 días).
-- =========================================================================
create or replace function public.create_receipt_share_link(
  p_receipt_id uuid,
  p_token text
)
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := coalesce(public.current_user_role()::text, '');
  v_receipt public.receipts;
  v_expires timestamptz := now() + interval '7 days';
begin
  if v_role not in ('admin', 'supervisor', 'cobrador') then
    raise exception 'No tienes permiso para compartir comprobantes';
  end if;

  -- 32 bytes aleatorios en base64url = 43 caracteres.
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43,128}$' then
    raise exception 'Token de enlace inválido';
  end if;

  select * into v_receipt from public.receipts where id = p_receipt_id;
  if not found then
    raise exception 'El comprobante no existe';
  end if;
  if v_role = 'cobrador' and v_receipt.collector_id is distinct from auth.uid()
     and v_receipt.created_by is distinct from auth.uid() then
    raise exception 'Solo puedes compartir comprobantes de pagos que tú cobraste';
  end if;
  if v_receipt.status <> 'activo' then
    raise exception 'Un comprobante anulado no se puede compartir';
  end if;

  insert into public.receipt_share_links (receipt_id, token_hash, expires_at, created_by)
  values (p_receipt_id, sha256(convert_to(p_token, 'UTF8')), v_expires, auth.uid());

  insert into public.audit_logs (user_id, action, entity, entity_id, description)
  values (auth.uid(), 'compartir_recibo', 'receipts', p_receipt_id,
    'Enlace del recibo ' || v_receipt.receipt_number || ' creado (vence ' ||
    to_char(v_expires at time zone 'America/Santo_Domingo', 'DD/MM/YYYY HH24:MI') || ')');

  return v_expires;
end;
$$;

-- =========================================================================
-- get_shared_receipt — pública (anon). Solo los datos del comprobante.
-- =========================================================================
create or replace function public.get_shared_receipt(p_token text)
returns table (
  receipt_number text,
  client_name text,
  loan_number text,
  amount_paid numeric,
  installments_label text,
  total_installments integer,
  installments_paid_count integer,
  outstanding_balance numeric,
  next_payment_date date,
  collector_name text,
  payment_date date,
  issued_at timestamptz,
  is_voided boolean,
  link_expires_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43,128}$' then
    return;
  end if;

  return query
    select r.receipt_number, r.client_name, r.loan_number, r.amount_paid, r.installments_label,
           r.total_installments, r.installments_paid_count, r.outstanding_balance, r.next_payment_date,
           r.collector_name, r.payment_date, r.created_at, r.status = 'anulado', l.expires_at
      from public.receipt_share_links l
      join public.receipts r on r.id = l.receipt_id
     where l.token_hash = sha256(convert_to(p_token, 'UTF8'))
       and l.revoked_at is null
       and l.expires_at > now();
end;
$$;

-- =========================================================================
-- log_whatsapp_send — registra un envío manual (wa.me). Valida que los ids
-- sean coherentes entre sí; el texto lo arma el servidor.
-- =========================================================================
create or replace function public.log_whatsapp_send(
  p_kind public.whatsapp_send_kind,
  p_phone text,
  p_body text,
  p_client_id uuid,
  p_loan_id uuid default null,
  p_installment_id uuid default null,
  p_receipt_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := coalesce(public.current_user_role()::text, '');
  v_receipt public.receipts;
  v_loan_client uuid;
  v_installment_loan uuid;
  v_id uuid;
  v_label text;
begin
  if v_role not in ('admin', 'supervisor', 'cobrador') then
    raise exception 'No tienes permiso para registrar envíos por WhatsApp';
  end if;

  if p_kind not in ('comprobante', 'cobro_manual', 'prestamo_manual') then
    raise exception 'Tipo de envío no permitido para envío manual';
  end if;
  if p_phone is null or p_phone !~ '^1(809|829|849)[0-9]{7}$' then
    raise exception 'Número de WhatsApp no válido (debe ser 809, 829 u 849)';
  end if;
  if p_body is null or length(btrim(p_body)) = 0 or length(p_body) > 2000 then
    raise exception 'El mensaje está vacío o es demasiado largo';
  end if;
  if not exists (select 1 from public.clients where id = p_client_id) then
    raise exception 'El cliente no existe';
  end if;

  if p_loan_id is not null then
    select client_id into v_loan_client from public.loans where id = p_loan_id;
    if v_loan_client is distinct from p_client_id then
      raise exception 'El préstamo no corresponde al cliente';
    end if;
  end if;

  if p_installment_id is not null then
    select loan_id into v_installment_loan from public.installments where id = p_installment_id;
    if p_loan_id is null or v_installment_loan is distinct from p_loan_id then
      raise exception 'La cuota no corresponde al préstamo';
    end if;
  end if;

  if p_kind = 'comprobante' then
    if p_receipt_id is null then
      raise exception 'Falta el comprobante';
    end if;
    select * into v_receipt from public.receipts where id = p_receipt_id;
    if not found or v_receipt.client_id <> p_client_id or v_receipt.loan_id is distinct from p_loan_id then
      raise exception 'El comprobante no corresponde al cliente o al préstamo';
    end if;
    if v_role = 'cobrador' and v_receipt.collector_id is distinct from auth.uid()
       and v_receipt.created_by is distinct from auth.uid() then
      raise exception 'Solo puedes compartir comprobantes de pagos que tú cobraste';
    end if;
    if v_receipt.status <> 'activo' then
      raise exception 'Un comprobante anulado no se puede compartir';
    end if;
  elsif p_kind = 'prestamo_manual' and p_loan_id is null then
    raise exception 'Falta el préstamo';
  elsif p_receipt_id is not null then
    raise exception 'Solo el envío de comprobante lleva comprobante';
  end if;

  insert into public.whatsapp_sends (kind, channel, status, client_id, loan_id, installment_id, receipt_id,
                                     phone, body, created_by)
  values (p_kind, 'manual', 'generado', p_client_id, p_loan_id, p_installment_id, p_receipt_id,
          p_phone, p_body, auth.uid())
  returning id into v_id;

  v_label := case p_kind
    when 'comprobante' then 'comprobante ' || v_receipt.receipt_number
    when 'prestamo_manual' then 'resumen del préstamo'
    else 'recordatorio de cobro'
  end;

  insert into public.audit_logs (user_id, action, entity, entity_id, description)
  values (auth.uid(), 'enviar_whatsapp', 'whatsapp_sends', v_id,
    'WhatsApp manual (' || v_label || ') al +' || p_phone);

  return v_id;
end;
$$;

revoke execute on function public.create_receipt_share_link(uuid, text) from public, anon;
revoke execute on function public.log_whatsapp_send(public.whatsapp_send_kind, text, text, uuid, uuid, uuid, uuid) from public, anon;
revoke execute on function public.get_shared_receipt(text) from public;

grant execute on function public.create_receipt_share_link(uuid, text) to authenticated;
grant execute on function public.log_whatsapp_send(public.whatsapp_send_kind, text, text, uuid, uuid, uuid, uuid) to authenticated;
grant execute on function public.get_shared_receipt(text) to anon, authenticated;

commit;
