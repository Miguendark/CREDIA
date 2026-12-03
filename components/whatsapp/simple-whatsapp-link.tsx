import { MessageCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { buildWhatsappLink } from "@/lib/utils/whatsapp"

/** Enlace simple a wa.me, sin registro: el que se usa mientras WHATSAPP_ENABLED está apagado. */
export function SimpleWhatsappLink({ phone, message }: { phone: string; message?: string }) {
  return (
    <Button size="icon-sm" variant="ghost" asChild>
      <a href={buildWhatsappLink(phone, message)} target="_blank" rel="noopener noreferrer" title="WhatsApp">
        <MessageCircle className="size-4" />
      </a>
    </Button>
  )
}
