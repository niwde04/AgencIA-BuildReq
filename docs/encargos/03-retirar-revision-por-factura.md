# Encargo 03: retirar la revisión de consumo por factura

## Contexto

BuildReq tenía una revisión de consumo **por factura**: `server/virtualInvoiceConsumption.ts`, el router `virtualConsumption` y la pantalla `VirtualInvoiceReview.tsx`, enlazada desde «Facturas → Consumo por proyecto». Mientras una factura de servicios repartidos por porcentaje, o de material local en bodega virtual, no estaba aprobada por el superadmin, un trigger impedía que Contabilidad la contabilizara.

El negocio reemplazó esa revisión por el **cierre mensual de bodega virtual** (`server/virtualWarehouseClose.ts` y `/cierre-bodega-virtual`). Ese cierre es el último paso del proceso y ocurre después de contabilizar. Por eso:

- se retira la revisión por factura;
- se retira su bloqueo a Contabilidad;
- **se conserva** el reparto de servicios por porcentaje (`foreignServiceAllocations` y su trigger `buildreq_foreign_service_split`), que alimenta el cierre;
- se conservan los gates de la nacionalización.

## Reglas

- **Puede crear:** `drizzle/20261217000300_retire_virtual_invoice_review.sql`.
- **Puede borrar:** `server/virtualInvoiceConsumption.ts`, `server/routers/virtualConsumption.ts` y `client/src/components/foreign-purchases/VirtualInvoiceReview.tsx`.
- **Puede modificar:**
  - `server/routers.ts`
  - `server/foreignInvoiceGate.ts`
  - `server/erpSync/foreignPilot.ts`
  - `client/src/pages/ComprasExtranjeras.tsx`
  - `client/src/pages/Facturas.tsx`: solo el botón «Consumo por proyecto» (hoy cerca de la línea 4114), `InvoiceConsumptionLink` (cerca de la línea 6994), su import y `canViewConsumption` / `consumptionAccess` si quedan sin uso.
  - `client/src/components/foreign-purchases/Order.tsx`: solo el uso de `virtualConsumption.availability` y lo que muestra.
  - `client/src/components/foreign-purchases/common.tsx`: solo las etiquetas de `ShipmentStatus`.
  - `scripts/migrate-foreign-purchases.ts`
  - `scripts/test-virtual-invoice-consumption-db.ts`: reescribirla para el comportamiento nuevo.
  - `scripts/test-foreign-purchases-db.ts`: solo para aplicar la migración nueva y llamar a la prueba reescrita.
  - Los demás scripts `scripts/test-*-db.ts` que apliquen las migraciones de compras extranjeras, solo para agregar la nueva.
- **No debe tocar:**
  - Las pruebas `server/*.test.ts` y nada en `docs/encargos/`.
  - Las migraciones existentes.
  - `client/src/components/foreign-purchases/ConsumptionEditor.tsx`, porque lo usa el cierre.
  - El cierre de bodega virtual, el embarque y la nacionalización.
- **Dependencias:** ninguna nueva.

## Qué construir

1. **Migración** `drizzle/20261217000300_retire_virtual_invoice_review.sql`. Debe ser idempotente, ir entre `BEGIN; … COMMIT;` y tomar el mismo `pg_advisory_xact_lock` que `20261217000100_foreign_shipment_invoices.sql`. Contenido:
   - `DROP TRIGGER IF EXISTS` de `buildreq_virtual_cost_invoice_gate` y `buildreq_virtual_cost_header_changed` en `public.invoices`, y de `buildreq_virtual_cost_line_changed` en `public."invoiceItems"`.
   - `DROP FUNCTION IF EXISTS` de `public.buildreq_virtual_cost_invoice_gate()`, `public.buildreq_virtual_cost_header_changed()`, `public.buildreq_virtual_cost_line_changed()` y `public.buildreq_virtual_cost_basis_changed(integer)`.
   - La tabla `virtualCostReviews` **se conserva** como historial.

   Agréguela a `scripts/migrate-foreign-purchases.ts` y a los arneses de prueba que aplican las migraciones de compras extranjeras.
2. **Servidor:**
   - Borre el módulo y el router `virtualConsumption`, y quítelos de `server/routers.ts`.
   - En `server/foreignInvoiceGate.ts`, quite el mensaje «El superadmin debe aprobar el consumo por proyecto antes de contabilizar esta factura.» y conserve los dos de la nacionalización.
3. **Piloto de SAP** (`server/erpSync/foreignPilot.ts`). Hoy una factura entra al alcance del piloto si tiene una fila en `virtualCostReviews`. Mantenga el mismo alcance sin depender de la revisión. La factura queda dentro si:
   - alguna de sus líneas tiene filas en `foreignServiceAllocations`;
   - o tiene una fila en `virtualCostReviews`, por compatibilidad con el historial.
4. **Pantalla:**
   - `ComprasExtranjeras.tsx`: quite el enlace a la revisión por factura, las rutas `?consumo=…` y `?facturaConsumo=…` y sus imports.
   - `Facturas.tsx`: quite el botón «Consumo por proyecto», `InvoiceConsumptionLink` y su import.
   - `Order.tsx`: quite la consulta `virtualConsumption.availability` y lo que mostraba. En su lugar, si la orden tiene servicios repartidos por porcentaje, muestre el texto fijo «El costo por proyecto se ajusta al cierre del mes en Cierre de bodega virtual.»
   - `client/src/components/foreign-purchases/common.tsx`: `ShipmentStatus` debe usar las mismas etiquetas que la pantalla del embarque: `draft` «Borrador», `review` «En revisión (anterior)», `approved` «Enviado a Contabilidad» y `posted` «Contabilizado». Hoy dice «En revisión de Costos» y «Aprobada» en la lista de nacionalizaciones y en la orden.
5. **Prueba de base** (`scripts/test-virtual-invoice-consumption-db.ts`). Reescríbala con el nombre de función `exerciseServiceInvoicesWithoutReview` y actualice la llamada desde `scripts/test-foreign-purchases-db.ts`. Debe verificar:
   - Una factura de un servicio repartido 60/40 sigue generando `foreignServiceAllocations`, con los mismos subtotales al centavo que hoy.
   - Esa factura pasa a `pendiente_contabilizar` y luego a `registrada` **sin** ninguna fila en `virtualCostReviews`.
   - Una factura de material local en bodega compartida también pasa sin revisión.
   - Los triggers retirados ya no existen (`pg_trigger`).

## Criterios de aceptación

1. `node_modules/.bin/vitest run --no-cache server/retireVirtualInvoiceReview.test.ts server/virtualWarehouseClose.test.ts server/foreignShipmentInvoices.test.ts server/foreignPurchaseCost.test.ts` pasa. Las pruebas de este encargo están en `server/retireVirtualInvoiceReview.test.ts`.
2. `node_modules/.bin/tsc --noEmit -p . --incremental false` termina sin errores.
3. Con `FOREIGN_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres` pasan `scripts/test-foreign-purchases-db.ts` y `scripts/test-virtual-warehouse-close-db.ts`. Con `FOREIGN_STOCK_TEST_ADMIN_URL` igual a esa URL, pasa `scripts/test-foreign-receipt-stock-db.ts`.
4. En `client/src` no quedan los textos «Consumo por proyecto» ni «Redistribuir costo por consumo», salvo dentro de `ConsumptionEditor.tsx` si su título lo usa.

## Fuera de alcance

- Borrar la tabla `virtualCostReviews` o `foreignConsumptionAllocations`.
- Cambiar el cierre de bodega virtual, el embarque o los gates de la nacionalización.
- Enviar algo a SAP.
