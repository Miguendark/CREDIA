/**
 * Textos de los mensajes de WhatsApp para clientes. Funciones puras: el
 * servidor las llama con datos leídos de la base, nunca con lo que manda el
 * navegador.
 *
 * Reglas (acordadas con CREDIA):
 * - Saludo según la hora de RD: "Buenos días" (antes de 12:00), "Buenas
 *   tardes" (12:00 a 18:59), "Buenas noches" (19:00 en adelante).
 * - Trato de "usted". Al cliente siempre "CREDIA" (nunca "NEXA").
 * - Solo el primer nombre, con mayúscula inicial.
 * - Nunca se muestra el saldo pendiente.
 * - Firma: línea en blanco y "Atentamente, CREDIA."
 */
import { formatCurrency, formatDate } from "@/lib/utils/format"

export const BUSINESS_NAME = "CREDIA"
export const SIGNATURE = `\n\nAtentamente, ${BUSINESS_NAME}.`
export const SHARE_LINK_DAYS = 7
/** Igual que en Finanzas y en register_payment: un saldo de RD$0.01 o menos cuenta como cero. */
export const CENT_TOLERANCE = 0.01

const rdHour = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Santo_Domingo",
  hour: "numeric",
  hourCycle: "h23",
})

/** Saludo según la hora de República Dominicana. */
export function greetingRD(now: Date = new Date()): string {
  const hour = Number(rdHour.formatToParts(now).find((p) => p.type === "hour")?.value ?? 0) % 24
  if (hour < 12) return "Buenos días"
  if (hour < 19) return "Buenas tardes"
  return "Buenas noches"
}

/** "MARÍA DEL CARMEN pérez" → "María". */
export function firstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0] ?? ""
  if (!first) return ""
  return first.charAt(0).toLocaleUpperCase("es-DO") + first.slice(1).toLocaleLowerCase("es-DO")
}

/** "Buenos días, Carlos." */
function opening(fullName: string, now: Date): string {
  const name = firstName(fullName)
  return name ? `${greetingRD(now)}, ${name}.` : `${greetingRD(now)}.`
}

/** "Cuota 3 de 6" → "cuota 3 de 6"; "Abono a cuota 3 de 6" → "abono a cuota 3 de 6". */
function lowerFirst(text: string): string {
  return text.charAt(0).toLocaleLowerCase("es-DO") + text.slice(1)
}

function joinLoans(loanNumbers: string[]): string {
  if (loanNumbers.length <= 1) return loanNumbers[0] ?? ""
  return `${loanNumbers.slice(0, -1).join(", ")} y ${loanNumbers[loanNumbers.length - 1]}`
}

// 1. Pago --------------------------------------------------------------------

export interface ReceiptMessageInput {
  clientName: string
  amountPaid: number
  loanNumber: string
  /** Etiqueta del recibo: "Cuota 3 de 6", "Cuotas 4 y 5 de 12", "Abono a cuota 3 de 6"… */
  installmentsLabel: string
  /** El préstamo quedó saldado con este pago (saldo ≤ RD$0.01). No se muestra el saldo. */
  paidOff: boolean
  nextPaymentDate: string | null
  /** Enlace al comprobante. Por ahora apagado (null): ver receiptLinkEnabled(). */
  url?: string | null
  now?: Date
}

export function receiptMessage(r: ReceiptMessageInput): string {
  const now = r.now ?? new Date()
  let text =
    `${opening(r.clientName, now)} Le confirmamos su pago de ${formatCurrency(r.amountPaid)} ` +
    `al préstamo ${r.loanNumber} (${lowerFirst(r.installmentsLabel)}).`
  if (r.paidOff) {
    text += " Con este pago su préstamo queda saldado. ¡Gracias por su confianza!"
  } else {
    if (r.nextPaymentDate) text += ` Su próxima cuota vence el ${formatDate(r.nextPaymentDate)}.`
    text += " Gracias por su pago."
  }
  if (r.url) text += `\n\nPuede ver su comprobante aquí (disponible por ${SHARE_LINK_DAYS} días): ${r.url}`
  return text + SIGNATURE
}

// 2, 3 y 4. Recordatorio previo, vence hoy y atrasada --------------------------

export interface InstallmentReminderInput {
  clientName: string
  loanNumber: string
  installmentNumber: number
  remainingAmount: number
  dueDate: string
  today: string
  now?: Date
}

export function installmentReminderMessage(r: InstallmentReminderInput): string {
  const open = opening(r.clientName, r.now ?? new Date())
  const amount = formatCurrency(r.remainingAmount)
  let text: string
  if (r.dueDate > r.today) {
    text = `${open} Le recordamos que la cuota ${r.installmentNumber} de su préstamo ${r.loanNumber}, por ${amount}, vence el ${formatDate(r.dueDate)}.`
  } else if (r.dueDate === r.today) {
    text = `${open} Le recordamos que hoy vence la cuota ${r.installmentNumber} de su préstamo ${r.loanNumber}, por ${amount}.`
  } else {
    text =
      `${open} Le informamos que la cuota ${r.installmentNumber} de su préstamo ${r.loanNumber}, por ${amount}, ` +
      `venció el ${formatDate(r.dueDate)}. Le agradecemos ponerse al día a la mayor brevedad. ` +
      `Si ya realizó el pago, por favor ignore este mensaje.`
  }
  return text + SIGNATURE
}

// 5. Morosos -------------------------------------------------------------------

export interface OverdueInstallment {
  loanNumber: string
  installmentNumber: number
  remainingAmount: number
  dueDate: string
}

export interface OverdueClientInput {
  clientName: string
  overdue: OverdueInstallment[]
  today: string
  now?: Date
}

/**
 * Cliente con cuotas vencidas. Con una sola cuota vencida se usa el mensaje
 * de cuota atrasada (4); con varias, el resumen por préstamo (5).
 */
export function overdueClientMessage(r: OverdueClientInput): string {
  const now = r.now ?? new Date()
  if (r.overdue.length === 1) {
    const i = r.overdue[0]
    return installmentReminderMessage({
      clientName: r.clientName,
      loanNumber: i.loanNumber,
      installmentNumber: i.installmentNumber,
      remainingAmount: i.remainingAmount,
      dueDate: i.dueDate,
      today: r.today,
      now,
    })
  }
  const loans = [...new Set(r.overdue.map((i) => i.loanNumber))].sort()
  const total = Math.round(r.overdue.reduce((sum, i) => sum + i.remainingAmount, 0) * 100) / 100
  const subject = loans.length === 1 ? `su préstamo ${loans[0]} tiene` : `sus préstamos ${joinLoans(loans)} tienen`
  return (
    `${opening(r.clientName, now)} Le informamos que ${subject} ${r.overdue.length} cuotas vencidas ` +
    `por un total de ${formatCurrency(total)}. Le agradecemos comunicarse con nosotros para ponerse al día.` +
    SIGNATURE
  )
}

// 6. Resumen del préstamo ----------------------------------------------------

export interface LoanSummaryInput {
  clientName: string
  loanNumber: string
  paidInstallments: number
  totalInstallments: number
  /** El préstamo está saldado (saldo ≤ RD$0.01 o estado pagado). No se muestra el saldo. */
  paidOff: boolean
  /** Primera cuota sin pagar (la de menor número), aunque esté vencida. */
  next: { number: number; amount: number; dueDate: string } | null
  today: string
  now?: Date
}

export function loanSummaryMessage(r: LoanSummaryInput): string {
  let text =
    `${opening(r.clientName, r.now ?? new Date())} Le compartimos el estado de su préstamo ${r.loanNumber}: ` +
    `lleva ${r.paidInstallments} de ${r.totalInstallments} cuotas pagadas.`
  if (r.paidOff || !r.next) {
    text += " Su préstamo está saldado. ¡Gracias por su confianza!"
  } else if (r.next.dueDate >= r.today) {
    text += ` Su próxima cuota, por ${formatCurrency(r.next.amount)}, vence el ${formatDate(r.next.dueDate)}.`
  } else {
    text += ` Su cuota ${r.next.number}, por ${formatCurrency(r.next.amount)}, venció el ${formatDate(r.next.dueDate)}.`
  }
  return text + SIGNATURE
}

// 7. Mensaje general del cliente ----------------------------------------------

export function generalClientMessage(clientName: string, now: Date = new Date()): string {
  return `${opening(clientName, now)} Le saluda ${BUSINESS_NAME}.` + SIGNATURE
}
