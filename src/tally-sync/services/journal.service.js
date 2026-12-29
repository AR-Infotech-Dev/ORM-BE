import { TALLY_ENDPOINTS as api } from "../config/tally.endpoints.js";
import { pushRequest } from "../utils/tally.helper.js";

export const pushMfgJournal = pushRequest(api.MFG_JOURNAL, "mfg_journal", "mfgJournal");
