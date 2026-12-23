import { expect, it } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import {
  hasLocalProcurementDatabase,
  withLocalProcurementDatabase,
} from "./test-utils/local-procurement-database";

it.skipIf(!hasLocalProcurementDatabase)(
  "returns optional inventory unit breakdowns without changing totals or exposing hidden quantities",
  () =>
    withLocalProcurementDatabase(async seed => {
      await seed.query(`
        INSERT INTO warehouses(id,code,name,"displayName","isActive") VALUES
          (1,'QA-1','Principal','QA-1 Principal',true),
          (2,'QA-2','Almacén vacío','QA-2 Almacén vacío',true),
          (3,'QA-3','Almacén inactivo','QA-3 Almacén inactivo',false);
        INSERT INTO projects(id,code,name) VALUES
          (1,'023','Proyecto de prueba'), (2,'024','Otro proyecto');
        INSERT INTO "projectWarehouseAssignments"("projectId","warehouseId","isPrimary")
          VALUES (1,1,true),(1,2,false),(1,3,false),(2,1,true);
        INSERT INTO users(id,"openId",role,"buildreqRole","assignedProjectId") VALUES
          (1,'qa-saldos-admin','admin',NULL,NULL),
          (2,'qa-saldos-bodeguero','user','bodeguero_proyecto',1);
        INSERT INTO "inventoryItems"(id,"sapItemCode",name,"projectId","warehouseId","storageLocation",unit,"currentStock","isActive") VALUES
          (1,'SKU-QA','MATERIAL QA',1,1,'A-1','UND.',1.25,true),
          (2,'SKU-QA','MATERIAL QA',1,1,'A-1','unidad',2.50,true),
          (3,'SKU-QA','MATERIAL QA',1,1,'A-1','kg',5,true),
          (4,'SKU-QA','MATERIAL QA',1,1,'B-2','kilogramos',1.25,true),
          (5,'SKU-QA','MATERIAL QA',1,1,'B-2','GALONES',3,true),
          (6,'SKU-QA','MATERIAL QA',1,1,NULL,NULL,0.75,true),
          (7,'SKU-QA','MATERIAL QA',2,1,'A-1','und',19,true),
          (8,'SKU-QA','MATERIAL QA',1,1,'A-1','m',0,true),
          (9,'SKU-QA','MATERIAL QA',1,1,'A-1','m',21,false),
          (10,'SKU-QA','MATERIAL QA',1,3,'A-1','m',22,true),
          (11,'SKU-QA-OTRO','OTRO ARTÍCULO',1,1,'A-1','m',23,true);
      `);

      const users = (await seed.query("SELECT * FROM users ORDER BY id")).rows;
      const callerFor = (user: TrpcContext["user"]) =>
        appRouter.createCaller({
          user,
          req: { headers: {} },
          res: {},
        } as TrpcContext);
      const inventory = callerFor(users[0]).inventory;
      const items = [
        { id: 31, sapItemCode: "SKU-QA", itemName: "MATERIAL QA" },
      ];
      const original = await inventory.visibleWarehouseStockForItems({
        items,
        includeQuantities: true,
      });
      const breakdown = await inventory.visibleWarehouseStockForItems({
        items,
        includeQuantities: true,
        includeUnitBreakdown: true,
      });
      const withoutUnitBreakdown = (value: unknown) =>
        JSON.parse(
          JSON.stringify(value, (key, serialized) =>
            key === "unitBreakdown" ? undefined : serialized
          )
        );

      expect(withoutUnitBreakdown(breakdown)).toEqual(original);
      expect(withoutUnitBreakdown(original)).toEqual(original);
      expect(breakdown[0]?.quantity).toBe("32.75");
      expect(breakdown[0]?.warehouses).toHaveLength(3);
      const principal = breakdown[0]?.warehouses.find(
        option => option.projectId === 1 && option.warehouseId === 1
      );
      expect(principal).toMatchObject({
        quantity: "13.75",
        unitBreakdown: expect.arrayContaining([
          { unit: "und", quantity: "3.75" },
          { unit: "kg", quantity: "6.25" },
          { unit: "gal", quantity: "3.00" },
          { unit: null, quantity: "0.75" },
        ]),
        storageLocations: [
          {
            storageLocation: "A-1",
            quantity: "8.75",
            unitBreakdown: expect.arrayContaining([
              { unit: "und", quantity: "3.75" },
              { unit: "kg", quantity: "5.00" },
            ]),
          },
          {
            storageLocation: "B-2",
            quantity: "4.25",
            unitBreakdown: expect.arrayContaining([
              { unit: "kg", quantity: "1.25" },
              { unit: "gal", quantity: "3.00" },
            ]),
          },
          {
            storageLocation: null,
            quantity: "0.75",
            unitBreakdown: [{ unit: null, quantity: "0.75" }],
          },
        ],
      });
      expect(breakdown[0]?.warehouses).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            projectId: 1,
            warehouseId: 2,
            quantity: "0.00",
            unitBreakdown: [],
            storageLocations: [],
          }),
          expect.objectContaining({
            projectId: 2,
            warehouseId: 1,
            quantity: "19.00",
            unitBreakdown: [{ unit: "und", quantity: "19.00" }],
          }),
        ])
      );

      const hidden = await callerFor(
        users[1]
      ).inventory.visibleWarehouseStockForItems({
        items,
        includeUnitBreakdown: true,
      });
      expect(hidden[0]).toMatchObject({
        quantity: null,
        quantityHidden: true,
        warehouses: expect.arrayContaining([
          expect.objectContaining({
            projectId: 1,
            warehouseId: 1,
            quantity: null,
            quantityHidden: true,
            storageLocations: [],
          }),
        ]),
      });
      expect(withoutUnitBreakdown(hidden)).toEqual(hidden);
    }),
  60_000
);
