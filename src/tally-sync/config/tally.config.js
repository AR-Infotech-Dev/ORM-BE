import { AsyncLocalStorage } from "node:async_hooks";
import { getSpecificDetails } from "#shared/models/common.model.js";
import { TallyError } from "../utils/tally.error.js";

const settings = new AsyncLocalStorage();
const disabled = Object.freeze({ enabled: false });
const allowedHosts = ["https://sync.flowups.in", "http://localhost:3000", "http://127.0.0.1:3000"];

export function validTallyHost(host) {
  try {
    const url = new URL(host);
    return (
      /^https?:\/\//i.test(host) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/" &&
      allowedHosts.includes(url.origin)
    );
  } catch {
    return false;
  }
}

export function getTallyConfig(companyId) {
  const config = settings.getStore();
  if (!config || (companyId !== undefined && Number(companyId) !== config.ormCompanyId)) return disabled;
  return config;
}

export async function loadTallySettings(req, res, next) {
  try {
    const id = Number(req.user?.company_id);
    const company =
      id &&
      (await getSpecificDetails(
        "company_master",
        "is_tally_sync, tally_sync_on_approval, tally_sync_voucher_type,tally_sync_host, tally_sync_client_id, tally_sync_apikey, tally_sync_company_id, tally_sync_orm_company_id, tally_sync_api_path",
        { company_id: id, status: "active" }
      ));
    if (!id || Number(company?.is_tally_sync) !== 1 || Number(company.tally_sync_orm_company_id) !== id) {
      return settings.run(disabled, next);
    }

    const config = {
      enabled: true,
      ormCompanyId: id,
      companyId: company.tally_sync_company_id?.trim(),
      onApproval: company.tally_sync_on_approval,
      voucherType: company.tally_sync_voucher_type,
      host: company.tally_sync_host?.trim(),
      apiPath: company.tally_sync_api_path?.trim().replace(/^\/+|\/+$/g, ""),
      clientId: company.tally_sync_client_id?.trim(),
      apiKey: company.tally_sync_apikey?.trim(),
      salesLedger: "Sales",
      timeout: 30000
    };
    if (
      !validTallyHost(config.host) ||
      !config.companyId ||
      !config.clientId ||
      !config.apiKey ||
      !config.apiPath ||
      !["invoice", "order"].includes(config.onApproval) ||
      !config.voucherType
    ) {
      throw new TallyError("Check Tally settings in Company Master.", { code: "TALLY_CONFIG", status: 400 });
    }
    config.host = new URL(config.host).origin;
    return settings.run(Object.freeze(config), next);
  } catch (error) {
    return next(error);
  }
}
