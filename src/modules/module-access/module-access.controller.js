import { query, DB_PREFIX } from '#config/database.js';
import { sanitizeMenuPermissions } from '#shared/utils/menuAccess.js';
import { getRolePermissions } from '#shared/utils/roleAccess.js';
import { isSuperAdminRole } from '#shared/utils/role.utils.js';
import { successResponse, failureResponse } from '#shared/utils/apiResponse.js';

const fail = (res, error) =>
  failureResponse(res, {
    code: 2001,
    httpStatus: error.status || 500,
    message: error.message
  });
const invalid = (message, status = 400) => Object.assign(new Error(message), { status });
const positiveId = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;

function assertSuperAdmin (req) {
  if (!isSuperAdminRole(req.user)) throw invalid('Only Super Admin can manage role permissions', 403);
}

async function getRole (roleId) {
  if (!positiveId(roleId)) throw invalid('Role is required');
  const rows = await query(
    `SELECT roleID, roleName, slug FROM ${DB_PREFIX}user_role_master
    WHERE roleID = ? AND status = 'active' LIMIT 1`,
    [Number(roleId)]
  );
  if (!rows.length) throw invalid('Role not found', 404);
  if (isSuperAdminRole(rows[0].slug)) throw invalid('Super Admin has full access and cannot be configured', 403);
  return rows[0];
}

/*
 * Permissions belong to a role type (slug), not to an individual company.
 * The Access Control UI sends one representative role ID; reads and saves
 * resolve every active role row sharing that slug.
 */
async function selectedRole (req) {
  assertSuperAdmin(req);
  return getRole(req.params.id);
}

export async function listAccessRoles (req, res) {
  try {
    assertSuperAdmin(req);
    const rows = await query(
      `SELECT r.roleID, r.roleName, r.slug, r.company_id, c.company_name
      FROM ${DB_PREFIX}user_role_master r
      LEFT JOIN ${DB_PREFIX}company_master c ON c.company_id = r.company_id
      WHERE LOWER(r.slug) NOT IN ('super_admin', 'superadmin', 'administrator')
        AND r.status = 'active' 
      ORDER BY r.roleName ASC, r.company_id ASC, r.roleID ASC`
    );
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: rows }
    });
  } catch (error) {
    return fail(res, error);
  }
}
export async function getModulesAccess (req, res) {
  try {
    const role = await selectedRole(req);
    const permissions = await getRolePermissions(role.roleID);
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: { role_id: role.roleID, role_slug: role.slug, permissions } }
    });
  } catch (error) {
    return fail(res, error);
  }
}
export async function getMyPermissions (req, res) {
  try {
    if (req.params.id && String(req.params.id) !== String(req.user.user_id))
      throw invalid('Permission access denied', 403);
    const permissions = await getRolePermissions(req.user.roleID);
    const menus = await query('SELECT menu_id,parent_id,is_parent,status FROM ' + DB_PREFIX + 'menu_master');
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: {
          role_id: req.user.roleID,
          role_slug: req.user.role_slug,
          company_id: req.user.company_id,
          permissions: sanitizeMenuPermissions(menus, permissions)
        }
      }
    });
  } catch (error) {
    return fail(res, error);
  }
}
export async function saveModulesAccess (req, res) {
  try {
    const role = await selectedRole(req);
    if ('user_id' in req.body) throw invalid('Permissions are assigned to a role, not a user');
    if (req.body.role_id !== undefined) throw invalid('Role ID does not match');
    const raw = req.body.permissions;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Permissions must be a JSON object');
    const menus = await query('SELECT menu_id,parent_id,is_parent,status FROM ' + DB_PREFIX + 'menu_master');
    const permissions = sanitizeMenuPermissions(menus, raw);
    await query(
      `INSERT INTO ${DB_PREFIX}role_module_access (role_id,company_id,permissions,created_by,status)
      SELECT r.roleID, 0, ?, ?, 'active'
      FROM ${DB_PREFIX}user_role_master r
      WHERE r.slug = ? AND r.status = 'active' AND r.isDelete = 'N'
      ON DUPLICATE KEY UPDATE permissions=VALUES(permissions),status='active',
        modified_by=VALUES(created_by),modified_date=NOW()`,
      [JSON.stringify(permissions), req.user.user_id, role.slug]
    );
    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: 'Role permissions updated successfully',
      data: { data: { role_id: role.roleID, role_slug: role.slug, company_wide: true } }
    });
  } catch (error) {
    return fail(res, error);
  }
}
