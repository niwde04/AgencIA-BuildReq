# Encargo 08: parada de aprobación antes de enviar a SAP

## Contexto

BuildReq (BR) envía documentos a SAP por medio de ERP Sync. El código vive en `server/erpSync/`; el análisis está en `docs/integracion-sap-erp-sync.md`.

El usuario pidió un **último chequeo**: ningún documento sale hacia SAP sin que una persona lo apruebe, y eso aplica a todos los tipos, maestros incluidos. El worker arma el documento, lo deja en **«Por aprobar»** con una copia exacta de lo que enviaría, y se detiene. Al aprobar, la operación vuelve a la cola. Cuando el worker la retoma, solo envía si lo que arma ahora es idéntico a lo aprobado. Para comparar se usa una huella (*hash*) del contenido. Si BR cambió el documento, este vuelve a «Por aprobar».

Este encargo cubre solo la lógica del worker y el armado. La base de datos, las acciones de aprobar y anular y las pantallas van en otros encargos.

## Reglas

- **Puede crear:** `server/erpSync/hash.ts`.
- **Puede modificar:**
  - `server/erpSync/policy.ts`: tipos.
  - `server/erpSync/worker.ts`: la parada.
  - `server/erpSync/client.ts`: solo la configuración.
  - `server/erpSync/assemble.ts`: datos para la revisión.
  - `server/erpSync/loaders.ts`: pasar el total de la factura.
  - `server/erpSync/runner.ts`: pasar la configuración al worker.
- **No debe tocar:**
  - `server/erpSync/*.test.ts`
  - `store.ts`, `admin.ts`, `mappers.ts` y `money.ts`
  - `drizzle/`, `server/routers/`, `client/` y `docs/`
- **Compatibilidad:** las pruebas existentes de `server/erpSync/` deben seguir pasando sin cambios. Por eso los campos nuevos de tipos ya existentes son **opcionales**.
- **Dependencias:** ninguna nueva. Para la huella se usa `node:crypto`.
- **Convenciones:** TypeScript estricto, ESM, imports relativos sin extensión, textos en español.

## Qué construir

### `server/erpSync/hash.ts`

```ts
/** JSON canónico: claves de objetos ordenadas recursivamente, arreglos en su orden, sin espacios. */
export function canonicalJson(value: unknown): string;
/** sha256 en hexadecimal de canonicalJson(value). */
export function payloadHash(value: unknown): string;
```

- En `canonicalJson`, las propiedades con valor `undefined` se omiten, igual que en `JSON.stringify`.
- El resultado no depende del orden en que se escribieron las claves: `{ a: 1, b: 2 }` y `{ b: 2, a: 1 }` dan la misma cadena.

### `policy.ts`

1. `ErpSyncOperationStatus` agrega tres estados:
   - `"awaiting_approval"`: «Por aprobar»;
   - `"cancelled"`: «Anulada»;
   - `"fix_in_sap"`: «Corregir en SAP».
2. `ErpSyncOperation` agrega el campo opcional `approvedHash?: string | null`.
3. Tipo nuevo, exportado:

   ```ts
   export type ErpSyncReview = { brTotal?: string; sendTotal?: string; warnings: string[] };
   export type ErpSyncPrepared = { body: unknown; hash: string; review: ErpSyncReview };
   ```

4. `ErpSyncDecision` agrega dos campos opcionales:
   - `prepared?: ErpSyncPrepared`: lo que se dejó para aprobar;
   - `clearApproval?: boolean`: si es `true`, se borra la aprobación anterior.

### `client.ts`

- `ErpSyncConfig` agrega el campo opcional `requireApproval?: boolean`.
- `readErpSyncConfig` lo llena así: `requireApproval: env.ERP_SYNC_REQUIRE_APPROVAL !== "false"`. Es decir, la aprobación está **encendida por defecto**.

### `worker.ts`

1. `BuildResult`, en la variante `ready`, agrega el campo opcional `review?: ErpSyncReview`.
2. `ErpSyncWorkerDeps` agrega el campo opcional `requireApproval?: boolean`. Si no viene, vale `false`.
3. **La parada.** Solo aplica en los caminos **documento** y **maestro**. Nunca en verificación (`uncertain`) ni en confirmación (`accepted`). Funciona así:
   1. Se arma el documento con `buildPayload`. Los resultados `invalid` y `waiting` se tratan como hoy.
   2. Si el resultado es `ready` y `deps.requireApproval === true`:
      - se calcula `hash = payloadHash(build.body)`;
      - si `op.approvedHash !== hash`, la decisión es:

        ```ts
        {
          ...base,                       // estado actual: attempts, remoteId, acceptedAt
          status: "awaiting_approval",
          nextRunAt: null,
          lastError: op.approvedHash
            ? "El documento cambió en BuildReq después de aprobarlo; revíselo de nuevo."
            : null,
          prepared: { body: build.body, hash, review: build.review ?? { warnings: [] } },
          clearApproval: Boolean(op.approvedHash),
          pauseConnection: false,
        }
        ```

        Sin llamar a ERP Sync, ni siquiera a `getSupplier` o `getItem`, y sin llamar a `markSendStarted`.
      - si `op.approvedHash === hash`, el camino sigue igual que hoy: busca el maestro o envía el documento.
   3. Si `requireApproval` es `false`, el comportamiento queda exactamente igual que hoy.
4. La parada no registra nada en el circuito de protección, porque no llamó al cliente.

### `assemble.ts`

1. `InvoiceSource` agrega el campo opcional `total?: string`: el total de la factura en BR, con hasta 4 decimales.
2. En `assembleInvoiceBuild`, el resultado `ready` lleva `review`:
   - `sendTotal`: suma de `gross_total` de `body.lines`, con `formatCents`;
   - `brTotal`: `formatCents(toTenThousandths(src.total))`, solo si `src.total` viene;
   - `warnings`: si hay `brTotal` y difiere de `sendTotal` en más de 0.01 (en valor absoluto), una advertencia: `"El total que se envía (L <sendTotal>) no coincide con el total de la factura en BuildReq (L <brTotal>)."`.
3. En `assembleRetentionBuild`, el resultado `ready` lleva `review`:
   - `brTotal` y `sendTotal` iguales a `expectedTotal`;
   - `warnings`: `["ERP Sync calcula el monto con el porcentaje; se comparará con L <expectedTotal> cuando SAP lo confirme."]`.
4. En `assemblePaymentBuild`, el resultado `ready` lleva `review`, con `brTotal` y `sendTotal` iguales a `body.total` y `warnings: []`.
5. En `assembleSupplierBuild` y `assembleFinancialGroupBuild`, el resultado `ready` lleva `review: { warnings: [] }`.

### `loaders.ts`

Al cargar una factura, pasar `total: invoices.total` (el decimal como texto) en `InvoiceSource`.

### `runner.ts`

- `ErpSyncCycleInput` agrega el campo opcional `requireApproval?: boolean`, que se pasa a los `deps` de cada operación.
- `startErpSyncWorker` pasa `config.requireApproval ?? true`.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo, incluidas las pruebas existentes.
2. `npx tsc --noEmit -p .` termina sin errores.
3. Con `requireApproval: true` y sin aprobación, ningún camino de documento ni de maestro llama a un método del cliente.

## Fuera de alcance

- Guardar `prepared` y `approvedHash` en la base.
- Las acciones de aprobar, anular y corregir en SAP.
- Las pantallas.
