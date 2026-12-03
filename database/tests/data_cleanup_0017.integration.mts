/**
 * Prueba de la migración 0017 (y su reversa) contra nexa-pruebas.
 *
 *   npx tsx database/tests/data_cleanup_0017.integration.mts
 *
 * La 0017 apunta a ids de producción, así que en pruebas no hace nada. Esta
 * prueba arma un cliente con la misma forma que "prueva" (3 préstamos
 * pagados, pagos, comprobantes) y un retiro de RD$1,850, corre una copia de
 * la 0017 con esos ids y conteos, revisa el efecto, corre 0017_down y
 * compara fila por fila que todo quedó idéntico.
 *
 * - Lee SOLO .env.pruebas.local y se detiene si la URL no es nexa-pruebas.
 * - Requiere psql (PostgreSQL 17) en el PATH o en C:\Program Files\PostgreSQL\17\bin.
 * - Al final compensa el retiro con un aporte (el disponible de pruebas no cambia).
 */
import { config } from "dotenv"
import { randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { calculateLoan } from "../../lib/finance/loan-calculator.ts"
import { allocatePayment } from "../../lib/finance/payment-allocator.ts"
import { todayRD, addDaysIso } from "../../lib/utils/date.ts"

const PRUEBAS_ID = "iygdktkuafnujsapudtl"
config({ path: ".env.pruebas.local", override: true, quiet: true })
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ""
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""
const PG = (process.env.PRUEBAS_DATABASE_URL ?? "").replace(/^"|"$/g, "")
if (!URL_.includes(PRUEBAS_ID) || URL_.includes("bwgj") || !PG.includes(PRUEBAS_ID)) {
  console.error(`DETENIDO: la URL no es nexa-pruebas (${PRUEBAS_ID}). No se ejecuta nada.`)
  process.exit(2)
}
const PSQL = existsSync("C:/Program Files/PostgreSQL/17/bin/psql.exe") ? "C:/Program Files/PostgreSQL/17/bin/psql.exe" : "psql"
console.log(`Proyecto verificado: ${PRUEBAS_ID} (nexa-pruebas)\n`)

const opts = { auth: { autoRefreshToken: false, persistSession: false } }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, "public", any>
const service: Db = createClient(URL_, SERVICE, opts)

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
function psql(file: string): string {
  return execFileSync(PSQL, [PG, "-v", "ON_ERROR_STOP=1", "-q", "-f", file], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PGCLIENTENCODING: "UTF8" },
  })
}

async function qaAdmin(): Promise<Db> {
  const email = "qa.admin.0011@pruebas.com"
  const password = randomBytes(18).toString("base64url") + "aA1!"
  const list = must(await service.auth.admin.listUsers({ perPage: 1000 }), "listUsers")
  const user = list.users.find((u) => u.email === email)
  if (!user) throw new Error("Falta el usuario QA admin (corre antes cancel_expenses.integration.mts)")
  must(await service.auth.admin.updateUserById(user.id, { password }), "updateUser")
  must(await service.from("users").update({ role: "admin" }).eq("id", user.id).select("id").single(), "rol")
  const db: Db = createClient(URL_, ANON, opts)
  must(await db.auth.signInWithPassword({ email, password }), "login")
  return db
}
const admin = await qaAdmin()
const today = todayRD()
const tag = `QA 0017 ${Date.now()}`

async function cash(): Promise<number> {
  const rows = must(await service.from("capital_transactions").select("type, amount"), "capital")
  return Math.round(rows.reduce((s, t) => s + (["aporte", "pago", "ajuste"].includes(t.type) ? 1 : -1) * num(t.amount), 0) * 100) / 100
}

// ---------- Fixture ----------
console.log("Armando datos de prueba con la forma de \"prueva\"…")
const client = must(await admin.from("clients").insert({ full_name: tag }).select("id, client_code").single(), "cliente")
const loanNumbers: string[] = []
for (const [principal, rate, n] of [[10, 0, 2], [10, 10, 1], [10, 10, 1]] as const) {
  const first = addDaysIso(today, 7)
  const calc = calculateLoan({ principal, interestRate: rate, interestType: "fixed_capital", numberOfInstallments: n, frequency: "weekly", firstPaymentDate: first })
  const loan = must(await admin.rpc("create_loan_with_installments", {
    p_client_id: client.id, p_principal_amount: principal, p_interest_rate: rate, p_interest_type: "fixed_capital",
    p_number_of_installments: n, p_installment_amount: calc.installmentAmount, p_total_interest: calc.totalInterest,
    p_total_amount: calc.totalAmount, p_frequency: "weekly", p_start_date: today, p_first_payment_date: first, p_notes: tag,
    p_installments: calc.installments.map((i) => ({ installment_number: i.installmentNumber, due_date: i.dueDate, principal_amount: i.principalAmount, interest_amount: i.interestAmount, total_amount: i.totalAmount })),
  }), "préstamo") as { id: string; loan_number: string; total_amount: number }
  loanNumbers.push(loan.loan_number)
  // Dos pagos (mitad y resto), cada uno con su comprobante.
  for (const part of [0.5, 1]) {
    const open = must(await service.from("installments").select("*").eq("loan_id", loan.id).in("status", ["pendiente", "parcial"]).order("installment_number"), "cuotas")
    const remaining = open.reduce((s, i) => s + num(i.remaining_amount), 0)
    const amount = part === 1 ? Math.round(remaining * 100) / 100 : Math.round(num(loan.total_amount) * 50) / 100
    const { allocations } = allocatePayment(open.map((i) => ({ id: i.id, installmentNumber: i.installment_number, interestAmount: num(i.interest_amount), totalAmount: num(i.total_amount), remainingAmount: num(i.remaining_amount) })), amount)
    const pays = must(await admin.rpc("register_payment", {
      p_loan_id: loan.id, p_client_id: client.id, p_payment_method: "efectivo", p_payment_date: today, p_receipt_number: null, p_notes: tag,
      p_allocations: allocations.map((a) => ({ installment_id: a.installmentId, amount: a.amount, principal_applied: a.principalApplied, interest_applied: a.interestApplied })),
    }), "pago") as { id: string }[]
    must(await admin.rpc("create_receipt", { p_payment_ids: pays.map((p) => p.id) }), "comprobante")
  }
}
const retiro = must(await admin.rpc("register_capital_movement", { p_type: "retiro", p_amount: 1850, p_description: `${tag} caja fuerte`, p_transaction_date: "2026-10-12" }), "retiro") as { id: string }

const loanIds = must(await service.from("loans").select("id, status").eq("client_id", client.id), "préstamos")
const ids = loanIds.map((l) => l.id)
check("los 3 préstamos quedaron pagados", loanIds.length === 3 && loanIds.every((l) => l.status === "pagado"))
const counts = {
  installments: must(await service.from("installments").select("id").in("loan_id", ids), "c").length,
  payments: must(await service.from("payments").select("id").in("loan_id", ids), "p").length,
  receipts: must(await service.from("receipts").select("id").in("loan_id", ids), "r").length,
}
const caps = must(await service.from("capital_transactions").select("type, amount").in("reference_id", ids), "cap")
const disbursed = caps.filter((c) => c.type === "prestamo").reduce((s, c) => s + num(c.amount), 0)
const collected = caps.filter((c) => c.type === "pago").reduce((s, c) => s + num(c.amount), 0)
console.log(`     ${counts.installments} cuotas, ${counts.payments} pagos, ${counts.receipts} comprobantes, ${caps.length} movimientos (RD$${disbursed} / RD$${collected})`)

// Foto de todas las filas involucradas, para comparar tras la reversa.
async function snapshot() {
  const q = async (t: string, col: string, vals: string[]) => vals.length ? must(await service.from(t).select("*").in(col, vals).order("id"), t) : []
  const receipts = await q("receipts", "loan_id", ids)
  return JSON.stringify({
    client: await q("clients", "id", [client.id]),
    loans: await q("loans", "id", ids),
    installments: await q("installments", "loan_id", ids),
    payments: await q("payments", "loan_id", ids),
    receipts,
    capital: await q("capital_transactions", "reference_id", ids),
    links: await q("receipt_share_links", "receipt_id", receipts.map((r) => r.id as string)),
    retiro: await q("capital_transactions", "id", [retiro.id]),
  })
}
const before = await snapshot()
const cashBefore = await cash()

// ---------- Copia de la 0017 con los ids de pruebas ----------
const src = readFileSync("database/migrations/0017_data_cleanup.sql", "utf8")
const sub = src
  .replace("'672b86eb-fae6-46ad-a96e-e9afe3230046'::uuid", `'${retiro.id}'::uuid`)
  .replace("'CLI-00016'::text", `'${client.client_code}'::text`)
  .replace("'prueva'::text", `'${tag}'::text`)
  .replace("array['PR-00020', 'PR-00021', 'PR-00022']::text[]", `array[${[...loanNumbers].sort().map((n) => `'${n}'`).join(", ")}]::text[]`)
  .replace("9 as n_installments", `${counts.installments} as n_installments`)
  .replace("14 as n_payments", `${counts.payments} as n_payments`)
  .replace("10 as n_receipts", `${counts.receipts} as n_receipts`)
  .replace("17 as n_capital", `${caps.length} as n_capital`)
  .replace("30.00::numeric as capital_disbursed", `${disbursed}::numeric as capital_disbursed`)
  .replace("32.00::numeric as capital_collected", `${collected}::numeric as capital_collected`)
check("la copia sustituyó los 10 parámetros", sub.split("\n").filter((l, i) => l !== src.split("\n")[i]).length === 10)
const dir = mkdtempSync(join(tmpdir(), "m0017-"))
const upFile = join(dir, "up.sql")
writeFileSync(upFile, sub)

// Un conteo equivocado debe detener todo sin cambios.
const wrong = join(dir, "wrong.sql")
writeFileSync(wrong, sub.replace(`${counts.payments} as n_payments`, `${counts.payments + 1} as n_payments`))
let stopped = false
try { psql(wrong) } catch (e) { stopped = /pagos \(se esperaban/.test(String((e as { stderr?: string }).stderr)) }
check("con un conteo distinto se detiene y no cambia nada", stopped && (await snapshot()) === before && !(await service.from("expenses").select("id").eq("source_transaction_id", retiro.id)).data?.length)

console.log("\nA. Aplicar 0017")
psql(upFile)
check("cliente borrado", (await service.from("clients").select("id").eq("id", client.id)).data?.length === 0)
check("préstamos, cuotas, pagos y comprobantes borrados",
  (await service.from("loans").select("id").in("id", ids)).data?.length === 0 &&
  (await service.from("installments").select("id").in("loan_id", ids)).data?.length === 0 &&
  (await service.from("payments").select("id").in("loan_id", ids)).data?.length === 0 &&
  (await service.from("receipts").select("id").in("loan_id", ids)).data?.length === 0)
check("movimientos de Capital borrados", (await service.from("capital_transactions").select("id").in("reference_id", ids)).data?.length === 0)
check(`disponible cambia en −(cobrado − desembolsado) = ${-(collected - disbursed)}`, near((await cash()) - cashBefore, -(collected - disbursed)))
const exp = must(await service.from("expenses").select("*").eq("source_transaction_id", retiro.id), "gasto")
check("retiro convertido en gasto Otros de 1,850 del 2026-10-12", exp.length === 1 && exp[0].category === "otros" && near(num(exp[0].amount), 1850) && exp[0].expense_date === "2026-10-12" && exp[0].description === "Compra de la caja fuerte")
check("el retiro sigue en Capital", (await service.from("capital_transactions").select("id").eq("id", retiro.id)).data?.length === 1)
const audit = must(await service.from("audit_logs").select("description, old_data").eq("entity_id", client.id).eq("action", "migracion_borrar_cliente_prueba"), "auditoría")
check("queda en el historial con los conteos", audit.length === 1 && !!(audit[0].old_data as { counts?: unknown })?.counts)

console.log("\nB. Reversa 0017_down")
psql("database/migrations/0017_down.sql")
const after = await snapshot()
check("todas las filas volvieron idénticas (ids, códigos, montos, fechas)", after === before)
check("disponible igual que antes", near(await cash(), cashBefore))
check("el gasto de la caja fuerte se quitó", (await service.from("expenses").select("id").eq("source_transaction_id", retiro.id)).data?.length === 0)

// Compensar el retiro de prueba.
must(await admin.rpc("register_capital_movement", { p_type: "aporte", p_amount: 1850, p_description: `${tag} compensación del retiro de prueba`, p_transaction_date: "2026-10-12" }), "aporte")

console.log(`\n${passed} correctas, ${failed} fallidas`)
process.exit(failed > 0 ? 1 : 0)
