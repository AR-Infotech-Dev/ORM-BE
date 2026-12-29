import { applyDealerScope } from "#shared/models/hierarchy.model.js";
import * as CommonModel from "#shared/models/common.model.js";
import { query, DB_PREFIX } from "#config/database.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { isSuperAdminRole as isSuperAdmin } from "#shared/utils/role.utils.js";

// ======================================================
// GET DEFINATIONS
// ======================================================
export const getDefinations = async (req, res) => {
  try {
    let { table, menu_id } = req.body;

    if (!table) {
      if (!menu_id) {
        return failureResponse(res, {
          code: 2001,
          httpStatus: 400,
          message: "menu_id is required"
        });
      }

      const moduleDetails = await CommonModel.getMasterDetails("menu_master", "*", { menu_id });

      if (!moduleDetails.length) {
        return failureResponse(res, {
          code: 2004,
          httpStatus: 404,
          message: "Menu not found"
        });
      }

      table = moduleDetails[0].table_name;
    }

    if (!table) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Table is required"
      });
    }

    const sql = `SHOW COLUMNS FROM ${DB_PREFIX}${table}`;
    const rows = await query(sql);

    if (rows.length) {
      return successResponse(res, {
        code: 1004,
        httpStatus: 200,
        data: {
          data: rows
        }
      });
    }

    return failureResponse(res, {
      code: 2004,
      httpStatus: 404,
      message: "No definitions found"
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const getFreeTextSearch = async (req, res) => {
  try {
    const {
      text: searchText = "",
      type = "",
      tableName = "",
      wherec = "",
      list = "*",
      status = "false",
      isCompanyWise = false
    } = req.body;
    let select = list;
    const text = String(searchText).trim();
    const where = [];
    const values = [];
    const join = [];
    // ===============================
    // INPUT SEARCH
    // ===============================
    if (type === "input") {
      if (!text?.trim()) {
        return failureResponse(res, {
          code: 2001,
          httpStatus: 400,
          message: "Search text required"
        });
      }
      const columns = String(wherec)
        .split(",")
        .map((column) => column.trim())
        .filter(Boolean);

      if (!columns.length) {
        return failureResponse(res, {
          code: 2002,
          httpStatus: 400,
          message: "Search columns required"
        });
      }
      const searchCondition = columns.map((column) => `t.${column} LIKE ?`).join(" OR ");
      where.push(`(${searchCondition})`);
      values.push(...columns.map(() => `%${text.trim()}%`));
    }

    // ===============================
    // STATUS FILTER
    // ===============================
    if (String(status) === "true") {
      where.push(`t.status = ?`);
      values.push("active");
    }
    if (String(tableName).trim().toLowerCase() === "dealers") {
      await applyDealerScope(req.user, where, values);
      where.push("t.approval_status = 'approved'");
    }
    if (!isSuperAdmin(req.user) && ["customer", "users"].includes(tableName)) {
      where.push(`t.company_id = ${req.user.company_id} `);
    }
    // A company-wise control must stay within the authenticated active company,
    // including when Super Admin has selected a company in the top bar.
    if (isCompanyWise === true && req.user?.company_id) {
      where.push("t.company_id = ?");
      values.push(req.user.company_id);
    }
    if (tableName === "categories") {
      where.push(`t.is_parent = 'yes' `);
    }
    if (tableName === "user_role_master") {
      where.push(`t.slug != 'super_admin'`);
    }
    if (tableName === "products") {
      join.push({
        type: "LEFT JOIN",
        table: "stock",
        alias: "st",
        key1: "product_id",
        key2: "product_id",
        column: ""
      });
      select = `${select},st.available_qty as available_stock `;
    }
    const result = await CommonModel.GetMasterListDetails({
      select,
      table: tableName,
      where,
      values,
      join
    });
    if (result.length) {
      return successResponse(res, {
        code: 1004,
        httpStatus: 200,
        data: {
          data: result
        }
      });
    }
    return failureResponse(res, {
      code: 2004,
      httpStatus: 404,
      message: "No records found"
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const getFreeTextAssignee = async (req, res) => {
  try {
    const {
      text: searchText = "",
      type = "",
      tableName = "",
      wherec = "",
      list = "*",
      status = "false",
      isCompanyWise = false
    } = req.body;
    const text = String(searchText).trim();
    const where = [];
    const values = [];
    const join = [];
    const other = {};

    // ===============================
    // INPUT SEARCH
    // ===============================
    if (type === "input") {
      if (!text) {
        return failureResponse(res, {
          code: 2001,
          httpStatus: 400,
          message: "Search text required"
        });
      }

      where.push(`t.${wherec} LIKE ?`);
      values.push(`%${text}%`);
    }

    // ===============================
    // STATUS FILTER
    // ===============================
    if (String(status) === "true") {
      where.push(`t.status = ?`);
      values.push("active");
    }
    if (String(tableName).trim().toLowerCase() === "dealers") {
      await applyDealerScope(req.user, where, values);
      where.push("t.approval_status = 'approved'");
    }
    if (!isSuperAdmin(req.user) && ["customer", "users"].includes(tableName)) {
      where.push(`t.company_id = ${req.user.company_id} `);
    }
    if (!isSuperAdmin(req.user) && isCompanyWise === true) {
      where.push(`t.company_id = ${req.user.company_id} `);
    }
    let sel = list
      .split(",")
      .map((item) => `t.${item}`)
      .join(",");

    let select = sel;

    if (tableName === "users") {
      const companyId = Number(req.user.company_id || 0);
      const ticketCompanyCondition = companyId ? ` AND pt.company_id = ${companyId}` : "";

      join.push({
        type: "LEFT JOIN",
        table: "tickets",
        alias: "pt",
        key1: "user_id",
        key2: "assignee"
      });

      select = `${select}, COALESCE(COUNT(CASE WHEN pt.status = 'active' AND pt.ticket_status <> '208'${ticketCompanyCondition} THEN pt.ticket_id END), 0) AS pending_tickets_count`;
      other.groupBy = "t.user_id";
    }
    const result = await CommonModel.GetMasterListDetails({
      select,
      table: tableName,
      where,
      values,
      join,
      other
    });
    if (result.length) {
      return successResponse(res, {
        code: 1004,
        httpStatus: 200,
        data: {
          data: result
        }
      });
    }
    return failureResponse(res, {
      code: 2004,
      httpStatus: 404,
      message: "No records found"
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

// ======================================================
// GET SLUG LIST
// ======================================================
export const getslugList = async (req, res) => {
  try {
    const { slug = "", status = "", category_id = "", isCompanyWise = false } = req.body;
    const where = [];
    const values = [];
    const join = [];
    const other = {
      orderBy: "t.categories_index",
      order: "ASC"
    };

    // ===============================
    // STATUS FILTER
    // ===============================
    if (status) {
      const statusArr = String(status).split(",");
      where.push(`t.status IN (${statusArr.map(() => "?").join(",")})`);
      values.push(...statusArr);
    }

    // ===============================
    // SLUG FILTER
    // ===============================
    if (slug) {
      const slugArr = String(slug).split(",");
      where.push(`t.slug IN (${slugArr.map(() => "?").join(",")})`);
      values.push(...slugArr);
    }

    // ===============================
    // CATEGORY ID FILTER
    // ===============================
    if (category_id) {
      const catArr = String(category_id).split(",");
      where.push(`t.category_id IN (${catArr.map(() => "?").join(",")})`);
      values.push(...catArr);
    }

    // ===============================
    // MAIN CATEGORY LIST
    // ===============================
    const categoryDetails = await CommonModel.GetMasterListDetails({
      select: "t.category_id,t.slug,t.categoryName,t.parent_id,t.is_parent,t.categories_index",
      table: "categories",
      where,
      values,
      join,
      other
    });

    // ===============================
    // CHILD CATEGORY LIST
    // ===============================
    const childW = ["t.parent_id = ?", "t.status = ?"];

    if (!isSuperAdmin(req.user) && isCompanyWise === true) {
      childW.push(`(t.company_id = ${req.user.company_id} OR t.is_sys_category = 'yes' )`);
    }

    for (const row of categoryDetails) {
      const childV = [row.category_id, "active"];
      row.sublist = await CommonModel.GetMasterListDetails({
        select: "t.category_id,t.slug,t.categoryName,t.parent_id,t.is_parent,t.categories_index,t.cat_color",
        table: "categories",
        where: childW,
        values: childV,
        join,
        other
      });
    }

    // ===============================
    // RESPONSE
    // ===============================
    if (categoryDetails.length) {
      return successResponse(res, {
        code: 1004,
        httpStatus: 200,
        data: { data: categoryDetails }
      });
    }

    return failureResponse(res, {
      code: 2004,
      httpStatus: 404,
      message: "No records found"
    });
  } catch (error) {
    console.error(error);

    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
