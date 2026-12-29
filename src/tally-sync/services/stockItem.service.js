import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { companyRequest } from "../utils/tally.helper.js";

export const getStockItems = companyRequest(api.STOCK_ITEMS);
