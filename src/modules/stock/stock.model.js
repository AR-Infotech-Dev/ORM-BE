import { query, DB_PREFIX } from "#config/database.js";
import * as CommonModel from "#shared/models/common.model.js";
import { MODULE_TABLE, LEDGER_TABLE } from "./stock.constants.js";

// Row lock: transaction madhe vaparla pahije, nahitar lock lagat nahi.
// Don orders ne last stock ek sath ghetla tar dusra order pahilya cha commit hoi paryant thambto.
export const getStockRowForUpdate = async ({ company_id, product_id, warehouse_id }) => {
  const rows = await query(
    `SELECT stock_id, total_qty, reserved_qty, reorder_level
     FROM ${DB_PREFIX}${MODULE_TABLE}
     WHERE company_id = ? AND product_id = ? AND warehouse_id = ?
     LIMIT 1
     FOR UPDATE`,
    [company_id, product_id, warehouse_id]
  );
  return rows[0] || null;
};

export const createStockRow = (data) => CommonModel.saveMasterDetails({ table: MODULE_TABLE, data });

export const updateStockRow = (stock_id, data) =>
  CommonModel.updateMasterDetails({ table: MODULE_TABLE, data, where: { stock_id } });

// Ledger append-only ahe: fakta insert, update / delete nahi
export const insertLedgerEntry = (data) => CommonModel.saveMasterDetails({ table: LEDGER_TABLE, data });

export const getProductForStock = async ({ company_id, product_id }) => {
  const rows = await CommonModel.getMasterDetails("products", "product_id, product_name, track_stock, status", {
    company_id,
    product_id
  });
  return rows[0] || null;
};

export const getReservedByProduct = async ({ company_id, order_id }) => {
  const rows = await query(
    `SELECT product_id, SUM(reserved_change) AS reserved
     FROM ${DB_PREFIX}stock_ledger
     WHERE company_id = ? AND (
       (reference_type = 'order' AND reference_id = ?) OR
       (reference_type = 'invoice' AND reference_id IN (
         SELECT invoice_id FROM ${DB_PREFIX}invoices WHERE company_id = ? AND order_id = ?
       ))
     )
     GROUP BY product_id`,
    [company_id, order_id, company_id, order_id]
  );
  return new Map(rows.map((row) => [Number(row.product_id), Number(row.reserved)]));
};

export const getInvoiceForDispatch = async ({ company_id, order_id, invoice_id }) => {
  const [invoice] = await query(
    `SELECT invoice_no FROM ${DB_PREFIX}invoices
     WHERE company_id = ? AND order_id = ? AND invoice_id = ?
       AND tally_sync_status = 'synced' AND invoice_status = 'active' AND status = 'active'
     FOR UPDATE`,
    [company_id, order_id, invoice_id]
  );
  if (!invoice) return null;
  const [posted] = await query(
    `SELECT 1 FROM ${DB_PREFIX}stock_ledger
     WHERE company_id = ? AND reference_type = 'invoice' AND reference_id = ?
       AND txn_type = 'dispatch' LIMIT 1 FOR UPDATE`,
    [company_id, invoice_id]
  );
  if (posted) return { ...invoice, posted: true };
  const items = await query(
    `SELECT l.product_id, SUM(l.qty) AS qty, p.track_stock
     FROM ${DB_PREFIX}invoice_items l
     LEFT JOIN ${DB_PREFIX}products p ON p.company_id = l.company_id AND p.product_id = l.product_id
     WHERE l.company_id = ? AND l.invoice_id = ?
     GROUP BY l.product_id, p.track_stock ORDER BY l.product_id`,
    [company_id, invoice_id]
  );
  return { ...invoice, items };
};
