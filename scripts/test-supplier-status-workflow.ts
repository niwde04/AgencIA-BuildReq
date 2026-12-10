import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as XLSX from "xlsx";
import { purchaseOrders, suppliers, users } from "../drizzle/schema";
import type { TrpcContext } from "../server/_core/context";
import {
  router,
  transactionalProcurementProcedure,
} from "../server/_core/trpc";
import * as db from "../server/db";
import { suppliersRouter } from "../server/routers/suppliers";

function supplierWorkbook() {
  const book = XLSX.utils.book_new();
  const rows = [
    [
      "CODIGO",
      "NOMBRE PROVEEDOR",
      "RTN",
      "Residencia_Fiscal",
      "Pagos_A_Cuenta..?",
      "Cia_Relacionada",
      "Dirección",
      "Teléfono",
      "Rubro",
      "Retención 12%",
      "E-Mail",
    ],
    [
      "PROV-000701",
      "Nombre actualizado",
      "08011999000701",
      "Local",
      "NO",
      "NO",
      "",
      "",
      "",
      "NO",
      "",
    ],
  ];
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet(rows),
    "PROVEEDORES"
  );
  return {
    fileName: "proveedores.xlsx",
    fileBase64: XLSX.write(book, { bookType: "xlsx", type: "base64" }),
  };
}

// Run from test-inactive-supplier-documents-db with a freshly created local database.
export async function exerciseSupplierStatusWorkflow() {
  const database = await db.getDb();
  assert.ok(database);
  try {
    const [operator] = await database
      .select()
      .from(users)
      .where(eq(users.id, 1));
    const ctx: TrpcContext = {
      user: {
        ...operator,
        role: "user",
        buildreqRole: "administracion_central",
      },
      req: { headers: {} } as TrpcContext["req"],
      res: {} as TrpcContext["res"],
    };
    const central = suppliersRouter.createCaller(ctx);
    await database.insert(suppliers).values([
      {
        id: 701,
        supplierCode: "PROV-000701",
        name: "Ejemplo",
        rtn: "08011999000701",
      },
      { id: 702, supplierCode: "PROV-000702", name: "Segundo proveedor" },
    ]);
    const options = () =>
      db.listSupplierOptions({ search: "PROV-000701", limit: 20 });
    assert.deepEqual(
      (await options()).map(row => row.id),
      [701]
    );
    const blocked = await central.setActive({ id: 701, isActive: false });
    assert.equal(blocked.updatedById, operator.id);
    assert.equal(blocked.isActive, false);
    assert.deepEqual(await options(), []);
    const inactive = await central.list({
      search: "PROV-000701",
      isActive: false,
    });
    assert.deepEqual(
      inactive.items.map(row => row.id),
      [701]
    );
    assert.equal(
      (await central.list({ search: "PROV-000701", isActive: true })).total,
      0
    );
    assert.equal((await db.getSupplierById(701))?.isActive, false);

    const imported = await central.importExcel(supplierWorkbook());
    assert.equal(imported.updated, 1);
    const afterImport = await db.getSupplierById(701);
    assert.equal(afterImport?.name, "Nombre actualizado");
    assert.equal(afterImport.isActive, false);
    assert.deepEqual(await options(), []);

    // Both rows use the database returned by the actual tRPC transaction middleware.
    const batch = router({
      submit: transactionalProcurementProcedure.mutation(async () => {
        const tx = await db.getDb();
        assert.ok(tx);
        for (const supplierId of [702, 701]) {
          await tx.insert(purchaseOrders).values({
            id: supplierId,
            orderNumber: "OC-ESTADO-" + supplierId,
            projectId: 1,
            supplierId,
            createdById: operator.id,
          });
        }
      }),
    }).createCaller(ctx);
    await assert.rejects(batch.submit(), {
      code: "PRECONDITION_FAILED",
      message:
        "El proveedor está deshabilitado. Seleccione un proveedor activo.",
    });
    const orderIds = () =>
      database
        .select({ id: purchaseOrders.id })
        .from(purchaseOrders)
        .where(inArray(purchaseOrders.id, [701, 702]))
        .orderBy(purchaseOrders.id);
    assert.deepEqual(
      await orderIds(),
      [],
      "La selección rechazada también revierte la primera orden."
    );
    await central.setActive({ id: 701, isActive: true });
    assert.deepEqual(
      (await options()).map(row => row.id),
      [701]
    );
    await batch.submit();
    assert.deepEqual(await orderIds(), [{ id: 701 }, { id: 702 }]);
  } finally {
    if (database.$client instanceof Pool) await database.$client.end();
  }
}
