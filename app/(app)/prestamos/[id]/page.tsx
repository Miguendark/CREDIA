import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { HandCoins, PiggyBank, Receipt, Wallet } from "lucide-react"
import { createClient } from "@/lib/supabase/server"
import { getLoanById, listInstallmentsByLoan } from "@/services/loans.service"
import { listPayments } from "@/services/payments.service"
import { getCurrentStaffUser } from "@/services/users.service"
import { PageHeader } from "@/components/shared/page-header"
import { EmptyState } from "@/components/shared/empty-state"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { MetricCard } from "@/components/dashboard/metric-card"
import { LoanStatusBadge } from "@/components/shared/badges"
import { InstallmentsTable } from "@/components/loans/installments-table"
import { PaymentsTable } from "@/components/payments/payments-table"
import { CancelLoanDialog } from "@/components/loans/cancel-loan-dialog"
import { RescheduleLoanDialog } from "@/components/loans/reschedule-loan-dialog"
import { UncancelLoanDialog } from "@/components/loans/uncancel-loan-dialog"
import { SendWhatsappButton } from "@/components/whatsapp/send-whatsapp-button"
import { formatCurrency, formatDate, formatPercent } from "@/lib/utils/format"
import { INTEREST_TYPE_LABELS } from "@/lib/finance/loan-calculator"
import { formatLoanSchedule } from "@/lib/finance/fixed-days"
import { isReschedulable } from "@/lib/finance/reschedule"
import { isLoanOverdue } from "@/types/domain"
import { CANCEL_REASON_LABELS, loanBalance } from "@/lib/finance/loan-balance"

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params
  const supabase = await createClient()
  const loan = await getLoanById(supabase, id)
  return { title: loan ? `Préstamo ${loan.loan_number}` : "Préstamo" }
}

export default async function PrestamoDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()

  const loan = await getLoanById(supabase, id)
  if (!loan) notFound()

  const [installments, paymentsResult, staffUser] = await Promise.all([
    listInstallmentsByLoan(supabase, id),
    listPayments(supabase, { loanId: id, pageSize: 50 }),
    getCurrentStaffUser(supabase),
  ])

  const isAdminOrSupervisor = staffUser?.role === "admin" || staffUser?.role === "supervisor"
  // cancel_loan: admin o supervisor; uncancel_loan: solo admin (la base lo vuelve a verificar).
  const canCancel = isAdminOrSupervisor && loan.status === "activo"
  const canUncancel = staffUser?.role === "admin" && loan.status === "cancelado"
  const canVoidReceipts = isAdminOrSupervisor
  // La RPC vuelve a verificar rol y cuotas; esto solo decide si mostrar el botón.
  const canReschedule =
    isAdminOrSupervisor &&
    loan.status === "activo" &&
    installments.some((i) => isReschedulable({ ...i, amount_paid: Number(i.amount_paid) }))
  const scheduleLabel = formatLoanSchedule(loan)

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Préstamo ${loan.loan_number}`}
        description={
          <>
            <Link href={`/clientes/${loan.client.id}`} className="hover:underline">
              {loan.client.full_name}
            </Link>
            {" · "}
            {INTEREST_TYPE_LABELS[loan.interest_type]} ({formatPercent(loan.interest_rate)}) ·{" "}
            {scheduleLabel}
          </>
        }
        action={
          <>
            {canReschedule && <RescheduleLoanDialog loan={loan} installments={installments} />}
            {canCancel && (
              <CancelLoanDialog
                loanId={loan.id}
                loanNumber={loan.loan_number}
                unrecovered={Number(loan.outstanding_principal)}
              />
            )}
            {canUncancel && (
              <UncancelLoanDialog
                loanId={loan.id}
                loanNumber={loan.loan_number}
                reason={loan.cancel_reason}
                refundAmount={loan.refund_amount}
              />
            )}
            {loan.status !== "cancelado" && (
              <SendWhatsappButton target={{ type: "loan", id: loan.id }} label="Enviar resumen por WhatsApp" />
            )}
            <Button asChild>
              <Link href={`/pagos/nuevo?loanId=${loan.id}`}>
                <Receipt className="size-4" />
                Registrar pago
              </Link>
            </Button>
          </>
        }
      />

      <div className="flex items-center gap-2">
        <LoanStatusBadge status={loan.status} overdue={isLoanOverdue(loan)} />
        <span className="text-sm text-muted-foreground">
          Inicio {formatDate(loan.start_date)} · Primer pago {formatDate(loan.first_payment_date)}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Capital" value={formatCurrency(loan.principal_amount)} icon={HandCoins} />
        <MetricCard label="Total a pagar" value={formatCurrency(loan.total_amount)} icon={Wallet} />
        <MetricCard label="Pagado" value={formatCurrency(loan.total_paid)} icon={PiggyBank} tone="good" />
        <MetricCard
          label={loan.status === "cancelado" && loan.cancel_reason !== "reembolso" ? "Capital no recuperado" : "Saldo pendiente"}
          value={formatCurrency(loanBalance(loan))}
          icon={Receipt}
          tone="warning"
        />
      </div>

      {loan.status === "cancelado" && (
        <Card className="border-status-critical/30">
          <CardContent className="space-y-1 text-sm">
            <p>
              <span className="font-medium">Cancelado</span>
              {loan.cancel_reason ? ` por ${CANCEL_REASON_LABELS[loan.cancel_reason]}` : " (motivo sin clasificar)"}
              {loan.cancelled_at ? ` el ${formatDate(loan.cancelled_at.slice(0, 10))}` : ""}
            </p>
            {loan.cancel_reason === "reembolso" && loan.refund_amount !== null && (
              <p className="text-muted-foreground">Volvieron a caja {formatCurrency(loan.refund_amount)}.</p>
            )}
            {loan.cancel_note && <p className="text-muted-foreground">Nota: {loan.cancel_note}</p>}
          </CardContent>
        </Card>
      )}

      {loan.notes && (
        <Card>
          <CardContent className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">Observaciones: </span>
            {loan.notes}
          </CardContent>
        </Card>
      )}

      <div>
        <h2 className="mb-3 text-lg font-semibold">Cuotas</h2>
        <InstallmentsTable items={installments} loanId={loan.id} />
      </div>

      <div>
        <h2 className="mb-3 text-lg font-semibold">Pagos</h2>
        {paymentsResult.items.length === 0 ? (
          <EmptyState icon={Receipt} title="Sin pagos registrados" />
        ) : (
          <PaymentsTable items={paymentsResult.items} showClient={false} canVoidReceipts={canVoidReceipts} />
        )}
      </div>
    </div>
  )
}
