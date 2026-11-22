import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { buildWaMeUrl, formatDRPhone, normalizeDRPhone, pickClientWhatsapp } from "./phone"
import {
  firstName,
  generalClientMessage,
  greetingRD,
  installmentReminderMessage,
  loanSummaryMessage,
  overdueClientMessage,
  receiptMessage,
} from "./messages"

describe("normalizeDRPhone", () => {
  test("acepta los formatos comunes de RD", () => {
    for (const raw of ["829-789-9985", "(829) 789-9985", "8297899985", "+1 829 789 9985", "1-829-789-9985", "829.789.9985"]) {
      assert.equal(normalizeDRPhone(raw), "18297899985", raw)
    }
    assert.equal(normalizeDRPhone("809-555-1234"), "18095551234")
    assert.equal(normalizeDRPhone("849 555 1234"), "18495551234")
  })

  test("rechaza números que no son de RD o están incompletos", () => {
    for (const raw of ["305-555-1234", "829-789-998", "829-789-99851", "+34 612 345 678", "", "   ", "abc", "829-ABC-9985", "2-829-789-9985"]) {
      assert.equal(normalizeDRPhone(raw), null, raw)
    }
    assert.equal(normalizeDRPhone(null), null)
    assert.equal(normalizeDRPhone(undefined), null)
  })

  test("pickClientWhatsapp: primero el campo WhatsApp; si no es válido, el teléfono", () => {
    assert.equal(pickClientWhatsapp({ whatsapp: "829-111-2222", phone: "809-333-4444" }), "18291112222")
    assert.equal(pickClientWhatsapp({ whatsapp: "123", phone: "809-333-4444" }), "18093334444")
    assert.equal(pickClientWhatsapp({ whatsapp: null, phone: null }), null)
  })

  test("formato para mostrar y enlace wa.me", () => {
    assert.equal(formatDRPhone("18297899985"), "+1 829-789-9985")
    assert.equal(
      buildWaMeUrl("18297899985", "Buenos días, Ana. 50% & más"),
      "https://wa.me/18297899985?text=Buenos%20d%C3%ADas%2C%20Ana.%2050%25%20%26%20m%C3%A1s"
    )
  })
})

describe("mensajes", () => {
  // 09:00, 12:00, 18:59, 19:00 y 23:30 en RD (UTC−4, sin horario de verano).
  const MORNING = new Date("2026-11-18T13:00:00Z")
  const NOON = new Date("2026-11-18T16:00:00Z")
  const LATE_AFTERNOON = new Date("2026-11-18T22:59:00Z")
  const EVENING = new Date("2026-11-18T23:00:00Z")
  const NIGHT = new Date("2026-11-19T03:30:00Z")
  const SIGN = "\n\nAtentamente, CREDIA."

  test("saludo según la hora de RD", () => {
    assert.equal(greetingRD(new Date("2026-11-18T04:00:00Z")), "Buenos días") // 00:00
    assert.equal(greetingRD(MORNING), "Buenos días")
    assert.equal(greetingRD(new Date("2026-11-18T15:59:00Z")), "Buenos días") // 11:59
    assert.equal(greetingRD(NOON), "Buenas tardes")
    assert.equal(greetingRD(LATE_AFTERNOON), "Buenas tardes")
    assert.equal(greetingRD(EVENING), "Buenas noches")
    assert.equal(greetingRD(NIGHT), "Buenas noches")
  })

  test("firstName: solo el primer nombre con mayúscula inicial", () => {
    assert.equal(firstName("CARLOS MANUEL PÉREZ"), "Carlos")
    assert.equal(firstName("  carlos  pérez "), "Carlos")
    assert.equal(firstName("ÁNGEL"), "Ángel")
    assert.equal(firstName(""), "")
  })

  const pago = {
    clientName: "CARLOS PÉREZ",
    amountPaid: 2166.67,
    loanNumber: "PR-00017",
    installmentsLabel: "Cuota 3 de 6",
    paidOff: false,
    nextPaymentDate: "2026-11-25",
    now: MORNING,
  }

  test("1. pago", () => {
    assert.equal(
      receiptMessage(pago),
      "Buenos días, Carlos. Le confirmamos su pago de RD$2,166.67 al préstamo PR-00017 (cuota 3 de 6). Su próxima cuota vence el 25/11/2026. Gracias por su pago." +
        SIGN
    )
  })

  test("1. pago que salda el préstamo", () => {
    assert.equal(
      receiptMessage({ ...pago, installmentsLabel: "Cuota 6 de 6", paidOff: true, nextPaymentDate: null, now: NOON }),
      "Buenas tardes, Carlos. Le confirmamos su pago de RD$2,166.67 al préstamo PR-00017 (cuota 6 de 6). Con este pago su préstamo queda saldado. ¡Gracias por su confianza!" +
        SIGN
    )
  })

  test("1. pago de varias cuotas o abono: la etiqueta del recibo en minúscula", () => {
    assert.match(receiptMessage({ ...pago, installmentsLabel: "Cuotas 4 y 5 de 12" }), /\(cuotas 4 y 5 de 12\)\./)
    assert.match(receiptMessage({ ...pago, installmentsLabel: "Abono a cuota 3 de 6" }), /\(abono a cuota 3 de 6\)\./)
  })

  test("1. el enlace al comprobante solo aparece si se pasa (función apagada por ahora)", () => {
    assert.doesNotMatch(receiptMessage(pago), /http/)
    const withLink = receiptMessage({ ...pago, url: "https://credia.example/r/abc" })
    assert.match(withLink, /https:\/\/credia\.example\/r\/abc/)
    assert.ok(withLink.endsWith(SIGN))
  })

  const cuota = {
    clientName: "Ana Gómez",
    loanNumber: "PR-00020",
    installmentNumber: 4,
    remainingAmount: 1500,
    today: "2026-11-18",
    now: MORNING,
  }

  test("2. recordatorio previo", () => {
    assert.equal(
      installmentReminderMessage({ ...cuota, dueDate: "2026-11-19" }),
      "Buenos días, Ana. Le recordamos que la cuota 4 de su préstamo PR-00020, por RD$1,500.00, vence el 19/11/2026." + SIGN
    )
  })

  test("3. vence hoy", () => {
    assert.equal(
      installmentReminderMessage({ ...cuota, dueDate: "2026-11-18", now: EVENING }),
      "Buenas noches, Ana. Le recordamos que hoy vence la cuota 4 de su préstamo PR-00020, por RD$1,500.00." + SIGN
    )
  })

  test("4. atrasada", () => {
    assert.equal(
      installmentReminderMessage({ ...cuota, dueDate: "2026-11-11", now: LATE_AFTERNOON }),
      "Buenas tardes, Ana. Le informamos que la cuota 4 de su préstamo PR-00020, por RD$1,500.00, venció el 11/11/2026. Le agradecemos ponerse al día a la mayor brevedad. Si ya realizó el pago, por favor ignore este mensaje." +
        SIGN
    )
  })

  const vencida = (loanNumber: string, n: number, amount: number, dueDate: string) => ({
    loanNumber,
    installmentNumber: n,
    remainingAmount: amount,
    dueDate,
  })

  test("5. morosos: varias cuotas de un préstamo", () => {
    assert.equal(
      overdueClientMessage({
        clientName: "ana",
        overdue: [vencida("PR-00020", 3, 1500, "2026-11-04"), vencida("PR-00020", 4, 1500, "2026-11-11")],
        today: "2026-11-18",
        now: MORNING,
      }),
      "Buenos días, Ana. Le informamos que su préstamo PR-00020 tiene 2 cuotas vencidas por un total de RD$3,000.00. Le agradecemos comunicarse con nosotros para ponerse al día." +
        SIGN
    )
  })

  test("5. morosos: varios préstamos", () => {
    assert.match(
      overdueClientMessage({
        clientName: "Ana",
        overdue: [
          vencida("PR-00021", 1, 800, "2026-11-01"),
          vencida("PR-00020", 4, 1500, "2026-11-11"),
          vencida("PR-00020", 3, 1500, "2026-11-04"),
        ],
        today: "2026-11-18",
        now: MORNING,
      }),
      /sus préstamos PR-00020 y PR-00021 tienen 3 cuotas vencidas por un total de RD\$3,800\.00\./
    )
  })

  test("5. morosos con una sola cuota vencida → mensaje de cuota atrasada", () => {
    assert.equal(
      overdueClientMessage({ clientName: "Ana", overdue: [vencida("PR-00020", 4, 1500, "2026-11-11")], today: "2026-11-18", now: MORNING }),
      installmentReminderMessage({ ...cuota, dueDate: "2026-11-11" })
    )
  })

  const resumen = {
    clientName: "carlos",
    loanNumber: "PR-00020",
    paidInstallments: 2,
    totalInstallments: 6,
    paidOff: false,
    today: "2026-11-18",
    now: MORNING,
  }

  test("6. resumen del préstamo", () => {
    assert.equal(
      loanSummaryMessage({ ...resumen, next: { number: 3, amount: 1500, dueDate: "2026-11-25" } }),
      "Buenos días, Carlos. Le compartimos el estado de su préstamo PR-00020: lleva 2 de 6 cuotas pagadas. Su próxima cuota, por RD$1,500.00, vence el 25/11/2026." +
        SIGN
    )
  })

  test("6. resumen con la cuota vencida y con el préstamo saldado", () => {
    assert.match(
      loanSummaryMessage({ ...resumen, next: { number: 3, amount: 1500, dueDate: "2026-11-11" } }),
      /Su cuota 3, por RD\$1,500\.00, venció el 11\/11\/2026\./
    )
    assert.equal(
      loanSummaryMessage({ ...resumen, paidInstallments: 6, paidOff: true, next: null }),
      "Buenos días, Carlos. Le compartimos el estado de su préstamo PR-00020: lleva 6 de 6 cuotas pagadas. Su préstamo está saldado. ¡Gracias por su confianza!" +
        SIGN
    )
  })

  test("7. mensaje general", () => {
    assert.equal(generalClientMessage("CARLOS PÉREZ", NIGHT), "Buenas noches, Carlos. Le saluda CREDIA." + SIGN)
  })

  test("ningún mensaje dice NEXA, trata de tú ni muestra el saldo", () => {
    const all = [
      receiptMessage(pago),
      receiptMessage({ ...pago, paidOff: true, nextPaymentDate: null }),
      installmentReminderMessage({ ...cuota, dueDate: "2026-11-19" }),
      installmentReminderMessage({ ...cuota, dueDate: "2026-11-18" }),
      installmentReminderMessage({ ...cuota, dueDate: "2026-11-11" }),
      overdueClientMessage({
        clientName: "Ana",
        overdue: [vencida("PR-1", 1, 1, "2026-11-01"), vencida("PR-1", 2, 1, "2026-11-08")],
        today: "2026-11-18",
      }),
      loanSummaryMessage({ ...resumen, next: { number: 3, amount: 1500, dueDate: "2026-11-25" } }),
      loanSummaryMessage({ ...resumen, paidOff: true, next: null }),
      generalClientMessage("Ana"),
    ]
    for (const m of all) {
      assert.doesNotMatch(m, /NEXA/i, m)
      assert.doesNotMatch(m, /(^|[^\p{L}])(tú|tu|te|ti|contigo|hola)([^\p{L}]|$)/iu, m)
      assert.doesNotMatch(m, /saldo pendiente|su saldo/i, m)
      assert.ok(m.endsWith(SIGN), m)
      assert.ok(m.length < 2000)
    }
  })
})
