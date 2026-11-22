/**
 * Pruebas de integración de WhatsApp fase A (migración 0015) contra nexa-pruebas.
 *
 *   npx tsx database/tests/whatsapp.integration.mts
 *
 * - Lee SOLO .env.pruebas.local y se detiene si la URL no es nexa-pruebas.
 * - Crea (una sola vez) clientes y un préstamo "QA WA". Cada corrida crea además
 *   un préstamo pequeño "QA WA anular" para probar el comprobante anulado.
 * - Usa el mismo servicio que la app (services/whatsapp-sends.service.ts).
 * - Nunca hace DELETE ni TRUNCATE. Solo modifica fechas de enlaces QA para
 *   simular un enlace vencido.
 */
import { config } from "dotenv"
import { createHash, randomBytes } from "node:crypto"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { calculateLoan } from "../../lib/finance/loan-calculator.ts"
import { allocatePayment } from "../../lib/finance/payment-allocator.ts"
import { todayRD, addDaysIso } from "../../lib/utils/date.ts"
import { prepareWhatsappSend } from "../../services/whatsapp-sends.service.ts"
import { pickClientWhatsapp } from "../../lib/whatsapp/phone.ts"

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

const SITE = "https://nexa.example"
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
async function rejects(p: Promise<unknown>, re: RegExp, name: string) {
  try {
    await p
    check(name, false, "no dio error")
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    check(`${name} → "${msg}"`, re.test(msg), msg)
  }
}
const countSends = async () => num((await service.from("whatsapp_sends").select("id", { count: "exact", head: true })).count)

// ---------- Usuarios QA ----------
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
const { db: admin } = await qaUser("admin")
const { db: supervisor } = await qaUser("supervisor")
const { db: cobrador, id: cobradorId } = await qaUser("cobrador")

// ---------- Datos QA ----------
async function qaClient(name: string, phone: string): Promise<string> {
  const row = must(await service.from("clients").select("id").eq("full_name", name).maybeSingle(), "cliente")
  if (row) return row.id as string
  return must(await admin.from("clients").insert({ full_name: name, phone }).select("id").single(), "crear cliente").id as string
}
const clientId = await qaClient("QA WA Cliente", "(829) 555-0101")
// Cliente con número extranjero (no se usa en pantalla; "QA WA SinNumero" puede editarse al probar).
const badClientId = await qaClient("QA WA Numero Extranjero", "305-555-1234")
const badClient = must(await service.from("clients").select("phone, whatsapp").eq("id", badClientId).single(), "cliente extranjero")
if (pickClientWhatsapp(badClient) !== null) {
  console.error("DETENIDO: alguien cambió el número de \"QA WA Numero Extranjero\"; la prueba de número inválido no aplicaría.")
  process.exit(1)
}

async function createLoan(client: string, note: string, o: { principal: number; n: number; freq: "weekly" | "monthly"; start: string; first: string }) {
  const calc = calculateLoan({ principal: o.principal, interestRate: 10, interestType: "fixed_capital", numberOfInstallments: o.n, frequency: o.freq, firstPaymentDate: o.first })
  return must(await admin.rpc("create_loan_with_installments", {
    p_client_id: client, p_principal_amount: o.principal, p_interest_rate: 10, p_interest_type: "fixed_capital",
    p_number_of_installments: o.n, p_installment_amount: calc.installmentAmount, p_total_interest: calc.totalInterest,
    p_total_amount: calc.totalAmount, p_frequency: o.freq, p_start_date: o.start, p_first_payment_date: o.first, p_notes: note,
    p_installments: calc.installments.map((i) => ({ installment_number: i.installmentNumber, due_date: i.dueDate, principal_amount: i.principalAmount, interest_amount: i.interestAmount, total_amount: i.totalAmount })),
  }), "crear préstamo") as { id: string }
}
async function payAndReceipt(db: Db, client: string, loanId: string, amount: number, note: string): Promise<string> {
  const open = must(await service.from("installments").select("*").eq("loan_id", loanId).in("status", ["pendiente", "parcial"]).order("installment_number"), "cuotas")
  const { allocations } = allocatePayment(open.map((i) => ({ id: i.id, installmentNumber: i.installment_number, interestAmount: num(i.interest_amount), totalAmount: num(i.total_amount), remainingAmount: num(i.remaining_amount) })), amount)
  const payments = must(await db.rpc("register_payment", {
    p_loan_id: loanId, p_client_id: client, p_payment_method: "efectivo", p_payment_date: todayRD(), p_receipt_number: null, p_notes: note,
    p_allocations: allocations.map((a) => ({ installment_id: a.installmentId, amount: a.amount, principal_applied: a.principalApplied, interest_applied: a.interestApplied })),
  }), "pago") as { id: string }[]
  const receipt = must(await db.rpc("create_receipt", { p_payment_ids: payments.map((p) => p.id) }), "recibo") as { id: string }
  return receipt.id
}

const today = todayRD()
const NOTE = "QA WA"
let loan = must(await service.from("loans").select("id").eq("notes", NOTE).maybeSingle(), "préstamo QA WA")
if (!loan) {
  console.log("     Creando préstamo QA WA (solo la primera vez)…")
  // Semanal de 4 cuotas: la 1 la cobra el cobrador hoy; la 2 vence hace 7 días (atrasada).
  loan = await createLoan(clientId, NOTE, { principal: 4000, n: 4, freq: "weekly", start: addDaysIso(today, -21), first: addDaysIso(today, -14) })
  await payAndReceipt(cobrador, clientId, loan.id, 1100, NOTE)
}
const loanId = loan.id as string
const cobradorReceipt = must(await service.from("receipts").select("id, receipt_number").eq("loan_id", loanId).eq("status", "activo").eq("collector_id", cobradorId).limit(1).single(), "recibo del cobrador")

// Cada corrida: préstamo pequeño cobrado por el admin (para el comprobante ajeno y el anulado).
const voidLoan = await createLoan(clientId, "QA WA anular", { principal: 500, n: 2, freq: "monthly", start: today, first: addDaysIso(today, 30) })
const adminReceiptId = await payAndReceipt(admin, clientId, voidLoan.id, 100, "QA WA anular")

// ===== A. Seguridad =====
console.log("A. Seguridad")
{
  const r1 = await anon.rpc("log_whatsapp_send", { p_kind: "cobro_manual", p_phone: "18295550101", p_body: "x", p_client_id: clientId })
  check("anon no puede registrar envíos", !!r1.error)
  const r2 = await anon.rpc("create_receipt_share_link", { p_receipt_id: cobradorReceipt.id, p_token: randomBytes(32).toString("base64url") })
  check("anon no puede crear enlaces", !!r2.error)
  const r3 = await anon.from("whatsapp_sends").select("id")
  check("anon no lee whatsapp_sends", !!r3.error || (r3.data ?? []).length === 0)
  const r4 = await admin.from("receipt_share_links").select("id")
  check("nadie lee receipt_share_links directo (ni admin)", !!r4.error)
  const r5 = await admin.from("whatsapp_sends").insert({ kind: "cobro_manual", channel: "manual", status: "generado", client_id: clientId, phone: "18295550101", body: "x" })
  check("ni admin inserta directo en whatsapp_sends", !!r5.error)
  const r6 = await anon.rpc("get_shared_receipt", { p_token: "no-es-un-token" })
  check("token con formato inválido → nada", !r6.error && (r6.data ?? []).length === 0, r6.error?.message)
  const r7 = await anon.rpc("get_shared_receipt", { p_token: randomBytes(32).toString("base64url") })
  check("token inexistente → nada", !r7.error && (r7.data ?? []).length === 0, r7.error?.message)
}

// ===== B0. Comprobante SIN enlace (la función está apagada por defecto) =====
console.log("\nB0. Comprobante con el enlace apagado (por defecto)")
{
  delete process.env.WHATSAPP_RECEIPT_LINK_ENABLED
  const links = num((await service.from("receipt_share_links").select("id", { count: "exact", head: true })).count)
  const res = await prepareWhatsappSend(cobrador, { type: "receipt", id: cobradorReceipt.id }, SITE)
  const text = decodeURIComponent(res.url.split("?text=")[1])
  check("mensaje de pago con el texto acordado", /^Buen(os días|as tardes|as noches), Qa\. Le confirmamos su pago de RD\$1,100\.00 al préstamo PR-\d+ \(cuota 1 de 4\)\. Su próxima cuota vence el \d\d\/\d\d\/\d{4}\. Gracias por su pago\.\n\nAtentamente, CREDIA\.$/.test(text), text)
  check("sin enlace ni saldo", !/http|saldo pendiente/i.test(text))
  check("no se creó ningún enlace", num((await service.from("receipt_share_links").select("id", { count: "exact", head: true })).count) === links)
  const sent = must(await service.from("whatsapp_sends").select("body").order("created_at", { ascending: false }).limit(1).single(), "envío")
  check("se registró el mismo texto que se envía", sent.body === text)
}

// ===== B. Comprobante con enlace (función activada) =====
console.log("\nB. Comprobante con el enlace ACTIVADO: mensaje, enlace público y registro")
let token = ""
process.env.WHATSAPP_RECEIPT_LINK_ENABLED = "true"
{
  const before = await countSends()
  const res = await prepareWhatsappSend(cobrador, { type: "receipt", id: cobradorReceipt.id }, SITE)
  check("wa.me al número normalizado", res.url.startsWith("https://wa.me/18295550101?text="), res.url.slice(0, 40))
  check("se muestra +1 829-555-0101", res.phoneLabel === "+1 829-555-0101")
  const text = decodeURIComponent(res.url.split("?text=")[1])
  const m = text.match(/https:\/\/nexa\.example\/r\/([A-Za-z0-9_-]{43})/)
  check("el mensaje trae el enlace con token de 43 caracteres", !!m, text)
  token = m?.[1] ?? ""
  check("el mensaje menciona el monto y el préstamo", /RD\$1,100\.00/.test(text) && /PR-\d+/.test(text), text)
  check("se registró 1 envío", (await countSends()) === before + 1)

  const sent = must(await service.from("whatsapp_sends").select("*").order("created_at", { ascending: false }).limit(1).single(), "envío")
  check("registro: comprobante · manual · generado · cobrador", sent.kind === "comprobante" && sent.channel === "manual" && sent.status === "generado" && sent.created_by === cobradorId)
  check("registro: cliente, préstamo y recibo correctos", sent.client_id === clientId && sent.loan_id === loanId && sent.receipt_id === cobradorReceipt.id)
  check("el texto guardado NO contiene el token", !sent.body.includes(token) && sent.body.includes("/r/…"))

  const link = must(await service.from("receipt_share_links").select("*").eq("receipt_id", cobradorReceipt.id).order("created_at", { ascending: false }).limit(1).single(), "enlace")
  const expected = createHash("sha256").update(token, "utf8").digest("hex")
  check("en la base solo está el SHA-256 del token", String(link.token_hash).replace(/^\\x/, "") === expected)
  const days = (Date.parse(link.expires_at) - Date.parse(link.created_at)) / 86_400_000
  check(`vence a los 7 días (${days.toFixed(3)})`, Math.abs(days - 7) < 0.001)

  const audit = must(await service.from("audit_logs").select("action").in("action", ["compartir_recibo", "enviar_whatsapp"]).gte("created_at", link.created_at), "auditoría")
  check("auditoría: compartir_recibo y enviar_whatsapp", audit.some((a) => a.action === "compartir_recibo") && audit.some((a) => a.action === "enviar_whatsapp"))

  const pub = must(await anon.rpc("get_shared_receipt", { p_token: token }), "público") as Record<string, unknown>[]
  check("visitante sin sesión ve el comprobante", pub.length === 1 && pub[0].receipt_number === cobradorReceipt.receipt_number)
  const keys = Object.keys(pub[0] ?? {}).sort().join(",")
  check("solo los datos del comprobante (sin cédula, teléfono, ids)", keys === "amount_paid,client_name,collector_name,installments_label,installments_paid_count,is_voided,issued_at,link_expires_at,loan_number,next_payment_date,outstanding_balance,payment_date,receipt_number,total_installments", keys)
}

// ===== C. Enlace vencido, revocado y comprobante anulado =====
console.log("\nC. Enlace vencido, revocado y comprobante anulado")
{
  // Vencido: se mueven las fechas del enlace QA al pasado (no se borra nada).
  const t1 = randomBytes(32).toString("base64url")
  must(await admin.rpc("create_receipt_share_link", { p_receipt_id: cobradorReceipt.id, p_token: t1 }), "enlace t1")
  const h1 = "\\x" + createHash("sha256").update(t1, "utf8").digest("hex")
  must(await service.from("receipt_share_links").update({ created_at: new Date(Date.now() - 8 * 86_400_000).toISOString(), expires_at: new Date(Date.now() - 86_400_000).toISOString() }).eq("token_hash", h1).select("id"), "vencer")
  check("enlace vencido → nada", (must(await anon.rpc("get_shared_receipt", { p_token: t1 }), "t1") as unknown[]).length === 0)

  const t2 = randomBytes(32).toString("base64url")
  must(await admin.rpc("create_receipt_share_link", { p_receipt_id: cobradorReceipt.id, p_token: t2 }), "enlace t2")
  const h2 = "\\x" + createHash("sha256").update(t2, "utf8").digest("hex")
  must(await service.from("receipt_share_links").update({ revoked_at: new Date().toISOString() }).eq("token_hash", h2).select("id"), "revocar")
  check("enlace revocado → nada", (must(await anon.rpc("get_shared_receipt", { p_token: t2 }), "t2") as unknown[]).length === 0)

  // Comprobante del admin: el cobrador no puede compartirlo; el admin sí; al anularlo, el enlace lo dice.
  await rejects(prepareWhatsappSend(cobrador, { type: "receipt", id: adminReceiptId }, SITE), /no existe o no tienes acceso|Solo puedes compartir/, "cobrador NO comparte un comprobante que no cobró")
  const t3 = randomBytes(32).toString("base64url")
  const r = await cobrador.rpc("create_receipt_share_link", { p_receipt_id: adminReceiptId, p_token: t3 })
  check(`RPC también lo rechaza al cobrador → "${r.error?.message}"`, !!r.error && /Solo puedes compartir/.test(r.error.message))
  const res = await prepareWhatsappSend(admin, { type: "receipt", id: adminReceiptId }, SITE)
  const t4 = decodeURIComponent(res.url).match(/\/r\/([A-Za-z0-9_-]{43})/)?.[1] ?? ""
  must(await admin.rpc("void_receipt", { p_receipt_id: adminReceiptId, p_reason: "QA WA prueba de anulación" }), "anular")
  const pub = must(await anon.rpc("get_shared_receipt", { p_token: t4 }), "t4") as { is_voided: boolean }[]
  check("enlace de un comprobante anulado lo muestra como anulado", pub.length === 1 && pub[0].is_voided === true)
  await rejects(prepareWhatsappSend(admin, { type: "receipt", id: adminReceiptId }, SITE), /anulado no se puede compartir/, "un comprobante anulado ya no se comparte")
}
delete process.env.WHATSAPP_RECEIPT_LINK_ENABLED

// ===== D. Cobros, morosos y préstamo =====
console.log("\nD. Recordatorio de cuota, cliente moroso y resumen del préstamo")
{
  const inst = must(await service.from("installments").select("id, installment_number, due_date").eq("loan_id", loanId).neq("status", "pagada").order("installment_number").limit(1).single(), "cuota")
  const r1 = await prepareWhatsappSend(cobrador, { type: "installment", id: inst.id }, SITE)
  const t1 = decodeURIComponent(r1.url.split("?text=")[1])
  check(`recordatorio de la cuota ${inst.installment_number}`, t1.includes(`la cuota ${inst.installment_number} de su préstamo`) && /(vence|venció)/.test(t1), t1)
  const s1 = must(await service.from("whatsapp_sends").select("kind, installment_id, loan_id").order("created_at", { ascending: false }).limit(1).single(), "envío")
  check("registro: cobro_manual con su cuota y préstamo", s1.kind === "cobro_manual" && s1.installment_id === inst.id && s1.loan_id === loanId)

  const r2 = await prepareWhatsappSend(admin, { type: "overdue_client", id: clientId }, SITE)
  const t2 = decodeURIComponent(r2.url.split("?text=")[1])
  check("moroso: cuotas vencidas y total (o cuota atrasada si es una sola)", /(tiene \d+ cuotas vencidas por un total de RD\$|venció el)/.test(t2), t2)

  const r3 = await prepareWhatsappSend(supervisor, { type: "loan", id: loanId }, SITE)
  const t3 = decodeURIComponent(r3.url.split("?text=")[1])
  check("resumen: lleva N de 4 cuotas pagadas, sin saldo", /lleva \d+ de 4 cuotas pagadas\./.test(t3) && !/saldo pendiente/i.test(t3), t3)

  for (const t of [t1, t2, t3]) {
    check("termina con la firma, sin NEXA ni tú", t.endsWith("\n\nAtentamente, CREDIA.") && !/NEXA|\b(tú|te|hola)\b/i.test(t), t)
  }
  const s3 = must(await service.from("whatsapp_sends").select("kind").order("created_at", { ascending: false }).limit(1).single(), "envío")
  check("registro: prestamo_manual", s3.kind === "prestamo_manual")

  const before = await countSends()
  await rejects(prepareWhatsappSend(admin, { type: "overdue_client", id: badClientId }, SITE), /no tiene un número de WhatsApp válido/, "cliente con número extranjero")
  check("…y no se registró nada", (await countSends()) === before)
}

// ===== E. Validaciones de la RPC =====
console.log("\nE. Validaciones de log_whatsapp_send")
{
  const base = { p_kind: "cobro_manual", p_phone: "18295550101", p_body: "Hola", p_client_id: clientId }
  const e = async (args: Record<string, unknown>, re: RegExp, name: string) => {
    const r = await admin.rpc("log_whatsapp_send", { ...base, ...args })
    check(`${name} → "${r.error?.message}"`, !!r.error && re.test(r.error.message))
  }
  await e({ p_kind: "recordatorio_hoy" }, /no permitido/, "tipo automático no se registra como manual")
  await e({ p_phone: "13055551234" }, /no válido/, "número no dominicano")
  await e({ p_body: "   " }, /vacío/, "mensaje vacío")
  await e({ p_body: "x".repeat(2001) }, /largo/, "mensaje de más de 2000")
  await e({ p_client_id: badClientId, p_loan_id: loanId }, /no corresponde al cliente/, "préstamo de otro cliente")
  await e({ p_kind: "prestamo_manual" }, /Falta el préstamo/, "resumen sin préstamo")
  await e({ p_kind: "comprobante", p_loan_id: loanId }, /Falta el comprobante/, "comprobante sin recibo")
  await e({ p_receipt_id: cobradorReceipt.id, p_loan_id: loanId }, /Solo el envío de comprobante/, "recibo en un envío que no es comprobante")
}

// ===== F. Quién ve qué =====
console.log("\nF. Visibilidad de whatsapp_sends")
{
  const all = must(await service.from("whatsapp_sends").select("id, created_by"), "todos")
  const sup = must(await supervisor.from("whatsapp_sends").select("id"), "supervisor")
  const cob = must(await cobrador.from("whatsapp_sends").select("id, created_by"), "cobrador")
  check(`supervisor ve todos (${sup.length} de ${all.length})`, sup.length === all.length)
  check(`cobrador ve solo los suyos (${cob.length})`, cob.length > 0 && cob.every((r) => r.created_by === cobradorId) && cob.length === all.filter((r) => r.created_by === cobradorId).length)
}

console.log(`\n${failed === 0 ? "✔" : "✖"} ${passed} correctas, ${failed} fallidas`)
process.exit(failed === 0 ? 0 : 1)
