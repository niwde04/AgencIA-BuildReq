export type ForeignCostLine = {
  lineId: number;
  orderId: number;
  unitPrice: string;
  exchangeRate: string;
  allocations: { projectId: number; quantity: string }[];
};

export type ForeignCostCharge = { amountHnl: string; orderId?: number | null };

const zero = BigInt(0);
const one = BigInt(1);
const hundred = BigInt(100);
const scale = (places: number) => BigInt("1" + "0".repeat(places));

function units(input: string, places: number): bigint {
  const match = /^(\d{1,22})(?:\.(\d{1,16}))?$/.exec(input);
  if (!match || /[1-9]/.test((match[2] ?? "").slice(places))) {
    throw new Error(
      "Importe o cantidad decimal inválida para nacionalización."
    );
  }
  return BigInt(
    match[1] + (match[2] ?? "").slice(0, places).padEnd(places, "0")
  );
}

function formatted(value: bigint, places: number) {
  const digits = value.toString().padStart(places + 1, "0");
  return digits.slice(0, -places) + "." + digits.slice(-places);
}

function rounded(numerator: bigint, denominator: bigint) {
  return (numerator + denominator / BigInt(2)) / denominator;
}

function allocate(total: bigint, weights: bigint[]) {
  const sum = weights.reduce((a, b) => a + b, zero);
  if (sum === zero && total > zero)
    throw new Error("No hay base para repartir el cargo.");
  if (total === zero) return weights.map(() => zero);
  const shares = weights.map(weight => (total * weight) / sum);
  const remainders = weights.map((weight, i) => ({
    i,
    rest: (total * weight) % sum,
  }));
  remainders.sort((a, b) =>
    a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1
  );
  const residual = Number(total - shares.reduce((a, b) => a + b, zero));
  for (let i = 0; i < residual; i++) shares[remainders[i].i] += one;
  return shares;
}

export type ConsumptionMode = "quantity" | "percentage";
export type ConsumptionValue = { projectId: number; value: string };
export type ConsumptionDistribution = {
  mode: ConsumptionMode;
  allocations: (ConsumptionValue & { totalHnl: string })[];
};

/** Assigns the accounting cost to the consuming projects without moving stock. */
export function calculateConsumptionDistribution(
  totalHnl: string,
  quantity: string,
  mode: ConsumptionMode,
  allocations: ConsumptionValue[]
): ConsumptionDistribution {
  const parts = [...allocations].sort((a, b) => a.projectId - b.projectId);
  if (!parts.length)
    throw new Error("Agregue al menos un proyecto a la línea.");
  const weights = parts.map((part, index) => {
    if (part.projectId === parts[index - 1]?.projectId)
      throw new Error("Un proyecto se repite en la misma línea.");
    const weight = units(part.value, 4);
    if (weight <= zero)
      throw new Error("La cantidad o el porcentaje debe ser mayor que cero.");
    return weight;
  });
  const expected =
    mode === "percentage" ? hundred * scale(4) : units(quantity, 4);
  if (weights.reduce((sum, value) => sum + value, zero) !== expected)
    throw new Error(
      mode === "percentage"
        ? "Los porcentajes del consumo deben sumar 100 % por línea."
        : "El reparto por consumo debe sumar la cantidad recibida de la línea."
    );
  const amounts = allocate(units(totalHnl, 2), weights);
  return {
    mode,
    allocations: parts.map((part, i) => ({
      projectId: part.projectId,
      value: formatted(weights[i], 4),
      totalHnl: formatted(amounts[i], 2),
    })),
  };
}

/** Prices and rates use eight decimal places. Allocate each document separately
 * and resolve ties by receipt-line and project ID so a retry is deterministic. */
export function calculateForeignPurchaseCost(
  lines: ForeignCostLine[],
  charges: ForeignCostCharge[]
) {
  if (!lines.length)
    throw new Error("Seleccione líneas recibidas para nacionalizar.");
  const lineIds = new Set<number>();
  const prepared = [...lines]
    .sort((a, b) => a.lineId - b.lineId)
    .map(line => {
      if (lineIds.has(line.lineId))
        throw new Error("Línea de recepción duplicada.");
      lineIds.add(line.lineId);
      const projectIds = new Set<number>();
      const allocations = [...line.allocations]
        .sort((a, b) => a.projectId - b.projectId)
        .map(part => {
          if (projectIds.has(part.projectId))
            throw new Error("Proyecto duplicado en la línea recibida.");
          projectIds.add(part.projectId);
          const qty = units(part.quantity, 4);
          if (qty <= zero)
            throw new Error("La cantidad recibida debe ser positiva.");
          return { projectId: part.projectId, qty };
        });
      const qty = allocations.reduce((sum, part) => sum + part.qty, zero);
      const rate = units(line.exchangeRate, 8);
      if (!qty || !rate)
        throw new Error(
          "Se requiere cantidad recibida y tasa de cambio positiva."
        );
      const base = rounded(
        qty * units(line.unitPrice, 8) * rate * hundred,
        scale(20)
      );
      return { line, allocations, qty, base, charges: zero };
    });
  for (const charge of charges) {
    const eligible = prepared.filter(
      p => charge.orderId == null || p.line.orderId === charge.orderId
    );
    if (!eligible.length)
      throw new Error("El cargo corresponde a una orden fuera del embarque.");
    const shares = allocate(
      units(charge.amountHnl, 2),
      eligible.map(p => p.base)
    );
    eligible.forEach((p, idx) => {
      p.charges += shares[idx];
    });
  }
  const base = prepared.reduce((sum, p) => sum + p.base, zero);
  const fees = prepared.reduce((sum, p) => sum + p.charges, zero);
  return {
    baseHnl: formatted(base, 2),
    chargesHnl: formatted(fees, 2),
    totalHnl: formatted(base + fees, 2),
    lines: prepared.map(({ line, allocations, qty, base, charges }) => {
      const total = base + charges;
      const projectTotals = allocate(
        total,
        allocations.map(p => p.qty)
      );
      return {
        lineId: line.lineId,
        orderId: line.orderId,
        quantity: formatted(qty, 4),
        baseHnl: formatted(base, 2),
        chargesHnl: formatted(charges, 2),
        totalHnl: formatted(total, 2),
        unitCostHnl: formatted(rounded(total * scale(10), qty), 8),
        allocations: allocations.map((part, idx) => ({
          projectId: part.projectId,
          quantity: formatted(part.qty, 4),
          totalHnl: formatted(projectTotals[idx], 2),
        })),
      };
    }),
  };
}
