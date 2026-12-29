import * as DealerModel from "./dealer.model.js";
import { createHash } from "node:crypto";
import { withTransaction } from "#config/database.js";
import { getLedgers, getTallyConfig } from "#tally-sync/index.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";

const text = (value) => String(value ?? "").trim();
const key = (value) => text(value).toLowerCase().replace(/\s+/g, " ");

const flag = (value) => (value == null ? null : value ? "y" : "n");

function dealerFields(ledger, group) {
  const phone = text(ledger.mobile || ledger.phone)
    .replace(/[\s()-]/g, "")
    .replace(/^(?:\+?91|0)(?=\d{10}$)/, "");
  const lines = [ledger.address].flat().map(text).filter(Boolean);
  const days = text(ledger.credit_period_days);
  return {
    name: text(ledger.name),
    code: text(ledger.dealer_code),
    mobile: /^[6-9]\d{9}$/.test(phone) ? phone : null,
    email: text(ledger.email) || null,
    address: lines.join(", ") || null,
    gstin: text(ledger.gstin) || null,
    pan_number: text(ledger.pan_number || ledger.pan) || null,
    credit_days: /^\d+$/.test(days) && Number(days) <= 4294967295 ? Number(days) : null,
    credit_limit: /^\d{1,12}(?:\.\d{1,2})?$/.test(text(ledger.credit_limit))
      ? Number(ledger.credit_limit).toFixed(2)
      : null,
    tally_group_id: group.group_id,
    mailing_name: text(ledger.mailing_name) || null,
    country: text(ledger.country) || null,
    state: text(ledger.state) || null,
    city: text(ledger.city) || null,
    pincode: text(ledger.pincode) || null,
    phone: text(ledger.phone) || null,
    bill_wise: flag(ledger.bill_wise),
    check_credit_days: flag(ledger.check_credit_days),
    tally_guid: text(ledger.guid) || null,
    tally_master_id: text(ledger.master_id) || null,
    contact_person: text(ledger.contact_person) || null,
    assigned_salesman: group.user_id || null
  };
}

export function dealerPreview(ledgers, groups, existing, source, creditOnly = false) {
  const byGroup = new Map(groups.map((g) => [key(g.group_name), g]));
  const byName = new Map(existing.map((d) => [key(d.name), d]));
  const byCode = new Map(existing.filter((d) => d.code).map((d) => [key(d.code), d]));
  const limits = {
    name: 255,
    email: 150,
    address: 16383,
    mailing_name: 255,
    country: 100,
    state: 100,
    city: 100,
    pincode: 15,
    phone: 100,
    tally_guid: 150,
    tally_master_id: 64,
    contact_person: 255
  };
  const rows = [];
  const counts = new Map();
  for (const ledger of ledgers) {
    const group = byGroup.get(key(ledger.group || ledger.parent));
    if (!group) continue;
    const data = dealerFields(ledger, group);
    const keys = ["name:" + key(data.name), "code:" + key(data.code)];
    for (const id of keys) counts.set(id, (counts.get(id) || 0) + 1);
    rows.push({ data, keys, group, days: text(ledger.credit_period_days) });
  }
  return rows
    .map(({ data, keys, group, days }) => {
      const name = byName.get(key(data.name));
      const code = byCode.get(key(data.code));
      if (name?.visible === 0 || code?.visible === 0) return null;
      if (creditOnly && !name && !code) return null;
      let issue = "";
      let current = null;
      if (!data.name || !data.code) issue = "Missing name or dealer code";
      else if (keys.some((id) => counts.get(id) > 1)) issue = "Duplicate name or code in Tally";
      else if (creditOnly) {
        if (
          !name ||
          name !== code ||
          code.synced_to_tally !== "y" ||
          existing.some((d) => d !== code && (key(d.code) === key(data.code) || key(d.name) === key(data.name)))
        ) {
          issue = "No unique synced dealer";
        } else {
          current = Number(code.credit_limit).toFixed(2);
          if (code.tally_guid && code.tally_guid !== data.tally_guid) issue = "Ledger GUID mismatch";
          else if (data.credit_limit === null) issue = "Missing or invalid limit";
          else if (current === data.credit_limit) issue = "Unchanged";
        }
      } else if (name || code) issue = name && name === code ? "Existing" : "Name or code conflict";
      else if (Object.entries(data).some(([k, v]) => text(v).length > (limits[k] || 45)))
        issue = "Field exceeds database limit";
      else if (data.credit_limit === null) issue = "Missing or invalid limit";
      const notes = [];
      if (!data.mobile) notes.push("Add mobile before approval");
      if (days && data.credit_days === null) notes.push(days + " days unsupported, left blank");
      const id = createHash("sha256")
        .update(JSON.stringify([source, group.group_id, data, days, creditOnly, code?.dealer_id, current]))
        .digest("hex");
      return {
        id,
        data,
        group: group.group_name,
        salesman: group.salesman,
        issue,
        notes: creditOnly ? [] : notes,
        current,
        dealerId: code?.dealer_id
      };
    })
    .filter(Boolean);
}

export const importDealers = (req, res) => processDealers(req, res, false);
export const syncCreditLimits = (req, res) => processDealers(req, res, true);

async function processDealers(req, res, creditOnly) {
  const { company_id, user_id } = req.user;
  const { enabled, companyId } = getTallyConfig(company_id);
  const { selected } = req.body;
  const fail = (httpStatus, message) => failureResponse(res, { httpStatus, message });
  if (!enabled) return fail(403, "Enable Tally sync in Company Master first.");
  if (
    selected !== undefined &&
    (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length)
  )
    return fail(400, "Select dealers to import.");
  try {
    // An empty filter includes ledgers nested under the synced debtor groups.
    const result = await getLedgers({ group: "" });
    if (!result?.success || !Array.isArray(result.data)) return fail(502, "Unable to read Tally ledgers.");
    const columns = await DealerModel.getDealerColumns();
    const preview = async (lock = false) => {
      const groups = await DealerModel.getTallyGroups({ company_id, companyId, lock });
      if (!groups.length) return null;
      const existing = await DealerModel.getExistingDealers({ user: req.user, columns, lock });
      return dealerPreview(result.data, groups, existing, companyId, creditOnly);
    };
    if (!selected) {
      const rows = await preview();
      if (!rows) return fail(409, "Sync debtor groups first.");
      return successResponse(res, { data: { data: rows, source: companyId } });
    }
    const imported = await withTransaction(async () => {
      const rows = await preview(true);
      const ids = new Set(selected);
      const chosen = rows?.filter((row) => !row.issue && ids.has(row.id));
      if (chosen?.length !== ids.size) return 0;
      for (const { data, dealerId } of chosen) {
        if (creditOnly) {
          await DealerModel.updateCreditLimit({ company_id, dealerId, creditLimit: data.credit_limit, user_id });
          continue;
        }
        await DealerModel.insertTallyDealer({ company_id, user_id, data, columns });
      }
      return chosen.length;
    });
    if (!imported) return fail(409, "Dealer data or assignments changed. Refresh and select again.");
    return successResponse(res, {
      message: imported + (creditOnly ? " credit limits updated." : " dealers added to Requests.")
    });
  } catch (error) {
    console.error("Dealer import", error.code || error.name);
    return fail(error.sqlState ? 500 : 502, "Dealer import failed. Refresh the preview and try again.");
  }
}
