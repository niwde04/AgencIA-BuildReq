export type NewSupplier = {
  code: string;
  name: string;
  is_active: boolean;
  is_local: boolean;
  federal_tax_id?: string | null;
};

export type SupplierUpdate = {
  name: string;
  is_active: boolean;
  is_local: boolean;
  federal_tax_id?: string | null;
};

export type SupplierView = NewSupplier & {
  id: string;
  created_at: string;
  sap_card_code?: string | null;
};

export type NewItem = {
  code: string;
  description: string;
  is_active: boolean;
  sap_account_code: string;
  invoice_eligible?: boolean;
  credit_note_eligible?: boolean;
};

export type ItemUpdate = {
  description?: string | null;
  is_active?: boolean | null;
  sap_account_code?: string | null;
  invoice_eligible?: boolean | null;
  credit_note_eligible?: boolean | null;
};

export type ItemView = {
  id: string;
  code: string;
  description: string;
  is_active: boolean;
  sap_account_code: string;
  invoice_eligible: boolean;
  credit_note_eligible: boolean;
  created_at: string;
};

export type DocumentFiscalInfo = {
  fiscal_number: string;
  authorization_code: string;
  fiscal_range_start: string;
  fiscal_range_end: string;
  issuance_deadline: string;
};

export type NewInvoiceLine = {
  item_code: string;
  item_description: string;
  quantity: string;
  tax_code: string;
  gross_total?: string | null;
  line_total?: string | null;
};

export type NewInvoice = {
  code: string;
  supplier_id: string;
  project: string;
  posting_date: string;
  due_date: string;
  lines: NewInvoiceLine[];
  fiscal_info?: DocumentFiscalInfo | null;
  supplier_federal_tax_id?: string | null;
  supplier_name?: string | null;
};

export type InvoiceDetail = {
  id: string;
  code: string;
  supplier_code: string;
  supplier_name: string;
  document_currency: string;
  project: string;
  posting_date: string;
  due_date: string;
  sap_doc_entry?: number | null;
  sap_doc_num?: number | null;
};

export type InvoiceStatus = {
  status: string;
  message: string;
  timestamp: string;
};

export type InvoiceListEntry = {
  id: string;
  code: string;
  supplier_code: string;
  supplier_name: string;
  document_currency: string;
  project: string;
  posting_date: string;
  due_date: string;
  total: string;
  paid_amount: string;
  available_amount: string;
  sync_status: string;
  sync_terminal: boolean;
  sap_doc_num?: number | null;
};

export type InvoicePage = {
  entries: InvoiceListEntry[];
  page: number;
  total: number;
  page_size: number;
};

export type RetentionLineInput = {
  item_code: string;
  item_description: string;
  percentage: string;
};

export type RetentionInput = {
  code: string;
  invoice_id: string;
  posting_date: string;
  due_date: string;
  project: string;
  lines: RetentionLineInput[];
  fiscal_info?: DocumentFiscalInfo | null;
};

export type RetentionView = {
  id: string;
  code: string;
  invoice_id: string;
  supplier_id: string;
  supplier_code: string;
  supplier_name: string;
  currency: string;
  project: string;
  posting_date: string;
  due_date: string;
  invoice_fiscal_number: string;
  total: string;
  lines: {
    item_code: string;
    item_description: string;
    gross_total: string;
  }[];
  fiscal_info?: DocumentFiscalInfo | null;
  reservation?: {
    amount: string;
    status: string;
    reconciliation_id?: string | null;
  } | null;
  sap_doc_entry?: number | null;
  sap_doc_num?: number | null;
};

export type CreditNoteLine = {
  item_code: string;
  item_description: string;
  quantity: string;
  tax_code: string;
  gross_total?: string | null;
  line_total?: string | null;
};

export type CreditInput = {
  code: string;
  supplier_id: string;
  project: string;
  posting_date: string;
  due_date: string;
  lines: CreditNoteLine[];
  fiscal_info?: DocumentFiscalInfo | null;
  invoice_id?: string | null;
};

export type Allocation = {
  invoice_id: string;
  amount: string;
};

export type PaymentInput = {
  code: string;
  posting_date: string;
  transfer_date: string;
  bank_transfer_reference: string;
  total: string;
  allocations: Allocation[];
  currency?: string | null;
  project?: string | null;
  supplier_id?: string | null;
  transfer_account?: string | null;
};

export type ReconciliationDocumentType = "invoice" | "credit_note" | "payment";

export type ReconciliationDocumentInput = {
  document_type: ReconciliationDocumentType;
  document_id: string;
  amount: string;
};

export type ReconciliationInput = {
  external_reference: string;
  supplier_id: string;
  project: string;
  currency: string;
  documents: ReconciliationDocumentInput[];
  recon_date?: string | null;
};

export type DocumentFinancials = {
  requested_total: string;
  booked_total: string;
  rounding_difference: string;
  confirmed_at: string;
};

export type SenderLogPage = {
  entries: unknown[];
  page: number;
  total: number;
  page_size: number;
};
