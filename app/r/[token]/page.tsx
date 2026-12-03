import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { WHATSAPP_ENABLED } from "@/lib/whatsapp/enabled"
import { formatCurrency, formatDate } from "@/lib/utils/format"

/**
 * Comprobante de pago público (enlace enviado por WhatsApp). No requiere
 * sesión: lo lee get_shared_receipt (migración 0015), que solo devuelve los
 * datos impresos en el comprobante y nada si el enlace no existe, expiró o
 * fue revocado. No se indexa ni manda el enlace como "referer".
 */
export const metadata: Metadata = {
  // "absolute": sin la plantilla "· NEXA" del sistema; el cliente solo ve CREDIA.
  title: { absolute: "Comprobante de pago · CREDIA" },
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
}

const HEADER_BLUE = "#0B1F4B"
const AMOUNT_GREEN = "#16A34A"

function formatDateTimeRD(value: string): string {
  return new Intl.DateTimeFormat("es-DO", {
    timeZone: "America/Santo_Domingo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(value))
}

export default async function SharedReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  if (!WHATSAPP_ENABLED) notFound()

  const { token } = await params
  const supabase = await createClient()
  const { data } = await supabase.rpc("get_shared_receipt", { p_token: token })
  const receipt = data?.[0]

  if (!receipt) {
    return (
      <main className="flex min-h-svh items-center justify-center bg-neutral-100 px-4 py-10 text-neutral-900">
        <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-sm">
          <p className="text-lg font-semibold">Enlace no disponible</p>
          <p className="mt-2 text-sm text-neutral-600">
            Este enlace de comprobante no es válido o ya venció. Si necesita su comprobante, comuníquese con CREDIA.
          </p>
        </div>
      </main>
    )
  }

  const percent =
    receipt.total_installments > 0
      ? Math.min(100, Math.round((receipt.installments_paid_count / receipt.total_installments) * 100))
      : 0
  const balance = Number(receipt.outstanding_balance)

  return (
    <main className="flex min-h-svh justify-center bg-neutral-100 px-4 py-6 text-neutral-900 sm:py-10">
      <article className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-sm">
        <header className="flex items-center justify-between px-5 py-5 text-white" style={{ backgroundColor: HEADER_BLUE }}>
          <div>
            <p className="text-xl font-bold tracking-tight">CREDIA</p>
            <p className="text-xs text-white/70">Comprobante de pago</p>
          </div>
          <p className="font-mono text-sm">{receipt.receipt_number}</p>
        </header>

        {receipt.is_voided && (
          <div className="bg-red-50 px-5 py-3 text-sm font-medium text-red-700">
            Este comprobante fue anulado. Comuníquese con CREDIA si tiene dudas.
          </div>
        )}

        <section className="space-y-1 px-5 pt-6 text-center">
          <p className="text-sm text-neutral-500">Monto pagado</p>
          <p className="text-4xl font-bold tabular-nums" style={{ color: AMOUNT_GREEN }}>
            {formatCurrency(Number(receipt.amount_paid))}
          </p>
          <p className="text-sm text-neutral-600">{receipt.installments_label}</p>
        </section>

        <dl className="mx-5 mt-6 divide-y divide-neutral-100 border-y border-neutral-100 text-sm">
          <Row label="Cliente" value={receipt.client_name} />
          <Row label="Préstamo" value={receipt.loan_number} mono />
          <Row label="Fecha de pago" value={formatDate(receipt.payment_date)} />
          {/* El saldo pendiente no se muestra al cliente; solo si el préstamo quedó saldado. */}
          {balance <= 0.01 && <Row label="Estado del préstamo" value="Saldado" />}
          {balance > 0.01 && receipt.next_payment_date && (
            <Row label="Próxima cuota" value={formatDate(receipt.next_payment_date)} />
          )}
          <Row label="Recibido por" value={receipt.collector_name} />
        </dl>

        <section className="px-5 pt-5">
          <div className="flex justify-between text-xs text-neutral-500">
            <span>Cuotas pagadas</span>
            <span className="tabular-nums">
              {receipt.installments_paid_count} de {receipt.total_installments}
            </span>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-neutral-100">
            <div className="h-full rounded-full" style={{ width: `${percent}%`, backgroundColor: AMOUNT_GREEN }} />
          </div>
        </section>

        <footer className="mt-6 space-y-1 bg-neutral-50 px-5 py-4 text-center text-xs text-neutral-500">
          <p>Emitido el {formatDateTimeRD(receipt.issued_at)}</p>
          <p>Este enlace es personal y vence el {formatDateTimeRD(receipt.link_expires_at)}.</p>
        </footer>
      </article>
    </main>
  )
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <dt className="text-neutral-500">{label}</dt>
      <dd className={mono ? "font-mono text-right" : "text-right font-medium"}>{value}</dd>
    </div>
  )
}
