import { createHash } from "node:crypto";

/** JSON canónico: claves de objetos ordenadas recursivamente, arreglos en su orden, sin espacios. */
export function canonicalJson(value: unknown): string {
  // Normalizar primero conserva las reglas JSON para undefined, toJSON y arreglos.
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("El contenido no se puede representar como JSON.");

  function serialize(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(serialize).join(",")}]`;
    if (value !== null && typeof value === "object") {
      const object = value as Record<string, unknown>;
      return `{${Object.keys(object).sort()
        .map(key => `${JSON.stringify(key)}:${serialize(object[key])}`).join(",")}}`;
    }
    return JSON.stringify(value)!;
  }

  return serialize(JSON.parse(json));
}

/** sha256 en hexadecimal de canonicalJson(value). */
export function payloadHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
