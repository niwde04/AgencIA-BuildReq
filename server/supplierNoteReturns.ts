import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { noteMoneyString, noteMoneyUnits } from "../shared/financial-notes";
import { buildProjectScopedDocumentNumber, getDb } from "./db";
import {
  assertFinancialNoteAccess,
  noteRows,
  type NoteActor,
} from "./financialNotes";

type Executor = { execute(query: SQL): Promise<any> };
const id = z.number().int().positive();
const itemSelection = z.object({
  receiptItemId: id,
  quantity: z
    .string()
    .trim()
    .regex(/^\d{1,10}(\.\d{1,2})?$/)
    .refine(value => Number(value) > 0),
});
export const noteReturnOptionsInput = z.object({
  noteId: id.optional(),
  invoiceId: id,
});
export const noteReturnRequestInput = z.object({
  noteId: id,
  invoiceId: id,
  existingReturnId: id.optional(),
  items: z.array(itemSelection).min(1).max(200),
  reason: z.string().trim().max(2000).optional(),
  supportAttachmentId: id.optional(),
});
type Selection = z.infer<typeof itemSelection>;
type Request = z.infer<typeof noteReturnRequestInput>;
type Material = {
  receiptItemId: number;
  itemName: string;
  sapItemCode: string | null;
  unit: string | null;
  warehouseId: number | null;
  quantity: string;
  availableQuantity: string;
  subtotal: string;
  taxAmount: string;
  unitPrice: string;
  taxCode: string | null;
};
type Link = {
  id: number;
  noteId: number;
  invoiceId: number;
  returnNumber: string;
  status: string;
  items: Selection[];
  estimatedBase: string;
  estimatedTax: string;
  fiscalBase: string;
  fiscalTax: string;
  reason: string | null;
  supportAttachmentId: number | null;
  needsApproval: boolean;
  approvedAt: Date | null;
};

function bad(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}
async function database() {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");
  return db;
}
async function requireEnabled(tx: Executor) {
  const [settings] = await noteRows(
    tx,
    sql`select enabled from "financialNoteSettings" where id=1`
  );
  if (!settings?.enabled)
    bad("Las nuevas operaciones de notas están deshabilitadas");
}
function normalizeSelection(items: Selection[]) {
  if (new Set(items.map(item => item.receiptItemId)).size !== items.length)
    bad("Seleccione cada renglón de la recepción una sola vez");
  return items
    .map(item => ({
      receiptItemId: item.receiptItemId,
      quantity: noteMoneyString(noteMoneyUnits(item.quantity)).slice(0, -2),
    }))
    .sort((a, b) => a.receiptItemId - b.receiptItemId);
}
function sameSelection(a: Selection[], b: Selection[]) {
  const left = normalizeSelection(a);
  const right = normalizeSelection(b);
  return (
    left.length === right.length &&
    left.every(
      (row, i) =>
        row.receiptItemId === right[i].receiptItemId &&
        row.quantity === right[i].quantity
    )
  );
}
async function context(
  tx: Executor,
  invoiceId: number,
  noteId: number | undefined,
  user: NoteActor,
  write = false
) {
  const [invoice] = await noteRows(
    tx,
    sql`select i.id,i."projectId",i."supplierId",i.currency,i.status,i."receiptId",
    r."sourceType",r.status "receiptStatus",s.name "supplierName",p.code "projectCode"
    from invoices i join receipts r on r.id=i."receiptId" and r."projectId"=i."projectId"
    join suppliers s on s.id=i."supplierId" join projects p on p.id=i."projectId"
    where i.id=${invoiceId} ${write ? sql`for update of i` : sql``}`
  );
  if (!invoice) bad("Factura de origen no encontrada");
  if (!noteId) {
    assertFinancialNoteAccess(
      { projectId: invoice.projectId, status: "borrador" },
      user,
      "prepare"
    );
    return { invoice, note: null };
  }
  const [note] = await noteRows(
    tx,
    sql`select * from "financialNotes" where id=${noteId} and "deletedAt" is null ${write ? sql`for update` : sql``}`
  );
  if (!note) bad("Nota no encontrada");
  assertFinancialNoteAccess(note, user, write ? "prepare" : "view");
  const [allocation] = await noteRows(
    tx,
    sql`select count(*)::int n, min("invoiceId") as invoice,min(amount) as amount
    from "financialNoteInvoices" where "noteId"=${noteId}`
  );
  if (
    note.type !== "credit" ||
    note.projectId !== invoice.projectId ||
    note.supplierId !== invoice.supplierId ||
    note.currency !== invoice.currency ||
    allocation.n !== 1 ||
    allocation.invoice !== invoiceId ||
    noteMoneyUnits(allocation.amount) !== noteMoneyUnits(note.total)
  )
    bad(
      "La nota debe corresponder íntegramente a esta factura, proveedor, proyecto y moneda"
    );
  return { invoice, note };
}
async function getMaterials(
  tx: Executor,
  invoiceId: number,
  ownReturnId?: number
) {
  return noteRows<Material>(
    tx,
    sql`select ii."receiptItemId",ii."itemName",coalesce(ii."currentSapItemCode",ii."originalSapItemCode") "sapItemCode",
    ii.unit,ri."warehouseId",ii.quantity,ii."unitPrice",ii.subtotal,ii."taxAmount",ii."taxCode",
    greatest(ii.quantity - coalesce((
      select sum(x.quantity) from "reverseLogisticsItems" x join "reverseLogistics" r on r.id=x."reverseLogisticId"
      where x."sourceReceiptItemId"=ii."receiptItemId" and r."returnType"='devolucion_proveedor'
        and (r."sapDocumentNumber" is not null or r.status='aprobada' or
          (r.status='pendiente' and exists(select 1 from "supplierNoteReturnLinks" l where l."returnId"=r.id)))
        and r.id<>${ownReturnId ?? 0}
    ),0),0)::numeric(12,2) "availableQuantity"
    from "invoiceItems" ii join "receiptItems" ri on ri.id=ii."receiptItemId"
    join invoices i on i.id=ii."invoiceId" and i."receiptId"=ri."receiptId"
    where ii."invoiceId"=${invoiceId} order by ii.id`
  );
}
async function linkForNote(tx: Executor, noteId: number) {
  const [link] = await noteRows<Link>(
    tx,
    sql`select l.*,r.id,r."returnNumber",r.status,
    (l."estimatedBase"<>l."fiscalBase" or l."estimatedTax"<>l."fiscalTax") as "needsApproval"
    from "supplierNoteReturnLinks" l join "reverseLogistics" r on r.id=l."returnId" where l."noteId"=${noteId}`
  );
  return link ?? null;
}
async function directReturn(tx: Executor, noteId: number) {
  const [link] = await noteRows<Link>(
    tx,
    sql`select n.id "noteId",r.id,r."returnNumber",r.status,n."sourceInvoiceId" "invoiceId",
    x.items,x.base "estimatedBase",x.tax "estimatedTax",n.subtotal "fiscalBase",n."taxAmount" "fiscalTax",
    null::text reason,null::int "supportAttachmentId",null::timestamptz "approvedAt",
    (n.subtotal<>x.base or n."taxAmount"<>x.tax) "needsApproval"
    from "financialNotes" n join "reverseLogistics" r on r.id=n."sourceReturnId"
    join lateral (select jsonb_agg(jsonb_build_object('receiptItemId',ri."sourceReceiptItemId",'quantity',ri.quantity::text) order by ri.id) items,
      sum(round(ii.subtotal*ri.quantity/nullif(ii.quantity,0),4))::numeric(14,4) base,
      sum(round(ii."taxAmount"*ri.quantity/nullif(ii.quantity,0),4))::numeric(14,4) tax
      from "reverseLogisticsItems" ri join "invoiceItems" ii on ii."receiptItemId"=ri."sourceReceiptItemId" and ii."invoiceId"=n."sourceInvoiceId"
      where ri."reverseLogisticId"=r.id) x on x.base is not null
    where n.id=${noteId} and n.origin='supplier_return'`
  );
  return link ?? null;
}
export async function noteReturnOptions(
  input: z.infer<typeof noteReturnOptionsInput>,
  user: NoteActor
) {
  const db = await database();
  const { invoice, note } = await context(
    db,
    input.invoiceId,
    input.noteId,
    user
  );
  const link = note
    ? ((await linkForNote(db, note.id)) ??
      (note.origin === "supplier_return"
        ? await directReturn(db, note.id)
        : null))
    : null;
  const items = await getMaterials(db, input.invoiceId, link?.id);
  const candidates = await noteRows<{
    id: number;
    returnNumber: string;
    items: Selection[];
    status: string;
    ownerId: number | null;
    ownerNumber: string | null;
    sapDocumentNumber: string | null;
    sapDocumentType: string | null;
    processedById: number | null;
    processedAt: Date | null;
    mapped: boolean;
  }>(
    db,
    sql`
    select r.id,r."returnNumber",r.status,r."sapDocumentNumber",r."sapDocumentType",r."processedById",r."processedAt",
      coalesce(n.id,linked.id) "ownerId",coalesce(n."documentNumber",linked."documentNumber") "ownerNumber",
      coalesce(x.mapped,false) mapped,coalesce(x.items,'[]'::jsonb) items
    from "reverseLogistics" r
    left join "financialNotes" n on n."sourceReturnId"=r.id
    left join "supplierNoteReturnLinks" ln on ln."returnId"=r.id
    left join "financialNotes" linked on linked.id=ln."noteId"
    left join lateral (select bool_and(ii.id is not null) mapped,
      jsonb_agg(jsonb_build_object('receiptItemId',row."sourceReceiptItemId",'quantity',row.quantity::text) order by row.id) items
      from "reverseLogisticsItems" row left join "invoiceItems" ii on ii."receiptItemId"=row."sourceReceiptItemId" and ii."invoiceId"=${input.invoiceId}
      where row."reverseLogisticId"=r.id) x on true
    where r."sourceReceiptId"=${invoice.receiptId} and r."sourceProjectId"=${invoice.projectId}
      and r."returnType"='devolucion_proveedor' and r.id<>${link?.id ?? 0}
      and (r.status<>'rechazada' or r."sapDocumentNumber" is not null)
    order by (r."sapDocumentNumber" is not null and r."sapDocumentNumber"=${note?.documentNumber ?? ""}) desc,
      (r.status='pendiente' and n.id is null and linked.id is null) desc,r.id desc limit 100`
  );
  const returns: Array<{
    id: number;
    returnNumber: string;
    items: Selection[];
    confirmed: boolean;
  }> = [];
  const occupiedReturns: Array<{
    id: number;
    returnNumber: string;
    noteId: number | null;
    documentNumber: string | null;
    status: string;
    reason: string;
  }> = [];
  for (const candidate of candidates) {
    const historical = confirmedHistorical(candidate, note?.documentNumber);
    if (
      !candidate.ownerId &&
      candidate.mapped &&
      (historical ||
        (candidate.status === "pendiente" && !candidate.sapDocumentNumber))
    ) {
      returns.push({
        id: candidate.id,
        returnNumber: candidate.returnNumber,
        items: candidate.items,
        confirmed: historical,
      });
      continue;
    }
    const reason = candidate.ownerId
      ? "Esta devolución ya está vinculada a otra nota."
      : candidate.sapDocumentNumber
        ? "La devolución conserva la referencia fiscal o SAP indicada; requiere conciliación antes de reutilizarla."
        : candidate.status === "pendiente"
          ? "Bodega debe identificar los renglones de la recepción."
          : "El estatus histórico por sí solo no acredita la salida de inventario.";
    occupiedReturns.push({
      id: candidate.id,
      returnNumber: candidate.returnNumber,
      noteId: candidate.ownerId,
      documentNumber: candidate.ownerNumber ?? candidate.sapDocumentNumber,
      status: candidate.status,
      reason,
    });
  }
  return {
    items,
    returns,
    occupiedReturns,
    link,
    fiscalBase: String(note?.subtotal ?? "0.0000"),
    fiscalTax: String(note?.taxAmount ?? "0.0000"),
  };
}
function confirmedHistorical(
  source: {
    status: string;
    sapDocumentType: string | null;
    sapDocumentNumber: string | null;
    processedAt: Date | null;
    processedById: number | null;
  },
  documentNumber?: string
) {
  return (
    !!documentNumber &&
    source.status === "aprobada" &&
    source.sapDocumentType === "nota_credito" &&
    source.sapDocumentNumber === documentNumber &&
    !!source.processedAt &&
    !!source.processedById
  );
}
function estimateMaterials(selection: Selection[], materials: Material[]) {
  let base = BigInt(0),
    tax = BigInt(0);
  for (const selected of selection) {
    const row = materials.find(
      item => item.receiptItemId === selected.receiptItemId
    );
    if (!row?.warehouseId)
      bad(
        "El material debe pertenecer a la recepción y tener una bodega de origen"
      );
    const qty = noteMoneyUnits(selected.quantity),
      full = noteMoneyUnits(row.quantity);
    if (
      qty <= BigInt(0) ||
      qty > noteMoneyUnits(row.availableQuantity) ||
      full <= BigInt(0)
    )
      bad("La cantidad supera lo disponible del renglón recibido");
    const proportion = (amount: string) =>
      (noteMoneyUnits(amount) * qty + full / BigInt(2)) / full;
    base += proportion(row.subtotal);
    tax += proportion(row.taxAmount);
  }
  return {
    estimatedBase: noteMoneyString(base),
    estimatedTax: noteMoneyString(tax),
  };
}
async function returnItems(tx: Executor, returnId: number) {
  const rows = await noteRows<Selection>(
    tx,
    sql`select "sourceReceiptItemId" "receiptItemId",quantity
     from "reverseLogisticsItems" where "reverseLogisticId"=${returnId} order by id`
  );
  if (!rows.length || rows.some(row => !row.receiptItemId))
    bad("Bodega debe vincular los renglones de la devolución a su recepción");
  return rows;
}
async function audit(
  tx: Executor,
  noteId: number,
  actorId: number,
  action: string,
  comment: string
) {
  await tx.execute(
    sql`insert into "financialNoteEvents" ("noteId","actorId",action,comment) values (${noteId},${actorId},${action},${comment})`
  );
}
function reconciliationComment(
  returnNumber: string,
  estimatedBase: string,
  estimatedTax: string,
  fiscalBase: string,
  fiscalTax: string,
  reason?: string,
  supportAttachmentId?: number
) {
  const details = [
    `${returnNumber}. Prorrateo base ${estimatedBase}, ISV ${estimatedTax}.`,
    `Documento fiscal base ${fiscalBase}, ISV ${fiscalTax}.`,
  ];
  if (reason) details.push(`Motivo: ${reason}.`);
  if (supportAttachmentId)
    details.push(`Soporte de la nota #${supportAttachmentId}.`);
  return details.join(" ");
}
export async function requestNoteReturn(input: Request, user: NoteActor) {
  const db = await database();
  const items = normalizeSelection(input.items);
  return db.transaction(async tx => {
    await requireEnabled(tx);
    // Stock confirmation locks a selected DEV before the invoice and the note.
    let existingReturn;
    if (input.existingReturnId) {
      [existingReturn] = await noteRows(
        tx,
        sql`select * from "reverseLogistics" where id=${input.existingReturnId} for update`
      );
      if (!existingReturn) bad("Devolución no encontrada");
    }
    const { invoice, note } = await context(
      tx,
      input.invoiceId,
      input.noteId,
      user,
      true
    );
    const linked = await linkForNote(tx, input.noteId);
    if (linked) {
      if (
        (!input.existingReturnId || linked.id === input.existingReturnId) &&
        linked.invoiceId === input.invoiceId &&
        sameSelection(linked.items, items)
      )
        return { id: linked.id, returnNumber: linked.returnNumber };
      bad(
        "La nota ya tiene otra solicitud de devolución. Revise los renglones vinculados"
      );
    }
    if (
      !note ||
      note.origin !== "manual" ||
      !["borrador", "rechazada"].includes(note.status)
    )
      bad(
        "Solo se vinculan notas manuales en borrador o rechazadas. Contabilidad puede devolver la nota en revisión"
      );
    if (
      invoice.status !== "registrada" ||
      invoice.sourceType !== "purchase_order" ||
      invoice.receiptStatus !== "completa"
    )
      bad(
        "Se requiere una factura contabilizada y su recepción de compra completa"
      );
    const [concepts] = await noteRows(
      tx,
      sql`select bool_and(code='NC-C01') ok from "financialNoteLines" where "noteId"=${note.id}`
    );
    if (!concepts?.ok)
      bad("Todos los conceptos de la nota deben ser Devolución de materiales");
    const historical =
      !!existingReturn &&
      confirmedHistorical(existingReturn, note.documentNumber);
    if (
      existingReturn &&
      (existingReturn.sourceProjectId !== invoice.projectId ||
        existingReturn.sourceReceiptId !== invoice.receiptId ||
        existingReturn.returnType !== "devolucion_proveedor" ||
        (!historical &&
          (existingReturn.status !== "pendiente" ||
            existingReturn.sapDocumentNumber)))
    )
      bad(
        `No se puede utilizar ${existingReturn.returnNumber} con ${note.documentNumber}. ${existingReturn.sapDocumentNumber ? "Referencia existente: " + existingReturn.sapDocumentNumber : "Se requiere una devolución pendiente o evidencia de salida correspondiente a la misma nota"}`
      );
    if (existingReturn) {
      const [occupied] = await noteRows(
        tx,
        sql`select "documentNumber" from "financialNotes" where "sourceReturnId"=${existingReturn.id} or id=(select "noteId" from "supplierNoteReturnLinks" where "returnId"=${existingReturn.id}) limit 1`
      );
      if (occupied)
        bad(
          `${existingReturn.returnNumber} ya está vinculada a otra nota: ${occupied.documentNumber}`
        );
      if (!sameSelection(await returnItems(tx, existingReturn.id), items))
        bad("La selección difiere de los renglones de la devolución existente");
    }
    const materials = await getMaterials(
      tx,
      input.invoiceId,
      existingReturn?.id
    );
    if (!historical) {
      const [reference] = await noteRows(
        tx,
        sql`select "returnNumber" from "reverseLogistics" where "sourceReceiptId"=${invoice.receiptId}
        and "sapDocumentNumber"=${note.documentNumber} and "returnType"='devolucion_proveedor' limit 1`
      );
      if (reference)
        bad(
          `Ya existe la referencia ${note.documentNumber} en ${reference.returnNumber}. Revise ese documento antes de solicitar una salida`
        );
    }
    const { estimatedBase, estimatedTax } = estimateMaterials(items, materials);
    const mismatch =
      noteMoneyUnits(estimatedBase) !== noteMoneyUnits(note.subtotal) ||
      noteMoneyUnits(estimatedTax) !== noteMoneyUnits(note.taxAmount);
    await validateDiscrepancy(
      tx,
      note.id,
      mismatch,
      input.reason,
      input.supportAttachmentId
    );
    let source = existingReturn;
    if (!source) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${"supplier-return-number:" + invoice.projectId},0))`
      );
      const previous = await noteRows<{ returnNumber: string }>(
        tx,
        sql`select "returnNumber" from "reverseLogistics"
        where "sourceProjectId"=${invoice.projectId} and "returnNumber" ~ '^DEV-.+-[0-9]{8}$'
        order by right("returnNumber",8) desc limit 1`
      );
      const existingNumbers = previous.map(row => row.returnNumber);
      // A concurrent legacy DEV creator may take the same number; retry without rolling back this request.
      for (let attempt = 0; attempt < 3 && !source; attempt++) {
        const number = buildProjectScopedDocumentNumber({
          prefix: "DEV",
          projectCode: invoice.projectCode,
          existingNumbers,
        });
        existingNumbers.push(number);
        [source] = await noteRows(
          tx,
          sql`insert into "reverseLogistics"
          ("returnNumber","returnType","reasonCategory",justification,"sourceProjectId","sourceReceiptId","supplierName","createdById")
          values (${number},'devolucion_proveedor','otro',${"Devolución solicitada desde " + note.documentNumber},${invoice.projectId},${invoice.receiptId},${invoice.supplierName},${user.id})
          on conflict ("returnNumber") do nothing returning id,"returnNumber"`
        );
      }
      if (!source)
        bad(
          "No fue posible asignar el consecutivo de devolución. Intente nuevamente"
        );
      await tx.execute(sql`insert into "reverseLogisticsItems" ("reverseLogisticId","sourceReceiptItemId","warehouseId","itemName","sapItemCode",quantity,unit)
        values ${sql.join(
          items.map(item => {
            const row = materials.find(
              m => m.receiptItemId === item.receiptItemId
            )!;
            return sql`(${source.id},${row.receiptItemId},${row.warehouseId},${row.itemName},${row.sapItemCode},${item.quantity},${row.unit})`;
          }),
          sql`,`
        )}`);
    }
    await tx.execute(sql`insert into "supplierNoteReturnLinks" ("noteId","returnId","invoiceId",items,"createdForNote","estimatedBase","estimatedTax","fiscalBase","fiscalTax",reason,"supportAttachmentId","requestedById")
      values (${note.id},${source.id},${invoice.id},${JSON.stringify(items)}::jsonb,${!existingReturn},${estimatedBase},${estimatedTax},${note.subtotal},${note.taxAmount},${input.reason || null},${input.supportAttachmentId ?? null},${user.id})`);
    await audit(
      tx,
      note.id,
      user.id,
      "devolucion_solicitada",
      reconciliationComment(
        source.returnNumber,
        estimatedBase,
        estimatedTax,
        note.subtotal,
        note.taxAmount,
        input.reason,
        input.supportAttachmentId
      )
    );
    await tx.execute(
      sql`update "financialNotes" set "supplierCreditEnabled"=true,"updatedAt"=now() where id=${note.id}`
    );
    if (historical)
      await adoptRequestedReturnNote(tx, source.id, user.id, true);
    else
      await tx.execute(sql`insert into notifications ("userId",title,message,type,"relatedEntityType","relatedEntityId")
        select id,'Devolución pendiente de confirmación',${`${source.returnNumber} requiere confirmar los materiales de ${note.documentNumber}`},
               'devolucion','reverse_logistic',${source.id}
        from users where "buildreqRole"='jefe_bodega_central' and "isActive"`);
    return {
      id: source.id as number,
      returnNumber: source.returnNumber as string,
    };
  });
}

export async function adoptRequestedReturnNote(
  tx: Executor,
  returnId: number,
  actorId: number,
  historical = false
) {
  // Caller holds the DEV row lock. Match the same invoice→note locking order as financial posting.
  const [link] = await noteRows(
    tx,
    sql`select * from "supplierNoteReturnLinks" where "returnId"=${returnId}`
  );
  if (!link) return null;
  const [invoice] = await noteRows(
    tx,
    sql`select i.* from invoices i join "reverseLogistics" r on r."sourceReceiptId"=i."receiptId"
    and r."sourceProjectId"=i."projectId" where r.id=${returnId} and i.id=${link.invoiceId} for update of i`
  );
  const [note] = await noteRows(
    tx,
    sql`select * from "financialNotes" where id=${link.noteId} and "deletedAt" is null for update`
  );
  if (
    !invoice ||
    !note ||
    !["borrador", "rechazada"].includes(note.status) ||
    note.origin !== "manual" ||
    invoice.status !== "registrada" ||
    invoice.projectId !== note.projectId ||
    invoice.supplierId !== note.supplierId ||
    invoice.currency !== note.currency ||
    note.type !== "credit"
  )
    bad(
      "La nota o su factura de origen cambiaron. Revise la solicitud antes de confirmar"
    );
  await requireEnabled(tx);
  const allocations = await noteRows(
    tx,
    sql`select "invoiceId",amount from "financialNoteInvoices" where "noteId"=${note.id}`
  );
  if (
    allocations.length !== 1 ||
    allocations[0].invoiceId !== invoice.id ||
    noteMoneyUnits(allocations[0].amount) !== noteMoneyUnits(note.total)
  )
    bad("La factura vinculada o la distribución fiscal cambiaron");
  const [concepts] = await noteRows(
    tx,
    sql`select bool_and(code='NC-C01') ok from "financialNoteLines" where "noteId"=${note.id}`
  );
  if (!concepts?.ok)
    bad("Todos los conceptos de la nota deben ser Devolución de materiales");
  const actualItems = await returnItems(tx, returnId);
  if (!sameSelection(actualItems, link.items))
    bad("Los materiales de la devolución cambiaron después de la solicitud");
  const totals = estimateMaterials(
    actualItems,
    await getMaterials(tx, invoice.id, returnId)
  );
  if (
    link.estimatedBase !== totals.estimatedBase ||
    link.estimatedTax !== totals.estimatedTax ||
    link.fiscalBase !== note.subtotal ||
    link.fiscalTax !== note.taxAmount
  )
    bad(
      "Los importes cambiaron después de conciliar la devolución. Revise los valores fiscales y el prorrateo"
    );
  await tx.execute(sql`update "financialNotes" set origin='supplier_return',"sourceReturnId"=${returnId},
    "sourceInvoiceId"=${invoice.id},"supplierCreditEnabled"=true,"updatedAt"=now() where id=${note.id}`);
  await audit(
    tx,
    note.id,
    actorId,
    historical ? "devolucion_historica_vinculada" : "devolucion_confirmada",
    historical
      ? "Se vinculó la salida histórica verificada y se conservó el movimiento original"
      : "Bodega confirmó los renglones solicitados"
  );
  return {
    id: note.id as number,
    documentNumber: note.documentNumber as string,
  };
}

export async function assertNoteReturnReady(
  tx: Executor,
  noteId: number,
  action: "review" | "account"
) {
  const link = await linkForNote(tx, noteId);
  if (!link) {
    const [note] = await noteRows(
      tx,
      sql`select "supplierCreditEnabled",origin from "financialNotes" where id=${noteId}`
    );
    if (note?.supplierCreditEnabled && note.origin === "manual")
      bad("Bodega debe confirmar la devolución de la factura de origen");
    if (note?.supplierCreditEnabled && note.origin === "supplier_return") {
      const direct = await directReturn(tx, noteId);
      if (!direct || direct.status !== "aprobada")
        bad("La nota requiere una devolución confirmada por Bodega");
      if (direct.needsApproval)
        bad(
          "Documente la diferencia fiscal con motivo y soporte antes de enviar a revisión"
        );
    }
    return;
  }
  const [note] = await noteRows(
    tx,
    sql`select origin,"sourceReturnId",subtotal,"taxAmount" from "financialNotes" where id=${noteId}`
  );
  if (
    link.status !== "aprobada" ||
    note.origin !== "supplier_return" ||
    note.sourceReturnId !== link.id
  )
    bad(
      "Bodega debe confirmar la devolución de estos materiales antes de enviar o contabilizar la nota"
    );
  if (link.fiscalBase !== note.subtotal || link.fiscalTax !== note.taxAmount)
    bad(
      "Los valores fiscales cambiaron después de la conciliación. Restablezca el importe del documento respaldado"
    );
  if (action === "account" && link.needsApproval && !link.approvedAt)
    bad(
      "Contabilidad debe confirmar la diferencia documentada entre devolución y monto fiscal"
    );
}

export async function approveNoteReturnDifference(
  noteId: number,
  user: NoteActor
) {
  const db = await database();
  return db.transaction(async tx => {
    await requireEnabled(tx);
    const [note] = await noteRows(
      tx,
      sql`select * from "financialNotes" where id=${noteId} and "deletedAt" is null for update`
    );
    if (!note) bad("Nota no encontrada");
    assertFinancialNoteAccess(note, user, "account");
    if (note.status !== "revisada")
      bad(
        "Contabilidad confirma la diferencia cuando la nota está en revisión"
      );
    await assertNoteReturnReady(tx, noteId, "review");
    const link = await linkForNote(tx, noteId);
    if (!link?.needsApproval)
      bad("La devolución no tiene una diferencia pendiente");
    if (!link.approvedAt) {
      await tx.execute(
        sql`update "supplierNoteReturnLinks" set "approvedAt"=now(),"approvedById"=${user.id} where "noteId"=${noteId}`
      );
      await audit(tx, noteId, user.id, "diferencia_confirmada", link.reason!);
    }
    return { id: noteId };
  });
}

export async function resetNoteReturnApproval(tx: Executor, noteId: number) {
  await tx.execute(sql`update "supplierNoteReturnLinks" set "approvedById"=null,"approvedAt"=null
    where "noteId"=${noteId} and "approvedAt" is not null`);
}

export async function cancelPendingNoteReturn(
  tx: Executor,
  noteId: number,
  actorId: number
) {
  // Financial transitions already own the invoice/note lock. A nonblocking DEV lock
  // avoids waiting for a concurrent warehouse confirmation holding DEV→invoice.
  const [link] = await noteRows(
    tx,
    sql`select l."returnId",l."createdForNote",r."returnNumber" from "supplierNoteReturnLinks" l
    join "reverseLogistics" r on r.id=l."returnId" where l."noteId"=${noteId} and r.status='pendiente' for update of r nowait`
  );
  if (!link) return;
  await tx.execute(
    sql`delete from "supplierNoteReturnLinks" where "noteId"=${noteId}`
  );
  if (link.createdForNote) {
    await tx.execute(
      sql`update "reverseLogistics" set status='rechazada',"updatedAt"=now(),"processedById"=${actorId},"processedAt"=now() where id=${link.returnId}`
    );
  }
  await audit(
    tx,
    noteId,
    actorId,
    "devolucion_desvinculada",
    link.returnNumber
  );
}

export async function setSupplierReturnStatus(
  tx: Executor,
  returnId: number,
  status: string,
  actorId?: number
) {
  const [source] = await noteRows(
    tx,
    sql`select id,status,"returnNumber" from "reverseLogistics"
    where id=${returnId} and "returnType"='devolucion_proveedor' for update`
  );
  if (!source) return false;
  const [link] = await noteRows(
    tx,
    sql`select "noteId" from "supplierNoteReturnLinks" where "returnId"=${returnId}
        union select id "noteId" from "financialNotes" where "sourceReturnId"=${returnId} limit 1`
  );
  if (link) {
    if (source.status === status) return true;
    if (source.status !== "pendiente" || status !== "rechazada" || !actorId)
      bad(
        "Bodega debe confirmar los materiales con la acción de devolución vinculada a la nota"
      );
    await tx.execute(
      sql`delete from "supplierNoteReturnLinks" where "returnId"=${returnId}`
    );
    await audit(
      tx,
      link.noteId,
      actorId,
      "devolucion_rechazada",
      source.returnNumber
    );
  }
  await tx.execute(sql`update "reverseLogistics" set status=${status}::return_status,"updatedAt"=now()
    ${actorId ? sql`,"processedAt"=now(),"processedById"=${actorId}` : sql``} where id=${returnId}`);
  return true;
}

export const noteReturnDifferenceInput = z.object({
  noteId: id,
  reason: z.string().trim().max(2000).optional(),
  supportAttachmentId: id.optional(),
});
export async function documentNoteReturnDifference(
  input: z.infer<typeof noteReturnDifferenceInput>,
  user: NoteActor
) {
  const db = await database();
  return db.transaction(async tx => {
    await requireEnabled(tx);
    const [note] = await noteRows(
      tx,
      sql`select * from "financialNotes" where id=${input.noteId} and "deletedAt" is null for update`
    );
    if (!note) bad("Nota no encontrada");
    assertFinancialNoteAccess(note, user, "prepare");
    if (
      !["borrador", "rechazada"].includes(note.status) ||
      !note.supplierCreditEnabled
    )
      bad(
        "Solo puede documentar diferencias en una devolución en borrador o rechazada"
      );
    const stored = await linkForNote(tx, note.id);
    const link = stored ?? (await directReturn(tx, note.id));
    if (!link)
      bad(
        "Seleccione los artículos de la devolución antes de documentar diferencias"
      );
    if (
      stored &&
      !sameSelection(stored.items, await returnItems(tx, stored.id))
    )
      bad(
        "Los renglones de la devolución cambiaron; cancele la solicitud y seleccione los materiales nuevamente"
      );
    const mismatch =
      noteMoneyUnits(link.estimatedBase) !== noteMoneyUnits(note.subtotal) ||
      noteMoneyUnits(link.estimatedTax) !== noteMoneyUnits(note.taxAmount);
    await validateDiscrepancy(
      tx,
      note.id,
      mismatch,
      input.reason,
      input.supportAttachmentId
    );
    if (stored) {
      if (
        stored.fiscalBase === note.subtotal &&
        stored.fiscalTax === note.taxAmount &&
        (input.reason || null) === stored.reason &&
        (input.supportAttachmentId ?? null) === stored.supportAttachmentId
      )
        return { id: note.id };
      await tx.execute(sql`update "supplierNoteReturnLinks" set "fiscalBase"=${note.subtotal},"fiscalTax"=${note.taxAmount},
        reason=${input.reason || null},"supportAttachmentId"=${input.supportAttachmentId ?? null},"approvedAt"=null,"approvedById"=null
        where "noteId"=${note.id}`);
    } else {
      if (!mismatch) return { id: note.id };
      await tx.execute(sql`insert into "supplierNoteReturnLinks" ("noteId","returnId","invoiceId",items,"createdForNote","estimatedBase","estimatedTax","fiscalBase","fiscalTax",reason,"supportAttachmentId","requestedById")
        values (${note.id},${link.id},${link.invoiceId},${JSON.stringify(link.items)}::jsonb,false,${link.estimatedBase},${link.estimatedTax},
          ${note.subtotal},${note.taxAmount},${input.reason || null},${input.supportAttachmentId ?? null},${user.id})`);
    }
    await audit(
      tx,
      note.id,
      user.id,
      "conciliacion_actualizada",
      reconciliationComment(
        link.returnNumber,
        link.estimatedBase,
        link.estimatedTax,
        note.subtotal,
        note.taxAmount,
        input.reason,
        input.supportAttachmentId
      )
    );
    return { id: note.id };
  });
}
async function validateDiscrepancy(
  tx: Executor,
  noteId: number,
  mismatch: boolean,
  reason?: string,
  supportAttachmentId?: number
) {
  if (mismatch && ((reason?.trim().length ?? 0) < 10 || !supportAttachmentId))
    bad(
      "La diferencia entre devolución y documento fiscal requiere motivo y soporte adjunto"
    );
  if (supportAttachmentId) {
    const [support] = await noteRows(
      tx,
      sql`select id from attachments where id=${supportAttachmentId} and "entityType"='financial_note'
      and "entityId"=${noteId} for key share`
    );
    if (!support) bad("El soporte debe estar adjunto a esta misma nota");
  }
}
export async function cancelNoteReturn(noteId: number, user: NoteActor) {
  const db = await database();
  return db.transaction(async tx => {
    await requireEnabled(tx);
    const [note] = await noteRows(
      tx,
      sql`select * from "financialNotes" where id=${noteId} and "deletedAt" is null for update`
    );
    if (!note) bad("Nota no encontrada");
    assertFinancialNoteAccess(note, user, "prepare");
    if (
      note.origin !== "manual" ||
      !["borrador", "rechazada"].includes(note.status)
    )
      bad(
        "Solo se puede cambiar la selección antes de la confirmación de Bodega"
      );
    await cancelPendingNoteReturn(tx, noteId, user.id);
    return { id: noteId };
  });
}
