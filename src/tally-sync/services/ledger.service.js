import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { companyRequest, pushRequest } from "../utils/tally.helper.js";

const list = companyRequest(api.LEDGERS);
export const getLedgers = ({ group = "Sundry Debtors", search = "", ...options } = {}) =>
  list({ ...options, group, search });

export const createLedger = pushRequest(api.CREATE_LEDGER, "ledger");
