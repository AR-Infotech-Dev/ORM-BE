import * as DealerModel from "./dealer.model.js";
import { withTransaction } from "#config/database.js";
import { getGroups, getTallyConfig } from "#tally-sync/index.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";

const root = "Sundry Debtors";

export function debtorGroups(rows) {
  const children = new Map();
  for (const row of rows) {
    const parent = row.parent?.trim();
    const name = row.name?.trim();
    if (!name || !parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(name);
  }
  const groups = [];
  const seen = new Set([root]);
  function visit(parent, path) {
    for (const name of (children.get(parent) || []).sort()) {
      if (seen.has(name)) throw new Error("Duplicate or circular Tally group");
      seen.add(name);
      groups.push({ name, parent, path });
      visit(name, [...path, name]);
    }
  }
  visit(root, []);
  return groups;
}

export async function syncGroups(req, res) {
  const { company_id, user_id } = req.user;
  const { enabled, companyId } = getTallyConfig(company_id);
  const fail = (httpStatus, message) => failureResponse(res, { httpStatus, message });
  if (!enabled) return fail(403, "Enable Tally sync in Company Master first.");
  try {
    const result = await getGroups();
    const rows = result?.data ?? result?.groups;
    if (!result?.success || !Array.isArray(rows)) return fail(502, result?.message || "Unable to read Tally groups.");
    const groups = debtorGroups(rows);
    const { selected, source } = req.body;
    if (selected === undefined) return successResponse(res, { data: { data: groups, source: companyId } });
    if (!Array.isArray(selected) || !selected.length) return fail(400, "Select groups to sync.");
    const names = new Set(selected.map((row) => row.name));
    const chosen = groups.filter((group) => names.has(group.name));
    if (
      source !== companyId ||
      chosen.length !== selected.length ||
      chosen.some(
        (group) =>
          !selected.some((row) => row.name === group.name && row.parent === group.parent) ||
          group.path.some((parent) => !names.has(parent))
      )
    ) {
      return fail(409, "Group hierarchy changed. Refresh the preview and try again.");
    }
    const syncedAt = toMysqlDateTime();
    await withTransaction(async () => {
      const ids = new Map([[root, null]]);
      for (const { name, parent } of chosen) {
        const saved = await DealerModel.saveTallyGroup({
          company_id,
          companyId,
          name,
          parentId: ids.get(parent),
          syncedAt,
          user_id
        });
        ids.set(name, saved.insertId);
      }
    });
    return successResponse(res, { message: "Synced " + chosen.length + " groups from Tally." });
  } catch (error) {
    console.error("Tally group sync", error.message);
    return fail(
      500,
      error.code === "ER_NO_SUCH_TABLE"
        ? "Run the Tally groups migration first."
        : "Unable to sync groups. Check the Tally connection and group hierarchy."
    );
  }
}
