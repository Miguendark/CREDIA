/**
 * Interruptor de WhatsApp (envío registrado, bandeja y enlace público al
 * comprobante). APAGADO por defecto: la función no está terminada. Para
 * encenderlo, NEXT_PUBLIC_WHATSAPP_ENABLED=true y volver a compilar (Next la
 * fija al compilar). No afecta a los enlaces simples de wa.me.
 */
export const WHATSAPP_ENABLED = process.env.NEXT_PUBLIC_WHATSAPP_ENABLED === "true"
