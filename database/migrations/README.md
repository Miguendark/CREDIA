# Migraciones de NEXA

Ejecuta estos archivos **en orden numérico** en el SQL Editor de tu proyecto de
Supabase (o cópialos a `supabase/migrations` si usas la CLI de Supabase y corre
`supabase db push`).

| Archivo | Contenido |
|---|---|
| `0001_extensions_and_enums.sql` | Extensiones (`pgcrypto`, `pg_trgm`) y tipos enumerados |
| `0002_tables.sql` | Tablas: `users`, `clients`, `loans`, `installments`, `payments`, `capital_transactions`, `audit_logs` |
| `0003_indexes.sql` | Índices de búsqueda y de rendimiento |
| `0004_functions_triggers.sql` | `updated_at` automático, generación de códigos (`CLI-`, `PR-`, `PAG-`), alta automática de perfil al registrarse |
| `0005_rpc_business_logic.sql` | Funciones RPC: `create_loan_with_installments`, `register_payment`, `register_capital_movement` |
| `0006_rls_policies.sql` | Row Level Security y privilegios de tabla |
| `0007_views.sql` | Vistas `client_summary` y `dashboard_metrics` |
| `0008_whatsapp.sql` | Tablas preparatorias para la bandeja de WhatsApp/Chatbot |
| `0009_capital_role_restriction.sql` | Capital solo para admin/supervisor (RLS + RPC) |
| `0010_receipts.sql` | Comprobantes de pago (`receipts`, `create_receipt`, `void_receipt`). Reversa: `0010_down.sql` |
| `0011_fixed_payment_days.sql` | Fechas de pago "Día fijo" según la frecuencia (`loans.schedule_type`, `loans.payment_days` para mensual/quincenal, `loans.payment_weekday` para semanal), "hoy" en hora de RD, `create_loan_with_schedule`, `reschedule_loan_installments`. Reversa: `0011_down.sql`. Pruebas: `npx tsx database/tests/0011_fixed_days.integration.mts` (solo nexa-pruebas) |
| `0012_today_rd.sql` | "Hoy" en hora de República Dominicana: función `today_rd()`, defaults de `payments.payment_date` y `capital_transactions.transaction_date`, vista `dashboard_metrics` y `register_capital_movement`. Sin cambios de datos. Reversa: `0012_down.sql`. **Producción: solo con respaldo y aprobación.** |
| `0013_finance_read.sql` | Finanzas (fase 1): funciones de **solo lectura** `finance_*` para el panel (cartera, caja, cobros, atraso, proyección). Solo admin/supervisor; no crea tablas ni cambia datos. Reversa: `0013_down.sql`. Pruebas: `npx tsx database/tests/finance.integration.mts` (solo nexa-pruebas) |
| `0014_finance_expenses_writeoffs.sql` | Finanzas (fase 2): tablas `expenses` (gastos; no mueven Capital) y `loan_writeoffs` (incobrable / error; no modifica el préstamo), con `register_expense`, `void_expense`, `classify_loan`, `void_writeoff` y lecturas `finance_expenses*`, `finance_writeoffs`. Reemplaza `finance_loans` y `finance_projection` de la 0013 para sacar a los incobrables de la cartera de Finanzas. Gastos: admin/supervisor; anular, clasificar y quitar: solo admin. Reversa: `0014_down.sql` (se **niega a correr** si hay gastos o clasificaciones registrados, incluidos los anulados; no borra datos). **Requiere 0013.** |
| `0015_whatsapp_manual.sql` | WhatsApp (fase A): envío manual con wa.me. Tablas `whatsapp_sends` (registro de cada envío; columnas de la fase B ya incluidas) y `receipt_share_links` (enlace público al comprobante que vence a los 7 días; solo se guarda el SHA-256 del token). RPC `log_whatsapp_send`, `create_receipt_share_link` (cobrador: solo comprobantes que cobró o generó) y `get_shared_receipt` (única llamable por `anon`; solo datos del comprobante). No toca `whatsapp_conversations`/`whatsapp_messages` (0008). Reversa: `0015_down.sql` (se **niega a correr** si hay envíos o enlaces registrados; no borra datos). |
| `0016_cancel_reason_expense_receipts.sql` | Cancelación con motivo y gastos con comprobante. `audit_logs.old_data/new_data` (antes/después). `loans.cancel_reason` (reembolso / incobrable) con nota, quién, cuándo y monto reembolsado. RPC `cancel_loan` (admin/supervisor; reembolso = movimiento 'ajuste' "Reembolso préstamo PR-X", incobrable = clasificación en `loan_writeoffs`) y `uncancel_loan` (solo admin; borra el reembolso o quita la pérdida). `expenses.receipt_path` + bucket privado `expense-receipts`; `expenses.source_transaction_id` y `convert_withdrawal_to_expense` (retiro → gasto sin restar dos veces de la caja). Datos: cancelados "error" → Reembolso con su movimiento; en producción reemplaza el aporte manual de RD$15,000 del 2026-11-21. Respaldo interno en `migration_backup.m0016`. Reversa: `0016_down.sql` (se niega si ya se usaron las funciones nuevas). Pruebas: `npx tsx database/tests/cancel_expenses.integration.mts`. **Producción: con respaldo, `database/checks/preflight_0016_0017.sql` antes y `verify_0016_0017.sql` después.** |
| `0017_data_cleanup.sql` | SOLO DATOS de producción (por id; en otros proyectos no hace nada): retiro "Compra de la caja fuerte" → gasto, y borrado del cliente de prueba "prueva" (CLI-00016, PR-00020/21/22) con cuotas, pagos, comprobantes y movimientos de Capital (−RD$2.00). Se detiene si los conteos no coinciden. Copia cada fila en `migration_backup.m0017`. Reversa: `0017_down.sql` (restaura filas idénticas; correr antes de `0016_down.sql`). Pruebas: `npx tsx database/tests/data_cleanup_0017.integration.mts`. **Requiere 0016.** |

Ver el README principal del proyecto para la guía paso a paso de configuración
de Supabase y cómo cargar los datos de prueba (`npm run seed`).
