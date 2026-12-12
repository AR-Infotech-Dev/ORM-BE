import * as CommonModel from "#shared/models/common.model.js";
import { query, DB_PREFIX } from "#config/database.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { env } from "#config/env.js";
import { generateOrderNumber, normalizePayload, validateOrderPayload } from "../shared/order.helper.js";
import { isSalesmanRole, isSuperAdminRole } from "#shared/utils/role.utils.js";

const MODULE_TABLE = "orders";
const ORDERS_LINE_TABLE = "order_items";
const isDealerUser = (user = {}) => ["dealer", "dealer_user"].includes(String(user.role_slug || "").toLowerCase());
const default_columns = {};
const custom_columns = {
  // dealer_id: {
  //   table: "dealers",
  //   alias: "d",
  //   column: "name",
  //   key2: "dealer_id",
  //   select: "d.mobile AS dealer_mobile, d.email AS dealer_email",
  // },
  order_status: {
    table: "categories",
    alias: "ct",
    column: "categoryName",
    key2: "slug",
    select: "ct.cat_color as order_status_color"
  },
  company_id: {
    table: "company_master",
    alias: "dc",
    column: "company_name",
    key2: "company_id",
    select: ""
  },

  sales_person: {
    table: "users",
    alias: "sp",
    column: "name",
    key2: "user_id",
    select: ""
  },
  approved_by: {
    table: "users",
    alias: "ap",
    column: "name",
    key2: "user_id",
    select: ""
  },
  created_by: {
    table: "users",
    alias: "ad",
    column: "name",
    key2: "user_id",
    select: ""
  },
  modified_by: {
    table: "users",
    alias: "am",
    column: "name",
    key2: "user_id",
    select: ""
  }
};
export const allowedStatuses = ["draft", "waiting", "hold", "confirmed", "rejected", "dispatched", "delivered"];

export const orderValidationRules = {
  order_id: { label: "Order ID", type: "number" },
  dealer_id: { label: "Dealer", type: "number", required: true },
  sales_person: { label: "Sales Person", type: "number" },
  order_no: { label: "Order No" },
  order_date: { label: "Order Date", required: true },
  subtotal: { label: "Subtotal", type: "number" },
  tax_amount: { label: "Tax Amount", type: "number" },
  total_amount: { label: "Total Amount", type: "number" },
  company_id: { label: "Company Id", type: "number" },
  order_status: { label: "Order Status" },
  status: { label: "Status" },
  created_by: { label: "Created By", type: "number" },
  modified_by: { label: "Modified By", type: "number" }
};

const saveOrderItems = async ({ orderId, companyId, userId, items }) => {
  await CommonModel.deleteMasterDetails({
    table: ORDERS_LINE_TABLE,
    where: { order_id: orderId }
  });
  for (const item of items) {
    // console.log("INSERTING ITEM:", item);
    await CommonModel.saveMasterDetails({
      table: ORDERS_LINE_TABLE,
      data: {
        company_id: companyId,
        order_id: orderId,
        ...item,
        created_by: userId,
        created_date: toMysqlDateTime()
        // status: "active",
      }
    });
  }
};

const validateOrderProducts = async ({ items, companyId }) => {
  const productIds = [...new Set(items.map((item) => Number(item.product_id)).filter(Boolean))];
  if (!productIds.length) return "Add at least one active product";
  const rows = await query(
    `SELECT product_id FROM ${DB_PREFIX}products WHERE status = 'active' AND product_id IN (${productIds.map(() => "?").join(",")})`,
    [...productIds]
  );
  return rows.length === productIds.length
    ? ""
    : "One or more selected products are inactive or not available for this company";
};

export const list = async (req, res) => {
  try {
    const {
      page = 1,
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

    if (isDealerUser(req.user) && req.user.dealer_id) {
      where.push("t.dealer_id = ?");
      values.push(req.user.dealer_id);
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
        const productError = await validateOrderProducts({
          items,
          companyId: req.user.company_id
        });
        if (productError)
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: productError
          });
        const data = { ...order, company_id: req.user.company_id };
        if (isDealerUser(req.user)) {
          if (!req.user.dealer_id) {
            return failureResponse(res, {
              code: 2001,
              httpStatus: 400,
              message: "Dealer login is not linked to a dealer record"
            });
          }
          data.dealer_id = req.user.dealer_id;
        }
        const dealerDetails = await CommonModel.getMasterDetails(
          "dealers",
          "dealer_id,name,assigned_salesman,status,company_id",
          { dealer_id: data.dealer_id }
        );
        if (
          !dealerDetails?.length ||
          dealerDetails[0].status !== "active" ||
          String(dealerDetails[0].company_id) !== String(req.user.company_id)
        ) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: "Select an active dealer from your company"
          });
        }
        const dealerName = dealerDetails?.[0]?.name || "-";

        const orderNO = await generateOrderNumber({
          companyId: data.company_id
        });
        console.log("orderNO : ", orderNO);

        delete data.order_id;
        data.dealer_name = dealerName;
        data.order_no = orderNO;
        data.created_by = userId;
        data.sales_person = isDealerUser(req.user) ? dealerDetails[0].assigned_salesman : userId;
        data.created_date = toMysqlDateTime();
        const result = await CommonModel.saveMasterDetails({
          table: MODULE_TABLE,
          data
        });
        await saveOrderItems({
          orderId: result.insertId,
          companyId: data.company_id,
          userId,
          items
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
        const productError = await validateOrderProducts({
          items,
          companyId: req.user.company_id
        });
        if (productError)
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: productError
          });
        const where = {
          order_id,
          company_id: req.user.company_id,
          created_by: userId,
          order_status: "draft"
        };
        if (isDealerUser(req.user)) where.dealer_id = req.user.dealer_id;
        const data = { ...order };
        delete data.order_id;
        delete data.company_id;
        delete data.created_by;
        delete data.created_date;
        data.modified_by = userId;
        data.modified_date = toMysqlDateTime();
        const result = await CommonModel.updateMasterDetails({
          table: MODULE_TABLE,
          data,
          where
        });
        if (!result.affectedRows) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        await saveOrderItems({
          orderId: order_id,
          companyId: order.company_id,
          userId,
          items
        });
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
        if (isDealerUser(req.user)) where.dealer_id = req.user.dealer_id;
        const details = await CommonModel.getMasterDetails(MODULE_TABLE, "*", where);
        if (!details.length) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        const items = await query(
          `SELECT oi.*, p.product_name, p.sale_price, p.tax_rate, p.unit, ct.categoryName as product_unit
           FROM ${DB_PREFIX}${ORDERS_LINE_TABLE} oi
           LEFT JOIN ${DB_PREFIX}products p ON oi.product_id = p.product_id
           LEFT JOIN ${DB_PREFIX}categories ct ON p.unit = ct.category_id
           WHERE oi.order_id = ?
           ORDER BY oi.item_id ASC`,
          [order_id]
        );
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
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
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

    if (!Array.isArray(ids) || !ids.length) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "ids are required"
      });
    }

    const where = { order_id: ids };
    // if (!isSuperAdmin(req.user) && req.user.company_id) {
    //   where.company_id = req.user.company_id;
    // }

    const placeholders = ids.map(() => "?").join(",");
    const orderParams = ["delete", req.user.user_id, toMysqlDateTime(), ...ids];
    let orderSql = `UPDATE ${DB_PREFIX}${MODULE_TABLE} SET status = ?, modified_by = ?, modified_date = ? WHERE order_id IN (${placeholders})`;

    // if (!isSuperAdmin(req.user) && req.user.company_id) {
    //   orderSql += " AND company_id = ?";
    //   orderParams.push(req.user.company_id);
    // }

    await query(orderSql, orderParams);

    await query(
      `UPDATE ${DB_PREFIX}${ORDERS_LINE_TABLE} SET modified_by = ?, modified_date = ? WHERE order_id IN (${placeholders})`,
      [req.user.user_id, toMysqlDateTime(), ...ids]
    );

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
