# Encargo 10: monitor de la cola con «último chequeo»

## Contexto

La página `/integracion-sap` (`client/src/pages/IntegracionSap.tsx`) ya muestra la cola de envíos a SAP. El backend agregó:

- **Estados nuevos:**
  - `awaiting_approval`: «Por aprobar»;
  - `cancelled`: «Anulada»;
  - `fix_in_sap`: «Corregir en SAP».
- **Campos nuevos en cada fila** (`trpc.erpSync.list` y `detail`):
  - `preparedPayload`: la copia exacta de lo que irá a SAP;
  - `preparedReview`: `{ brTotal?, sendTotal?, warnings[] }`;
  - `approved`, `approvedByName` y `approvedAt`;
  - `cancelledByName`, `cancelledAt` y `cancelReason`;
  - `fixNote`, `fixMarkedByName` y `fixMarkedAt`.
- **Historial:** cada fila del historial de `detail` agrega `note` y `actorName`.
- **Filtro nuevo:** `list({ statuses: [...] })`.
- **Procedimientos nuevos:**
  - `approve({ ids })`, que devuelve `{ approved, skipped: [{ id, reason }] }`;
  - `cancel({ id, reason })`;
  - `restore({ id })`;
  - `markFixInSap({ id, note })`;
  - `resolveFixInSap({ id, note })`.

El usuario pidió que esta página sea el **punto de control** antes de SAP: todo se concentra ahí como una cola. Ahí se reintenta lo que falla, se anula lo que está mal antes de enviarlo, y nada sale sin un último chequeo. Lo que ya llegó a SAP no se puede anular desde BR: se marca «Corregir en SAP» con una nota.

## Reglas

- **Puede modificar:**
  - `client/src/pages/IntegracionSap.tsx`
  - `client/src/lib/erp-sync-labels.ts`
- **Puede crear:** componentes en `client/src/components/erp-sync/` si ayudan a mantener el archivo legible.
- **No debe tocar:**
  - `server/`
  - `drizzle/`
  - `docs/`
  - otras páginas
- **Dependencias:** ninguna nueva. Componentes de `client/src/components/ui/`, `trpc` y `toast`, como hoy.
- **Textos:**
  - español, de usted;
  - **nunca** se muestran códigos internos (`awaiting_approval`, `invoice.create`, `ISV15`, `remote_id`): todo pasa por las etiquetas;
  - montos con formato `L 18,400.00`.

## Qué construir

### Etiquetas (`erp-sync-labels.ts`)

- Agregar los tres estados nuevos a `ERP_SYNC_STATUS_LABELS`:
  - `awaiting_approval`: «Por aprobar»;
  - `cancelled`: «Anulada»;
  - `fix_in_sap`: «Corregir en SAP».
- Agregar `erpTaxLabel(code)` con estas equivalencias:

  | Código | Etiqueta |
  | --- | --- |
  | `ISV15` | «ISV 15 %» |
  | `ISV18` | «ISV 18 %» |
  | `ISV4` | «ISV 4 %» |
  | `EXE` | «Exento» |
  | Otro código | «Otro impuesto» |

- Agregar `ERP_SYNC_GROUPS`, en este orden:

  ```ts
  [
    { key: "approval", label: "Por aprobar", statuses: ["awaiting_approval"] },
    { key: "problems", label: "Con problemas", statuses: ["blocked", "dead", "review", "uncertain"] },
    { key: "progress", label: "En proceso", statuses: ["pending", "waiting_dependency", "accepted"] },
    { key: "sap", label: "En SAP", statuses: ["synced"] },
    { key: "fix", label: "Corregir en SAP", statuses: ["fix_in_sap"] },
    { key: "cancelled", label: "Anuladas", statuses: ["cancelled"] },
  ]
  ```

- Agregar `formatLempiras(amount: string | null | undefined): string`:
  - `"18400.00"` → `"L 18,400.00"`, con `es-HN` y 2 decimales;
  - nulo o inválido → `"—"`.

### Página

**1. Tarjetas de grupo**

- Una por cada `ERP_SYNC_GROUPS`, con la suma de `status.counts` de sus estados.
- La tarjeta seleccionada filtra la tabla con `list({ statuses })`.
- **Por defecto está seleccionada «Por aprobar».**
- Colores:
  - «Por aprobar»: advertencia;
  - «Con problemas»: peligro;
  - «En SAP»: éxito;
  - las demás: neutro.

**2. Barra de lote**

- Aparece cuando hay filas seleccionadas.
- Solo se pueden seleccionar filas en estado «Por aprobar». La casilla del encabezado selecciona todas las de la página que cumplan esa condición.
- Muestra el texto «N seleccionadas» y dos botones:
  - **Aprobar y enviar:** llama a `approve({ ids })`.
    - Si todo sale bien: «Se aprobaron N documentos.».
    - Si hubo omitidos: «Se aprobaron N; M no se pudieron aprobar.», con el detalle de cada motivo.
  - **Anular:** abre un diálogo con un motivo de al menos 5 caracteres. Llama a `cancel` una vez por cada id seleccionado y al final informa cuántos se anularon y cuántos fallaron, con sus mensajes.

**3. Tabla**

| Columna | Contenido |
| --- | --- |
| Selección | Casilla |
| Tipo | `erpSyncKindLabel` |
| Documento | `preparedPayload.code` si existe; si no, «<Tipo> #<entityId>» |
| Proveedor | `preparedPayload.supplier_name`, o `preparedPayload.name` en proveedores, o «—» |
| Total | `formatLempiras(preparedReview.sendTotal)` |
| Estado | Insignia con la etiqueta. Debajo, en pequeño y truncado a 80 caracteres, `lastError` o la primera advertencia, si hay. |
| Actualizado | Fecha y hora local |

Se mantienen la paginación (25, 50 o 100 filas), la búsqueda y el refresco cada 15 s mientras la pestaña está visible.

**4. Diálogo «Último chequeo»** (al hacer clic en una fila)

- **Encabezado:** «Último chequeo · <Documento>», con el tipo, el proyecto (`preparedPayload.project`) y las fechas (`posting_date` y `due_date`, si existen).
- **«Lo que va a llegar a SAP»:** se muestra según el tipo.

  | Tipo | Contenido |
  | --- | --- |
  | Factura o nota de crédito | Tabla de `lines`: Grupo (`item_code`), Descripción, Impuesto (`erpTaxLabel(tax_code)`) y Total (`gross_total` en lempiras). Si hay `fiscal_info`, una fila con el número fiscal y el CAI. |
  | Retención | Tabla de `lines`: Grupo, Descripción y Porcentaje («1 %»). Debajo: «Total calculado en BuildReq: L x». |
  | Pago | Total, fecha de la transferencia, referencia bancaria, cuenta de origen y asignaciones (factura y monto). |
  | Proveedor | Código, nombre, RTN y origen («Local» o «Extranjero»). |
  | Grupo financiero | Código, descripción y cuenta SAP. |

  Si `preparedPayload` es nulo: «Este documento todavía no se pudo armar.», junto con `lastError`.

- **Comparación de totales:** si existen `brTotal` y `sendTotal`, se muestran «Total en BuildReq: L x» y «Se envía: L y».
  - Si coinciden: marca verde «Coincide con lo que se envía».
  - Si no coinciden: aviso de advertencia.
- **Advertencias:** cada una de `preparedReview.warnings` en ámbar.
- **Error:** si hay `lastError`, va en rojo.
- **Trazabilidad**, según corresponda:
  - «Aprobado por <approvedByName> el <fecha>»;
  - «Anulado por <cancelledByName> el <fecha>: <cancelReason>»;
  - «Marcado para corregir en SAP por <fixMarkedByName> el <fecha>: <fixNote>».
- **Acciones**, según el estado:

  | Estado | Acciones |
  | --- | --- |
  | `awaiting_approval` | **Aprobar y enviar** (`approve` con un id) · **Volver a armar** (`revalidate`) · **Anular** |
  | `blocked`, `dead`, `review` y `waiting_dependency` | **Volver a armar** · **Anular**, solo si `remoteId` es nulo |
  | `accepted`, `synced` y `review` con `remoteId` | **Marcar «Corregir en SAP»**, que abre un diálogo con una nota de al menos 5 caracteres |
  | `fix_in_sap` | **Marcar como corregido**, que abre un diálogo con una nota de al menos 3 caracteres y llama a `resolveFixInSap` |
  | `cancelled` | **Restaurar** |
  | `uncertain` | Ninguna acción. Mensaje: «Se está verificando si llegó a SAP.» |

  Cada acción muestra un aviso de éxito y refresca. Si hay error, muestra el mensaje del servidor.
- **Historial:** fecha, estado (etiqueta), quién (`actorName` o «Sistema») y nota o mensaje.
- **Datos técnicos:** un bloque plegable, cerrado por defecto, con `preparedPayload` en JSON.

**5. Avisos de encabezado:** se mantienen los de hoy (apagado, validación y pausado).

**6. Pausar, reanudar y cargar grupos:** se mantienen como hoy.

## Criterios de aceptación

1. `npx vitest run server/erpSync` pasa, incluidas las pruebas de etiquetas.
2. `npx tsc --noEmit -p .` y `npx vite build` terminan sin errores.
3. Ningún texto visible muestra un código interno.
4. A 375 px de ancho, la página y el diálogo no tienen scroll horizontal de página; la tabla se desplaza dentro de su contenedor.

## Fuera de alcance

- Cambios en el servidor.
- Indicadores SAP en las pantallas de Facturas y Tesorería.
