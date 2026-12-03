import { z } from "zod"
import { isValidIsoDate } from "@/lib/finance/periods"

const isoDate = z.string().refine(isValidIsoDate, "Fecha inválida")
const reason = z.string().trim().min(3, "Escribe el motivo (mínimo 3 caracteres)").max(255, "Máximo 255 caracteres")

export const expenseSchema = z
  .object({
    category: z.enum([
      "gasolina_transporte",
      "telefono_internet",
      "papeleria_impresion",
      "sueldos",
      "comisiones",
      "alquiler",
      "otros",
    ]),
    amount: z
      .number()
      .positive("El monto debe ser mayor a cero")
      .refine((v) => Math.round(v * 100) === v * 100, "Máximo 2 decimales"),
    description: z.string().trim().max(255, "Máximo 255 caracteres").optional().or(z.literal("")),
    expense_date: isoDate,
  })
  .refine((v) => v.category !== "otros" || (v.description ?? "").trim().length > 0, {
    message: 'Describe el gasto cuando la categoría es "Otros"',
    path: ["description"],
  })

export type ExpenseInput = z.infer<typeof expenseSchema>

export const voidSchema = z.object({ id: z.string().uuid(), reason })
export type VoidInput = z.infer<typeof voidSchema>

export const classifyLoanSchema = z.object({
  loan_id: z.string().uuid(),
  kind: z.enum(["incobrable", "error"]),
  reason,
  writeoff_date: isoDate,
})
export type ClassifyLoanInput = z.infer<typeof classifyLoanSchema>

export const EXPENSE_CATEGORY_VALUES = [
  "gasolina_transporte",
  "telefono_internet",
  "papeleria_impresion",
  "sueldos",
  "comisiones",
  "alquiler",
  "otros",
] as const

/** Migración 0016: convertir un retiro de Capital en gasto. */
export const convertWithdrawalSchema = z
  .object({
    transaction_id: z.string().uuid(),
    category: z.enum(EXPENSE_CATEGORY_VALUES),
    description: z.string().trim().max(255, "Máximo 255 caracteres").optional().or(z.literal("")),
  })
  .refine((v) => v.category !== "otros" || (v.description ?? "").trim().length > 0, {
    message: 'Describe el gasto cuando la categoría es "Otros"',
    path: ["description"],
  })
export type ConvertWithdrawalInput = z.infer<typeof convertWithdrawalSchema>

/** Migración 0016: recibo ya subido al bucket; la ruta empieza con el id del gasto. */
export const attachReceiptSchema = z
  .object({ id: z.string().uuid(), path: z.string().min(40).max(300) })
  .refine((v) => v.path.startsWith(`${v.id}/`), { message: "Ruta de recibo inválida", path: ["path"] })
export type AttachReceiptInput = z.infer<typeof attachReceiptSchema>

export const receiptPathSchema = z.string().regex(/^[0-9a-f-]{36}\/[\w.-]+$/, "Ruta de recibo inválida")
