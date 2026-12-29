import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { tallyRequest } from "../client/tally.client.js";
import { companyRequest } from "../utils/tally.helper.js";

export const getHealth = () => tallyRequest({ endpoint: api.HEALTH });
export const getCompanies = () => tallyRequest({ endpoint: api.COMPANIES });

export const getGroups = companyRequest(api.GROUPS);
export const getGodowns = companyRequest(api.GODOWNS);
export const getVoucherTypes = companyRequest(api.VOUCHER_TYPES);
