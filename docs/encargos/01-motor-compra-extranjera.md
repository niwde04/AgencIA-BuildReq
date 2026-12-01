# Motor de cálculo de la maqueta de compra extranjera

## Contexto

BuildReq (BR) es la app de compras, recepciones, inventario y facturas de este repo. Estamos haciendo una **maqueta HTML independiente** (sin backend, sin React, un solo archivo) del flujo de compra extranjera: orden de compra con bodega virtual repartida por proyecto, factura, recepción, **nacionalización** (cargos de importación prorrateados por valor) y validación de la distribución por Costos.

Este encargo construye solo el **motor de cálculo**: funciones puras de JavaScript dentro del HTML. Las pantallas se harán en un encargo posterior que usará este motor. Los números de referencia salen del Excel del cliente: llantas y baterías a una tasa de 27.0405, con L 50,000 de agente aduanero y L 15,000 de fletes internos, que dan un costo nacionalizado de L 876,215.00.

## Reglas

- **Crea:** `output/maquetas/compra-extranjera-simple.html`. Nada más.
- **No toques:** `output/maquetas/pruebas/`, `docs/encargos/`, ni ningún archivo fuera de `output/maquetas/compra-extranjera-simple.html`.
- **Dependencias:** ninguna. JavaScript plano (ES2020), sin librerías, sin `import`/`export`, sin TypeScript.
- **Textos visibles:** español con tuteo, como el resto de BR ("Ingresa", "Selecciona"). Los mensajes de error deben ser **exactamente** los de esta especificación.
- **Pruebas:** `node --test output/maquetas/pruebas/compra-extranjera-simple.test.mjs`. No las modifiques.

## Qué construir

### Estructura del archivo

`output/maquetas/compra-extranjera-simple.html` es un documento HTML5 válido (`<!doctype html>`, `lang="es"`, `meta charset="utf-8"`, `meta viewport`), con título `Compra extranjera · BuildReq`. En este encargo el `<body>` solo necesita un `<main id="app"></main>` y un párrafo que diga "Maqueta en construcción.".

El motor va en **un único** `<script id="motor-compra-extranjera">` (script clásico, no módulo). Las pruebas extraen ese bloque con una expresión regular y lo ejecutan con `vm.runInNewContext` en un contexto **sin `window` ni `document`**. Por eso:

- El script no puede tocar `window`, `document`, `localStorage` ni nada del DOM.
- Debe terminar asignando `globalThis.MotorCompraExtranjera = { ...funciones }`.
- No puede contener la cadena `</script>` en su interior.

### Modelo de datos (entradas)

```js
// Orden de compra
oc = {
  id: "OC-001",                // texto único
  proveedor: "Proveedor internacional (ejemplo)",
  tipo: "bienes" | "servicio",
  internacional: true,
  bodegaVirtual: true,
  moneda: "USD" | "HNL",
  tasaCambio: 27.0405,         // lempiras por unidad de moneda; 1 cuando moneda es HNL
  lineas: [linea, ...]
}

// Línea de bienes
linea = {
  id: "OC-001-1",
  articulo: "Llantas",
  cantidad: 100,               // cantidad pedida en la OC
  precioUnitario: 100,         // en la moneda de la OC
  reparto:   [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P2", cantidad: 50 }],  // plan de la OC
  recepcion: [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P2", cantidad: 50 }]   // lo recibido realmente por proyecto
}

// Línea de servicio (oc.tipo === "servicio")
linea = {
  id: "OC-003-1",
  articulo: "Servicio especializado",
  cantidad: 1,
  precioUnitario: 40000,
  reparto: [{ proyecto: "P1", porcentaje: 50 }, { proyecto: "P2", porcentaje: 50 }]   // porcentajes 0–100
}

// Cargo de nacionalización (siempre en lempiras)
cargo = { id: "C1", etiqueta: "Agente aduanero", monto: 50000, aplicaA: "todas" | "OC-001" }
```

### Funciones exactas de `MotorCompraExtranjera`

| Función | Devuelve |
|---|---|
| `redondear2(x)` | número redondeado a 2 decimales, mitad hacia arriba, sin errores de coma flotante: `redondear2(2.675) === 2.68`, `redondear2(1.005) === 1.01`. Pista: el truco de exponente en texto (`Number(Math.round(Number(x + "e2")) + "e-2")`) funciona; `Math.round(x * 100) / 100` no. Solo recibe valores ≥ 0. |
| `repartirCentavos(total, pesos)` | `number[]` del mismo largo que `pesos`. Reparte `total` (lempiras con hasta 2 decimales) en proporción a `pesos` (números ≥ 0). Cada parte tiene 2 decimales y **la suma es exactamente `total`**. Método del mayor resto: trabaja en centavos enteros, trunca cada parte (con tolerancia de `1e-9` para no perder un centavo por coma flotante) y entrega los centavos que faltan a las partes de mayor resto; en empate, gana el índice menor. Si la suma de pesos es 0, lanza `Error("No hay base para repartir.")`. |
| `totalRecibido(linea)` | suma de `linea.recepcion[].cantidad` (0 si no hay `recepcion`). |
| `valorRecibidoHNL(oc, linea)` | `redondear2(totalRecibido(linea) * linea.precioUnitario * oc.tasaCambio)`. |
| `errorRepartoOC(linea, tipo)` | `string` con el error o `null` si está bien. `tipo` es `"bienes"` o `"servicio"`. Ver tabla de errores. |
| `errorRecepcion(linea)` | `string` o `null`. Ver tabla de errores. |
| `motivoNoElegible(oc)` | `string` con el motivo por el que la OC no puede entrar en una nacionalización, o `null` si puede. |
| `calcularNacionalizacion({ ocs, cargos })` | objeto resultado (ver abajo). |
| `repartirPorcentaje(monto, reparto)` | `[{ proyecto, porcentaje, monto }]`, con `monto` de `repartirCentavos(monto, reparto.map(r => r.porcentaje))`. |
| `calcularTraslado({ costoUnitario, disponible, cantidad, origen, destino })` | `{ ok: true, costo }` con `costo = redondear2(costoUnitario * cantidad)`, o `{ ok: false, error }`. |
| `formatoNumero(n)` | texto con `Intl.NumberFormat("es-HN", { maximumFractionDigits: 2 })`. Úsalo para los números dentro de los mensajes (`90` → `"90"`, `1234.5` → `"1,234.5"`). |

### `calcularNacionalizacion({ ocs, cargos })`

1. Valida todo y junta **todos** los errores en `errores` (en este orden: OC vacías, OC no elegibles, recepciones, cargos). Si hay al menos uno, devuelve:
   `{ ok: false, errores, lineas: [], totales: { baseHNL: 0, cargos: 0, costoTotal: 0 }, porProyecto: [] }`.
2. Líneas participantes: todas las líneas de las OC recibidas en `ocs` con `totalRecibido(linea) > 0`, en el orden de `ocs` y de sus `lineas`.
3. `baseHNL` de cada línea = `valorRecibidoHNL(oc, linea)`.
4. Cada cargo se reparte con `repartirCentavos(cargo.monto, bases)` entre las líneas destino: todas las participantes si `aplicaA === "todas"`; si no, solo las de la OC `aplicaA`. Cada cargo se reparte por separado (no se suman antes de repartir).
5. Por línea:
   - `cargos`: `[{ cargoId, etiqueta, monto }]` solo de los cargos que le aplican, en el orden de `cargos`.
   - `cargoTotal = redondear2(suma de cargos.monto)`.
   - `costoTotal = redondear2(baseHNL + cargoTotal)`.
   - `costoUnitarioPrevio = baseHNL / recibido` y `costoUnitario = costoTotal / recibido`, **sin redondear**.
   - `porProyecto`: para cada entrada de `recepcion` con cantidad > 0, en su orden: `{ proyecto, cantidad, costo }`, con `costo` de `repartirCentavos(costoTotal, cantidades)`.
6. Resultado con `ok: true`:

```js
{
  ok: true,
  errores: [],
  lineas: [{ ocId, lineaId, articulo, recibido, baseHNL, costoUnitarioPrevio, cargos, cargoTotal, costoTotal, costoUnitario, porProyecto }],
  totales: { baseHNL, cargos, costoTotal },   // cada uno redondear2 de su suma; cargos = suma de cargo.monto
  porProyecto: [{ proyecto, costo }]          // suma de porProyecto de todas las líneas, en orden de primera aparición, costo con redondear2
}
```

Invariante: `totales.costoTotal === redondear2(totales.baseHNL + totales.cargos)` y la suma de `porProyecto[].costo` es igual a `totales.costoTotal`.

### Errores y casos borde (textos exactos)

`{n}` se escribe con `formatoNumero`. Las comillas « » son parte del texto.

| Función | Situación | Texto |
|---|---|---|
| `errorRepartoOC` (bienes y servicio) | `reparto` vacío o ausente | `Asigna al menos un proyecto.` |
| `errorRepartoOC` (bienes y servicio) | un proyecto repetido | `Un proyecto aparece dos veces en el reparto.` |
| `errorRepartoOC` bienes | alguna cantidad no es un número finito > 0 | `Cada proyecto debe tener una cantidad mayor que cero.` |
| `errorRepartoOC` bienes | la suma difiere de `linea.cantidad` en 0.005 o más | `El reparto suma {suma} y la línea pide {cantidad}. Deben coincidir.` |
| `errorRepartoOC` servicio | algún porcentaje no es un número finito > 0 | `Cada proyecto debe tener un porcentaje mayor que cero.` |
| `errorRepartoOC` servicio | la suma difiere de 100 en 0.005 o más | `Los porcentajes suman {suma} % y deben sumar 100 %.` |
| `errorRecepcion` | un proyecto repetido | `Un proyecto aparece dos veces en el reparto.` |
| `errorRecepcion` | alguna cantidad no es un número finito o es negativa | `La cantidad recibida no puede ser negativa.` |
| `errorRecepcion` | `totalRecibido` > `linea.cantidad` + 0.005 | `Se recibieron {total} y la OC solo pide {cantidad}.` |
| `motivoNoElegible` | `tipo === "servicio"` | `Los servicios no se nacionalizan: se reparten por porcentaje.` |
| `motivoNoElegible` | `internacional` falso | `Solo se nacionalizan compras internacionales.` |
| `motivoNoElegible` | `bodegaVirtual` falso | `La OC debe usar bodega virtual.` |
| `motivoNoElegible` | ninguna línea tiene `totalRecibido` > 0 | `Registra la recepción antes de nacionalizar.` |
| `calcularNacionalizacion` | `ocs` vacío | `Agrega al menos una OC a la nacionalización.` |
| `calcularNacionalizacion` | OC no elegible | `{oc.id}: {motivo}` |
| `calcularNacionalizacion` | línea con error de recepción | `{linea.id}: {error}` |
| `calcularNacionalizacion` | cargo con etiqueta vacía o solo espacios | `Elige una etiqueta para cada cargo.` (no revises el resto de ese cargo) |
| `calcularNacionalizacion` | `monto` no finito o ≤ 0 | `El cargo «{etiqueta}» debe tener un monto mayor que cero.` |
| `calcularNacionalizacion` | `aplicaA` no es `"todas"` ni el id de una OC de `ocs` | `El cargo «{etiqueta}» apunta a {aplicaA}, que no está en esta nacionalización.` |
| `calcularNacionalizacion` | las líneas destino de un cargo suman base 0 | `El cargo «{etiqueta}» no tiene mercancía recibida sobre la cual repartirse.` |
| `calcularTraslado` | cantidad no finita o ≤ 0 | `La cantidad a trasladar debe ser mayor que cero.` |
| `calcularTraslado` | `origen === destino` | `El proyecto destino debe ser distinto del origen.` |
| `calcularTraslado` | `cantidad > disponible` | `No puedes trasladar más de {disponible} unidades disponibles en {origen}.` |

En `motivoNoElegible` revisa en el orden de la tabla y devuelve el primero que aplique. En `errorRepartoOC` y `errorRecepcion`, igual: el primero de la tabla que aplique.

Precisiones de `calcularNacionalizacion`:

- Revisa `errorRecepcion` solo en las líneas de las OC **elegibles**.
- Por **cada cargo** reporta como máximo **un** error: el primero que aplique en este orden: etiqueta, monto, `aplicaA`, base 0. Ejemplo: un cargo con `aplicaA: "OC-777"` da solo el error de "apunta a OC-777", no también el de base 0.
- La comprobación de base 0 usa las líneas participantes (líneas de OC elegibles con recibido > 0) que son destino del cargo.

## Criterios de aceptación

1. `node --test output/maquetas/pruebas/compra-extranjera-simple.test.mjs` pasa completo.
2. Con el ejemplo del Excel (llantas 100 × US$ 100 y baterías 100 × US$ 200, tasa 27.0405, recepción 50/50 en P1 y P2, cargos de L 50,000 y L 15,000 para todas), `calcularNacionalizacion` da costo unitario 2,920.7167 para llantas y 5,841.4333 para baterías, y un total de 876,215.00.
3. Abrir el HTML en un navegador no da errores de consola y muestra "Maqueta en construcción.".

## Fuera de alcance

- Pantallas, estilos y cualquier interacción: los hace el encargo 02.
- Persistencia, backend, cambios en `client/`, `server/`, `drizzle/` o `shared/`.
