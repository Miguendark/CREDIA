/**
 * Números de WhatsApp de República Dominicana (plan NANP, código de país 1;
 * áreas 809, 829 y 849). Se normalizan a "1" + 10 dígitos, que es el formato
 * que espera wa.me (y la Cloud API en la fase B).
 */

const DR_AREA_CODES = ["809", "829", "849"]

/**
 * Devuelve el número normalizado (p. ej. "18297899985") o null si no es un
 * número dominicano válido. Acepta espacios, guiones, paréntesis, puntos y
 * el prefijo +1 o 1.
 */
export function normalizeDRPhone(raw: string | null | undefined): string | null {
  if (!raw) return null
  // Solo se permiten dígitos y separadores comunes: un número con letras se rechaza.
  if (!/^[\d\s()+.-]+$/.test(raw.trim())) return null
  const digits = raw.replace(/\D/g, "")
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits
  if (local.length !== 10 || !DR_AREA_CODES.includes(local.slice(0, 3))) return null
  return `1${local}`
}

/** El número de WhatsApp del cliente: primero el campo WhatsApp y, si no es válido, el teléfono. */
export function pickClientWhatsapp(client: { whatsapp?: string | null; phone?: string | null }): string | null {
  return normalizeDRPhone(client.whatsapp) ?? normalizeDRPhone(client.phone)
}

/** "18297899985" → "+1 829-789-9985" (para mostrar). */
export function formatDRPhone(normalized: string): string {
  const local = normalized.slice(1)
  return `+1 ${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}`
}

/** Enlace wa.me con el mensaje ya escrito. `phone` debe venir normalizado. */
export function buildWaMeUrl(phone: string, text: string): string {
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`
}
