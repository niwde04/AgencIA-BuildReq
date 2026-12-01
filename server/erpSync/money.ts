const ZERO = BigInt(0);
const HUNDRED = BigInt(100);
const SCALE = BigInt(10000);

/** Convierte un decimal de hasta cuatro cifras a diezmilésimos exactos. */
export function toTenThousandths(value: string): bigint {
  const decimal = value.trim();
  if (!/^-?\d+(?:\.\d{1,4})?$/.test(decimal)) {
    throw new Error(`Monto inválido: ${value}`);
  }
  const negative = decimal.startsWith("-");
  const [whole, fraction = ""] = (negative ? decimal.slice(1) : decimal).split(".");
  const magnitude = BigInt(whole) * SCALE + BigInt(fraction.padEnd(4, "0"));
  return negative ? -magnitude : magnitude;
}

/** Redondea a centavos, con las mitades lejos de cero. */
export function formatCents(tenThousandths: bigint): string {
  const magnitude = tenThousandths < ZERO ? -tenThousandths : tenThousandths;
  const cents = (magnitude + BigInt(50)) / HUNDRED;
  const sign = tenThousandths < ZERO && cents !== ZERO ? "-" : "";
  return `${sign}${cents / HUNDRED}.${(cents % HUNDRED).toString().padStart(2, "0")}`;
}

/** Normaliza un porcentaje sin perder precisión ni conservar ceros sobrantes. */
export function normalizePercentage(value: string): string {
  const amount = toTenThousandths(value);
  const magnitude = amount < ZERO ? -amount : amount;
  const fraction = (magnitude % SCALE).toString().padStart(4, "0").replace(/0+$/, "");
  return `${amount < ZERO ? "-" : ""}${magnitude / SCALE}${fraction ? `.${fraction}` : ""}`;
}
