import { DB_PREFIX, query } from "#config/database.js";

export const groupOptions = async function (companyId, roleID, lock = false) {
  const [company] = await query(
    `SELECT c.tally_sync_company_id, r.slug
     FROM ${DB_PREFIX}company_master c
     JOIN ${DB_PREFIX}user_role_master r ON r.roleID = ?
     WHERE c.company_id = ? AND c.status = 'active' AND c.is_tally_sync = 1
       AND c.tally_sync_orm_company_id = c.company_id`,
    [roleID, companyId]
  );
  if (!company || company.slug === "dealer") return null;

  return query(
    `SELECT g.group_id, g.group_name, g.parent_group_id, g.assigned_user_id, u.name AS assigned_name
     FROM ${DB_PREFIX}tally_groups g
     LEFT JOIN ${DB_PREFIX}users u ON u.user_id = g.assigned_user_id AND u.company_id = g.company_id
     WHERE g.company_id = ? AND g.tally_company_id = ?
     ORDER BY g.group_id ${lock ? "FOR UPDATE OF g" : ""}`,
    [companyId, company.tally_sync_company_id]
  );
};

export async function managerOptions(companyId, userId) {
  const rows = await query(
    `SELECT u.user_id, u.name, u.reporting_to, u.status, r.slug, u.reference_module
     FROM ${DB_PREFIX}users u
     JOIN ${DB_PREFIX}user_role_master r ON r.roleID = u.roleID
     WHERE u.company_id = ? ORDER BY u.name`,
    [companyId]
  );
  const excluded = new Set();
  if (Number(userId)) {
    const children = new Map();
    for (const row of rows) {
      const parent = Number(row.reporting_to);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(row.user_id);
    }
    excluded.add(Number(userId));
    for (const id of excluded) {
      for (const child of children.get(id) || []) excluded.add(child);
    }
  }
  return rows
    .filter(
      (row) =>
        row.status === "active" &&
        row.slug !== "dealer" &&
        row.reference_module !== "dealer" &&
        !excluded.has(row.user_id)
    )
    .map(({ user_id, name }) => ({ user_id, name }));
}
