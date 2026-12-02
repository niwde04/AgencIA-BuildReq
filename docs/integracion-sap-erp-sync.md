# Integración BuildReq → SAP Business One mediante ERP Sync

Fecha: 1 de diciembre de 2026. Rama: `feat/sap-erp-sync`, creada desde `main` (`aaade6c`).

**Estado:** la integración está implementada en esta rama y apagada por defecto (sección 8). La clave nueva funciona y la lectura real se completó (sección 4). No se envió ningún documento a ERP Sync ni a SAP. La migración no está aplicada y la rama no está desplegada.

Fuentes:

- El documento de Fabricio *integracion BR-SAP.docx*, con sus 14 capturas.
- El contrato OpenAPI vigente, guardado en [erp-sync/openapi-2026-12-01.json](erp-sync/openapi-2026-12-01.json). Su huella SHA-256 es `0791adb7…d0d0`.
- Los antecedentes de septiembre: [estudio-api-sap.md](estudio-api-sap.md) y [plan-integracion-sap.md](plan-integracion-sap.md).
- El esquema de BuildReq en `main` ([drizzle/schema.ts](../drizzle/schema.ts)).

Convención: **hecho** significa que se comprobó en la API o en el código; **hipótesis** significa que debe confirmarlo Fabricio.

## 1. Resumen

1. **Cómo funciona:** BuildReq no habla con SAP. Envía documentos a **ERP Sync**, que los encola y los sincroniza con SAP Business One. Un HTTP 201 confirma la recepción en ERP Sync, no que el documento ya esté en SAP (hecho).
2. **La API creció.** Pasó de 23 a 36 operaciones y de 29 a 49 modelos, y resuelve varios bloqueos de septiembre (sección 2). Cubre proveedores, ítems, facturas, retenciones, notas de crédito, pagos y anticipos, conciliaciones, registros e importación desde SAP.
3. **No cubre todo lo que pide Fabricio.** Faltan proyectos, activos fijos (de SAP a BR), traslados o asientos y bancos o instrucciones de pago (sección 3).
4. **Ya hay acceso de lectura.** La primera clave daba 401. La nueva, guardada en `sap_api_key` del `.env`, sí autentica (hecho, 1 dic 2026). **ERP Sync está vacío:** no hay facturas, pagos, notas, retenciones, conciliaciones ni registros, y ninguno de los proveedores, artículos o grupos financieros consultados existe.
5. **Fabricio ya respondió dos dudas (sección 3.1):**
   - Un ítem de ERP Sync es un **grupo financiero**. Las líneas de la factura van **sumarizadas por grupo financiero**.
   - Las retenciones van por **`POST /retentions`**, no como nota de crédito.
6. **No se debe escribir todavía.** No sabemos si este ERP Sync escribe en la sociedad SAP de producción. Que esté vacío no lo aclara: puede ser una instalación nueva conectada a producción. La API no tiene borrado ni anulación de documentos, así que **cualquier POST de prueba quedaría en SAP**.
7. **Conectividad.** ERP Sync escucha en `192.168.10.82:3030`, el mismo servidor que aloja la base de BuildReq según la evidencia SSH de septiembre. Por eso la conectividad desde el backend de BR es probable, pero falta comprobarla desde el contenedor.

## 2. Qué cambió en la API desde septiembre

| Tema | Septiembre | Hoy (hecho) | Efecto para BR |
| --- | --- | --- | --- |
| Identidad de la factura | Sin referencia externa ni búsqueda | `code` obligatorio, 409 si se repite y `GET /invoices/by-key?key=code&value=…` | Si se pierde la respuesta, la factura se recupera por su número BR. Desaparece el riesgo de un duplicado ciego. |
| Proveedor en documentos | `supplier_code` | `supplier_id` (UUID de ERP Sync) en facturas, notas y conciliaciones | BR debe guardar el UUID de ERP Sync de cada proveedor. |
| Importe por línea | `line_total` ambiguo | `gross_total` (con impuesto) o `line_total` (neto), un solo modo por documento | Desaparece la ambigüedad. Se propone usar `gross_total = invoiceItems.total`. |
| Listado de facturas | No existía | `GET /invoices` con `paid_amount`, `available_amount` y `sync_status` | Permite conciliar el estado y los saldos. |
| Retenciones | Sin endpoint | `POST /retentions` ligado a la factura, por porcentajes, con reserva del total hasta que SAP confirme | **Fabricio confirmó que se usa este endpoint** y no la nota de crédito. |
| Notas de crédito | Asignación por número de línea | Líneas propias (`item_code`, `tax_code`, importes), proyecto e `invoice_id` opcional | Ya no depende de la numeración de líneas de la factura. |
| Conciliaciones | `source_type` sin valores definidos | Documentos con signo: factura +, pago y nota −. `document_type` ∈ {`invoice`, `credit_note`, `payment`} y moneda obligatoria | Resuelve el caso del anticipo cruzado con su factura. |
| Ítems | No existían | `POST/GET/PUT /items` con `code`, `description`, `sap_account_code` y elegibilidad para factura o nota | Ver la hipótesis de la sección 3. |
| Importar desde SAP | No existía | `POST /{invoices,credit-notes,payments}/{id}/sap-import` con `doc_num` | Vincula documentos que ya están en SAP. Sirve para los históricos. |
| Verificación de montos | No existía | `GET /financials/{tipo}/{id}`: total solicitado y contabilizado, y diferencia de redondeo | Permite comprobar que SAP registró lo mismo que BR. |
| Registros | Sin filtros | `GET /logs` con filtros por objeto, tipo y fechas, más acciones (`retry`, `resolve`…) | Base para el módulo de monitoreo. |
| Proveedor | Incluía `allows_tax_withholding` | Campo eliminado | Ese dato ya no se envía. |

**Problemas que siguen en el contrato (hecho):**

- Los parámetros de los listados (`page`, `sync_status`, `supplier_id`, `key`, `value`, filtros de `/logs`) están declarados `in: path`, aunque son *query string*. Por eso no conviene generar un cliente automático. Lo comprobado el 1 dic 2026:
  - La API los acepta como *query string*: `?page=2` devuelve `page=2`.
  - **La primera página es la 1.** Con `page=0` responde 400: «page must be greater than zero».
- `GET /items/{code}` y `GET /suppliers/{code}` responden 404 con cuerpo vacío cuando el código no existe. Una ruta inexistente responde igual, así que el cliente no puede distinguir un código inexistente de una ruta mal escrita.
- No hay `servers`, límites de llamadas ni enums de `sync_status`.
- `NewInvoice`, `CreditInput` y `RetentionInput` **no tienen campo de moneda**; solo lo tienen el pago y la conciliación.

## 3. Lo que pide Fabricio frente a lo que ofrece la API

| # | Necesidad según el documento | Endpoint | Dato que ya existe en BR | Brecha o decisión |
| --- | --- | --- | --- | --- |
| 1 | **Proveedores:** código, nombre, correo, RTN, dirección y local o extranjero (1/2) | `POST/PUT /suppliers`: `code`, `name`, `is_local`, `is_active`, `federal_tax_id` | `suppliers.supplierCode`, `name`, `rtn`, `isActive`, `email`, `address` | **Falta en BR el campo local o extranjero.** La API usa un booleano, no 1/2. Correo y dirección no viajan en la API. |
| 2 | **Proyectos:** código, nombre, fecha de inicio y de fin (AAAA-MM-DD) | **No existe** | `projects.sapProjectCode`, `startDate`, `endDate` | Hoy solo se envía el código de proyecto como texto en cada documento. |
| 3 | **Artículos:** código, grupo, grupo financiero y descripción | **No existe** | `sapCatalog.itemCode`, `itemGroup`, `financialGroupCode` | **Confirmado:** los artículos no viajan a ERP Sync. Solo sirven en BR para saber a qué grupo financiero pertenece cada línea. |
| 4 | **Grupos financieros:** código, descripción, alta o actualización | `POST/PUT /items` (**confirmado**) | `financialGroups` (220) | **Falta la cuenta SAP:** `sap_account_code` es obligatorio y BR no lo guarda por grupo (sección 3.1). |
| 5 | **Catálogo de retenciones:** el «Código ERP» debe llevar el grupo financiero | `RetentionLineInput.item_code` | `taxRetentions.erpCode`, hoy con `R01`, `R10`, `R125`, `R15` y `R25` | Hay que cambiar esos códigos por grupos financieros (propuesta en la sección 3.1). |
| 6 | **Activos fijos** de SAP a BR: clase, depreciación y cuentas | **No existe** | `sapCatalog.fixedAsset*` | Brecha completa, para otra fase. |
| 7 | **Factura:** número BR, proveedor, RTN, origen, proyecto, moneda, información fiscal y retención | `POST /invoices` | `invoices.invoiceDocumentNumber`, `currency`, `cai`, rangos, `emissionDeadline`, `postingDate`, `documentDueDate` | **No se puede enviar la moneda** (bloquea las facturas en USD). El origen (recepción) no viaja. El proyecto va solo en el encabezado, y Fabricio lo pide también en el detalle. |
| 8 | **Líneas:** código SAP, grupo financiero, ISV (15, 18, 4…) o exento y total por línea | `NewInvoiceLine`: `item_code`, `tax_code` y `gross_total` o `line_total` | `invoiceItems.currentSapItemCode` → `sapCatalog.financialGroupCode`; `taxCode`, `total`; `salesTaxes.erpCode` | **Confirmado:** una línea por grupo financiero, con la suma de los totales. Como cada línea lleva un solo `tax_code`, se agrupa por grupo **e impuesto** (sección 3.1). |
| 9 | **Retenciones:** número RT, misma factura, número fiscal real, una línea por retención, incluida la de calidad | `POST /retentions` (**confirmado**): factura, `fiscal_info` y líneas con `item_code` (grupo financiero) y `percentage` | `invoiceRetentions` (base, %, monto), datos fiscales de la retención en `invoices` y documentos de retención | **ERP Sync calcula el monto a partir del porcentaje.** Falta saber sobre qué base (L 16,000 × 1 % = L 160 y no L 184). La retención de calidad, ¿se envía igual? |
| 10 | **Anticipos:** primero el pago y, al llegar la factura, la conciliación | `POST /payments` sin asignaciones, luego `POST /reconciliations` | `purchaseOrderAdvances`, `purchaseOrderAdvanceApplications` | El modelo encaja. Las aplicaciones parciales se envían como conciliaciones incrementales. |
| 11 | **Pagos al contabilizar:** banco, moneda, monto, fechas, proyecto e id de transacción | `POST /payments`: `code`, `supplier_id`, `total`, `transfer_account`, `bank_transfer_reference`, `transfer_date` y asignaciones | `treasuryPaymentItems.bankPaidAmount`, `bankPaidDate`, `bankReference` y `accountedAt` | **BR no registra desde qué cuenta bancaria se pagó** (`transfer_account`). |
| 12 | **Notas de crédito** (pronto pago, devolución) ligadas a una o varias facturas | `POST /credit-notes` (una factura opcional) + `/reconciliations` | Notas fiscales (`financialNotes`) | Para varias facturas: la nota más una conciliación. |
| 13 | **Conciliaciones** (sumatoria de retenciones del 15 o del 1) | `POST /reconciliations` | Aplicaciones de anticipos | El modelo encaja. Confirmar si ERP Sync concilia solo la reserva de la retención (`RetentionReservationView.reconciliation_id`). |
| 14 | **Traslados** resumidos por grupo financiero, a costo promedio ponderado | **No existe** (sin asientos) | `transfers`; BR **no calcula hoy el costo promedio ponderado** (no aparece en el código) | Brecha doble: el endpoint en ERP Sync y el cálculo de costo en BR. |
| 15 | **Instrucciones de pago:** archivo del banco (Ficohsa, `TRANSBNKEL`) y CRUD de bancos y cuentas | No es de ERP Sync | No hay catálogo de bancos ni cuentas de proveedor | Es una función propia de BR, independiente de SAP. Puede desarrollarse en paralelo en otra rama. |

### 3.1 Respuestas de Fabricio (1 dic 2026) y lo que implican

**Ítems = grupos financieros, con líneas sumarizadas.** El `item_code` de cada línea es el código del grupo financiero. El total de la línea es la suma de las líneas de BR que pertenecen a ese grupo. Para armar cada línea:

| Campo de ERP Sync | Valor |
| --- | --- |
| `item_code` | `sapCatalog.financialGroupCode` del artículo de la línea de BR |
| `item_description` | `financialGroups.financialGroupDescription` |
| `quantity` | `"1"` |
| `tax_code` | `salesTaxes.erpCode` del impuesto de la línea |
| `gross_total` | Suma de `invoiceItems.total` del grupo, redondeada a 2 decimales |

Para comprobar el efecto, se agruparon las facturas reales de BR (consulta de solo lectura del 1 dic 2026):

| Medida | Valor |
| --- | --- |
| Facturas con líneas | 3,302 |
| Líneas en BR | 7,054 |
| Líneas al agrupar solo por grupo financiero | 4,033 |
| Líneas al agrupar por grupo financiero **e impuesto** | **4,284** |
| Grupos con ISV 15 % y exento en la misma factura | 251 |
| Líneas cuyo artículo no tiene grupo financiero | **38, en 22 facturas** |
| Artículos del catálogo sin grupo financiero | 492 de 8,800 |

De esos datos salen cuatro consecuencias:

1. **Se agrupa por grupo e impuesto, no solo por grupo.** Cada línea de ERP Sync lleva un único `tax_code`. En 251 casos, un mismo grupo tiene líneas gravadas y exentas en la misma factura, y no pueden sumarse en una sola línea.
2. **Una factura con un artículo sin grupo financiero no se puede enviar.** El envío debe bloquearse con un mensaje claro hasta que Costos asigne el grupo. Hoy hay 22 facturas en esa situación.
3. **La cuenta SAP de cada grupo.** Para crear el ítem en ERP Sync, `sap_account_code` es obligatorio, y `financialGroups` no lo tiene. Antes de cargar los 220 grupos hace falta saber qué cuenta lleva cada uno: si Fabricio entrega la tabla o si ERP Sync ya la conoce.
4. **Diferencias de centavos.** SAP calcula el ISV sobre la línea sumarizada, mientras BR lo calcula línea por línea. Pueden aparecer diferencias de redondeo; `GET /financials/invoice/{id}` permite detectarlas y decidir si se aceptan.

**Retenciones por `POST /retentions`.** Cada línea lleva el grupo financiero de la retención y el porcentaje, y ERP Sync calcula el monto. El campo «Código ERP» de BR usa códigos `R..`, que no son grupos financieros. Pero BR **ya permite asignar un grupo financiero a cada tipo de retención**, en la pantalla «Tipos de retención»; se guarda en `financialNoteConcepts`. Al 1 dic 2026, los 5 tipos están sin grupo asignado. La integración usa esa asignación. Propuesta para cargarla, a confirmar con Fabricio:

| Retención en BR | Grupo financiero propuesto |
| --- | --- |
| RT01: retención del 1 % | `07010201` Retención ISR 1 % |
| RT125: honorarios y servicios técnicos (12.5 %) | `07010205` Retención ISR 12.5 % |
| RT15: retención 15 % ISV | `07010102` Retenciones ISV |
| RT25: retención 25 % | `07010206` Retención ISR 25 % (o `07010207`, no residentes) |
| RT10: retención 10 % | **Ambiguo:** `07010202` dividendos, `07010203` ganancias de capital o `07010204` no residentes |

Estos grupos también tienen que existir como ítems en ERP Sync. En los documentos de retención ya emitidos, `retentionErpCode` guarda el código `R..` anterior, que no se reescribe. El envío debe tomar la equivalencia del catálogo vigente, no de la copia guardada en el documento.

Sigue pendiente la base del porcentaje. Si ERP Sync no usa la misma base que BR, el monto en SAP no coincidirá con el documento de retención ya impreso. Después de cada envío se compara el `total` que devuelve ERP Sync con el monto de BR, y si difiere, se marca para revisión.

## 4. Cómo probar sin riesgo

| Nivel | Qué valida | Riesgo | Estado |
| --- | --- | --- | --- |
| 1. Contrato | Que la API no cambió respecto de la copia guardada | Ninguno | **Hecho:** `scripts/erp-sync-probe.ts` compara la huella. |
| 2. Lectura real | Clave, paginación, estados reales, si existen los proveedores e ítems | Ninguno: solo GET y sin redirecciones | **Hecho (1 dic 2026):** la clave autentica, la paginación empieza en 1 y ERP Sync está vacío, así que no hay estados reales que observar. |
| 3. ERP Sync simulado | Mapeadores BR → ERP Sync y manejo de 400/401/409/5xx, respuestas perdidas y recuperación por `by-key` | Ninguno: sin red | Siguiente paso de código. |
| 4. Escrituras reales | Que SAP registre lo mismo que BR (`/financials`) | Crea documentos en SAP | **Solo contra una sociedad de pruebas** confirmada por Fabricio. |
| 5. Piloto | Modo «validar sin enviar» en producción; después, un proyecto | Controlado | Después del cierre del 6 dic y con aprobación. |

Para ejecutar la prueba de lectura:

```powershell
node --env-file=.env scripts/erp-sync-probe.ts --supplier PROV-000108 --item 07010201 --invoice-code FT-023-00000030
```

La clave se toma de `ERP_SYNC_API_KEY` o, si no existe, de `sap_api_key`, que es el nombre que ya usa el `.env` de BR. `ERP_SYNC_BASE_URL` es opcional (ver [.env.example](../.env.example)). El script nunca imprime la clave. Con `--out` guarda un reporte que puede contener datos de negocio, por lo que no debe subirse al repositorio.

## 5. Rama y forma de trabajo

- Rama `feat/sap-erp-sync` en el worktree `.codex-worktrees/sap-erp-sync`, separada de `demo` y de los demás trabajos.
- Contenido actual: la copia del contrato, el script de prueba, este documento y los antecedentes de septiembre.
- Cuando haya código, quedará apagado por defecto con un interruptor (`ERP_SYNC_ENABLED=false`). No se fusiona ni se despliega antes del piloto ni antes del cierre del 6 de diciembre de 2026.
- Se mantiene la arquitectura acordada en septiembre: una bandeja de salida (*outbox*) en PostgreSQL dentro de la misma transacción que la contabilización y un worker aparte ([plan-integracion-sap.md](plan-integracion-sap.md)). La búsqueda por `code` simplifica la recuperación de los resultados inciertos.

## 6. Fases propuestas

| Fase | Alcance | Depende de |
| --- | --- | --- |
| 0 | Clave y ambiente de pruebas, respuestas de Fabricio, prueba de lectura | Fabricio |
| 1 | **Maestros:** proveedores (campo local o extranjero en BR y UUID de ERP Sync), grupos financieros como ítems, códigos de impuesto y de retención | Preguntas 1, 3, 4 y 10 |
| 2 | **Facturas y retenciones** al contabilizar, con *outbox* y worker. Líneas sumarizadas por grupo e impuesto | Fase 1 y preguntas 2 y 5 |
| 3 | **Pagos, anticipos y conciliaciones** al contabilizar en Tesorería | Fase 2 y pregunta 6 |
| 4 | **Notas de crédito** (pronto pago, devoluciones, varias facturas) | Fase 2 |
| Aparte | Proyectos, activos fijos, traslados o asientos (requieren endpoints nuevos en ERP Sync) y archivo bancario con CRUD de bancos (solo BR) | Decisión de alcance |

Se recomienda empezar por la **fase 1, proveedores**. Es el menor riesgo y todos los documentos la necesitan, porque piden el `supplier_id` de ERP Sync.

## 7. Preguntas para Fabricio, por prioridad

Resueltas el 1 dic 2026:

- La clave nueva funciona.
- Un ítem es un grupo financiero y las líneas van sumarizadas por grupo.
- Las retenciones van por `/retentions`.
- La paginación empieza en 1 y usa *query string*.

Pendientes:

1. **Ambiente:** ERP Sync está vacío. ¿Es una instalación de pruebas o escribe en la sociedad SAP de producción? ¿Hay una sociedad de pruebas para los primeros envíos?
2. **Moneda:** facturas, notas y retenciones no tienen `currency`. ¿Cómo se envía una factura en USD y con qué tipo de cambio?
3. **Cuenta SAP de cada grupo:** el ítem exige `sap_account_code`. ¿Qué cuenta lleva cada uno de los 220 grupos financieros? ¿Nos entrega la tabla o los carga usted?
4. **Equivalencias de retención:** ¿son correctas las de la sección 3.1? ¿A qué grupo va la retención del 10 % (dividendos, ganancias de capital o no residentes)? ¿Y la del 25 %: general o no residentes?
5. **Base de la retención:** ¿el porcentaje se aplica sobre el subtotal, el ISV o el total? ¿La retención de calidad se envía igual?
6. **Códigos de impuesto:** ¿`ISV15`, `ISV18`, `ISV4` y `EXE` (los de BR) son los códigos de impuesto de SAP?
7. **Proyectos:** no hay endpoint. ¿Se crean a mano en SAP? ¿Cómo se envía el proyecto por línea si las líneas no tienen ese campo?
8. **Pagos:** ¿qué valor lleva `transfer_account` (¿la cuenta SAP del banco?) y dónde está la lista de bancos y cuentas?
9. **Estados:** ¿cuáles son los valores posibles de `sync_status` y qué significa `sync_terminal`?
10. **Traslados y activos fijos:** ¿se agregarán endpoints de asientos y de activos?
11. **Proveedor:** ¿`is_local` booleano reemplaza el código 1/2 del documento?
12. **Archivo Ficohsa:** ¿la secuencia es por cuenta o por banco? ¿El `01` es constante? ¿La segmentación de cuenta aplica solo a Ficohsa?

## 8. Implementación en la rama (1 dic 2026)

Se construyó con Claude, que especificó, escribió las pruebas y verificó, y con Codex, que programó. Cada encargo está en `docs/encargos/`. **Nada está aplicado a la base, desplegado ni enviado a ERP Sync.**

| Pieza | Archivo | Qué hace |
| --- | --- | --- |
| Cliente | `server/erpSync/client.ts` | Llama a ERP Sync y clasifica cada respuesta. Un POST sin respuesta clara queda «incierto». No sigue redirecciones de otro origen y nunca muestra la clave. |
| Mapeadores | `server/erpSync/mappers.ts`, `money.ts` | Convierten datos de BR en cuerpos de ERP Sync, con aritmética exacta en centavos. Las facturas y notas van sumarizadas por grupo financiero **e** impuesto. |
| Política y worker | `policy.ts`, `worker.ts` | Reintentos con espera (8 intentos), circuito de protección y confirmación de SAP hasta 24 h. Un envío incierto se busca por código y nunca se reenvía a ciegas. |
| Cola | `drizzle/20261201000000_erp_sync.sql`, `store.ts`, `runner.ts` | Tablas `private.erp_sync_*`, reserva con `FOR UPDATE SKIP LOCKED` y ciclo cada 5 s. |
| Armado y captura | `assemble.ts`, `loaders.ts`, `capture.ts` | Lee facturas, retenciones y pagos de BR y resuelve las dependencias (proveedor, grupos, factura). Encola al contabilizar, dentro de la misma transacción. |
| Módulo | `server/routers/erpSync.ts`, `admin.ts`, página `/integracion-sap` | Resumen, listado, detalle, revalidación, pausa y carga de grupos financieros. |

### Monitor y último chequeo (encargos 8 a 10)

Nada sale hacia SAP sin aprobación. El recorrido de cada documento es:

1. BR lo arma y lo deja en **«Por aprobar»** con una copia exacta de lo que se enviaría y su huella.
2. En `/integracion-sap`, el diálogo **«Último chequeo»** muestra lo que va a llegar a SAP:
   - las líneas sumarizadas por grupo e impuesto;
   - los totales comparados con BR;
   - las advertencias.
3. Contable o administrador lo **aprueba** (uno o en lote). Si BR cambia el documento después de aprobado, vuelve solo a «Por aprobar».
4. Lo que está mal se **anula** antes del envío, con un motivo. Una anulada se puede **restaurar** y vuelve a pedir aprobación.
5. Lo que ya llegó a SAP no se puede anular desde BR, porque la API no lo permite. Se marca **«Corregir en SAP»** con una nota y, cuando Fabricio lo corrige, se marca como corregido.
6. Cada acción queda en el historial, con quién la hizo, cuándo y su nota.

Los permisos quedan así:

| Perfil | Puede |
| --- | --- |
| Contable y administrador | Aprobar, anular y marcar |
| Financiero y Administración Central | Solo ver |
| Administrador | Además, pausar o reanudar los envíos |

La variable `ERP_SYNC_REQUIRE_APPROVAL` está encendida por defecto. Solo con `ERP_SYNC_REQUIRE_APPROVAL=false` los documentos se enviarían sin aprobación.

### Pruebas realizadas (1 dic 2026)

1. **Pruebas automáticas:** 278 pruebas de la integración, de contabilización y de Tesorería, además de `tsc` y `vite build`.
2. **Prueba integral** `npm run test:erp-sync:db`: 37 verificaciones contra PostgreSQL 17 local desechable y un ERP Sync simulado. Cubren:
   - la migración, aplicada dos veces;
   - la captura atómica dentro de la contabilización;
   - dos workers trabajando a la vez;
   - la parada «Por aprobar» y una vista previa vieja;
   - una respuesta perdida que no duplica el documento;
   - una retención con base distinta, que queda en revisión;
   - anular, restaurar, «Corregir en SAP» y pausar.

   Para correrla hace falta un PostgreSQL local en `ERP_SYNC_TEST_ADMIN_URL`; nunca usa la base real.
3. **Uso de la pantalla en el navegador** (app local con la base de prueba): aprobar en lote, «Volver a armar», anular con motivo y ancho de 375 px. Así se encontraron y corrigieron:
   - la redirección de contable y financiero fuera de la página;
   - el diálogo de anular que quedaba detrás del detalle;
   - los avisos de lote que mostraban ids en lugar de la cantidad.

**Fechas:** BR guarda las fechas al mediodía de Honduras. La integración envía la fecha calendario con la misma convención que la pantalla de Facturas, y esto se verificó con datos de producción, en modo solo lectura.

### Interruptores

| Variable | Por defecto | Efecto |
| --- | --- | --- |
| `ERP_SYNC_ENABLED` | `false` | Si es `false`, no se encola nada y el worker no arranca: BR funciona igual que hoy. |
| `ERP_SYNC_WRITES_ENABLED` | `false` | Si es `false`, el worker arma y valida los documentos, pero no hace POST: es el modo de validación. |
| `ERP_SYNC_API_KEY` o `sap_api_key` | — | Clave de ERP Sync. |

### Orden obligatorio para activarlo

1. **Aplicar la migración `20261201000000_erp_sync.sql` antes de desplegar el código.** El esquema ya declara `suppliers.isLocal` y `financialGroups.sapAccountCode`; sin la migración, fallan las consultas de proveedores y grupos.
2. Desplegar con `ERP_SYNC_ENABLED=false` y verificar que BR funciona igual.
3. Cargar los datos maestros:
   - origen (local o extranjero) de los proveedores;
   - cuenta SAP de los grupos financieros;
   - grupo financiero de las 5 retenciones, en «Tipos de retención»: hoy las 5 están sin asignar.
4. Encender `ERP_SYNC_ENABLED=true` con `ERP_SYNC_WRITES_ENABLED=false`, y revisar en `/integracion-sap` qué documentos quedan listos o bloqueados.
5. Solo con una sociedad SAP de pruebas confirmada por Fabricio: `ERP_SYNC_WRITES_ENABLED=true`.

### Lo que queda bloqueado a propósito

| Caso | Motivo |
| --- | --- |
| Facturas en USD | ERP Sync no tiene campo de moneda (pregunta 2). |
| Pagos | BR no registra la cuenta bancaria de origen (`transfer_account`; pregunta 8). |
| Notas de crédito y conciliaciones | El envío todavía no está conectado a sus fuentes en BR. |
| Retención de calidad | Pendiente de definir con Fabricio. |
