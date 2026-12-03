/**
 * Pruebas de integración de la migración 0016 contra nexa-pruebas:
 * cancelación con motivo (reembolso / incobrable), deshacer, historial con
 * antes/después, recibos de gastos y retiros convertidos en gasto.
 *
 *   npx tsx database/tests/cancel_expenses.integration.mts
 *
 * - Lee SOLO .env.pruebas.local y se detiene si la URL no es nexa-pruebas.
 * - Crea préstamos "QA 0016" de hoy; al final los deja cancelados por
 *   reembolso (salen de la cartera) y compensa el retiro de prueba con un
 *   aporte, para no mover el disponible de pruebas entre corridas.
 * - Nunca hace DELETE ni TRUNCATE (salvo lo que hacen las funciones probadas).
 */
import { config } from "dotenv"
import { randomBytes } from "node:crypto"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { calculateLoan } from "../../lib/finance/loan-calculator.ts"
import { allocatePayment } from "../../lib/finance/payment-allocator.ts"
import { todayRD, addDaysIso } from "../../lib/utils/date.ts"

const PRUEBAS_ID = "iygdktkuafnujsapudtl"
config({ path: ".env.pruebas.local", override: true, quiet: true })
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ""
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""
if (!URL_.includes(PRUEBAS_ID) || URL_.includes("bwgj")) {
  console.error(`DETENIDO: la URL no es nexa-pruebas (${PRUEBAS_ID}). No se ejecuta nada.`)
  process.exit(2)
}
console.log(`Proyecto verificado: ${PRUEBAS_ID} (nexa-pruebas)\n`)

const opts = { auth: { autoRefreshToken: false, persistSession: false } }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, "public", any>
const service: Db = createClient(URL_, SERVICE, opts)
const anon: Db = createClient(URL_, ANON, opts)

let passed = 0
let failed = 0
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { passed++; console.log(`  ✔ ${name}`) } else { failed++; console.log(`  ✖ ${name}`, extra ?? "") }
}
function must<T>(r: { data: T; error: { message: string } | null }, what: string): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`)
  return r.data
}
const num = (v: unknown) => Number(v ?? 0)
const near = (a: number, b: number) => Math.abs(a - b) <= 0.011

async function qaUser(role: "admin" | "supervisor" | "cobrador"): Promise<{ db: Db; id: string }> {
  const email = `qa.${role}.0011@pruebas.com`
  const password = randomBytes(18).toString("base64url") + "aA1!"
  const list = must(await service.auth.admin.listUsers({ perPage: 1000 }), "listUsers")
  let user = list.users.find((u) => u.email === email)
  if (user) must(await service.auth.admin.updateUserById(user.id, { password }), "updateUser")
  else user = must(await service.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name: `QA 0011 ${role}` } }), "createUser").user!
  must(await service.from("users").update({ role }).eq("id", user.id).select("id").single(), `rol ${role}`)
  const db: Db = createClient(URL_, ANON, opts)
  must(await db.auth.signInWithPassword({ email, password }), `login ${role}`)
  return { db, id: user.id }
}
const { db: admin, id: adminId } = await qaUser("admin")
const { db: supervisor, id: supervisorId } = await qaUser("supervisor")
const { db: cobrador } = await qaUser("cobrador")

const NOTE = "QA 0016"
const today = todayRD()

async function cash(): Promise<number> {
  const rows = must(await service.from("capital_transactions").select("type, amount"), "capital")
  return Math.round(rows.reduce((s, t) => s + (["aporte", "pago", "ajuste"].includes(t.type) ? 1 : -1) * num(t.amount), 0) * 100) / 100
}

let clientRow = must(await service.from("clients").select("id").eq("full_name", "QA 0016 Cliente").maybeSingle(), "cliente")
if (!clientRow) clientRow = must(await admin.from("clients").insert({ full_name: "QA 0016 Cliente" }).select("id").single(), "crear cliente")
const clientId = clientRow.id as string

async function newLoan(principal: number): Promise<{ id: string; loan_number: string }> {
  const first = addDaysIso(today, 30)
  const calc = calculateLoan({ principal, interestRate: 20, interestType: "fixed_capital", numberOfInstallments: 4, frequency: "monthly", firstPaymentDate: first })
  return must(await admin.rpc("create_loan_with_installments", {
    p_client_id: clientId, p_principal_amount: principal, p_interest_rate: 20, p_interest_type: "fixed_capital",
    p_number_of_installments: 4, p_installment_amount: calc.installmentAmount, p_total_interest: calc.totalInterest,
    p_total_amount: calc.totalAmount, p_frequency: "monthly", p_start_date: today, p_first_payment_date: first, p_notes: NOTE,
    p_installments: calc.installments.map((i) => ({ installment_number: i.installmentNumber, due_date: i.dueDate, principal_amount: i.principalAmount, interest_amount: i.interestAmount, total_amount: i.totalAmount })),
  }), "crear préstamo") as { id: string; loan_number: string }
}
async function pay(loanId: string, amount: number) {
  const open = must(await service.from("installments").select("*").eq("loan_id", loanId).in("status", ["pendiente", "parcial"]).order("installment_number"), "cuotas")
  const { allocations } = allocatePayment(open.map((i) => ({ id: i.id, installmentNumber: i.installment_number, interestAmount: num(i.interest_amount), totalAmount: num(i.total_amount), remainingAmount: num(i.remaining_amount) })), amount)
  must(await admin.rpc("register_payment", {
    p_loan_id: loanId, p_client_id: clientId, p_payment_method: "efectivo", p_payment_date: today, p_receipt_number: null, p_notes: NOTE,
    p_allocations: allocations.map((a) => ({ installment_id: a.installmentId, amount: a.amount, principal_applied: a.principalApplied, interest_applied: a.interestApplied })),
  }), "pago")
}
const loanRow = async (id: string) => must(await service.from("loans").select("*").eq("id", id).single(), "préstamo")

// ===== A. Reembolso =====
console.log("A. Cancelar por Reembolso")
const L1 = await newLoan(10_000) // cuota: 2,500 capital + 500 interés
await pay(L1.id, 3_000) // cuota 1 completa → capital cobrado 2,500, no recuperado 7,500
{
  const r1 = await cobrador.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "reembolso", p_note: "prueba", p_refund_amount: 7500 })
  check(`cobrador no puede cancelar → "${r1.error?.message}"`, !!r1.error && /admin o supervisor/.test(r1.error.message))
  const r2 = await anon.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "reembolso", p_note: "prueba", p_refund_amount: 7500 })
  check("anon no puede ejecutar", !!r2.error)
  const r3 = await supervisor.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "reembolso", p_note: "  ", p_refund_amount: 7500 })
  check(`nota obligatoria → "${r3.error?.message}"`, !!r3.error && /nota/.test(r3.error.message))
  const r4 = await supervisor.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "reembolso", p_note: "prueba", p_refund_amount: 7500.01 })
  check(`reembolso mayor al no recuperado → "${r4.error?.message}"`, !!r4.error && /no puede pasar/.test(r4.error.message))
  check("ningún intento fallido cambió el préstamo", (await loanRow(L1.id)).status === "activo")

  const before = await cash()
  const loan = must(await supervisor.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "reembolso", p_note: `${NOTE} devolvió el dinero`, p_refund_amount: null }), "cancelar")
  check("sin monto → usa el capital no recuperado (7,500)", near(num(loan.refund_amount), 7500), loan.refund_amount)
  check("estado cancelado, motivo reembolso, quién y cuándo", loan.status === "cancelado" && loan.cancel_reason === "reembolso" && loan.cancelled_by === supervisorId && !!loan.cancelled_at)
  const tx = must(await service.from("capital_transactions").select("*").eq("id", loan.refund_transaction_id).single(), "movimiento")
  check(`movimiento "${tx.description}" +7,500 tipo ajuste`, tx.type === "ajuste" && near(num(tx.amount), 7500) && tx.description === `Reembolso préstamo ${L1.loan_number}` && tx.reference_id === L1.id)
  check("disponible sube exactamente 7,500", near((await cash()) - before, 7500))
  const desembolso = must(await service.from("capital_transactions").select("id").eq("reference_id", L1.id).eq("type", "prestamo"), "desembolso")
  check("el desembolso original sigue ahí", desembolso.length === 1)
  const audit = must(await service.from("audit_logs").select("*").eq("entity_id", L1.id).eq("action", "cancelar_prestamo").order("created_at", { ascending: false }).limit(1).single(), "auditoría")
  check("historial con antes (activo) y después (cancelado, reembolso)", audit.user_id === supervisorId && audit.old_data?.status === "activo" && audit.new_data?.status === "cancelado" && audit.new_data?.cancel_reason === "reembolso")
  const fin = must(await admin.rpc("finance_cancelled_loans"), "finance_cancelled_loans") as { loan_id: string; cancel_reason: string; refund_amount: number; cancelled_on: string }[]
  const f1 = fin.find((r) => r.loan_id === L1.id)
  check("Finanzas lo ve como reembolso de 7,500, cancelado hoy", f1?.cancel_reason === "reembolso" && near(num(f1?.refund_amount), 7500) && f1?.cancelled_on === today, f1)
  const r5 = await supervisor.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "incobrable", p_note: "otra vez", p_refund_amount: null })
  check("no se cancela dos veces", !!r5.error)
}

// ===== B. Deshacer =====
console.log("\nB. Deshacer cancelación")
{
  const r1 = await supervisor.rpc("uncancel_loan", { p_loan_id: L1.id, p_note: "prueba" })
  check(`supervisor no puede deshacer → "${r1.error?.message}"`, !!r1.error && /Solo un admin/.test(r1.error.message))
  const txId = (await loanRow(L1.id)).refund_transaction_id
  const before = await cash()
  const loan = must(await admin.rpc("uncancel_loan", { p_loan_id: L1.id, p_note: `${NOTE} se canceló por error` }), "deshacer")
  check("vuelve a activo y sin datos de cancelación", loan.status === "activo" && loan.cancel_reason === null && loan.refund_amount === null)
  const gone = must(await service.from("capital_transactions").select("id").eq("id", txId), "tx")
  check("el movimiento de reembolso se borró", gone.length === 0)
  check("disponible baja exactamente 7,500", near(before - (await cash()), 7500))
  const audit = must(await service.from("audit_logs").select("*").eq("entity_id", L1.id).eq("action", "deshacer_cancelacion").order("created_at", { ascending: false }).limit(1).single(), "auditoría")
  check("historial guarda el movimiento borrado", audit.user_id === adminId && near(num((audit.old_data?.refund_transaction as { amount?: number })?.amount), 7500))
}

// ===== C. Incobrable =====
console.log("\nC. Cancelar por Incobrable")
{
  const before = await cash()
  const loan = must(await admin.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "incobrable", p_note: `${NOTE} no responde`, p_refund_amount: 999 }), "cancelar")
  check("incobrable: no entra dinero (ignora el monto)", loan.refund_amount === null && loan.refund_transaction_id === null && near(await cash(), before))
  const w = must(await service.from("loan_writeoffs").select("*").eq("loan_id", L1.id).is("voided_at", null), "writeoff")
  check("pérdida registrada: incobrable por 7,500 de capital", w.length === 1 && w[0].kind === "incobrable" && near(num(w[0].capital_lost), 7500))
  must(await admin.rpc("uncancel_loan", { p_loan_id: L1.id, p_note: `${NOTE} sí pagó` }), "deshacer")
  const w2 = must(await service.from("loan_writeoffs").select("id").eq("loan_id", L1.id).is("voided_at", null), "writeoff")
  check("al deshacer se quita la pérdida", w2.length === 0)
}

// ===== D. Reembolso parcial y préstamo sin pagos =====
console.log("\nD. Reembolso editado")
const L2 = await newLoan(5_000)
{
  const before = await cash()
  const loan = must(await supervisor.rpc("cancel_loan", { p_loan_id: L2.id, p_reason: "reembolso", p_note: `${NOTE} devolvió una parte`, p_refund_amount: 4000 }), "cancelar")
  check("reembolso editado a 4,000", near(num(loan.refund_amount), 4000) && near((await cash()) - before, 4000))
}

// ===== E. Gastos con recibo =====
console.log("\nE. Gastos con recibo")
const png = new Blob([Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"))], { type: "image/png" })
{
  const exp = must(await supervisor.rpc("register_expense", { p_category: "papeleria_impresion", p_amount: 150, p_description: NOTE, p_expense_date: today }), "gasto") as { id: string }
  const path = `${exp.id}/${Date.now()}.png`
  const up1 = await cobrador.storage.from("expense-receipts").upload(`${exp.id}/cobrador.png`, png, { contentType: "image/png" })
  check(`cobrador no puede subir recibos → "${up1.error?.message}"`, !!up1.error)
  const up2 = await supervisor.storage.from("expense-receipts").upload(path, png, { contentType: "image/png" })
  check("supervisor sube el recibo", !up2.error, up2.error?.message)
  const bad = await supervisor.rpc("set_expense_receipt", { p_expense_id: exp.id, p_path: "otro-gasto/x.png" })
  check("ruta de otro gasto se rechaza", !!bad.error)
  const set = must(await supervisor.rpc("set_expense_receipt", { p_expense_id: exp.id, p_path: path }), "recibo") as { receipt_path: string }
  check("recibo enlazado al gasto", set.receipt_path === path)
  const url = await admin.storage.from("expense-receipts").createSignedUrl(path, 60)
  const res = url.data ? await fetch(url.data.signedUrl) : null
  check("admin abre el recibo con enlace temporal", res?.status === 200, url.error?.message)
  const cob = await cobrador.storage.from("expense-receipts").createSignedUrl(path, 60)
  check("cobrador no puede ver el recibo", !!cob.error || !cob.data)
  const pub = await fetch(`${URL_}/storage/v1/object/public/expense-receipts/${path}`)
  check("el bucket no es público", pub.status !== 200, pub.status)
  must(await admin.rpc("void_expense", { p_expense_id: exp.id, p_reason: `${NOTE} fin de prueba` }), "anular gasto")
}

// ===== F. Retiro convertido en gasto =====
console.log("\nF. Retiro convertido en gasto")
{
  const retiro = must(await admin.rpc("register_capital_movement", { p_type: "retiro", p_amount: 123.45, p_description: `${NOTE} compra`, p_transaction_date: today }), "retiro") as { id: string }
  const cashBefore = await cash()
  const totalBefore = num(must(await admin.rpc("finance_expenses_total", { p_date: "infinity" }), "total"))
  const r1 = await cobrador.rpc("convert_withdrawal_to_expense", { p_transaction_id: retiro.id, p_category: "otros", p_description: "x" })
  check("cobrador no puede convertir", !!r1.error)
  const exp = must(await supervisor.rpc("convert_withdrawal_to_expense", { p_transaction_id: retiro.id, p_category: "otros", p_description: null }), "convertir") as { id: string; amount: number; expense_date: string; description: string }
  check("gasto con el monto, la fecha y la descripción del retiro", near(num(exp.amount), 123.45) && exp.expense_date === today && exp.description === `${NOTE} compra`)
  check("el disponible de Capital no cambia", near(await cash(), cashBefore))
  const totalAfter = num(must(await admin.rpc("finance_expenses_total", { p_date: "infinity" }), "total"))
  check("«Caja después de gastos» no lo resta otra vez", near(totalAfter, totalBefore))
  const list = must(await admin.rpc("finance_expenses", { p_from: today, p_to: today }), "lista") as { id: string; source_transaction_id: string }[]
  check("aparece en Finanzas › Gastos (entra a la ganancia neta)", list.some((e) => e.id === exp.id && e.source_transaction_id === retiro.id))
  const r2 = await supervisor.rpc("convert_withdrawal_to_expense", { p_transaction_id: retiro.id, p_category: "otros", p_description: "x" })
  check("no se convierte dos veces", !!r2.error && /ya está registrado/.test(r2.error.message))
  const aporte = must(await admin.rpc("register_capital_movement", { p_type: "aporte", p_amount: 123.45, p_description: `${NOTE} compensación del retiro de prueba`, p_transaction_date: today }), "aporte") as { id: string }
  const r3 = await supervisor.rpc("convert_withdrawal_to_expense", { p_transaction_id: aporte.id, p_category: "otros", p_description: "x" })
  check("un aporte no se puede convertir", !!r3.error && /Solo un retiro/.test(r3.error.message))
  must(await admin.rpc("void_expense", { p_expense_id: exp.id, p_reason: `${NOTE} fin de prueba` }), "anular gasto")
}

// Limpieza: L1 sale de la cartera de pruebas (reembolso de lo no recuperado).
must(await admin.rpc("cancel_loan", { p_loan_id: L1.id, p_reason: "reembolso", p_note: `${NOTE} fin de prueba`, p_refund_amount: null }), "limpieza")

console.log(`\n${passed} correctas, ${failed} fallidas`)
process.exit(failed > 0 ? 1 : 0)
