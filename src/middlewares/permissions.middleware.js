import { getRolePermissions } from "#shared/utils/roleAccess.js";
import { hasMenuAccess } from "#shared/utils/menuAccess.js";
import { getMasterDetails } from "#shared/models/common.model.js";
import { failureResponse } from "#shared/utils/apiResponse.js";
import { isSuperAdminRole } from "#shared/utils/role.utils.js";

const normalize = (value) =>
  String(value || "")
    .trim()
    .replace(/^\/+|\/+$/g, "");

export const requirePermission = (moduleKey, action, { matchAnyLink = false } = {}) => {
  const keys = [moduleKey].flat().map(normalize).filter(Boolean);

  return async (req, res, next) => {
    try {
      if (isSuperAdminRole(req.user)) {
        return next();
      }

      const user_id = req.user?.user_id;
      const company_id = req.user?.company_id;

      if (!user_id || !company_id) {
        return failureResponse(res, {
          code: 2007,
          httpStatus: 403,
          message: "Permission denied"
        });
      }

      const permissions = await getRolePermissions(req.user.roleID, company_id);
      // Read the current hierarchy for each request, including immediately after a menu move.
      const menus = await getMasterDetails(
        "menu_master",
        "menu_id, parent_id, is_parent, status, module_name, menu_link"
      );
      const allowed = (menu) => hasMenuAccess(menu.menu_id, menus, permissions, action);
      let menu;
      if (matchAnyLink) {
        for (const link of keys) {
          menu = menus.find((row) => normalize(row.menu_link) === link && allowed(row));
          if (menu) break;
        }
      } else {
        menu = menus.find(
          (row) => keys.includes(normalize(row.module_name)) || keys.includes(normalize(row.menu_link))
        );
        if (menu && !allowed(menu)) menu = null;
      }

      if (!menu) {
        return failureResponse(res, { code: 2007, httpStatus: 403, message: "Permission denied" });
      }

      req.permissions = permissions;
      req.permissionMenuId = menu.menu_id;
      req.permissionMenuLink = normalize(menu.menu_link);
      return next();
    } catch (error) {
      return failureResponse(res, {
        code: 2008,
        httpStatus: 500,
        message: error.message
      });
    }
  };
};
