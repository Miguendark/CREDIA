"use server"

import { headers } from "next/headers"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { WHATSAPP_ENABLED } from "@/lib/whatsapp/enabled"
import { prepareWhatsappSend, type WhatsappTarget } from "@/services/whatsapp-sends.service"

const targetSchema = z.object({
  type: z.enum(["receipt", "installment", "overdue_client", "loan"]),
  id: z.uuid(),
})

export type WhatsappSendActionResult =
  | { success: true; url: string; phoneLabel: string }
  | { success: false; message: string }

/** Dirección pública de NEXA para el enlace del comprobante. */
async function siteUrl(): Promise<string> {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL
  const h = await headers()
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000"
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")
  return `${proto}://${host}`
}

/**
 * Arma el mensaje de WhatsApp, lo registra y devuelve el enlace wa.me.
 * Permisos: los valida la base (RLS y las RPC de la migración 0015).
 */
export async function prepareWhatsappSendAction(target: WhatsappTarget): Promise<WhatsappSendActionResult> {
  if (!WHATSAPP_ENABLED) return { success: false, message: "WhatsApp no está disponible" }
  const parsed = targetSchema.safeParse(target)
  if (!parsed.success) return { success: false, message: "Solicitud inválida" }
  try {
    const supabase = await createClient()
    const result = await prepareWhatsappSend(supabase, parsed.data as WhatsappTarget, await siteUrl())
    return { success: true, ...result }
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : "No se pudo preparar el mensaje" }
  }
}
