import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { decimalToMinorUnits } from "../shared/money";

type Executor = { execute(query: SQL): Promise<{ rows: Record<string, unknown>[] }> };
export const foreignReturnPartsSchema = z.array(z.object({
  returnItemId: z.number().int().positive(),
  projectId: z.number().int().positive(),
  quantity: z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/).refine(v => Number(v) > 0, "Ingrese una cantidad positiva."),
})).max(4000);
export type ForeignReturnPart = z.infer<typeof foreignReturnPartsSchema>[number];
type Line = { returnItemId: number; receiptItemId: number; itemName: string; quantity: string;
  projects: {projectId:number;projectName:string;available:string}[] };

export async function foreignReturnOptions(q: Executor, returnId: number, lock = false): Promise<Line[]> {
  if (lock) {
    await q.execute(sql`SELECT a."receiptItemId",a."projectId"
      FROM public."foreignReceiptAllocations" a
      JOIN public."reverseLogisticsItems" d ON d."sourceReceiptItemId"=a."receiptItemId"
      WHERE d."reverseLogisticId"=${returnId}
      ORDER BY a."receiptItemId",a."projectId" FOR UPDATE OF a`);
  }
  const {rows}=await q.execute(sql`SELECT d.id AS "returnItemId", d."sourceReceiptItemId" AS "receiptItemId",
    d."itemName", d.quantity::text, a."projectId", p.name AS "projectName",
    (a.quantity-coalesce((SELECT sum(used.quantity) FROM public."foreignReturnAllocations" used
      WHERE used."receiptItemId"=a."receiptItemId" AND used."projectId"=a."projectId"),0))::numeric(12,2)::text AS available
    FROM public."reverseLogisticsItems" d
    JOIN public."foreignReceiptAllocations" a ON a."receiptItemId"=d."sourceReceiptItemId"
    JOIN public.projects p ON p.id=a."projectId"
    WHERE d."reverseLogisticId"=${returnId}
    ORDER BY d.id,a."projectId"`);
  const lines=new Map<number,Line>();
  for(const row of rows){
    const returnItemId=Number(row.returnItemId);
    const line=lines.get(returnItemId) ?? {returnItemId,receiptItemId:Number(row.receiptItemId), itemName:String(row.itemName),quantity:String(row.quantity), projects:[]};
    line.projects.push({projectId:Number(row.projectId),projectName:String(row.projectName),available:String(row.available)});
    lines.set(returnItemId,line);
  }
  return Array.from(lines.values());
}

export async function storeForeignReturnParts(q: Executor, returnId:number, parts: ForeignReturnPart[]) {
  const options=await foreignReturnOptions(q,returnId,true);
  const byItem=new Map(options.map(row=>[row.returnItemId,row]));
  const selected=new Map<number, ForeignReturnPart[]>();
  const cumulative=new Map<string, number>();
  for(const part of parts){
    const row=byItem.get(part.returnItemId);
    const project=row?.projects.find(p=>p.projectId===part.projectId);
    if(!row || !project) throw new Error("El proyecto elegido no recibió ese material.");
    const items=selected.get(row.returnItemId) ?? [];
    if(items.some(item=>item.projectId===part.projectId)) throw new Error("El proyecto se repite en el reparto de una línea de devolución.");
    const key=`${row.receiptItemId}/${part.projectId}`;
    const amount=(cumulative.get(key) ?? 0) + decimalToMinorUnits(part.quantity);
    if(amount>decimalToMinorUnits(project.available)) throw new Error(`La devolución de ${row.itemName} supera lo recibido y disponible en ${project.projectName}.`);
    cumulative.set(key,amount);
    items.push(part);
    selected.set(row.returnItemId,items);
  }
  for(const row of options){
    const sum=(selected.get(row.returnItemId)??[]).reduce((n,p)=>n+decimalToMinorUnits(p.quantity),0);
    if(sum!==decimalToMinorUnits(row.quantity)) throw new Error(`Distribuya toda la cantidad de ${row.itemName} entre los proyectos que la recibieron.`);
  }
  if(parts.length) {
    const values=parts.map(p=>sql`(${p.returnItemId},${byItem.get(p.returnItemId)!.receiptItemId},${p.projectId},${p.quantity})`);
    await q.execute(sql`INSERT INTO public."foreignReturnAllocations"("returnItemId","receiptItemId","projectId",quantity) VALUES ${sql.join(values,sql`,`)}`);
  }
  return selected;
}
