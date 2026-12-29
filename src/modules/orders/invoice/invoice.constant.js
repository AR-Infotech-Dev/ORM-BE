export const MODULE_TABLE = "invoices";
export const ITEMS_TABLE = "invoice_items";
export const INVOICE_PREFIX = "INV";
export const INVOICE_PADDING = 4;
export const ROUND_TO_RUPEE = true;
export const INVOICEABLE_STATUS = "packed";
export const INVOICED_STATUS = "invoiced";
export const GST_TYPE = { CGST_SGST: "cgst_sgst", IGST: "igst" };

export const default_columns = {};
export const custom_columns = {
  created_by: { table: "users", alias: "ad", column: "name", key2: "user_id", select: "" }
};
