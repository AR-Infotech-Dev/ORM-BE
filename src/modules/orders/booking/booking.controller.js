import * as CommonModel from "#shared/models/common.model.js";
import { query, DB_PREFIX, withTransaction } from "#config/database.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { env } from "#config/env.js";
import { generateOrderNumber, isDealerUser, normalizePayload, validateOrderPayload } from "../shared/orders.helper.js";
import { isSalesmanRole, isSuperAdminRole } from "#shared/utils/role.utils.js";
import { ORDERS_LINE_TABLE, MODULE_TABLE, default_columns, custom_columns } from "../shared/orders.constants.js";
import {
  getBookingDealer,
  getTallyOrderStatus,
  getTallyInvoiceStatus,
  getExistingOrder,
  getOrderItems,
  saveOrderItems,
  validateOrderProducts
} from "../shared/orders.model.js";

export const list = async (req, res) => {
  try {
    const {
      page = 1,
      tab = "confirmed",
      searchText = "",
      getAll = "N",
      orderBy = "created_date",
      order = "DESC",
      filters = []
    } = req.body;
    const limit = env.perPage;
    const currentPage = Number(page) || 1;
    const start = (currentPage - 1) * limit;
    const filterData = prepareFilterData({
      filters,
      searchText,
      other: {
        orderBy,
        order,
        searchColumns: ["order_no", "dealer_name"]
      },
      default_columns,
      custom_columns
    });

    const { select, where, values, join, other } = filterData;
    where.push("t.status <> 'delete'");

    if (!isSuperAdminRole(req.user) && req.user.company_id) {
      where.push("t.company_id = ?");
      values.push(req.user.company_id);
    }

    if (isSalesmanRole(req.user) && req.user.user_id) {
      where.push("t.sales_person = ?");
      values.push(req.user.user_id);
    }

    if (isDealerUser(req.user) && req.user.reference_id) {
      where.push("t.dealer_id = ?");
      values.push(req.user.reference_id);
    }
    if (tab) {
      if (["partial", "invoiced"].includes(tab)) {
        where.push("t.invoice_status = ?");
      } else {
        where.push("t.order_status = ?");
      }
      values.push(tab);
    }

    const total = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where,
      values,
      join,
      other
    });

    const totalPages = Math.ceil(total / limit);
    const end = Math.min(start + limit, total);

    const orderList = await CommonModel.GetMasterListDetails({
      select,
      table: MODULE_TABLE,
      where,
      values,
      limit: getAll === "Y" ? "" : limit,
      start,
      join,
      other
    });

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: orderList,
        pagination: {
          total,
          page: currentPage,
          limit,
          totalPages,
          start: total === 0 ? 0 : start + 1,
          end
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

const validateBooking = async (user, dealerId, items) => {
  const productError = await validateOrderProducts({ items, companyId: user.company_id });
  if (productError) throw Object.assign(new Error(productError), { httpStatus: 400 });

  if (isDealerUser(user)) {
    if (!user.reference_id) {
      throw Object.assign(new Error("Dealer login is not linked to a dealer record"), { httpStatus: 400 });
    }
    dealerId = user.reference_id;
  }
  return getBookingDealer(user, dealerId);
};

export const getOrderDetails = async (req, res) => {
  try {
    const method = req.method.toUpperCase();
    const { id: order_id = null } = req.params;
    const userId = req.user.user_id;

    switch (method) {
      case "PUT": {
        const { order, items } = normalizePayload(req.body, req.user);

        const payloadError = validateOrderPayload(order, items);
        if (payloadError) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: payloadError
          });
        }
        const data = { ...order, company_id: req.user.company_id };
        delete data.order_id;
        data.created_by = userId;
        const result = await withTransaction(async () => {
          data.order_no = await generateOrderNumber({ companyId: data.company_id });
          const dealer = await validateBooking(req.user, data.dealer_id, items);
          data.dealer_id = dealer.dealer_id;
          data.dealer_name = dealer.name || "-";
          data.sales_person = isDealerUser(req.user) ? dealer.assigned_salesman : userId;
          data.created_date = toMysqlDateTime();
          const orderResult = await CommonModel.saveMasterDetails({
            table: MODULE_TABLE,
            data
          });
          await saveOrderItems({
            orderId: orderResult.insertId,
            companyId: data.company_id,
            userId,
            items
          });
          return orderResult;
        });
        return successResponse(res, {
          code: 1001,
          httpStatus: 201,
          data: { insertId: result.insertId, order_id: result.insertId },
          message: "Order created successfully"
        });
      }

      case "POST": {
        if (!order_id) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        const { order, items } = normalizePayload(req.body, req.user);
        const payloadError = validateOrderPayload(order, items);
        if (payloadError) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: payloadError
          });
        }
        const where = {
          order_id,
          company_id: req.user.company_id,
          created_by: userId,
          order_status: "draft"
        };
        if (isDealerUser(req.user)) where.dealer_id = req.user.reference_id ?? null;
        const data = { ...order };
        delete data.order_id;
        delete data.order_no;
        delete data.company_id;
        delete data.created_by;
        delete data.created_date;
        data.modified_by = userId;
        data.modified_date = toMysqlDateTime();
        const result = await withTransaction(async () => {
          const existingOrder = await getExistingOrder({ where });
          if (!existingOrder?.length) return null;

          const dealer = await validateBooking(req.user, data.dealer_id, items);
          data.dealer_id = dealer.dealer_id;
          data.dealer_name = dealer.name || "-";

          const updateResult = await CommonModel.updateMasterDetails({
            table: MODULE_TABLE,
            data,
            where
          });
          await saveOrderItems({
            orderId: order_id,
            companyId: req.user.company_id,
            userId,
            items
          });
          return updateResult;
        });
        if (!result) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        return successResponse(res, {
          code: 1002,
          httpStatus: 200,
          data: { order_id },
          message: "Order updated successfully"
        });
      }

      case "GET": {
        if (!order_id) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        const where = { order_id, company_id: req.user.company_id };
        if (isSalesmanRole(req.user)) where.sales_person = req.user.user_id;
        if (isDealerUser(req.user)) where.dealer_id = req.user.reference_id;
        const details = await CommonModel.getMasterDetails(MODULE_TABLE, "*", where);
        if (!details.length) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        const items = await getOrderItems(order_id);
        if (["confirmed", "packed"].includes(details[0].order_status)) {
          details[0].tally_status = (await getTallyInvoiceStatus(order_id)) || (await getTallyOrderStatus(order_id));
        }
        return successResponse(res, {
          code: 1004,
          httpStatus: 200,
          data: { data: { ...details[0], items } }
        });
      }
      default:
        return failureResponse(res, { code: 2000, httpStatus: 405 });
    }
  } catch (error) {
    const httpStatus = error.httpStatus || 500;
    return failureResponse(res, {
      code: httpStatus === 400 ? 2001 : 2008,
      httpStatus,
      message: error.message
    });
  }
};

export const changeStatus = async (req, res) => {
  try {
    const { action = "", ids = [] } = req.body;
    if (action.trim().toLowerCase() !== "delete") {
      return failureResponse(res, {
        code: 2000,
        httpStatus: 400,
        message: "Invalid action"
      });
    }

    if (!Array.isArray(ids) || !ids.length || ids.some((id) => !["string", "number"].includes(typeof id))) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "ids are required"
      });
    }

    const { company_id, user_id } = req.user;
    const orderIds = [...new Set(ids.map(Number))];
    if (!company_id || orderIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      return failureResponse(res, { httpStatus: 400, message: "Invalid order selection." });
    }

    const deleted = await withTransaction(async () => {
      const where = [
        "company_id = ?",
        "status <> 'delete'",
        "order_status IN ('draft', 'rejected')",
        `order_id IN (${orderIds.map(() => "?").join(",")})`
      ];
      const values = [company_id, ...orderIds];
      if (isDealerUser(req.user) || isSalesmanRole(req.user)) {
        where.push("created_by = ?");
        values.push(user_id);
      }
      const rows = await query(
        `SELECT order_id FROM ${DB_PREFIX}${MODULE_TABLE} WHERE ${where.join(" AND ")} ORDER BY order_id FOR UPDATE`,
        values
      );
      if (rows.length !== orderIds.length) return false;
      const reserved = await query(
        `SELECT reference_id FROM ${DB_PREFIX}stock_ledger
         WHERE company_id = ? AND reference_type = 'order'
           AND reference_id IN (${orderIds.map(() => "?").join(",")})
         GROUP BY reference_id, product_id HAVING SUM(reserved_change) > 0 LIMIT 1`,
        [company_id, ...orderIds]
      );
      if (reserved.length) return false;

      const now = toMysqlDateTime();
      await query(
        `UPDATE ${DB_PREFIX}${MODULE_TABLE} SET status = 'delete', modified_by = ?, modified_date = ?
         WHERE ${where.join(" AND ")}`,
        [user_id, now, ...values]
      );
      await query(
        `UPDATE ${DB_PREFIX}${ORDERS_LINE_TABLE} SET modified_by = ?, modified_date = ?
         WHERE company_id = ? AND order_id IN (${orderIds.map(() => "?").join(",")})`,
        [user_id, now, company_id, ...orderIds]
      );
      return true;
    });
    if (!deleted) {
      return failureResponse(res, {
        httpStatus: 409,
        message: "Only accessible draft or rejected orders without reserved stock can be deleted."
      });
    }

    return successResponse(res, {
      code: 1003,
      httpStatus: 200,
      data: []
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const history = async (req, res) => {
  try {
    const { id: order_id = null } = req.params;

    if (!order_id) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "order_id is required"
      });
    }
    const select = ` t.*, cb.name AS changed_by_name, t.old_value as old_label , t.new_value as new_label `;
    const join = [
      {
        type: "LEFT JOIN",
        table: "users",
        alias: "cb",
        key1: "changed_by",
        key2: "user_id"
      }
    ];

    const where = ["t.order_id = ?"];
    const values = [order_id];
    if (isDealerUser(req.user)) {
      where.push(`EXISTS (SELECT 1 FROM ${DB_PREFIX}orders o
        WHERE o.order_id = t.order_id AND o.company_id = ? AND o.dealer_id = ? AND o.status <> 'delete')`);
      values.push(req.user.company_id || null, req.user.reference_id || null);
    } else if (isSalesmanRole(req.user) || req.user.role_slug?.toLowerCase() === 'salesman') {
      where.push(`EXISTS (SELECT 1 FROM ${DB_PREFIX}orders o
        WHERE o.order_id = t.order_id AND o.company_id = ? AND o.sales_person = ? AND o.status <> 'delete')`);
      values.push(req.user.company_id || null, req.user.user_id || null);
    }
    const other = {
      orderBy: "id",
      order: "DESC"
    };

    const rows = await CommonModel.GetMasterListDetails({
      select,
      table: "order_history",
      where,
      values,
      join,
      other
    });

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
