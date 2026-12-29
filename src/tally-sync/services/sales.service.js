import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { tallyRequest } from "../client/tally.client.js";
import { pushRequest, requiredText } from "../utils/tally.helper.js";

export const pushSales = pushRequest(api.SALES, "sales");

export const getSalesRequest = (requestId) =>
  tallyRequest({ endpoint: api.SALES_REQUEST(requiredText(requestId, "requestId")) });

export const getSalesPdf = ({ company, voucherNumber } = {}) =>
  tallyRequest({
    endpoint: api.SALES_PDF,
    params: { company: requiredText(company, "company"), voucher_number: requiredText(voucherNumber, "voucherNumber") }
  });

export function retrySalesPdf(requestId) {
  const id = requiredText(requestId, "requestId");
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new TypeError("Invalid Tally requestId");
  return tallyRequest({ endpoint: api.RETRY_SALES_PDF(id), params: { retry: true } });
}

export const getSalesInvoices = (payload) => tallyRequest({ endpoint: api.SALES_INVOICES, method: "POST", payload });
