"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Undo2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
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
import { uncancelLoanAction } from "@/app/(app)/prestamos/actions"
import { formatCurrency } from "@/lib/utils/format"
import type { LoanCancelReason } from "@/types/database.types"

/** Deshacer la cancelación ("Quitar"). Solo admin; la base lo verifica. */
export function UncancelLoanDialog({
  loanId,
  loanNumber,
  reason,
  refundAmount,
  size = "default",
  label = "Deshacer cancelación",
}: {
  loanId: string
  loanNumber: string
  reason: LoanCancelReason | null
  refundAmount: number | null
  size?: "default" | "sm"
  label?: string
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)

  const effect =
    reason === "reembolso" && refundAmount
      ? `Se borrará el movimiento "Reembolso préstamo ${loanNumber}" de ${formatCurrency(refundAmount)} en Capital.`
      : reason === "incobrable"
        ? "Se quitará la pérdida por incobrable en Finanzas."
        : null

  async function onConfirm() {
    setIsSubmitting(true)
    const result = await uncancelLoanAction({ loan_id: loanId, note: note.trim() })
    setIsSubmitting(false)
    if (!result.success) {
      toast.error(result.message)
      return
    }
    toast.success(`Se deshizo la cancelación de ${loanNumber}`)
    setOpen(false)
    setNote("")
    router.refresh()
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size={size} className={size === "sm" ? "h-7 px-2 text-xs" : undefined}>
          {size !== "sm" && <Undo2 className="size-4" />}
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Deshacer la cancelación de {loanNumber}</DialogTitle>
          <DialogDescription>
            El préstamo vuelve a quedar activo (o pagado, si no le quedan cuotas). {effect}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="uncancel-note">Motivo *</Label>
          <Textarea
            id="uncancel-note"
            rows={3}
            maxLength={255}
            value={note}
            disabled={isSubmitting}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button onClick={onConfirm} disabled={isSubmitting || note.trim().length < 3}>
            {isSubmitting && <Loader2 className="size-4 animate-spin" />}
            Deshacer cancelación
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
