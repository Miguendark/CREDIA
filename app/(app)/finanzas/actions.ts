"use server"

import { revalidatePath } from "next/cache"
import type { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import {
  attachReceiptSchema,
  classifyLoanSchema,
  convertWithdrawalSchema,
  expenseSchema,
  receiptPathSchema,
  voidSchema,
  type AttachReceiptInput,
  type ClassifyLoanInput,
  type ConvertWithdrawalInput,
  type ExpenseInput,
  type VoidInput,
} from "@/lib/validations/finance"
import * as financeService from "@/services/finance.service"

export type FinanceActionResult = { success: true } | { success: false; message: string }

/** Valida, ejecuta y refresca Finanzas. Los permisos los verifica la base. */
async function run<T>(
  schema: z.ZodType<T>,
  input: unknown,
  fn: (supabase: Awaited<ReturnType<typeof createClient>>, data: T) => Promise<unknown>,
  fallback: string
): Promise<FinanceActionResult> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { success: false, message: parsed.error.issues[0]?.message ?? "Datos inválidos" }
  try {
    const supabase = await createClient()
    await fn(supabase, parsed.data)
    revalidatePath("/finanzas")
    return { success: true }
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : fallback }
  }
}

/** Devuelve el id del gasto para poder subir su recibo después. */
export async function registerExpenseAction(
  input: ExpenseInput
): Promise<{ success: true; id: string } | { success: false; message: string }> {
  const parsed = expenseSchema.safeParse(input)
  if (!parsed.success) return { success: false, message: parsed.error.issues[0]?.message ?? "Datos inválidos" }
  try {
    const supabase = await createClient()
    const expense = await financeService.registerExpense(supabase, parsed.data)
    revalidatePath("/finanzas")
    return { success: true, id: expense.id }
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : "No se pudo registrar el gasto" }
  }
}

export async function attachExpenseReceiptAction(input: AttachReceiptInput) {
  return run(attachReceiptSchema, input, financeService.setExpenseReceipt, "No se pudo adjuntar el recibo")
}

/** Devuelve el id del gasto creado para poder subir su recibo. */
export async function convertWithdrawalAction(
  input: ConvertWithdrawalInput
): Promise<{ success: true; id: string } | { success: false; message: string }> {
  const parsed = convertWithdrawalSchema.safeParse(input)
  if (!parsed.success) return { success: false, message: parsed.error.issues[0]?.message ?? "Datos inválidos" }
  try {
    const supabase = await createClient()
    const expense = await financeService.convertWithdrawalToExpense(supabase, parsed.data)
    revalidatePath("/finanzas")
    revalidatePath("/capital")
    return { success: true, id: expense.id }
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : "No se pudo convertir el retiro" }
  }
}

export async function getExpenseReceiptUrlAction(
  path: string
): Promise<{ success: true; url: string } | { success: false; message: string }> {
  const parsed = receiptPathSchema.safeParse(path)
  if (!parsed.success) return { success: false, message: "Ruta de recibo inválida" }
  try {
    const supabase = await createClient()
    return { success: true, url: await financeService.getExpenseReceiptUrl(supabase, parsed.data) }
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : "No se pudo abrir el recibo" }
  }
}

export async function voidExpenseAction(input: VoidInput) {
  return run(voidSchema, input, financeService.voidExpense, "No se pudo anular el gasto")
}

export async function classifyLoanAction(input: ClassifyLoanInput) {
  return run(classifyLoanSchema, input, financeService.classifyLoan, "No se pudo clasificar el préstamo")
}

export async function voidWriteoffAction(input: VoidInput) {
  return run(voidSchema, input, financeService.voidWriteoff, "No se pudo quitar la clasificación")
}
