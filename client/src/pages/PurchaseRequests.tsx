import { useAuth } from "@/_core/hooks/useAuth";
import { DataPagination } from "@/components/DataPagination";
import { CompactProcurementApprovalPanel } from "@/components/CompactProcurementApprovalPanel";
import { ProjectFilterSelect } from "@/components/ProjectFilterSelect";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { fetchAllFilteredPages } from "@/lib/paginated-export";
import { trpc } from "@/lib/trpc";
import { DocumentAttachmentsPanel } from "@/components/DocumentAttachmentsPanel";
import {
  DocumentItemsAccordionPanel,
  DocumentItemsAccordionTrigger,
} from "@/components/DocumentItemsAccordion";
import { DocumentNumberButton } from "@/components/DocumentNumberButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Ban,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronsUpDown,
  Clock3,
  Download,
  Eye,
  FileText,
  FolderOpen,
  MapPin,
  Printer,
  RotateCcw,
  Save,
  Search,
  Send,
  ShoppingCart,
  X,
  XCircle,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  buildDatedExcelFileName,
  downloadWorkbook,
  type ExcelColumn,
} from "@/lib/excel-export";
import { buildPurchaseRequestItemsWorksheet } from "@/lib/purchase-request-export";
import { getPrintLogoMarkup, printWindowWhenReady } from "@/lib/print-logo";
import { getReadablePrintStyles } from "@/lib/readable-print-styles";
import { useProcurementApprovalSettings } from "@/hooks/useProcurementApprovalSettings";
import {
  canReviewProcurementApprovals,
  getBuildReqRoleLabel,
  isProcurementApproverRole,
} from "@shared/buildreq-roles";
import {
  canFinalizePurchaseRequestLineReview,
  getPendingPurchaseRequestApprovalItems,
  hasUnresolvedPurchaseRequestApprovalSummary,
  isPurchaseRequestConversionReady,
  isPurchaseRequestDraftLike,
  isPurchaseRequestApprovalEnabled,
  summarizePurchaseRequestLineDecisions,
  type PurchaseRequestLineDecision,
} from "@shared/procurement-approvals";

const PAGE_SIZE = 50;
const EMPTY_PURCHASE_REQUESTS: any[] = [];

const STATUS_LABELS: Record<string, string> = {
  pendiente: "Borrador",
  en_revision: "Pendiente de aprobación",
  aprobada: "Aprobada",
  parcialmente_aprobada: "Parcialmente aprobada",
  rechazada: "Rechazada",
  parcialmente_convertida: "Parcialmente convertida",
  convertida: "Convertida",
  anulada: "Anulada",
};

const STATUS_COLORS: Record<string, string> = {
  pendiente: "border-amber-300 bg-amber-50 text-amber-700",
  en_revision: "border-blue-300 bg-blue-50 text-blue-700",
  aprobada: "border-emerald-300 bg-emerald-50 text-emerald-700",
  parcialmente_aprobada: "border-cyan-300 bg-cyan-50 text-cyan-700",
  rechazada: "border-red-300 bg-red-50 text-red-700",
  parcialmente_convertida: "border-cyan-300 bg-cyan-50 text-cyan-700",
  convertida: "border-emerald-300 bg-emerald-50 text-emerald-700",
  anulada: "border-red-300 bg-red-50 text-red-700",
};
const getStatusFilterOptions = (approvalsEnabled: boolean) =>
  Object.entries(STATUS_LABELS).filter(
  ([status]) =>
      approvalsEnabled || !["en_revision", "rechazada"].includes(status)
);
const getEffectivePurchaseRequestStatus = (
  status?: string | null,
  approvalStatus?: string | null,
  approvalSummary?: { isPartiallyApproved?: boolean } | null
) => {
  if (status === "aprobada" && approvalSummary?.isPartiallyApproved) {
    return "parcialmente_aprobada";
  }
  return !isPurchaseRequestApprovalEnabled() &&
  isPurchaseRequestDraftLike(status, approvalStatus)
    ? "pendiente"
    : (status ?? "");
};

const APPROVAL_STATUS_LABELS: Record<string, string> = {
  pendiente: "Pendiente",
  aprobada: "Aprobada",
  parcialmente_aprobada: "Parcialmente aprobada",
  rechazada: "Rechazada",
  descartada: "No aprobado definitivamente",
  no_requiere: "No requiere",
};

const APPROVAL_STATUS_COLORS: Record<string, string> = {
  pendiente: "border-amber-300 bg-amber-50 text-amber-700",
  aprobada: "border-emerald-300 bg-emerald-50 text-emerald-700",
  parcialmente_aprobada: "border-cyan-300 bg-cyan-50 text-cyan-700",
  rechazada: "border-red-300 bg-red-50 text-red-700",
  descartada: "border-slate-400 bg-slate-100 text-slate-700",
  no_requiere: "border-slate-300 bg-slate-50 text-slate-700",
};

const APPROVAL_ACTION_LABELS: Record<string, string> = {
  submitted: "Enviada a aprobación",
  submit: "Enviada a aprobación",
  enviada: "Enviada a aprobación",
  approved: "Aprobada",
  approve: "Aprobada",
  aprobada: "Aprobada",
  partially_approved: "Aprobada parcialmente",
  rejected: "Rechazada",
  reject: "Rechazada",
  rechazada: "Rechazada",
  reopened: "Reabierta para corrección",
  reopen: "Reabierta para corrección",
  reabierta: "Reabierta para corrección",
  rejected_items_resubmitted: "Ítems rechazados reenviados",
  rejected_items_discarded: "Ítems no aprobados definitivamente",
};

function getApprovalHistory(value: any): any[] {
  const history = value?.approvalHistory;
  return Array.isArray(history) ? history : [];
}

function isApprovalEventApproved(event: any) {
  const action = String(event?.action ?? "").toLowerCase();
  return (
    event?.newStatus === "aprobada" ||
    action === "approved" ||
    action === "approve" ||
    action === "aprobada"
  );
}

function getApprovalEventActorName(event: any) {
  return String(event?.actorName ?? "").trim();
}

function getPurchaseRequestApprovalDisplayStatus(
  value?: string | null,
  approvalSummary?: { isPartiallyApproved?: boolean } | null
) {
  return approvalSummary?.isPartiallyApproved
    ? "parcialmente_aprobada"
    : (value ?? "");
}

function formatApprovalStatus(
  value?: string | null,
  approvalSummary?: { isPartiallyApproved?: boolean } | null
) {
  const displayStatus = getPurchaseRequestApprovalDisplayStatus(
    value,
    approvalSummary
  );
  if (!displayStatus) return "No enviada";
  return APPROVAL_STATUS_LABELS[displayStatus] ?? displayStatus;
}

function formatApprovalAction(value?: string | null) {
  if (!value) return "Actualización";
  return APPROVAL_ACTION_LABELS[value] ?? value.replaceAll("_", " ");
}

function formatApprovalEventDate(value: string | Date | null | undefined) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("es-HN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
type PurchaseType = "local" | "extranjera" | "compra_directa";
const PURCHASE_TYPE_LABELS: Record<PurchaseType, string> = {
  local: "Compra Local",
  extranjera: "Compra Extranjera",
  compra_directa: "Compra Directa",
};
const getPurchaseTypeLabel = (value?: string | null) =>
  PURCHASE_TYPE_LABELS[value as PurchaseType] ?? "—";

function getUserLabel(user: any, fallback = "—") {
  return user?.name?.trim?.() || user?.email?.trim?.() || fallback;
}

function getPurchaseRequestRequestNumbers(row: any) {
  const requestNumbers = Array.isArray(row.requestNumbers)
    ? row.requestNumbers
    : [];
  return Array.from(
    new Set(
      [row.materialRequest?.requestNumber, ...requestNumbers]
        .map(value => String(value ?? "").trim())
        .filter(Boolean)
    )
  );
}

function formatPurchaseRequestRequestNumbers(row: any) {
  const requestNumbers = getPurchaseRequestRequestNumbers(row);
  return requestNumbers.length > 0 ? requestNumbers.join(", ") : "—";
}

function formatPurchaseRequestRequestedBy(row: any) {
  const users = Array.isArray(row.requestedByUsers)
    ? row.requestedByUsers
    : row.requestedBy
      ? [row.requestedBy]
      : [];
  const labels = Array.from(
    new Set(users.map((user: any) => getUserLabel(user, "")).filter(Boolean))
  );
  return labels.length > 0 ? labels.join(", ") : "—";
}

function formatPurchaseRequestApprovedBy(row: any) {
  const approval = [...getApprovalHistory(row)]
    .filter(isApprovalEventApproved)
    .sort(
      (left, right) =>
        new Date(right.createdAt ?? 0).getTime() -
        new Date(left.createdAt ?? 0).getTime()
    )[0];
  return getApprovalEventActorName(approval) || "—";
}

function getPurchaseRequestExportDate(value: Date | string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  // Encode the displayed calendar date without historical time zone offsets.
  const calendarDate = Date.UTC(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  );
  const excelEpoch = Date.UTC(1899, 11, 30);
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  return (calendarDate - excelEpoch) / millisecondsPerDay;
}

type RequestTargetSelection =
  | {
      targetType: "subproyecto";
      subProjectId: number;
      projectId: number;
      label: string;
    }
  | {
      targetType: "activo_fijo";
      projectId: number;
      fixedAssetSapItemCode: string;
      fixedAssetName: string;
      label: string;
    };

type PurchaseRequestItemDraft = {
  quantity: string;
  brand: string;
  costResponsible: string;
  targetSelection: RequestTargetSelection | null;
};

type PurchaseRequestItemDraftTextField =
  | "quantity"
  | "brand"
  | "costResponsible";

function mapPurchaseRequestItemTargetToSelection(
  item: any
): RequestTargetSelection | null {
  const target = item.target ?? item.sourceTarget;
  if (target?.type === "subproyecto" && target.subProjectId) {
    return {
      targetType: "subproyecto",
      subProjectId: target.subProjectId,
      projectId:
        target.projectId ?? item.sourceProject?.id ?? item.projectId ?? 0,
      label: target.label ?? `Subproyecto #${target.subProjectId}`,
    };
  }

  if (target?.type === "activo_fijo" && target.fixedAssetSapItemCode) {
    return {
      targetType: "activo_fijo",
      projectId: item.sourceProject?.id ?? item.projectId ?? 0,
      fixedAssetSapItemCode: target.fixedAssetSapItemCode,
      fixedAssetName: target.fixedAssetName ?? "",
      label: target.label ?? `Activo fijo: ${target.fixedAssetSapItemCode}`,
    };
  }

  return null;
}

function buildSubprojectTargetSelection(
  subproject: any
): RequestTargetSelection {
  return {
    targetType: "subproyecto",
    subProjectId: subproject.id,
    projectId: subproject.projectId,
    label: `Subproyecto: ${subproject.code} - ${subproject.name}`,
  };
}

function buildFixedAssetTargetSelection(asset: any): RequestTargetSelection {
  return {
    targetType: "activo_fijo",
    projectId: asset.projectId,
    fixedAssetSapItemCode: asset.itemCode,
    fixedAssetName: asset.description,
    label: `Activo fijo: ${asset.itemCode} - ${asset.description}`,
  };
}

const getItemDraftFromDetail = (item: any): PurchaseRequestItemDraft => ({
  quantity: String(item.quantity ?? ""),
  brand: item.brand ?? "",
  costResponsible: item.costResponsible ?? "",
  targetSelection: mapPurchaseRequestItemTargetToSelection(item),
});

const formatQuantity = (value: string | number | null | undefined) =>
  Number(value ?? 0).toLocaleString("es-HN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const TEMPORARY_FIXED_ASSET_ITEM_NAME = "ACTIVO FIJO TEMPORAL";

function normalizeItemText(value: unknown) {
  return String(value ?? "")
    .trim()
    .toLocaleUpperCase("es-HN");
}

function isTemporaryFixedAssetItem(item: any) {
  return (
    normalizeItemText(item.itemName) === TEMPORARY_FIXED_ASSET_ITEM_NAME ||
    normalizeItemText(item.catalogItem?.description) ===
      TEMPORARY_FIXED_ASSET_ITEM_NAME
  );
}

function getRequesterItemNameForTemporaryFixedAsset(item: any) {
  if (!isTemporaryFixedAssetItem(item)) return null;

  const requestedItemName = String(item.requestedItemName ?? "").trim();
  if (!requestedItemName) return null;
  if (
    normalizeItemText(requestedItemName) === normalizeItemText(item.itemName)
  ) {
    return null;
  }

  return requestedItemName;
}

function getPurchaseRequestItemPartNumber(item: any) {
  return (
    item.partNumber ||
    item.catalogItem?.partNumber ||
    item.currentSapItemCode ||
    item.originalSapItemCode ||
    "-"
  );
}

const getConvertedQuantity = (item: any) => Number(item.convertedQuantity ?? 0);

const getPendingConversionQuantity = (item: any) =>
  Math.max(Number(item.quantity ?? 0) - getConvertedQuantity(item), 0);

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatPrintDate(value: string | Date | null | undefined) {
  if (!value) return "-";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("es-HN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

const toNullablePrintText = (value: string) => value.trim() || null;

const getWarehousePrintDestinationLabel = (warehouse: any) =>
  warehouse?.displayName ||
  [warehouse?.localCode || warehouse?.code, warehouse?.name]
    .filter(Boolean)
    .join(" - ") ||
  `Almacén #${Number(warehouse?.id ?? 0)}`;

export default function PurchaseRequests() {
  const { user } = useAuth();
  const buildreqRole = (user as any)?.buildreqRole;
  const isProcurementApprover = isProcurementApproverRole(buildreqRole);
  const canReviewProcurementApproval = canReviewProcurementApprovals(user);
  const { purchaseRequestApprovalsEnabled: PROCUREMENT_APPROVALS_ENABLED } =
    useProcurementApprovalSettings();
  const utils = trpc.useUtils();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [expandedItemsId, setExpandedItemsId] = useState<number | null>(null);
  const [editNotes, setEditNotes] = useState("");
  const [editNeededBy, setEditNeededBy] = useState("");
  const [editPrintDestination, setEditPrintDestination] = useState("");
  const [editPurchaseType, setEditPurchaseType] =
    useState<PurchaseType>("local");
  const [editItems, setEditItems] = useState<
    Record<number, PurchaseRequestItemDraft>
  >({});
  const [convertQuantities, setConvertQuantities] = useState<
    Record<number, string>
  >({});
  const [approvalQuantities, setApprovalQuantities] = useState<
    Record<number, string>
  >({});
  const [approvalItemDecisions, setApprovalItemDecisions] = useState<
    Record<number, PurchaseRequestLineDecision | undefined>
  >({});
  const [targetPopoverOpen, setTargetPopoverOpen] = useState<number | null>(
    null
  );
  const [targetSearch, setTargetSearch] = useState("");
  const [debouncedTargetSearch, setDebouncedTargetSearch] = useState("");
  const [selectedRequestIds, setSelectedRequestIds] = useState<number[]>([]);
  const [selectedItemIds, setSelectedItemIds] = useState<number[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [page, setPage] = useState(1);
  const debouncedSearchTerm = useDebouncedValue(searchTerm);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [projectFilter, setProjectFilter] = useState("all");
  const [purchaseTypeFilter, setPurchaseTypeFilter] = useState<
    PurchaseType | "all"
  >("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const effectiveStatusFilter = isProcurementApprover
    ? "en_revision"
    : statusFilter;
  const [rejectReason, setRejectReason] = useState("");
  const [isAnnulFormOpen, setIsAnnulFormOpen] = useState(false);
  const [approvalComment, setApprovalComment] = useState("");
  const [discardRejectedItem, setDiscardRejectedItem] = useState<{
    id: number;
    itemName: string;
  } | null>(null);
  const [discardReason, setDiscardReason] = useState("");
  const [emailDialog, setEmailDialog] = useState<{
    to: string;
    subject: string;
    content: string;
  } | null>(null);

  const {
    data: requestsPage,
    isLoading,
    error: requestsError,
    refetch: refetchPurchaseRequests,
    isPlaceholderData,
  } = trpc.purchaseRequests.listPage.useQuery(
    {
      projectId: projectFilter === "all" ? undefined : Number(projectFilter),
      search: debouncedSearchTerm.trim() || undefined,
      purchaseType:
        purchaseTypeFilter === "all" ? undefined : purchaseTypeFilter,
      status:
        effectiveStatusFilter === "all" ? undefined : effectiveStatusFilter,
      page,
      pageSize: PAGE_SIZE,
      includePrintedDocumentContent: false,
    },
    { placeholderData: previousData => previousData }
  );
  const requests = requestsPage?.items ?? EMPTY_PURCHASE_REQUESTS;
  const {
    data: detail,
    isLoading: isLoadingDetail,
    error: detailError,
  } = trpc.purchaseRequests.getById.useQuery(
    { id: selectedId ?? 0 },
    { enabled: Boolean(selectedId) }
  );
  const {
    data: expandedItemsDetail,
    isLoading: isLoadingExpandedItems,
    error: expandedItemsError,
  } = trpc.purchaseRequests.getById.useQuery(
    { id: expandedItemsId ?? 0 },
    { enabled: expandedItemsId !== null }
  );
  const selectedProjectIdNumber = detail?.purchaseRequest.projectId ?? 0;
  const { data: targetOptions, isLoading: isLoadingTargetOptions } =
    trpc.materialRequests.targetOptions.useQuery(
      {
        projectId: selectedProjectIdNumber,
        search: debouncedTargetSearch || undefined,
      },
      { enabled: selectedProjectIdNumber > 0 }
    );
  const { data: selectedProjectWarehouses } = trpc.warehouses.list.useQuery(
    {
      projectId: selectedProjectIdNumber,
      isActive: true,
    },
    { enabled: selectedProjectIdNumber > 0 }
  );

  const isProjectAdmin = buildreqRole === "administrador_proyecto";
  const isProjectWarehouse = buildreqRole === "bodeguero_proyecto";
  const canManagePurchaseRequests =
    !isProcurementApprover &&
    (user?.role === "admin" ||
      buildreqRole === "jefe_bodega_central" ||
      buildreqRole === "administracion_central" ||
      isProjectAdmin);
  const canAnnulPurchaseRequests =
    !isProcurementApprover && (user?.role === "admin" || isProjectAdmin);
  const canConvert =
    !isProcurementApprover &&
    (user?.role === "admin" ||
      buildreqRole === "administracion_central" ||
      isProjectAdmin);

  const filteredRequests = requests;

  useEffect(() => {
    setPage(1);
  }, [
    debouncedSearchTerm,
    projectFilter,
    purchaseTypeFilter,
    effectiveStatusFilter,
  ]);

  useEffect(() => {
    setSelectedRequestIds([]);
    setSelectedItemIds([]);
  }, [
    page,
    debouncedSearchTerm,
    projectFilter,
    purchaseTypeFilter,
    effectiveStatusFilter,
  ]);

  useEffect(() => {
    if (
      !isPlaceholderData &&
      requestsPage?.page &&
      requestsPage.page !== page
    ) {
      setPage(requestsPage.page);
    }
  }, [isPlaceholderData, page, requestsPage?.page]);

  const canConvertPurchaseRequestRow = (row: any) =>
    canConvert &&
    isPurchaseRequestConversionReady(
      row.purchaseRequest.status,
      row.purchaseRequest.approvalStatus
    ) &&
    (!PROCUREMENT_APPROVALS_ENABLED ||
      !hasUnresolvedPurchaseRequestApprovalSummary(row.approvalSummary));

  const updateMutation = trpc.purchaseRequests.update.useMutation({
    onSuccess: () => {
      toast.success("Solicitud de compra actualizada");
      void Promise.all([
        utils.purchaseRequests.invalidate(),
        selectedId
          ? utils.purchaseRequests.getById.invalidate({ id: selectedId })
          : Promise.resolve(),
      ]);
    },
    onError: error => toast.error(error.message),
  });

  const rejectMutation = trpc.purchaseRequests.reject.useMutation({
    onSuccess: () => {
      toast.success("Solicitud de compra anulada");
      setRejectReason("");
      setIsAnnulFormOpen(false);
      void Promise.all([
        utils.purchaseRequests.invalidate(),
        selectedId
          ? utils.purchaseRequests.getById.invalidate({ id: selectedId })
          : Promise.resolve(),
      ]);
    },
    onError: error => toast.error(error.message),
  });

  const submitForApprovalMutation =
    trpc.purchaseRequests.submitForApproval.useMutation({
      onSuccess: () => {
        toast.success("Solicitud enviada a aprobación");
        setApprovalComment("");
        void Promise.all([
          utils.purchaseRequests.invalidate(),
          selectedId
            ? utils.purchaseRequests.getById.invalidate({ id: selectedId })
            : Promise.resolve(),
        ]);
      },
      onError: (error: { message: string }) => toast.error(error.message),
    });

  const resubmitRejectedItemsMutation =
    trpc.purchaseRequests.resubmitRejectedItems.useMutation({
      onSuccess: result => {
        toast.success(
          `${result.resubmittedItemCount} ítem(s) corregido(s) reenviado(s) a aprobación`
        );
        setSelectedId(null);
        void utils.purchaseRequests.invalidate();
      },
      onError: (error: { message: string }) => toast.error(error.message),
    });

  const discardRejectedItemsMutation =
    trpc.purchaseRequests.discardRejectedItems.useMutation({
      onSuccess: result => {
        toast.success(
          result.approvalResolved
            ? "Ítem descartado y revisión parcial cerrada"
            : "Ítem descartado definitivamente"
        );
        setDiscardRejectedItem(null);
        setDiscardReason("");
        void Promise.all([
          utils.purchaseRequests.invalidate(),
          selectedId
            ? utils.purchaseRequests.getById.invalidate({ id: selectedId })
            : Promise.resolve(),
        ]);
      },
      onError: (error: { message: string }) => toast.error(error.message),
    });

  const reviewApprovalMutation =
    trpc.purchaseRequests.reviewApproval.useMutation({
      onSuccess: result => {
        const isPartiallyApproved =
          result.approvalStatus === "aprobada" &&
          result.remainingRejectedItemCount > 0;
        toast.success(
          result.approvalStatus === "rechazada"
            ? "Solicitud rechazada"
            : isPartiallyApproved
              ? `${result.totalApprovedItemCount} ítem(s) aprobado(s); ${result.remainingRejectedItemCount} pendiente(s) de corrección`
              : "Solicitud aprobada"
        );
        setApprovalComment("");
        setApprovalItemDecisions({});
        setSelectedId(null);
        void utils.purchaseRequests.invalidate();
      },
      onError: (error: { message: string }) => toast.error(error.message),
    });

  const updatePendingQuantitiesMutation =
    trpc.purchaseRequests.updatePendingQuantities.useMutation({
      onSuccess: result => {
        if (result.updatedItemCount > 0) {
          toast.success("Cantidades actualizadas");
        }
        void Promise.all([
          utils.purchaseRequests.invalidate(),
          selectedId
            ? utils.purchaseRequests.getById.invalidate({ id: selectedId })
            : Promise.resolve(),
        ]);
      },
      onError: (error: { message: string }) => toast.error(error.message),
    });

  const reopenRejectedMutation =
    trpc.purchaseRequests.reopenRejected.useMutation({
      onSuccess: () => {
        toast.success("Solicitud reabierta para corrección");
        setApprovalComment("");
        void Promise.all([
          utils.purchaseRequests.invalidate(),
          selectedId
            ? utils.purchaseRequests.getById.invalidate({ id: selectedId })
            : Promise.resolve(),
        ]);
      },
      onError: (error: { message: string }) => toast.error(error.message),
    });

  const convertMutation =
    trpc.purchaseOrders.createFromPurchaseRequest.useMutation({
      onSuccess: result => {
        const purchaseOrderNumbers =
          "purchaseOrders" in result && Array.isArray(result.purchaseOrders)
            ? result.purchaseOrders.map(entry => entry.purchaseOrderNumber)
            : result.purchaseOrderNumber
              ? [result.purchaseOrderNumber]
              : [];

        toast.success(
          purchaseOrderNumbers.length === 1
            ? `OC ${purchaseOrderNumbers[0]} generada`
            : `Se generaron ${purchaseOrderNumbers.length} órdenes de compra`
        );
        setSelectedItemIds([]);
        void Promise.all([
          utils.purchaseRequests.invalidate(),
          utils.purchaseOrders.invalidate(),
          selectedId
            ? utils.purchaseRequests.getById.invalidate({ id: selectedId })
            : Promise.resolve(),
        ]);
      },
      onError: error => toast.error(error.message),
    });

  const unifiedConvertMutation =
    trpc.purchaseOrders.createUnifiedFromPurchaseRequests.useMutation({
      onSuccess: async result => {
        const convertedIds = new Set(result.purchaseRequestIds ?? []);
        utils.purchaseRequests.list.setData(undefined, (current: any) =>
          current?.map((row: any) =>
            convertedIds.has(row.purchaseRequest.id)
              ? {
                  ...row,
                  purchaseRequest: {
                    ...row.purchaseRequest,
                    status: "convertida",
                  },
                }
              : row
          )
        );
        toast.success(`OC unificada ${result.purchaseOrderNumber} generada`);
        setSelectedRequestIds([]);
        await Promise.all([
          utils.purchaseRequests.invalidate(),
          utils.purchaseOrders.invalidate(),
          refetchPurchaseRequests(),
        ]);
      },
      onError: error => toast.error(error.message),
    });

  const selectedItems = useMemo(() => {
    return detail?.items ?? [];
  }, [detail]);
  const approvalReviewItems = useMemo(
    () => getPendingPurchaseRequestApprovalItems(selectedItems),
    [selectedItems]
  );
  const isApprovedPurchaseRequest =
    detail?.purchaseRequest.approvalStatus === "aprobada";
  const isPartiallyApprovedPurchaseRequest =
    detail?.approvalSummary?.isPartiallyApproved === true;
  const pendingApprovalItemIds = useMemo(
    () => approvalReviewItems.map((item: any) => item.id),
    [approvalReviewItems]
  );
  const approvalLineDecisionSummary = useMemo(
    () =>
      summarizePurchaseRequestLineDecisions(
        pendingApprovalItemIds,
        approvalItemDecisions
      ),
    [approvalItemDecisions, pendingApprovalItemIds]
  );
  const approvalSelectedItemIds = approvalLineDecisionSummary.approvedItemIds;
  const approvalRejectedItemIds = approvalLineDecisionSummary.rejectedItemIds;
  const allApprovalItemsSelected =
    pendingApprovalItemIds.length > 0 &&
    pendingApprovalItemIds.every(itemId =>
      approvalSelectedItemIds.includes(itemId)
    );
  const someApprovalItemsSelected =
    pendingApprovalItemIds.some(itemId =>
      approvalSelectedItemIds.includes(itemId)
    ) && !allApprovalItemsSelected;

  useEffect(() => {
    if (approvalRejectedItemIds.length === 0) {
      setApprovalComment("");
    }
  }, [approvalRejectedItemIds.length]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedTargetSearch(targetSearch.trim());
    }, 250);

    return () => window.clearTimeout(timeoutId);
  }, [targetSearch]);

  useEffect(() => {
    if (!detail) {
      setEditItems({});
      setConvertQuantities({});
      setApprovalQuantities({});
      setApprovalItemDecisions({});
      return;
    }

    setEditItems(
      Object.fromEntries(
        (detail.items ?? []).map((item: any) => [
          item.id,
          getItemDraftFromDetail(item),
        ])
      )
    );
    setConvertQuantities(
      Object.fromEntries(
        (detail.items ?? []).map((item: any) => [
          item.id,
          String(
            item.pendingConversionQuantity ??
              getPendingConversionQuantity(item).toFixed(2)
          ),
        ])
      )
    );
    setApprovalQuantities(
      Object.fromEntries(
        (detail.items ?? []).map((item: any) => [
          item.id,
          String(item.quantity ?? ""),
        ])
      )
    );
    setApprovalItemDecisions(current =>
      Object.fromEntries(
        (detail.items ?? []).flatMap((item: any) => {
          const decision = current[item.id];
          return item.approvalStatus === "pendiente" && decision
            ? [[item.id, decision]]
            : [];
        })
      )
    );
  }, [detail]);

  const getItemDraft = (item: any) =>
    editItems[item.id] ?? getItemDraftFromDetail(item);

  const updateItemDraft = (
    item: any,
    field: PurchaseRequestItemDraftTextField,
    value: string
  ) => {
    setEditItems(current => ({
      ...current,
      [item.id]: {
        ...getItemDraftFromDetail(item),
        ...current[item.id],
        [field]: value,
      },
    }));
  };

  const updateItemTargetDraft = (
    item: any,
    targetSelection: RequestTargetSelection | null
  ) => {
    setEditItems(current => ({
      ...current,
      [item.id]: {
        ...getItemDraftFromDetail(item),
        ...current[item.id],
        targetSelection,
      },
    }));
  };

  const getConvertQuantityDraft = (item: any) =>
    convertQuantities[item.id] ??
    String(
      item.pendingConversionQuantity ??
        getPendingConversionQuantity(item).toFixed(2)
    );

  const updateConvertQuantityDraft = (item: any, value: string) => {
    setConvertQuantities(current => ({
      ...current,
      [item.id]: value,
    }));
  };

  const getApprovalQuantityDraft = (item: any) =>
    approvalQuantities[item.id] ?? String(item.quantity ?? "");

  const updateApprovalQuantityDraft = (item: any, value: string) => {
    setApprovalQuantities(current => ({
      ...current,
      [item.id]: value,
    }));
  };

  const updateApprovalItemDecision = (
    itemId: number,
    decision: PurchaseRequestLineDecision,
    checked: boolean
  ) => {
    setApprovalItemDecisions(current => {
      const next = { ...current };
      if (checked) {
        next[itemId] = decision;
      } else if (next[itemId] === decision) {
        delete next[itemId];
      }
      return next;
    });
  };

  const approvedApprovalQuantitiesValid = approvalReviewItems
    .filter((item: any) => approvalItemDecisions[item.id] === "approve")
    .every((item: any) => {
      const quantity = Number(getApprovalQuantityDraft(item).trim());
      return (
        Number.isFinite(quantity) &&
        quantity > 0 &&
        quantity >= getConvertedQuantity(item)
      );
    });
  const isApprovalOperationPending =
    reviewApprovalMutation.isPending ||
    updatePendingQuantitiesMutation.isPending;
  const canFinalizeApprovalReview = canFinalizePurchaseRequestLineReview({
    pendingItemIds: pendingApprovalItemIds,
    decisions: approvalItemDecisions,
    rejectionComment: approvalComment,
    approvedQuantitiesValid: approvedApprovalQuantitiesValid,
    isPending: isApprovalOperationPending,
  });

  const buildApprovalQuantityUpdates = (approvedItemIds: number[]) => {
    const approvedItemIdSet = new Set(approvedItemIds);
    const updates: Array<{ id: number; quantity: string }> = [];
    for (const item of selectedItems.filter((entry: any) =>
      approvedItemIdSet.has(entry.id)
    )) {
      const rawQuantity = getApprovalQuantityDraft(item).trim();
      const quantity = Number(rawQuantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        toast.error(`La cantidad de ${item.itemName} debe ser mayor que cero`);
        return null;
      }
      if (quantity < getConvertedQuantity(item)) {
        toast.error(
          `La cantidad de ${item.itemName} no puede ser menor que la cantidad convertida`
        );
        return null;
      }
      if (Math.abs(quantity - Number(item.quantity ?? 0)) > 0.0001) {
        updates.push({ id: item.id, quantity: rawQuantity });
      }
    }
    return updates;
  };

  const buildItemUpdatePayload = () => {
    return selectedItems.map((item: any) => {
      const draft = getItemDraft(item);
      const payload: any = {
        id: item.id,
        brand: toNullablePrintText(draft.brand),
        costResponsible: toNullablePrintText(draft.costResponsible),
      };

      if (canEditPurchaseRequestDestination) {
        payload.targetType = draft.targetSelection?.targetType ?? null;
        payload.subProjectId =
          draft.targetSelection?.targetType === "subproyecto"
            ? draft.targetSelection.subProjectId
            : null;
        payload.fixedAssetSapItemCode =
          draft.targetSelection?.targetType === "activo_fijo"
            ? draft.targetSelection.fixedAssetSapItemCode
            : null;
        payload.fixedAssetName =
          draft.targetSelection?.targetType === "activo_fijo"
            ? draft.targetSelection.fixedAssetName
            : null;
      }

      return payload;
    });
  };

  const buildRejectedItemUpdatePayload = () => {
    const rejectedItems = selectedItems.filter(
      (item: any) => item.approvalStatus === "rechazada"
    );
    if (rejectedItems.length === 0) {
      toast.error("La solicitud no tiene ítems rechazados para reenviar");
      return null;
    }

    const updates: any[] = [];
    for (const item of rejectedItems) {
      const draft = getItemDraft(item);
      const rawQuantity = draft.quantity.trim();
      const quantity = Number(rawQuantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        toast.error(`La cantidad de ${item.itemName} debe ser mayor que cero`);
        return null;
      }
      if (quantity < getConvertedQuantity(item)) {
        toast.error(
          `La cantidad de ${item.itemName} no puede ser menor que la cantidad convertida`
        );
        return null;
      }

      const payload: any = {
        id: item.id,
        quantity: rawQuantity,
        brand: toNullablePrintText(draft.brand),
        costResponsible: toNullablePrintText(draft.costResponsible),
      };
      if (canEditRejectedItemDestination) {
        payload.targetType = draft.targetSelection?.targetType ?? null;
        payload.subProjectId =
          draft.targetSelection?.targetType === "subproyecto"
            ? draft.targetSelection.subProjectId
            : null;
        payload.fixedAssetSapItemCode =
          draft.targetSelection?.targetType === "activo_fijo"
            ? draft.targetSelection.fixedAssetSapItemCode
            : null;
        payload.fixedAssetName =
          draft.targetSelection?.targetType === "activo_fijo"
            ? draft.targetSelection.fixedAssetName
            : null;
      }
      updates.push(payload);
    }
    return updates;
  };

  const buildConversionPayload = () => {
    const selectedIds = isApprovedPurchaseRequest
      ? convertibleItemIds
      : selectedItemIds.length > 0
        ? selectedItemIds
        : convertibleItemIds;
    const itemsToConvert = selectedItems
      .filter((item: any) => selectedIds.includes(item.id))
      .map((item: any) => {
        const pendingQuantity = getPendingConversionQuantity(item);
        const quantity = isApprovedPurchaseRequest
          ? pendingQuantity
          : Number(getConvertQuantityDraft(item) || 0);
        return {
          item,
          pendingQuantity,
          quantity,
        };
      });

    const invalidItem = itemsToConvert.find(
      ({ quantity }) => !Number.isFinite(quantity) || quantity <= 0
    );
    if (invalidItem) {
      toast.error(
        `Ingrese una cantidad a convertir para ${invalidItem.item.itemName}`
      );
      return null;
    }

    const excessItem = itemsToConvert.find(
      ({ quantity, pendingQuantity }) => quantity > pendingQuantity
    );
    if (excessItem) {
      toast.error(
        `La cantidad a convertir de ${excessItem.item.itemName} excede el pendiente`
      );
      return null;
    }

    return itemsToConvert.map(({ item, quantity }) => ({
      purchaseRequestItemId: item.id,
      quantity: quantity.toFixed(2),
    }));
  };

  const convertibleItemIds = useMemo(() => {
    if (!canConvert) return [];
    const rawAssignedProjectIds = (user as any)?.assignedProjectIds;
    const assignedProjectIds =
      Array.isArray(rawAssignedProjectIds) && rawAssignedProjectIds.length > 0
        ? rawAssignedProjectIds.map(Number)
        : (user as any)?.assignedProjectId
          ? [(user as any).assignedProjectId]
          : [];
    const canUseAllProjects = isProjectAdmin && assignedProjectIds.length === 0;

    return selectedItems
      .filter((item: any) => {
        if (getPendingConversionQuantity(item) <= 0) return false;
        if (
          PROCUREMENT_APPROVALS_ENABLED &&
          item.approvalStatus !== "aprobada"
        ) {
          return false;
        }
        if (!isProjectAdmin) return true;
        if (canUseAllProjects) return true;
        const itemProjectId =
          item.sourceProject?.id ?? detail?.purchaseRequest.projectId;
        return assignedProjectIds.includes(itemProjectId);
      })
      .map((item: any) => item.id);
  }, [
    canConvert,
    detail?.purchaseRequest.projectId,
    isProjectAdmin,
    PROCUREMENT_APPROVALS_ENABLED,
    selectedItems,
    user,
  ]);

  const convertibleItemIdSet = useMemo(
    () => new Set(convertibleItemIds),
    [convertibleItemIds]
  );

  const itemIdsToConvert = useMemo(
    () =>
      isApprovedPurchaseRequest
        ? convertibleItemIds
        : selectedItemIds.length > 0
        ? selectedItemIds.filter(id => convertibleItemIdSet.has(id))
        : convertibleItemIds,
    [
      convertibleItemIdSet,
      convertibleItemIds,
      isApprovedPurchaseRequest,
      selectedItemIds,
    ]
  );

  const convertibleRequestIds = useMemo(
    () =>
      filteredRequests
        .filter((row: any) => canConvertPurchaseRequestRow(row))
        .map((row: any) => row.purchaseRequest.id),
    [filteredRequests, canConvert, isProjectAdmin]
  );
  const allConvertibleSelected =
    convertibleRequestIds.length > 0 &&
    convertibleRequestIds.every((id: number) =>
      selectedRequestIds.includes(id)
    );
  const someConvertibleSelected =
    convertibleRequestIds.some((id: number) =>
      selectedRequestIds.includes(id)
    ) && !allConvertibleSelected;

  useEffect(() => {
    setSelectedRequestIds(current => {
      const next = current.filter(id => convertibleRequestIds.includes(id));
      return next.length === current.length ? current : next;
    });
  }, [convertibleRequestIds]);

  useEffect(() => {
    setSelectedItemIds(current => {
      const next = current.filter(id => convertibleItemIdSet.has(id));
      return next.length === current.length ? current : next;
    });
  }, [convertibleItemIdSet]);

  const projectLabel =
    detail?.projectSummary?.label ||
    (detail?.project
      ? `${detail.project.code} — ${detail.project.name}`
      : detail?.purchaseRequest
        ? `Proyecto ${detail.purchaseRequest.projectId}`
        : "Proyecto pendiente");
  const getItemTargetLabel = (item: any) =>
    getItemDraft(item).targetSelection?.label ?? "—";
  const isMixedProjectRequest = Boolean(detail?.projectSummary?.isMixed);
  const isConvertedPurchaseRequest =
    detail?.purchaseRequest.status === "convertida";
  const isCancelledPurchaseRequest =
    detail?.purchaseRequest.status === "anulada";
  const isRejectedPurchaseRequest =
    PROCUREMENT_APPROVALS_ENABLED &&
    (detail?.purchaseRequest.approvalStatus === "rechazada" ||
      detail?.purchaseRequest.status === "rechazada");
  const isPendingApprovalPurchaseRequest =
    PROCUREMENT_APPROVALS_ENABLED &&
    (detail?.purchaseRequest.approvalStatus === "pendiente" ||
      detail?.purchaseRequest.status === "en_revision");
  const isDraftPurchaseRequest = isPurchaseRequestDraftLike(
    detail?.purchaseRequest.status,
    detail?.purchaseRequest.approvalStatus
  );
  const canEditSelectedPurchaseRequest =
    canManagePurchaseRequests && isDraftPurchaseRequest;
  const canManagePurchaseRequestAttachments =
    !isProcurementApprover &&
    (canManagePurchaseRequests || isProjectWarehouse) &&
    isDraftPurchaseRequest;
  const canEditPurchaseRequestDestination =
    canEditSelectedPurchaseRequest &&
    (user?.role === "admin" ||
      buildreqRole === "administracion_central" ||
      isProjectAdmin);
  const canResolveRejectedItems =
    PROCUREMENT_APPROVALS_ENABLED &&
    canManagePurchaseRequests &&
    isPartiallyApprovedPurchaseRequest &&
    detail?.purchaseRequest.approvalStatus === "aprobada";
  const canEditRejectedItemDestination =
    canResolveRejectedItems &&
    (user?.role === "admin" ||
      buildreqRole === "administracion_central" ||
      isProjectAdmin);
  const canEditPurchaseRequestItem = (item: any) =>
    canEditSelectedPurchaseRequest ||
    (canResolveRejectedItems && item.approvalStatus === "rechazada");
  const canConvertSelectedPurchaseRequest =
    canConvert &&
    isPurchaseRequestConversionReady(
      detail?.purchaseRequest.status,
      detail?.purchaseRequest.approvalStatus
    ) &&
    (!PROCUREMENT_APPROVALS_ENABLED ||
      !hasUnresolvedPurchaseRequestApprovalSummary(detail?.approvalSummary));
  const canSubmitSelectedPurchaseRequest =
    PROCUREMENT_APPROVALS_ENABLED &&
    canManagePurchaseRequests &&
    isDraftPurchaseRequest;
  const canReviewSelectedPurchaseRequest =
    PROCUREMENT_APPROVALS_ENABLED &&
    canReviewProcurementApproval &&
    isPendingApprovalPurchaseRequest;
  const isCompactApprovalView = canReviewSelectedPurchaseRequest;
  const canReopenSelectedPurchaseRequest =
    PROCUREMENT_APPROVALS_ENABLED &&
    canManagePurchaseRequests &&
    isRejectedPurchaseRequest;
  const canAnnulSelectedPurchaseRequest =
    canAnnulPurchaseRequests && isDraftPurchaseRequest;
  const approvalHistory = getApprovalHistory(detail);

  const purchaseTypeLabel = getPurchaseTypeLabel(editPurchaseType);
  const printDestinationOptions = selectedProjectWarehouses ?? [];
  const customPrintDestination =
    editPrintDestination.trim() &&
    !printDestinationOptions.some(
      (warehouse: any) =>
        getWarehousePrintDestinationLabel(warehouse) ===
        editPrintDestination.trim()
    )
      ? editPrintDestination.trim()
      : null;
  const printDestinationSelectValue =
    editPrintDestination.trim() || "__project_default__";

  const renderItemTargetCombobox = (
    item: any,
    draft: PurchaseRequestItemDraft
  ) => {
    if (isProcurementApprover) {
      const targetLabel =
        draft.targetSelection?.label ?? "Destino no especificado";
      return (
        <div
          className="min-h-9 whitespace-normal break-words rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-sm leading-5"
          title={targetLabel}
        >
          {targetLabel}
        </div>
      );
    }

    const open = targetPopoverOpen === item.id;
    const canEditDestinationForItem =
      canEditPurchaseRequestDestination ||
      (canEditRejectedItemDestination &&
        item.approvalStatus === "rechazada");
    const disabled =
      !canEditDestinationForItem || !selectedProjectIdNumber;

    return (
      <div className="flex gap-2">
        <Popover
          open={open}
          onOpenChange={nextOpen => {
            setTargetPopoverOpen(nextOpen ? item.id : null);
            setTargetSearch("");
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              disabled={disabled}
              className="h-9 min-w-0 flex-1 justify-between px-3 font-normal"
            >
              <span className="truncate">
                {draft.targetSelection?.label ?? "Subproyecto o activo fijo"}
              </span>
              <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            className="w-[min(520px,calc(100vw-2rem))] p-0"
            align="start"
          >
            <Command shouldFilter={false}>
              <CommandInput
                placeholder="Buscar subproyecto o activo fijo..."
                value={targetSearch}
                onValueChange={setTargetSearch}
              />
              <CommandList>
                {isLoadingTargetOptions ? (
                  <div className="p-3 text-sm text-muted-foreground">
                    Buscando opciones...
                  </div>
                ) : (
                  <>
                    <CommandEmpty>No se encontraron opciones.</CommandEmpty>
                    {(targetOptions?.subprojects ?? []).length > 0 ? (
                      <CommandGroup heading="Subproyectos">
                        {(targetOptions?.subprojects ?? []).map(
                          (subproject: any) => {
                            const selected =
                              draft.targetSelection?.targetType ===
                                "subproyecto" &&
                              draft.targetSelection.subProjectId ===
                                subproject.id;

                            return (
                              <CommandItem
                                key={`subproject-${subproject.id}`}
                                value={`subproject-${subproject.id}-${subproject.code}-${subproject.name}`}
                                onSelect={() => {
                                  updateItemTargetDraft(
                                    item,
                                    buildSubprojectTargetSelection(subproject)
                                  );
                                  setTargetPopoverOpen(null);
                                  setTargetSearch("");
                                }}
                              >
                                <Check
                                  className={`mr-2 h-4 w-4 ${
                                    selected ? "opacity-100" : "opacity-0"
                                  }`}
                                />
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium">
                                    {subproject.code} - {subproject.name}
                                  </p>
                                  {subproject.description ? (
                                    <p className="truncate text-xs text-muted-foreground">
                                      {subproject.description}
                                    </p>
                                  ) : null}
                                </div>
                              </CommandItem>
                            );
                          }
                        )}
                      </CommandGroup>
                    ) : null}

                    {(targetOptions?.fixedAssets ?? []).length > 0 ? (
                      <CommandGroup heading="Activos fijos">
                        {(targetOptions?.fixedAssets ?? []).map(
                          (asset: any) => {
                            const selected =
                              draft.targetSelection?.targetType ===
                                "activo_fijo" &&
                              draft.targetSelection.fixedAssetSapItemCode ===
                                asset.itemCode;

                            return (
                              <CommandItem
                                key={`asset-${asset.itemCode}`}
                                value={`asset-${asset.itemCode}-${asset.description}`}
                                onSelect={() => {
                                  updateItemTargetDraft(
                                    item,
                                    buildFixedAssetTargetSelection(asset)
                                  );
                                  setTargetPopoverOpen(null);
                                  setTargetSearch("");
                                }}
                              >
                                <Check
                                  className={`mr-2 h-4 w-4 ${
                                    selected ? "opacity-100" : "opacity-0"
                                  }`}
                                />
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium">
                                    {asset.itemCode} - {asset.description}
                                  </p>
                                  {asset.itemGroup ? (
                                    <p className="truncate text-xs text-muted-foreground">
                                      {asset.itemGroup}
                                    </p>
                                  ) : null}
                                </div>
                              </CommandItem>
                            );
                          }
                        )}
                      </CommandGroup>
                    ) : null}
                  </>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>

        {draft.targetSelection && !disabled ? (
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-9 w-9 shrink-0"
            onClick={() => updateItemTargetDraft(item, null)}
            aria-label="Limpiar destino del ítem"
          >
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
    );
  };

  const openRequest = (id: number) => {
    setSelectedId(id);
    const row = requests?.find((entry: any) => entry.purchaseRequest.id === id);
    setEditNotes(row?.purchaseRequest.notes || "");
    setEditNeededBy(
      row?.purchaseRequest.neededBy
        ? new Date(row.purchaseRequest.neededBy).toISOString().slice(0, 10)
        : ""
    );
    setEditPurchaseType(
      (row?.purchaseRequest.purchaseType || "local") as PurchaseType
    );
    setEditPrintDestination(row?.purchaseRequest.printDestination || "");
    setEditItems({});
    setConvertQuantities({});
    setTargetPopoverOpen(null);
    setTargetSearch("");
    setDebouncedTargetSearch("");
    setSelectedItemIds([]);
    setApprovalItemDecisions({});
    setRejectReason("");
    setIsAnnulFormOpen(false);
    setApprovalComment("");
    setDiscardRejectedItem(null);
    setDiscardReason("");
  };

  const toggleRequestSelection = (id: number, checked: boolean) => {
    setSelectedRequestIds(current =>
      checked
        ? Array.from(new Set([...current, id]))
        : current.filter(entry => entry !== id)
    );
  };

  const toggleAllConvertibleRequests = (checked: boolean) => {
    setSelectedRequestIds(checked ? convertibleRequestIds : []);
  };

  const handleSaveChanges = () => {
    if (!detail) return;
    const items = buildItemUpdatePayload();
    if (!items) return;

    updateMutation.mutate({
      id: detail.purchaseRequest.id,
      purchaseType: editPurchaseType,
      neededBy: editNeededBy || undefined,
      printDestination: toNullablePrintText(editPrintDestination),
      notes: editNotes || undefined,
      items,
    });
  };

  const handleSubmitForApproval = async () => {
    if (!detail || !canSubmitSelectedPurchaseRequest) return;
    const items = buildItemUpdatePayload();

    try {
      await updateMutation.mutateAsync({
        id: detail.purchaseRequest.id,
        purchaseType: editPurchaseType,
        neededBy: editNeededBy || undefined,
        printDestination: toNullablePrintText(editPrintDestination),
        notes: editNotes || undefined,
        items,
      });
      submitForApprovalMutation.mutate({ id: detail.purchaseRequest.id });
    } catch {
      // updateMutation displays the validation or server error toast.
    }
  };

  const handleResubmitRejectedItems = () => {
    if (!detail || !canResolveRejectedItems) return;
    const items = buildRejectedItemUpdatePayload();
    if (!items) return;
    resubmitRejectedItemsMutation.mutate({
      id: detail.purchaseRequest.id,
      items,
    });
  };

  const handleDiscardRejectedItem = () => {
    if (!detail || !discardRejectedItem || !canResolveRejectedItems) return;
    const comment = discardReason.trim();
    if (comment.length < 5) {
      toast.error("Indica un motivo de al menos 5 caracteres");
      return;
    }
    discardRejectedItemsMutation.mutate({
      id: detail.purchaseRequest.id,
      itemIds: [discardRejectedItem.id],
      comment,
    });
  };

  const persistApprovalQuantityChanges = async (
    approvedItemIds: number[],
    showNoChanges = false
  ) => {
    if (!detail || !canReviewSelectedPurchaseRequest) return false;
    const items = buildApprovalQuantityUpdates(approvedItemIds);
    if (!items) return false;
    if (items.length === 0) {
      if (showNoChanges) toast.info("No hay cambios de cantidad por guardar");
      return true;
    }

    await updatePendingQuantitiesMutation.mutateAsync({
      id: detail.purchaseRequest.id,
      items,
    });
    return true;
  };

  const handleSaveApprovalQuantities = async () => {
    try {
      await persistApprovalQuantityChanges(approvalSelectedItemIds, true);
    } catch {
      // The mutation displays the server error.
    }
  };

  const handleReviewApproval = async (
    decision: "approve" | "reject",
    approvedItemIdsOverride?: number[]
  ) => {
    if (!detail || !canReviewSelectedPurchaseRequest) return;
    const comment = approvalComment.trim();
    const selectedApprovalIds = (
      approvedItemIdsOverride ?? approvalSelectedItemIds
    ).filter(itemId => pendingApprovalItemIds.includes(itemId));
    if (decision === "approve" && selectedApprovalIds.length === 0) {
      toast.error("Marca al menos un ítem para aprobar");
      return;
    }
    if (
      decision === "approve" &&
      selectedApprovalIds.length < pendingApprovalItemIds.length &&
      comment.length < 5
    ) {
      toast.error(
        "Indica un motivo de al menos 5 caracteres para los ítems no seleccionados"
      );
      return;
    }
    if (decision === "reject" && comment.length < 5) {
      toast.error("Indica un motivo de rechazo de al menos 5 caracteres");
      return;
    }

    try {
      const quantitiesSaved = await persistApprovalQuantityChanges(
        decision === "approve" ? selectedApprovalIds : []
      );
      if (!quantitiesSaved) return;
    } catch {
      return;
    }

    reviewApprovalMutation.mutate({
      id: detail.purchaseRequest.id,
      decision,
      comment: comment || undefined,
      approvedItemIds: decision === "approve" ? selectedApprovalIds : undefined,
    });
  };

  const handleFinalizeApprovalReview = () => {
    if (approvalSelectedItemIds.length === 0) {
      void handleReviewApproval("reject", []);
      return;
    }
    void handleReviewApproval("approve", approvalSelectedItemIds);
  };

  const handleReopenRejected = () => {
    if (!detail || !canReopenSelectedPurchaseRequest) return;
    reopenRejectedMutation.mutate({ id: detail.purchaseRequest.id });
  };

  const handleConvertToPurchaseOrder = () => {
    if (!detail) return;
    const itemsToConvert = buildConversionPayload();
    if (!itemsToConvert || itemsToConvert.length === 0) return;

    convertMutation.mutate({
      purchaseRequestId: detail.purchaseRequest.id,
      selectedItemIds: itemsToConvert.map(item => item.purchaseRequestItemId),
      itemsToConvert,
    });
  };

  const handlePrintDocument = () => {
    if (!detail) return;

    const purchaseRequest = detail.purchaseRequest;
    const documentNumber =
      purchaseRequest.sapDocumentNumber || purchaseRequest.requestNumber;
    const jobLabel = detail.project
      ? `${detail.project.code} ${detail.project.name}`
      : projectLabel;
    const warehouseLabel =
      editPrintDestination.trim() ||
      purchaseRequest.printDestination?.trim() ||
      detail.warehouse?.displayName ||
      detail.project?.name ||
      projectLabel;
    const requestedByLabel =
      detail.requestedBy?.name ||
      detail.requestedBy?.email ||
      detail.createdBy?.name ||
      detail.createdBy?.email ||
      "-";
    const observations = editNotes.trim() || "-";
    const totalQuantity = selectedItems.reduce((sum: number, item: any) => {
      const quantity = Number(item.quantity || 0);
      return sum + (Number.isFinite(quantity) ? quantity : 0);
    }, 0);
    const itemRows = selectedItems
      .map((item: any) => {
        const draft = getItemDraft(item);
        const quantity = formatQuantity(item.quantity);
        const code = item.currentSapItemCode || item.originalSapItemCode || "-";
        const partNumber = getPurchaseRequestItemPartNumber(item);
        const requesterItemName =
          getRequesterItemNameForTemporaryFixedAsset(item);
        const itemDescriptionMarkup = requesterItemName
          ? `${escapeHtml(item.itemName)}<br><span class="muted">Solicitado: ${escapeHtml(requesterItemName)}</span>`
          : escapeHtml(item.itemName);
        return `
          <tr>
            ${isProcurementApprover ? "" : `<td>${escapeHtml(code)}</td>`}
            <td class="numeric">${escapeHtml(quantity)}</td>
            <td>${itemDescriptionMarkup}</td>
            ${isProcurementApprover ? "" : `<td>${escapeHtml(partNumber)}</td>`}
            <td>${escapeHtml(getItemTargetLabel(item))}</td>
            <td>${escapeHtml(draft.brand || "-")}</td>
            <td>${escapeHtml(item.unit || "-")}</td>
            <td>${escapeHtml(draft.costResponsible || "-")}</td>
          </tr>
        `;
      })
      .join("");

    const printWindow = window.open("", "_blank", "width=840,height=1000");
    if (!printWindow) {
      toast.error("No se pudo abrir la ventana de impresión");
      return;
    }

    printWindow.document.write(`
      <!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>${escapeHtml(purchaseRequest.requestNumber)}</title>
          <style>
            @page { size: A4 portrait; margin: 10mm; }
            * { box-sizing: border-box; }
            body {
              color: #000;
              font-family: Arial, Helvetica, sans-serif;
              font-size: 10px;
              margin: 0;
              background: #ffffff;
            }
            .sheet {
              margin: 0 auto;
              max-width: 190mm;
              padding: 8mm 4mm 10mm;
            }
            .header {
              align-items: flex-start;
              display: grid;
              grid-template-columns: 70px minmax(0, 1fr) 132px;
              gap: 12px;
            }
            .logo {
              display: block;
              height: 48px;
              object-fit: contain;
              width: 66px;
            }
            .company {
              color: #000;
              font-size: 13px;
              font-weight: 800;
              line-height: 1.4;
              text-align: center;
            }
            .title-box {
              display: inline-block;
              font-size: 13px;
              margin-top: 2px;
              padding: 2px 0;
            }
            .document-number {
              border: 5px double #222;
              color: #000;
              font-size: 11px;
              font-weight: 800;
              margin-top: 1mm;
              padding: 5px 8px;
              text-align: center;
            }
            .meta {
              display: grid;
              gap: 6px 34px;
              grid-template-columns: 1fr 1fr;
              margin-top: 8mm;
            }
            .field {
              display: grid;
              grid-template-columns: 96px 1fr;
              gap: 8px;
              min-height: 16px;
            }
            .label {
              color: #000;
              font-weight: 800;
            }
            .value {
              color: #000;
              font-weight: 700;
            }
            table {
              border-collapse: collapse;
              margin-top: 6mm;
              table-layout: fixed;
              width: 100%;
            }
            th, td {
              border-bottom: 2px solid #111;
              border-top: 2px solid #111;
              overflow-wrap: anywhere;
              padding: 3px 4px;
              vertical-align: top;
            }
            th {
              color: #000;
              font-weight: 800;
              text-align: left;
            }
            .numeric {
              font-weight: 800;
              text-align: right;
            }
            .muted {
              color: #444;
              font-size: 9px;
              font-weight: 700;
            }
            .summary td {
              border-top: 2px solid #111;
              font-weight: 800;
            }
            .observations {
              display: grid;
              grid-template-columns: 96px 1fr;
              gap: 34px;
              margin-top: 9mm;
            }
            .observation-text {
              font-weight: 700;
              min-height: 34px;
              white-space: pre-wrap;
            }
            .signatures {
              align-items: end;
              display: grid;
              gap: 16px;
              grid-template-columns: repeat(3, 1fr);
              margin: 18mm auto 0;
              max-width: 170mm;
            }
            .signature-line {
              border-top: 2px solid #111;
              font-size: 12px;
              font-weight: 700;
              padding-top: 4px;
              text-align: center;
            }
            @media print {
              .sheet { max-width: none; padding: 0; }
            }
            ${getReadablePrintStyles()}
          </style>
        </head>
        <body>
          <main class="sheet">
            <section class="header">
              ${getPrintLogoMarkup()}
              <div class="company">
                <div>HIDALGO E HIDALGO HONDURAS S.A. DE C.V.</div>
                <div>${escapeHtml(warehouseLabel)}</div>
                <div class="title-box">SOLICITUD DE COMPRA</div>
              </div>
              <div class="document-number">${escapeHtml(documentNumber)}</div>
            </section>

            <section class="meta">
              <div class="field">
                <div class="label">Fecha:</div>
                <div class="value">${escapeHtml(formatPrintDate(purchaseRequest.createdAt))}</div>
              </div>
              <div class="field">
                <div class="label">Job:</div>
                <div class="value">${escapeHtml(jobLabel)}</div>
              </div>
              <div class="field">
                <div class="label">Solicitado:</div>
                <div class="value">${escapeHtml(requestedByLabel)}</div>
              </div>
            </section>

            <table>
              <thead>
                <tr>
                  ${isProcurementApprover ? "" : '<th style="width: 13%;">Codigo</th>'}
                  <th style="width: 9%;" class="numeric">Cantidad</th>
                  <th style="width: 18%;">Descripción</th>
                  ${isProcurementApprover ? "" : '<th style="width: 12%;">No. Parte</th>'}
                  <th style="width: 17%;">Destino</th>
                  <th style="width: 10%;">Marca</th>
                  <th style="width: 7%;">U.M</th>
                  <th style="width: 14%;">Responsable compra</th>
                </tr>
              </thead>
              <tbody>
                ${itemRows || `<tr><td colspan="${isProcurementApprover ? 6 : 8}">Sin ítems</td></tr>`}
                <tr class="summary">
                  <td colspan="${isProcurementApprover ? 4 : 6}">Total solicitado</td>
                  <td class="numeric">${escapeHtml(formatQuantity(totalQuantity))}</td>
                  <td></td>
                </tr>
              </tbody>
            </table>

            <section class="observations">
              <div class="label">Observaciones:</div>
              <div class="observation-text">${escapeHtml(observations)}</div>
            </section>

            <section class="signatures">
              <div class="signature-line">Elaborado por:</div>
              <div class="signature-line">Solicitado por:</div>
              <div class="signature-line">Autorizado por:</div>
            </section>
          </main>
        </body>
      </html>
    `);
    printWindow.document.close();
    printWindowWhenReady(printWindow);
  };

  const exportPurchaseRequestsExcel = async () => {
    if (isExportingExcel) return;
    setIsExportingExcel(true);
    try {
      const exportRows = await fetchAllFilteredPages((exportPage, pageSize) =>
        utils.purchaseRequests.listPage.fetch({
          projectId:
            projectFilter === "all" ? undefined : Number(projectFilter),
          search: debouncedSearchTerm.trim() || undefined,
          purchaseType:
            purchaseTypeFilter === "all" ? undefined : purchaseTypeFilter,
          status:
            effectiveStatusFilter === "all" ? undefined : effectiveStatusFilter,
          page: exportPage,
          pageSize,
          includePrintedDocumentContent: false,
          includeExportItems: true,
        })
      );
      if (exportRows.length === 0) {
        toast.error("No hay solicitudes de compra para exportar");
        return;
      }
      if (exportRows.some(row => row.exportItems === undefined)) {
        throw new Error("El detalle de artículos no está disponible");
      }

      const columns: ExcelColumn<(typeof exportRows)[number]>[] = [
        {
          header: "No. Solicitud",
          value: row => row.purchaseRequest.requestNumber,
        },
        {
          header: "No. Req.",
          value: formatPurchaseRequestRequestNumbers,
        },
        {
          header: "Proyecto",
          value: row =>
            row.projectSummary?.label ||
            (row.project ? `${row.project.code} — ${row.project.name}` : "—"),
        },
        {
          header: "Requiriente",
          value: formatPurchaseRequestRequestedBy,
        },
        {
          header: "Aprobado por",
          value: formatPurchaseRequestApprovedBy,
        },
        {
          header: "Tipo de Compra",
          value: row => getPurchaseTypeLabel(row.purchaseRequest.purchaseType),
        },
        {
          header: "Fecha creación",
          value: row =>
            getPurchaseRequestExportDate(row.purchaseRequest.createdAt),
          numFmt: "dd/mm/yyyy",
        },
        {
          header: "Doc SAP",
          value: row => row.purchaseRequest.sapDocumentNumber || "—",
        },
        {
          header: "Estatus",
          value: row =>
            STATUS_LABELS[
              getEffectivePurchaseRequestStatus(
                row.purchaseRequest.status,
                row.purchaseRequest.approvalStatus,
                row.approvalSummary
              )
            ] || row.purchaseRequest.status,
        },
        {
          header: "Fecha necesaria",
          value: row =>
            getPurchaseRequestExportDate(row.purchaseRequest.neededBy),
          numFmt: "dd/mm/yyyy",
        },
        {
          header: "Documento",
          value: row =>
            row.purchaseRequest.hasPrintedDocument ? "Listo" : "Pendiente",
        },
      ];
      await downloadWorkbook(buildDatedExcelFileName("solicitudes-compra"), [
        { sheetName: "Solicitudes de Compra", columns, rows: exportRows },
        buildPurchaseRequestItemsWorksheet(exportRows),
      ]);
    } catch {
      toast.error("No se pudo exportar el archivo Excel");
    } finally {
      setIsExportingExcel(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>Solicitudes de Compra</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void exportPurchaseRequestsExcel()}
            disabled={!requestsPage?.total || isExportingExcel}
          >
            <Download className="mr-2 h-4 w-4" />
            {isExportingExcel ? "Exportando..." : "Exportar Excel"}
          </Button>
          {canConvert && selectedRequestIds.length > 1 ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                onClick={() =>
                  unifiedConvertMutation.mutate({
                    purchaseRequestIds: selectedRequestIds,
                  })
                }
                disabled={unifiedConvertMutation.isPending}
              >
                <ShoppingCart className="mr-2 h-4 w-4" />
                {unifiedConvertMutation.isPending
                  ? "Creando..."
                  : `Crear orden de compra unificada (${selectedRequestIds.length})`}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchTerm}
            onChange={event => setSearchTerm(event.target.value)}
            placeholder={
              PROCUREMENT_APPROVALS_ENABLED
                ? "Buscar por SC, REQ, artículo, proyecto, requiriente, aprobador o documento..."
                : "Buscar por SC, REQ, artículo, proyecto, requiriente o documento..."
            }
            className="h-10 pl-9"
          />
        </div>
        <ProjectFilterSelect
          value={projectFilter}
          onValueChange={setProjectFilter}
        />
        <Select
          value={purchaseTypeFilter}
          onValueChange={value =>
            setPurchaseTypeFilter(value as PurchaseType | "all")
          }
        >
          <SelectTrigger className="h-10 w-full lg:w-64">
            <SelectValue placeholder="Tipo de compra" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos los tipos</SelectItem>
            <SelectItem value="compra_directa">Compra Directa</SelectItem>
            <SelectItem value="local">Compra Local</SelectItem>
            <SelectItem value="extranjera">Compra Extranjera</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={effectiveStatusFilter}
          onValueChange={value => {
            if (!isProcurementApprover) setStatusFilter(value);
          }}
        >
          <SelectTrigger className="h-10 w-full lg:w-56">
            <SelectValue placeholder="Estado" />
          </SelectTrigger>
          <SelectContent>
            {isProcurementApprover ? (
              <SelectItem value="en_revision">
                Pendiente de aprobación
              </SelectItem>
            ) : (
              <>
                <SelectItem value="all">Todos los estados</SelectItem>
                {getStatusFilterOptions(PROCUREMENT_APPROVALS_ENABLED).map(
                  ([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  )
                )}
              </>
            )}
          </SelectContent>
        </Select>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-muted-foreground">
              Cargando solicitudes de compra...
            </div>
          ) : requestsError ? (
            <div className="p-8 text-center text-destructive">
              No se pudieron cargar las solicitudes de compra:{" "}
              {requestsError.message}
            </div>
          ) : !(requests || []).length ? (
            <div className="p-8 text-center text-muted-foreground">
              No hay solicitudes de compra registradas
            </div>
          ) : !filteredRequests.length ? (
            <div className="p-8 text-center text-muted-foreground">
              No hay solicitudes de compra que coincidan con los filtros
            </div>
          ) : (
            <>
              <div className="space-y-3 p-3 md:hidden">
                {filteredRequests.map((row: any) => {
                  const canSelectForUnified = canConvertPurchaseRequestRow(row);
                  const effectiveStatus = getEffectivePurchaseRequestStatus(
                    row.purchaseRequest.status,
                    row.purchaseRequest.approvalStatus,
                    row.approvalSummary
                  );
                  const itemsExpanded =
                    expandedItemsId === row.purchaseRequest.id;

                  return (
                    <article
                      key={row.purchaseRequest.id}
                      className="space-y-3 rounded-xl border border-border/70 bg-card p-4 shadow-sm"
                    >
                      <div className="flex items-start gap-3">
                        {canConvert ? (
                          <Checkbox
                            className="mt-0.5"
                            checked={selectedRequestIds.includes(
                              row.purchaseRequest.id
                            )}
                            onCheckedChange={checked =>
                              toggleRequestSelection(
                                row.purchaseRequest.id,
                                checked === true
                              )
                            }
                            disabled={!canSelectForUnified}
                            aria-label={`Seleccionar ${row.purchaseRequest.requestNumber}`}
                          />
                        ) : null}
                        <div className="min-w-0 flex-1">
                          <DocumentNumberButton
                            className="leading-tight"
                            onClick={() =>
                              openRequest(row.purchaseRequest.id)
                            }
                            ariaLabel={`Abrir ${row.purchaseRequest.requestNumber}`}
                          >
                            {row.purchaseRequest.requestNumber}
                          </DocumentNumberButton>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {formatPurchaseRequestRequestNumbers(row)}
                          </p>
                        </div>
                        <Badge
                          variant="outline"
                          className={`shrink-0 text-[10px] ${
                            STATUS_COLORS[effectiveStatus] || ""
                          }`}
                        >
                          {STATUS_LABELS[effectiveStatus] ||
                            row.purchaseRequest.status}
                        </Badge>
                      </div>

                      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                        <div className="col-span-2 min-w-0">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                            Proyecto
                          </dt>
                          <dd className="mt-1 text-xs leading-snug">
                            {row.projectSummary?.label ||
                              (row.project
                                ? `${row.project.code} — ${row.project.name}`
                                : "—")}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                            Requiriente
                          </dt>
                          <dd className="mt-1 text-xs leading-snug">
                            {formatPurchaseRequestRequestedBy(row)}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                            Tipo de compra
                          </dt>
                          <dd className="mt-1 text-xs">
                            {getPurchaseTypeLabel(
                              row.purchaseRequest.purchaseType
                            )}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                            Fecha creación
                          </dt>
                          <dd className="mt-1 text-xs">
                            {row.purchaseRequest.createdAt
                              ? new Date(
                                  row.purchaseRequest.createdAt
                                ).toLocaleDateString("es-HN")
                              : "—"}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                            Fecha necesaria
                          </dt>
                          <dd className="mt-1 text-xs">
                            {row.purchaseRequest.neededBy
                              ? new Date(
                                  row.purchaseRequest.neededBy
                                ).toLocaleDateString("es-HN")
                              : "—"}
                          </dd>
                        </div>
                      </dl>

                      <div className="border-t border-border/70 pt-3">
                        <DocumentItemsAccordionTrigger
                          expanded={itemsExpanded}
                          count={row.itemCount ?? 0}
                          onToggle={() =>
                            setExpandedItemsId(
                              itemsExpanded ? null : row.purchaseRequest.id
                            )
                          }
                        />
                        {itemsExpanded ? (
                          <DocumentItemsAccordionPanel
                            items={expandedItemsDetail?.items}
                            isLoading={isLoadingExpandedItems}
                            error={expandedItemsError}
                          />
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
                        {PROCUREMENT_APPROVALS_ENABLED ? (
                          <Badge
                            variant="outline"
                            className={`text-[10px] ${
                              APPROVAL_STATUS_COLORS[
                                getPurchaseRequestApprovalDisplayStatus(
                                  row.purchaseRequest.approvalStatus,
                                  row.approvalSummary
                                )
                              ] || ""
                            }`}
                          >
                            {formatApprovalStatus(
                              row.purchaseRequest.approvalStatus,
                              row.approvalSummary
                            )}
                          </Badge>
                        ) : null}
                        {row.purchaseRequest.sapDocumentNumber ? (
                          <Badge variant="outline" className="text-[10px]">
                            SAP {row.purchaseRequest.sapDocumentNumber}
                          </Badge>
                        ) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          className="ml-auto"
                          onClick={() => openRequest(row.purchaseRequest.id)}
                        >
                          <Eye className="mr-2 h-4 w-4" />
                          Ver detalle
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="relative isolate hidden max-w-full overflow-x-auto md:block">
              <table className="w-full min-w-[1700px] border-separate border-spacing-0 text-sm">
                <thead>
                  <tr className="border-b border-border">
                    {canConvert ? (
                      <th className="w-16 p-3 text-left">
                        <Checkbox
                          checked={
                            allConvertibleSelected
                              ? true
                              : someConvertibleSelected
                                ? "indeterminate"
                                : false
                          }
                          onCheckedChange={checked =>
                            toggleAllConvertibleRequests(checked === true)
                          }
                          aria-label="Seleccionar solicitudes convertibles"
                          disabled={convertibleRequestIds.length === 0}
                        />
                      </th>
                    ) : null}
                    <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      No. Solicitud
                    </th>
                    <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Artículos
                    </th>
                    {!isProcurementApprover ? (
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        No. Req.
                      </th>
                    ) : null}
                    <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Proyecto
                    </th>
                    <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Requiriente
                    </th>
                    <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Tipo de Compra
                    </th>
                    <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Fecha creación
                    </th>
                    {!isProcurementApprover ? (
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Estado SC
                      </th>
                    ) : null}
                    {PROCUREMENT_APPROVALS_ENABLED &&
                    !isProcurementApprover ? (
                      <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Aprobación
                      </th>
                    ) : null}
                    <th className="p-3 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Fecha necesaria
                    </th>
                    <th className="sticky right-0 z-30 w-[112px] min-w-[112px] border-l border-border/60 bg-card p-3 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground shadow-[-10px_0_14px_-12px_rgba(0,0,0,0.55)]">
                      Acciones
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRequests.map((row: any) => {
                    const canSelectForUnified =
                      canConvertPurchaseRequestRow(row);
                    const itemsExpanded =
                      expandedItemsId === row.purchaseRequest.id;

                    return (
                      <Fragment key={row.purchaseRequest.id}>
                        <tr className="border-b border-border last:border-0">
                        {canConvert ? (
                          <td className="p-3">
                            <Checkbox
                              checked={selectedRequestIds.includes(
                                row.purchaseRequest.id
                              )}
                              onCheckedChange={checked =>
                                toggleRequestSelection(
                                  row.purchaseRequest.id,
                                  checked === true
                                )
                              }
                              disabled={!canSelectForUnified}
                              aria-label={`Seleccionar ${row.purchaseRequest.requestNumber}`}
                            />
                          </td>
                        ) : null}
                        <td className="p-3 font-medium">
                          <DocumentNumberButton
                            onClick={() =>
                              openRequest(row.purchaseRequest.id)
                            }
                            ariaLabel={`Abrir ${row.purchaseRequest.requestNumber}`}
                          >
                            {row.purchaseRequest.requestNumber}
                          </DocumentNumberButton>
                        </td>
                        <td className="p-3">
                          <DocumentItemsAccordionTrigger
                            expanded={itemsExpanded}
                            count={row.itemCount ?? 0}
                            onToggle={() =>
                              setExpandedItemsId(
                                itemsExpanded ? null : row.purchaseRequest.id
                              )
                            }
                          />
                        </td>
                        {!isProcurementApprover ? (
                          <td className="p-3 text-xs font-medium">
                            {formatPurchaseRequestRequestNumbers(row)}
                          </td>
                        ) : null}
                        <td className="p-3 text-xs">
                          {row.projectSummary?.label ||
                            (row.project
                              ? `${row.project.code} — ${row.project.name}`
                              : "—")}
                        </td>
                        <td className="p-3 text-xs">
                          {formatPurchaseRequestRequestedBy(row)}
                        </td>
                        <td className="p-3 text-xs">
                          {getPurchaseTypeLabel(
                            row.purchaseRequest.purchaseType
                          )}
                        </td>
                        <td className="p-3 text-xs">
                          {row.purchaseRequest.createdAt
                            ? new Date(
                                row.purchaseRequest.createdAt
                              ).toLocaleDateString("es-HN")
                            : "—"}
                        </td>
                        {!isProcurementApprover ? (
                          <td className="p-3">
                            <Badge
                              variant="outline"
                              className={`text-xs ${
                                STATUS_COLORS[
                                  getEffectivePurchaseRequestStatus(
                                    row.purchaseRequest.status,
                                    row.purchaseRequest.approvalStatus,
                                    row.approvalSummary
                                  )
                                ] || ""
                              }`}
                            >
                              {STATUS_LABELS[
                                getEffectivePurchaseRequestStatus(
                                  row.purchaseRequest.status,
                                  row.purchaseRequest.approvalStatus,
                                  row.approvalSummary
                                )
                              ] || row.purchaseRequest.status}
                            </Badge>
                          </td>
                        ) : null}
                        {PROCUREMENT_APPROVALS_ENABLED &&
                        !isProcurementApprover ? (
                          <td className="p-3">
                            <Badge
                              variant="outline"
                              className={`text-xs ${
                                APPROVAL_STATUS_COLORS[
                                  getPurchaseRequestApprovalDisplayStatus(
                                    row.purchaseRequest.approvalStatus,
                                    row.approvalSummary
                                  )
                                ] || ""
                              }`}
                            >
                              {formatApprovalStatus(
                                row.purchaseRequest.approvalStatus,
                                row.approvalSummary
                              )}
                            </Badge>
                          </td>
                        ) : null}
                        <td className="p-3 text-xs">
                          {row.purchaseRequest.neededBy
                            ? new Date(
                                row.purchaseRequest.neededBy
                              ).toLocaleDateString("es-HN")
                            : "—"}
                        </td>
                        <td className="sticky right-0 z-20 w-[112px] min-w-[112px] border-l border-border/60 bg-card p-3 text-right shadow-[-10px_0_14px_-12px_rgba(0,0,0,0.55)]">
                          <Button
                            variant="outline"
                            size="sm"
                              onClick={() =>
                                openRequest(row.purchaseRequest.id)
                              }
                          >
                            <Eye className="mr-2 h-4 w-4" />
                            Ver
                          </Button>
                        </td>
                        </tr>
                        {itemsExpanded ? (
                          <tr className="border-b border-border">
                            <td
                              colSpan={
                                8 +
                                (canConvert ? 1 : 0) +
                                (!isProcurementApprover ? 2 : 0) +
                                (PROCUREMENT_APPROVALS_ENABLED &&
                                !isProcurementApprover
                                  ? 1
                                  : 0)
                              }
                              className="p-0"
                            >
                              <DocumentItemsAccordionPanel
                                items={expandedItemsDetail?.items}
                                isLoading={isLoadingExpandedItems}
                                error={expandedItemsError}
                              />
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
          {requestsPage ? (
            <DataPagination
              page={requestsPage.page}
              pageSize={requestsPage.pageSize}
              total={requestsPage.total}
              totalPages={requestsPage.totalPages}
              onPageChange={setPage}
            />
          ) : null}
        </CardContent>
      </Card>

      <Dialog
        open={Boolean(selectedId)}
        onOpenChange={open => {
          if (!open) {
            setSelectedId(null);
            setRejectReason("");
            setIsAnnulFormOpen(false);
            setApprovalItemDecisions({});
            setApprovalComment("");
            setDiscardRejectedItem(null);
            setDiscardReason("");
          }
        }}
      >
        <DialogContent
          className={`flex max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-2xl border border-border/70 p-0 shadow-2xl sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100vw-2rem)] ${
            isCompactApprovalView
              ? "sm:max-w-[calc(100vw-2rem)] xl:max-w-[1400px]"
              : "h-[calc(100dvh-0.75rem)] max-w-[calc(100vw-0.75rem)] sm:h-[calc(100dvh-1.5rem)] sm:max-w-[1500px]"
          }`}
        >
          <DialogHeader
            className={`shrink-0 border-b border-border/70 px-5 py-5 pr-12 sm:px-8 ${
              isCompactApprovalView ? "px-4 py-3 sm:py-5" : "lg:px-8"
            }`}
          >
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-2">
                <DialogTitle
                  className={`font-bold tracking-tight ${
                    isCompactApprovalView
                      ? "text-2xl sm:text-3xl"
                      : "text-3xl sm:text-[2.15rem]"
                  }`}
                >
                  {detail?.purchaseRequest.requestNumber ||
                    "Solicitud de Compra"}
                </DialogTitle>
                <p className="text-sm text-muted-foreground">
                  {isCancelledPurchaseRequest
                    ? "Esta solicitud fue anulada y se muestra en modo solo lectura."
                    : isPartiallyApprovedPurchaseRequest
                      ? "Corrige y reenvía únicamente los ítems rechazados, o márcalos como no aprobados definitivamente para cerrar la revisión."
                      : isConvertedPurchaseRequest
                      ? "Esta solicitud ya fue convertida a orden de compra y se muestra en modo solo lectura."
                      : !PROCUREMENT_APPROVALS_ENABLED
                        ? "Revisa la solicitud y conviértela directamente en orden de compra cuando esté lista."
                        : isRejectedPurchaseRequest
                          ? "La aprobación fue rechazada. El responsable debe reabrirla antes de corregirla y reenviarla."
                          : isPendingApprovalPurchaseRequest
                            ? "La solicitud está pendiente de decisión y permanece bloqueada para edición."
                            : isApprovedPurchaseRequest
                              ? "La solicitud fue aprobada y puede convertirse a orden de compra."
                              : "Revisa y completa la solicitud antes de enviarla a aprobación."}
                </p>
              </div>
              {detail && (
                <div className="flex flex-wrap items-center gap-2">
                  {!isCompactApprovalView ? (
                    <Badge
                      variant="outline"
                      className={`rounded-full px-3 py-1 text-xs uppercase ${
                        STATUS_COLORS[
                          getEffectivePurchaseRequestStatus(
                            detail.purchaseRequest.status,
                            detail.purchaseRequest.approvalStatus,
                            detail.approvalSummary
                          )
                        ] || ""
                      }`}
                    >
                      {STATUS_LABELS[
                        getEffectivePurchaseRequestStatus(
                          detail.purchaseRequest.status,
                          detail.purchaseRequest.approvalStatus,
                          detail.approvalSummary
                        )
                      ] || detail.purchaseRequest.status}
                    </Badge>
                  ) : null}
                  <Badge
                    variant="secondary"
                    className="rounded-full px-3 py-1 text-xs"
                  >
                    {isCompactApprovalView
                      ? approvalReviewItems.length
                      : selectedItems.length}{" "}
                    ítem(s)
                  </Badge>
                  {PROCUREMENT_APPROVALS_ENABLED &&
                  !isCompactApprovalView ? (
                    <Badge
                      variant="outline"
                      className={`rounded-full px-3 py-1 text-xs uppercase ${
                        APPROVAL_STATUS_COLORS[
                          getPurchaseRequestApprovalDisplayStatus(
                            detail.purchaseRequest.approvalStatus,
                            detail.approvalSummary
                          )
                        ] || ""
                      }`}
                    >
                      Aprobación:{" "}
                      {formatApprovalStatus(
                        detail.purchaseRequest.approvalStatus,
                        detail.approvalSummary
                      )}
                    </Badge>
                  ) : null}
                </div>
              )}
            </div>
          </DialogHeader>

          {!detail && (isLoadingDetail || detailError) ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-6 py-16 text-center">
              <div className="max-w-md space-y-2">
                <p className="text-sm font-medium">
                  {detailError
                    ? "No se pudo cargar la solicitud de compra"
                    : "Cargando solicitud de compra..."}
                </p>
                {detailError ? (
                  <p className="text-sm text-muted-foreground">
                    {detailError.message}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {detail &&
            (isCompactApprovalView ? (
              <CompactProcurementApprovalPanel
                summaryFields={[
                  {
                    label: "Proyecto",
                    value: projectLabel,
                    icon: "project",
                  },
                  {
                    label: "Tipo de compra",
                    value: purchaseTypeLabel,
                    icon: "purchase",
                  },
                  {
                    label: "Fecha necesaria",
                    value: detail.purchaseRequest.neededBy
                      ? new Date(
                          detail.purchaseRequest.neededBy
                        ).toLocaleDateString("es-HN")
                      : "—",
                    icon: "date",
                  },
                ]}
                detailTitle={`Ítems por revisar (${approvalReviewItems.length})`}
                detailContent={
                  <>
                    <div className="space-y-3 p-3 md:hidden">
                      {approvalReviewItems.map((item: any) => (
                        <article
                          key={item.id}
                          className="space-y-3 rounded-xl border border-border/70 bg-card p-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <p className="font-medium leading-snug">
                              {item.itemName}
                            </p>
                            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                              {item.currentSapItemCode ||
                                item.originalSapItemCode ||
                                "—"}
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            <Label
                              htmlFor={`compact-approval-quantity-${item.id}`}
                              className="text-xs text-muted-foreground"
                            >
                              Cantidad a aprobar
                            </Label>
                            <div className="flex items-center gap-2">
                              <Input
                                id={`compact-approval-quantity-${item.id}`}
                                className="h-10 flex-1 text-right font-mono"
                                type="number"
                                min="0.01"
                                step="0.01"
                                value={getApprovalQuantityDraft(item)}
                                onChange={event =>
                                  updateApprovalQuantityDraft(
                                    item,
                                    event.target.value
                                  )
                                }
                                disabled={
                                  approvalItemDecisions[item.id] !==
                                    "approve" ||
                                  updatePendingQuantitiesMutation.isPending ||
                                  reviewApprovalMutation.isPending
                                }
                              />
                              <span className="min-w-10 text-xs text-muted-foreground">
                                {item.unit || ""}
                              </span>
                            </div>
                          </div>
                          <div className="border-t border-border/70 pt-2 text-xs text-muted-foreground">
                            <span className="font-medium text-foreground">
                              Destino:
                            </span>{" "}
                            {getItemTargetLabel(item)}
                          </div>
                          <div className="grid grid-cols-2 gap-2 border-t border-border/70 pt-3">
                            <label
                              htmlFor={`compact-approve-item-${item.id}`}
                              className={`flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
                                approvalItemDecisions[item.id] === "approve"
                                  ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                                  : "border-border/70 text-muted-foreground hover:bg-muted/30"
                              }`}
                            >
                              <Checkbox
                                id={`compact-approve-item-${item.id}`}
                                checked={
                                  approvalItemDecisions[item.id] === "approve"
                                }
                                onCheckedChange={checked =>
                                  updateApprovalItemDecision(
                                    item.id,
                                    "approve",
                                    checked === true
                                  )
                                }
                                disabled={isApprovalOperationPending}
                                className="data-[state=checked]:border-emerald-600 data-[state=checked]:bg-emerald-600"
                                aria-label={`Aprobar ${item.itemName}`}
                              />
                              Aprobar
                            </label>
                            <label
                              htmlFor={`compact-reject-item-${item.id}`}
                              className={`flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
                                approvalItemDecisions[item.id] === "reject"
                                  ? "border-red-500 bg-red-50 text-red-700"
                                  : "border-border/70 text-muted-foreground hover:bg-muted/30"
                              }`}
                            >
                              <Checkbox
                                id={`compact-reject-item-${item.id}`}
                                checked={
                                  approvalItemDecisions[item.id] === "reject"
                                }
                                onCheckedChange={checked =>
                                  updateApprovalItemDecision(
                                    item.id,
                                    "reject",
                                    checked === true
                                  )
                                }
                                disabled={isApprovalOperationPending}
                                className="data-[state=checked]:border-red-600 data-[state=checked]:bg-red-600"
                                aria-label={`Rechazar ${item.itemName}`}
                              />
                              Rechazar
                            </label>
                          </div>
                        </article>
                      ))}
                    </div>

                    <table className="hidden w-full min-w-[920px] text-sm md:table">
                      <thead className="bg-muted/30 text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-4 py-3 text-left">Artículo</th>
                          <th className="px-4 py-3 text-left">SAP</th>
                          <th className="px-4 py-3 text-right">
                            Cantidad a aprobar
                          </th>
                          <th className="px-4 py-3 text-left">Destino</th>
                          <th className="px-3 py-3 text-center">Aprobar</th>
                          <th className="px-3 py-3 text-center">Rechazar</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {approvalReviewItems.map((item: any) => (
                          <tr key={item.id}>
                            <td className="px-4 py-3 font-medium">
                              {item.itemName}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs">
                              {item.currentSapItemCode ||
                                item.originalSapItemCode ||
                                "—"}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center justify-end gap-2">
                                <Input
                                  className="h-9 w-32 text-right font-mono"
                                  type="number"
                                  min="0.01"
                                  step="0.01"
                                  value={getApprovalQuantityDraft(item)}
                                  onChange={event =>
                                    updateApprovalQuantityDraft(
                                      item,
                                      event.target.value
                                    )
                                  }
                                  disabled={
                                    approvalItemDecisions[item.id] !==
                                      "approve" ||
                                    updatePendingQuantitiesMutation.isPending ||
                                    reviewApprovalMutation.isPending
                                  }
                                  aria-label={`Cantidad a aprobar de ${item.itemName}`}
                                />
                                <span className="min-w-10 text-left text-xs text-muted-foreground">
                                  {item.unit || ""}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-muted-foreground">
                              {getItemTargetLabel(item)}
                            </td>
                            <td className="px-3 py-3 text-center">
                              <Checkbox
                                checked={
                                  approvalItemDecisions[item.id] === "approve"
                                }
                                onCheckedChange={checked =>
                                  updateApprovalItemDecision(
                                    item.id,
                                    "approve",
                                    checked === true
                                  )
                                }
                                disabled={isApprovalOperationPending}
                                className="mx-auto size-5 data-[state=checked]:border-emerald-600 data-[state=checked]:bg-emerald-600"
                                aria-label={`Aprobar ${item.itemName}`}
                              />
                            </td>
                            <td className="px-3 py-3 text-center">
                              <Checkbox
                                checked={
                                  approvalItemDecisions[item.id] === "reject"
                                }
                                onCheckedChange={checked =>
                                  updateApprovalItemDecision(
                                    item.id,
                                    "reject",
                                    checked === true
                                  )
                                }
                                disabled={isApprovalOperationPending}
                                className="mx-auto size-5 data-[state=checked]:border-red-600 data-[state=checked]:bg-red-600"
                                aria-label={`Rechazar ${item.itemName}`}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                }
                decisionContent={
                  approvalRejectedItemIds.length > 0 ? (
                    <section className="mt-4 rounded-xl border border-red-200 bg-red-50/30 p-4">
                      <div className="space-y-2">
                        <Label
                          htmlFor="purchase-request-line-rejection-reason"
                          className="text-sm font-semibold"
                        >
                          Motivo de rechazo
                        </Label>
                        <Textarea
                          id="purchase-request-line-rejection-reason"
                          value={approvalComment}
                          onChange={event =>
                            setApprovalComment(event.target.value)
                          }
                          placeholder="Explique por qué se rechazan las líneas seleccionadas"
                          rows={3}
                          minLength={5}
                          maxLength={1000}
                          disabled={isApprovalOperationPending}
                          className="min-h-[96px] resize-y bg-background text-sm"
                        />
                        <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                          <span>
                            Obligatorio, mínimo 5 caracteres. Se aplicará a{" "}
                            {approvalRejectedItemIds.length} línea(s).
                          </span>
                          <span>{approvalComment.length}/1000</span>
                        </div>
                      </div>
                    </section>
                  ) : null
                }
                notes={detail.purchaseRequest.notes}
                documentsDescription="Consulta los documentos adjuntos antes de finalizar la revisión."
                documentsContent={
                  <DocumentAttachmentsPanel
                    entityType="purchase_request"
                    entityId={detail.purchaseRequest.id}
                    category="otro"
                    title="Archivos disponibles"
                    canManage={false}
                    canDelete={false}
                    className="rounded-none border-0"
                  />
                }
                history={[...approvalHistory]
                  .sort(
                    (left, right) =>
                      new Date(left.createdAt ?? 0).getTime() -
                      new Date(right.createdAt ?? 0).getTime()
                  )
                  .map((event: any, index: number) => ({
                    id: event.id ?? `${event.createdAt}-${index}`,
                    title: formatApprovalAction(event.action),
                    actor: [
                      getApprovalEventActorName(event) ||
                        "Usuario no disponible",
                      event.actorRole
                        ? getBuildReqRoleLabel(event.actorRole)
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                    date: formatApprovalEventDate(event.createdAt),
                    comment: event.comment,
                  }))}
                historyDescription="Registro de decisiones de esta SC."
                emptyHistoryMessage="Esta solicitud todavía no tiene movimientos de aprobación."
                onPrint={handlePrintDocument}
                decisionActions={
                  <Button
                    type="button"
                    className="h-11 min-w-48 px-6"
                    onClick={handleFinalizeApprovalReview}
                    disabled={!canFinalizeApprovalReview}
                  >
                    <Save className="mr-2 h-4 w-4" />
                    {isApprovalOperationPending
                      ? "Finalizando..."
                      : "Finalizar revisión"}
                  </Button>
                }
                isPending={isApprovalOperationPending}
              />
            ) : (
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-6 lg:px-8">
              <div className="grid gap-4 xl:grid-cols-3 2xl:grid-cols-6">
                <div className="rounded-2xl border border-border/70 bg-card p-5">
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.24em] text-muted-foreground">
                    <FolderOpen className="h-4 w-4" />
                    Proyecto
                  </div>
                  <p className="text-lg font-semibold leading-snug">
                    {projectLabel}
                  </p>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Documento:{" "}
                    {detail.purchaseRequest.printedDocumentContent
                      ? "Listo para descarga"
                      : "Pendiente de generar"}
                  </p>
                </div>

                <div className="rounded-2xl border border-border/70 bg-card p-5">
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.24em] text-muted-foreground">
                    <MapPin className="h-4 w-4" />
                    Destino impreso
                  </div>
                  <Select
                    value={printDestinationSelectValue}
                    onValueChange={value =>
                      setEditPrintDestination(
                        value === "__project_default__" ? "" : value
                      )
                    }
                    disabled={!canEditSelectedPurchaseRequest}
                  >
                    <SelectTrigger className="h-12 text-base">
                      <SelectValue placeholder="Usar bodega principal" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__project_default__">
                        Usar bodega principal
                      </SelectItem>
                      {printDestinationOptions.map((warehouse: any) => {
                        const label =
                          getWarehousePrintDestinationLabel(warehouse);
                        return (
                          <SelectItem key={warehouse.id} value={label}>
                            {label}
                          </SelectItem>
                        );
                      })}
                      {customPrintDestination ? (
                        <SelectItem value={customPrintDestination} disabled>
                          {customPrintDestination}
                        </SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Solo aparece en el encabezado de impresión.
                  </p>
                </div>

                <div className="rounded-2xl border border-border/70 bg-card p-5">
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.24em] text-muted-foreground">
                    <FileText className="h-4 w-4" />
                    Tipo de compra
                  </div>
                  <Select
                    value={editPurchaseType}
                    onValueChange={value =>
                      setEditPurchaseType(value as PurchaseType)
                    }
                    disabled={!canEditSelectedPurchaseRequest}
                  >
                    <SelectTrigger className="h-12 text-base">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="local">Compra Local</SelectItem>
                      <SelectItem value="extranjera">
                        Compra Extranjera
                      </SelectItem>
                      <SelectItem value="compra_directa">
                        Compra Directa
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {purchaseTypeLabel}
                  </p>
                </div>

                <div className="rounded-2xl border border-border/70 bg-card p-5">
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.24em] text-muted-foreground">
                    <CalendarDays className="h-4 w-4" />
                    Fecha necesaria
                  </div>
                  <Input
                    className="h-12 text-base"
                    type="date"
                    value={editNeededBy}
                    onChange={event => setEditNeededBy(event.target.value)}
                    disabled={!canEditSelectedPurchaseRequest}
                  />
                  <p className="mt-2 text-sm text-muted-foreground">
                    Programa la fecha objetivo para gestionar esta compra.
                  </p>
                </div>

                <div className="rounded-2xl border border-border/70 bg-card p-5">
                  <div className="mb-3 text-xs font-semibold uppercase tracking-[0.24em] text-muted-foreground">
                    Estatus
                  </div>
                  <div className="flex min-h-[3rem] items-center">
                    <Badge
                      variant="outline"
                      className={`rounded-full px-3 py-1 text-sm ${
                        STATUS_COLORS[
                          getEffectivePurchaseRequestStatus(
                            detail.purchaseRequest.status,
                            detail.purchaseRequest.approvalStatus,
                            detail.approvalSummary
                          )
                        ] || ""
                      }`}
                    >
                      {STATUS_LABELS[
                        getEffectivePurchaseRequestStatus(
                          detail.purchaseRequest.status,
                          detail.purchaseRequest.approvalStatus,
                          detail.approvalSummary
                        )
                      ] || detail.purchaseRequest.status}
                    </Badge>
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {isCancelledPurchaseRequest
                      ? "La solicitud fue anulada y ya no permite cambios."
                      : !PROCUREMENT_APPROVALS_ENABLED
                        ? "Puedes completar la solicitud y convertirla sin aprobación."
                        : isRejectedPurchaseRequest
                          ? "La solicitud espera corrección después del rechazo."
                          : isPendingApprovalPurchaseRequest
                            ? "La solicitud permanece bloqueada mientras se revisa."
                            : "Completa los datos antes de enviarla a aprobación."}
                  </p>
                </div>

                {PROCUREMENT_APPROVALS_ENABLED ? (
                  <div className="rounded-2xl border border-border/70 bg-card p-5">
                    <div className="mb-3 text-xs font-semibold uppercase tracking-[0.24em] text-muted-foreground">
                      Aprobación
                    </div>
                    <div className="flex min-h-[3rem] items-center">
                      <Badge
                        variant="outline"
                        className={`rounded-full px-3 py-1 text-sm ${
                          APPROVAL_STATUS_COLORS[
                            getPurchaseRequestApprovalDisplayStatus(
                              detail.purchaseRequest.approvalStatus,
                              detail.approvalSummary
                            )
                          ] || ""
                        }`}
                      >
                        {formatApprovalStatus(
                          detail.purchaseRequest.approvalStatus,
                          detail.approvalSummary
                        )}
                      </Badge>
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {isApprovedPurchaseRequest
                        ? `${isPartiallyApprovedPurchaseRequest ? "Aprobada parcialmente" : "Aprobada"} por ${formatPurchaseRequestApprovedBy(detail)}.`
                        : "Consulta abajo el historial completo de decisiones."}
                    </p>
                  </div>
                ) : null}
              </div>

              {canReviewSelectedPurchaseRequest && (
                <div className="rounded-2xl border border-blue-200 bg-blue-50/40 p-5">
                  <div className="space-y-2">
                    <Label className="text-sm font-semibold">
                      Comentario de revisión
                    </Label>
                    <Textarea
                      value={approvalComment}
                        onChange={event =>
                          setApprovalComment(event.target.value)
                        }
                      placeholder="Opcional si aprueba todos; obligatorio para justificar ítems no seleccionados o rechazar la solicitud"
                      rows={3}
                      className="min-h-[110px] resize-y bg-background text-sm"
                    />
                  </div>
                </div>
              )}

              <DocumentAttachmentsPanel
                entityType="purchase_request"
                entityId={detail.purchaseRequest.id}
                category="otro"
                title="Documentos adjuntos"
                canManage={canManagePurchaseRequestAttachments}
              />

              <div className="min-w-0 rounded-2xl border border-border/70 bg-card">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-4">
                  <div>
                    <p className="text-base font-semibold">
                      Ítems de la solicitud
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {isCancelledPurchaseRequest
                        ? "La solicitud fue anulada y sus ítems quedaron cerrados para edición."
                        : isPartiallyApprovedPurchaseRequest
                          ? "Solo los ítems rechazados pueden corregirse y reenviarse. También puedes cerrarlos definitivamente. La conversión a OC se habilitará cuando no queden ítems pendientes de resolver."
                          : isConvertedPurchaseRequest
                          ? "Los ítems ya fueron convertidos y esta solicitud quedó cerrada para edición."
                          : isRejectedPurchaseRequest
                            ? "La solicitud debe reabrirse antes de poder corregir sus ítems."
                            : isPendingApprovalPurchaseRequest
                              ? canReviewSelectedPurchaseRequest
                                ? "Marca los ítems que deben continuar al flujo de compra; los no seleccionados serán rechazados."
                                : "Los ítems permanecen bloqueados mientras se revisa la solicitud."
                              : canConvertSelectedPurchaseRequest
                                ? isApprovedPurchaseRequest
                              ? "Solicitud aprobada y bloqueada. Se convertirán los ítems aprobados pendientes a la orden de compra."
                                  : "Marca los renglones que deseas convertir a la próxima orden de compra."
                                : "Detalle de ítems incluidos en la solicitud."}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canConvertSelectedPurchaseRequest && (
                      <Badge
                        variant="secondary"
                        className="rounded-full px-3 py-1 text-xs"
                      >
                        {isApprovedPurchaseRequest
                          ? `Se convertirán ${convertibleItemIds.length}`
                          : selectedItemIds.length > 0
                          ? `${selectedItemIds.length} seleccionados`
                          : `Se convertirán ${convertibleItemIds.length}`}
                      </Badge>
                    )}
                    {canReviewSelectedPurchaseRequest && (
                      <Badge
                        variant="secondary"
                        className="rounded-full px-3 py-1 text-xs"
                      >
                        {approvalSelectedItemIds.length} de{" "}
                        {pendingApprovalItemIds.length} seleccionados
                      </Badge>
                    )}
                  </div>
                </div>

                <div className="max-w-full overflow-x-auto">
                  <table
                    className={`w-full table-fixed text-sm ${
                      isProcurementApprover
                        ? "min-w-[1730px]"
                        : "min-w-[1980px]"
                    }`}
                  >
                    <colgroup>
                      {canConvertSelectedPurchaseRequest &&
                        !isApprovedPurchaseRequest && (
                        <col className="w-20" />
                      )}
                      <col className="w-44" />
                      <col className="w-56" />
                      <col className="w-72" />
                      <col className="w-72" />
                      {!isProcurementApprover ? (
                        <>
                          <col className="w-48" />
                          <col className="w-56" />
                        </>
                      ) : null}
                      <col className="w-64" />
                      <col className="w-52" />
                      <col className="w-44" />
                      {canReviewSelectedPurchaseRequest && (
                        <col className="w-28" />
                      )}
                      {!isProcurementApprover ? (
                        <>
                          <col className="w-44" />
                          <col className="w-44" />
                          <col className="w-52" />
                        </>
                      ) : null}
                    </colgroup>
                    <thead>
                      <tr className="border-b border-border bg-muted/20">
                        {canConvertSelectedPurchaseRequest &&
                          !isApprovedPurchaseRequest && (
                          <th className="w-20 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                            A OC
                          </th>
                        )}
                        <th className="w-44 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Req.
                        </th>
                        <th className="w-56 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Proyecto
                        </th>
                        <th className="w-72 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Destino
                        </th>
                        <th className="p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Ítem
                        </th>
                        {!isProcurementApprover ? (
                          <>
                            <th className="w-48 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              SAP
                            </th>
                            <th className="w-44 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              No. parte
                            </th>
                          </>
                        ) : null}
                        <th className="w-44 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Marca
                        </th>
                        <th className="w-52 p-4 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Responsable compra
                        </th>
                        <th className="w-52 p-4 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Cantidad solicitada
                        </th>
                        {canReviewSelectedPurchaseRequest && (
                          <th className="w-28 p-4 text-center text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                            <div className="flex items-center justify-center gap-2">
                              <Checkbox
                                checked={
                                  allApprovalItemsSelected
                                    ? true
                                    : someApprovalItemsSelected
                                      ? "indeterminate"
                                      : false
                                }
                                onCheckedChange={checked =>
                                    setApprovalItemDecisions(
                                      checked
                                        ? Object.fromEntries(
                                            pendingApprovalItemIds.map(
                                              itemId => [
                                                itemId,
                                                "approve" as const,
                                              ]
                                            )
                                          )
                                        : {}
                                  )
                                }
                                aria-label="Seleccionar todos los ítems para aprobación"
                              />
                              Aprobar
                            </div>
                          </th>
                        )}
                        {!isProcurementApprover ? (
                          <>
                            <th className="w-44 p-4 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              Convertido
                            </th>
                            <th className="w-44 p-4 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              Pendiente
                            </th>
                            <th className="w-52 p-4 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              {isApprovedPurchaseRequest
                                ? "Cantidad a convertir"
                                : "Cantidad a comprar"}
                            </th>
                          </>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {selectedItems.map((item: any) => {
                        const draft = getItemDraft(item);
                        const convertedQuantity = getConvertedQuantity(item);
                          const requestedQuantityValue =
                            canReviewSelectedPurchaseRequest
                          ? Number(getApprovalQuantityDraft(item) || 0)
                          : Number(item.quantity ?? 0);
                        const requestedQuantity = Number.isFinite(
                          requestedQuantityValue
                        )
                          ? requestedQuantityValue
                          : 0;
                        const pendingQuantity = Math.max(
                          requestedQuantity - convertedQuantity,
                          0
                        );
                        const convertQuantity = getConvertQuantityDraft(item);
                        const canConvertItem =
                          canConvertSelectedPurchaseRequest &&
                          convertibleItemIdSet.has(item.id) &&
                          pendingQuantity > 0;
                        const requesterItemName =
                          getRequesterItemNameForTemporaryFixedAsset(item);

                        return (
                          <tr
                            key={item.id}
                            className="border-b border-border/70 last:border-0"
                          >
                            {canConvertSelectedPurchaseRequest &&
                              !isApprovedPurchaseRequest && (
                              <td className="p-4 align-top">
                                <Checkbox
                                      checked={selectedItemIds.includes(
                                        item.id
                                      )}
                                  disabled={!canConvertItem}
                                  onCheckedChange={checked => {
                                    setSelectedItemIds(current =>
                                      checked
                                        ? [...current, item.id]
                                        : current.filter(
                                            entry => entry !== item.id
                                          )
                                    );
                                  }}
                                />
                              </td>
                            )}
                            <td className="p-4 align-top text-xs">
                              {item.sourceRequest?.requestNumber || "—"}
                            </td>
                            <td className="p-4 align-top text-xs">
                              {item.sourceProject
                                ? `${item.sourceProject.code} — ${item.sourceProject.name}`
                                : isMixedProjectRequest
                                  ? "Proyecto pendiente"
                                  : projectLabel}
                            </td>
                            <td className="p-4 align-top">
                              {renderItemTargetCombobox(item, draft)}
                            </td>
                            <td className="p-4 align-top">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="font-medium">{item.itemName}</p>
                                {PROCUREMENT_APPROVALS_ENABLED &&
                                item.approvalStatus === "rechazada" ? (
                                  <Badge
                                    variant="destructive"
                                    className="text-[10px]"
                                  >
                                    Rechazado
                                  </Badge>
                                ) : null}
                                {PROCUREMENT_APPROVALS_ENABLED &&
                                item.approvalStatus === "aprobada" ? (
                                  <Badge
                                    variant="outline"
                                    className="border-emerald-300 bg-emerald-50 text-[10px] text-emerald-700"
                                  >
                                    Aprobado
                                  </Badge>
                                ) : null}
                                {PROCUREMENT_APPROVALS_ENABLED &&
                                item.approvalStatus === "descartada" ? (
                                  <Badge
                                    variant="outline"
                                    className="border-slate-400 bg-slate-100 text-[10px] text-slate-700"
                                  >
                                    No aprobado definitivamente
                                  </Badge>
                                ) : null}
                              </div>
                              {item.approvalStatus === "rechazada" &&
                              item.rejectionReason ? (
                                <p className="mt-1 text-xs text-rose-700">
                                  Motivo: {item.rejectionReason}
                                </p>
                              ) : null}
                              {item.approvalStatus === "descartada" &&
                              item.rejectionReason ? (
                                <p className="mt-1 text-xs text-slate-600">
                                  Cierre definitivo: {item.rejectionReason}
                                </p>
                              ) : null}
                              {canResolveRejectedItems &&
                              item.approvalStatus === "rechazada" ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="mt-2 h-8 border-rose-300 text-xs text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                                  onClick={() => {
                                    setDiscardRejectedItem({
                                      id: item.id,
                                      itemName: item.itemName,
                                    });
                                    setDiscardReason("");
                                  }}
                                >
                                  <Ban className="mr-1.5 h-3.5 w-3.5" />
                                  No aprobar definitivamente
                                </Button>
                              ) : null}
                              {requesterItemName ? (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  Solicitado:{" "}
                                  <span className="font-medium text-foreground">
                                    {requesterItemName}
                                  </span>
                                </p>
                              ) : null}
                              {item.notes && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {item.notes}
                                </p>
                              )}
                            </td>
                            {!isProcurementApprover ? (
                              <>
                                <td className="p-4 align-top text-xs font-mono">
                                  {item.currentSapItemCode ||
                                    item.originalSapItemCode ||
                                    "—"}
                                </td>
                                <td className="p-4 align-top text-xs">
                                  {getPurchaseRequestItemPartNumber(item)}
                                </td>
                              </>
                            ) : null}
                            <td className="p-4 align-top">
                              <Input
                                className="h-9 min-w-0 text-sm"
                                value={draft.brand}
                                onChange={event =>
                                  updateItemDraft(
                                    item,
                                    "brand",
                                    event.target.value
                                  )
                                }
                                placeholder="Marca"
                                disabled={!canEditPurchaseRequestItem(item)}
                              />
                            </td>
                            <td className="p-4 align-top">
                              <Input
                                className="h-9 min-w-0 text-sm"
                                value={draft.costResponsible}
                                onChange={event =>
                                  updateItemDraft(
                                    item,
                                    "costResponsible",
                                    event.target.value
                                  )
                                }
                                placeholder="Responsable compra"
                                disabled={!canEditPurchaseRequestItem(item)}
                              />
                            </td>
                            <td className="p-4 align-top">
                              <div className="flex items-center justify-end gap-2">
                                {canReviewSelectedPurchaseRequest ? (
                                  <Input
                                    className="h-9 w-36 text-right font-mono"
                                    type="number"
                                    min="0.01"
                                    step="0.01"
                                    value={getApprovalQuantityDraft(item)}
                                    onChange={event =>
                                      updateApprovalQuantityDraft(
                                        item,
                                        event.target.value
                                      )
                                    }
                                    disabled={
                                      item.approvalStatus !== "pendiente"
                                    }
                                  />
                                ) : canResolveRejectedItems &&
                                  item.approvalStatus === "rechazada" ? (
                                  <Input
                                    className="h-9 w-36 text-right font-mono"
                                    type="number"
                                    min="0.01"
                                    step="0.01"
                                    value={draft.quantity}
                                    onChange={event =>
                                      updateItemDraft(
                                        item,
                                        "quantity",
                                        event.target.value
                                      )
                                    }
                                  />
                                ) : (
                                  <span className="h-9 w-36 rounded-md border border-transparent px-3 py-2 text-right font-mono">
                                    {formatQuantity(item.quantity)}
                                  </span>
                                )}
                                <span className="min-w-12 text-left text-xs text-muted-foreground">
                                  {item.unit || ""}
                                </span>
                              </div>
                            </td>
                            {canReviewSelectedPurchaseRequest && (
                              <td className="p-4 text-center align-top">
                                <Checkbox
                                  checked={approvalSelectedItemIds.includes(
                                    item.id
                                  )}
                                  disabled={
                                    item.approvalStatus !== "pendiente"
                                  }
                                  onCheckedChange={checked =>
                                      updateApprovalItemDecision(
                                        item.id,
                                        "approve",
                                        checked === true
                                    )
                                  }
                                  aria-label={`Aprobar ${item.itemName}`}
                                />
                              </td>
                            )}
                            {!isProcurementApprover ? (
                              <>
                                <td className="p-4 text-right align-top font-medium">
                                  {formatQuantity(convertedQuantity)}{" "}
                                  {item.unit || ""}
                                </td>
                                <td className="p-4 text-right align-top font-medium">
                                  {formatQuantity(pendingQuantity)}{" "}
                                  {item.unit || ""}
                                </td>
                                <td className="p-4 align-top">
                                  <div className="flex items-center justify-end gap-2">
                                    {isApprovedPurchaseRequest ? (
                                      <span className="h-9 w-36 rounded-md border border-transparent px-3 py-2 text-right font-mono">
                                        {formatQuantity(pendingQuantity)}
                                      </span>
                                    ) : (
                                      <Input
                                        className="h-9 w-36 text-right"
                                        type="number"
                                        min="0.01"
                                        max={pendingQuantity || undefined}
                                        step="0.01"
                                        value={convertQuantity}
                                        onChange={event =>
                                          updateConvertQuantityDraft(
                                            item,
                                            event.target.value
                                          )
                                        }
                                        disabled={!canConvertItem}
                                      />
                                    )}
                                    <span className="min-w-12 text-left text-xs text-muted-foreground">
                                      {item.unit || ""}
                                    </span>
                                  </div>
                                </td>
                              </>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-2xl border border-border/70 bg-card p-5">
                <div className="space-y-2">
                  <Label className="text-sm font-semibold">Notas</Label>
                  <Textarea
                    value={editNotes}
                    onChange={event => setEditNotes(event.target.value)}
                    rows={4}
                    className="min-h-[140px] resize-y text-sm"
                    placeholder="Detalles, condiciones o instrucciones importantes para esta solicitud de compra"
                    disabled={!canEditSelectedPurchaseRequest}
                  />
                </div>
              </div>

              {canAnnulSelectedPurchaseRequest && isAnnulFormOpen ? (
                <div className="rounded-2xl border border-red-200 bg-red-50/30 p-5">
                  <div className="space-y-2">
                    <Label className="text-sm font-semibold">
                      Motivo de anulación
                    </Label>
                    <Textarea
                      autoFocus
                      value={rejectReason}
                      onChange={event => setRejectReason(event.target.value)}
                      placeholder="Explique por qué se anula la solicitud de compra"
                      rows={3}
                      className="min-h-[120px] resize-y bg-background text-sm"
                    />
                    <p className="text-xs text-muted-foreground">
                      Escribe al menos 5 caracteres antes de confirmar.
                    </p>
                  </div>
                </div>
              ) : null}

              {PROCUREMENT_APPROVALS_ENABLED ? (
                <details
                  key={`approval-history-${selectedId}`}
                  className="group overflow-hidden rounded-2xl border border-border/70 bg-card"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-muted/30 [&::-webkit-details-marker]:hidden">
                    <span className="flex min-w-0 items-start gap-3">
                      <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0">
                        <span className="block text-base font-semibold">
                          Historial de aprobación
                        </span>
                        <span className="block text-sm text-muted-foreground">
                          Registro de envíos, decisiones y reaperturas de esta
                          SC.
                        </span>
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <Badge
                        variant="secondary"
                        className="rounded-full px-3 py-1 text-xs"
                      >
                        {approvalHistory.length} movimiento(s)
                      </Badge>
                      <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
                    </span>
                  </summary>

                  <div className="border-t border-border/70 px-5 py-5">
                    {approvalHistory.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">
                        {detail.purchaseRequest.approvalStatus === "no_requiere"
                          ? "Documento histórico finalizado antes de este flujo; no tiene eventos de aprobación."
                          : detail.purchaseRequest.approvalStatus
                            ? "No hay eventos de aprobación registrados para esta solicitud."
                            : "Esta solicitud todavía no ha sido enviada a aprobación."}
                      </div>
                    ) : (
                      <ol className="space-y-4">
                        {[...approvalHistory]
                          .sort(
                            (left, right) =>
                              new Date(right.createdAt ?? 0).getTime() -
                              new Date(left.createdAt ?? 0).getTime()
                          )
                          .map((event: any, index: number) => (
                            <li
                              key={event.id ?? `${event.createdAt}-${index}`}
                              className="relative rounded-xl border border-border/70 bg-muted/10 p-4 pl-11"
                            >
                              <span
                                className={`absolute left-4 top-5 h-3 w-3 rounded-full border ${
                                  APPROVAL_STATUS_COLORS[event.newStatus] ||
                                  "border-slate-300 bg-slate-100"
                                }`}
                              />
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <p className="font-semibold capitalize">
                                    {formatApprovalAction(event.action)}
                                  </p>
                                  <p className="mt-1 text-sm text-muted-foreground">
                                    {getApprovalEventActorName(event) ||
                                      "Usuario no disponible"}
                                    {event.actorRole
                                      ? ` · ${getBuildReqRoleLabel(event.actorRole)}`
                                      : ""}
                                  </p>
                                </div>
                                <time className="text-xs text-muted-foreground">
                                  {formatApprovalEventDate(event.createdAt)}
                                </time>
                              </div>
                              {(event.previousStatus || event.newStatus) && (
                                <p className="mt-3 text-xs text-muted-foreground">
                                  {formatApprovalStatus(event.previousStatus)} →{" "}
                                  {formatApprovalStatus(event.newStatus)}
                                </p>
                              )}
                              {event.comment ? (
                                <p className="mt-3 whitespace-pre-wrap rounded-lg bg-background px-3 py-2 text-sm">
                                  {event.comment}
                                </p>
                              ) : null}
                            </li>
                          ))}
                      </ol>
                    )}
                  </div>
                </details>
              ) : null}

              <div className="sticky bottom-0 z-10 flex flex-col gap-4 rounded-2xl border border-border/70 bg-card/95 p-4 shadow-sm backdrop-blur xl:flex-row xl:items-start xl:justify-between">
                <div className="flex min-w-0 flex-wrap gap-3">
                  <Button
                    variant="outline"
                    className="h-11 px-4"
                    onClick={handlePrintDocument}
                  >
                    <Printer className="mr-2 h-4 w-4" />
                    Imprimir
                  </Button>
                </div>

                <div className="flex w-full min-w-0 flex-wrap justify-end gap-3 xl:w-auto">
                  {canEditSelectedPurchaseRequest && (
                    <Button
                      variant="outline"
                      className="h-11 px-4"
                      onClick={handleSaveChanges}
                      disabled={updateMutation.isPending}
                    >
                      <Save className="mr-2 h-4 w-4" />
                      Guardar cambios
                    </Button>
                  )}

                  {canSubmitSelectedPurchaseRequest && (
                    <Button
                      className="h-11 px-5"
                      onClick={handleSubmitForApproval}
                      disabled={
                        updateMutation.isPending ||
                        submitForApprovalMutation.isPending
                      }
                    >
                      <Send className="mr-2 h-4 w-4" />
                      Enviar a aprobación
                    </Button>
                  )}

                  {canResolveRejectedItems && (
                    <Button
                      className="h-11 px-5"
                      onClick={handleResubmitRejectedItems}
                      disabled={
                        resubmitRejectedItemsMutation.isPending ||
                        discardRejectedItemsMutation.isPending
                      }
                    >
                      <Send className="mr-2 h-4 w-4" />
                      Guardar y reenviar rechazados
                    </Button>
                  )}

                  {canReviewSelectedPurchaseRequest && (
                    <>
                      <Button
                        variant="outline"
                        className="h-11 px-4"
                        onClick={() => void handleSaveApprovalQuantities()}
                        disabled={updatePendingQuantitiesMutation.isPending}
                      >
                        <Save className="mr-2 h-4 w-4" />
                        Guardar cantidades
                      </Button>
                      <Button
                        variant="destructive"
                        className="h-11 px-4"
                        onClick={() => void handleReviewApproval("reject")}
                        disabled={
                          reviewApprovalMutation.isPending ||
                          updatePendingQuantitiesMutation.isPending
                        }
                      >
                        <XCircle className="mr-2 h-4 w-4" />
                        Rechazar
                      </Button>
                      <Button
                        className="h-11 bg-emerald-600 px-5 text-white hover:bg-emerald-700"
                        onClick={() => void handleReviewApproval("approve")}
                        disabled={
                          reviewApprovalMutation.isPending ||
                          updatePendingQuantitiesMutation.isPending
                        }
                      >
                        <CheckCircle2 className="mr-2 h-4 w-4" />
                        Aprobar seleccionados
                      </Button>
                    </>
                  )}

                  {canReopenSelectedPurchaseRequest && (
                    <Button
                      className="h-11 px-5"
                      onClick={handleReopenRejected}
                      disabled={reopenRejectedMutation.isPending}
                    >
                      <RotateCcw className="mr-2 h-4 w-4" />
                      Corregir
                    </Button>
                  )}

                  {canAnnulSelectedPurchaseRequest && (
                    <>
                      {isAnnulFormOpen ? (
                        <Button
                          variant="outline"
                          className="h-11 px-4"
                          onClick={() => {
                            setRejectReason("");
                            setIsAnnulFormOpen(false);
                          }}
                          disabled={rejectMutation.isPending}
                        >
                          Cancelar
                        </Button>
                      ) : null}
                      <Button
                        variant="destructive"
                        className="h-11 px-4"
                        onClick={() => {
                          if (!isAnnulFormOpen) {
                            setIsAnnulFormOpen(true);
                            return;
                          }
                          if (rejectReason.trim().length < 5) {
                            toast.error(
                              "Indica un motivo de al menos 5 caracteres"
                            );
                            return;
                          }
                          rejectMutation.mutate({
                            id: detail.purchaseRequest.id,
                            reason: rejectReason,
                          });
                        }}
                        disabled={rejectMutation.isPending}
                      >
                        <XCircle className="mr-2 h-4 w-4" />
                          {isAnnulFormOpen
                            ? "Confirmar anulación"
                            : "Anular SC"}
                      </Button>
                    </>
                  )}

                  {canConvertSelectedPurchaseRequest && (
                    <Button
                      className="h-11 px-5"
                      onClick={handleConvertToPurchaseOrder}
                      disabled={
                        convertMutation.isPending ||
                        itemIdsToConvert.length === 0
                      }
                    >
                      <ShoppingCart className="mr-2 h-4 w-4" />
                      Convertir a OC
                    </Button>
                  )}
                </div>
              </div>
              </div>
            ))}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(discardRejectedItem)}
        onOpenChange={open => {
          if (!open && !discardRejectedItemsMutation.isPending) {
            setDiscardRejectedItem(null);
            setDiscardReason("");
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>No aprobar definitivamente</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              <p className="font-semibold">
                {discardRejectedItem?.itemName}
              </p>
              <p className="mt-1">
                Este ítem quedará cerrado y ya no podrá corregirse ni
                reenviarse a aprobación desde esta SC. Los demás ítems no se
                modificarán.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="discard-rejected-item-reason">
                Motivo del cierre definitivo
              </Label>
              <Textarea
                id="discard-rejected-item-reason"
                autoFocus
                value={discardReason}
                onChange={event => setDiscardReason(event.target.value)}
                placeholder="Explique por qué este ítem no continuará al flujo de compra"
                rows={4}
                disabled={discardRejectedItemsMutation.isPending}
              />
              <p className="text-xs text-muted-foreground">
                Escribe al menos 5 caracteres. La decisión quedará en el
                historial de aprobación.
              </p>
            </div>
            <div className="flex justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDiscardRejectedItem(null);
                  setDiscardReason("");
                }}
                disabled={discardRejectedItemsMutation.isPending}
              >
                Cancelar
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={handleDiscardRejectedItem}
                disabled={
                  discardReason.trim().length < 5 ||
                  discardRejectedItemsMutation.isPending
                }
              >
                <Ban className="mr-2 h-4 w-4" />
                Confirmar cierre del ítem
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(emailDialog)}
        onOpenChange={() => setEmailDialog(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Correo preparado</DialogTitle>
          </DialogHeader>
          {emailDialog && (
            <div className="space-y-3">
              <div>
                <Label className="text-xs text-muted-foreground">Para</Label>
                <p className="text-sm font-medium">{emailDialog.to}</p>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">Asunto</Label>
                <p className="text-sm font-medium">{emailDialog.subject}</p>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">
                  Contenido
                </Label>
                <div className="rounded-md bg-muted p-3 whitespace-pre-wrap text-sm">
                  {emailDialog.content}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
