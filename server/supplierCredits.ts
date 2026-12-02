import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { getDb } from "./db";
import { canAccessProject, getProjectScopeIds } from "./projectAccess";
import { invoiceSupplierApplicationCapacitySql } from "./invoiceMoney";
import {
  assertFinancialNoteAccess,
  noteRows,
  previewOriginApplication,
  type FinancialNote,
  type NoteActor,
} from "./financialNotes";
import {
  canAccountFinancialNotes,
  canPrepareFinancialNotes,
  canRequestSupplierRefund,
  noteMoneyString,
  noteMoneyUnits,
  supplierRefundUnits,
  type supplierCreditApplicationSchema,
  type supplierRefundSchema,
} from "../shared/financial-notes";
import type { supplierCreditMovements } from "../drizzle/financial-notes-schema";

type Executor = { execute: (query: SQL) => Promise<any> };
type Movement = typeof supplierCreditMovements.$inferSelect;
type VisibleMovement = Movement & {
  invoiceDocumentNumber: string | null;
  projectName: string | null;
  attachmentName: string | null;
  createdByName: string;
  decidedByName: string | null;
  reversedByName: string | null;
};
type Invoice = {
  id: number;
  projectId: number;
  supplierId: number;
  currency: string;
  status: string;
};
type Page = { page?: number; pageSize?: number; search?: string };
type CreditItem = {
  noteId: number;
  documentNumber: string;
  supplierId: number;
  projectId: number;
  supplierName: string;
  projectName: string;
  currency: string;
  available: string;
  reserved: string;
};
type Target = {
  invoiceId: number;
  invoiceDocumentNumber: string;
  invoiceNumber: string;
  projectName: string;
  available: string;
  currency: string;
};

function bad(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}
function forbidden(): never {
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "No tiene permisos para esta operación de saldo a favor",
  });
}
async function database() {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  return db;
}
function scope(user: NoteActor, project: SQL) {
  const ids = getProjectScopeIds(user);
  return ids === undefined
    ? sql`true`
    : sql`${project}=any(${sql.param(ids)}::int[])`;
}
function assertRead(user: NoteActor) {
  if (!canAccountFinancialNotes(user) && !canPrepareFinancialNotes(user))
    forbidden();
}
async function assertEnabled(tx: Executor) {
  const [settings] = await noteRows(
    tx,
    sql`select enabled from "financialNoteSettings" where id=1`
  );
  if (!settings?.enabled)
    bad("Las nuevas operaciones de notas están deshabilitadas");
}
async function readNote(
  tx: Executor,
  id: number,
  user: NoteActor,
  lock = false
) {
  const [note] = await noteRows<FinancialNote>(
    tx,
    sql`select * from "financialNotes" where id=${id} and "deletedAt" is null ${lock ? sql`for update` : sql``}`
  );
  if (!note)
    throw new TRPCError({ code: "NOT_FOUND", message: "Nota no encontrada" });
  assertFinancialNoteAccess(note, user);
  if (!note.supplierCreditEnabled) bad("Esta nota no genera saldo a favor");
  return note;
}
async function readInvoice(
  tx: Executor,
  id: number,
  user: NoteActor,
  lock = false
) {
  const [invoice] = await noteRows<Invoice>(
    tx,
    sql`select id,"projectId","supplierId",currency,status from invoices where id=${id} ${lock ? sql`for update` : sql``}`
  );
  if (!invoice || !canAccessProject(user, invoice.projectId)) forbidden();
  return invoice;
}
function assertPosted(note: FinancialNote) {
  if (note.status !== "registrada" || note.originAppliedAmount === null)
    bad("La nota debe estar contabilizada para utilizar el saldo");
}
function issued(note: FinancialNote) {
  return note.originAppliedAmount !== null
    ? noteMoneyUnits(note.total) - noteMoneyUnits(note.originAppliedAmount)
    : BigInt(0);
}

/** Intended for registered supplier-credit notes. Callers own note/project visibility. */
export function supplierCreditAvailableSql(
  noteId: SQL,
  total: SQL,
  originApplied: SQL
): SQL {
  return sql`(${total}-${originApplied}-coalesce((select sum(m.amount) from "supplierCreditMovements" m
    where m."noteId"=${noteId} and m.status in ('pending','confirmed')),0))`;
}

// These aliases are shared by list and detail queries; the aggregate always produces one row.
const movementTotals = sql`left join lateral (
  select coalesce(sum(m.amount) filter(where m.kind='application' and m.status='confirmed'),0) applied,
    coalesce(sum(m.amount) filter(where m.kind='refund' and m.status='confirmed'),0) refunded,
    coalesce(sum(m.amount) filter(where m.status='pending'),0) reserved
  from "supplierCreditMovements" m where m."noteId"=n.id
) t on true`;
const available = sql`(n.total-n."originAppliedAmount"-t.applied-t.refunded-t.reserved)`;
async function getTotals(tx: Executor, id: number) {
  const [row] = await noteRows<{
    applied: string;
    refunded: string;
    reserved: string;
    available: string;
  }>(
    tx,
    sql`
    select t.applied::numeric(14,4)::text applied, t.refunded::numeric(14,4)::text refunded,
      t.reserved::numeric(14,4)::text reserved, (case when n.status='registrada' then ${available} else 0 end)::numeric(14,4)::text available
    from "financialNotes" n ${movementTotals} where n.id=${id}`
  );
  return row;
}
async function event(
  tx: Executor,
  noteId: number,
  actor: number,
  action: string,
  comment: string
) {
  await tx.execute(
    sql`insert into "financialNoteEvents" ("noteId","actorId",action,comment) values (${noteId},${actor},${action},${comment})`
  );
}
export async function supplierCreditDetail(id: number, user: NoteActor) {
  assertRead(user);
  const db = await database();
  const note = await readNote(db, id, user);
  const [totals, movements] = await Promise.all([
    getTotals(db, id),
    noteRows<VisibleMovement>(
      db,
      sql`
      select m.*,m."receivedDate"::text "receivedDate",i."invoiceDocumentNumber",p.name "projectName",att."fileName" "attachmentName",
        c.name "createdByName",d.name "decidedByName",r.name "reversedByName"
      from "supplierCreditMovements" m left join invoices i on i.id=m."invoiceId" left join projects p on p.id=i."projectId"
      join users c on c.id=m."createdById" left join users d on d.id=m."decidedById" left join users r on r.id=m."reversedById"
      left join attachments att on att.id=m."attachmentId" where m."noteId"=${id} and (i.id is null or ${scope(user, sql`i."projectId"`)}) order by m.id desc`
    ),
  ]);
  let previewOriginApplied = note.originAppliedAmount ?? "0.0000";
  if (["borrador", "rechazada", "revisada"].includes(note.status)) {
    const [source] = await noteRows<{ invoiceId: number }>(
      db,
      sql`select "invoiceId" from "financialNoteInvoices" where "noteId"=${id} order by id limit 1`
    );
    if (source)
      previewOriginApplied = await previewOriginApplication(
        db,
        source.invoiceId,
        note.total
      );
  }
  return {
    noteId: id,
    total: note.total,
    originApplied: note.originAppliedAmount ?? "0.0000",
    issued: noteMoneyString(issued(note)),
    previewOriginApplied,
    previewIssued: noteMoneyString(
      noteMoneyUnits(note.total) - noteMoneyUnits(previewOriginApplied)
    ),
    ...totals,
    movements,
  };
}

async function invoiceCapacity(tx: Executor, invoice: Invoice) {
  if (invoice.status !== "registrada") return "0.0000";
  const [row] = await noteRows<{ capacity: string }>(
    tx,
    sql`select
    ${invoiceSupplierApplicationCapacitySql(sql`i.id`, sql`i."netPayable"`)}::numeric(14,4)::text capacity
    from invoices i where i.id=${invoice.id}`
  );
  return row.capacity;
}

export async function availableSupplierCredits(
  input: Page & { invoiceId?: number; pendingRefunds?: boolean },
  user: NoteActor
) {
  assertRead(user);
  const db = await database();
  const invoice = input.invoiceId
    ? await readInvoice(db, input.invoiceId, user)
    : null;
  const filter = sql`n."supplierCreditEnabled" and n.status='registrada' and n."deletedAt" is null and ${scope(user, sql`n."projectId"`)}
    and (${invoice?.id ?? null}::int is null or (n."supplierId"=${invoice?.supplierId ?? null} and n.currency=${invoice?.currency ?? null} and n."sourceInvoiceId"<>${invoice?.id ?? null}))
    and ${input.pendingRefunds ? sql`t.reserved>0` : sql`${available}>0`}
    and (s.name ilike ${"%" + (input.search ?? "") + "%"} or n."documentNumber" ilike ${"%" + (input.search ?? "") + "%"})`;
  const from = sql`from "financialNotes" n join suppliers s on s.id=n."supplierId" join projects p on p.id=n."projectId" ${movementTotals} where ${filter}`;
  const [{ total }] = await noteRows<{ total: number }>(
    db,
    sql`select count(*)::int total ${from}`
  );
  const pageSize = input.pageSize ?? 25,
    totalPages = Math.max(1, Math.ceil(total / pageSize)),
    page = Math.min(input.page ?? 1, totalPages);
  const items = await noteRows<CreditItem>(
    db,
    sql`select n.id "noteId",n."documentNumber",n."supplierId",n."projectId",s.name "supplierName",p.name "projectName",n.currency,
    ${available}::numeric(14,4)::text available,t.reserved::numeric(14,4)::text reserved ${from} order by n.id desc limit ${pageSize} offset ${(page - 1) * pageSize}`
  );
  const appliedHere = invoice
    ? await noteRows<{
        noteId: number;
        documentNumber: string;
        amount: string;
      }>(
        db,
        sql`select n.id "noteId",n."documentNumber",sum(m.amount)::numeric(14,4)::text amount
    from "supplierCreditMovements" m join "financialNotes" n on n.id=m."noteId" where m."invoiceId"=${invoice.id} and m.kind='application' and m.status='confirmed'
    and ${scope(user, sql`n."projectId"`)} group by n.id,n."documentNumber" order by n.id desc`
      )
    : [];
  const invoiceAvailable = invoice ? await invoiceCapacity(db, invoice) : null;
  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
    appliedHere,
    invoiceAvailable,
  };
}

export async function supplierCreditTargets(
  input: Page & { noteId: number },
  user: NoteActor
) {
  assertRead(user);
  const db = await database();
  const note = await readNote(db, input.noteId, user);
  assertPosted(note);
  const from = sql`from invoices i join projects p on p.id=i."projectId" where i.status='registrada' and i."supplierId"=${note.supplierId}
    and i.currency=${note.currency} and i.id<>${note.sourceInvoiceId} and ${scope(user, sql`i."projectId"`)}
    and (i."invoiceDocumentNumber" ilike ${"%" + (input.search ?? "") + "%"} or i."invoiceNumber" ilike ${"%" + (input.search ?? "") + "%"})`;
  const eligible = sql`with eligible as (select i.id "invoiceId",i."invoiceDocumentNumber",i."invoiceNumber",p.name "projectName",i.currency,
    ${invoiceSupplierApplicationCapacitySql(sql`i.id`, sql`i."netPayable"`)} as available ${from})`;
  const [{ total }] = await noteRows<{ total: number }>(
    db,
    sql`${eligible} select count(*)::int total from eligible where available>0`
  );
  const pageSize = input.pageSize ?? 25,
    totalPages = Math.max(1, Math.ceil(total / pageSize)),
    page = Math.min(input.page ?? 1, totalPages);
  const items = await noteRows<Target>(
    db,
    sql`${eligible} select "invoiceId","invoiceDocumentNumber","invoiceNumber","projectName",currency,
    available::numeric(14,4)::text available from eligible where available>0 order by "invoiceId" desc limit ${pageSize} offset ${(page - 1) * pageSize}`
  );
  return { items, total, page, pageSize, totalPages };
}

async function findRequest(
  tx: Executor,
  id: number,
  user: NoteActor,
  key: string
) {
  const [row] = await noteRows<Movement>(
    tx,
    sql`select m.*,m."receivedDate"::text "receivedDate" from "supplierCreditMovements" m where "requestKey"=${user.id + ":" + key}`
  );
  if (row && row.noteId !== id)
    bad("La clave de esta solicitud ya se utilizó para otra operación");
  return row;
}
export async function applySupplierCredit(
  input: z.infer<typeof supplierCreditApplicationSchema>,
  user: NoteActor
) {
  if (!canAccountFinancialNotes(user)) forbidden();
  const amount = noteMoneyUnits(input.amount);
  if (amount <= BigInt(0)) bad("La aplicación debe ser mayor que cero");
  const db = await database();
  return db.transaction(async tx => {
    await assertEnabled(tx);
    // Invoice before note, also used by Treasury and invoice reversals.
    const invoice = await readInvoice(tx, input.invoiceId, user, true);
    const note = await readNote(tx, input.noteId, user, true);
    const existing = await findRequest(tx, note.id, user, input.requestKey);
    if (existing) {
      if (
        existing.kind !== "application" ||
        existing.invoiceId !== invoice.id ||
        noteMoneyUnits(existing.amount) !== amount
      )
        bad("La solicitud anterior tiene otra factura o importe");
      return { id: existing.id };
    }
    assertPosted(note);
    if (
      invoice.status !== "registrada" ||
      invoice.id === note.sourceInvoiceId ||
      invoice.supplierId !== note.supplierId ||
      invoice.currency !== note.currency
    )
      bad("Seleccione otra factura contabilizada del mismo proveedor y moneda");
    const totals = await getTotals(tx, note.id);
    if (amount > noteMoneyUnits(totals.available))
      bad("La aplicación supera el saldo a favor disponible");
    if (amount > noteMoneyUnits(await invoiceCapacity(tx, invoice)))
      bad("La aplicación supera el saldo disponible de la factura destino");
    const [movement] = await noteRows<{ id: number }>(
      tx,
      sql`insert into "supplierCreditMovements"
      ("noteId","invoiceId",kind,status,amount,"requestKey","createdById","decidedById","decidedAt")
      values (${note.id},${invoice.id},'application','confirmed',${input.amount},${user.id + ":" + input.requestKey},${user.id},${user.id},now()) returning id`
    );
    await event(
      tx,
      note.id,
      user.id,
      "credito_aplicado",
      `Aplicación #${movement.id} por ${note.currency} ${input.amount}`
    );
    return movement;
  });
}

export async function requestSupplierRefund(
  input: z.infer<typeof supplierRefundSchema>,
  user: NoteActor
) {
  if (!canRequestSupplierRefund(user)) forbidden();
  const bank = supplierRefundUnits(input.bankAmount);
  if (bank <= BigInt(0))
    bad("Ingrese el importe recibido en centavos, mayor que cero");
  const db = await database();
  return db.transaction(async tx => {
    await assertEnabled(tx);
    const note = await readNote(tx, input.noteId, user, true);
    const existing = await findRequest(tx, note.id, user, input.requestKey);
    if (existing) {
      const priorDate =
        existing.receivedDate && String(existing.receivedDate).slice(0, 10);
      if (
        existing.kind !== "refund" ||
        supplierRefundUnits(existing.bankAmount ?? "0") !== bank ||
        existing.attachmentId !== input.attachmentId ||
        existing.reference !== input.reference ||
        priorDate !== input.receivedDate ||
        (!input.settleRounding && Number(existing.roundingAdjustment) !== 0)
      )
        bad("La solicitud anterior tiene otros datos de reembolso");
      return { id: existing.id };
    }
    assertPosted(note);
    const [attachment] = await noteRows(
      tx,
      sql`select id from attachments where id=${input.attachmentId} and "entityType"='financial_note'
      and "entityId"=${note.id} and category='supplier_refund' for key share`
    );
    if (!attachment)
      bad("Adjunte el comprobante bancario de este reembolso a la nota");
    const [used] = await noteRows(
      tx,
      sql`select id from "supplierCreditMovements" where "noteId"=${note.id} and kind='refund' and status in ('pending','confirmed')
        and ("attachmentId"=${input.attachmentId} or ("receivedDate"=${input.receivedDate}
          and upper(trim(regexp_replace(reference,'[[:space:]]+',' ','g')))=upper(trim(regexp_replace(${input.reference},'[[:space:]]+',' ','g'))))) limit 1`
    );
    if (used)
      bad("El depósito bancario ya se registró en esta nota");
    const free = noteMoneyUnits((await getTotals(tx, note.id)).available);
    let consumed = bank;
    if (input.settleRounding) {
      if (((free + BigInt(50)) / BigInt(100)) * BigInt(100) !== bank)
        bad(
          "El importe recibido debe coincidir con el saldo total redondeado a centavos para liquidar la diferencia"
        );
      consumed = free;
    }
    if (consumed > free) bad("El reembolso supera el saldo a favor disponible");
    const [movement] = await noteRows<{ id: number }>(
      tx,
      sql`insert into "supplierCreditMovements"
      ("noteId",kind,status,amount,"bankAmount","roundingAdjustment","receivedDate",reference,"attachmentId","requestKey","createdById")
      values (${note.id},'refund','pending',${noteMoneyString(consumed)},${input.bankAmount},${noteMoneyString(consumed - bank)},${input.receivedDate},
      ${input.reference},${input.attachmentId},${user.id + ":" + input.requestKey},${user.id}) returning id`
    );
    await event(
      tx,
      note.id,
      user.id,
      "reembolso_solicitado",
      `Reembolso #${movement.id} por ${note.currency} ${input.bankAmount}`
    );
    return movement;
  });
}

async function lockMovement(tx: Executor, movementId: number, user: NoteActor) {
  const [route] = await noteRows<Pick<Movement, "noteId" | "invoiceId">>(
    tx,
    sql`select "noteId","invoiceId" from "supplierCreditMovements" where id=${movementId}`
  );
  if (!route)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Movimiento de saldo a favor no encontrado",
    });
  if (route.invoiceId) await readInvoice(tx, route.invoiceId, user, true);
  const note = await readNote(tx, route.noteId, user, true);
  const [movement] = await noteRows<Movement>(
    tx,
    sql`select * from "supplierCreditMovements" where id=${movementId} for update`
  );
  return { note, movement };
}
export async function decideSupplierRefund(
  input: {
    movementId: number;
    decision: "confirm" | "reject";
    reason?: string;
  },
  user: NoteActor
) {
  if (!canAccountFinancialNotes(user)) forbidden();
  if (input.decision === "reject" && (input.reason?.trim().length ?? 0) < 5)
    bad("Indique un motivo de al menos cinco caracteres para rechazar");
  const db = await database();
  return db.transaction(async tx => {
    if (input.decision === "confirm") await assertEnabled(tx);
    const { note, movement } = await lockMovement(tx, input.movementId, user);
    if (movement.kind !== "refund") bad("El movimiento no es un reembolso");
    const status = input.decision === "confirm" ? "confirmed" : "rejected";
    if (movement.status === status) return { id: movement.id };
    if (movement.status !== "pending") bad("El reembolso ya fue resuelto");
    assertPosted(note);
    await tx.execute(
      sql`update "supplierCreditMovements" set status=${status},"decidedAt"=now(),"decidedById"=${user.id},"decisionReason"=${input.reason?.trim() || null} where id=${movement.id}`
    );
    await event(
      tx,
      note.id,
      user.id,
      status === "confirmed" ? "reembolso_confirmado" : "reembolso_rechazado",
      [`Reembolso #${movement.id}`, input.reason].filter(Boolean).join(". ")
    );
    return { id: movement.id };
  });
}
export async function reverseSupplierCreditMovement(
  input: { movementId: number; reason: string },
  user: NoteActor
) {
  if (!canAccountFinancialNotes(user)) forbidden();
  if (input.reason.trim().length < 5)
    bad("Indique un motivo de al menos cinco caracteres para revertir");
  const db = await database();
  return db.transaction(async tx => {
    const { note, movement } = await lockMovement(tx, input.movementId, user);
    if (movement.status === "reversed") return { id: movement.id };
    if (movement.status !== "confirmed")
      bad("Solo se revierten movimientos confirmados");
    assertPosted(note);
    await tx.execute(
      sql`update "supplierCreditMovements" set status='reversed',"reversedAt"=now(),"reversedById"=${user.id},"reversalReason"=${input.reason.trim()} where id=${movement.id}`
    );
    await event(
      tx,
      note.id,
      user.id,
      "credito_revertido",
      `Movimiento #${movement.id}. ${input.reason.trim()}`
    );
    return { id: movement.id };
  });
}
