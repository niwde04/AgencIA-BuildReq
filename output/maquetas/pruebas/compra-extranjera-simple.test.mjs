// Pruebas del motor de la maqueta de compra extranjera (encargo 01).
// Ejecutar: node --test output/maquetas/pruebas/compra-extranjera-simple.test.mjs
// Los valores esperados se calcularon con aritmética exacta (BigInt) a partir del Excel
// "EJEMPLO - NACIONALIZACION DE COMPRAS H&H Y DIST DE BOD VIRTUAL".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const rutaHtml = path.join(aqui, "..", "compra-extranjera-simple.html");

function cargarMotor() {
  const html = readFileSync(rutaHtml, "utf8");
  const bloques = [...html.matchAll(/<script id="motor-compra-extranjera">([\s\S]*?)<\/script>/g)];
  assert.equal(bloques.length, 1, 'Debe existir exactamente un <script id="motor-compra-extranjera">');
  const contexto = {}; // sin window ni document: el motor debe ser puro
  vm.runInNewContext(bloques[0][1], contexto, { filename: "motor-compra-extranjera.js" });
  assert.ok(contexto.MotorCompraExtranjera, "El script debe asignar globalThis.MotorCompraExtranjera");
  return contexto.MotorCompraExtranjera;
}

// Los objetos vienen de otro contexto de vm: se normalizan para comparar estructura.
const plano = valor => JSON.parse(JSON.stringify(valor));
const M = cargarMotor();

function ocLlantas(recepcion = [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P2", cantidad: 50 }]) {
  return {
    id: "OC-001", proveedor: "Proveedor internacional (ejemplo)", tipo: "bienes",
    internacional: true, bodegaVirtual: true, moneda: "USD", tasaCambio: 27.0405,
    lineas: [{
      id: "OC-001-1", articulo: "Llantas", cantidad: 100, precioUnitario: 100,
      reparto: [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P2", cantidad: 50 }], recepcion,
    }],
  };
}
function ocBaterias(recepcion = [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P2", cantidad: 50 }]) {
  return {
    id: "OC-002", proveedor: "Proveedor internacional (ejemplo)", tipo: "bienes",
    internacional: true, bodegaVirtual: true, moneda: "USD", tasaCambio: 27.0405,
    lineas: [{
      id: "OC-002-1", articulo: "Baterías", cantidad: 100, precioUnitario: 200,
      reparto: [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P2", cantidad: 50 }], recepcion,
    }],
  };
}
const ocServicio = () => ({
  id: "OC-003", proveedor: "Servicios (ejemplo)", tipo: "servicio",
  internacional: false, bodegaVirtual: true, moneda: "HNL", tasaCambio: 1,
  lineas: [{
    id: "OC-003-1", articulo: "Servicio especializado", cantidad: 1, precioUnitario: 40000,
    reparto: [{ proyecto: "P1", porcentaje: 50 }, { proyecto: "P2", porcentaje: 50 }],
  }],
});
const cargosExcel = () => [
  { id: "C1", etiqueta: "Agente aduanero", monto: 50000, aplicaA: "todas" },
  { id: "C2", etiqueta: "Fletes internos", monto: 15000, aplicaA: "todas" },
];

// ---------------------------------------------------------------- estructura

test("el HTML es un documento válido con el título pedido", () => {
  const html = readFileSync(rutaHtml, "utf8");
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<html[^>]*lang="es"/);
  assert.match(html, /<title>Compra extranjera · BuildReq<\/title>/);
});

test("expone todas las funciones del motor", () => {
  for (const nombre of [
    "redondear2", "repartirCentavos", "totalRecibido", "valorRecibidoHNL", "errorRepartoOC",
    "errorRecepcion", "motivoNoElegible", "calcularNacionalizacion", "repartirPorcentaje",
    "calcularTraslado", "formatoNumero",
  ]) {
    assert.equal(typeof M[nombre], "function", `Falta MotorCompraExtranjera.${nombre}`);
  }
});

// ---------------------------------------------------------------- redondeo y reparto

test("redondear2 redondea mitad hacia arriba sin errores de coma flotante", () => {
  assert.equal(M.redondear2(2.675), 2.68);
  assert.equal(M.redondear2(1.005), 1.01);
  assert.equal(M.redondear2(16666.666666), 16666.67);
  assert.equal(M.redondear2(270405), 270405);
  assert.equal(M.redondear2(0), 0);
});

test("repartirCentavos reparte con mayor resto y la suma es exacta", () => {
  assert.deepEqual(plano(M.repartirCentavos(100, [1, 1, 1])), [33.34, 33.33, 33.33]);
  assert.deepEqual(plano(M.repartirCentavos(0.05, [1, 1])), [0.03, 0.02]);
  assert.deepEqual(plano(M.repartirCentavos(10, [0, 1])), [0, 10]);
  assert.deepEqual(plano(M.repartirCentavos(50000, [270405, 540810])), [16666.67, 33333.33]);
  assert.deepEqual(plano(M.repartirCentavos(587143.33, [40, 30, 30])), [234857.33, 176143, 176143]);
  const partes = M.repartirCentavos(1000, [3, 7, 11, 13]);
  const sumaCentavos = partes.reduce((a, b) => a + Math.round(b * 100), 0);
  assert.equal(sumaCentavos, 100000);
});

test("repartirCentavos sin base lanza el error exacto", () => {
  assert.throws(() => M.repartirCentavos(10, [0, 0]), err => err.message === "No hay base para repartir.");
});

test("formatoNumero usa el formato de Honduras", () => {
  assert.equal(M.formatoNumero(90), "90");
  assert.equal(M.formatoNumero(1234.5), "1,234.5");
});

// ---------------------------------------------------------------- valores de línea

test("totalRecibido y valorRecibidoHNL", () => {
  const oc = ocLlantas();
  assert.equal(M.totalRecibido(oc.lineas[0]), 100);
  assert.equal(M.totalRecibido({ id: "x", cantidad: 5 }), 0);
  assert.equal(M.valorRecibidoHNL(oc, oc.lineas[0]), 270405);
  const parcial = ocLlantas([{ proyecto: "P1", cantidad: 30 }, { proyecto: "P2", cantidad: 30 }]);
  assert.equal(M.valorRecibidoHNL(parcial, parcial.lineas[0]), 162243);
});

// ---------------------------------------------------------------- reparto de la OC

test("errorRepartoOC acepta repartos correctos", () => {
  assert.equal(M.errorRepartoOC(ocLlantas().lineas[0], "bienes"), null);
  assert.equal(M.errorRepartoOC(ocServicio().lineas[0], "servicio"), null);
});

test("errorRepartoOC de bienes devuelve los textos exactos", () => {
  const base = ocLlantas().lineas[0];
  assert.equal(M.errorRepartoOC({ ...base, reparto: [] }, "bienes"), "Asigna al menos un proyecto.");
  assert.equal(
    M.errorRepartoOC({ ...base, reparto: [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P1", cantidad: 50 }] }, "bienes"),
    "Un proyecto aparece dos veces en el reparto.",
  );
  assert.equal(
    M.errorRepartoOC({ ...base, reparto: [{ proyecto: "P1", cantidad: 100 }, { proyecto: "P2", cantidad: 0 }] }, "bienes"),
    "Cada proyecto debe tener una cantidad mayor que cero.",
  );
  assert.equal(
    M.errorRepartoOC({ ...base, reparto: [{ proyecto: "P1", cantidad: 50 }, { proyecto: "P2", cantidad: 40 }] }, "bienes"),
    "El reparto suma 90 y la línea pide 100. Deben coincidir.",
  );
});

test("errorRepartoOC de servicio devuelve los textos exactos", () => {
  const base = ocServicio().lineas[0];
  assert.equal(
    M.errorRepartoOC({ ...base, reparto: [{ proyecto: "P1", porcentaje: 50 }, { proyecto: "P2", porcentaje: 40 }] }, "servicio"),
    "Los porcentajes suman 90 % y deben sumar 100 %.",
  );
  assert.equal(
    M.errorRepartoOC({ ...base, reparto: [{ proyecto: "P1", porcentaje: 100 }, { proyecto: "P2", porcentaje: -5 }] }, "servicio"),
    "Cada proyecto debe tener un porcentaje mayor que cero.",
  );
  assert.equal(M.errorRepartoOC({ ...base, reparto: [] }, "servicio"), "Asigna al menos un proyecto.");
});

// ---------------------------------------------------------------- recepción

test("errorRecepcion valida negativos, duplicados y exceso", () => {
  const base = ocLlantas().lineas[0];
  assert.equal(M.errorRecepcion(base), null);
  assert.equal(
    M.errorRecepcion({ ...base, recepcion: [{ proyecto: "P1", cantidad: 60 }, { proyecto: "P2", cantidad: 0 }] }),
    null,
  );
  assert.equal(
    M.errorRecepcion({ ...base, recepcion: [{ proyecto: "P1", cantidad: -1 }] }),
    "La cantidad recibida no puede ser negativa.",
  );
  assert.equal(
    M.errorRecepcion({ ...base, recepcion: [{ proyecto: "P1", cantidad: 10 }, { proyecto: "P1", cantidad: 10 }] }),
    "Un proyecto aparece dos veces en el reparto.",
  );
  assert.equal(
    M.errorRecepcion({ ...base, recepcion: [{ proyecto: "P1", cantidad: 70 }, { proyecto: "P2", cantidad: 40 }] }),
    "Se recibieron 110 y la OC solo pide 100.",
  );
});

// ---------------------------------------------------------------- elegibilidad

test("motivoNoElegible aplica las reglas de la reunión en orden", () => {
  assert.equal(M.motivoNoElegible(ocLlantas()), null);
  assert.equal(M.motivoNoElegible(ocServicio()), "Los servicios no se nacionalizan: se reparten por porcentaje.");
  assert.equal(M.motivoNoElegible({ ...ocLlantas(), internacional: false }), "Solo se nacionalizan compras internacionales.");
  assert.equal(M.motivoNoElegible({ ...ocLlantas(), bodegaVirtual: false }), "La OC debe usar bodega virtual.");
  assert.equal(
    M.motivoNoElegible(ocLlantas([{ proyecto: "P1", cantidad: 0 }, { proyecto: "P2", cantidad: 0 }])),
    "Registra la recepción antes de nacionalizar.",
  );
});

// ---------------------------------------------------------------- nacionalización

test("nacionalización del ejemplo del Excel cuadra al centavo", () => {
  const r = plano(M.calcularNacionalizacion({ ocs: [ocLlantas(), ocBaterias()], cargos: cargosExcel() }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.errores, []);
  assert.deepEqual(r.totales, { baseHNL: 811215, cargos: 65000, costoTotal: 876215 });

  const [llantas, baterias] = r.lineas;
  assert.equal(llantas.ocId, "OC-001");
  assert.equal(llantas.lineaId, "OC-001-1");
  assert.equal(llantas.articulo, "Llantas");
  assert.equal(llantas.recibido, 100);
  assert.equal(llantas.baseHNL, 270405);
  assert.ok(Math.abs(llantas.costoUnitarioPrevio - 2704.05) < 1e-9);
  assert.deepEqual(llantas.cargos, [
    { cargoId: "C1", etiqueta: "Agente aduanero", monto: 16666.67 },
    { cargoId: "C2", etiqueta: "Fletes internos", monto: 5000 },
  ]);
  assert.equal(llantas.cargoTotal, 21666.67);
  assert.equal(llantas.costoTotal, 292071.67);
  assert.ok(Math.abs(llantas.costoUnitario - 2920.7167) < 1e-9);
  assert.deepEqual(llantas.porProyecto, [
    { proyecto: "P1", cantidad: 50, costo: 146035.84 },
    { proyecto: "P2", cantidad: 50, costo: 146035.83 },
  ]);

  assert.equal(baterias.baseHNL, 540810);
  assert.deepEqual(baterias.cargos.map(c => c.monto), [33333.33, 10000]);
  assert.equal(baterias.cargoTotal, 43333.33);
  assert.equal(baterias.costoTotal, 584143.33);
  assert.ok(Math.abs(baterias.costoUnitario - 5841.4333) < 1e-9);
  assert.deepEqual(baterias.porProyecto.map(p => p.costo), [292071.67, 292071.66]);

  assert.deepEqual(r.porProyecto, [
    { proyecto: "P1", costo: 438107.51 },
    { proyecto: "P2", costo: 438107.49 },
  ]);
});

test("nacionalización con recepción parcial usa solo lo recibido", () => {
  const r = plano(M.calcularNacionalizacion({
    ocs: [ocLlantas([{ proyecto: "P1", cantidad: 30 }, { proyecto: "P2", cantidad: 30 }]), ocBaterias()],
    cargos: cargosExcel(),
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.totales, { baseHNL: 703053, cargos: 65000, costoTotal: 768053 });
  assert.deepEqual(r.lineas[0].cargos.map(c => c.monto), [11538.46, 3461.54]);
  assert.equal(r.lineas[0].recibido, 60);
  assert.equal(r.lineas[0].costoTotal, 177243);
  assert.ok(Math.abs(r.lineas[0].costoUnitario - 2954.05) < 1e-9);
  assert.deepEqual(r.lineas[1].cargos.map(c => c.monto), [38461.54, 11538.46]);
  assert.equal(r.lineas[1].costoTotal, 590810);
});

test("un cargo dirigido a una sola OC y tres proyectos", () => {
  const r = plano(M.calcularNacionalizacion({
    ocs: [
      ocLlantas(),
      ocBaterias([{ proyecto: "P1", cantidad: 40 }, { proyecto: "P2", cantidad: 30 }, { proyecto: "P3", cantidad: 30 }]),
    ],
    cargos: [...cargosExcel(), { id: "C3", etiqueta: "Almacenaje", monto: 3000, aplicaA: "OC-002" }],
  }));
  assert.equal(r.ok, true);
  assert.equal(r.lineas[0].cargos.length, 2, "Almacenaje no aplica a OC-001");
  assert.equal(r.lineas[0].costoTotal, 292071.67);
  assert.deepEqual(r.lineas[1].cargos.map(c => c.etiqueta), ["Agente aduanero", "Fletes internos", "Almacenaje"]);
  assert.equal(r.lineas[1].costoTotal, 587143.33);
  assert.deepEqual(r.lineas[1].porProyecto, [
    { proyecto: "P1", cantidad: 40, costo: 234857.33 },
    { proyecto: "P2", cantidad: 30, costo: 176143 },
    { proyecto: "P3", cantidad: 30, costo: 176143 },
  ]);
  assert.deepEqual(r.totales, { baseHNL: 811215, cargos: 68000, costoTotal: 879215 });
  assert.deepEqual(r.porProyecto.map(p => p.proyecto), ["P1", "P2", "P3"]);
  const sumaCentavos = r.porProyecto.reduce((a, p) => a + Math.round(p.costo * 100), 0);
  assert.equal(sumaCentavos, 87921500);
});

test("líneas con recepción en cero no participan ni reciben cargos", () => {
  const oc = ocBaterias();
  oc.lineas.push({
    id: "OC-002-2", articulo: "Cables", cantidad: 10, precioUnitario: 5,
    reparto: [{ proyecto: "P1", cantidad: 10 }], recepcion: [{ proyecto: "P1", cantidad: 0 }],
  });
  const r = plano(M.calcularNacionalizacion({ ocs: [ocLlantas(), oc], cargos: cargosExcel() }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.lineas.map(l => l.lineaId), ["OC-001-1", "OC-002-1"]);
  assert.equal(r.totales.costoTotal, 876215);
});

test("porProyecto de la línea omite proyectos con cantidad cero", () => {
  const r = plano(M.calcularNacionalizacion({
    ocs: [ocLlantas([{ proyecto: "P1", cantidad: 100 }, { proyecto: "P2", cantidad: 0 }])],
    cargos: [{ id: "C1", etiqueta: "Agente aduanero", monto: 1000, aplicaA: "todas" }],
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.lineas[0].porProyecto, [{ proyecto: "P1", cantidad: 100, costo: 271405 }]);
});

test("una OC en lempiras usa tasa 1", () => {
  const oc = { ...ocLlantas(), id: "OC-010", moneda: "HNL", tasaCambio: 1 };
  oc.lineas = [{ ...oc.lineas[0], id: "OC-010-1", precioUnitario: 2500 }];
  const r = plano(M.calcularNacionalizacion({ ocs: [oc], cargos: [] }));
  assert.equal(r.ok, true);
  assert.equal(r.lineas[0].baseHNL, 250000);
  assert.deepEqual(r.lineas[0].cargos, []);
  assert.equal(r.lineas[0].cargoTotal, 0);
  assert.equal(r.totales.costoTotal, 250000);
});

test("nacionalización vacía o con OC no elegibles devuelve errores exactos", () => {
  const vacia = plano(M.calcularNacionalizacion({ ocs: [], cargos: [] }));
  assert.deepEqual(vacia, {
    ok: false,
    errores: ["Agrega al menos una OC a la nacionalización."],
    lineas: [],
    totales: { baseHNL: 0, cargos: 0, costoTotal: 0 },
    porProyecto: [],
  });

  const r = plano(M.calcularNacionalizacion({
    ocs: [ocLlantas(), { ...ocBaterias(), id: "OC-009", internacional: false }, ocServicio()],
    cargos: cargosExcel(),
  }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.errores, [
    "OC-009: Solo se nacionalizan compras internacionales.",
    "OC-003: Los servicios no se nacionalizan: se reparten por porcentaje.",
  ]);
  assert.deepEqual(r.lineas, []);
});

test("errores de recepción dentro de la nacionalización llevan el id de la línea", () => {
  const r = plano(M.calcularNacionalizacion({
    ocs: [ocLlantas([{ proyecto: "P1", cantidad: 80 }, { proyecto: "P2", cantidad: 30 }])],
    cargos: [],
  }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.errores, ["OC-001-1: Se recibieron 110 y la OC solo pide 100."]);
});

test("errores de cargos con textos exactos y en orden", () => {
  const r = plano(M.calcularNacionalizacion({
    ocs: [ocLlantas(), ocBaterias()],
    cargos: [
      { id: "C1", etiqueta: "   ", monto: -5, aplicaA: "todas" },
      { id: "C2", etiqueta: "Fletes internos", monto: 0, aplicaA: "todas" },
      { id: "C3", etiqueta: "Seguro", monto: 100, aplicaA: "OC-777" },
    ],
  }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.errores, [
    "Elige una etiqueta para cada cargo.",
    "El cargo «Fletes internos» debe tener un monto mayor que cero.",
    "El cargo «Seguro» apunta a OC-777, que no está en esta nacionalización.",
  ]);
});

test("un cargo sin base para repartir da error exacto", () => {
  const oc = ocLlantas();
  oc.lineas[0].precioUnitario = 0;
  const r = plano(M.calcularNacionalizacion({
    ocs: [oc],
    cargos: [{ id: "C1", etiqueta: "Agente aduanero", monto: 500, aplicaA: "todas" }],
  }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.errores, ["El cargo «Agente aduanero» no tiene mercancía recibida sobre la cual repartirse."]);
});

test("calcularNacionalizacion no modifica las entradas", () => {
  const entrada = { ocs: [ocLlantas(), ocBaterias()], cargos: cargosExcel() };
  const copia = JSON.stringify(entrada);
  M.calcularNacionalizacion(entrada);
  assert.equal(JSON.stringify(entrada), copia);
});

// ---------------------------------------------------------------- servicios y traslados

test("repartirPorcentaje reparte servicios con suma exacta", () => {
  assert.deepEqual(plano(M.repartirPorcentaje(40000, ocServicio().lineas[0].reparto)), [
    { proyecto: "P1", porcentaje: 50, monto: 20000 },
    { proyecto: "P2", porcentaje: 50, monto: 20000 },
  ]);
  assert.deepEqual(
    plano(M.repartirPorcentaje(100, [
      { proyecto: "P1", porcentaje: 33.33 }, { proyecto: "P2", porcentaje: 33.33 }, { proyecto: "P3", porcentaje: 33.34 },
    ])).map(p => p.monto),
    [33.33, 33.33, 33.34],
  );
});

test("calcularTraslado usa el último costo y valida", () => {
  const costoUnitario = 292071.67 / 100;
  assert.deepEqual(
    plano(M.calcularTraslado({ costoUnitario, disponible: 50, cantidad: 10, origen: "P1", destino: "P3" })),
    { ok: true, costo: 29207.17 },
  );
  assert.deepEqual(
    plano(M.calcularTraslado({ costoUnitario, disponible: 50, cantidad: 60, origen: "P1", destino: "P3" })),
    { ok: false, error: "No puedes trasladar más de 50 unidades disponibles en P1." },
  );
  assert.deepEqual(
    plano(M.calcularTraslado({ costoUnitario, disponible: 50, cantidad: 0, origen: "P1", destino: "P3" })),
    { ok: false, error: "La cantidad a trasladar debe ser mayor que cero." },
  );
  assert.deepEqual(
    plano(M.calcularTraslado({ costoUnitario, disponible: 50, cantidad: 5, origen: "P1", destino: "P1" })),
    { ok: false, error: "El proyecto destino debe ser distinto del origen." },
  );
});
