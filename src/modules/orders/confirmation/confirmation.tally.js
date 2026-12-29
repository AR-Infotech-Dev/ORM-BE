import { dispatchStockItems, StockError } from "#modules/stock/stock.service.js";
import { withTransaction } from "#config/database.js";
import { claimInvoice, finishInvoice, getInvoiceSyncState, saveInvoice } from "../invoice/invoice.model.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { getTallyConfig } from "#tally-sync/config/tally.config.js";
import { getSalesOrderRequest, pushSalesOrder } from "#tally-sync/services/salesOrder.service.js";
import { getSalesRequest, pushSales } from "#tally-sync/services/sales.service.js";
import {
  getInvoiceLookupFailure,
  getOrderForUpdate,
  getSalesOrderLines,
  getTallyOrderStatus,
  getSalesOrderSync,
  saveSalesOrderSync,
  insertOrderHistory,
  getTallyInvoiceStatus
} from "../shared/orders.model.js";
import { getRequestID } from "#tally-sync/utils/tally.helper.js";

export const recordTallyStatus = (type = "Order", orderId, userId, status, previous = "", action = "Tally sync") =>
  insertOrderHistory([
    {
      order_id: orderId,
      field_name: `Tally Sales ${type}`,
      old_value: previous,
      new_value: status,
      action,
      changed_by: userId,
      changed_at: toMysqlDateTime()
    }
  ]);

export async function sendSalesOrder(orderId, user) {
  const { company_id, user_id } = user;
  const { enabled, companyId, salesLedger, voucherType } = getTallyConfig(company_id);
  const state = await getSalesOrderSync(orderId, company_id);
  const status = await getTallyOrderStatus(orderId);
  if (state?.tally_sync_status === "synced" || status === "Sent") {
    return {
      success: true,
      alreadySynced: true,
      request_id: state?.tally_request_id,
      voucher_number: state?.tally_voucher_no
    };
  }
  if (!state || status !== "Pending" || !enabled) return { error: "Sales Order is not pending for this company." };

  let result;
  const pending = async (error) => {
    // Only a terminal failure can start a new attempt. Timeouts reuse the same key.
    const failed = result?.status === "failed" && result.request_id;
    await saveSalesOrderSync(orderId, company_id, state.tally_sync_key, result, failed ? "failed" : "pending", error);
    return { error, request_id: result?.request_id };
  };
  try {
    const lines = await getSalesOrderLines(orderId, company_id);
    const order = lines[0];
    if (!order?.order_no || !order.dealer_name || lines.some((line) => !line.product_name))
      return pending("Check dealer and product mapping.");

    const items = lines.map((line) => ({
      ...(line.item_code?.trim() ? { item_code: line.item_code.trim() } : { stock_item: line.product_name }),
      quantity: Number(line.qty),
      unit: line.unit,
      rate: Number(line.rate),
      amount: Number(line.amount),
      sales_ledger: salesLedger
    }));
    const total = Number(order.total_amount);
    const cents = items.reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
    if (cents !== Math.round(total * 100)) return pending("Sales Order total mismatch.");

    const date = String(order.order_date).slice(0, 10);
    const salesOrder = {
      voucher_type: voucherType || "Sales Order",
      voucher_number: order.order_no,
      order_number: order.order_no,
      date,
      order_due_date: String(order.expected_delivery_date || date).slice(0, 10),
      is_invoice: false,
      party: order.code?.trim() ? { dealer_code: order.code.trim() } : { ledger_name: order.dealer_name },
      items,
      party_ledger_entry: { amount: -total },
      total_amount: total
    };
    // Existing pending orders may already be queued under their original key.
    const key = getRequestID(company_id, state.tally_sync_key || order.order_no);
    result = await pushSalesOrder({ companyId, idempotencyKey: "orm-so-" + key, salesOrder });
    if (!result?.success || result.status !== "succeeded" || !result.request_id) {
      return pending(
        String(
          result?.errors?.[0]?.message ||
            result?.error?.message ||
            result?.error ||
            result?.message ||
            "Sales Order unconfirmed."
        )
      );
    }
    const request = await getSalesOrderRequest(result.request_id);
    const tally = request?.tally_result;
    if (
      !request?.success ||
      request.request_id !== result.request_id ||
      request.transaction_type !== "sales_order" ||
      String(request.destination?.company_id) !== String(companyId) ||
      request.sales_order?.order_number !== order.order_no ||
      !matchesVoucher(request.sales_order, salesOrder)
    ) {
      return pending("Tally request does not match this Sales Order. Check the previous voucher.");
    }
    if (
      request.status !== "succeeded" ||
      !(Number(tally?.created) > 0) ||
      Number(tally.errors) ||
      Number(tally.exceptions) ||
      Number(tally.cancelled)
    ) {
      return pending(tally?.lineErrors?.[0]?.message || request.error || "Tally did not confirm Sales Order creation.");
    }
    result.voucher_number = tally.voucher_number || result.voucher_number;
    await withTransaction(async () => {
      const saved = await saveSalesOrderSync(orderId, company_id, state.tally_sync_key, result, "synced", null);
      if (saved) await recordTallyStatus("Order", orderId, user_id, "Sent", "Pending");
    });
    return { success: true, request_id: result.request_id, voucher_number: result.voucher_number };
  } catch (error) {
    console.error("Tally Sales Order pending", orderId, error.message);
    return pending("Could not verify Tally Sales Order. Retry using the same request.");
  }
}

function matchesVoucher(sales, invoice) {
  const party = invoice.party.dealer_code ? "dealer_code" : "ledger_name";
  return (
    sales?.voucher_number === invoice.voucher_number &&
    sales.party?.[party] === invoice.party[party] &&
    Number(sales.total_amount) === invoice.total_amount &&
    sales.items?.length === invoice.items.length &&
    invoice.items.every((item, index) => {
      const line = sales.items[index];
      return (
        (item.item_code ? line.item_code === item.item_code : line.stock_item === item.stock_item) &&
        Number(line.quantity) === item.quantity &&
        Number(line.rate) === item.rate &&
        Number(line.amount) === item.amount
      );
    })
  );
}

export async function createSalesInvoice(orderId, user) {
  let invoice;
  let result;
  const pending = async (message) => {
    const status = !result?.success && result?.status === "failed" ? "failed" : "pending";
    await finishInvoice(invoice, user.company_id, status, result, message);
    return { error: message };
  };
  try {
    const { company_id, user_id } = user;
    const { enabled, companyId, salesLedger, voucherType } = getTallyConfig(company_id);
    if (!enabled) return { error: "Tally sync is disabled." };
    const state = await getInvoiceSyncState(orderId, company_id);
    if (state?.tally_sync_status === "synced") {
      return { success: true, alreadySynced: true, voucher_number: state.tally_voucher_no };
    }
    if (state?.tally_synced_at || (!state && (await getTallyInvoiceStatus(orderId)) !== "Pending")) {
      return {
        error: "Invoice sync history conflicts with its status. Verify the previous Tally voucher before retrying."
      };
    }

    invoice = await withTransaction(async () => {
      const current = await getOrderForUpdate({ order_id: orderId, company_id });
      if (!current || !["confirmed", "packed"].includes(current.order_status)) return null;
      const id = await saveInvoice(orderId, user, companyId);
      return claimInvoice(id, company_id, companyId);
    });
    if (!invoice) return { error: "Invoice already processed, syncing or linked to another Tally company." };

    const lines = await getSalesOrderLines(orderId, company_id);
    const order = lines[0];
    if (!order?.order_no || !order.dealer_name || lines.some((line) => !line.product_name)) {
      return await pending("Check the order, dealer and product mapping.");
    }

    const items = lines.map((line) => ({
      ...(String(line.item_code ?? "").trim()
        ? { item_code: String(line.item_code ?? "").trim() }
        : { stock_item: line.product_name }),
      quantity: Number(line.qty),
      unit: line.unit,
      rate: Number(line.rate),
      amount: Number(line.amount),
      sales_ledger: salesLedger,
      batch: {
        name: "Primary Batch",
        godown: "Main Location"
      }
    }));
    const total = Number(order.total_amount);
    const cents = items.reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
    if (cents !== Math.round(total * 100)) return await pending("Invoice item amounts do not match the order total.");

    const date = String(order.order_date).slice(0, 10);

    const salesInvoice = {
      voucher_type: voucherType || "Sales",
      voucher_mode: "Item Invoice",
      voucher_number: invoice.invoice_no,
      date,
      is_invoice: true,
      party: order.code?.trim() ? { dealer_code: order.code.trim() } : { ledger_name: order.dealer_name },
      items,
      party_ledger_entry: { amount: -total },
      total_amount: total
    };
    // Keep the original key for retries of invoices created before the migration.
    const key = getRequestID(company_id, invoice.tally_sync_key || order.order_no);

    const attempt = invoice.tally_attempt || (await getInvoiceLookupFailure(orderId));
    const suffix = attempt ? "-" + attempt : "";
    result = await pushSales({
      companyId,
      idempotencyKey: "orm-invoice-" + key + suffix,
      sales: salesInvoice
    });
    if (result?.success && result.status === "succeeded") {
      if (!result.request_id) return await pending("Missing Tally request ID.");
      const request = await getSalesRequest(result.request_id);
      if (
        !request?.success ||
        request.request_id !== result.request_id ||
        String(request.destination?.company_id) !== String(companyId) ||
        !matchesVoucher(request.sales_order, salesInvoice)
      ) {
        return await pending("Tally request does not match this invoice. Review before retrying.");
      }
      result = {
        ...request,
        voucher_number: request.tally_result?.voucher_number || request.voucher_number || result.voucher_number
      };
    }
    const tally = result?.tally_result;
    if (
      !result?.success ||
      result.status !== "succeeded" ||
      !(Number(tally?.created) > 0) ||
      Number(tally.errors) > 0 ||
      Number(tally.exceptions) > 0 ||
      Number(tally.cancelled) > 0
    ) {
      const reason =
        tally?.lineErrors?.[0]?.message ||
        result?.errors?.[0]?.message ||
        result?.error?.message ||
        result?.error ||
        result?.message ||
        "Invoice not confirmed.";
      const error = result?.request_id ? reason + " (Request " + result.request_id + ")" : reason;
      console.error("Tally Sales Invoice pending", orderId, error);
      return await pending(String(error));
    }

    await withTransaction(async () => {
      const current = await getOrderForUpdate({ order_id: orderId, company_id });
      if (!current) throw new Error("Order unavailable");
      await finishInvoice(invoice, company_id, "synced", result);
      await dispatchStockItems({ company_id, user_id, order_id: orderId, invoice_id: invoice.invoice_id });
      await recordTallyStatus("Invoice", orderId, user_id, "Created", "Pending", "Tally Sales Invoice");
      if (result.voucher_number) await recordTallyStatus("Invoice Number", orderId, user_id, result.voucher_number);
      if (result.request_id) await recordTallyStatus("Invoice Request", orderId, user_id, result.request_id);
    });
    return { success: true, voucher_number: result.voucher_number || null };
  } catch (error) {
    console.error("Tally Sales Invoice pending", orderId, error.message);
    const message =
      error instanceof StockError || String(error.code).startsWith("TALLY_")
        ? error.message
        : "Check the invoice sync log before retrying.";
    if (invoice) {
      try {
        await pending(message);
      } catch (saveError) {
        console.error("Invoice status update failed", orderId, saveError.message);
      }
    }
    return { error: message };
  }
}
