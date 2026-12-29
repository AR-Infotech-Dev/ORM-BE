import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { tallyRequest } from "../client/tally.client.js";
import { pushRequest, requiredText } from "../utils/tally.helper.js";

export const pushSalesOrder = pushRequest(api.SALES_ORDER, "sales_order", "salesOrder");
export const pushSalesInvoice = pushRequest(api.SALES, "sales_order", "salesOrder");

export const getSalesOrderRequest = (requestId) =>
  tallyRequest({ endpoint: api.SALES_ORDER_STATUS(requiredText(requestId, "requestId")) });

export const getSalesOrder = ({ company, ledgerName, voucherNo } = {}) =>
  tallyRequest({
    endpoint: api.SALES_ORDER_LOOKUP,
    params: {
      company: requiredText(company, "company"),
      ledger_name: requiredText(ledgerName, "ledgerName"),
      voucher_no: requiredText(voucherNo, "voucherNo")
    }
  });
export const getSalesInvoice = ({ company, ledgerName, voucherNo } = {}) =>
  tallyRequest({
    endpoint: api.SALES,
    params: {
      company: requiredText(company, "company"),
      ledger_name: requiredText(ledgerName, "ledgerName"),
      voucher_no: requiredText(voucherNo, "voucherNo")
    }
  });
