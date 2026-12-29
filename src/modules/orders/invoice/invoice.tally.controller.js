import { createHash } from "node:crypto";
import { withTransaction } from "#config/database.js";
import { getTallyConfig } from "#tally-sync/config/tally.config.js";
import { getSalesInvoices } from "#tally-sync/services/sales.service.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { dispatchStockItems } from "#modules/stock/stock.service.js";
import { canApproveCompanyOrders } from "../shared/orders.helper.js";
import { insertOrderHistory } from "../shared/orders.model.js";
import { getImportData, saveInvoice, markOrderInvoiced } from "./invoice.model.js";

const text = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase();
const validDate = (date) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) &&
  new Date(date).toISOString().startsWith(date);
const normalizeInvoice = (invoice) => ({
  ...invoice,
  master_id: invoice.master_id ?? invoice.id ?? "",
  invoice_no: invoice.invoice_no ?? invoice.voucher_number ?? "",
  reference: invoice.reference ?? invoice.order_number ?? invoice.order_no ?? "",
  date: String(invoice.date ?? invoice.invoice_date ?? "").slice(0, 10),
  amount: invoice.amount ?? invoice.total_amount,
  party_ledger: invoice.party_ledger ?? invoice.dealer_name ?? invoice.party?.ledger_name ?? "",
  items: Array.isArray(invoice.items) ? invoice.items : []
});
const parseQuantity = (value, fallbackUnit = "") => {
  const match = text(value).match(/^([\d.]+)\s*(.*)$/);
  return match ? { qty: Number(match[1]), unit: match[2] || fallbackUnit } : null;
};

const matchesItem = (line, item, quantity) => {
  const rate = text(item.rate).split("/");
  const productMatches =
    [line.product_name, line.item_name].map(text).includes(text(item.stock_item)) ||
    (item.item_code && text(item.item_code) === text(line.item_code));
  const expectedAmount = (Number(line.amount) * quantity.qty) / (Number(line.qty) || 1);
  return (
    (!item.direction || text(item.direction) === "outward") &&
    productMatches &&
    text(quantity.unit) === text(line.unit) &&
    Number(rate[0]) === Number(line.rate) &&
    (!rate[1] || text(rate[1]) === text(line.unit)) &&
    Math.abs(Number(item.amount) - expectedAmount) < 0.01
  );
};

function buildAllocations(invoice, lines, planned = new Map()) {
  const remaining = new Map(
    lines.map((line) => [
      line.item_id,
      Number(line.qty) - Number(line.invoiced_qty || 0) - Number(planned.get(line.item_id) || 0)
    ])
  );
  const allocations = [];
  for (const item of invoice.items || []) {
    const quantity = parseQuantity(item.quantity, item.unit);
    if (!quantity || !Number.isFinite(quantity.qty) || quantity.qty <= 0) return [];
    const line = lines.find(
      (candidate) => Number(remaining.get(candidate.item_id)) >= quantity.qty && matchesItem(candidate, item, quantity)
    );
    if (!line) return [];
    remaining.set(line.item_id, Number(remaining.get(line.item_id)) - quantity.qty);
    allocations.push({ item_id: line.item_id, qty: quantity.qty, amount: Number(item.amount) });
  }
  return allocations;
}

function reviewInvoice(invoice, lines, planned = new Map()) {
  const order = lines[0];
  if (
    !invoice.master_id ||
    !invoice.invoice_no ||
    !validDate(invoice.date) ||
    invoice.cancelled ||
    invoice.is_cancelled
  )
    return { reason: "Invalid or cancelled voucher", allocations: [] };
  if (!order || lines.some((l) => l.order_id !== order.order_id))
    return { reason: "Order reference not matched", allocations: [] };
  if (
    order.tally_push_type !== "order" ||
    order.tally_sync_status !== "synced" ||
    !["confirmed", "packed"].includes(order.order_status)
  )
    return { reason: "Sales order not synced", allocations: [] };
  if (text(order.dealer) !== text(invoice.party_ledger)) return { reason: "Dealer mismatch", allocations: [] };
  if (
    !invoice.items?.length ||
    Math.abs(invoice.items.reduce((sum, item) => sum + Number(item.amount || 0), 0) - Number(invoice.amount)) >= 0.01
  )
    return { reason: "Invoice item total mismatch", allocations: [] };
  const allocations = buildAllocations(invoice, lines, planned);
  if (!allocations.length || allocations.length !== invoice.items.length)
    return { reason: "Check product, unit, quantity and price", allocations: [] };
  if (
    allocations.some((allocation) => {
      const line = lines.find((item) => item.item_id === allocation.item_id);
      return line.track_stock === "yes" && Number(line.reserved_qty) < allocation.qty;
    })
  )
    return { reason: "Check reservation", allocations: [] };
  return { reason: "", allocations };
}

export async function syncInvoices(req, res) {
  const { company_id, user_id } = req.user;
  const { from_date, to_date, selected } = req.body || {};
  const { enabled, companyId } = getTallyConfig(company_id);
  const fail = (message, httpStatus = 400) => failureResponse(res, { message, httpStatus });
  if (!canApproveCompanyOrders(req.user)) return fail("Company approval access required.", 403);
  if (!enabled) return fail("Tally sync is disabled.");
  if (!validDate(from_date) || !validDate(to_date) || from_date > to_date) return fail("Check the date range.");
  if (selected !== undefined && (!Array.isArray(selected) || !selected.length)) return fail("Select invoices.");
  try {
    const response = await getSalesInvoices({ company_id: companyId, from_date, to_date });
    if (
      !response?.success ||
      String(response.company_id) !== String(companyId) ||
      response.sync_status !== "ready" ||
      !Array.isArray(response.invoices)
    )
      return fail(response?.message || "Tally invoices unavailable.", 502);

    const invoices = response.invoices.map(normalizeInvoice);
    const result = await withTransaction(async () => {
      const { lines, existing } = invoices.length
        ? await getImportData(company_id, companyId, invoices, Boolean(selected))
        : { lines: [], existing: [] };
      const planned = new Map();
      const rows = invoices.map((invoice) => {
        const { master_id, invoice_no, reference, date, amount, party_ledger } = invoice;
        const items = lines.filter((l) => text(l.order_no) === text(reference));
        const found = existing.find(
          (i) =>
            i.invoice_no === invoice_no ||
            i.tally_voucher_no === invoice_no ||
            (master_id && i.tally_master_id === String(master_id))
        );
        const review = reviewInvoice(invoice, items, planned);
        let reason = review.reason;
        let status = reason ? "Review" : "New";
        let allocations = review.allocations;
        if (found) {
          const same =
            Number(found.total_amount) === Number(amount) &&
            text(found.dealer_name) === text(party_ledger) &&
            found.tally_sync_status === "synced" &&
            [found.invoice_no, found.tally_voucher_no].includes(invoice_no) &&
            (!found.tally_master_id || found.tally_master_id === String(master_id));
          status = same ? "Existing" : "Review";
          reason = same ? "" : "Existing voucher differs";
          allocations = [];
        } else if (
          invoices.some(
            (i) => i !== invoice && (String(i.master_id) === String(master_id) || i.invoice_no === invoice_no)
          )
        ) {
          status = "Review";
          reason = "Duplicate voucher in Tally response";
        }
        if (status === "New") {
          for (const allocation of allocations) {
            planned.set(allocation.item_id, Number(planned.get(allocation.item_id) || 0) + Number(allocation.qty));
          }
        }
        const key = createHash("sha256")
          .update(JSON.stringify([companyId, invoice, items]))
          .digest("hex");
        return {
          key,
          invoice_no,
          reference,
          date,
          amount,
          party_ledger,
          status,
          reason,
          allocations,
          order_id: items[0]?.order_id
        };
      });
      if (!selected) return { data: rows, last_synced_at: response.last_synced_at };
      const chosen = rows.filter((row) => row.status === "New" && selected.includes(row.key));
      if (chosen.length !== selected.length) return null;
      for (const row of chosen) {
        const source = invoices.find((i) => i.invoice_no === row.invoice_no);
        const invoice_id = await saveInvoice(row.order_id, req.user, companyId, source, row.allocations);
        await dispatchStockItems({ company_id, user_id, order_id: row.order_id, invoice_id });
        await markOrderInvoiced(company_id, row.order_id, row.allocations);
        await insertOrderHistory([
          {
            order_id: row.order_id,
            field_name: "Invoice",
            old_value: "",
            new_value: row.invoice_no,
            action: "Imported from Tally",
            changed_by: user_id,
            changed_at: toMysqlDateTime()
          }
        ]);
      }
      return { imported: chosen.length };
    });
    if (!result) return fail("Invoice or stock changed. Refresh the preview.", 409);
    return successResponse(res, { data: result });
  } catch (error) {
    console.error("Invoice import", error.message);
    return fail(error.httpStatus ? error.message : "Unable to sync invoices.", error.httpStatus || 500);
  }
}
