# Propuesta: compra extranjera sencilla en BuildReq

Fecha: 1 de diciembre de 2026. Fuentes: notas de la reunión del 30 de noviembre de 2026, el Excel "EJEMPLO - NACIONALIZACION DE COMPRAS H&H Y DIST DE BOD VIRTUAL" y el código actual de BR.

Maqueta navegable: [compra-extranjera-simple.html](../output/maquetas/compra-extranjera-simple.html). Usa los números del Excel y recalcula en vivo. No toca la app ni la base de datos.

## Flujo operativo en la demo interna

Desde el 10 de diciembre de 2026, **Compras → Compras extranjeras** permite trabajar con órdenes y recepciones reales. En la orden extranjera, Compras designa su bodega virtual entre los almacenes compartidos y reparte los materiales por cantidad. Bodega confirma lo recibido por proyecto, incluso en una entrega parcial. Los servicios se reparten por porcentaje en su factura y siguen su propio flujo.

Para nacionalizar, seleccione las recepciones de órdenes extranjeras con bodega virtual, registre los gastos con su etiqueta y comprobante, indique el ISV recuperable y elija la fuente de la tasa. Compras guarda el borrador y lo envía a revisión de Costos.

**Cómo registrar el consumo real de Rolando**

- **Material de un embarque extranjero.** En **Compras → Compras extranjeras → Nacionalizaciones**, abra el embarque en revisión. El superadmin puede cambiar los proyectos por renglón y repartir el costo por cantidades consumidas o por porcentaje. Las cantidades deben sumar lo recibido y los porcentajes deben sumar 100 %. Registre el motivo o referencia del informe, guarde el reparto y apruébelo. Contabilidad confirma la tasa y los importes de la nacionalización para cerrar el embarque.
- **Servicios y materiales locales.** En la pestaña **Consumo por proyecto** de Compras extranjeras, busque la factura. Los servicios con reparto previo aparecen en revisión automáticamente. Para materiales de una compra local recibida en bodega compartida, Compras selecciona la factura e inicia expresamente su revisión para el uso virtual. El superadmin revisa el importe por proyecto en la moneda de la factura y aprueba antes de su contabilización.
- **Comprobación.** Compare el reparto de la recepción con el del consumo y revise el motivo, usuario, fecha y detalle del cambio en el historial. Por ejemplo, si dos obras reportan 30 % y 70 % del combustible del mes, esos porcentajes determinan su parte del costo. La recepción conserva las cantidades físicas iniciales y los traslados mantienen su costo de inventario. Si cambia la base del cálculo, vuelva a revisar el reparto antes de aprobar.

El runner `pnpm db:migrate-foreign-purchases` incluye las migraciones de compras, costos de traslado, devoluciones, redistribución de embarques y revisión de facturas por consumo. Use la conexión interna y defina `FOREIGN_MIGRATION_EXPECT_HOST` con el host exacto de esa conexión. Se puede ensayar con `--dry-run`. Las pruebas de integración utilizan un PostgreSQL local desechable mediante `pnpm test:foreign-purchases:db` y `pnpm test:foreign-stock:db`.

La sociedad SAP de pruebas y la operación de Precios de entrega están pendientes de confirmación. El cierre en BuildReq registra el costo local. El contrato disponible del conector se describe más abajo.

## Diseño original de la maqueta

## Idea central

Se usan cinco pasos y un solo documento nuevo, la **nacionalización**. Lo demás es una extensión de lo que BR ya tiene.

| Paso | Hoy en BR | Qué cambia |
|---|---|---|
| 1. Orden de compra | La OC ya tiene tipo `extranjera`, moneda USD y tasa (`purchaseOrders.purchaseType`, `currency`, `exchangeRate`), pero pertenece a un solo proyecto (`projectId`). | Opción **Bodega virtual**: cada línea reparte **cantidades** por proyecto. Los servicios se reparten por **porcentaje**. |
| 2. Factura del proveedor | La factura nace de la recepción (`invoices.receiptId` es obligatorio y único). | En una compra internacional la factura se registra desde la OC, antes de que llegue la mercancía, como inventario en tránsito. La recepción se vincula a esa factura. **Debe confirmarlo Contabilidad.** Los servicios, locales o internacionales, tienen su propia factura (con anticipo si aplica): se reciben con acta, como hoy, y su factura se reparte por **porcentaje** entre proyectos. No pasan por tránsito ni por nacionalización. |
| 3. Recepción | Registra cantidades por almacén. El inventario ya se guarda por proyecto y almacén (`inventoryItems.projectId` + `warehouseId`), como en los almacenes compartidos. | Si el almacén es virtual, se abre la sección de proyectos con el reparto de la OC precargado. Bodega confirma lo que llegó para cada proyecto. |
| 4. Nacionalización | Los "otros cargos" son texto libre y quedan atados a una recepción (`receiptOtherCharges.concept`). | Es un documento nuevo que agrupa una o varias OC del mismo embarque. Cada cargo lleva una **etiqueta** y se reparte por el valor de la factura en lempiras. El resultado es el costo de bodega por unidad y por proyecto. En SAP equivale a **Precios de entrega**. |
| 5. Validación de Costos | La factura pasa a `pendiente_contabilizar` y Contabilidad la procesa en su bandeja. | Solo para bodega virtual se agrega un paso previo: Rolando revisa y ajusta el reparto y luego pasa a Contabilidad. Un traslado posterior sale con el último costo. |

## Regla de cálculo (validada contra el Excel)

1. Base de cada línea = cantidad recibida × precio × tasa, redondeada a centavos.
2. Cada cargo se reparte por separado en proporción a la base de las líneas a las que aplica: todas las OC o una OC específica. Se redondea a centavos por el método del mayor resto, así que la suma cuadra exacta con el documento del cargo.
3. Costo de la línea = base + cargos. Costo unitario = costo / recibido.
4. Costo por proyecto = costo de la línea repartido por las cantidades de cada proyecto, también con mayor resto.

Con el ejemplo (llantas 100 × US$ 100, baterías 100 × US$ 200, tasa 27.0405, agente L 50,000, fletes L 15,000):

| | Base | Cargos | Costo | C.U. nacionalizado |
|---|---|---|---|---|
| Llantas | L 270,405.00 | L 21,666.67 | L 292,071.67 | L 2,920.7167 |
| Baterías | L 540,810.00 | L 43,333.33 | L 584,143.33 | L 5,841.4333 |
| **Total** | **L 811,215.00** | **L 65,000.00** | **L 876,215.00** | |

Por proyecto: P1 L 438,107.51 y P2 L 438,107.49. Los dos centavos de diferencia salen de dos empates del reparto por mayor resto, uno en llantas y otro en baterías. En un empate, el centavo va al primer proyecto. Así la suma da exactamente L 876,215.00.

## Errores encontrados en el Excel

- **Traslado a P3 (celda J45):** la fórmula es `=G45*K28`, es decir, 10 × 811,215 = L 8,112,150. Multiplica por el total de las facturas. Debería ser 10 × costo unitario de llantas = 10 × 2,920.7167 = **L 29,207.17**.
- La celda F45 tiene un 15 sin rótulo. Conviene preguntar qué representa.

## Datos que habría que agregar (propuesta)

| Pieza | Propuesta |
|---|---|
| Etiquetas | Tabla `importCostTags`: nombre único sin distinguir mayúsculas, activa/inactiva, cuenta transitoria (vacía hasta que la defina Contabilidad) y código del costo de importación en SAP. No se borran: se desactivan. |
| Bodega virtual | Marca `isVirtual` en `warehouses`. Hay que decidir si basta con `isSharedWarehouse`. |
| Reparto en la OC | `purchaseOrderItemDistributions`: línea, proyecto y cantidad, o porcentaje en servicios. |
| Recepción por proyecto | Asignación por proyecto de cada línea recibida en almacén virtual. Alimenta `inventoryItems` por proyecto. |
| Nacionalización | `nationalizations` (número, referencia, estado), `nationalizationOrders` (OC incluidas), `nationalizationCharges` (etiqueta, documento, monto, OC opcional) y una foto del reparto al contabilizar, para que lo contabilizado no cambie. |
| Motor | Pasar el motor de la maqueta a `shared/` con sus pruebas. Ya está probado al centavo. |

## Orden de implementación sugerido (después del cierre del 6 de diciembre)

1. CRUD de etiquetas: independiente y chico. Es tu pendiente de la reunión.
2. Bodega virtual y reparto por proyecto en la OC.
3. Recepción con proyectos en almacén virtual.
4. Documento de nacionalización: motor, pantalla y estados.
5. Paso de validación de Costos antes de `pendiente_contabilizar`.
6. Factura en tránsito desde la OC, cuando Contabilidad la confirme. La nacionalización no depende de este paso: puede usar los precios y la tasa que ya guarda la recepción.
7. Envío a SAP de Precios de entrega. El 10 de diciembre se consultó el OpenAPI de ERP Sync en el servidor interno `192.168.10.82:3030`. Publica 36 operaciones y 49 esquemas en la versión 1.0.0, coincidentes con el [contrato guardado](erp-sync/openapi-2026-12-01.json). Falta la operación de Precios de entrega. Para integrarla, el proveedor debe definir cómo referenciar documentos y renglones base de SAP, identificar y repartir los cargos, transmitir las monedas y consultar el documento y su estado por referencia externa después de un intento incierto. El OpenAPI tampoco identifica la sociedad de pruebas. La contabilización local y el estado en SAP se verifican por separado.

## Preguntas planteadas en la propuesta del 1 de diciembre

1. **¿La nacionalización exige bodega virtual?** En la reunión se dijo "internacional y almacén virtual". Pero una compra internacional para un solo proyecto también paga agente y fletes. Recomendación: que la condición sea solo "internacional" y que la bodega virtual decida únicamente si hay reparto por proyecto. La maqueta sigue lo acordado; cambiarlo es una línea del motor.
2. **Factura antes que la recepción:** confirmar con Nuvia y Liana el registro como inventario en tránsito.
3. **Tasa de cambio:** ¿se usa la de la factura del proveedor o la del día de la recepción? El Excel usa una sola, 27.0405.
4. **ISV de los cargos:** el monto que entra al costo, ¿va sin el ISV recuperable de la factura del agente?
5. **Cuenta transitoria:** la define Liana.
6. **Criterios de Rolando:** la plantilla y la explicación quedaron a cargo de Natiana.
7. **Cargos tardíos:** una factura del agente que llega después de contabilizar queda para una segunda versión.
