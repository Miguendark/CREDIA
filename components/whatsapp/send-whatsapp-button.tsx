"use client"

import { useState } from "react"
import { Loader2, MessageCircle } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { prepareWhatsappSendAction } from "@/app/(app)/whatsapp/send-actions"
import { WHATSAPP_ENABLED } from "@/lib/whatsapp/enabled"
import { pickClientWhatsapp } from "@/lib/whatsapp/phone"
import type { WhatsappTarget } from "@/services/whatsapp-sends.service"

/**
 * Botón "Enviar por WhatsApp" (fase A): el servidor arma el mensaje y lo
 * registra; aquí solo se abre wa.me. La ventana se abre en el mismo clic
 * (antes de esperar al servidor) para que el navegador no la bloquee.
 *
 * `contact`: si se conoce el teléfono del cliente, el botón aparece
 * desactivado cuando no es un número válido de RD. El servidor lo vuelve a
 * validar de todas formas.
 */
export function SendWhatsappButton({
  target,
  contact,
  label = "Enviar por WhatsApp",
  iconOnly = false,
  variant = "outline",
  size,
  className,
  wrapperClassName,
  disabled = false,
  disabledReason,
}: {
  target: WhatsappTarget
  contact?: { phone?: string | null; whatsapp?: string | null }
  label?: string
  iconOnly?: boolean
  variant?: "outline" | "ghost" | "default" | "secondary"
  size?: "default" | "sm" | "icon-sm" | "icon"
  className?: string
  /** Clases del contenedor (p. ej. "flex-1" dentro de una fila de botones). */
  wrapperClassName?: string
  disabled?: boolean
  disabledReason?: string
}) {
  const [busy, setBusy] = useState(false)
  const invalidPhone = contact !== undefined && pickClientWhatsapp(contact) === null
  const reason = disabled ? disabledReason : invalidPhone ? "Sin número de WhatsApp válido (809, 829 u 849)" : undefined
  const title = reason ?? label

  if (!WHATSAPP_ENABLED) return null

  async function handleClick() {
    setBusy(true)
    const win = window.open("about:blank", "_blank")
    try {
      const result = await prepareWhatsappSendAction(target)
      if (!result.success) {
        win?.close()
        toast.error(result.message)
        return
      }
      if (win) {
        win.opener = null
        win.location.href = result.url
      } else {
        window.location.href = result.url
      }
      toast.success(`Mensaje listo en WhatsApp para ${result.phoneLabel}`)
    } catch {
      win?.close()
      toast.error("No se pudo preparar el mensaje de WhatsApp")
    } finally {
      setBusy(false)
    }
  }

  const icon = busy ? <Loader2 className="size-4 animate-spin" /> : <MessageCircle className="size-4" />
  const isDisabled = busy || disabled || invalidPhone

  // Un botón desactivado no recibe el puntero: el span conserva el aviso al pasar el mouse.
  return (
    <span title={title} className={cn("inline-flex", wrapperClassName)}>
      <Button
        type="button"
        variant={variant}
        size={size ?? (iconOnly ? "icon-sm" : "default")}
        className={cn(!iconOnly && "w-full", className)}
        onClick={handleClick}
        disabled={isDisabled}
        aria-label={iconOnly ? label : undefined}
      >
        {icon}
        {!iconOnly && label}
      </Button>
    </span>
  )
}
