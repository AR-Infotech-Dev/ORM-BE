import * as CommonModel from "#shared/models/common.model.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { env } from "#config/env.js";
import { getUserCompanyId, isSuperAdminRole } from "#shared/utils/role.utils.js";
import { getTeamsCounts } from "./teams.model.js";

const MODULE_TABLE = "users";

const default_columns = {
  roleID: {
    table: "user_role_master",
    alias: "r",
    column: "roleName",
    key2: "roleID",
    select: ""
  },
  default_company: {
    table: "company_master",
    alias: "dc",
    column: "company_name",
    key2: "company_id",
    select: ""
  },
  reporting_to: {
    table: "users",
    alias: "rp",
    column: "name",
    key2: "user_id",
    select: ""
  }
};

const custom_columns = {
  modified_by: {
    table: "users",
    alias: "am",
    column: "name",
    key2: "user_id",
    select: ""
  },
  created_by: {
    table: "users",
    alias: "ad",
    column: "name",
    key2: "user_id",
    select: ""
  }
};

const getHierarchy = async (parentId) => {
  const users = await CommonModel.GetMasterListDetails({
    select: `t.user_id, t.name, t.email, t.contactNo, t.reporting_to, t.status, t.roleID, r.roleName`,
    table: MODULE_TABLE,
    where: ["t.reporting_to = ?"],
    values: [parentId],
    join: [
      {
        type: "LEFT JOIN",
        table: "user_role_master",
        alias: "r",
        key1: "roleID",
        key2: "roleID"
      }
    ]
  });

  for (const user of users) {
    user.children = await getHierarchy(user.user_id);
  }

  return users;
};

export const list = async (req, res) => {
  try {
    const {
      page = 1,
      searchText = "",
      getAll = "N",
      orderBy = "created_date",
      order = "DESC",
      company_id = null,
      filters,
      depth
    } = req.body;
    const limit = env.perPage;
    const currentPage = Number(page) || 1;
    const start = (currentPage - 1) * limit;
    const other1 = {
      orderBy,
      order,
      searchColumns: ["ad.name", "am.name", "r.roleName", "t.userName", "t.email"]
    };

    const filterData = prepareFilterData({
      filters,
      searchText,
      other: other1,
      default_columns,
      custom_columns
    });
    const { select, where, values, join, other } = filterData;

    const myTeamSelect = `
            t.*,
            r.roleName AS roleName,
            dc.company_name AS default_company,
            rp.name AS reporting_to,
            am.name AS modified_by,
            ad.name AS created_by
        `;

    const scopedCompanyId = isSuperAdminRole(req.user?.role_slug) ? null : getUserCompanyId(req.user);

    if (scopedCompanyId) {
      where.push("t.company_id = ?");
      values.push(scopedCompanyId);
    }

    if (depth === "all") {
      const hierarchy = await getHierarchy(req.user.user_id);
      return successResponse(res, {
        code: 1004,
        httpStatus: 200,
        data: {
          data: hierarchy
        }
      });
    }

    where.push("t.reporting_to = ?");
    values.push(req.user.user_id);

    const total = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where,
      values,
      join,
      other
    });
    const totalPages = Math.ceil(total / limit);

    let end = start + limit;
    if (end > total) end = total;

    const data =
      getAll === "Y"
        ? await CommonModel.GetMasterListDetails({
            select: myTeamSelect,
            table: MODULE_TABLE,
            where,
            values,
            join,
            other
          })
        : await CommonModel.GetMasterListDetails({
            select: myTeamSelect,
            table: MODULE_TABLE,
            where,
            values,
            limit,
            start,
            join,
            other
          });

    for (const member of data) {
      member.children = await getHierarchy(member.user_id);
    }

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data,
        pagination: {
          total,
          page: currentPage,
          limit,
          totalPages,
          start: total === 0 ? 0 : start + 1,
          end
        }
      }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const getMemberDetails = async (req, res) => {
  try {
    const company_id = req.user.company_id || null;
    const { userID } = req.params;
    const member = await CommonModel.GetMasterListDetails({
      table: MODULE_TABLE,
      select: `t.user_id, t.name, t.email, t.contactNo, t.status, t.reporting_to, t.roleID, r.roleName, rt.name as reporting_to_name, rr.roleName as reporting_to_role,
            COALESCE(d.dealers, 0) AS dealers,
            COALESCE(o.orders, 0) AS orders,
            COALESCE(o.orderValue, 0) AS orderValue
            `,
      where: ["t.user_id = ?", "t.company_id = ?"],
      values: [userID, company_id],
      join: [
        {
          type: "LEFT JOIN",
          table: "user_role_master",
          alias: "r",
          key1: "roleID",
          key2: "roleID"
        },
        {
          type: "LEFT JOIN",
          subquery: `(SELECT sales_person,COUNT(order_id) as orders, SUM(total_amount) AS orderValue FROM ab_orders GROUP BY sales_person)`,
          table: null,
          alias: "o",
          key1: "user_id",
          key2: "sales_person"
        },
        {
          type: "LEFT JOIN",
          subquery: `(SELECT assigned_salesman,COUNT(dealer_id) AS dealers FROM ab_dealers GROUP BY assigned_salesman)`,
          table: null,
          alias: "d",
          key1: "user_id",
          key2: "assigned_salesman"
        },
        {
          type: "LEFT JOIN",
          table: "users",
          alias: "rt",
          key1: "reporting_to",
          key2: "user_id"
        },
        {
          type: "LEFT JOIN",
          table: "user_role_master",
          alias: "rr",
          key1Alias: "rt",
          key1: "roleID",
          key2: "roleID"
        }
      ]
    });
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: member[0] || {}
      }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const getTeamsDetails = async (req, res) => {
  const { user_id = null, company_id = null } = req.user;
  try {
    const details = await getTeamsCounts(user_id, company_id);
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: details
      }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
