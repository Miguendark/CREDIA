"use client"

import { useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Paperclip, Upload } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { createClient } from "@/lib/supabase/client"
import { attachExpenseReceiptAction, getExpenseReceiptUrlAction } from "@/app/(app)/finanzas/actions"

export const RECEIPT_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,application/pdf"
const MAX_BYTES = 5 * 1024 * 1024
const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
}

/** Valida el archivo antes de subirlo. Devuelve el mensaje de error o null. */
export function receiptFileError(file: File): string | null {
  if (!EXT[file.type]) return "El recibo debe ser una foto (JPG, PNG, WEBP, HEIC) o un PDF"
  if (file.size > MAX_BYTES) return "El recibo no puede pasar de 5 MB"
  return null
}

/**
 * Sube el recibo al bucket privado expense-receipts con la sesión del
 * usuario (la política solo deja a admin/supervisor) y lo enlaza al gasto.
 */
export async function uploadExpenseReceipt(expenseId: string, file: File): Promise<void> {
  const invalid = receiptFileError(file)
  if (invalid) throw new Error(invalid)
  const path = `${expenseId}/${Date.now()}.${EXT[file.type]}`
  const supabase = createClient()
  const { error } = await supabase.storage
    .from("expense-receipts")
    .upload(path, file, { contentType: file.type, upsert: false })
  if (error) throw new Error(`No se pudo subir el recibo: ${error.message}`)
  const result = await attachExpenseReceiptAction({ id: expenseId, path })
  if (!result.success) throw new Error(result.message)
}

/** "Ver recibo" (enlace temporal) o "Adjuntar" si el gasto no tiene. */
export function ExpenseReceiptButton({
  expenseId,
  receiptPath,
  canAttach,
}: {
  expenseId: string
  receiptPath: string | null | undefined
  canAttach: boolean
}) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  async function view() {
    if (!receiptPath) return
    // Se abre la pestaña antes del await para que el navegador no la bloquee.
    const tab = window.open("", "_blank")
    setBusy(true)
    const result = await getExpenseReceiptUrlAction(receiptPath)
    setBusy(false)
    if (!result.success) {
      tab?.close()
      toast.error(result.message)
      return
    }
    if (tab) tab.location.href = result.url
    else window.location.href = result.url
  }

  async function attach(file: File | undefined) {
    if (!file) return
    setBusy(true)
    try {
      await uploadExpenseReceipt(expenseId, file)
      toast.success("Recibo adjuntado")
      router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo adjuntar el recibo")
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ""
    }
  }

  if (receiptPath) {
    return (
      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={view} disabled={busy}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Paperclip className="size-3.5" />}
        Recibo
      </Button>
    )
  }
  if (!canAttach) return null
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={RECEIPT_ACCEPT}
        className="hidden"
        onChange={(e) => attach(e.target.files?.[0])}
      />
      <Button
        size="sm"
        variant="ghost"
        className="h-7 px-2 text-xs text-muted-foreground"
        onClick={() => input.current?.click()}
        disabled={busy}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
        Adjuntar
      </Button>
    </>
  )
}
