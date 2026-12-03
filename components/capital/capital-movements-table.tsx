import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { formatCurrency, formatDate } from "@/lib/utils/format"
import { cn } from "@/lib/utils"
import type { CapitalTransaction } from "@/types/domain"
import { ConvertWithdrawalDialog } from "./convert-withdrawal-dialog"

const TYPE_LABELS: Record<CapitalTransaction["type"], string> = {
  aporte: "Aporte",
  retiro: "Retiro",
  prestamo: "Préstamo",
  pago: "Pago recibido",
  ajuste: "Ajuste",
}

const INFLOW_TYPES: CapitalTransaction["type"][] = ["aporte", "pago", "ajuste"]

/**
 * `convertedIds`: retiros que ya son gasto (migración 0016). Si se pasa
 * `canConvert`, los demás retiros muestran «Convertir en gasto».
 */
export function CapitalMovementsTable({
  items,
  convertedIds = new Set<string>(),
  canConvert = false,
}: {
  items: CapitalTransaction[]
  convertedIds?: Set<string>
  canConvert?: boolean
}) {
  if (items.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">Sin movimientos registrados.</p>
  }

  return (
    <Card className="overflow-x-auto py-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Fecha</TableHead>
            <TableHead>Tipo</TableHead>
            <TableHead>Descripción</TableHead>
            <TableHead className="text-right">Monto</TableHead>
            {canConvert && <TableHead className="w-px" aria-label="Acciones" />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((tx) => {
            const isInflow = INFLOW_TYPES.includes(tx.type)
            return (
              <TableRow key={tx.id}>
                <TableCell className="text-muted-foreground">{formatDate(tx.transaction_date)}</TableCell>
                <TableCell>
                  <Badge variant="outline">{TYPE_LABELS[tx.type]}</Badge>
                  {convertedIds.has(tx.id) && (
                    <Badge variant="secondary" className="ml-1">
                      Gasto
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">{tx.description || "—"}</TableCell>
                <TableCell
                  className={cn(
                    "text-right font-medium tabular-nums",
                    isInflow ? "text-status-good" : "text-status-critical"
                  )}
                >
                  {isInflow ? "+" : "-"}
                  {formatCurrency(tx.amount)}
                </TableCell>
                {canConvert && (
                  <TableCell className="text-right">
                    {tx.type === "retiro" && !convertedIds.has(tx.id) && (
                      <ConvertWithdrawalDialog
                        transactionId={tx.id}
                        amount={tx.amount}
                        date={tx.transaction_date}
                        description={tx.description}
                      />
                    )}
                  </TableCell>
                )}
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Card>
  )
}
