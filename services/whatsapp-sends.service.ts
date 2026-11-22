import { randomBytes } from "node:crypto"
import type { TypedSupabaseClient } from "@/lib/supabase/types"
import { todayRD } from "@/lib/utils/date"
import { buildWaMeUrl, formatDRPhone, pickClientWhatsapp } from "@/lib/whatsapp/phone"
import {
  CENT_TOLERANCE,
  installmentReminderMessage,
  loanSummaryMessage,
  overdueClientMessage,
  receiptMessage,
} from "@/lib/whatsapp/messages"
import type { WhatsappSendKind } from "@/types/database.types"

/**
 * Envío manual por WhatsApp (fase A): el servidor lee los datos reales, arma
 * el mensaje, lo registra en whatsapp_sends (RPC log_whatsapp_send) y
 * devuelve el enlace wa.me para abrirlo. No envía nada por sí mismo.
 */

/**
 * Enlace público al comprobante dentro del mensaje: programado pero APAGADO.
 * Para activarlo, poner WHATSAPP_RECEIPT_LINK_ENABLED=true en las variables
 * de entorno (Vercel / .env.pruebas.local). Apagado no se crea ningún enlace.
 */
export function receiptLinkEnabled(): boolean {
  return process.env.WHATSAPP_RECEIPT_LINK_ENABLED === "true"
}

export type WhatsappTarget =
  | { type: "receipt"; id: string }
  | { type: "installment"; id: string }
  | { type: "overdue_client"; id: string }
  | { type: "loan"; id: string }

export interface PreparedWhatsappSend {
  url: string
  phoneLabel: string
}

interface ClientContact {
  id: string
  full_name: string
  phone: string | null
  whatsapp: string | null
}

function requirePhone(client: ClientContact): string {
  const phone = pickClientWhatsapp(client)
  if (!phone) {
    throw new Error(
      `${client.full_name} no tiene un número de WhatsApp válido de RD (809, 829 u 849). Corrígelo en la ficha del cliente.`
    )
  }
  return phone
}

async function logSend(
  supabase: TypedSupabaseClient,
  args: {
    kind: WhatsappSendKind
    phone: string
    body: string
    clientId: string
    loanId?: string | null
    installmentId?: string | null
    receiptId?: string | null
  }
) {
  const { error } = await supabase.rpc("log_whatsapp_send", {
    p_kind: args.kind,
    p_phone: args.phone,
    p_body: args.body,
    p_client_id: args.clientId,
    p_loan_id: args.loanId ?? null,
    p_installment_id: args.installmentId ?? null,
    p_receipt_id: args.receiptId ?? null,
  })
  if (error) throw new Error(error.message)
}

async function getClient(supabase: TypedSupabaseClient, clientId: string): Promise<ClientContact> {
  const { data, error } = await supabase
    .from("clients")
    .select("id, full_name, phone, whatsapp")
    .eq("id", clientId)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error("El cliente no existe")
  return data
}

async function prepareReceipt(supabase: TypedSupabaseClient, receiptId: string, siteUrl: string) {
  const { data: receipt, error } = await supabase.from("receipts").select("*").eq("id", receiptId).maybeSingle()
  if (error) throw error
  if (!receipt) throw new Error("El comprobante no existe o no tienes acceso a él")
  if (receipt.status !== "activo") throw new Error("Un comprobante anulado no se puede compartir")

  const client = await getClient(supabase, receipt.client_id)
  const phone = requirePhone(client)
  const now = new Date()

  // Enlace al comprobante (apagado por ahora). 32 bytes aleatorios; en la base solo queda su SHA-256.
  let token: string | null = null
  if (receiptLinkEnabled()) {
    token = randomBytes(32).toString("base64url")
    const { error: linkError } = await supabase.rpc("create_receipt_share_link", {
      p_receipt_id: receipt.id,
      p_token: token,
    })
    if (linkError) throw new Error(linkError.message)
  }

  const base = siteUrl.replace(/\/+$/, "")
  const message = (url: string | null) =>
    receiptMessage({
      clientName: client.full_name,
      amountPaid: Number(receipt.amount_paid),
      loanNumber: receipt.loan_number,
      installmentsLabel: receipt.installments_label,
      paidOff: Number(receipt.outstanding_balance) <= CENT_TOLERANCE,
      nextPaymentDate: receipt.next_payment_date,
      url,
      now,
    })

  // En el registro se guarda el mensaje SIN el token: el enlace solo lo tiene el cliente.
  await logSend(supabase, {
    kind: "comprobante",
    phone,
    body: message(token ? `${base}/r/…` : null),
    clientId: client.id,
    loanId: receipt.loan_id,
    receiptId: receipt.id,
  })
  return { phone, text: message(token ? `${base}/r/${token}` : null) }
}

async function prepareInstallment(supabase: TypedSupabaseClient, installmentId: string) {
  const { data, error } = await supabase
    .from("installments")
    .select(
      "id, installment_number, due_date, remaining_amount, status, loan:loans!inner(id, loan_number, status, client:clients!inner(id, full_name, phone, whatsapp))"
    )
    .eq("id", installmentId)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error("La cuota no existe")

  const row = data as unknown as {
    id: string
    installment_number: number
    due_date: string
    remaining_amount: number
    status: string
    loan: { id: string; loan_number: string; status: string; client: ClientContact }
  }
  if (row.status === "pagada") throw new Error("Esta cuota ya está pagada")

  const phone = requirePhone(row.loan.client)
  const text = installmentReminderMessage({
    clientName: row.loan.client.full_name,
    loanNumber: row.loan.loan_number,
    installmentNumber: row.installment_number,
    remainingAmount: Number(row.remaining_amount),
    dueDate: row.due_date,
    today: todayRD(),
  })
  await logSend(supabase, {
    kind: "cobro_manual",
    phone,
    body: text,
    clientId: row.loan.client.id,
    loanId: row.loan.id,
    installmentId: row.id,
  })
  return { phone, text }
}

async function prepareOverdueClient(supabase: TypedSupabaseClient, clientId: string) {
  const client = await getClient(supabase, clientId)
  const phone = requirePhone(client)
  const today = todayRD()

  // Mismo criterio que la pantalla de Cobros: cuotas pendientes/parciales vencidas de préstamos activos.
  const { data, error } = await supabase
    .from("installments")
    .select("installment_number, due_date, remaining_amount, loan:loans!inner(loan_number, client_id, status)")
    .in("status", ["pendiente", "parcial"])
    .lt("due_date", today)
    .eq("loan.status", "activo")
    .eq("loan.client_id", clientId)
    .order("due_date", { ascending: true })
  if (error) throw error
  if (!data || data.length === 0) throw new Error(`${client.full_name} no tiene cuotas vencidas`)

  const rows = data as unknown as {
    installment_number: number
    due_date: string
    remaining_amount: number
    loan: { loan_number: string }
  }[]
  const text = overdueClientMessage({
    clientName: client.full_name,
    overdue: rows.map((i) => ({
      loanNumber: i.loan.loan_number,
      installmentNumber: i.installment_number,
      remainingAmount: Number(i.remaining_amount),
      dueDate: i.due_date,
    })),
    today,
  })
  await logSend(supabase, { kind: "cobro_manual", phone, body: text, clientId: client.id })
  return { phone, text }
}

async function prepareLoan(supabase: TypedSupabaseClient, loanId: string) {
  const { data: loan, error } = await supabase
    .from("loans")
    .select(
      "id, loan_number, status, number_of_installments, outstanding_principal, outstanding_interest, client:clients!inner(id, full_name, phone, whatsapp)"
    )
    .eq("id", loanId)
    .maybeSingle()
  if (error) throw error
  if (!loan) throw new Error("El préstamo no existe")
  if (loan.status === "cancelado") throw new Error("No se envía el resumen de un préstamo cancelado")

  const client = loan.client as unknown as ClientContact
  const phone = requirePhone(client)

  const { data: installments, error: instError } = await supabase
    .from("installments")
    .select("installment_number, due_date, remaining_amount, status")
    .eq("loan_id", loanId)
    .order("installment_number", { ascending: true })
  if (instError) throw instError

  const unpaid = (installments ?? []).filter((i) => i.status !== "pagada")
  // La primera cuota sin pagar (aunque esté vencida). El saldo nunca se muestra.
  const next = unpaid[0] ?? null
  const paidOff =
    loan.status === "pagado" ||
    Number(loan.outstanding_principal) + Number(loan.outstanding_interest) <= CENT_TOLERANCE

  const text = loanSummaryMessage({
    clientName: client.full_name,
    loanNumber: loan.loan_number,
    paidInstallments: (installments ?? []).length - unpaid.length,
    totalInstallments: loan.number_of_installments,
    paidOff,
    next: next
      ? { number: next.installment_number, amount: Number(next.remaining_amount), dueDate: next.due_date }
      : null,
    today: todayRD(),
  })
  await logSend(supabase, { kind: "prestamo_manual", phone, body: text, clientId: client.id, loanId: loan.id })
  return { phone, text }
}

export async function prepareWhatsappSend(
  supabase: TypedSupabaseClient,
  target: WhatsappTarget,
  siteUrl: string
): Promise<PreparedWhatsappSend> {
  const { phone, text } =
    target.type === "receipt"
      ? await prepareReceipt(supabase, target.id, siteUrl)
      : target.type === "installment"
        ? await prepareInstallment(supabase, target.id)
        : target.type === "overdue_client"
          ? await prepareOverdueClient(supabase, target.id)
          : await prepareLoan(supabase, target.id)
  return { url: buildWaMeUrl(phone, text), phoneLabel: formatDRPhone(phone) }
}
