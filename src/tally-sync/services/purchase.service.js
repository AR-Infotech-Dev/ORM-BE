import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { pushRequest } from "../utils/tally.helper.js";

export const pushPurchase = pushRequest(api.PURCHASE, "purchase");
export const pushPurchaseOrder = pushRequest(api.PURCHASE_ORDER, "purchase_order", "purchaseOrder");
