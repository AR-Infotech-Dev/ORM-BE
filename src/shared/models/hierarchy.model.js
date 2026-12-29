import { query, DB_PREFIX } from "#config/database.js";
import { isAdminRole, isSuperAdminRole, getRoleSlug } from "#shared/utils/role.utils.js";

export async function getHierarchyUserIds(userId, companyId) {
  if (!userId || !companyId) return [];
  const rows = await query(
    `WITH RECURSIVE team AS (
       SELECT user_id FROM ${DB_PREFIX}users WHERE user_id = ? AND company_id = ?
       UNION DISTINCT
       SELECT child.user_id FROM ${DB_PREFIX}users child
       JOIN team parent ON child.reporting_to = CAST(parent.user_id AS CHAR)
       WHERE child.company_id = ? AND child.status = 'active'
     ) SELECT user_id FROM team`,
    [userId, companyId, companyId]
  );
  return rows.map((row) => row.user_id);
}

export async function applyDealerScope(user, where, values, tab = "all") {
  if (!user?.company_id || !user.user_id) {
    where.push("1 = 0");
    return;
  }
  where.push("t.company_id = ?");
  values.push(user.company_id);
  if (["dealer", "dealer_user"].includes(getRoleSlug(user))) {
    where.push("t.dealer_id = ?");
    values.push(user.reference_id || null);
    return;
  }
  if (tab === "assigned") {
    where.push("t.assigned_salesman = ?");
    values.push(user.user_id);
    return;
  }
  if (isAdminRole(user) || isSuperAdminRole(user)) return;

  const ids = await getHierarchyUserIds(user.user_id, user.company_id);
  console.log("ids : ", ids);
  where.push(ids.length ? `t.assigned_salesman IN (${ids.map(() => "?").join(",")})` : "1 = 0");
  values.push(...ids);
}

export async function canAccessDealers(user, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !/^[1-9]\d*$/.test(String(id)))) return false;
  const where = [`t.dealer_id IN (${ids.map(() => "?").join(",")})`];
  const values = [...ids];
  await applyDealerScope(user, where, values);
  const rows = await query(
    `SELECT DISTINCT t.dealer_id FROM ${DB_PREFIX}dealers t WHERE ${where.join(" AND ")}`,
    values
  );
  return rows.length === new Set(ids.map(String)).size;
}
