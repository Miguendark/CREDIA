import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { countsAsLent, loanBalance, loanNextPayment, type BalanceLoan } from "./loan-balance"

const base: BalanceLoan = {
  status: "activo",
  cancel_reason: null,
  outstanding_principal: 4000,
  outstanding_interest: 600.5,
  next_payment_date: "2026-12-01",
}

describe("loanBalance / loanNextPayment", () => {
  test("activo: capital + interés y próxima fecha", () => {
    assert.equal(loanBalance(base), 4600.5)
    assert.equal(loanNextPayment(base), "2026-12-01")
    assert.equal(countsAsLent(base), true)
  })

  test("cancelado por reembolso: saldo 0, sin próximo pago, no cuenta como prestado", () => {
    const l = { ...base, status: "cancelado" as const, cancel_reason: "reembolso" as const }
    assert.equal(loanBalance(l), 0)
    assert.equal(loanNextPayment(l), null)
    assert.equal(countsAsLent(l), false)
  })

  test("cancelado por incobrable: saldo = capital no recuperado, sin próximo pago", () => {
    const l = { ...base, status: "cancelado" as const, cancel_reason: "incobrable" as const }
    assert.equal(loanBalance(l), 4000)
    assert.equal(loanNextPayment(l), null)
    assert.equal(countsAsLent(l), true)
  })

  test("cancelado antiguo sin motivo: igual que incobrable", () => {
    const l = { ...base, status: "cancelado" as const }
    assert.equal(loanBalance(l), 4000)
    assert.equal(countsAsLent(l), true)
  })
})
