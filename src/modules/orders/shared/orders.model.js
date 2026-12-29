import { getHierarchyUserIds, applyDealerScope } from "#shared/models/hierarchy.model.js";
import { DB_PREFIX, query, withTransaction } from "#config/database.js";

import * as CommonModel from "#shared/models/common.model.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { MODULE_TABLE, ORDERS_LINE_TABLE } from "./orders.constants.js";
import { canApproveCompanyOrders } from "./orders.helper.js";
export const getLastOrderNoByPattern = async ({
  prefix,
  company_id,
  resetKey,
  plainPattern = "",
  scopeStart = "",
  scopeEnd = ""
}) => {
  if (!company_id || !prefix) {
    return null;
  }
  const where = ["company_id = ?", "order_no LIKE ?"];
  const values = [company_id ?? null, resetKey ? `${prefix}-${resetKey}%` : `${prefix}-%`];

  if (plainPattern && scopeStart && scopeEnd) {
    where[1] = `(${where[1]} OR (order_no REGEXP ? AND DATE(created_date) BETWEEN ? AND ?))`;
    values.push(plainPattern, scopeStart, scopeEnd);
  }

  const sql = ` SELECT order_no FROM ${DB_PREFIX}orders WHERE ${where.join(" AND ")} ORDER BY order_id DESC LIMIT 1 `;
  const rows = await query(sql, values);
  return rows?.[0]?.order_no || null;
};
const ORDER_ITEM_FIELDS = ["product_id", "item_name", "qty", "unit", "rate", "discount", "amount", "tax_amount", "gst"];
const ORDER_ITEM_NUMBER_FIELDS = new Set(["product_id", "qty", "rate", "discount", "amount", "tax_amount", "gst"]);
const ORDER_ITEM_FIELD_LABELS = {
  product_id: "Product",
  item_name: "Product name",
  qty: "Quantity",
  unit: "Unit",
  rate: "Rate",
  discount: "Discount",
  amount: "Amount",
  tax_amount: "Tax amount",
  gst: "GST"
};

const comparableItemValue = (field, value) => {
  if (ORDER_ITEM_NUMBER_FIELDS.has(field)) {
    const number = Number(value ?? 0);
    return Number.isFinite(number) ? number : 0;
  }
  return String(value ?? "");
};

const toHistoryValue = (value) => {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
};

const buildItemSnapshot = (item) => `${item.item_name}  ${item.qty || 0} ${item.unit || ""}`;

const createOrderItemSyncError = (message) => Object.assign(new Error(message), { httpStatus: 400 });
export const getExistingOrder = async ({ where }) => {
  const lockConditions = Object.keys(where).map((field) => `${field} = ?`);
  return await query(
    `SELECT order_id FROM ${DB_PREFIX}${MODULE_TABLE}
             WHERE ${lockConditions.join(" AND ")} AND status <> 'delete'
             FOR UPDATE`,
    Object.values(where)
  );
};
export const saveOrderItems = async ({ orderId, companyId, userId, items = [] }) =>
  withTransaction(async () => {
    if (!Number.isSafeInteger(Number(orderId)) || Number(orderId) <= 0) {
      throw createOrderItemSyncError("A valid order is required to save order items");
    }
    if (!Number.isSafeInteger(Number(companyId)) || Number(companyId) <= 0) {
      throw createOrderItemSyncError("A valid company is required to save order items");
    }
    if (!Array.isArray(items)) {
      throw createOrderItemSyncError("Order items must be an array");
    }

    const existingRows = await query(
      `SELECT item_id, ${ORDER_ITEM_FIELDS.join(", ")}
       FROM ${DB_PREFIX}${ORDERS_LINE_TABLE}
       WHERE order_id = ? AND company_id = ?
       FOR UPDATE`,
      [orderId, companyId]
    );
    const existingById = new Map(existingRows.map((item) => [Number(item.item_id), item]));
    const submittedIds = new Set();
    const historyRows = [];
    const newItems = [];
    let updatedCount = 0;
    const modifiedAt = toMysqlDateTime();

    for (const rawItem of items) {
      const item = Object.fromEntries(ORDER_ITEM_FIELDS.map((field) => [field, rawItem[field] ?? null]));
      item.product_id = Number(item.product_id);
      if (!Number.isSafeInteger(item.product_id) || item.product_id <= 0) {
        throw createOrderItemSyncError("Every order line must have a valid product");
      }

      const rawItemId = rawItem.item_id;
      const itemId = rawItemId === null || rawItemId === undefined || rawItemId === "" ? null : Number(rawItemId);

      if (itemId === null) {
        newItems.push(item);
        continue;
      }
      if (!Number.isSafeInteger(itemId) || itemId <= 0) {
        throw createOrderItemSyncError("Invalid order item identifier");
      }
      if (submittedIds.has(itemId)) {
        throw createOrderItemSyncError("The same order item was submitted more than once");
      }

      const existingItem = existingById.get(itemId);
      if (!existingItem) {
        throw createOrderItemSyncError("An order item does not belong to this order");
      }
      submittedIds.add(itemId);

      const changedFields = ORDER_ITEM_FIELDS.filter(
        (field) => comparableItemValue(field, existingItem[field]) !== comparableItemValue(field, item[field])
      );
      if (!changedFields.length) continue;

      const setValues = ORDER_ITEM_FIELDS.map((field) => item[field]);
      await query(
        `UPDATE ${DB_PREFIX}${ORDERS_LINE_TABLE}
         SET ${ORDER_ITEM_FIELDS.map((field) => `${field} = ?`).join(", ")},
             modified_by = ?, modified_date = ?
         WHERE item_id = ? AND order_id = ? AND company_id = ?`,
        [...setValues, userId, modifiedAt, itemId, orderId, companyId]
      );
      updatedCount += 1;

      for (const field of changedFields) {
        historyRows.push({
          order_id: orderId,
          field_name: `Item ${itemId} - ${ORDER_ITEM_FIELD_LABELS[field]}`,
          old_value: toHistoryValue(existingItem[field]),
          new_value: toHistoryValue(item[field]),
          action: "Order item updated",
          changed_by: userId,
          changed_at: modifiedAt
        });
      }
    }

    const removedItems = existingRows.filter((item) => !submittedIds.has(Number(item.item_id)));
    for (const item of removedItems) {
      historyRows.push({
        order_id: orderId,
        field_name: `Item ${item.item_id} - Details`,
        old_value: buildItemSnapshot(item),
        new_value: "",
        action: "Order item removed",
        changed_by: userId,
        changed_at: modifiedAt
      });
    }

    if (newItems.length) {
      const insertFields = ["company_id", "order_id", ...ORDER_ITEM_FIELDS, "created_by", "created_date"];
      const rowPlaceholders = `(${insertFields.map(() => "?").join(", ")})`;
      const values = newItems.flatMap((item) => [
        companyId,
        orderId,
        ...ORDER_ITEM_FIELDS.map((field) => item[field]),
        userId,
        modifiedAt
      ]);
      await query(
        `INSERT INTO ${DB_PREFIX}${ORDERS_LINE_TABLE}
         (${insertFields.join(", ")})
         VALUES ${newItems.map(() => rowPlaceholders).join(", ")}`,
        values
      );

      for (const item of newItems) {
        historyRows.push({
          order_id: orderId,
          field_name: `New item - ${item.item_name || item.product_id}`,
          old_value: "",
          new_value: buildItemSnapshot(item),
          action: "Order item added",
          changed_by: userId,
          changed_at: modifiedAt
        });
      }
    }

    if (removedItems.length) {
      const placeholders = removedItems.map(() => "?").join(", ");
      await query(
        `DELETE FROM ${DB_PREFIX}${ORDERS_LINE_TABLE}
         WHERE order_id = ? AND company_id = ? AND item_id IN (${placeholders})`,
        [orderId, companyId, ...removedItems.map((item) => item.item_id)]
      );
    }

    if (historyRows.length) {
      const historyFields = ["order_id", "field_name", "old_value", "new_value", "action", "changed_by", "changed_at"];
      const rowPlaceholders = `(${historyFields.map(() => "?").join(", ")})`;
      await query(
        `INSERT INTO ${DB_PREFIX}order_history (${historyFields.join(", ")})
         VALUES ${historyRows.map(() => rowPlaceholders).join(", ")}`,
        historyRows.flatMap((row) => historyFields.map((field) => row[field]))
      );
    }

    return {
      inserted: newItems.length,
      updated: updatedCount,
      removed: removedItems.length
    };
  });
export const validateOrderProducts = async ({ items, companyId }) => {
  if (!companyId) return "Company is required to validate order products";
  const productIds = [...new Set(items.map((item) => Number(item.product_id)).filter(Boolean))];
  if (!productIds.length) return "Add at least one active product";
  const rows = await query(
    `SELECT product_id FROM ${DB_PREFIX}products WHERE company_id = ? AND status = 'active' AND product_id IN (${productIds
      .map(() => "?")
      .join(",")}) LOCK IN SHARE MODE`,
    [companyId, ...productIds]
  );
  return rows.length === productIds.length
    ? ""
    : "One or more selected products are inactive or not available for this company";
};
export const getBookingDealer = async (user, dealerId) => {
  const where = ["t.dealer_id = ?", "t.status = 'active'", "t.approval_status = 'approved'"];
  const values = [dealerId];
  await applyDealerScope(user, where, values);
  const [dealer] = await query(
    `SELECT dealer_id, name, assigned_salesman FROM ${DB_PREFIX}dealers t
     WHERE ${where.join(" AND ")} LOCK IN SHARE MODE`,
    values
  );
  if (!dealer) {
    throw Object.assign(new Error("Select an active dealer from your company"), { httpStatus: 400 });
  }
  return dealer;
};

export const getOrderNoSettings = async (companyId = null) => {
  // Serialize numbering for this company, including its first order.
  const [company] = await query(`SELECT company_id FROM ${DB_PREFIX}company_master WHERE company_id = ? FOR UPDATE`, [
    companyId
  ]);
  if (!company) throw Object.assign(new Error("Invalid company"), { httpStatus: 400 });

  try {
    return await CommonModel.getSpecificDetails(
      "company_master",
      "order_prefix, order_prefix_padding AS order_number_padding, order_include_year, order_no_reset AS reset_preference, company_id",
      { company_id: companyId }
    );
  } catch (error) {
    if (error?.code === "ER_BAD_FIELD_ERROR") {
      return {};
    }
    throw error;
  }
};
export const getDealer = async (dealer_id, company_id) => {
  const where = { dealer_id, company_id };
  const join = [];
  return (
    (await CommonModel.getMasterDetails(
      "dealer",
      "t.dealer_id, t.credits, t,outstanding_amount,t.creadit_days",
      where,
      join
    )[0]) || null
  );
};
// REQUIRED FOR ORDER STATUS UPDATES
export const getApproverSalesPersonIds = async (user = {}) => {
  if (canApproveCompanyOrders(user)) return null;
  if (!user?.user_id || !user?.company_id) return [];

  return getHierarchyUserIds(user.user_id, user.company_id);
};
export const getApprovalOrder = async ({ orderId, user }) => {
  const where = ["o.order_id = ?", "o.status <> 'delete'"];
  const values = [orderId];

  if (user?.company_id) {
    where.push("o.company_id = ?");
    values.push(user.company_id);
  }

  const allowedSalesPeople = await getApproverSalesPersonIds(user);
  if (Array.isArray(allowedSalesPeople)) {
    if (!allowedSalesPeople.length) return null;
    where.push(`o.sales_person IN (${allowedSalesPeople.map(() => "?").join(",")})`);
    values.push(...allowedSalesPeople);
  }

  const rows = await query(
    `SELECT o.order_id, o.company_id, o.order_status, o.remarks, o.sales_person, o.dealer_id, o.total_amount
     FROM ${DB_PREFIX}orders o
     WHERE ${where.join(" AND ")}
     LIMIT 1`,
    values
  );

  return rows[0] || null;
};

export const getOrderForUpdate = async ({ order_id, company_id }) => {
  const rows = await query(
    `SELECT order_id, company_id, order_status, remarks, sales_person, dealer_id, total_amount, created_by
     FROM ${DB_PREFIX}orders
     WHERE order_id = ? AND company_id = ? AND status <> 'delete'
     LIMIT 1 FOR UPDATE`,
    [order_id, company_id]
  );
  return rows[0] || null;
};

export const getOrderItemsForReserve = async (order_id, company_id) => {
  const rows = await query(
    `SELECT oi.product_id, oi.qty, p.track_stock, p.status
     FROM ${DB_PREFIX}${ORDERS_LINE_TABLE} oi
     LEFT JOIN ${DB_PREFIX}products p ON p.product_id = oi.product_id AND p.company_id = oi.company_id
     WHERE oi.order_id = ? AND oi.company_id = ?
     ORDER BY oi.product_id LOCK IN SHARE MODE`,
    [order_id, company_id]
  );
  if (!rows.length || rows.some((row) => row.status !== "active" || !(Number(row.qty) > 0))) {
    throw Object.assign(new Error("Check products and quantities before approval."), { httpStatus: 409 });
  }
  return rows.filter((row) => row.track_stock === "yes");
}; // Items madhe stock kami ahe ka (warehouse 0, track_stock = yes)
export const getStockShortages = async ({ company_id, items }) => {
  const qtyByProduct = new Map();
  for (const it of items) {
    const id = Number(it.product_id);
    qtyByProduct.set(id, (qtyByProduct.get(id) || 0) + Number(it.qty));
  }
  const ids = [...qtyByProduct.keys()];
  if (!ids.length) return [];

  const rows = await query(
    `SELECT s.product_id, s.available_qty, p.product_name
     FROM ${DB_PREFIX}stock s
     JOIN ${DB_PREFIX}products p ON p.product_id = s.product_id
     WHERE s.company_id = ? AND s.warehouse_id = 0 AND p.track_stock = 'yes'
       AND s.product_id IN (${ids.map(() => "?").join(",")})`,
    [company_id, ...ids]
  );
  return rows
    .filter((r) => Number(r.available_qty) < qtyByProduct.get(r.product_id))
    .map((r) => ({
      product_id: r.product_id,
      product_name: r.product_name,
      ordered: qtyByProduct.get(r.product_id),
      available: Number(r.available_qty)
    }));
};
export const getOrderItems = async (orderId) => {
  return query(
    `SELECT oi.*, p.product_name, p.sale_price, p.tax_rate, p.unit,p.track_stock ,p.product_images,p.item_code, st.available_qty as available_stock,ct.categoryName as product_unit
     FROM ${DB_PREFIX}${ORDERS_LINE_TABLE} oi
     LEFT JOIN ${DB_PREFIX}products p ON oi.product_id = p.product_id
     LEFT JOIN ${DB_PREFIX}categories ct ON p.unit = ct.category_id
     LEFT JOIN ${DB_PREFIX}stock st ON oi.product_id = st.product_id AND oi.company_id = st.company_id AND st.warehouse_id = 0
     WHERE oi.order_id = ?
     ORDER BY oi.item_id ASC`,
    [orderId]
  );
};

// SPECIFIC FOR PACKAGING
// Transaction madhe vaparla pahije, nahitar lock lagat nahi.
export const getOrderForPacking = async ({ order_id, company_id }) => {
  const rows = await query(
    `SELECT order_id, company_id, order_status, remarks
     FROM ${DB_PREFIX}orders
     WHERE order_id = ? AND company_id = ? AND status <> 'delete'
     LIMIT 1 FOR UPDATE`,
    [order_id, company_id]
  );
  return rows[0] || null;
};

// forUpdate = true asel tar fakta order_items rows lock hotat (MySQL 8)
export const getPackingItems = ({ order_id, company_id, forUpdate = false }) =>
  query(
    `SELECT oi.item_id, oi.product_id, oi.item_name, oi.unit, oi.qty, oi.packed_qty, p.track_stock
     FROM ${DB_PREFIX}${ORDERS_LINE_TABLE} oi
     LEFT JOIN ${DB_PREFIX}products p ON p.product_id = oi.product_id
     WHERE oi.order_id = ? AND oi.company_id = ?
     ORDER BY oi.item_id ASC
     ${forUpdate ? "FOR UPDATE OF oi" : ""}`,
    [order_id, company_id]
  );

// Ya order sathi pratyek product cha reserved qty, stock ledger madhun
export { getReservedByProduct } from "#modules/stock/stock.model.js";

export const insertOrderHistory = async (rows) => {
  if (!rows.length) return;
  const fields = ["order_id", "field_name", "old_value", "new_value", "action", "changed_by", "changed_at"];
  const ph = `(${fields.map(() => "?").join(", ")})`;
  await query(
    `INSERT INTO ${DB_PREFIX}order_history (${fields.join(", ")}) VALUES ${rows.map(() => ph).join(", ")}`,
    rows.flatMap((r) => fields.map((f) => r[f]))
  );
};

export const getTallyOrderStatus = async (orderId) => {
  const [row] = await query(
    `SELECT new_value FROM ${DB_PREFIX}order_history
     WHERE order_id = ? AND field_name = 'Tally Sales Order' ORDER BY id DESC LIMIT 1`,
    [orderId]
  );
  return row?.new_value || null;
};
export const getTallyInvoiceStatus = async (orderId) => {
  const [row] = await query(
    `SELECT new_value FROM ${DB_PREFIX}order_history
     WHERE order_id = ? AND field_name = 'Tally Sales Invoice' AND action = 'Tally Sales Invoice' ORDER BY id DESC LIMIT 1`,
    [orderId]
  );
  return row?.new_value || null;
};

export const getInvoiceLookupFailure = async (orderId) => {
  const [row] = await query(
    `SELECT new_value FROM ${DB_PREFIX}order_history
     WHERE order_id = ? AND field_name = 'Tally Sales Invoice Lookup Failed' ORDER BY id DESC LIMIT 1`,
    [orderId]
  );
  return row?.new_value || "";
};

export const getSalesOrderLines = (orderId, companyId) =>
  query(
    `SELECT o.order_no, o.order_id, o.order_date, o.expected_delivery_date, o.total_amount, o.dealer_name, d.code,
            p.item_code, p.product_name, oi.qty, oi.unit, oi.rate, oi.amount
     FROM ${DB_PREFIX}orders o
     JOIN ${DB_PREFIX}dealers d ON d.dealer_id = o.dealer_id AND d.company_id = o.company_id
     JOIN ${DB_PREFIX}order_items oi ON oi.order_id = o.order_id AND oi.company_id = o.company_id
     LEFT JOIN ${DB_PREFIX}products p ON p.product_id = oi.product_id AND p.company_id = o.company_id
     WHERE o.order_id = ? AND o.company_id = ? AND o.status <> 'delete'
       AND o.order_status IN ('confirmed', 'packed')
     ORDER BY oi.item_id`,
    [orderId, companyId]
  );

export async function getSalesOrderSync(orderId, companyId) {
  const [row] = await query(
    `SELECT tally_sync_key, tally_sync_status, tally_request_id, tally_voucher_no
     FROM ${DB_PREFIX}orders WHERE order_id=? AND company_id=? AND status<>'delete'`,
    [orderId, companyId]
  );
  return row;
}

export async function saveSalesOrderSync(orderId, companyId, key, result, status, error) {
  const update = await query(
    `UPDATE ${DB_PREFIX}orders
     SET tally_push_type='order', tally_sync_status=?, tally_request_id=COALESCE(?,tally_request_id),
         tally_sync_error=?, tally_voucher_no=?, tally_synced_at=IF(?='synced',NOW(),NULL),
         tally_sync_key=IF(?='failed',UUID(),tally_sync_key)
     WHERE order_id=? AND company_id=? AND tally_sync_key <=> ? AND tally_sync_status<>'synced'`,
    [status, result?.request_id || null, error, result?.voucher_number || null, status, status, orderId, companyId, key]
  );
  return update.affectedRows;
}
