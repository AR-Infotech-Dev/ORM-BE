import { query, DB_PREFIX } from "#config/database.js";
import { pickActionPermissions } from "./menuAccess.js";

export async function getCurrentAccessUser(user_id) {
  const rows = await query(
    `SELECT u.user_id, u.roleID, u.company_id, u.default_company, r.slug AS role_slug
    FROM ${DB_PREFIX}users u JOIN ${DB_PREFIX}user_role_master r ON r.roleID = u.roleID
    WHERE u.user_id = ? AND u.status = 'active' AND r.status = 'active'
    LIMIT 1`,
    [user_id]
  );
  return rows[0] || null;
}

export async function getRolePermissions(roleID) {
  if (!roleID) return {};
  const rows = await query(
    `SELECT a.permissions FROM ${DB_PREFIX}role_module_access a
    JOIN ${DB_PREFIX}user_role_master selected_role ON selected_role.roleID = ?
    JOIN ${DB_PREFIX}user_role_master access_role
      ON access_role.roleID = a.role_id AND access_role.slug = selected_role.slug
    WHERE a.status = 'active' AND selected_role.status = 'active'
      AND selected_role.isDelete = 'N'
      AND access_role.status = 'active' AND access_role.isDelete = 'N'
    ORDER BY (a.company_id = 0) DESC, COALESCE(a.modified_date, a.created_date) DESC, a.access_id DESC
    LIMIT 1`,
    [roleID]
  );
  return pickActionPermissions(rows[0]?.permissions);
}
