import { trpc } from "@/lib/trpc";
import { ArticleCostHistoryDialog } from "@/components/ArticleCostHistoryDialog";
import {
  formatArticleCostDate,
  formatArticleUnitCost,
  isAvailableArticleCost,
  type ArticleLatestCostView,
} from "@/lib/article-costs";
import { canViewArticleCosts } from "@shared/article-costs";
import { roundDecimalAmount } from "@shared/money";
import { isPurchaseOrderNonInventoryLine } from "@shared/receipt-inventory";
import { buildDatedExcelFileName, downloadExcel } from "@/lib/excel-export";
import {
  buildFixedAssetsExportColumns,
  collectFixedAssetsExport,
} from "@/lib/fixed-assets-export";
import { useAuth } from "@/_core/hooks/useAuth";
import { isProcurementApproverRole } from "@shared/buildreq-roles";
import {
  normalizeArticleDescription,
  uppercaseArticleDescription,
} from "@shared/article-descriptions";
import {
  formatProjectLabel,
  getArticleProjectLabel,
} from "@shared/article-project-label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  FinancialGroupCombobox,
  type FinancialGroupOption,
} from "@/components/FinancialGroupCombobox";
import { UnitCombobox } from "@/components/UnitCombobox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  ASSET_CONDITION_LABELS,
  ASSET_CONDITION_VALUES,
  isProvisionalFixedAssetCode,
  type AssetCondition,
} from "@shared/fixed-assets";
import {
  Download,
  Eye,
  History,
  PackageSearch,
  Pencil,
  Plus,
  Save,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";

type ArticleType = 1 | 2 | 3;

type AuditUser = {
  id: number;
  name?: string | null;
  email?: string | null;
};

type ArticleRecord = {
  id: number;
  itemCode: string;
  description: string;
  itemGroup?: string | null;
  unit?: string | null;
  financialGroupCode?: string | null;
  financialGroupDescription?: string | null;
  financialN2?: string | null;
  financialN4?: string | null;
  brand?: string | null;
  partNumber?: string | null;
  tipoArticulo: number;
  projectId?: number | null;
  projectCode?: string | null;
  projectName?: string | null;
  temporaryItemCode?: string | null;
  fixedAssetStatus?: string | null;
  fixedAssetSerialNumber?: string | null;
  fixedAssetCondition?: string | null;
  fixedAssetColor?: string | null;
  fixedAssetModel?: string | null;
  fixedAssetBrand?: string | null;
  fixedAssetChassisSeries?: string | null;
  fixedAssetMotorSeries?: string | null;
  fixedAssetPlateOrCode?: string | null;
  fixedAssetIsLeasing?: boolean | null;
  fixedAssetObservation?: string | null;
  allowsTaxWithholding: boolean;
  appliesIsvRetention15: boolean;
  isActive: boolean;
  createdAt?: string | Date | null;
  updatedAt?: string | Date | null;
  createdById?: number | null;
  updatedById?: number | null;
  createdBy?: AuditUser | null;
  updatedBy?: AuditUser | null;
  lastCost?: ArticleLatestCostView | null;
};

function isInventoryArticle(article: ArticleRecord) {
  return !isPurchaseOrderNonInventoryLine({ catalogItem: article });
}

function getLastCost(article: ArticleRecord) {
  return isInventoryArticle(article) && isAvailableArticleCost(article.lastCost)
    ? article.lastCost
    : null;
}

function ArticleCostReference({ article }: { article: ArticleRecord }) {
  const cost = getLastCost(article);
  if (!cost) {
    return <span className="text-sm text-muted-foreground">No disponible</span>;
  }
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="font-semibold tabular-nums">
          {formatArticleUnitCost(cost.unitCostHnl)}
          {cost.unit ? " / " + cost.unit : ""}
        </span>
        {cost.status === "provisional" && (
          <Badge
            variant="outline"
            className="border-amber-300 text-amber-700 dark:text-amber-300"
          >
            Provisional
          </Badge>
        )}
      </span>
      <span className="text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
        {cost.supplierName || "Sin proveedor"} ·{" "}
        {formatArticleCostDate(cost.effectiveDate)}
      </span>
    </>
  );
}

type ProjectOption = {
  id: number;
  code?: string | null;
  name?: string | null;
  status?: string | null;
};

type FixedAssetDetailDraft = {
  serialNumber: string;
  condition: AssetCondition;
  color: string;
  model: string;
  brand: string;
  chassisSeries: string;
  motorSeries: string;
  plateOrCode: string;
};

type ArticleCreateFormState = {
  description: string;
  itemGroup: string;
  unit: string;
  financialGroupCode: string;
  brand: string;
  partNumber: string;
  tipoArticulo: ArticleType;
  projectId: string;
  allowsTaxWithholding: boolean;
  appliesIsvRetention15: boolean;
  isActive: boolean;
};

const PAGE_SIZE = 25;
const EXPORT_PAGE_SIZE = 200;

const ARTICLE_TYPE_LABELS: Record<ArticleType, string> = {
  1: "Artículo",
  2: "Servicio",
  3: "Activo fijo",
};

const EMPTY_CREATE_ARTICLE_FORM: ArticleCreateFormState = {
  description: "",
  itemGroup: "",
  unit: "",
  financialGroupCode: "",
  brand: "",
  partNumber: "",
  tipoArticulo: 1,
  projectId: "none",
  allowsTaxWithholding: true,
  appliesIsvRetention15: false,
  isActive: true,
};

function buildPageItems(currentPage: number, totalPages: number) {
  if (totalPages <= 1) return [1];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  if (currentPage <= 3) {
    return [1, 2, 3, 4, "ellipsis", totalPages] as const;
  }

  if (currentPage >= totalPages - 2) {
    return [
      1,
      "ellipsis",
      totalPages - 3,
      totalPages - 2,
      totalPages - 1,
      totalPages,
    ] as const;
  }

  return [
    1,
    "ellipsis",
    currentPage - 1,
    currentPage,
    currentPage + 1,
    "ellipsis",
    totalPages,
  ] as const;
}

function parseArticleType(value: string): ArticleType | undefined {
  const numeric = Number(value);
  return numeric === 1 || numeric === 2 || numeric === 3 ? numeric : undefined;
}

function getArticleTypeLabel(value: number | null | undefined) {
  if (value === 1 || value === 2 || value === 3) {
    return ARTICLE_TYPE_LABELS[value];
  }
  return "Sin tipo";
}

function formatAuditUserLabel(user?: AuditUser | null) {
  return user?.name?.trim?.() || user?.email?.trim?.() || "-";
}

function formatAuditDateTime(value?: string | Date | null) {
  if (!value) return "-";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("es-HN", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

function getFixedAssetStatusLabel(status: string | null | undefined) {
  if (status === "pendiente") return "Pendiente código real";
  if (status === "resuelto") return "Código resuelto";
  return null;
}

function buildFixedAssetDraft(article?: ArticleRecord | null): FixedAssetDetailDraft {
  return {
    serialNumber: article?.fixedAssetSerialNumber ?? "",
    condition: ASSET_CONDITION_VALUES.includes(
      article?.fixedAssetCondition as AssetCondition
    )
      ? (article?.fixedAssetCondition as AssetCondition)
      : "nuevo",
    color: article?.fixedAssetColor ?? "",
    model: article?.fixedAssetModel ?? "",
    brand: article?.fixedAssetBrand ?? "",
    chassisSeries: article?.fixedAssetChassisSeries ?? "",
    motorSeries: article?.fixedAssetMotorSeries ?? "",
    plateOrCode: article?.fixedAssetPlateOrCode ?? "",
  };
}

function buildFixedAssetSearchBadges(article: ArticleRecord) {
  if (article.tipoArticulo !== 3) return [];
  return [
    article.fixedAssetSerialNumber
      ? `Serie ${article.fixedAssetSerialNumber}`
      : null,
    article.fixedAssetPlateOrCode
      ? `Placa ${article.fixedAssetPlateOrCode}`
      : null,
    article.fixedAssetChassisSeries
      ? `Chasis ${article.fixedAssetChassisSeries}`
      : null,
    article.fixedAssetMotorSeries
      ? `Motor ${article.fixedAssetMotorSeries}`
      : null,
    article.fixedAssetBrand ? `Marca activo ${article.fixedAssetBrand}` : null,
    article.fixedAssetModel ? `Modelo ${article.fixedAssetModel}` : null,
  ].filter(Boolean) as string[];
}

export default function Articulos() {
  const { user } = useAuth();
  const [location] = useLocation();
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [activeFilter, setActiveFilter] = useState("active");
  const [withholdingFilter, setWithholdingFilter] = useState("all");
  const [fixedAssetStatusFilter, setFixedAssetStatusFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createForm, setCreateForm] =
    useState<ArticleCreateFormState>(EMPTY_CREATE_ARTICLE_FORM);
  const [selectedArticle, setSelectedArticle] = useState<ArticleRecord | null>(
    null
  );
  const [editItemCode, setEditItemCode] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editItemGroup, setEditItemGroup] = useState("");
  const [editUnit, setEditUnit] = useState("");
  const [editType, setEditType] = useState<ArticleType>(1);
  const [editBrand, setEditBrand] = useState("");
  const [editFinancialGroupCode, setEditFinancialGroupCode] = useState("");
  const [editPartNumber, setEditPartNumber] = useState("");
  const [editActive, setEditActive] = useState(true);
  const [editProjectId, setEditProjectId] = useState("none");
  const [editAppliesIsvRetention15, setEditAppliesIsvRetention15] = useState(false);
  const [editAllowsTaxWithholding, setEditAllowsTaxWithholding] =
    useState(true);
  const [realItemCode, setRealItemCode] = useState("");
  const [fixedAssetDetailDraft, setFixedAssetDetailDraft] =
    useState<FixedAssetDetailDraft>(() => buildFixedAssetDraft());
  const [fixedAssetObservationDraft, setFixedAssetObservationDraft] =
    useState("");
  const [fixedAssetIsLeasingDraft, setFixedAssetIsLeasingDraft] =
    useState(false);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExportingFixedAssets, setIsExportingFixedAssets] = useState(false);
  const exportInProgressRef = useRef(false);
  const isExportingAnyExcel = isExportingExcel || isExportingFixedAssets;
  const [costHistoryArticleId, setCostHistoryArticleId] = useState<number | null>(
    null
  );

  const buildreqRole = (user as any)?.buildreqRole || "";
  const isProcurementApprover = isProcurementApproverRole(buildreqRole);
  const isPendingFixedAssetsView = location.startsWith(
    "/activos-fijos-pendientes"
  );
  const canViewCosts = !isPendingFixedAssetsView && canViewArticleCosts(user);
  const canManage =
    !isProcurementApprover &&
    (user?.role === "admin" ||
      buildreqRole === "jefe_bodega_central" ||
      buildreqRole === "administracion_central");
  const canCreate =
    !isProcurementApprover &&
    (user?.role === "admin" ||
      buildreqRole === "jefe_bodega_central" ||
      buildreqRole === "administracion_central");
  const canResolveFixedAssets =
    !isProcurementApprover &&
    (user?.role === "admin" ||
      buildreqRole === "jefe_bodega_central" ||
      buildreqRole === "contable");
  const canViewArticleAttributes = Boolean(user?.role === "admin" || buildreqRole);
  const selectedArticleIsPendingFixedAsset = Boolean(
    selectedArticle?.fixedAssetStatus === "pendiente" &&
      selectedArticle?.temporaryItemCode
  );
  const isResolvingSelectedArticle = Boolean(
    selectedArticleIsPendingFixedAsset && canResolveFixedAssets
  );
  const canEditSelectedArticleCatalog = Boolean(
    canManage && !isResolvingSelectedArticle
  );
  const canEditSelectedFixedAssetDetails = Boolean(
    selectedArticle?.tipoArticulo === 3 && canResolveFixedAssets
  );
  const isSelectedArticleReadOnly = Boolean(
    selectedArticle &&
      !isResolvingSelectedArticle &&
      !canEditSelectedArticleCatalog
  );

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 250);

    return () => window.clearTimeout(timeoutId);
  }, [search]);

  useEffect(() => {
    if (isPendingFixedAssetsView) {
      setTypeFilter("3");
      setActiveFilter("active");
      setWithholdingFilter("all");
      setFixedAssetStatusFilter("pendiente");
      return;
    }

    setTypeFilter("all");
    setActiveFilter("active");
    setWithholdingFilter("all");
    setFixedAssetStatusFilter("all");
  }, [isPendingFixedAssetsView]);

  useEffect(() => {
    setPage(1);
  }, [
    debouncedSearch,
    typeFilter,
    activeFilter,
    withholdingFilter,
    fixedAssetStatusFilter,
  ]);

  const listInput = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      tipoArticulo:
        isPendingFixedAssetsView || fixedAssetStatusFilter !== "all"
          ? 3
          : parseArticleType(typeFilter),
      isActive:
        isPendingFixedAssetsView
          ? true
          : activeFilter === "all"
            ? undefined
            : activeFilter === "active",
      allowsTaxWithholding:
        withholdingFilter === "withholding" ? true
          : withholdingFilter === "no-withholding" ? false : undefined,
      appliesIsvRetention15:
        withholdingFilter === "rt15" ? true
          : withholdingFilter === "no-rt15" ? false : undefined,
      fixedAssetStatus:
        isPendingFixedAssetsView
          ? "pendiente"
          : fixedAssetStatusFilter === "all"
            ? undefined
            : (fixedAssetStatusFilter as "pendiente" | "resuelto"),
      temporaryOnly:
        isPendingFixedAssetsView || fixedAssetStatusFilter !== "all"
          ? true
          : undefined,
      page,
      pageSize: PAGE_SIZE,
    }),
    [
      activeFilter,
      debouncedSearch,
      fixedAssetStatusFilter,
      isPendingFixedAssetsView,
      page,
      typeFilter,
      withholdingFilter,
    ]
  );

  const {
    data,
    isLoading,
    isFetching,
    isPlaceholderData,
    error,
    refetch,
  } =
    trpc.articles.list.useQuery(listInput, {
      placeholderData: (previousData) => previousData,
      staleTime: canViewCosts ? 0 : 30_000,
    });

  const { data: projectsData } = trpc.projects.list.useQuery({});
  const { data: financialGroupOptionsData } =
    trpc.financialGroups.activeOptions.useQuery();
  const financialGroupOptions = (financialGroupOptionsData ??
    []) as FinancialGroupOption[];

  useEffect(() => {
    if (isPlaceholderData) return;
    if (data?.page && data.page !== page) {
      setPage(data.page);
    }
  }, [data?.page, isPlaceholderData, page]);

  const createMutation = trpc.articles.create.useMutation({
    onSuccess: article => {
      toast.success(`Artículo ${article.itemCode} creado`);
      utils.articles.list.invalidate();
      setCreateDialogOpen(false);
      setCreateForm(EMPTY_CREATE_ARTICLE_FORM);
    },
    onError: (e) => toast.error(e.message),
  });
  const updateMutation = trpc.articles.update.useMutation({
    onSuccess: () => {
      toast.success("Artículo actualizado");
      void utils.articles.list.invalidate();
      void utils.invoices.invalidate();
      setSelectedArticle(null);
    },
    onError: (e) => toast.error(e.message),
  });
  const resolveFixedAssetMutation = trpc.articles.resolveFixedAssetCode.useMutation({
    onSuccess: () => {
      toast.success("Código real actualizado");
      utils.articles.list.invalidate();
      utils.purchaseOrders.list.invalidate();
      setSelectedArticle(null);
      setRealItemCode("");
    },
    onError: (e) => toast.error(e.message),
  });
  const updateFixedAssetDetailsMutation =
    trpc.articles.updateFixedAssetDetails.useMutation({
      onSuccess: article => {
        toast.success("Datos del activo fijo actualizados");
        setSelectedArticle(article as ArticleRecord);
        setFixedAssetDetailDraft(buildFixedAssetDraft(article as ArticleRecord));
        setFixedAssetObservationDraft(
          String((article as ArticleRecord).fixedAssetObservation ?? "")
        );
        setFixedAssetIsLeasingDraft(
          (article as ArticleRecord).fixedAssetIsLeasing === true
        );
        utils.articles.list.invalidate();
        utils.purchaseOrders.list.invalidate();
      },
      onError: e => toast.error(e.message),
    });

  const items = data?.items ?? [];
  const projectOptions = useMemo(
    () => ((projectsData ?? []) as ProjectOption[]),
    [projectsData]
  );
  const projectById = useMemo(
    () =>
      new Map(projectOptions.map((project) => [project.id, project] as const)),
    [projectOptions]
  );
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  const currentPage = page;
  const rangeStart = total === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const rangeEnd = total === 0 ? 0 : Math.min(currentPage * PAGE_SIZE, total);
  const pageItems = useMemo(
    () => buildPageItems(currentPage, totalPages),
    [currentPage, totalPages]
  );

  const openEditDialog = (article: ArticleRecord) => {
    setSelectedArticle(article);
    setEditItemCode(article.itemCode);
    setEditDescription(article.description);
    setEditItemGroup(article.itemGroup ?? "");
    setEditUnit(article.unit ?? "");
    setEditType(parseArticleType(String(article.tipoArticulo)) ?? 1);
    setEditBrand(article.brand ?? "");
    setEditFinancialGroupCode(article.financialGroupCode ?? "");
    setEditPartNumber(article.partNumber ?? "");
    setEditProjectId(article.projectId ? String(article.projectId) : "none");
    setEditActive(article.isActive);
    setEditAllowsTaxWithholding(article.allowsTaxWithholding);
    setEditAppliesIsvRetention15(article.appliesIsvRetention15);
    setRealItemCode(article.fixedAssetStatus === "pendiente" ? "" : article.itemCode);
    setFixedAssetDetailDraft(buildFixedAssetDraft(article));
    setFixedAssetObservationDraft(article.fixedAssetObservation ?? "");
    setFixedAssetIsLeasingDraft(article.fixedAssetIsLeasing === true);
  };

  const submitCreate = () => {
    if (!canCreate) {
      toast.error("No tiene permisos para crear artículos");
      return;
    }
    if (
      !createForm.itemGroup.trim() ||
      !createForm.description.trim() ||
      !createForm.unit.trim()
    ) {
      toast.error(
        "El grupo SAP, la descripción y la unidad base son obligatorios"
      );
      return;
    }

    const selectedProjectId =
      createForm.projectId !== "none" ? Number(createForm.projectId) : null;

    createMutation.mutate({
      description: normalizeArticleDescription(createForm.description),
      itemGroup: createForm.itemGroup.trim(),
      unit: createForm.unit,
      financialGroupCode: createForm.financialGroupCode || null,
      brand: createForm.brand.trim() || null,
      partNumber: createForm.partNumber.trim() || null,
      tipoArticulo: createForm.tipoArticulo,
      projectId:
        createForm.tipoArticulo === 3 && selectedProjectId
          ? selectedProjectId
          : null,
      allowsTaxWithholding: createForm.allowsTaxWithholding,
      appliesIsvRetention15: createForm.appliesIsvRetention15,
      isActive: createForm.isActive,
    });
  };

  const updateFixedAssetDraftField = (
    field: keyof FixedAssetDetailDraft,
    value: string
  ) => {
    setFixedAssetDetailDraft(current => ({
      ...current,
      [field]: value,
    }));
  };

  const submitFixedAssetDetails = () => {
    if (!selectedArticle) return;
    if (selectedArticle.tipoArticulo !== 3) {
      toast.error("El artículo no es un activo fijo");
      return;
    }
    if (!canEditSelectedFixedAssetDetails) {
      toast.error("No tiene permisos para editar datos del activo fijo");
      return;
    }
    if (!fixedAssetDetailDraft.serialNumber.trim()) {
      toast.error("Ingrese el número de serie del activo");
      return;
    }

    updateFixedAssetDetailsMutation.mutate({
      id: selectedArticle.id,
      isLeasing: fixedAssetIsLeasingDraft,
      observation: fixedAssetObservationDraft.trim() || null,
      assetDetail: {
        serialNumber: fixedAssetDetailDraft.serialNumber.trim(),
        condition: fixedAssetDetailDraft.condition,
        color: fixedAssetDetailDraft.color.trim() || undefined,
        model: fixedAssetDetailDraft.model.trim() || undefined,
        brand: fixedAssetDetailDraft.brand.trim() || undefined,
        chassisSeries: fixedAssetDetailDraft.chassisSeries.trim() || undefined,
        motorSeries: fixedAssetDetailDraft.motorSeries.trim() || undefined,
        plateOrCode: fixedAssetDetailDraft.plateOrCode.trim() || undefined,
      },
    });
  };

  const submitUpdate = () => {
    if (!selectedArticle) return;
    if (
      selectedArticle.fixedAssetStatus === "pendiente" &&
      selectedArticle.temporaryItemCode &&
      canResolveFixedAssets
    ) {
      if (!realItemCode.trim()) {
        toast.error("Ingrese el código real del activo fijo");
        return;
      }
      if (isProvisionalFixedAssetCode(realItemCode, selectedArticle.temporaryItemCode)) {
        toast.error("Ingrese el código SAP definitivo del activo. El código ingresado es temporal.");
        return;
      }
      resolveFixedAssetMutation.mutate({
        id: selectedArticle.id,
        itemCode: realItemCode.trim(),
      });
      return;
    }
    if (!canManage) {
      toast.error("No tiene permisos para modificar artículos");
      return;
    }
    if (!editItemCode.trim() || !editDescription.trim()) {
      toast.error("Código y descripción son obligatorios");
      return;
    }

    const selectedProjectId =
      editProjectId !== "none" ? Number(editProjectId) : null;

    updateMutation.mutate({
      id: selectedArticle.id,
      itemCode: editItemCode.trim(),
      description: normalizeArticleDescription(editDescription),
      itemGroup: editItemGroup.trim() || null,
      unit: editUnit.trim() || null,
      financialGroupCode: editFinancialGroupCode || null,
      brand: editBrand.trim() || null,
      partNumber: editPartNumber.trim() || null,
      tipoArticulo: editType,
      projectId: editType === 3 && selectedProjectId ? selectedProjectId : null,
      isActive: editActive,
      allowsTaxWithholding: editAllowsTaxWithholding,
      appliesIsvRetention15: editAppliesIsvRetention15,
    });
  };

  const exportArticlesExcel = async () => {
    if (total === 0 || exportInProgressRef.current) return;

    exportInProgressRef.current = true;

    setIsExportingExcel(true);
    try {
      const rows: ArticleRecord[] = [];
      let nextPage = 1;
      let totalPagesToFetch = Math.max(1, Math.ceil(total / EXPORT_PAGE_SIZE));

      while (nextPage <= totalPagesToFetch) {
        const pageData = await utils.articles.list.fetch({
          ...listInput,
          page: nextPage,
          pageSize: EXPORT_PAGE_SIZE,
        });

        rows.push(...((pageData.items ?? []) as ArticleRecord[]));
        totalPagesToFetch = pageData.totalPages ?? totalPagesToFetch;
        nextPage += 1;
      }

      await downloadExcel(
        buildDatedExcelFileName(
          isPendingFixedAssetsView ? "activos-fijos-pendientes" : "articulos"
        ),
        isPendingFixedAssetsView ? "Activos fijos pendientes" : "Articulos",
        [
          { header: "Código", value: row => row.itemCode, width: 16 },
          { header: "Descripción", value: row => row.description, width: 42 },
          { header: "Grupo", value: row => row.itemGroup || "" },
          { header: "Unidad base", value: row => row.unit || "" },
          ...(canViewCosts
            ? [
                {
                  header: "Último costo (L)",
                  value: (row: ArticleRecord) => {
                    const cost = getLastCost(row);
                    return cost ? roundDecimalAmount(cost.unitCostHnl, 4) : "";
                  },
                  numFmt: "0.0000",
                  width: 16,
                },
                {
                  header: "Proveedor del último costo",
                  value: (row: ArticleRecord) => {
                    const cost = getLastCost(row);
                    return cost ? cost.supplierName || "Sin proveedor" : "";
                  },
                  width: 36,
                },
                {
                  header: "Fecha del último costo",
                  value: (row: ArticleRecord) => {
                    const cost = getLastCost(row);
                    return cost ? formatArticleCostDate(cost.effectiveDate) : "";
                  },
                  width: 18,
                },
              ]
            : []),
          { header: "Código nivel 2", value: row => row.financialN2 ?? "" },
          { header: "Código nivel 4", value: row => row.financialN4 ?? "" },
          {
            header: "Grupo financiero",
            value: row => row.financialGroupDescription || "",
            width: 42,
          },
          { header: "Marca", value: row => row.brand || "" },
          { header: "No. parte", value: row => row.partNumber || "" },
          {
            header: "Tipo",
            value: row => getArticleTypeLabel(row.tipoArticulo),
          },
          {
            header: "Proyecto",
            value: row => getArticleProjectLabel(row, projectById),
            width: 36,
          },
          {
            header: "Estado",
            value: row => (row.isActive ? "Activo" : "Inactivo"),
          },
          {
            header: "Aplica retención de ISV del 15 %",
            value: row => (row.appliesIsvRetention15 ? "Sí" : "No"),
            width: 30,
          },
          {
            header: "Permite otras retenciones",
            value: row => (row.allowsTaxWithholding ? "Permite" : "No permite"),
          },
          {
            header: "Creado por",
            value: row => formatAuditUserLabel(row.createdBy),
            width: 28,
          },
          {
            header: "Fecha creación",
            value: row => formatAuditDateTime(row.createdAt),
            width: 18,
          },
          {
            header: "Última modificación por",
            value: row => formatAuditUserLabel(row.updatedBy),
            width: 28,
          },
          {
            header: "Fecha última modificación",
            value: row => formatAuditDateTime(row.updatedAt),
            width: 22,
          },
          {
            header: "Estado activo fijo",
            value: row => getFixedAssetStatusLabel(row.fixedAssetStatus) || "",
          },
          {
            header: "Código temporal",
            value: row => row.temporaryItemCode || "",
          },
          {
            header: "Serie activo fijo",
            value: row => row.fixedAssetSerialNumber || "",
          },
          {
            header: "Condición activo fijo",
            value: row =>
              ASSET_CONDITION_VALUES.includes(
                row.fixedAssetCondition as AssetCondition
              )
                ? ASSET_CONDITION_LABELS[row.fixedAssetCondition as AssetCondition]
                : "",
          },
          { header: "Color", value: row => row.fixedAssetColor || "" },
          { header: "Modelo", value: row => row.fixedAssetModel || "" },
          {
            header: "Marca activo fijo",
            value: row => row.fixedAssetBrand || "",
          },
          {
            header: "Serie chasis",
            value: row => row.fixedAssetChassisSeries || "",
          },
          {
            header: "Serie motor",
            value: row => row.fixedAssetMotorSeries || "",
          },
          {
            header: "Placa/código",
            value: row => row.fixedAssetPlateOrCode || "",
          },
          {
            header: "Leasing",
            value: row => (row.fixedAssetIsLeasing ? "Sí" : "No"),
          },
          {
            header: "Observación",
            value: row => row.fixedAssetObservation || "",
            width: 42,
          },
        ],
        rows
      );

      toast.success(
        `Se exportaron ${rows.length.toLocaleString("es-HN")} registro(s)`
      );
    } catch {
      toast.error("No se pudo exportar el archivo Excel");
    } finally {
      exportInProgressRef.current = false;
      setIsExportingExcel(false);
    }
  };

  const fixedAssetExportTypeAllowed =
    listInput.tipoArticulo === undefined || listInput.tipoArticulo === 3;
  const fixedAssetExportFiltersPending =
    search.trim() !== debouncedSearch || isFetching || isPlaceholderData;
  const exportFixedAssetsExcel = async () => {
    if (
      exportInProgressRef.current ||
      !fixedAssetExportTypeAllowed ||
      fixedAssetExportFiltersPending ||
      isLoading ||
      error ||
      total === 0
    )
      return;

    exportInProgressRef.current = true;
    setIsExportingFixedAssets(true);
    try {
      const rows = await collectFixedAssetsExport(
        input => utils.articles.list.fetch(input),
        listInput
      );
      if (rows.length === 0) {
        toast.info(
          "No hay activos fijos que coincidan con los filtros actuales"
        );
        return;
      }
      await downloadExcel(
        buildDatedExcelFileName("activos-fijos-formato"),
        "Formato",
        buildFixedAssetsExportColumns(projectById),
        rows
      );
      toast.success(
        `Se exportaron ${rows.length.toLocaleString("es-HN")} activo(s) fijo(s)`
      );
    } catch {
      toast.error("No se pudo exportar el Excel de activos fijos");
    } finally {
      exportInProgressRef.current = false;
      setIsExportingFixedAssets(false);
    }
  };


  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1>
            {isPendingFixedAssetsView ? "Activos fijos pendientes" : "Artículos"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {error
              ? "No fue posible cargar los artículos"
              : isFetching && !isLoading
                ? "Actualizando resultados..."
              : isPendingFixedAssetsView
                ? `${total.toLocaleString("es-HN")} activo(s) fijo(s) pendiente(s) de código real`
                : `${total.toLocaleString("es-HN")} registros encontrados`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={() => void exportArticlesExcel()}
            disabled={
              isLoading || Boolean(error) || total === 0 || isExportingAnyExcel
            }
            className="gap-2"
          >
            <Download className="h-4 w-4" />
            {isExportingExcel ? "Exportando..." : "Exportar Excel"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void exportFixedAssetsExcel()}
            disabled={
              isLoading ||
              Boolean(error) ||
              total === 0 ||
              isExportingAnyExcel ||
              !fixedAssetExportTypeAllowed ||
              fixedAssetExportFiltersPending
            }
            title={
              !fixedAssetExportTypeAllowed
                ? "Selecciona Todos los tipos o Activo fijo para exportar activos fijos"
                : "Exporta todos los activos fijos que coinciden con los filtros actuales"
            }
            className="gap-2"
          >
            <Download aria-hidden="true" className="h-4 w-4" />
            {isExportingFixedAssets
              ? "Exportando activos fijos..."
              : "Exportar activos fijos"}
          </Button>
          {canCreate ? (
            <Button onClick={() => setCreateDialogOpen(true)} className="gap-2">
              <Plus className="h-4 w-4" />
              Crear artículo
            </Button>
          ) : null}
        </div>
      </div>

      <div
        className={
          isPendingFixedAssetsView
            ? "grid grid-cols-1 gap-3 md:grid-cols-[minmax(240px,1fr)_160px]"
            : "grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-[minmax(240px,1fr)_180px_160px_190px_210px]"
        }
      >
        <div className={isPendingFixedAssetsView ? "relative" : "relative md:col-span-2 xl:col-span-4 2xl:col-span-1"}>
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={
              isPendingFixedAssetsView
                ? "Buscar código, descripción, serie, placa, chasis, motor, marca o modelo"
                : "Buscar código, descripción, marca, parte, serie, placa, chasis o motor"
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>

        {!isPendingFixedAssetsView ? (
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Tipo de artículo" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos los tipos</SelectItem>
              <SelectItem value="1">Artículo</SelectItem>
              <SelectItem value="2">Servicio</SelectItem>
              <SelectItem value="3">Activo fijo</SelectItem>
            </SelectContent>
          </Select>
        ) : null}

        <Select
          value={isPendingFixedAssetsView ? "active" : activeFilter}
          onValueChange={setActiveFilter}
          disabled={isPendingFixedAssetsView}
        >
          <SelectTrigger>
            <SelectValue placeholder="Estado" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Activos</SelectItem>
            <SelectItem value="inactive">Inactivos</SelectItem>
            <SelectItem value="all">Todos</SelectItem>
          </SelectContent>
        </Select>

        {!isPendingFixedAssetsView ? (
          <>
            <Select value={withholdingFilter} onValueChange={setWithholdingFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Retenciones" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas las retenciones</SelectItem>
                <SelectItem value="rt15">Con retención ISV 15 %</SelectItem>
                <SelectItem value="no-rt15">Sin retención ISV 15 %</SelectItem>
                <SelectItem value="withholding">Permiten otras retenciones</SelectItem>
                <SelectItem value="no-withholding">Sin otras retenciones</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={fixedAssetStatusFilter}
              onValueChange={setFixedAssetStatusFilter}
            >
              <SelectTrigger>
                <SelectValue placeholder="Activos fijos" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos los estados</SelectItem>
                <SelectItem value="pendiente">Pendiente código real</SelectItem>
                <SelectItem value="resuelto">Código resuelto</SelectItem>
              </SelectContent>
            </Select>
          </>
        ) : null}
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-muted-foreground">
              Cargando artículos...
            </div>
          ) : error ? (
            <div className="p-8 text-center">
              <PackageSearch className="mx-auto mb-3 h-12 w-12 text-destructive/50" />
              <p className="mb-1 font-medium text-foreground">
                No se pudo cargar el catálogo
              </p>
              <p className="mb-4 text-sm text-muted-foreground">
                {error.message || "Ocurrió un error consultando la base de datos."}
              </p>
              <Button variant="outline" onClick={() => void refetch()}>
                Reintentar
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center">
              <PackageSearch className="mx-auto mb-3 h-12 w-12 text-muted-foreground/30" />
              <p className="text-muted-foreground">
                {isPendingFixedAssetsView
                  ? "No hay activos fijos pendientes"
                  : "No se encontraron artículos"}
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Código
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Descripción
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Grupo
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Unidad base
                      </th>
                      {canViewCosts && (
                        <th className="min-w-[170px] p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Último costo
                        </th>
                      )}
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Grupo financiero
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Tipo
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Estado
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Retención ISV 15 %
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Otras retenciones
                      </th>
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Auditoría
                      </th>
                      {canViewArticleAttributes ? (
                        <th className="p-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Acciones
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((article: ArticleRecord) => {
                      const fixedAssetStatusLabel = getFixedAssetStatusLabel(
                        article.fixedAssetStatus
                      );
                      const canResolveArticle = Boolean(
                        canResolveFixedAssets &&
                          article.fixedAssetStatus === "pendiente" &&
                          article.temporaryItemCode
                      );
                      const actionLabel = canResolveArticle
                        ? "Resolver"
                        : canManage
                          ? "Editar"
                          : "Ver";
                      const ActionIcon = canResolveArticle || canManage
                        ? Pencil
                        : Eye;
                      return (
                      <tr
                        key={article.id}
                        className="border-b border-border transition-colors last:border-0 hover:bg-muted/30"
                      >
                        <td className="p-3 font-mono text-xs">
                          <div>{article.itemCode}</div>
                          {article.temporaryItemCode &&
                          article.temporaryItemCode !== article.itemCode ? (
                            <div className="mt-1 text-[11px] text-muted-foreground">
                              Temp: {article.temporaryItemCode}
                            </div>
                          ) : null}
                        </td>
                        <td className="max-w-[520px] p-3">
                          <div className="font-medium">{article.description}</div>
                          {article.brand || article.partNumber ? (
                            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                              {article.brand ? (
                                <span>Marca: {article.brand}</span>
                              ) : null}
                              {article.partNumber ? (
                                <span>No. parte: {article.partNumber}</span>
                              ) : null}
                            </div>
                          ) : null}
                          {article.temporaryItemCode ||
                          buildFixedAssetSearchBadges(article).length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {fixedAssetStatusLabel ? (
                                <Badge
                                  variant="outline"
                                  className={
                                    article.fixedAssetStatus === "pendiente"
                                      ? "border-amber-300 text-amber-700"
                                      : "border-emerald-300 text-emerald-700"
                                  }
                                >
                                  {fixedAssetStatusLabel}
                                </Badge>
                              ) : null}
                              {article.fixedAssetIsLeasing ? (
                                <Badge variant="outline">Leasing</Badge>
                              ) : null}
                              {buildFixedAssetSearchBadges(article).map(label => (
                                <Badge key={label} variant="outline">
                                  {label}
                                </Badge>
                              ))}
                            </div>
                          ) : null}
                        </td>
                        <td className="p-3 text-xs text-muted-foreground">
                          {article.itemGroup || "-"}
                        </td>
                        <td className="p-3 text-xs text-muted-foreground">
                          {article.unit || "-"}
                        </td>
                        {canViewCosts && (
                          <td className="p-2">
                            {isInventoryArticle(article) ? (
                              <Button
                                type="button"
                                variant="ghost"
                                data-testid={`article-last-cost-${article.id}`}
                                aria-label={`Ver historial de costos de ${article.itemCode}`}
                                className="h-auto w-full max-w-[230px] flex-col items-start gap-1 whitespace-normal p-2 text-left"
                                onClick={() => setCostHistoryArticleId(article.id)}
                              >
                                <ArticleCostReference article={article} />
                                <span className="flex items-center gap-1 text-xs text-primary">
                                  <History aria-hidden="true" className="size-3" />
                                  Ver historial
                                </span>
                              </Button>
                            ) : (
                              <span className="px-2 text-xs text-muted-foreground">
                                No aplica
                              </span>
                            )}
                          </td>
                        )}
                        <td className="max-w-[360px] p-3 text-xs text-muted-foreground">
                          {article.financialGroupDescription || "-"}
                          {article.financialN4 && <div className="font-mono">N2 {article.financialN2} · N4 {article.financialN4}</div>}
                        </td>
                        <td className="p-3">
                          <Badge variant="outline">
                            {getArticleTypeLabel(article.tipoArticulo)}
                          </Badge>
                        </td>
                        <td className="p-3">
                          <Badge
                            variant="outline"
                            className={
                              article.isActive
                                ? "border-emerald-300 text-emerald-700"
                                : "border-muted-foreground/30 text-muted-foreground"
                            }
                          >
                            {article.isActive ? "Activo" : "Inactivo"}
                          </Badge>
                        </td>
                        <td className="p-3">{article.appliesIsvRetention15 ? "Sí" : "No"}</td>
                        <td className="p-3">
                          <Badge
                            variant="outline"
                            className={
                              article.allowsTaxWithholding
                                ? "border-emerald-300 text-emerald-700"
                                : "border-amber-300 text-amber-700"
                            }
                          >
                            {article.allowsTaxWithholding
                              ? "Permite"
                              : "No permite"}
                          </Badge>
                        </td>
                        <td className="min-w-[220px] p-3 text-xs text-muted-foreground">
                          <div>
                            <span className="font-medium text-foreground/70">
                              Creado:
                            </span>{" "}
                            {formatAuditUserLabel(article.createdBy)}
                          </div>
                          <div>{formatAuditDateTime(article.createdAt)}</div>
                          <div className="mt-1">
                            <span className="font-medium text-foreground/70">
                              Última mod.:
                            </span>{" "}
                            {formatAuditUserLabel(article.updatedBy)}
                          </div>
                          <div>{formatAuditDateTime(article.updatedAt)}</div>
                        </td>
                        {canViewArticleAttributes ? (
                          <td className="p-3 text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openEditDialog(article)}
                            >
                              <ActionIcon className="mr-2 h-3.5 w-3.5" />
                              {actionLabel}
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col gap-4 border-t border-border px-4 py-4 xl:flex-row xl:items-center xl:justify-between">
                <p className="text-sm text-muted-foreground">
                  Mostrando {rangeStart.toLocaleString("es-HN")} a{" "}
                  {rangeEnd.toLocaleString("es-HN")} de{" "}
                  {total.toLocaleString("es-HN")} registros
                </p>
                <Pagination className="mx-0 min-w-0 w-full justify-start xl:w-auto xl:justify-end">
                  <PaginationContent className="max-w-full flex-wrap justify-start xl:justify-end">
                    <PaginationItem>
                      <PaginationPrevious
                        href="#"
                        onClick={(event) => {
                          event.preventDefault();
                          if (currentPage <= 1) return;
                          setPage((value) => Math.max(value - 1, 1));
                        }}
                        className={
                          currentPage <= 1 ? "pointer-events-none opacity-50" : ""
                        }
                      />
                    </PaginationItem>

                    {pageItems.map((pageItem, index) => (
                      <PaginationItem key={`${pageItem}-${index}`}>
                        {pageItem === "ellipsis" ? (
                          <PaginationEllipsis />
                        ) : (
                          <PaginationLink
                            href="#"
                            isActive={pageItem === currentPage}
                            onClick={(event) => {
                              event.preventDefault();
                              setPage(pageItem);
                            }}
                          >
                            {pageItem}
                          </PaginationLink>
                        )}
                      </PaginationItem>
                    ))}

                    <PaginationItem>
                      <PaginationNext
                        href="#"
                        onClick={(event) => {
                          event.preventDefault();
                          if (currentPage >= totalPages) return;
                          setPage((value) => Math.min(value + 1, totalPages));
                        }}
                        className={
                          currentPage >= totalPages
                            ? "pointer-events-none opacity-50"
                            : ""
                        }
                      />
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {canViewCosts && costHistoryArticleId !== null && (
        <ArticleCostHistoryDialog
          articleId={costHistoryArticleId}
          open
          onOpenChange={open => {
            if (!open) setCostHistoryArticleId(null);
          }}
        />
      )}

      <Dialog
        open={createDialogOpen}
        onOpenChange={(open) => {
          setCreateDialogOpen(open);
          if (!open) setCreateForm(EMPTY_CREATE_ARTICLE_FORM);
        }}
      >
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Crear artículo</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">Código SAP</Label>
                <Input
                  value="Automático al guardar"
                  disabled
                  aria-label="Código SAP generado automáticamente"
                />
                <p className="text-xs text-muted-foreground">
                  Se asignará la siguiente secuencia disponible del grupo.
                </p>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Grupo SAP *</Label>
                <Input
                  value={createForm.itemGroup}
                  onChange={(event) =>
                    setCreateForm((form) => ({
                      ...form,
                      itemGroup: event.target.value,
                    }))
                  }
                  placeholder="Ej. 0905 - REPUESTOS INDIVIDUALES"
                />
                <p className="text-xs text-muted-foreground">
                  Debe comenzar con los 4 dígitos que formarán el código SAP.
                </p>
              </div>
              <div className="space-y-1 md:col-span-2">
                <Label className="text-xs">Grupo financiero</Label>
                <FinancialGroupCombobox
                  options={financialGroupOptions}
                  value={createForm.financialGroupCode}
                  onChange={financialGroupCode =>
                    setCreateForm(form => ({
                      ...form,
                      financialGroupCode: financialGroupCode ?? "",
                    }))
                  }
                />
              </div>
              <div className="space-y-1 md:col-span-2">
                <Label className="text-xs">Descripción *</Label>
                <Textarea
                  rows={2}
                  value={createForm.description}
                  onChange={(event) =>
                    setCreateForm((form) => ({
                      ...form,
                      description: uppercaseArticleDescription(
                        event.target.value
                      ),
                    }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Marca</Label>
                <Input
                  value={createForm.brand}
                  onChange={(event) =>
                    setCreateForm((form) => ({
                      ...form,
                      brand: event.target.value,
                    }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">
                  Número de parte / código de bodega
                </Label>
                <Input
                  value={createForm.partNumber}
                  onChange={(event) =>
                    setCreateForm((form) => ({
                      ...form,
                      partNumber: event.target.value,
                    }))
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_1fr_180px_220px]">
              <div className="space-y-1">
                <Label className="text-xs">Tipo</Label>
                <Select
                  value={String(createForm.tipoArticulo)}
                  onValueChange={(value) => {
                    const tipoArticulo = parseArticleType(value) ?? 1;
                    setCreateForm((form) => ({
                      ...form,
                      tipoArticulo,
                      projectId:
                        tipoArticulo === 3 ? form.projectId : "none",
                    }));
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">Artículo</SelectItem>
                    <SelectItem value="2">Servicio</SelectItem>
                    <SelectItem value="3">Activo fijo</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Unidad base *</Label>
                <UnitCombobox
                  value={createForm.unit}
                  onChange={unit =>
                    setCreateForm(form => ({ ...form, unit }))
                  }
                />
              </div>
              <div className="flex items-center justify-between rounded-md border p-3">
                <Label className="text-sm">Activo</Label>
                <Switch
                  checked={createForm.isActive}
                  onCheckedChange={(isActive) =>
                    setCreateForm((form) => ({ ...form, isActive }))
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                <Label htmlFor="create-article-rt15" className="text-sm">Aplica retención de ISV del 15 %</Label>
                <Switch
                  id="create-article-rt15"
                  checked={createForm.appliesIsvRetention15}
                  onCheckedChange={appliesIsvRetention15 =>
                    setCreateForm(form => ({ ...form, appliesIsvRetention15 }))
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                <Label htmlFor="create-article-withholding" className="text-sm">Permite otras retenciones</Label>
                <Switch
                  id="create-article-withholding"
                  checked={createForm.allowsTaxWithholding}
                  onCheckedChange={(allowsTaxWithholding) =>
                    setCreateForm((form) => ({
                      ...form,
                      allowsTaxWithholding,
                    }))
                  }
                />
              </div>
            </div>

            {createForm.tipoArticulo === 3 ? (
              <div className="space-y-1">
                <Label className="text-xs">Proyecto del activo fijo</Label>
                <Select
                  value={createForm.projectId}
                  onValueChange={(projectId) =>
                    setCreateForm((form) => ({ ...form, projectId }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Seleccione proyecto" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sin proyecto asignado</SelectItem>
                    {projectOptions.map((project) => (
                      <SelectItem key={project.id} value={String(project.id)}>
                        {formatProjectLabel(project)}
                        {project.status && project.status !== "activo"
                          ? " (inactivo)"
                          : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            <div className="flex justify-end gap-2 border-t pt-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateDialogOpen(false)}
                disabled={createMutation.isPending}
              >
                Cancelar
              </Button>
              <Button
                type="button"
                onClick={submitCreate}
                disabled={createMutation.isPending}
              >
                <Plus className="mr-2 h-4 w-4" />
                {createMutation.isPending ? "Creando..." : "Crear artículo"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(selectedArticle)}
        onOpenChange={(open) => {
          if (!open) setSelectedArticle(null);
        }}
      >
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {isResolvingSelectedArticle
                ? "Resolver código de activo fijo"
                : canEditSelectedArticleCatalog
                  ? "Editar artículo"
                  : "Ver atributos del artículo"}
            </DialogTitle>
          </DialogHeader>

          {selectedArticle ? (
            <div className="space-y-4 pt-2">
              {canViewCosts && isInventoryArticle(selectedArticle) && (
                <section className="flex min-w-0 flex-col gap-1 rounded-md border bg-muted/20 p-3 text-sm">
                  <h3 className="text-xs text-muted-foreground">
                    Último costo unitario sin ISV
                  </h3>
                  <ArticleCostReference article={selectedArticle} />
                </section>
              )}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {isResolvingSelectedArticle ? "Código real" : "Código"}
                  </Label>
                  <Input
                    value={
                      isResolvingSelectedArticle
                        ? realItemCode
                        : canEditSelectedArticleCatalog
                          ? editItemCode
                          : selectedArticle.itemCode
                    }
                    onChange={(event) => {
                      if (isResolvingSelectedArticle) {
                        setRealItemCode(event.target.value);
                        return;
                      }
                      setEditItemCode(event.target.value);
                    }}
                    readOnly={
                      !isResolvingSelectedArticle &&
                      !canEditSelectedArticleCatalog
                    }
                    placeholder={
                      isResolvingSelectedArticle
                        ? "Ingrese el código real"
                        : "Código SAP"
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Grupo</Label>
                  <Input
                    value={
                      canEditSelectedArticleCatalog
                        ? editItemGroup
                        : selectedArticle.itemGroup || ""
                    }
                    disabled={!canEditSelectedArticleCatalog}
                    onChange={(event) => setEditItemGroup(event.target.value)}
                  />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label className="text-xs">Grupo financiero</Label>
                  <FinancialGroupCombobox
                    options={financialGroupOptions}
                    value={editFinancialGroupCode}
                    selectedDescription={
                      selectedArticle.financialGroupDescription
                    }
                    disabled={!canEditSelectedArticleCatalog}
                    onChange={financialGroupCode =>
                      setEditFinancialGroupCode(financialGroupCode ?? "")
                    }
                  />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label className="text-xs">Descripción</Label>
                  <Textarea
                    rows={2}
                    value={
                      canEditSelectedArticleCatalog
                        ? editDescription
                        : selectedArticle.description
                    }
                    disabled={!canEditSelectedArticleCatalog}
                    onChange={(event) =>
                      setEditDescription(
                        uppercaseArticleDescription(event.target.value)
                      )
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Marca</Label>
                  <Input
                    value={
                      canEditSelectedArticleCatalog
                        ? editBrand
                        : selectedArticle.brand || ""
                    }
                    disabled={!canEditSelectedArticleCatalog}
                    onChange={(event) => setEditBrand(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">
                    Número de parte / código de bodega
                  </Label>
                  <Input
                    value={
                      canEditSelectedArticleCatalog
                        ? editPartNumber
                        : selectedArticle.partNumber || ""
                    }
                    disabled={!canEditSelectedArticleCatalog}
                    onChange={(event) => setEditPartNumber(event.target.value)}
                  />
                </div>
              </div>

              {selectedArticle.temporaryItemCode ? (
                <div className="grid gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">
                      Código temporal
                    </p>
                    <p className="font-mono text-amber-900">
                      {selectedArticle.temporaryItemCode}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">
                      Estado
                    </p>
                    <p className="font-medium text-amber-900">
                      {getFixedAssetStatusLabel(
                        selectedArticle.fixedAssetStatus
                      ) || "Activo fijo temporal"}
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_1fr_180px_220px]">
                <div className="space-y-1">
                  <Label className="text-xs">Tipo</Label>
                  <Select
                    value={String(editType)}
                    disabled={!canEditSelectedArticleCatalog}
                    onValueChange={(value) => {
                      const nextType = parseArticleType(value) ?? 1;
                      setEditType(nextType);
                      if (nextType !== 3) {
                        setEditProjectId("none");
                      }
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Tipo" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">Artículo</SelectItem>
                      <SelectItem value="2">Servicio</SelectItem>
                      <SelectItem value="3">Activo fijo</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">Unidad base</Label>
                  <UnitCombobox
                    value={
                      canEditSelectedArticleCatalog
                        ? editUnit
                        : selectedArticle.unit
                    }
                    disabled={!canEditSelectedArticleCatalog}
                    onChange={setEditUnit}
                  />
                </div>

                <div className="flex items-center justify-between rounded-md border p-3">
                  <Label className="text-sm">Activo</Label>
                  <Switch
                    checked={editActive}
                    disabled={!canEditSelectedArticleCatalog}
                    onCheckedChange={setEditActive}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                  <Label htmlFor="edit-article-rt15" className="text-sm">Aplica retención de ISV del 15 %</Label>
                  <Switch
                    id="edit-article-rt15"
                    checked={editAppliesIsvRetention15}
                    disabled={!canEditSelectedArticleCatalog}
                    onCheckedChange={setEditAppliesIsvRetention15}
                  />
                </div>
                <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                  <Label htmlFor="edit-article-withholding" className="text-sm">Permite otras retenciones</Label>
                  <Switch
                    id="edit-article-withholding"
                    checked={editAllowsTaxWithholding}
                    disabled={!canEditSelectedArticleCatalog}
                    onCheckedChange={setEditAllowsTaxWithholding}
                  />
                </div>
              </div>

              {editType === 3 ? (
                <div className="space-y-1">
                  <Label className="text-xs">Proyecto del activo fijo</Label>
                  <Select
                    value={editProjectId}
                    disabled={!canEditSelectedArticleCatalog}
                    onValueChange={setEditProjectId}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Seleccione proyecto" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Sin proyecto asignado</SelectItem>
                      {projectOptions.map((project) => (
                        <SelectItem key={project.id} value={String(project.id)}>
                          {formatProjectLabel(project)}
                          {project.status && project.status !== "activo"
                            ? " (inactivo)"
                            : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              {editType === 3 ? (
                <div className="space-y-4 rounded-md border p-4 text-sm">
                  <div className="flex flex-col gap-3 border-b pb-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h3 className="text-base font-semibold">
                        Datos del activo fijo
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Estos datos se copiarán a la recepción y a la factura.
                      </p>
                    </div>
                    <div className="flex min-w-40 items-center justify-between rounded-md border px-3 py-2">
                      <Label className="text-sm">Leasing</Label>
                      <Switch
                        checked={fixedAssetIsLeasingDraft}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onCheckedChange={setFixedAssetIsLeasingDraft}
                      />
                    </div>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                    <div className="space-y-1 md:col-span-2">
                      <Label className="text-xs">Serie</Label>
                      <Input
                        className="px-2 font-mono text-xs md:text-xs"
                        value={fixedAssetDetailDraft.serialNumber}
                        title={fixedAssetDetailDraft.serialNumber}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          updateFixedAssetDraftField(
                            "serialNumber",
                            event.target.value
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Condición</Label>
                      {canEditSelectedFixedAssetDetails ? (
                        <Select
                          value={fixedAssetDetailDraft.condition}
                          onValueChange={value =>
                            updateFixedAssetDraftField("condition", value)
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {ASSET_CONDITION_VALUES.map(condition => (
                              <SelectItem key={condition} value={condition}>
                                {ASSET_CONDITION_LABELS[condition]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          value={
                            selectedArticle.fixedAssetCondition
                              ? ASSET_CONDITION_LABELS[
                                  selectedArticle.fixedAssetCondition as AssetCondition
                                ]
                              : ""
                          }
                          readOnly
                        />
                      )}
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Color</Label>
                      <Input
                        value={fixedAssetDetailDraft.color}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          updateFixedAssetDraftField("color", event.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Modelo</Label>
                      <Input
                        value={fixedAssetDetailDraft.model}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          updateFixedAssetDraftField("model", event.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Marca</Label>
                      <Input
                        value={fixedAssetDetailDraft.brand}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          updateFixedAssetDraftField("brand", event.target.value)
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Placa/código</Label>
                      <Input
                        className="px-2 font-mono text-xs md:text-xs"
                        value={fixedAssetDetailDraft.plateOrCode}
                        title={fixedAssetDetailDraft.plateOrCode}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          updateFixedAssetDraftField(
                            "plateOrCode",
                            event.target.value
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1 md:col-span-2">
                      <Label className="text-xs">Serie chasis</Label>
                      <Input
                        className="px-2 font-mono text-xs md:text-xs"
                        value={fixedAssetDetailDraft.chassisSeries}
                        title={fixedAssetDetailDraft.chassisSeries}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          updateFixedAssetDraftField(
                            "chassisSeries",
                            event.target.value
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Serie motor</Label>
                      <Input
                        className="px-2 font-mono text-xs md:text-xs"
                        value={fixedAssetDetailDraft.motorSeries}
                        title={fixedAssetDetailDraft.motorSeries}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          updateFixedAssetDraftField(
                            "motorSeries",
                            event.target.value
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1 md:col-span-2 lg:col-span-3">
                      <Label className="text-xs">Observación</Label>
                      <Textarea
                        rows={2}
                        value={fixedAssetObservationDraft}
                        disabled={!canEditSelectedFixedAssetDetails}
                        onChange={event =>
                          setFixedAssetObservationDraft(event.target.value)
                        }
                      />
                    </div>
                  </div>

                  {canEditSelectedFixedAssetDetails ? (
                    <div className="flex justify-end border-t pt-3">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={submitFixedAssetDetails}
                        disabled={updateFixedAssetDetailsMutation.isPending}
                      >
                        <Save className="mr-2 h-4 w-4" />
                        {updateFixedAssetDetailsMutation.isPending
                          ? "Guardando datos..."
                          : "Guardar datos del activo"}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="grid gap-3 rounded-md border p-4 text-sm md:grid-cols-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Creado por
                  </p>
                  <p className="font-medium">
                    {formatAuditUserLabel(selectedArticle.createdBy)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatAuditDateTime(selectedArticle.createdAt)}
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Última modificación
                  </p>
                  <p className="font-medium">
                    {formatAuditUserLabel(selectedArticle.updatedBy)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatAuditDateTime(selectedArticle.updatedAt)}
                  </p>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSelectedArticle(null)}
                  disabled={
                    updateMutation.isPending ||
                    resolveFixedAssetMutation.isPending ||
                    updateFixedAssetDetailsMutation.isPending
                  }
                >
                  {isSelectedArticleReadOnly ? "Cerrar" : "Cancelar"}
                </Button>
                {!isSelectedArticleReadOnly ? (
                  <Button
                    type="button"
                    onClick={submitUpdate}
                    disabled={
                      updateMutation.isPending ||
                      resolveFixedAssetMutation.isPending ||
                      updateFixedAssetDetailsMutation.isPending
                    }
                  >
                    <Save className="mr-2 h-4 w-4" />
                    {updateMutation.isPending || resolveFixedAssetMutation.isPending
                      ? "Guardando..."
                      : isResolvingSelectedArticle
                        ? "Guardar código real"
                        : "Guardar cambios"}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
