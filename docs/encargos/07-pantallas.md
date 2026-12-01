# Encargo 07: pantallas de la integración SAP

## Contexto

BuildReq (BR) envía documentos a SAP por medio de ERP Sync. El backend ya existe:

- **Router `erpSync`** (`server/routers/erpSync.ts`), con estos procedimientos:
  - `status`
  - `list({ status?, kind?, search?, page, pageSize })`
  - `detail({ id })`
  - `revalidate({ id })`
  - `enqueueFinancialGroups()`
  - `pause({ reason })`
  - `resume()`
- **Router `suppliers`**: `create` y `update` aceptan `isLocal: boolean | null`.
- **Router `financialGroups`**: `create` y `update` aceptan `sapAccountCode: string | null`.

Este encargo agrega:

- la página **Integración SAP**;
- el campo **Origen** (local o extranjero) en el formulario de proveedores;
- el campo **Cuenta SAP** en el formulario de grupos financieros.

## Reglas

- **Puede crear:**
  - `client/src/pages/IntegracionSap.tsx`
  - `client/src/lib/erp-sync-labels.ts`
- **Puede modificar:**
  - `client/src/App.tsx`: una ruta.
  - `client/src/components/DashboardLayout.tsx`: una entrada de menú y la ruta en el grupo FINANZAS.
  - `client/src/pages/Proveedores.tsx`: solo el campo Origen.
  - `client/src/pages/GruposFinancieros.tsx`: solo el campo Cuenta SAP.
- **No debe tocar:**
  - `server/`
  - `drizzle/`
  - `docs/`
  - pruebas existentes
- **Dependencias:** ninguna nueva. Usar los componentes de `client/src/components/ui/` y el cliente `trpc` como en `client/src/pages/GruposFinancieros.tsx`.
- **Textos:**
  - español, con el mismo tono que el resto de la app (usted);
  - sin nombres internos del código en pantalla: nada de `invoice.create`, `waiting_dependency`, `remote_id` ni `ERP_SYNC_*`. Todo pasa por las etiquetas de `erp-sync-labels.ts`.

## Qué construir

### `client/src/lib/erp-sync-labels.ts`

```ts
export const ERP_SYNC_STATUS_LABELS: Record<string, string> = {
  pending: "Pendiente", waiting_dependency: "Esperando datos previos", blocked: "Bloqueada",
  uncertain: "Por verificar", accepted: "Recibida por ERP Sync", synced: "Confirmada en SAP",
  review: "Requiere revisión", dead: "Reintentos agotados",
};
export const ERP_SYNC_KIND_LABELS: Record<string, string> = {
  "supplier.upsert": "Proveedor", "item.upsert": "Grupo financiero", "invoice.create": "Factura",
  "retention.create": "Retención", "credit_note.create": "Nota de crédito",
  "payment.create": "Pago", "reconciliation.create": "Conciliación",
};
export function erpSyncStatusLabel(status: string): string; // etiqueta o "Desconocido"
export function erpSyncKindLabel(kind: string): string;     // etiqueta o "Otro"
```

### Página `/integracion-sap` (`IntegracionSap.tsx`)

**Encabezado**

- Título «Integración SAP».
- Un aviso según el estado de `status`, en este orden de prioridad:
  - si `enabled` es `false`: «La integración está apagada. Los documentos contabilizados no se están encolando.»;
  - si no, y `writesEnabled` es `false`: «Modo de validación: se arman los documentos pero no se envían a SAP.»;
  - si no, y `paused` es `true`: «Envíos pausados: <pausedReason>».

**Resumen**

- Una tarjeta por estado, con su etiqueta y su cantidad.
- Al hacer clic en una tarjeta se filtra la tabla por ese estado; un segundo clic quita el filtro.

**Filtros**

- Tipo de documento, con «Todos» y los siete tipos.
- Estado, con «Todos» y los ocho estados.
- Búsqueda por texto, aplicada 400 ms después de que se deja de escribir.

**Tabla**

- Columnas: Tipo, Documento BR (`entityId`), Estado (insignia), Intentos, Último mensaje (truncado a 120 caracteres) y Actualizado (fecha y hora local).
- Paginación de 25 filas por defecto, con opciones de 50 y 100.
- Sin datos, muestra «No hay operaciones con estos filtros.».

**Detalle**

- Al hacer clic en una fila se abre un diálogo con:
  - todos los campos legibles, en este orden: Tipo, Documento BR, Estado, Intentos, Identificador en ERP Sync, Inicio del envío, Recibida y Próxima revisión;
  - el último mensaje completo;
  - el historial, con fecha, estado y mensaje.
- El botón **Revalidar**:
  - aparece solo si el estado es `blocked`, `dead`, `review` o `waiting_dependency`;
  - después de un éxito muestra un aviso «Operación revalidada.» y refresca;
  - si hay error, muestra el mensaje del servidor.

**Acciones de administración**

- Botón «Cargar grupos financieros en ERP Sync». Llama a `enqueueFinancialGroups` y muestra «Se encolaron N grupos. M grupos activos no tienen cuenta SAP.».
- Botón «Pausar envíos». Abre un diálogo con un campo de motivo de al menos 3 caracteres y llama a `pause`.
- Botón «Reanudar envíos». Llama a `resume`.
- Si el servidor responde `FORBIDDEN`, se muestra su mensaje. No hace falta ocultar los botones por rol, pero «Pausar» y «Reanudar» solo se muestran si `user.role === "admin"`, usando el hook de usuario que ya usen otras páginas.

**Refresco**

- `status` y `list` se refrescan cada 15 segundos solo mientras la pestaña está visible: `refetchInterval` de react-query junto con `document.visibilityState`.

**Ancho**

- Usable a 375 px: la tabla se desplaza horizontalmente dentro de su contenedor y la página no tiene scroll horizontal.

### Menú y ruta

- En `App.tsx`: `<Route path="/integracion-sap" component={IntegracionSap} />`.
- En `DashboardLayout.tsx`:
  - una entrada «Integración SAP», con un ícono de `lucide-react` ya usado en el archivo o `RefreshCw`, y roles `["contable", "financiero", "administracion_central", "admin"]`;
  - agregar `"/integracion-sap"` a las rutas del grupo FINANZAS.

### Proveedores

- En el formulario de crear y editar, un selector **Origen** con tres opciones:
  - «Sin definir» → `null`;
  - «Local» → `true`;
  - «Extranjero» → `false`.
- Al editar, se precarga con el valor del proveedor.
- Ayuda bajo el campo: «Necesario para enviar el proveedor a SAP.».

### Grupos financieros

- En el formulario de crear y editar, un campo de texto **Cuenta SAP**, de hasta 50 caracteres; vacío equivale a `null`.
- Ayuda: «Cuenta contable de SAP que usará ERP Sync para este grupo.».
- Si la tabla de grupos ya muestra columnas, agregar «Cuenta SAP».

## Criterios de aceptación

1. `npx tsc --noEmit -p .` termina sin errores.
2. `npx vite build` compila sin errores.
3. En `/integracion-sap`, con una operación `blocked` de tipo factura:
   - la fila dice «Factura» y «Bloqueada»;
   - el detalle muestra el mensaje completo y el botón «Revalidar».
4. En ninguna parte de la página aparecen textos como `invoice.create`, `blocked` o `ERP_SYNC_ENABLED`.
5. A 375 px de ancho, la página no tiene scroll horizontal.

## Fuera de alcance

- Indicadores SAP dentro de Facturas y Tesorería.
- Selección de documentos históricos.
