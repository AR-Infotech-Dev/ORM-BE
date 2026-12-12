import * as CommonModel from "#shared/models/common.model.js";
import { query, DB_PREFIX } from "#config/database.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { env } from "#config/env.js";
import { generateDispatchNumber } from "./dispatch-number.service.js";

const ORDERS_TABLE = "orders";
const ORDER_ITEMS_TABLE = "order_items";
const PLANNING_TABLE = "order_item_planning";
const PRODUCTION_TABLE = "order_item_production";
const DISPATCH_TABLE = "dispatches";
const DISPATCH_ITEMS_TABLE = "dispatch_items";
const DISPATCH_HISTORY_TABLE = "dispatch_history";

const default_columns = {};
const custom_columns = {
  order_id: {
    table: "orders",
    alias: "o",
    column: "order_no",
    key2: "order_id",
    select: "o.order_status AS order_status, o.priority AS priority, o.expected_delivery_date AS expected_delivery_date"
  },
  customer_id: {
    table: "customer",
    alias: "cu",
    column: "name",
    key2: "customer_id",
    select: "cu.mobile_no AS customer_mobile, cu.email AS customer_email"
  },
  dispatch_status: {
    table: "categories",
    alias: "cds",
    column: "categoryName",
    key2: "slug",
    select: "cds.cat_color as dispatch_status_color"
  }
};

const toNumber = (value, fallback = 0) => {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : fallback;
};

const normalizeStatus = (value, fallback = "pending_account_approval") => {
  const normalized = String(value || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_");
  return ["draft", "pending_account_approval", "approved", "rejected", "cancelled"].includes(normalized)
    ? normalized
    : fallback;
};

const cleanData = (data = {}) =>
  Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === undefined ? null : value]));

const getPaginationMeta = ({ total, page, limit, start }) => ({
  total,
  page,
  limit,
  totalPages: Math.ceil(total / limit),
  start: total === 0 ? 0 : start + 1,
  end: Math.min(start + limit, total)
});

const getOrderScopeWhere = (user, alias = "o") => {
  const where = [`${alias}.status <> 'delete'`];
  const values = [];
  if (user?.company_id) {
    where.push(`${alias}.company_id = ?`);
    values.push(user.company_id);
  }
  return { where, values };
};

const getDispatchedQtyByOrderItemIds = async (orderItemIds = []) => {
  if (!orderItemIds.length) return {};
  const placeholders = orderItemIds.map(() => "?").join(",");
  const rows = await query(
    `SELECT di.order_item_id, COALESCE(SUM(di.dispatch_qty), 0) AS dispatched_qty
     FROM ${DB_PREFIX}${DISPATCH_ITEMS_TABLE} di
     INNER JOIN ${DB_PREFIX}${DISPATCH_TABLE} d ON di.dispatch_id = d.dispatch_id
     WHERE di.status <> 'delete' AND d.status <> 'delete' AND d.dispatch_status = 'approved'
       AND di.order_item_id IN (${placeholders})
     GROUP BY di.order_item_id`,
    orderItemIds
  );
  return rows.reduce((acc, row) => {
    acc[row.order_item_id] = toNumber(row.dispatched_qty);
    return acc;
  }, {});
};

// The current ORM order tables are the source of dispatch quantity.  Planning and
// production are intentionally not required for the three-module flow.
const getReadyOrderItems = async ({ orderId, user }) => {
  const { where, values } = getOrderScopeWhere(user, "o");
  where.push("o.order_id = ?", "o.order_status IN ('confirmed', 'dispatched')");
  values.push(orderId);
  const rows = await query(
    `SELECT oi.item_id AS order_item_id, oi.order_id, oi.company_id, oi.product_id,
            COALESCE(NULLIF(oi.item_name, ''), p.product_name) AS product_name,
            p.sku AS product_code, oi.qty AS order_qty, oi.unit, oi.rate AS unit_rate, oi.amount AS line_value
     FROM ${DB_PREFIX}${ORDER_ITEMS_TABLE} oi
     INNER JOIN ${DB_PREFIX}${ORDERS_TABLE} o ON oi.order_id = o.order_id
     LEFT JOIN ${DB_PREFIX}products p ON oi.product_id = p.product_id
     WHERE ${where.join(" AND ")}
     ORDER BY oi.item_id ASC`,
    values
  );
  const dispatchedMap = await getDispatchedQtyByOrderItemIds(rows.map((row) => row.order_item_id));
  return rows.map((row) => {
    const dispatchedQty = dispatchedMap[row.order_item_id] || 0;
    const orderQty = toNumber(row.order_qty);
    const availableQty = Math.max(orderQty - dispatchedQty, 0);
    return {
      ...row,
      total_ready_qty: orderQty,
      ready_qty: orderQty,
      dispatched_qty: dispatchedQty,
      available_dispatch_qty: availableQty,
      pending_qty: availableQty
    };
  });
};

const updateOrderStatusAfterDispatch = async ({ orderId, user }) => {
  const { where, values } = getOrderScopeWhere(user, "o");
  where.push("o.order_id = ?");
  values.push(orderId);

  const rows = await query(
    `SELECT oi.qty AS order_qty, COALESCE(SUM(CASE WHEN d.dispatch_status = 'approved' AND d.status = 'active' AND di.status = 'active' THEN di.dispatch_qty ELSE 0 END), 0) AS dispatched_qty
     FROM ${DB_PREFIX}${ORDER_ITEMS_TABLE} oi
     INNER JOIN ${DB_PREFIX}${ORDERS_TABLE} o ON oi.order_id = o.order_id
     LEFT JOIN ${DB_PREFIX}${DISPATCH_ITEMS_TABLE} di ON oi.item_id = di.order_item_id
     LEFT JOIN ${DB_PREFIX}${DISPATCH_TABLE} d ON di.dispatch_id = d.dispatch_id
     WHERE ${where.join(" AND ")}
     GROUP BY oi.item_id, oi.qty`,
    values
  );

  if (!rows.length) return "confirmed";
  const totalOrderQty = rows.reduce((sum, row) => sum + toNumber(row.order_qty), 0);
  const totalDispatchedQty = rows.reduce((sum, row) => sum + toNumber(row.dispatched_qty), 0);
  const nextStatus =
    totalOrderQty > 0 && totalDispatchedQty >= totalOrderQty
      ? "delivered"
      : totalDispatchedQty > 0
        ? "dispatched"
        : "confirmed";

  const orderWhere = { order_id: orderId };
  if (user?.company_id) orderWhere.company_id = user.company_id;

  await CommonModel.updateMasterDetails({
    table: ORDERS_TABLE,
    data: cleanData({
      order_status: nextStatus,
      modified_by: user.user_id || null,
      modified_date: toMysqlDateTime()
    }),
    where: orderWhere
  });

  return nextStatus;
};

export const eligibleOrders = async (req, res) => {
  try {
    const searchText = String(req.body?.searchText || "").trim();
    const { where, values } = getOrderScopeWhere(req.user, "o");
    where.push("o.order_status IN ('confirmed', 'dispatched')");
    if (searchText) {
      where.push("(o.order_no LIKE ? OR d.name LIKE ?)");
      values.push(`%${searchText}%`, `%${searchText}%`);
    }
    const rows = await query(
      `SELECT o.order_id, o.order_no, o.order_date, o.order_status, o.total_amount, d.name AS dealer_name
       FROM ${DB_PREFIX}${ORDERS_TABLE} o
       LEFT JOIN ${DB_PREFIX}dealers d ON d.dealer_id = o.dealer_id
       WHERE ${where.join(" AND ")}
       ORDER BY o.created_date DESC
       LIMIT 100`,
      values
    );
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: rows }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const list = async (req, res) => {
  try {
    const {
      page = 1,
      searchText = "",
      getAll = "N",
      orderBy = "dispatch_date",
      order = "DESC",
      filters = [],
      approvalOnly = false
    } = req.body || {};
    // mysql prepared statements require an integer type for LIMIT/OFFSET;
    // env.perPage is loaded as a string from .env.
    const limit = Number(env.perPage) || 15;
    const currentPage = Number(page) || 1;
    const start = (currentPage - 1) * limit;

    // Dispatch uses Dealer Order Management tables, not the legacy customer tables.
    // Keep this query local because it needs a two-hop join: dispatch -> order -> dealer.
    const keyword = `%${String(searchText || "").trim()}%`;
    const companyClause = req.user?.company_id ? " AND d.company_id = ?" : "";
    const scopedValues = req.user?.company_id ? [req.user.company_id] : [];
    const from = ` FROM ${DB_PREFIX}${DISPATCH_TABLE} d INNER JOIN ${DB_PREFIX}${ORDERS_TABLE} o ON o.order_id = d.order_id LEFT JOIN ${DB_PREFIX}dealers dl ON dl.dealer_id = o.dealer_id`;
    const approvalClause = approvalOnly ? " AND d.dispatch_status = 'pending_account_approval'" : "";
    const filtersSql = ` WHERE d.status = 'active'${companyClause}${approvalClause} AND (d.dispatch_no LIKE ? OR o.order_no LIKE ? OR dl.name LIKE ? OR d.vehicle_no LIKE ?)`;
    const queryValues = [...scopedValues, keyword, keyword, keyword, keyword];
    const countRows = await query(`SELECT COUNT(*) AS total${from}${filtersSql}`, queryValues);
    const pageLimit = getAll === "Y" ? 1000 : limit;
    const pageOffset = getAll === "Y" ? 0 : start;
    const dispatchRows = await query(
      `SELECT d.*, o.order_no, o.order_status, dl.name AS dealer_name, COALESCE(di.total_items, 0) AS total_items, COALESCE(di.total_dispatch_qty, 0) AS total_dispatch_qty${from} LEFT JOIN (SELECT dispatch_id, COUNT(dispatch_item_id) AS total_items, SUM(dispatch_qty) AS total_dispatch_qty FROM ${DB_PREFIX}${DISPATCH_ITEMS_TABLE} WHERE status = 'active' GROUP BY dispatch_id) di ON di.dispatch_id = d.dispatch_id${filtersSql} ORDER BY d.dispatch_date DESC, d.dispatch_id DESC LIMIT ${pageLimit} OFFSET ${pageOffset}`,
      queryValues
    );
    const dispatchTotal = toNumber(countRows[0]?.total);
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: dispatchRows,
        pagination: getPaginationMeta({
          total: dispatchTotal,
          page: currentPage,
          limit: getAll === "Y" ? dispatchTotal || 1 : limit,
          start: getAll === "Y" ? 0 : start
        })
      }
    });

    const filterData = prepareFilterData({
      filters,
      searchText,
      other: { orderBy, order, searchColumns: ["dispatch_no"] },
      default_columns,
      custom_columns
    });

    const { select, where, values, join, other } = filterData;
    where.push("t.status = 'active'");
    other.freeTextSearch = searchText;
    other.searchColumns = ["t.dispatch_no", "t.transporter_name", "t.vehicle_no", "t.invoice_no"];

    if (req.user?.company_id) {
      where.push("t.company_id = ?");
      values.push(req.user.company_id);
    }

    const total = await CommonModel.getCountsByParameter({
      table: DISPATCH_TABLE,
      where,
      values,
      join,
      other
    });
    const dispatchList = await CommonModel.GetMasterListDetails({
      select,
      table: DISPATCH_TABLE,
      where,
      values,
      limit: getAll === "Y" ? "" : limit,
      start,
      join,
      other
    });

    const dispatchIds = dispatchList.map((row) => row.dispatch_id).filter(Boolean);
    let itemTotals = {};
    if (dispatchIds.length) {
      const placeholders = dispatchIds.map(() => "?").join(",");
      const rows = await query(
        `SELECT dispatch_id, COALESCE(COUNT(dispatch_item_id),0) AS total_items, COALESCE(SUM(dispatch_qty),0) AS total_dispatch_qty
         FROM ${DB_PREFIX}${DISPATCH_ITEMS_TABLE}
         WHERE status = 'active' AND dispatch_id IN (${placeholders})
         GROUP BY dispatch_id`,
        dispatchIds
      );
      itemTotals = rows.reduce((acc, row) => {
        acc[row.dispatch_id] = row;
        return acc;
      }, {});
    }

    const rows = dispatchList.map((row) => ({
      ...row,
      total_items: itemTotals[row.dispatch_id]?.total_items || 0,
      total_dispatch_qty: itemTotals[row.dispatch_id]?.total_dispatch_qty || 0
    }));

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: rows,
        pagination: getPaginationMeta({
          total,
          page: currentPage,
          limit,
          start
        })
      }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const getReadyOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const orderWhere = { order_id: orderId };
    if (req.user?.company_id) orderWhere.company_id = req.user.company_id;
    const orderRows = await CommonModel.getMasterDetails(ORDERS_TABLE, "*", orderWhere);
    const orderDetails = orderRows.find(
      (row) => row.status === "active" && ["confirmed", "dispatched"].includes(row.order_status)
    );
    if (!orderDetails)
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Approved order not found or not eligible for dispatch"
      });

    const customerRows = orderDetails.dealer_id
      ? await CommonModel.getMasterDetails(
          "dealers",
          "name AS dealer_name, mobile AS dealer_mobile, email AS dealer_email",
          { dealer_id: orderDetails.dealer_id }
        )
      : [];
    const items = await getReadyOrderItems({ orderId, user: req.user });
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: { ...orderDetails, ...(customerRows[0] || {}), items } }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const details = async (req, res) => {
  try {
    const { dispatchId } = req.params;
    const where = { dispatch_id: dispatchId };
    if (req.user?.company_id) where.company_id = req.user.company_id;
    const dispatchRows = await CommonModel.getMasterDetails(DISPATCH_TABLE, "*", where);
    const dispatchDetails = dispatchRows.find((row) => row.status === "active");
    if (!dispatchDetails)
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Dispatch not found"
      });

    const orderRows = await CommonModel.getMasterDetails(ORDERS_TABLE, "order_no, order_status, dealer_id", {
      order_id: dispatchDetails.order_id
    });
    const customerRows = orderRows[0]?.dealer_id
      ? await CommonModel.getMasterDetails(
          "dealers",
          "name AS dealer_name, mobile AS dealer_mobile, email AS dealer_email",
          { dealer_id: orderRows[0].dealer_id }
        )
      : [];
    const items = await query(
      `SELECT di.*, COALESCE(NULLIF(oi.item_name, ''), p.product_name) AS product_name,
              p.sku AS product_code, oi.qty AS order_qty
       FROM ${DB_PREFIX}${DISPATCH_ITEMS_TABLE} di
       INNER JOIN ${DB_PREFIX}${ORDER_ITEMS_TABLE} oi ON di.order_item_id = oi.item_id
       LEFT JOIN ${DB_PREFIX}products p ON oi.product_id = p.product_id
       WHERE di.dispatch_id = ? AND di.status = 'active'
       ORDER BY di.dispatch_item_id ASC`,
      [dispatchId]
    );

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: {
          ...dispatchDetails,
          ...(orderRows[0] || {}),
          ...(customerRows[0] || {}),
          items
        }
      }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const save = async (req, res) => {
  try {
    const dispatchId = req.params.dispatchId || null;
    const body = req.body || {};
    const orderId = body.order_id;
    const items = Array.isArray(body.items) ? body.items : [];
    if (!orderId)
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Order is required"
      });
    if (!items.length)
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "At least one dispatch item is required"
      });

    const readyItems = await getReadyOrderItems({ orderId, user: req.user });
    const readyMap = readyItems.reduce((acc, item) => {
      acc[item.order_item_id] = item;
      return acc;
    }, {});

    const dispatchItems = [];
    let totalDispatchQty = 0;
    for (const row of items) {
      const readyItem = readyMap[row.order_item_id];
      if (!readyItem)
        return failureResponse(res, {
          code: 2004,
          httpStatus: 404,
          message: `Order item ${row.order_item_id} not found`
        });
      const dispatchQty = toNumber(row.dispatch_qty);
      if (dispatchQty < 0)
        return failureResponse(res, {
          code: 2001,
          httpStatus: 400,
          message: `${readyItem.product_name}: Dispatch qty negative.`
        });
      if (dispatchQty > toNumber(readyItem.available_dispatch_qty))
        return failureResponse(res, {
          code: 2001,
          httpStatus: 400,
          message: `${readyItem.product_name}: Dispatch quantity exceeds available quantity.`
        });
      if (dispatchQty > 0) {
        totalDispatchQty += dispatchQty;
        dispatchItems.push({
          readyItem,
          dispatchQty,
          remarks: row.remarks || null
        });
      }
    }

    if (totalDispatchQty <= 0)
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "At least one dispatch qty should be greater than 0"
      });

    const dispatchStatus = "pending_account_approval";
    const now = toMysqlDateTime();
    const companyId = req.user.company_id || readyItems[0]?.company_id || body.company_id;

    let savedDispatchId = dispatchId;
    const headerData = {
      company_id: companyId,
      order_id: orderId,
      // The Dealer Order Management flow is dealer-based.  This retained legacy
      // column is nullable and must not be populated from the removed customer module.
      customer_id: null,
      dispatch_no: await generateDispatchNumber({
        companyId,
        dispatchDate: body.dispatch_date || now.slice(0, 10)
      }),
      dispatch_date: body.dispatch_date || now.slice(0, 10),
      transporter_name: body.transporter_name || null,
      vehicle_no: body.vehicle_no || null,
      driver_name: body.driver_name || null,
      driver_mobile: body.driver_mobile || null,
      lr_no: body.lr_no || null,
      invoice_no: body.invoice_no || null,
      dispatch_status: dispatchStatus,
      remarks: body.remarks || null
    };

    if (savedDispatchId) {
      const where = { dispatch_id: savedDispatchId };
      if (req.user?.company_id) where.company_id = req.user.company_id;
      await CommonModel.updateMasterDetails({
        table: DISPATCH_TABLE,
        data: cleanData({
          ...headerData,
          modified_by: req.user.user_id || null,
          modified_date: now
        }),
        where
      });
      await CommonModel.deleteMasterDetails({
        table: DISPATCH_ITEMS_TABLE,
        where: { dispatch_id: savedDispatchId }
      });
    } else {
      const result = await CommonModel.saveMasterDetails({
        table: DISPATCH_TABLE,
        data: cleanData({
          ...headerData,
          created_by: req.user.user_id || null,
          created_date: now,
          status: "active"
        })
      });
      savedDispatchId = result.insertId;
    }

    for (const item of dispatchItems) {
      const pendingAfterDispatch = Math.max(toNumber(item.readyItem.available_dispatch_qty) - item.dispatchQty, 0);
      await CommonModel.saveMasterDetails({
        table: DISPATCH_ITEMS_TABLE,
        data: cleanData({
          company_id: companyId,
          dispatch_id: savedDispatchId,
          order_id: orderId,
          order_item_id: item.readyItem.order_item_id,
          product_id: item.readyItem.product_id,
          ready_qty: item.readyItem.total_ready_qty,
          already_dispatched_qty: item.readyItem.dispatched_qty,
          available_qty: item.readyItem.available_dispatch_qty,
          dispatch_qty: item.dispatchQty,
          pending_after_dispatch_qty: pendingAfterDispatch,
          remarks: item.remarks,
          created_by: req.user.user_id || null,
          created_date: now,
          status: "active"
        })
      });
    }

    await CommonModel.saveMasterDetails({
      table: DISPATCH_HISTORY_TABLE,
      data: cleanData({
        company_id: companyId,
        dispatch_id: savedDispatchId,
        order_id: orderId,
        old_status: null,
        new_status: dispatchStatus,
        changed_by: req.user.user_id || null,
        changed_at: now,
        note: body.remarks || null
      })
    });

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      data: {
        dispatch_id: savedDispatchId,
        order_id: orderId,
        dispatch_status: dispatchStatus
      },
      message: "Dispatch submitted for account approval"
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

const getDispatchForAction = async ({ dispatchId, user }) => {
  const where = ["dispatch_id = ?", "status = 'active'"];
  const values = [dispatchId];
  if (user?.company_id) {
    where.push("company_id = ?");
    values.push(user.company_id);
  }
  const rows = await query(`SELECT * FROM ${DB_PREFIX}${DISPATCH_TABLE} WHERE ${where.join(" AND ")} LIMIT 1`, values);
  return rows[0] || null;
};

const addDispatchHistory = ({ dispatch, oldStatus, newStatus, user, note = null }) =>
  CommonModel.saveMasterDetails({
    table: DISPATCH_HISTORY_TABLE,
    data: cleanData({
      company_id: dispatch.company_id,
      dispatch_id: dispatch.dispatch_id,
      order_id: dispatch.order_id,
      old_status: oldStatus,
      new_status: newStatus,
      changed_by: user.user_id || null,
      changed_at: toMysqlDateTime(),
      note
    })
  });

export const approve = async (req, res) => {
  try {
    const dispatch = await getDispatchForAction({
      dispatchId: req.params.dispatchId,
      user: req.user
    });
    if (!dispatch)
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Dispatch not found"
      });
    if (dispatch.dispatch_status !== "pending_account_approval")
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Only pending dispatches can be approved"
      });

    const readyItems = await getReadyOrderItems({
      orderId: dispatch.order_id,
      user: req.user
    });
    const readyMap = Object.fromEntries(readyItems.map((item) => [item.order_item_id, item]));
    const dispatchItems = await query(
      `SELECT * FROM ${DB_PREFIX}${DISPATCH_ITEMS_TABLE} WHERE dispatch_id = ? AND status = 'active'`,
      [dispatch.dispatch_id]
    );
    for (const item of dispatchItems) {
      const readyItem = readyMap[item.order_item_id];
      if (!readyItem || toNumber(item.dispatch_qty) > toNumber(readyItem.available_dispatch_qty)) {
        return failureResponse(res, {
          code: 2001,
          httpStatus: 400,
          message: "Dispatch cannot be approved because available quantity has changed"
        });
      }
    }

    const now = toMysqlDateTime();
    await CommonModel.updateMasterDetails({
      table: DISPATCH_TABLE,
      data: cleanData({
        dispatch_status: "approved",
        modified_by: req.user.user_id || null,
        modified_date: now
      }),
      where: {
        dispatch_id: dispatch.dispatch_id,
        company_id: dispatch.company_id
      }
    });
    await addDispatchHistory({
      dispatch,
      oldStatus: dispatch.dispatch_status,
      newStatus: "approved",
      user: req.user,
      note: req.body?.remarks || null
    });
    const orderStatus = await updateOrderStatusAfterDispatch({
      orderId: dispatch.order_id,
      user: req.user
    });
    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      data: {
        dispatch_id: dispatch.dispatch_id,
        dispatch_status: "approved",
        order_status: orderStatus
      },
      message: "Dispatch approved successfully"
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const reject = async (req, res) => {
  try {
    const remarks = String(req.body?.remarks || "").trim();
    if (!remarks)
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Rejection reason is required"
      });
    const dispatch = await getDispatchForAction({
      dispatchId: req.params.dispatchId,
      user: req.user
    });
    if (!dispatch)
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Dispatch not found"
      });
    if (dispatch.dispatch_status !== "pending_account_approval")
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Only pending dispatches can be rejected"
      });
    await CommonModel.updateMasterDetails({
      table: DISPATCH_TABLE,
      data: cleanData({
        dispatch_status: "rejected",
        remarks,
        modified_by: req.user.user_id || null,
        modified_date: toMysqlDateTime()
      }),
      where: {
        dispatch_id: dispatch.dispatch_id,
        company_id: dispatch.company_id
      }
    });
    await addDispatchHistory({
      dispatch,
      oldStatus: dispatch.dispatch_status,
      newStatus: "rejected",
      user: req.user,
      note: remarks
    });
    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      data: { dispatch_id: dispatch.dispatch_id, dispatch_status: "rejected" },
      message: "Dispatch rejected"
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
