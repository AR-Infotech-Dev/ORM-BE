import * as CommonModel from "#shared/models/common.model.js";
import { query, DB_PREFIX } from "#config/database.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
// import { isSuperAdminRole as isSuperAdmin } from "#shared/utils/role.utils.js";
import { env } from "#config/env.js";
import { getApprovalOrder, getApproverSalesPersonIds } from "./confirmation.model.js";

const MODULE_TABLE = "orders";
const ORDERS_LINE_TABLE = "order_items";
const default_columns = {};
const custom_columns = {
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

export const allowedConfirmationStatuses = ["waiting", "hold"];
export const allowedConfirmationActions = ["confirm", "hold", "reject", "send_back", "send-back"];

const getPaginationMeta = ({ total, page, limit, start }) => {
  const totalPages = Math.ceil(total / limit);
  const end = Math.min(start + limit, total);
  return {
    total,
    page,
    limit,
    totalPages,
    start: total === 0 ? 0 : start + 1,
    end
  };
};

const getActionConfig = (action = "") => {
  const normalizedAction = String(action || "")
    .trim()
    .toLowerCase()
    .replace(/-/g, "_");
  const actionMap = {
    confirm: {
      nextStatus: "confirmed",
      message: "Order confirmed successfully",
      requireReason: false
    },
    hold: {
      nextStatus: "hold",
      message: "Order put on hold",
      requireReason: true
    },
    reject: {
      nextStatus: "rejected",
      message: "Order rejected",
      requireReason: true
    },
    send_back: {
      nextStatus: "draft",
      message: "Order sent back to sales",
      requireReason: true
    }
  };

  return actionMap[normalizedAction] || null;
};

const buildActionRemarks = ({ currentRemarks = "", nextStatus, remarks = "" }) => {
  const note = String(remarks || "").trim();
  if (!note) return currentRemarks || "";
  return `${currentRemarks || ""}\n[${String(nextStatus).toUpperCase()} ${toMysqlDateTime()}] ${note}`.trim();
};

const getOrderItems = async (orderId) => {
  return query(
    `SELECT oi.*, p.product_name, p.sale_price, p.tax_rate, p.unit, ct.categoryName as product_unit
     FROM ${DB_PREFIX}${ORDERS_LINE_TABLE} oi
     LEFT JOIN ${DB_PREFIX}products p ON oi.product_id = p.product_id
     LEFT JOIN ${DB_PREFIX}categories ct ON p.unit = ct.category_id
     WHERE oi.order_id = ? 
     ORDER BY oi.item_id ASC`,
    [orderId]
  );
};

const updateOrderStatus = async ({ req, res, action, ids, remarks }) => {
  try {
    const actionConfig = getActionConfig(action);
    if (!actionConfig) {
      return failureResponse(res, {
        code: 2000,
        httpStatus: 400,
        message: "Invalid action"
      });
    }
    const orderIds = Array.isArray(ids) && ids.length ? ids : req.params?.id ? [req.params.id] : [];
    if (!orderIds.length) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "ids are required"
      });
    }

    if (actionConfig.requireReason && !String(remarks || "").trim()) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Reason is required"
      });
    }

    if (orderIds.length !== 1) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Process one order at a time"
      });
    }

    const approvalOrder = await getApprovalOrder({
      orderId: orderIds[0],
      user: req.user
    });
    if (!approvalOrder) {
      return failureResponse(res, { code: 2004, httpStatus: 404 });
    }

    const existingOrders = [approvalOrder];

    const invalidOrder = existingOrders.find((order) => !allowedConfirmationStatuses.includes(order.order_status));
    if (invalidOrder) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Only waiting/hold orders can be processed from confirmation"
      });
    }

    for (const order of existingOrders) {
      const data = {
        order_status: actionConfig.nextStatus,
        remarks: buildActionRemarks({
          currentRemarks: order.remarks,
          nextStatus: actionConfig.nextStatus,
          remarks
        }),
        modified_by: req.user.user_id,
        modified_date: toMysqlDateTime()
      };

      const updateWhere = { order_id: order.order_id };
      if (req.user?.company_id) updateWhere.company_id = req.user.company_id;
      if (action == "confirm") {
        data["approved_by"] = req.user.user_id;
        data["approved_date"] = toMysqlDateTime();
      }
      await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data,
        where: updateWhere
      });
      await CommonModel.saveMasterDetails({
        table: "order_approval_logs",
        data: {
          company_id: order.company_id,
          order_id: order.order_id,
          approval_stage: "manager_approval",
          action,
          old_status: order.order_status,
          new_status: actionConfig.nextStatus,
          action_by: req.user.user_id,
          remarks: String(remarks || "").trim() || null,
          action_date: toMysqlDateTime(),
          status: "active"
        }
      });
    }

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      data: {
        ids: existingOrders.map((order) => order.order_id),
        order_status: actionConfig.nextStatus
      },
      message: actionConfig.message
    });
  } catch (error) {
    console.error(error);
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
      orderBy = "created_date",
      order = "DESC",
      filters = [],
      status = "waiting"
    } = req.body || {};
    const limit = env.perPage;
    const currentPage = Number(page) || 1;
    const start = (currentPage - 1) * limit;
    const company_id = req.user.company_id || null;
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
    const teamUserIds = await getApproverSalesPersonIds(req.user);
    if (Array.isArray(teamUserIds)) {
      if (!teamUserIds.length) {
        return successResponse(res, {
          code: 1004,
          httpStatus: 200,
          data: {
            data: [],
            pagination: getPaginationMeta({
              total: 0,
              page: currentPage,
              limit,
              start
            })
          }
        });
      }
      where.push(`t.sales_person IN (${teamUserIds.map(() => "?").join(",")})`);
      values.push(...teamUserIds);
    }
    where.push("t.status <> 'delete'");
    where.push("t.order_status IN ('waiting','hold')");
    if (company_id) {
      where.push("t.company_id = ?");
      values.push(company_id);
    }

    const total = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where,
      values,
      join,
      other
    });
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

export const getDetails = async (req, res) => {
  try {
    const { id: order_id = null } = req.params;
    if (!order_id) {
      return failureResponse(res, { code: 2004, httpStatus: 404 });
    }

    const approvalOrder = await getApprovalOrder({
      orderId: order_id,
      user: req.user
    });
    if (!approvalOrder || !allowedConfirmationStatuses.includes(approvalOrder.order_status)) {
      return failureResponse(res, { code: 2004, httpStatus: 404 });
    }

    const orderDetails = await CommonModel.GetMasterListDetails({
      select:
        "t.*, d.name as dealer_name, d.email as dealer_email, d.mobile as dealer_mobile, d.address as dealer_address, d.code as dealer_code,  d.gstin as dealer_gstin, d.dealer_type, u.name as userName",
      table: MODULE_TABLE,
      where: ["t.order_id = ?", "t.status <> 'delete'"],
      values: [order_id],
      limit: 1,
      join: [
        {
          type: "LEFT JOIN",
          table: "dealers",
          alias: "d",
          key1: "dealer_id",
          key2: "dealer_id",
          column: "name"
        },
        // {
        //   type: 'LEFT JOIN',
        //   table: 'categories',
        //   alias: 'ct',
        //   key1: 'order_status',
        //   key2: 'slug',
        //   column: 'categoryName'
        // },
        // {
        //   type: 'LEFT JOIN',
        //   table: 'categories',
        //   alias: 'cp',
        //   key1: 'priority',
        //   key2: 'slug',
        //   column: 'categoryName'
        // },
        // {
        //   type: 'LEFT JOIN',
        //   table: 'company_master',
        //   alias: 'dc',
        //   key1: 'company_id',
        //   key2: 'company_id',
        //   column: 'company_name'
        // },
        {
          type: "LEFT JOIN",
          table: "users",
          alias: "u",
          key1: "created_by",
          key2: "user_id",
          column: "name"
        }
        // {
        //   type: 'LEFT JOIN',
        //   table: 'users',
        //   alias: 'ad',
        //   key1: 'created_by',
        //   key2: 'user_id',
        //   column: 'name'
        // },
        // {
        //   type: 'LEFT JOIN',
        //   table: 'users',
        //   alias: 'am',
        //   key1: 'modified_by',
        //   key2: 'user_id',
        //   column: 'name'
        // }
      ]
    });
    if (!orderDetails.length || orderDetails[0].status === "delete") {
      return failureResponse(res, { code: 2004, httpStatus: 404 });
    }
    const items = await getOrderItems(order_id);
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: { ...orderDetails[0], items } }
    });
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
    const { action = "", ids = [], remarks = "" } = req.body || {};
    return updateOrderStatus({ req, res, action, ids, remarks });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const details = getDetails;
export const confirm = (req, res) =>
  updateOrderStatus({
    req,
    res,
    action: "confirm",
    ids: [req.params.id],
    remarks: req.body?.remarks
  });
export const hold = (req, res) =>
  updateOrderStatus({
    req,
    res,
    action: "hold",
    ids: [req.params.id],
    remarks: req.body?.remarks
  });
export const reject = (req, res) =>
  updateOrderStatus({
    req,
    res,
    action: "reject",
    ids: [req.params.id],
    remarks: req.body?.remarks
  });
export const sendBack = (req, res) =>
  updateOrderStatus({
    req,
    res,
    action: "send_back",
    ids: [req.params.id],
    remarks: req.body?.remarks
  });
