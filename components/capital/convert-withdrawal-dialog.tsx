"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { convertWithdrawalAction } from "@/app/(app)/finanzas/actions"
import { EXPENSE_CATEGORIES } from "@/lib/finance/losses"
import { formatCurrency, formatDate } from "@/lib/utils/format"
import type { ExpenseCategory } from "@/types/database.types"
import { RECEIPT_ACCEPT, receiptFileError, uploadExpenseReceipt } from "@/components/finance/expense-receipt"

/**
 * Convierte un retiro en gasto (migración 0016). El retiro se queda en
 * Capital (el dinero ya salió); el gasto queda enlazado para que Finanzas lo
 * reste de la ganancia neta sin restarlo otra vez de la caja.
 */
export function ConvertWithdrawalDialog({
  transactionId,
  amount,
  date,
  description,
}: {
  transactionId: string
  amount: number
  date: string
  description: string | null
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [category, setCategory] = useState<ExpenseCategory>("otros")
  const [text, setText] = useState(description ?? "")
  const [receipt, setReceipt] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const receiptError = receipt ? receiptFileError(receipt) : null
  const valid = !receiptError && (category !== "otros" || text.trim().length > 0)

  async function onConfirm() {
    setBusy(true)
    const result = await convertWithdrawalAction({ transaction_id: transactionId, category, description: text.trim() })
    if (!result.success) {
      setBusy(false)
      toast.error(result.message)
      return
    }
    if (receipt) {
      try {
        await uploadExpenseReceipt(result.id, receipt)
        toast.success("Retiro convertido en gasto, con su recibo")
      } catch (error) {
        toast.warning(
          `Retiro convertido en gasto, pero el recibo no se subió: ${error instanceof Error ? error.message : "error"}. Usa «Adjuntar» en Finanzas › Gastos.`
        )
      }
    } else {
      toast.success("Retiro convertido en gasto")
    }
    setBusy(false)
    setOpen(false)
    setReceipt(null)
    router.refresh()
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs">
          Convertir en gasto
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Convertir retiro en gasto</DialogTitle>
          <DialogDescription>
            Retiro de {formatCurrency(amount)} del {formatDate(date)}. El retiro se queda en Capital (el dinero ya
            salió); el gasto aparece en Finanzas y se resta de la ganancia neta. No se resta dos veces.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Categoría *</Label>
            <Select value={category} onValueChange={(v) => setCategory(v as ExpenseCategory)} disabled={busy}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPENSE_CATEGORIES.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="convert-description">Descripción{category === "otros" ? " *" : ""}</Label>
            <Input
              id="convert-description"
              maxLength={255}
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="convert-receipt">Foto del recibo</Label>
            <Input
              id="convert-receipt"
              type="file"
              accept={RECEIPT_ACCEPT}
              disabled={busy}
              onChange={(e) => setReceipt(e.target.files?.[0] ?? null)}
            />
            {receiptError && <p className="text-xs text-status-critical">{receiptError}</p>}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={onConfirm} disabled={busy || !valid}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            Convertir en gasto
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
