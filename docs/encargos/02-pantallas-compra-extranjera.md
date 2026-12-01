# Pantallas de la maqueta de compra extranjera

## Contexto

`output/maquetas/compra-extranjera-simple.html` ya tiene el motor de cálculo en `<script id="motor-compra-extranjera">` (`globalThis.MotorCompraExtranjera`, especificado en `docs/encargos/01-motor-compra-extranjera.md`). Este encargo construye la **interfaz** encima de ese motor: una maqueta navegable en 5 pasos que el equipo de BuildReq (BR) usará para validar el flujo de compra extranjera con Contabilidad y Costos. Debe ser **sencilla, clara y funcional**: todo se edita y recalcula en vivo con los números del Excel del cliente.

## Reglas

- **Modifica solo:** `output/maquetas/compra-extranjera-simple.html`.
- **No toques:** el contenido del `<script id="motor-compra-extranjera">` (ni una línea), `output/maquetas/pruebas/`, `docs/encargos/`.
- **Dependencias:** ninguna. Un solo archivo HTML autocontenido: CSS en `<style>`, JavaScript en un segundo `<script id="ui-compra-extranjera">` que va **después** del motor. Sin CDN, sin fuentes externas, sin imágenes externas, sin `fetch`. Debe abrir con doble clic (`file://`).
- **Todos los cálculos de dinero, repartos y validaciones salen del motor.** La interfaz no reimplementa prorrateos ni redondeos; solo formatea y llama a `MotorCompraExtranjera`.
- **Textos visibles:** español con tuteo (como BR: "Ingresa", "Selecciona"). Los textos que esta especificación da entre comillas van exactos.
- **Pruebas:** `node --test "output/maquetas/pruebas/*.test.mjs"` debe pasar completo.

## Aspecto

Que parezca una pantalla de BR, sobria y de trabajo diario (no una landing):

- Fondo blanco, texto `#1f1f1f`, gris secundario `#6b6b6b`, bordes `#e0e0e0`, superficies suaves `#f6f6f6`.
- Color primario de BR: `oklch(0.55 0.22 25)` (rojo). Úsalo solo para el paso activo, el botón principal y acentos. Verde `#1d7a4f` para "correcto", ámbar `#9a6400` para avisos, rojo del primario para errores.
- Radio de esquinas 4px. Tipografía del sistema (`system-ui, "Segoe UI", Roboto, sans-serif`), 14px base. Números con `font-variant-numeric: tabular-nums` y alineados a la derecha en tablas.
- Ancho máximo del contenido 1200px, centrado, con 16px de margen lateral en móvil.
- Solo tema claro.

## Estructura (ids exactos)

```
header.barra
  "BuildReq" · "Compras › Compra extranjera"
  chip "Maqueta con datos del Excel de nacionalización"
  button#btn-etiquetas  "Etiquetas de importación"
  button#btn-restablecer "Restablecer ejemplo"
section#resumen  (4 indicadores)
  #res-factura  "Valor factura"         → L con 2 decimales
  #res-cargos   "Cargos de importación" → L con 2 decimales
  #res-costo    "Costo nacionalizado"   → L con 2 decimales
  #res-estado   "Estado"                → "Borrador" | "En validación de Costos" | "Pendiente de contabilizar"
nav#pasos
  button.paso[data-paso="1"] "Orden de compra"
  button.paso[data-paso="2"] "Factura del proveedor"
  button.paso[data-paso="3"] "Recepción"
  button.paso[data-paso="4"] "Nacionalización"
  button.paso[data-paso="5"] "Validación de Costos"
main
  section#paso-1 … section#paso-5   (solo el activo visible)
dialog#dlg-etiquetas
```

- Cada botón de paso muestra número, nombre y un indicador: `✓` si su paso no tiene errores, `!` en ámbar si tiene. El activo lleva `aria-current="step"`. Todos los pasos se pueden abrir en cualquier orden.
- `#res-factura`, `#res-cargos` y `#res-costo` salen de `calcularNacionalizacion` con las OC incluidas en el paso 4; si el resultado no es `ok`, muestran "—".
- Al pie de cada paso, una franja `.br-hoy` con dos columnas: **"En BR hoy"** y **"Qué cambia"**, con los textos exactos de la tabla de abajo.

## Datos de ejemplo (estado inicial y de "Restablecer ejemplo")

Proyectos: `P1` "Proyecto 1", `P2` "Proyecto 2", `P3` "Proyecto 3". En los selectores se muestran como "P1 · Proyecto 1".

| OC | Proveedor | Tipo | Internacional | Bodega virtual | Moneda / tasa | Línea | Reparto OC |
|---|---|---|---|---|---|---|---|
| OC-001 | Proveedor internacional (ejemplo) | bienes | sí | sí | USD / 27.0405 | Llantas, 100 × US$ 100.00 | P1 50, P2 50 |
| OC-002 | Proveedor internacional (ejemplo) | bienes | sí | sí | USD / 27.0405 | Baterías, 100 × US$ 200.00 | P1 50, P2 50 |
| OC-003 | Servicios técnicos (ejemplo) | servicio | no | sí | HNL / 1 | Servicio especializado, 1 × L 40,000.00 | P1 50 %, P2 50 % |

- La recepción inicial de cada línea de bienes es igual a su reparto de la OC.
- Nacionalización: referencia del embarque "BL-2026-118"; incluye OC-001 y OC-002; cargos: "Agente aduanero" L 50,000.00 con documento "Agencia aduanera (ejemplo) · F-0091", aplica a todas; "Fletes internos" L 15,000.00 con documento "Transportes (ejemplo) · F-2210", aplica a todas.
- Etiquetas: "Agente aduanero", "Flete internacional", "Fletes internos", "Seguro", "Almacenaje", todas activas, cuenta "Transitoria · por definir con Contabilidad".
- Estado "Borrador", paso activo 1.
- Junto al precio de OC-003, nota pequeña: "Monto de ejemplo: el Excel no trae precio."

## Comportamiento por paso

Formatos: lempiras `L 811,215.00`; dólares `US$ 10,000.00` (ambos `es-HN`, 2 decimales fijos); costos unitarios en lempiras con 4 decimales fijos `L 2,920.7167`; porcentajes con 2 decimales `33.33 %`.

Todos los campos numéricos recalculan en vivo al escribir (evento `input`) **sin perder el foco**: escribir "45" en un campo deja 45, no "4" con el foco perdido. Un campo vacío se pasa al motor como `NaN` (nunca como 0), para que el motor dé su error.

Si el estado no es "Borrador" y se cambia cualquier dato de los pasos 1 a 4, el estado vuelve a "Borrador" y aparece arriba del paso el aviso: "Cambiaste datos después de enviarla. Vuelve a enviarla a validación."

### Paso 1 · Orden de compra (`#paso-1`)

- Una tarjeta por OC: id, proveedor, chips de tipo, casillas editables **"Internacional"** y **"Bodega virtual"**, moneda y, si es USD, campo de tasa de cambio editable.
- Por línea: artículo, cantidad (editable), precio unitario en la moneda de la OC (editable), subtotal en esa moneda.
- Si la OC usa bodega virtual, bajo la línea va **"Reparto por proyecto"**: filas con selector de proyecto, cantidad (bienes) o porcentaje (servicio), botón "Quitar" y botón "+ Proyecto" (agrega el primer proyecto que no esté en el reparto; deshabilitado si ya están los tres). Si no usa bodega virtual, en lugar del reparto se lee: "Sin bodega virtual: la OC va a un solo proyecto, como hoy."
- Error bajo la línea con `errorRepartoOC(linea, oc.tipo)`, en un elemento con `role="alert"`.
- Sincronía con la recepción: mientras la recepción de una línea no se haya editado a mano (pasos 3 o 5), copia el reparto de la OC (mismos proyectos y cantidades). En cuanto se edita a mano, deja de seguirlo.

### Paso 2 · Factura del proveedor (`#paso-2`)

- Una tarjeta por OC de bienes con chip ámbar "En tránsito". Campo "Factura N°" editable (iniciales "INV-77801" para OC-001 e "INV-77802" para OC-002).
- Tabla: Artículo, Cantidad, Precio US$, Total US$, Tasa, Total L, C.U. provisional L. Cantidad y precio vienen de la OC (no se editan aquí). Total L = `redondear2(cantidad × precio × tasa)`; C.U. provisional = Total L / cantidad. Con el ejemplo: Llantas US$ 10,000.00, L 270,405.00, L 2,704.0500; Baterías US$ 20,000.00, L 540,810.00, L 5,408.1000.
- Texto bajo la tabla: "Queda como inventario en tránsito hasta que Bodega registre la recepción."
- Chip informativo por OC: "Anticipo 100 %: se registra con el flujo de anticipos que ya tiene BR."
- Para OC-003: "Los servicios no pasan por tránsito: se reciben con acta de recepción."

### Paso 3 · Recepción (`#paso-3`)

- Por línea de bienes con bodega virtual: columnas Proyecto, Pedido según OC, **Recibido** (editable), Costo provisional. Arriba de la tabla: "Existencia en bodega virtual: {total recibido} de {cantidad}" y, si falta, "Pendiente: {n}".
- Costo provisional por proyecto = `repartirCentavos(valorRecibidoHNL(oc, linea), cantidades > 0)`. Con el ejemplo: L 135,202.50 por proyecto en llantas y L 270,405.00 en baterías.
- Botón "+ Proyecto" y "Quitar" igual que en el paso 1 (editar marca la recepción como editada a mano). Botón "Usar reparto de la OC" que vuelve a copiar el reparto y reactiva la sincronía.
- Error con `errorRecepcion(linea)` en `role="alert"`.
- Si total recibido < cantidad y no hay error: aviso ámbar "Recepción parcial: se nacionaliza lo recibido y lo pendiente sigue abierto en la OC."
- Si la OC no usa bodega virtual: "Recepción normal de BR: un solo proyecto." (sin tabla de proyectos).
- OC-003: tarjeta corta "Acta de recepción del servicio: se registra como hoy, sin existencias."

### Paso 4 · Nacionalización (`#paso-4`)

- Encabezado "Nacionalización NAC-0001" y campo "Referencia del embarque".
- **"Órdenes incluidas"**: todas las OC con casilla. Si `motivoNoElegible(oc)` no es `null`, la casilla está deshabilitada y sin marcar, con el motivo al lado en gris. Si una OC marcada deja de ser elegible (por ejemplo, se desmarca "Internacional" en el paso 1), se desmarca sola.
- **"Cargos de importación"**: tabla con Etiqueta (selector con las etiquetas activas; primera opción "Elige…"), Documento (texto), Aplica a (selector "Todas las OC" + cada OC incluida), Monto L (número), "Quitar". Botón "+ Agregar cargo" (fila vacía, aplica a todas). Si un cargo usa una etiqueta luego desactivada, la conserva y la muestra como "{nombre} (inactiva)".
- Errores: lista de `errores` de `calcularNacionalizacion` en un bloque `role="alert"`.
- Si el resultado es `ok`:
  - **"Prorrateo por valor de factura"**: tabla con una fila por línea: OC, Artículo, Recibido, Valor factura L, % del valor (base de la línea / total de bases), **una columna por cargo** (título = etiqueta), Total cargos, Costo total, C.U. provisional, C.U. nacionalizado. Fila de totales. Con el ejemplo: 33.33 % y 66.67 %; agente 16,666.67 y 33,333.33; fletes 5,000.00 y 10,000.00; C.U. nacionalizado L 2,920.7167 y L 5,841.4333; total L 876,215.00.
  - **"Costo por proyecto"**: por línea, el costo de cada proyecto (`porProyecto` de la línea) y una fila final con `porProyecto` del resultado. Con el ejemplo: P1 L 438,107.51 y P2 L 438,107.49.
  - `<details id="sap-precio-entrega">` con resumen "Qué se envía a SAP (Precios de entrega)": entradas vinculadas ("OC-001, OC-002"), y una fila por cargo con Etiqueta, Monto y Cuenta "Transitoria · por definir con Contabilidad".
- Botón principal `#btn-enviar-validacion` "Enviar a validación de Costos": deshabilitado si el resultado no es `ok`. Al pulsarlo: estado "En validación de Costos", guarda en cada línea participante el recibido de ese momento (`recibidoAlEnviar`) y abre el paso 5.

### Paso 5 · Validación de Costos (`#paso-5`)

- Si el estado es "Borrador": solo el texto "Primero envía la nacionalización a validación." y un botón "Ir a Nacionalización" que abre el paso 4.
- Si no, texto introductorio: "Costos (Rolando) revisa y ajusta el reparto por proyecto antes de que Contabilidad contabilice. Solo aplica a bodega virtual."
- Por cada línea de la nacionalización: tabla Proyecto, Cantidad (editable; edita la misma recepción de la línea y la marca como editada a mano), Costo (de `porProyecto`). "+ Proyecto" y "Quitar". Validación con `errorRepartoOC({ ...linea, cantidad: recibidoAlEnviar, reparto: recepcion }, "bienes")`, mostrada en `role="alert"`: así el total debe seguir igual a lo recibido y cada proyecto debe tener más de cero.
- Tarjeta de OC-003 (servicio): porcentajes editables (es el mismo reparto del paso 1) y el monto por proyecto con `repartirPorcentaje(cantidad × precio × tasa, reparto)`; error con `errorRepartoOC(linea, "servicio")`. Con el ejemplo: L 20,000.00 y L 20,000.00.
- Nota fija: "Cada ajuste queda registrado como «Modificación de distribución», con usuario y fecha."
- Cualquier edición en este paso con estado "Pendiente de contabilizar" lo devuelve a "En validación de Costos".
- Botón principal `#btn-aprobar` "Aprobar y enviar a Contabilidad": deshabilitado si hay cualquier error en este paso o si la nacionalización no es `ok`. Al pulsarlo: estado "Pendiente de contabilizar" y mensaje verde "Listo: la nacionalización quedó pendiente de contabilizar."
- Tarjeta `#traslado` **"Traslado posterior desde bodega virtual"**: selector de artículo (líneas de la nacionalización), origen (proyectos con cantidad > 0 en esa línea), destino (P1, P2, P3) y cantidad. Llama a `calcularTraslado` con `costoUnitario` de la línea, `disponible` = cantidad del origen. Resultado: "Costo del traslado: L 29,207.17 (10 × L 2,920.7167, último costo)" o el error del motor. Valores iniciales: Llantas, P1 → P3, 10.

### Etiquetas de importación (`#dlg-etiquetas`)

- `<dialog>` modal abierto con `#btn-etiquetas`; cierra con "Cerrar" y con Escape.
- Tabla: Nombre (editable en línea), Cuenta contable ("Transitoria · por definir con Contabilidad"), Estado ("Activa"/"Inactiva") con botón "Desactivar"/"Activar".
- Formulario para agregar: campo "Nueva etiqueta" y botón "Agregar". Errores exactos: nombre vacío o solo espacios → "Escribe el nombre de la etiqueta."; nombre repetido (sin distinguir mayúsculas ni espacios al inicio o final) → "Ya existe una etiqueta con ese nombre.". Al renombrar aplica la misma validación; si falla, se restaura el nombre anterior y se muestra el error.
- Los cargos guardan el id de la etiqueta: renombrarla cambia el nombre en los cargos y en las columnas del prorrateo.
- Texto fijo: "Las etiquetas no se borran: se desactivan para no perder el historial de cargos."

## Textos de la franja "En BR hoy / Qué cambia"

| Paso | En BR hoy | Qué cambia |
|---|---|---|
| 1 | La OC ya marca compra «extranjera», moneda USD y tasa de cambio, pero pertenece a un solo proyecto. | Opción «Bodega virtual» en la OC: cada línea reparte cantidades por proyecto (servicios, por porcentaje). Acordado en la reunión del 30 de noviembre. |
| 2 | La factura se crea desde una recepción: una recepción, una factura. | En compras internacionales la factura se registra desde la OC, antes de que llegue la mercancía, y queda como inventario en tránsito. La recepción se vincula a esa factura y no crea otra. Propuesta a confirmar con Contabilidad. |
| 3 | La recepción registra cantidades por almacén y el inventario ya se guarda por proyecto y almacén, como en los almacenes compartidos. | Si el almacén es virtual, el detalle abre la sección de proyectos con el reparto de la OC precargado. Bodega confirma lo que llegó para cada proyecto. El costo todavía es provisional. |
| 4 | Los «otros cargos» de la recepción son texto libre y quedan atados a una sola recepción. | Documento nuevo de nacionalización: agrupa una o varias OC del mismo embarque, cada cargo lleva una etiqueta y se reparte según el valor de la factura en lempiras. En SAP corresponde a «Precios de entrega». |
| 5 | Las facturas pasan a «Pendiente de contabilizar» y Contabilidad las procesa en su bandeja. | Para bodega virtual se agrega un paso previo: Costos revisa y ajusta el reparto por proyecto y luego pasa a Contabilidad. Un traslado posterior sale con el último costo. |

## Errores y casos borde

| Situación | Resultado esperado |
|---|---|
| Se borra la cantidad de un proyecto en el paso 1 | Aparece "Cada proyecto debe tener una cantidad mayor que cero.", el indicador del paso 1 pasa a `!`. |
| Reparto de llantas 50 y 40 | "El reparto suma 90 y la línea pide 100. Deben coincidir." |
| Se desmarca "Internacional" en OC-002 | En el paso 4, OC-002 queda deshabilitada con "Solo se nacionalizan compras internacionales." y el prorrateo recalcula solo con OC-001 (todo el cargo va a llantas: C.U. nacionalizado L 3,354.0500). |
| Cargo sin etiqueta | En el paso 4: "Elige una etiqueta para cada cargo." y `#btn-enviar-validacion` deshabilitado; el resumen muestra "—". |
| Recepción de llantas 30 y 30 | Aviso de recepción parcial; prorrateo con 11,538.46 y 38,461.54 del agente; total L 768,053.00. |
| En el paso 5, P1 de llantas pasa de 50 a 40 sin compensar | "El reparto suma 90 y la línea pide 100. Deben coincidir." y `#btn-aprobar` deshabilitado. |
| Traslado de 60 llantas desde P1 (con 50) | "No puedes trasladar más de 50 unidades disponibles en P1." |
| Etiqueta "agente aduanero " nueva | "Ya existe una etiqueta con ese nombre." |

## Criterios de aceptación

1. `node --test "output/maquetas/pruebas/*.test.mjs"` pasa completo.
2. Al abrir el archivo con el ejemplo: `#res-factura` "L 811,215.00", `#res-cargos` "L 65,000.00", `#res-costo` "L 876,215.00", `#res-estado` "Borrador", y los cinco pasos con `✓`.
3. En el paso 4 se ven los valores de ejemplo indicados arriba (33.33 %, 16,666.67, L 2,920.7167, L 5,841.4333, P1 L 438,107.51, P2 L 438,107.49).
4. El recorrido completo funciona: paso 4 "Enviar a validación de Costos" → paso 5 → "Aprobar y enviar a Contabilidad" deja `#res-estado` en "Pendiente de contabilizar". Cambiar luego un precio en el paso 1 lo devuelve a "Borrador" con el aviso.
5. Cada caso de la tabla de errores se comporta como dice.
6. Sin errores en la consola del navegador.
7. A 375px de ancho no hay scroll horizontal de la página: las tablas anchas se desplazan dentro de su propio contenedor y la barra de pasos cabe o se desplaza dentro de sí misma.
8. Se puede usar con teclado: todos los controles son `button`, `input` o `select` reales con etiqueta visible o `aria-label`, y el foco se ve.

## Fuera de alcance

- Cambiar el motor, persistir datos, backend, cambios en `client/`, `server/`, `drizzle/` o `shared/`.
- Asientos contables detallados: las cuentas las definirá Contabilidad.
- Anticipos, pagos, DMC y FYDUCA: aquí solo se mencionan.

## Rondas de corrección

### Ronda 2: cuatro ajustes encontrados al usar la maqueta

La ronda 1 quedó bien en general: no rehagas nada fuera de estos puntos y no toques el motor.

1. **El simulador de traslado no cambia el estado.** Hoy, con el estado "Pendiente de contabilizar", cambiar cantidad, artículo, origen o destino en `#traslado` lo devuelve a "En validación de Costos". El traslado es una simulación posterior: editarlo **nunca** llama a `marcarCambio` ni cambia `#res-estado`. Criterio: enviar, aprobar, escribir 60 en la cantidad del traslado → aparece "No puedes trasladar más de 50 unidades disponibles en P1." y `#res-estado` sigue en "Pendiente de contabilizar".
2. **La recepción solo copia un reparto válido de la OC.** Hoy, con llantas repartidas 50 y 40 en el paso 1 (error), la recepción copia 50/40 y el resumen baja a L 784,174.50, como si fuera una recepción parcial. Regla nueva: `sincronizar` copia el reparto a la recepción solo si `errorRepartoOC(linea, oc.tipo)` es `null`; si hay error, la recepción conserva lo que tenía. Criterio: con 50 y 40 en el paso 1, `#res-costo` sigue en "L 876,215.00" y el paso 3 no muestra aviso de recepción parcial; al volver a 50 y 50, todo sigue igual que en el ejemplo. "Usar reparto de la OC" (paso 3) tampoco copia un reparto con error: si lo hay, muestra junto al botón "Corrige primero el reparto de la OC en el paso 1." y no cambia la recepción.
3. **El cambio se marca según el paso del control, no según el paso visible.** `marcarCambio` debe recibir el número del paso al que pertenece el control editado (la `section#paso-N` que lo contiene) y no `estado.paso`. Criterio: con el estado "En validación de Costos" y el paso 5 abierto, cambiar por código el valor de `#OC-001-1-precio` y disparar su evento `input` deja el estado en "Borrador" con el aviso visible.
4. **"Restablecer ejemplo" deja visible el paso 1.** Después de restablecer, la barra `#pasos` se desplaza para que el botón del paso 1 quede visible (a 375 px hoy queda mostrando el paso 5). Además, en las tablas, los encabezados de columnas numéricas (cantidades, porcentajes, importes y costos) se alinean a la derecha como sus celdas.

Criterio general de la ronda: `node --test "output/maquetas/pruebas/*.test.mjs"` sigue pasando y todo lo verificado en la ronda 1 se mantiene (valores del ejemplo, casos de la tabla de errores, foco al escribir, 375 px sin scroll horizontal, consola sin errores).

### Ronda 3: la factura de los servicios

Corrección del cliente: un servicio **sí** tiene factura del proveedor (local o internacional). Hoy el paso 2 solo dice para OC-003 "Los servicios no pasan por tránsito: se reciben con acta de recepción." y no muestra factura. Cambia solo lo siguiente; no toques el motor ni lo demás.

1. Estado inicial: OC-003 tiene `factura: "FS-1045"`.
2. En el paso 2, cada OC de tipo servicio muestra una tarjeta con el mismo encabezado que las de bienes (id · proveedor), un chip "Servicio" (no "En tránsito") y el campo editable "Factura N°" (misma mecánica que en bienes).
3. Tabla con columnas: Servicio, Total (en la moneda de la OC: "US$" o "L"), Tasa (4 decimales; 1.0000 en lempiras) y Total L = `redondear2(cantidad × precio × tasa)`. Con el ejemplo: Servicio especializado, L 40,000.00, 1.0000, L 40,000.00.
4. Si la OC usa bodega virtual, debajo va "Reparto de la factura": tabla Proyecto, Porcentaje, Monto L, con `repartirPorcentaje(Total L, linea.reparto)`. Con el ejemplo: "P1 · Proyecto 1", 50.00 %, L 20,000.00 y "P2 · Proyecto 2", 50.00 %, L 20,000.00. Si `errorRepartoOC(linea, "servicio")` no es `null`, en lugar de la tabla se muestra ese error en `role="alert"`. Sin bodega virtual: "Sin bodega virtual: la factura va a un solo proyecto, como hoy."
5. Textos de la tarjeta: "El servicio se recibe con acta de recepción y su factura se reparte por porcentaje entre los proyectos. No pasa por inventario en tránsito ni por nacionalización." y el mismo aviso de anticipo de bienes: "Anticipo 100 %: se registra con el flujo de anticipos que ya tiene BR."
6. El texto "Los servicios no pasan por tránsito: se reciben con acta de recepción." desaparece.
7. El indicador del paso 2 también muestra `!` si una OC de servicio con bodega virtual tiene error de reparto.
8. Franja del paso 2, columna "Qué cambia": agrega al final la frase "Los servicios mantienen su factura y la reparten por porcentaje entre proyectos."

Criterios: las pruebas pasan; con el ejemplo el paso 2 muestra lo del punto 4; con 60 y 40 en los porcentajes de OC-003 (paso 1) el paso 2 muestra L 24,000.00 y L 16,000.00; con 50 y 40 muestra "Los porcentajes suman 90 % y deben sumar 100 %." y el paso 2 pasa a `!`; consola sin errores; a 375px sin scroll horizontal de la página.
