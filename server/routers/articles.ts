import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { ASSET_CONDITION_VALUES } from "@shared/fixed-assets";
import {
  ARTICLE_DESCRIPTION_MAX_LENGTH,
  normalizeArticleDescription,
} from "@shared/article-descriptions";
import {
  isProcurementApproverRole,
  isSuperintendentFamilyRole,
} from "@shared/buildreq-roles";
import { canViewArticleCosts } from "@shared/article-costs";
import {
  getArticleCostSubject,
  getLatestArticleCosts,
  listArticleCostHistory,
  listLatestArticleCostsBySupplier,
  type ArticleCostExecutor,
  type ArticleLatestCost,
} from "../articleCostHistory";

const articleTypeSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const articleDescriptionSchema = z
  .string()
  .transform(normalizeArticleDescription)
  .pipe(z.string().min(1).max(ARTICLE_DESCRIPTION_MAX_LENGTH));
const fixedAssetDetailSchema = z.object({
  serialNumber: z.string().trim().min(1).max(120),
  condition: z.enum(ASSET_CONDITION_VALUES),
  color: z.string().trim().max(120).nullish(),
  model: z.string().trim().max(120).nullish(),
  brand: z.string().trim().max(120).nullish(),
  chassisSeries: z.string().trim().max(120).nullish(),
  motorSeries: z.string().trim().max(120).nullish(),
  plateOrCode: z.string().trim().max(120).nullish(),
});

function canReadArticles(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central" ||
    user.buildreqRole === "administrador_proyecto" ||
    user.buildreqRole === "bodeguero_proyecto" ||
    user.buildreqRole === "ingeniero_residente" ||
    isSuperintendentFamilyRole(user.buildreqRole) ||
    user.buildreqRole === "contable"
  );
}

function canManageArticles(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;
  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central"
  );
}

function canCreateArticles(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;
  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "administracion_central"
  );
}

function canResolveFixedAssetArticles(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  if (isProcurementApproverRole(user.buildreqRole)) return false;
  return (
    user.role === "admin" ||
    user.buildreqRole === "jefe_bodega_central" ||
    user.buildreqRole === "contable"
  );
}

function assertCanReadArticles(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  if (!canReadArticles(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene acceso al catálogo de artículos",
    });
  }
}

function assertCanManageArticles(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  if (!canManageArticles(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para modificar artículos",
    });
  }
}

function assertCanCreateArticles(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  if (!canCreateArticles(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para crear artículos",
    });
  }
}

function assertCanViewArticleCosts(user: {
  role?: string | null;
  buildreqRole?: string | null;
}) {
  assertCanReadArticles(user);
  if (!canViewArticleCosts(user)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "No tiene permisos para ver costos de artículos",
    });
  }
}

async function getArticleCostExecutor(): Promise<ArticleCostExecutor> {
  const database = await db.getDb();
  if (!database) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "No se pudieron consultar los costos. Intente nuevamente.",
    });
  }
  return database;
}

async function assertActiveFinancialGroup(
  financialGroupCode?: string | null
) {
  if (!financialGroupCode) return;

  const financialGroup = await db.getFinancialGroupByCode(financialGroupCode);
  if (!financialGroup || !financialGroup.isActive) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "El grupo financiero seleccionado no existe o está inactivo",
    });
  }
}

export const articlesRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          search: z.string().optional(),
          tipoArticulo: articleTypeSchema.optional(),
          isActive: z.boolean().optional(),
          allowsTaxWithholding: z.boolean().optional(),
          appliesIsvRetention15: z.boolean().optional(),
          fixedAssetStatus: z.enum(["pendiente", "resuelto"]).optional(),
          projectId: z.number().int().positive().optional(),
          temporaryOnly: z.boolean().optional(),
          page: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(10).max(200).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      assertCanReadArticles(ctx.user);
      const result = await db.listArticles(input ?? {});
      type ArticleListItem = (typeof result.items)[number] & {
        lastCost?: ArticleLatestCost | null;
      };
      const items: ArticleListItem[] = result.items;
      if (!canViewArticleCosts(ctx.user) || !items.length) {
        return { ...result, items };
      }
      // Keep the catalog available if the optional last-cost lookup fails.
      let latest = new Map<number, ArticleLatestCost>();
      try {
        latest = await getLatestArticleCosts(
          await getArticleCostExecutor(),
          items.map(item => item.id)
        );
      } catch (error) {
        console.warn(
          "[articles.list] No se pudo leer el último costo",
          error instanceof Error ? error.name : "Error"
        );
      }
      return {
        ...result,
        items: items.map(
          (item): ArticleListItem => ({
            ...item,
            lastCost: latest.get(item.id) ?? null,
          })
        ),
      };
    }),

  costHistory: protectedProcedure
    .input(
      z.object({
        articleId: z.number().int().positive(),
        supplierId: z.number().int().positive().nullish(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      assertCanViewArticleCosts(ctx.user);
      const executor = await getArticleCostExecutor();
      const article = await getArticleCostSubject(executor, input.articleId);
      if (!article) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Artículo no encontrado",
        });
      }
      const [latest, latestBySupplier, history] = await Promise.all([
        getLatestArticleCosts(executor, [article.id]),
        listLatestArticleCostsBySupplier(executor, article.id),
        listArticleCostHistory(executor, {
          articleId: article.id,
          supplierId: input.supplierId ?? null,
          page: input.page,
          pageSize: input.pageSize,
        }),
      ]);
      return {
        article,
        latest: latest.get(article.id) ?? null,
        latestBySupplier,
        history,
      };
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        itemCode: z.string().trim().min(1).max(50).optional(),
        description: articleDescriptionSchema.optional(),
        itemGroup: z.string().trim().max(255).nullable().optional(),
        unit: z.string().trim().max(50).nullable().optional(),
        financialGroupCode: z.string().trim().max(20).nullable().optional(),
        brand: z.string().trim().max(120).nullable().optional(),
        partNumber: z.string().trim().max(120).nullable().optional(),
        tipoArticulo: articleTypeSchema,
        projectId: z.number().int().positive().nullable().optional(),
        isActive: z.boolean(),
        allowsTaxWithholding: z.boolean(),
        appliesIsvRetention15: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageArticles(ctx.user);
      if (input.itemCode) {
        const currentItemCode = await db.getArticleItemCode(input.id);
        if (!currentItemCode) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Artículo no encontrado",
          });
        }
        if (currentItemCode !== input.itemCode) {
          const duplicateArticleId = await db.getArticleIdByItemCode(
            input.itemCode
          );
          if (duplicateArticleId && duplicateArticleId !== input.id) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Ya existe un artículo con ese código",
            });
          }
          if (await db.articleCodeHasUsage(currentItemCode)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "El código SAP no puede cambiarse porque el artículo ya está utilizado. Cree el código correcto y desactive el anterior.",
            });
          }
        }
      }
      if (input.financialGroupCode) {
        const currentFinancialGroupCode =
          await db.getArticleFinancialGroupCode(input.id);
        if (currentFinancialGroupCode !== input.financialGroupCode) {
          await assertActiveFinancialGroup(input.financialGroupCode);
        }
      }
      const projectId = input.tipoArticulo === 3 ? input.projectId ?? null : null;

      if (projectId) {
        const project = await db.getProjectById(projectId);
        if (!project) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Proyecto no encontrado",
          });
        }
      }

      const updateData: Parameters<typeof db.updateArticle>[1] = {
        itemCode: input.itemCode,
        description: input.description,
        itemGroup: input.itemGroup?.trim() || null,
        unit: input.unit?.trim() || null,
        brand: input.brand?.trim() || null,
        partNumber: input.partNumber?.trim() || null,
        tipoArticulo: input.tipoArticulo,
        projectId,
        isActive: input.isActive,
        allowsTaxWithholding: input.allowsTaxWithholding,
        updatedById: ctx.user.id,
      };
      if (input.appliesIsvRetention15 !== undefined) {
        updateData.appliesIsvRetention15 = input.appliesIsvRetention15;
      }
      if ("financialGroupCode" in input) {
        updateData.financialGroupCode = input.financialGroupCode || null;
      }
      if (!("itemCode" in input)) {
        delete updateData.itemCode;
      }
      if (!("description" in input)) {
        delete updateData.description;
      }
      if (!("itemGroup" in input)) {
        delete updateData.itemGroup;
      }
      if (!("unit" in input)) {
        delete updateData.unit;
      }
      if (!("brand" in input)) {
        delete updateData.brand;
      }
      if (!("partNumber" in input)) {
        delete updateData.partNumber;
      }

      try {
        return await db.updateArticle(input.id, updateData);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "No se pudo actualizar el artículo",
        });
      }
    }),

  create: protectedProcedure
    .input(
      z.object({
        // Accepted temporarily for compatibility with an older open client,
        // but ignored: the server always allocates the SAP code by group.
        itemCode: z.string().trim().max(50).optional(),
        description: articleDescriptionSchema,
        itemGroup: z.string().trim().min(1).max(255),
        unit: z.string().trim().min(1).max(50),
        financialGroupCode: z.string().trim().max(20).nullable().optional(),
        brand: z.string().trim().max(120).nullable().optional(),
        partNumber: z.string().trim().max(120).nullable().optional(),
        tipoArticulo: articleTypeSchema.default(1),
        projectId: z.number().int().positive().nullable().optional(),
        allowsTaxWithholding: z.boolean().default(true),
        appliesIsvRetention15: z.boolean().default(false),
        isActive: z.boolean().default(true),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanCreateArticles(ctx.user);
      await assertActiveFinancialGroup(input.financialGroupCode);
      const projectId = input.tipoArticulo === 3 ? input.projectId ?? null : null;

      if (projectId) {
        const project = await db.getProjectById(projectId);
        if (!project) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Proyecto no encontrado",
          });
        }
      }

      try {
        return await db.createArticle({
          description: input.description,
          itemGroup: input.itemGroup,
          unit: input.unit,
          financialGroupCode: input.financialGroupCode ?? null,
          brand: input.brand ?? null,
          partNumber: input.partNumber ?? null,
          tipoArticulo: input.tipoArticulo,
          projectId,
          allowsTaxWithholding: input.allowsTaxWithholding,
          appliesIsvRetention15: input.appliesIsvRetention15,
          isActive: input.isActive,
          createdById: ctx.user.id,
          updatedById: ctx.user.id,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error ? error.message : "No se pudo crear el artículo",
        });
      }
    }),

  resolveFixedAssetCode: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        itemCode: z.string().trim().min(1).max(50),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!canResolveFixedAssetArticles(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No tiene permisos para resolver activos fijos",
        });
      }

      try {
        return await db.resolveFixedAssetArticleCode({
          id: input.id,
          itemCode: input.itemCode,
          updatedById: ctx.user.id,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "No se pudo resolver el activo fijo",
        });
      }
    }),

  updateFixedAssetDetails: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        isLeasing: z.boolean().optional(),
        observation: z.string().trim().max(1000).nullable().optional(),
        assetDetail: fixedAssetDetailSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!canResolveFixedAssetArticles(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No tiene permisos para editar datos del activo fijo",
        });
      }

      try {
        return await db.updateFixedAssetArticleDetails({
          ...input,
          updatedById: ctx.user.id,
        });
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            error instanceof Error
              ? error.message
              : "No se pudo actualizar el activo fijo",
        });
      }
    }),
});
