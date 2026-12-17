// Encargo 03: retirar la revisión de consumo por factura (docs/encargos/03-retirar-revision-por-factura.md).
// El cierre mensual de bodega virtual reemplaza esa revisión. Estas pruebas leen los archivos del repo:
// lo que cambia es qué se borra y qué ya no se enlaza. El comportamiento en la base lo verifica
// scripts/test-virtual-invoice-consumption-db.ts.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const MIGRATION = "drizzle/20261217000300_retire_virtual_invoice_review.sql";

describe("migración que retira la revisión por factura", () => {
  it("quita los tres triggers de la revisión", () => {
    const sql = read(MIGRATION);
    expect(sql).toMatch(/DROP TRIGGER IF EXISTS buildreq_virtual_cost_invoice_gate ON public\.invoices/i);
    expect(sql).toMatch(/DROP TRIGGER IF EXISTS buildreq_virtual_cost_header_changed ON public\.invoices/i);
    expect(sql).toMatch(/DROP TRIGGER IF EXISTS buildreq_virtual_cost_line_changed ON public\."invoiceItems"/i);
  });

  it("quita sus funciones", () => {
    const sql = read(MIGRATION);
    for (const fn of [
      "buildreq_virtual_cost_invoice_gate()",
      "buildreq_virtual_cost_header_changed()",
      "buildreq_virtual_cost_line_changed()",
      "buildreq_virtual_cost_basis_changed(integer)",
    ])
      expect(sql).toContain(`DROP FUNCTION IF EXISTS public.${fn}`);
  });

  it("conserva el historial y los controles de la nacionalización", () => {
    const sql = read(MIGRATION);
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/buildreq_foreign_service_split|buildreq_foreign_invoice_cost_gate/);
    expect(sql).toMatch(/BEGIN;[\s\S]*pg_advisory_xact_lock[\s\S]*COMMIT;/);
  });

  it("se aplica con las demás migraciones de compras extranjeras", () => {
    expect(read("scripts/migrate-foreign-purchases.ts")).toContain(
      "20261217000300_retire_virtual_invoice_review.sql"
    );
  });
});

describe("servidor sin la revisión por factura", () => {
  it("ya no existen el módulo ni el router", () => {
    expect(existsSync(path.join(root, "server/virtualInvoiceConsumption.ts"))).toBe(false);
    expect(existsSync(path.join(root, "server/routers/virtualConsumption.ts"))).toBe(false);
    expect(read("server/routers.ts")).not.toMatch(/virtualConsumption/);
  });

  it("Contabilidad ya no recibe el aviso de la revisión retirada", () => {
    const gate = read("server/foreignInvoiceGate.ts");
    expect(gate).not.toContain("El superadmin debe aprobar el consumo por proyecto");
  });

  it("el piloto de SAP mantiene su alcance con los servicios repartidos", () => {
    const pilot = read("server/erpSync/foreignPilot.ts");
    expect(pilot).toContain("foreignServiceAllocations");
  });
});

describe("pantallas sin la revisión por factura", () => {
  it("ya no existe la pantalla de la revisión", () => {
    expect(
      existsSync(path.join(root, "client/src/components/foreign-purchases/VirtualInvoiceReview.tsx"))
    ).toBe(false);
  });

  it("ninguna pantalla enlaza la revisión", () => {
    for (const file of [
      "client/src/pages/ComprasExtranjeras.tsx",
      "client/src/pages/Facturas.tsx",
      "client/src/components/foreign-purchases/Order.tsx",
    ]) {
      const source = read(file);
      expect(source, file).not.toMatch(
        /virtualConsumption|VirtualInvoiceReview|VirtualConsumptionQueue|InvoiceConsumptionLink|facturaConsumo|consumo=1/
      );
    }
    expect(read("client/src/pages/ComprasExtranjeras.tsx")).not.toContain("Consumo por proyecto");
  });

  it("la orden explica dónde se ajusta el costo de los servicios", () => {
    expect(read("client/src/components/foreign-purchases/Order.tsx")).toContain(
      "El costo por proyecto se ajusta al cierre del mes en Cierre de bodega virtual."
    );
  });

  it("el estado del embarque se nombra igual en toda la app", () => {
    const common = read("client/src/components/foreign-purchases/common.tsx");
    expect(common).toContain('draft: "Borrador"');
    expect(common).toContain('review: "En revisión (anterior)"');
    expect(common).toContain('approved: "Enviado a Contabilidad"');
    expect(common).toContain('posted: "Contabilizado"');
    expect(common).not.toContain("En revisión de Costos");
    expect(common).not.toContain('"Aprobada"');
  });

  it("el editor de consumo se conserva para el cierre de mes", () => {
    expect(
      existsSync(path.join(root, "client/src/components/foreign-purchases/ConsumptionEditor.tsx"))
    ).toBe(true);
  });
});
