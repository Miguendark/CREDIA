"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { Loader2, Plus } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { expenseSchema, type ExpenseInput } from "@/lib/validations/finance"
import { EXPENSE_CATEGORIES } from "@/lib/finance/losses"
import { registerExpenseAction } from "@/app/(app)/finanzas/actions"
import { todayRD } from "@/lib/utils/date"
import { Label } from "@/components/ui/label"
import { RECEIPT_ACCEPT, receiptFileError, uploadExpenseReceipt } from "./expense-receipt"

/** Registrar un gasto (admin o supervisor). No mueve Capital. */
export function ExpenseDialog() {
  const today = todayRD()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [receipt, setReceipt] = useState<File | null>(null)
  const receiptError = receipt ? receiptFileError(receipt) : null
  const empty: ExpenseInput = { category: "gasolina_transporte", amount: 0, description: "", expense_date: today }

  const form = useForm<ExpenseInput>({ resolver: zodResolver(expenseSchema), defaultValues: empty })
  const category = form.watch("category")

  async function onSubmit(values: ExpenseInput) {
    if (receiptError) return
    setIsSubmitting(true)
    const result = await registerExpenseAction(values)
    if (!result.success) {
      setIsSubmitting(false)
      toast.error(result.message)
      return
    }
    if (receipt) {
      try {
        await uploadExpenseReceipt(result.id, receipt)
        toast.success("Gasto registrado con su recibo")
      } catch (error) {
        // El gasto ya quedó registrado; el recibo se puede adjuntar desde la lista.
        toast.warning(
          `Gasto registrado, pero el recibo no se subió: ${error instanceof Error ? error.message : "error"}. Usa «Adjuntar» en la lista.`
        )
      }
    } else {
      toast.success("Gasto registrado")
    }
    setIsSubmitting(false)
    setReceipt(null)
    form.reset(empty)
    setOpen(false)
    router.refresh()
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4" />
          Registrar gasto
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Registrar gasto</DialogTitle>
          <DialogDescription>
            Se resta de la ganancia neta y de «Caja después de gastos». No cambia el disponible de Capital.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="category"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Categoría *</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange} disabled={isSubmitting}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {EXPENSE_CATEGORIES.map((c) => (
                        <SelectItem key={c.value} value={c.value}>
                          {c.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Monto (RD$) *</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        inputMode="decimal"
                        disabled={isSubmitting}
                        value={field.value || ""}
                        onChange={(e) => field.onChange(e.target.valueAsNumber || 0)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="expense_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Fecha *</FormLabel>
                    <FormControl>
                      <Input type="date" max={today} disabled={isSubmitting} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Descripción{category === "otros" ? " *" : ""}</FormLabel>
                  <FormControl>
                    <Input placeholder="Ej.: gasolina ruta de cobro" disabled={isSubmitting} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="space-y-2">
              <Label htmlFor="expense-receipt">Foto del recibo</Label>
              <Input
                id="expense-receipt"
                type="file"
                accept={RECEIPT_ACCEPT}
                disabled={isSubmitting}
                onChange={(e) => setReceipt(e.target.files?.[0] ?? null)}
              />
              {receiptError && <p className="text-xs text-status-critical">{receiptError}</p>}
            </div>
            <DialogFooter>
              <Button type="submit" disabled={isSubmitting || !!receiptError}>
                {isSubmitting && <Loader2 className="size-4 animate-spin" />}
                Registrar
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
