import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { tallyRequest } from "../client/tally.client.js";
import { companyRequest, requiredText } from "../utils/tally.helper.js";

export const getLedgerStatement = companyRequest(api.LEDGER_STATEMENT);
export const getLedgerStatementPdf = companyRequest(api.LEDGER_STATEMENT_PDF);
export const getStockSummary = companyRequest(api.STOCK_SUMMARY);
export const getStockItemStatement = getStockSummary;
export const getStockItemStatementPdf = companyRequest(api.STOCK_ITEM_STATEMENT_PDF);
export const getGroupSummaryPdf = companyRequest(api.GROUP_SUMMARY_PDF);
export const getMovementAnalysisPdf = companyRequest(api.MOVEMENT_PDF);
export const getOutstanding = companyRequest(api.OUTSTANDING);
export const getOutstandingPdf = companyRequest(api.OUTSTANDING_PDF);

const compare =
  (endpoint) =>
  ({ companyIds, company_ids = companyIds, ...filters } = {}) => {
    if (!Array.isArray(company_ids) || !company_ids.length) throw new TypeError("Provide companyIds for comparison");
    return tallyRequest({
      endpoint,
      method: "POST",
      payload: { ...filters, company_ids: company_ids.map((id) => requiredText(id, "companyId")) }
    });
  };

export const getItemSalesComparison = compare(api.ITEM_COMPARISON);
export const getItemSalesComparisonPdf = compare(api.ITEM_COMPARISON_PDF);
