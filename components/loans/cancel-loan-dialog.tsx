"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Ban, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { cancelLoanAction } from "@/app/(app)/prestamos/actions"
import { formatCurrency } from "@/lib/utils/format"
import { cn } from "@/lib/utils"
import type { LoanCancelReason } from "@/types/database.types"

const REASONS: { value: LoanCancelReason; label: string; help: string }[] = [
  {
    value: "reembolso",
    label: "Reembolso",
    help: "El dinero volvió a caja (o nunca salió). Se registra un movimiento de Capital. No es pérdida.",
  },
  {
    value: "incobrable",
    label: "Incobrable",
    help: "El cliente no va a pagar. No entra dinero; el capital no recuperado cuenta como pérdida.",
  },
]

/**
 * Cancelar con motivo obligatorio (migración 0016). `unrecovered` es el
 * capital desembolsado menos el capital ya cobrado: se usa para prellenar
 * el reembolso y como máximo (la base lo vuelve a validar).
 */
export function CancelLoanDialog({
  loanId,
  loanNumber,
  unrecovered,
}: {
  loanId: string
  loanNumber: string
  unrecovered: number
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<LoanCancelReason | null>(null)
  const [note, setNote] = useState("")
  const [refund, setRefund] = useState(String(unrecovered))
  const [isSubmitting, setIsSubmitting] = useState(false)

  const refundNumber = Number(refund)
  const refundValid =
    refund.trim() !== "" &&
    Number.isFinite(refundNumber) &&
    refundNumber >= 0 &&
    refundNumber <= unrecovered &&
    Math.round(refundNumber * 100) === refundNumber * 100
  const valid = reason !== null && note.trim().length >= 3 && (reason === "incobrable" || refundValid)

  function reset() {
    setReason(null)
    setNote("")
    setRefund(String(unrecovered))
  }

  async function handleConfirm() {
    if (!reason) return
    setIsSubmitting(true)
    const result = await cancelLoanAction({
      loan_id: loanId,
      reason,
      note: note.trim(),
      refund_amount: reason === "reembolso" ? refundNumber : null,
    })
    setIsSubmitting(false)
    if (!result.success) {
      toast.error(result.message)
      return
    }
    toast.success(
      reason === "reembolso" && refundNumber > 0
        ? `Préstamo cancelado. Volvieron a caja ${formatCurrency(refundNumber)}`
        : "Préstamo cancelado"
    )
    setOpen(false)
    reset()
    router.refresh()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (!o) reset()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className="text-status-critical hover:text-status-critical">
          <Ban className="size-4" />
          Cancelar préstamo
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>¿Cancelar el préstamo {loanNumber}?</DialogTitle>
          <DialogDescription>
            Las cuotas ya pagadas no se revierten. Capital no recuperado: {formatCurrency(unrecovered)}.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Motivo">
            {REASONS.map((r) => (
              <button
                key={r.value}
                type="button"
                role="radio"
                aria-checked={reason === r.value}
                disabled={isSubmitting}
                onClick={() => setReason(r.value)}
                className={cn(
                  "rounded-lg border p-3 text-left text-sm transition-colors",
                  reason === r.value ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted"
                )}
              >
                <span className="font-medium">{r.label}</span>
                <span className="mt-1 block text-xs text-muted-foreground">{r.help}</span>
              </button>
            ))}
          </div>

          {reason === "reembolso" && (
            <div className="space-y-2">
              <Label htmlFor="cancel-refund">¿Cuánto volvió a caja? *</Label>
              <Input
                id="cancel-refund"
                type="number"
                inputMode="decimal"
                min={0}
                max={unrecovered}
                step="0.01"
                value={refund}
                disabled={isSubmitting}
                onChange={(e) => setRefund(e.target.value)}
                aria-invalid={!refundValid}
              />
              <p className={cn("text-xs", refundValid ? "text-muted-foreground" : "text-status-critical")}>
                {refundValid
                  ? `Se creará el movimiento "Reembolso préstamo ${loanNumber}" por ${formatCurrency(refundNumber)}. El desembolso original no se borra.`
                  : `Debe estar entre RD$0 y ${formatCurrency(unrecovered)}, con máximo 2 decimales.`}
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="cancel-note">Nota *</Label>
            <Textarea
              id="cancel-note"
              rows={3}
              maxLength={255}
              placeholder={reason === "incobrable" ? "Ej.: no responde desde octubre" : "Ej.: el cliente devolvió el dinero"}
              value={note}
              disabled={isSubmitting}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="destructive" onClick={handleConfirm} disabled={isSubmitting || !valid}>
            {isSubmitting && <Loader2 className="size-4 animate-spin" />}
            Confirmar cancelación
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
