# Encargo 01: cliente tipado de ERP Sync

## Contexto

BuildReq (BR) se integra con SAP Business One a través de un middleware llamado **ERP Sync**. ERP Sync es una API HTTP con autenticación por el encabezado `X-Auth-Key`. El contrato vigente está en `docs/erp-sync/openapi-2026-12-01.json` y el análisis, en `docs/integracion-sap-erp-sync.md`.

Este encargo crea solo el **cliente HTTP**: funciones que llaman a ERP Sync y clasifican cada respuesta en un resultado tipado. Todavía no se conecta nada al resto de la app.

La API no permite borrar ni anular documentos. Por eso el cliente:

- nunca escribe si las escrituras no están habilitadas;
- marca como **incierta** cualquier escritura cuyo resultado no se conozca, para que nadie la repita a ciegas.

## Reglas

- **Puede crear:**
  - `server/erpSync/types.ts`
  - `server/erpSync/client.ts`
- **No debe tocar:**
  - `server/erpSync/client.test.ts`
  - esta especificación
  - nada fuera de `server/erpSync/`
- **Dependencias:** ninguna nueva. Usar el `fetch` global de Node 24.
- **Convenciones:**
  - TypeScript estricto, ESM.
  - Imports relativos sin extensión, como en `server/invoiceMoney.ts`.
  - Funciones y tipos exportados con nombre; nada de `export default`.
  - Los textos de error van en español.

## Qué construir

### `server/erpSync/types.ts`

Tipos TypeScript escritos a mano a partir de `components.schemas` del contrato. Usar los mismos nombres de propiedad en `snake_case` y respetar los campos opcionales y nulos del contrato. Tipos requeridos:

- **Proveedores e ítems:** `NewSupplier`, `SupplierUpdate`, `SupplierView`, `NewItem`, `ItemUpdate`, `ItemView`.
- **Facturas:** `NewInvoice`, `NewInvoiceLine`, `DocumentFiscalInfo`, `InvoiceDetail`, `InvoiceStatus`, `InvoiceListEntry`, `InvoicePage`.
- **Retenciones:** `RetentionInput`, `RetentionLineInput`, `RetentionView`.
- **Notas de crédito:** `CreditInput`, `CreditNoteLine`.
- **Pagos:** `PaymentInput`, `Allocation`.
- **Conciliaciones:** `ReconciliationInput`, `ReconciliationDocumentInput`, `ReconciliationDocumentType`.
- **Otros:** `DocumentFinancials`, `SenderLogPage`.

En `SenderLogPage`, `entries` puede tiparse como `unknown[]`.

Los montos son `string` (por ejemplo `"160.00"`), igual que en el contrato.

### `server/erpSync/client.ts`

```ts
export type ErpSyncConfig = {
  baseUrl: string;          // origen sin barra final, p. ej. "http://192.168.10.82:3030"
  apiKey: string;           // valor de X-Auth-Key ("" si no hay)
  enabled: boolean;         // integración encendida (lo usará el worker)
  writesEnabled: boolean;   // permite POST/PUT; siempre false si enabled es false
  timeoutMs: number;        // tiempo máximo por llamada
  fetchImpl?: typeof fetch; // para pruebas; por defecto globalThis.fetch
};

export function readErpSyncConfig(env?: Record<string, string | undefined>): ErpSyncConfig;

export type ErpSyncResult<T> =
  | { kind: "ok"; status: number; data: T }
  | { kind: "not_found"; status: 404; message: string }
  | { kind: "rejected"; status: number; message: string }
  | { kind: "conflict"; status: 409; message: string }
  | { kind: "unauthorized"; status: number | null; message: string }
  | { kind: "rate_limited"; status: 429; retryAfterSeconds: number | null; message: string }
  | { kind: "transient"; status: number | null; message: string }
  | { kind: "uncertain"; status: number | null; message: string }
  | { kind: "disabled"; message: string };

export type CreatedRef = { id: string };

export function extractCreatedId(
  location: string | null,
  body: string,
  baseUrl: string,
  resourcePath: string // p. ej. "/api/v1/invoices"
): string | null;

export function createErpSyncClient(config: ErpSyncConfig): ErpSyncClient;
```

`ErpSyncClient` es un objeto con estos métodos. Todos son `async` y devuelven `ErpSyncResult<…>`.

| Método | HTTP | Ruta (después de `baseUrl`) | `data` si `ok` |
| --- | --- | --- | --- |
| `getSupplier(code)` | GET | `/api/v1/suppliers/{code}` | `SupplierView` |
| `createSupplier(input: NewSupplier)` | POST | `/api/v1/suppliers` | `CreatedRef` |
| `updateSupplier(code, input: SupplierUpdate)` | PUT | `/api/v1/suppliers/{code}` | `null` |
| `getItem(code)` | GET | `/api/v1/items/{code}` | `ItemView` |
| `createItem(input: NewItem)` | POST | `/api/v1/items` | `CreatedRef` |
| `updateItem(code, input: ItemUpdate)` | PUT | `/api/v1/items/{code}` | `null` |
| `createInvoice(input: NewInvoice)` | POST | `/api/v1/invoices` | `CreatedRef` |
| `getInvoiceByCode(code)` | GET | `/api/v1/invoices/by-key?key=code&value={code}` | `InvoiceDetail` |
| `getInvoiceStatus(id)` | GET | `/api/v1/invoices/{id}/status` | `InvoiceStatus` |
| `listInvoices(page, syncStatus?)` | GET | `/api/v1/invoices?page={page}[&sync_status=…]` | `InvoicePage` |
| `createRetention(input: RetentionInput)` | POST | `/api/v1/retentions` | `CreatedRef` |
| `getRetention(id)` | GET | `/api/v1/retentions/{id}` | `RetentionView` |
| `getRetentionByCode(code)` | GET | `/api/v1/retentions/by-key?key=code&value={code}` | `RetentionView` |
| `createCreditNote(input: CreditInput)` | POST | `/api/v1/credit-notes` | `CreatedRef` |
| `getCreditNoteByCode(code)` | GET | `/api/v1/credit-notes/by-key?key=code&value={code}` | `unknown` |
| `createPayment(input: PaymentInput)` | POST | `/api/v1/payments` | `CreatedRef` |
| `getPaymentByCode(code)` | GET | `/api/v1/payments/by-key?key=code&value={code}` | `unknown` |
| `createReconciliation(input: ReconciliationInput)` | POST | `/api/v1/reconciliations` | `CreatedRef` |
| `getReconciliationByReference(ref)` | GET | `/api/v1/reconciliations/by-key?key=external_reference&value={ref}` | `unknown` |
| `getFinancials(documentType, id)` | GET | `/api/v1/financials/{documentType}/{id}` | `DocumentFinancials` |
| `listLogs(filters)` | GET | `/api/v1/logs?page=…[&object_type=…][&object_id=…][&event_type=…]` | `SenderLogPage` |

En `getFinancials`, `documentType` es uno de `"invoice" | "payment" | "credit_note" | "retention"`.

En `listLogs`, `filters` es `{ page: number; objectType?: string; objectId?: string; eventType?: string }`.

## Comportamiento

### Configuración: `readErpSyncConfig(env = process.env)`

- **`baseUrl`:** `env.ERP_SYNC_BASE_URL`, sin espacios y sin barras finales. Si no existe, `"http://192.168.10.82:3030"`.
- **`apiKey`:** `env.ERP_SYNC_API_KEY`; si no existe, `env.sap_api_key`; si tampoco, `""`. Se quitan los espacios y las comillas simples o dobles del inicio y del final.
- **`enabled`:** `env.ERP_SYNC_ENABLED === "true"`.
- **`writesEnabled`:** `enabled && env.ERP_SYNC_WRITES_ENABLED === "true"`.
- **`timeoutMs`:** `Number(env.ERP_SYNC_TIMEOUT_MS)` si es un entero positivo; si no, `30000`.

### Solicitudes

- **Rutas y parámetros:**
  - Cada segmento de ruta que viene de un parámetro (`code`, `id`, `documentType`) se codifica con `encodeURIComponent`.
  - Los parámetros de búsqueda se arman con `URLSearchParams` como *query string*, aunque el contrato los declare `in: path`.
- **Encabezados:**
  - En todas las solicitudes: `X-Auth-Key: <apiKey>`.
  - En GET: `Accept: application/json`.
  - En POST y PUT: `Accept: application/json, text/plain` y `Content-Type: application/json`. El cuerpo es `JSON.stringify(input)`.
- **Opciones de `fetch`:** siempre `redirect: "manual"` (nunca se sigue una redirección) y `signal: AbortSignal.timeout(timeoutMs)`.
- **Paginación:** empieza en 1. Si `listInvoices` o `listLogs` reciben `page < 1` o una página que no es entera, lanzan `RangeError("La página debe ser un entero mayor o igual a 1.")` sin llamar a `fetch`.
- **Sin clave:** si `apiKey === ""`, ningún método llama a `fetch`. Todos devuelven `{ kind: "unauthorized", status: null, message: "Falta la clave de ERP Sync (ERP_SYNC_API_KEY)." }`.
- **Escrituras deshabilitadas:** si `writesEnabled === false`, los métodos `create*` y `update*` no llaman a `fetch`. Devuelven `{ kind: "disabled", message: "Las escrituras a ERP Sync están desactivadas (ERP_SYNC_WRITES_ENABLED)." }`. Esta regla se revisa antes que la de la clave.

### Clasificación de respuestas

`message` se arma con el texto del cuerpo de la respuesta, en este orden:

1. Se quitan los espacios de los extremos.
2. Si queda vacío, se usa `"HTTP <status>"`.
3. Se reemplaza cada aparición de `apiKey` por `***`. **El `message` nunca puede contener la clave.**
4. Se trunca a 500 caracteres.

| Situación | GET | POST / PUT |
| --- | --- | --- |
| 200 con JSON válido | `ok` con el JSON | — |
| 200 con JSON ilegible | `transient`, `"Respuesta ilegible de ERP Sync."` | — |
| 201 | — | `ok` con `{ id }` usando `extractCreatedId`. Si devuelve `null`: `uncertain`, `"ERP Sync aceptó el envío pero no devolvió su identificador."` |
| 204 | — | `ok` con `data: null` |
| 400, 405, 415, 422 y otros 4xx no listados | `rejected` | `rejected` |
| 401, 403 | `unauthorized` | `unauthorized` |
| 404 | `not_found` | `not_found` |
| 409 | `conflict` | `conflict` |
| 429 | `rate_limited`; `retryAfterSeconds` = entero de `Retry-After` si es un número ≥ 0, si no `null` | igual |
| 3xx | `transient`, `"ERP Sync respondió con una redirección; no se sigue."` | `uncertain`, mismo texto |
| 5xx | `transient` | `uncertain` |
| `fetch` lanza un error (red, DNS, tiempo agotado) | `transient`, `"No se pudo conectar con ERP Sync: <mensaje del error>"` | `uncertain`, mismo texto |

### `extractCreatedId(location, body, baseUrl, resourcePath)`

1. Si `location` existe, se resuelve con `new URL(location, baseUrl)`. Se acepta solo si se cumplen las tres condiciones:
   - su `origin` es igual al de `baseUrl`;
   - su `pathname` empieza con `resourcePath + "/"`;
   - el último segmento es un UUID (`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`).

   Si se acepta, devuelve ese UUID en minúsculas.
2. Si no, y `body.trim()` es un UUID, lo devuelve en minúsculas.
3. Si no, devuelve `null`. Un `Location` de otro origen **no** se usa nunca.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa completo.
2. `npx tsc --noEmit -p .` no muestra errores nuevos en `server/erpSync/`.
3. Ningún método escribe la clave en `console` ni la incluye en un resultado.

## Fuera de alcance

- No hay reintentos, colas, base de datos ni worker: eso va en otro encargo.
- No se toca ningún router, `server/db.ts` ni `drizzle/`.
