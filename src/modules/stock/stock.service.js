import { withTransaction } from "#config/database.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import * as StockModel from "./stock.model.js";
import { DEFAULT_WAREHOUSE_ID, TXN, TXN_EFFECT, REMARK_REQUIRED } from "./stock.constants.js";

// Business errors: controller madhe catch karun failureResponse dyaycha (httpStatus ya error madhe ahe)
export class StockError extends Error {
  constructor(message, httpStatus = 400) {
    super(message);
    this.name = "StockError";
    this.httpStatus = httpStatus;
  }
}

const round3 = (value) => Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;

// =====================================================
// CORE: stock badalnyacha EK ch margh
// lock -> validate -> ab_stock update -> ab_stock_ledger insert
// =====================================================
const applyMovement = async ({
  company_id,
  product_id,
  warehouse_id = DEFAULT_WAREHOUSE_ID,
  txn_type,
  qty,
  user_id,
  reference_type = null,
  reference_id = null,
  remark = null
}) => {
  const effect = TXN_EFFECT[txn_type];
  const quantity = round3(qty);
  const cleanRemark = String(remark ?? "").trim() || null;

  if (!effect) throw new StockError("Invalid stock transaction type");
  if (!company_id || !product_id) throw new StockError("Company and product are required");
  if (!Number.isFinite(quantity) || quantity <= 0) throw new StockError("Quantity must be greater than 0");
  if (REMARK_REQUIRED.includes(txn_type) && !cleanRemark) throw new StockError("Reason is required");

  return withTransaction(async () => {
    const row = await StockModel.getStockRowForUpdate({ company_id, product_id, warehouse_id });
    if (!row) throw new StockError("Stock is not tracked for this product", 404);

    const total = Number(row.total_qty);
    const reserved = Number(row.reserved_qty);
    const available = round3(total - reserved);

    if (txn_type === TXN.RESERVE && quantity > available) {
      throw new StockError(`Insufficient stock. Available: ${available}`, 409);
    }
    if (txn_type === TXN.RELEASE && quantity > reserved) {
      throw new StockError(`Cannot release more than reserved (${reserved})`, 409);
    }
    if (txn_type === TXN.DISPATCH && quantity > reserved) {
      throw new StockError(`Dispatch qty is more than reserved qty (${reserved})`, 409);
    }
    if (txn_type === TXN.ADJUST_OUT && quantity > available) {
      throw new StockError(`Cannot reduce stock below reserved qty. Available: ${available}`, 409);
    }

    const totalChange = round3(effect.total * quantity);
    const reservedChange = round3(effect.reserved * quantity);
    const totalAfter = round3(total + totalChange);
    const reservedAfter = round3(reserved + reservedChange);

    // Last safety net (upar che checks chukle tari negative / over-reserve honar nahi)
    if (totalAfter < 0 || reservedAfter < 0 || reservedAfter > totalAfter) {
      throw new StockError("Invalid stock movement", 409);
    }

    await StockModel.updateStockRow(row.stock_id, {
      total_qty: totalAfter,
      reserved_qty: reservedAfter,
      modified_by: user_id,
      modified_date: toMysqlDateTime()
    });

    await StockModel.insertLedgerEntry({
      company_id,
      product_id,
      warehouse_id,
      txn_type,
      total_change: totalChange,
      reserved_change: reservedChange,
      total_after: totalAfter,
      reserved_after: reservedAfter,
      reference_type,
      reference_id,
      remark: cleanRemark,
      created_by: user_id
    });

    return {
      stock_id: row.stock_id,
      total_qty: totalAfter,
      reserved_qty: reservedAfter,
      available_qty: round3(totalAfter - reservedAfter)
    };
  });
};

// =====================================================
// PUBLIC METHODS (controllers / other modules he vaparatil)
// =====================================================

// Product create veli: stock row 0 ne banav, mag opening qty movement ne tak
export const createStockForProduct = async ({
  company_id,
  product_id,
  warehouse_id = DEFAULT_WAREHOUSE_ID,
  opening_qty = 0,
  reorder_level = 0,
  user_id
}) =>
  withTransaction(async () => {
    const existing = await StockModel.getStockRowForUpdate({ company_id, product_id, warehouse_id });
    if (!existing) {
      await StockModel.createStockRow({
        company_id,
        product_id,
        warehouse_id,
        total_qty: 0,
        reserved_qty: 0,
        reorder_level: Number(reorder_level) || 0,
        created_by: user_id,
        created_date: toMysqlDateTime()
      });
    }

    if (!existing && Number(opening_qty) > 0) {
      return applyMovement({
        company_id,
        product_id,
        warehouse_id,
        txn_type: TXN.OPENING,
        qty: opening_qty,
        user_id,
        reference_type: "product",
        reference_id: product_id,
        remark: "Opening stock"
      });
    }

    return { created: !existing };
  });

// Reorder level badalne: quantity badalat nahi, mhanun ledger entry nako
export const updateReorderLevel = ({
  company_id,
  product_id,
  warehouse_id = DEFAULT_WAREHOUSE_ID,
  reorder_level,
  user_id
}) =>
  withTransaction(async () => {
    const level = round3(reorder_level);
    if (!Number.isFinite(level) || level < 0) throw new StockError("Reorder level must be 0 or more");

    const row = await StockModel.getStockRowForUpdate({ company_id, product_id, warehouse_id });
    if (!row) throw new StockError("Stock is not tracked for this product", 404);

    await StockModel.updateStockRow(row.stock_id, {
      reorder_level: level,
      modified_by: user_id,
      modified_date: toMysqlDateTime()
    });

    return { stock_id: row.stock_id, reorder_level: level };
  });

export const inwardStock = (args) => applyMovement({ ...args, txn_type: TXN.INWARD });
export const returnStock = (args) => applyMovement({ ...args, txn_type: TXN.RETURN_IN });
export const reserveStock = (args) => applyMovement({ ...args, txn_type: TXN.RESERVE });
export const releaseStock = (args) => applyMovement({ ...args, txn_type: TXN.RELEASE });
export const dispatchStock = (args) => applyMovement({ ...args, txn_type: TXN.DISPATCH });

// direction: "in" kiwa "out", remark (reason) mandatory
export const adjustStock = ({ direction, ...args }) =>
  applyMovement({ ...args, txn_type: direction === "out" ? TXN.ADJUST_OUT : TXN.ADJUST_IN });

// Order madhe anek items asel tar: sagle ek transaction madhe, ek item fail zala tar sagle rollback.
// product_id var sort kele ahe, mhanje don orders madhe deadlock hot nahi.
export const reserveStockItems = async ({ company_id, user_id, order_id, items = [] }) =>
  withTransaction(async () => {
    const sortedItems = [...items].sort((a, b) => Number(a.product_id) - Number(b.product_id));
    const results = [];
    for (const item of sortedItems) {
      results.push(
        await reserveStock({
          company_id,
          product_id: item.product_id,
          qty: item.qty,
          user_id,
          reference_type: "order",
          reference_id: order_id
        })
      );
    }
    return results;
  });
export const adjustStockTo = ({
  company_id,
  product_id,
  target_qty,
  user_id,
  remark,
  warehouse_id = DEFAULT_WAREHOUSE_ID
}) =>
  withTransaction(async () => {
    const row = await StockModel.getStockRowForUpdate({ company_id, product_id, warehouse_id });
    if (!row) throw new StockError("Stock is not tracked for this product", 404);

    const target = round3(target_qty);
    if (!Number.isFinite(target) || target < 0) throw new StockError("Target quantity must be 0 or more");

    const diff = round3(target - Number(row.total_qty));
    if (diff === 0) throw new StockError(`Stock is already ${target}`);

    return adjustStock({
      company_id,
      product_id,
      warehouse_id,
      direction: diff > 0 ? "in" : "out",
      qty: Math.abs(diff),
      user_id,
      remark,
      reference_type: "adjustment"
    });
  });

export const dispatchStockItems = async ({ company_id, user_id, order_id, invoice_id }) =>
  withTransaction(async () => {
    const invoice = await StockModel.getInvoiceForDispatch({ company_id, order_id, invoice_id });
    if (!invoice) throw new StockError("Invoice is not ready for dispatch", 409);
    if (invoice.posted) return [];
    if (!invoice.items.length) throw new StockError("Invoice has no items", 409);

    const reserved = await StockModel.getReservedByProduct({ company_id, order_id });
    const results = [];
    for (const item of invoice.items) {
      const product_id = Number(item.product_id);
      const balance = reserved.get(product_id) || 0;
      if (item.track_stock === "no" && !balance) continue;
      if (!item.track_stock || round3(item.qty) > balance) {
        throw new StockError("Check order reservation for product " + product_id, 409);
      }
      results.push(
        await dispatchStock({
          company_id,
          user_id,
          product_id,
          qty: item.qty,
          reference_type: "invoice",
          reference_id: invoice_id,
          remark: "Sales invoice " + invoice.invoice_no
        })
      );
    }
    return results;
  });
