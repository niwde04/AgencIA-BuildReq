// Pruebas estructurales de las pantallas de la maqueta (encargo 02).
// El comportamiento visible se verifica usando la maqueta en el navegador.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";

const aqui = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(aqui, "..", "compra-extranjera-simple.html"), "utf8");

// Huella del motor verificado en el encargo 01 (sin cambios de fin de línea ni espacios de borde).
const HUELLA_MOTOR = "d1212ac6da86b869bca0cfa20ca2d4dc3525c9fd5e2f26863f7a647e0c4c1eca";

test("el motor sigue intacto", () => {
  const bloques = [...html.matchAll(/<script id="motor-compra-extranjera">([\s\S]*?)<\/script>/g)];
  assert.equal(bloques.length, 1);
  const motor = bloques[0][1].replace(/\r\n/g, "\n").trim();
  assert.equal(createHash("sha256").update(motor).digest("hex"), HUELLA_MOTOR, "No se debe modificar el motor");
});

test("la interfaz va en su propio script después del motor", () => {
  const posMotor = html.indexOf('<script id="motor-compra-extranjera">');
  const posUi = html.indexOf('<script id="ui-compra-extranjera">');
  assert.ok(posUi > posMotor, 'Falta <script id="ui-compra-extranjera"> después del motor');
});

test("no carga recursos externos", () => {
  assert.doesNotMatch(html, /(src|href)\s*=\s*["']\s*(https?:)?\/\//i, "Sin recursos externos");
  assert.doesNotMatch(html, /@import/i);
  assert.doesNotMatch(html, /\bfetch\s*\(/);
  assert.doesNotMatch(html, /<script[^>]+type=["']module["']/i);
});

test("contiene los identificadores pedidos", () => {
  for (const id of [
    "btn-etiquetas", "btn-restablecer", "resumen", "res-factura", "res-cargos", "res-costo", "res-estado",
    "pasos", "paso-1", "paso-2", "paso-3", "paso-4", "paso-5", "dlg-etiquetas", "btn-enviar-validacion",
    "btn-aprobar", "traslado", "sap-precio-entrega",
  ]) {
    assert.ok(html.includes(id), `Falta el identificador ${id}`);
  }
  assert.ok(html.includes("data-paso"), "Faltan los botones de paso con data-paso");
});

test("ya no muestra el texto provisional", () => {
  assert.ok(!html.includes("Maqueta en construcción."));
});

test("usa los textos clave de la especificación", () => {
  for (const texto of [
    "Enviar a validación de Costos", "Aprobar y enviar a Contabilidad", "Pendiente de contabilizar",
    "En validación de Costos", "Etiquetas de importación", "Restablecer ejemplo",
    "Escribe el nombre de la etiqueta.", "Ya existe una etiqueta con ese nombre.",
    "Cambiaste datos después de enviarla. Vuelve a enviarla a validación.",
    "Las etiquetas no se borran: se desactivan para no perder el historial de cargos.",
  ]) {
    assert.ok(html.includes(texto), `Falta el texto: ${texto}`);
  }
});

test("ronda 3: los servicios muestran su factura repartida por porcentaje", () => {
  assert.ok(html.includes("FS-1045"), "OC-003 debe iniciar con la factura FS-1045");
  assert.ok(html.includes("El servicio se recibe con acta de recepción y su factura se reparte por porcentaje entre los proyectos."));
  assert.ok(html.includes("Reparto de la factura"));
  assert.ok(html.includes("Los servicios mantienen su factura y la reparten por porcentaje entre proyectos."));
  assert.ok(!html.includes("Los servicios no pasan por tránsito"), "El texto anterior debe desaparecer");
});

// Ronda 3: la interfaz llamaba a porcentaje() sin definirla y la página quedaba en blanco.
test("toda función llamada sin punto en la interfaz está definida", () => {
  const ui = html.match(/<script id="ui-compra-extranjera">([\s\S]*?)<\/script>/)[1];
  const definidas = new Set();
  for (const m of ui.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)) definidas.add(m[1]);
  for (const m of ui.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) definidas.add(m[1]);
  for (const m of ui.matchAll(/(?:\(|,)\s*([A-Za-z_$][\w$]*)\s*(?==>|,|\))/g)) definidas.add(m[1]);
  for (const m of ui.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) definidas.add(m[1]);
  const globales = new Set(["Number", "String", "Array", "Object", "Boolean", "Math", "Intl", "Set", "Map", "Event", "if", "for", "while", "switch", "catch", "return", "typeof", "function"]);
  // Llamada real: el paréntesis va pegado al nombre; se ignoran métodos (.x(), selectores CSS (:not() y textos con espacio antes del paréntesis.
  const llamadas = new Set([...ui.matchAll(/(?<![.\w$:-])([A-Za-z_$][\w$]*)\(/g)].map(m => m[1]));
  const faltan = [...llamadas].filter(n => !definidas.has(n) && !globales.has(n));
  assert.deepEqual(faltan, [], `Funciones llamadas sin definir: ${faltan.join(", ")}`);
});
