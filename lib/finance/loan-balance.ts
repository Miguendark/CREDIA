/**
 * Saldo y próximo pago que se MUESTRAN de un préstamo, según su estado y
 * el motivo de cancelación (migración 0016). Las columnas outstanding_* de
 * la base no se tocan al cancelar; esto solo decide qué se enseña.
 *
 * - Cancelado por Reembolso: saldo RD$0, sin próximo pago, y no cuenta en
 *   "Total prestado" / "Intereses pactados" del cliente (el dinero volvió).
 * - Cancelado por Incobrable (o cancelado antiguo sin motivo): saldo = capital
 *   no recuperado (outstanding_principal), sin próximo pago.
 * - Activo / pagado: capital + interés pendientes, como siempre.
 */
import type { LoanCancelReason, LoanStatus } from "@/types/database.types"
import { round2 } from "./round"

export interface BalanceLoan {
  status: LoanStatus
  cancel_reason: LoanCancelReason | null
  outstanding_principal: number
  outstanding_interest: number
  next_payment_date: string | null
}

export function isRefunded(loan: Pick<BalanceLoan, "status" | "cancel_reason">): boolean {
  return loan.status === "cancelado" && loan.cancel_reason === "reembolso"
}

export function loanBalance(loan: BalanceLoan): number {
  if (loan.status === "cancelado") {
    return loan.cancel_reason === "reembolso" ? 0 : round2(Number(loan.outstanding_principal))
  }
  return round2(Number(loan.outstanding_principal) + Number(loan.outstanding_interest))
}

export function loanNextPayment(loan: Pick<BalanceLoan, "status" | "next_payment_date">): string | null {
  return loan.status === "cancelado" ? null : loan.next_payment_date
}

/** Préstamos que cuentan en "Total prestado" e "Intereses pactados". */
export function countsAsLent(loan: Pick<BalanceLoan, "status" | "cancel_reason">): boolean {
  return !isRefunded(loan)
}

export const CANCEL_REASON_LABELS: Record<LoanCancelReason, string> = {
  reembolso: "Reembolso",
  incobrable: "Incobrable",
}
