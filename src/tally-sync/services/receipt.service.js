import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { pushRequest } from "../utils/tally.helper.js";

export const pushReceipt = pushRequest(api.RECEIPT, "receipt");
export const pushPayment = pushRequest(api.PAYMENT, "payment");
