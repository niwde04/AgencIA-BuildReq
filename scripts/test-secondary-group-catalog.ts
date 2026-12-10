import assert from "node:assert/strict";
import type { Client } from "pg";
import type { TrpcContext } from "../server/_core/context";
import { financialGroupsRouter } from "../server/routers/financialGroups";
import { articlesRouter } from "../server/routers/articles";

// Called only by the isolated PostgreSQL migration test.
export async function exerciseSecondaryGroupCatalog(db: Client) {
  const actor = await db.query(
    'INSERT INTO users ("openId",name) VALUES ($1,$2) RETURNING id',
    ["catalog-integration", "Catálogo de prueba"]
  );
  const context = {
    user: {
      id: actor.rows[0].id,
      role: "admin",
      buildreqRole: "administracion_central",
    },
  } as TrpcContext;
  const groups = financialGroupsRouter.createCaller(context);
  const articles = articlesRouter.createCaller(context);
  const reader = financialGroupsRouter.createCaller({
    ...context,
    user: { ...context.user!, role: "user", buildreqRole: "contable" },
  });
  const n4 = "99000001";
  await db.query(
    `
    INSERT INTO "costMatrixEntries" ("matrixCode","jobCode","jobName",n1,nivel1,n2,nivel2,n3,nivel3,n4,nivel4,"majorGroup","flowId","flowActivity")
    SELECT '001-99-' || n2 || '-999999-' || $1::text, '001','Catálogo','99','Clasificación',n2,n2,'999999','Servicios',$1,'Combustible','Grupo','1','Actividad'
    FROM (VALUES ('9910'),('9911')) AS levels(n2)
  `,
    [n4]
  );
  const source = {
    financialGroupCode: n4,
    financialGroupDescription: "Combustible",
    nivel2: "Obra",
    codN2: "9910",
    isActive: true,
  };
  const target = { ...source, nivel2: "Central", codN2: "9911" };
  await assert.rejects(reader.create(source), /permisos/);
  await assert.rejects(reader.secondaryOptions(), /permisos/);
  const first = await groups.create(source);
  const second = await groups.create(target);
  assert.equal(first.financialGroupCode, n4);
  assert.equal(second.level4Code, n4);
  assert.notEqual(first.financialGroupCode, second.financialGroupCode);
  assert.ok(second.financialGroupCode.length <= 20);
  await assert.rejects(groups.create(target), /Ya existe/);
  await assert.rejects(
    groups.create({ ...target, codN2: "invalid" }),
    /matriz/
  );
  const available = (await groups.secondaryOptions()).filter(
    g => g.level4Code === n4
  );
  assert.deepEqual(
    available.map(g => g.codN2),
    ["9910", "9911"]
  );
  const mapping = {
    ...source,
    secondaryFinancialGroupCode: second.financialGroupCode,
  };
  await assert.rejects(
    groups.update({ ...source, secondaryFinancialGroupCode: n4 }),
    /propio/
  );
  await groups.update(mapping);
  const catalog = await groups.list({ search: n4 });
  assert.equal(catalog.total, 2);
  assert.equal(
    catalog.items.find(group => group.financialGroupCode === n4)?.secondaryN2,
    "9911"
  );
  const editTarget = {
    ...target,
    financialGroupCode: second.financialGroupCode,
  };
  await groups.update({ ...editTarget, secondaryFinancialGroupCode: n4 });
  await assert.rejects(
    groups.update({ ...editTarget, isActive: false }),
    /secundario/
  );
  await assert.rejects(
    groups.remove({ financialGroupCode: second.financialGroupCode }),
    /secundario/
  );

  const article = await db.query(
    'INSERT INTO "sapCatalog" ("itemCode",description,"financialGroupCode") VALUES ($1,$2,$3) RETURNING id',
    ["CAT-PRUEBA", "Corrección de catálogo", n4]
  );
  const applied = async () => {
    const decision = await db.query(
      `select classification, problem from private.classify_purchase_article(2, 'CAT-PRUEBA', false)`
    );
    assert.equal(decision.rows[0].problem, null);
    return decision.rows[0].classification.appliedGroupCode;
  };
  assert.equal(await applied(), second.financialGroupCode);
  await articles.update({
    id: article.rows[0].id,
    financialGroupCode: second.financialGroupCode,
    tipoArticulo: 1,
    isActive: true,
    allowsTaxWithholding: true,
  });
  const result = await articles.list({ search: "CAT-PRUEBA" });
  assert.equal(result.items[0]?.financialGroupCode, second.financialGroupCode);
  assert.equal(result.items[0]?.financialN4, n4);
  assert.equal(result.items[0]?.financialN2, "9911");
  assert.equal(await applied(), first.financialGroupCode);
}
