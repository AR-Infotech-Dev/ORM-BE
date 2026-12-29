import { randomUUID } from "node:crypto";
import { getInvoiceSyncState, saveInvoice } from "../invoice/invoice.model.js";
import { getTallyConfig } from "#tally-sync/config/tally.config.js";
import { createSalesInvoice, recordTallyStatus, sendSalesOrder } from "./confirmation.tally.js";
import * as CommonModel from "#shared/models/common.model.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
// import { isSuperAdminRole as isSuperAdmin } from "#shared/utils/role.utils.js";
import { env } from "#config/env.js";
import { getOrderItems, getTallyInvoiceStatus } from "../shared/orders.model.js";
import { getApproverSalesPersonIds, getApprovalOrder, getDealer, getStockShortages } from "../shared/orders.model.js";
import {
  MODULE_TABLE,
  default_columns,
  custom_columns,
  allowedConfirmationStatuses
} from "../shared/orders.constants.js";
import { getActionConfig, buildActionRemarks } from "../shared/orders.helper.js";
import { withTransaction } from "#config/database.js";
import { buildCreditSnapshot, buildApprovalReasons } from "#modules/dealer/dealer.credit.service.js";
import { getDealerForUpdate } from "#modules/dealer/dealer.model.js";
import { reserveStockItems } from "#modules/stock/stock.service.js";
import { getOrderForUpdate, getOrderItemsForReserve } from "../shared/orders.model.js";
import { canApproveCompanyOrders } from "../shared/orders.helper.js";
import { isAdminRole } from "#shared/utils/role.utils.js";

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
            data: []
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
        message: "Reason/Note is required"
      });
    }

    if (orderIds.length !== 1) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Process one order at a time"
      });
    }

    const orderId = orderIds[0];
    const company_id = req.user.company_id;

    const tally = getTallyConfig(company_id);
    const sync = action === "confirm" && tally.enabled;
    const salesOrder = sync && tally.onApproval === "order";
    const type = salesOrder ? "Order" : "Invoice";
    // scope check (team/company), transaction chya aadhi chalel
    const approvalOrder = await getApprovalOrder({ orderId, user: req.user });
    if (!approvalOrder) return failureResponse(res, { code: 2004, httpStatus: 404 });

    await withTransaction(async () => {
      const order = await getOrderForUpdate({ order_id: orderId, company_id }); // lock + fresh status
      if (!order || !allowedConfirmationStatuses.includes(order.order_status)) {
        throw fail("Only waiting/hold orders can be processed from confirmation", 409);
      }

      if (action === "confirm") await confirmOrder({ req, order, remarks });
      const data = {
        ...(salesOrder && { tally_sync_key: randomUUID(), tally_push_type: "order", tally_sync_status: "pending" }),
        order_status: actionConfig.nextStatus,
        remarks: buildActionRemarks({ currentRemarks: order.remarks, nextStatus: actionConfig.nextStatus, remarks }),
        modified_by: req.user.user_id,
        modified_date: toMysqlDateTime(),
        ...(action === "confirm" && { approved_by: req.user.user_id, approved_date: toMysqlDateTime() })
      };
      await CommonModel.updateMasterDetails({ table: MODULE_TABLE, data, where: { order_id: orderId, company_id } });
      if (sync) {
        if (!salesOrder) await saveInvoice(orderId, req.user, tally.companyId);
        await recordTallyStatus(type, orderId, req.user.user_id, "Pending", "", "Tally Sales " + type);
      }
    });

    let result;
    if (sync) {
      result = salesOrder ? await sendSalesOrder(orderId, req.user) : await createSalesInvoice(orderId, req.user);
    }
    const pending = sync && !result?.success;

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      data: {
        ids: orderId,
        tally_pending: pending,
        tally_request_id: result?.request_id || null,
        voucher_number: result?.voucher_number || null,
        order_status: actionConfig.nextStatus
      },
      message: pending
        ? "Order confirmed. Tally Sales " + type + " pending. " + (result?.error || "Retry from Order Booking.")
        : result?.voucher_number
          ? "Sales " + type + " created in Tally - " + result.voucher_number
          : actionConfig.message
    });
  } catch (error) {
    if (!error.httpStatus) console.error(error);
    return failureResponse(res, {
      code: error.httpStatus ? 2001 : 2008,
      httpStatus: error.httpStatus || 500,
      message: error.httpStatus ? error.message : "Unable to process this order."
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
      select: `t.*, JSON_OBJECT( 'dealer_id', d.dealer_id, 'company_id', d.company_id, 'name', d.name, 'code', d.code, 'mobile', d.mobile, 'email', d.email, 'gstin', d.gstin, 'dealer_type', d.dealer_type, 'pan_number', d.pan_number, 'credit_limit', d.credit_limit, 'credit_days', d.credit_days, 'address', d.address, 'assigned_salesman', d.assigned_salesman, 'approval_status', d.approval_status, 'user_id', d.user_id, 'status', d.status,'outstanding_amount', d.outstanding_amount ) AS dealer, u.name AS created_by_name, u.reference_module, rr.roleName, sl.name AS sales_person_name `,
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
        {
          type: "LEFT JOIN",
          table: "users",
          alias: "sl",
          key1: "sales_person",
          key2: "user_id",
          column: "name"
        },
        {
          type: "LEFT JOIN",
          table: "users",
          alias: "u",
          key1: "created_by",
          key2: "user_id",
          column: "name"
        },
        {
          type: "LEFT JOIN",
          table: "user_role_master",
          alias: "rr",
          key1Alias: "u",
          key1: "roleID",
          key2: "roleID"
        }
      ]
    });
    if (!orderDetails.length || orderDetails[0].status === "delete") {
      return failureResponse(res, { code: 2004, httpStatus: 404 });
    }
    const items = await getOrderItems(order_id);
    const credit = await buildCreditSnapshot({
      dealer: orderDetails[0].dealer,
      company_id: orderDetails[0].company_id,
      order_id: orderDetails[0].order_id,
      order_total: orderDetails[0].total_amount
    });
    const approval_reasons = await buildApprovalReasons({ credit, items, company_id: orderDetails[0].company_id });
    delete orderDetails[0].dealer;
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: { ...orderDetails[0], items, credit, approval_reasons } }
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

const fail = (message, httpStatus = 400) => Object.assign(new Error(message), { httpStatus });

const confirmOrder = async ({ req, order, remarks }) => {
  const { company_id, user_id } = req.user;
  if (!isAdminRole(req.user) && Number(order.created_by) === Number(user_id))
    throw fail("You cannot approve your own order", 403);
  const dealer = await getDealerForUpdate({ company_id, dealer_id: order.dealer_id });
  if (!dealer || dealer.status !== "active") throw fail("Dealer is not active", 409);

  const credit = await buildCreditSnapshot({
    dealer,
    company_id,
    order_id: order.order_id,
    order_total: order.total_amount
  });
  if (credit.exceeds_credit) {
    if (!canApproveCompanyOrders(req.user)) throw fail("Only admin can approve orders over the credit limit", 403);
    if (!String(remarks || "").trim()) throw fail("Note is required to approve over the credit limit", 400);
  }
  const items = await getOrderItemsForReserve(order.order_id, company_id);
  const shortages = await getStockShortages({ company_id, items });
  if (shortages.length) {
    const msg = shortages.map((s) => `${s.product_name}: available ${s.available}, ordered ${s.ordered}`).join("; ");
    throw fail(`Insufficient stock. ${msg}`, 409);
  }
  await reserveStockItems({ company_id, user_id, order_id: order.order_id, items });
  return credit;
};

export const retryTally = async (req, res) => {
  try {
    const order = await getApprovalOrder({ orderId: req.params.id, user: req.user });
    if (
      !order ||
      !getTallyConfig(req.user.company_id).enabled ||
      !["confirmed", "packed"].includes(order.order_status)
    ) {
      return failureResponse(res, { httpStatus: 409, message: "Order is not eligible for Tally sync." });
    }
    const state = await getInvoiceSyncState(order.order_id, req.user.company_id);
    if (!state && !(await getTallyInvoiceStatus(order.order_id))) {
      const result = await sendSalesOrder(order.order_id, req.user);
      if (!result.success) {
        return failureResponse(res, {
          httpStatus: 502,
          message: result.error,
          data: { request_id: result.request_id || null }
        });
      }
      return successResponse(res, {
        message: result.alreadySynced ? "Sales Order already synced." : "Sales Order sent to Tally.",
        data: { request_id: result.request_id, voucher_number: result.voucher_number }
      });
    }
    const invoice = await createSalesInvoice(order.order_id, req.user);
    if (!invoice.success) return failureResponse(res, { httpStatus: 502, message: invoice.error });
    return successResponse(res, {
      message: invoice.alreadySynced ? "Invoice already synced. No new request sent." : "Sales Invoice sent to Tally.",
      data: { voucher_number: invoice.voucher_number }
    });
  } catch (error) {
    console.error(error);
    return failureResponse(res, { httpStatus: 500, message: "Unable to retry Tally sync." });
  }
};
