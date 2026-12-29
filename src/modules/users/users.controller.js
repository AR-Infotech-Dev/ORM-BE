import { withTransaction } from "#config/database.js";
import { env } from "#config/env.js";
import * as CommonModel from "#shared/models/common.model.js";
import { failureResponse, successResponse } from "#shared/utils/apiResponse.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { sendEmail } from "#shared/utils/email.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { generatePassword, hashPassword, verifyPassword } from "#shared/utils/password.js";
import { validate } from "#shared/utils/request.validator.js";
import { isSuperAdminRole } from "#shared/utils/role.utils.js";
import { buildTablePayload } from "#shared/utils/tablePayload.js";
import { renderTemplate } from "#shared/utils/templateMaker.js";
import Joi from "joi";
import { groupOptions, managerOptions } from "./users.model.js";
import { DB_PREFIX, query } from "#config/database.js";

const MODULE_TABLE = "users";

const sanitizeSqlPayload = (payload = {}) =>
  Object.entries(payload).reduce((data, [key, value]) => {
    data[key] = value === undefined ? null : value;
    return data;
  }, {});

const userSchema = Joi.object({
  user_id: Joi.number().integer().positive().allow(null),
  name: Joi.string().required(),
  default_company: Joi.number().allow(null).default(null),
  time_zone: Joi.string().allow("", null),
  company_id: Joi.number().integer().allow(null),
  reporting_to: Joi.number().integer().allow(null),
  userName: Joi.string().required(),
  email: Joi.string().email().required(),
  isEmailSend: Joi.string().valid("yes", "no").default("no"),
  password: Joi.string().allow("", null),
  roleID: Joi.number().integer().required(),
  address: Joi.string().allow("", null),
  contactNo: Joi.string().allow("", null),
  whatsappNo: Joi.string().allow("", null),
  dateOfBirth: Joi.date().allow(null),
  photo: Joi.string().allow("", null),
  country_code: Joi.string().allow("", null),
  otp: Joi.any().allow("", null),
  reference_module: Joi.any().allow("", null),
  reference_id: Joi.any().allow("", null),
  isVerified: Joi.string().valid("Y", "N").default("N"),
  lastLogin: Joi.date().allow(null),
  otp_exp_time: Joi.date().allow(null),
  active_session_id: Joi.string().allow(null),
  active_session_id_mob: Joi.string().allow(null),
  created_date: Joi.date().allow(null),
  modified_date: Joi.date().allow(null),
  created_by: Joi.number().integer().allow(null),
  modified_by: Joi.number().integer().allow(null),
  status: Joi.string().default("active")
});
const default_columns = {
  roleID: {
    table: "user_role_master",
    alias: "r",
    column: "roleName",
    key2: "roleID",
    select: ""
  },
  company_id: {
    table: "company_master",
    alias: "dc",
    column: "company_name",
    key2: "company_id",
    select: ""
  },
  reporting_to: {
    table: "users",
    alias: "rt",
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

export const list = async (req, res) => {
  try {
    const { page = 1, searchText = "", getAll = "N", orderBy = "created_date", order = "DESC", filters } = req.body;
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
    // HIDE SUPER ADMIN FROM LIST
    where.push("r.slug != ?");
    values.push("super_admin");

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
    let data = [];
    if (getAll === "Y") {
      data = await CommonModel.GetMasterListDetails({
        select,
        table: MODULE_TABLE,
        where,
        values,
        join,
        other
      });
    } else {
      data = await CommonModel.GetMasterListDetails({
        select,
        table: MODULE_TABLE,
        where,
        values,
        limit,
        start,
        join,
        other
      });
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
export const listNoAuth = async (req, res) => {
  try {
    const { searchText = "" } = req.body;
    const text = String(searchText).trim();
    const where = [];
    const values = [];
    const list = "name, user_id, company_id, email, roleID ";
    const isCompanyWise = true;
    const wherec = "name";

    if (text) {
      where.push(`t.${wherec} LIKE ?`);
      values.push(`%${text}%`);
    }
    if (!isSuperAdminRole(req.user?.role_slug)) {
      where.push(`t.company_id = ${req.user.company_id} `);
    }
    if (!isSuperAdminRole(req.user?.role_slug) && isCompanyWise === true) {
      where.push(`t.company_id = ${req.user.company_id} `);
    }
    const result = await CommonModel.GetMasterListDetails({
      select: list,
      table: MODULE_TABLE,
      where,
      values
    });

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: result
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
export const getAdminDetails = async (req, res) => {
  try {
    const method = req.method.toUpperCase();
    const { id: user_id = null } = req.params;

    const body = await buildTablePayload(MODULE_TABLE, req.body);

    delete body.alive_data;

    let data = {};
    if (method !== "GET") {
      const result = validate(userSchema, body);

      if (!result.isValid) {
        return failureResponse(res, {
          code: 2004,
          httpStatus: 404,
          message: result.message.replace(/"/g, "")
        });
      }

      data = result.value;
      data.company_id ||= req.user.company_id;
      checkCompany(req.user, data.company_id);

      const duplicateCheck = await validateUserDetails(data.email, data.userName, user_id);

      if (duplicateCheck) {
        return failureResponse(res, duplicateCheck);
      }
    }

    switch (method) {
      case "PUT": {
        const plainPassword = data.password;
        if (plainPassword) {
          data.password = await hashPassword(plainPassword);
        }

        data = await buildTablePayload(MODULE_TABLE, {
          ...data,
          created_by: req.user.user_id,
          created_date: toMysqlDateTime()
        });

        const result = await withTransaction(async () => {
          const saved = await CommonModel.saveMasterDetails({ table: MODULE_TABLE, data });
          await saveGroupMapping(saved.insertId, data, req.body.tally_group);
          return saved;
        });

        const template = await renderTemplate("userAccountCredentials", "email", {
          name: data.name,
          userName: data.userName,
          password: plainPassword,
          appName: env.appName
        });
        const { success, error } = await sendEmail({
          to: data.email,
          subject: "User Login Credentials",
          html: template,
          text: "",
          company_id: data.company_id || req.user.company_id
        });
        if (!success) {
          return failureResponse(res, {
            code: 2008,
            httpStatus: 500,
            message: error
          });
        }

        return successResponse(res, {
          code: 1001,
          httpStatus: 201,
          data: {
            insertId: result.insertId
          }
        });
      }

      case "POST": {
        if (!user_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        if (data.password) {
          data.password = await hashPassword(data.password);
        } else {
          delete data.password;
        }

        if (data.userName) {
          delete data.password;
        }

        data = await buildTablePayload(MODULE_TABLE, {
          ...data,
          modified_by: req.user.user_id,
          modified_date: toMysqlDateTime()
        });

        await withTransaction(async () => {
          const existing = await CommonModel.getSpecificDetails(
            MODULE_TABLE,
            "company_id, roleID, reporting_to, status",
            { user_id }
          );
          checkCompany(req.user, existing?.company_id);
          const changingCompany = Number(existing.company_id) !== Number(data.company_id);
          const changingHierarchy =
            Number(existing.roleID) !== Number(data.roleID) ||
            Number(existing.reporting_to) !== Number(data.reporting_to) ||
            existing.status !== data.status;
          if (changingCompany || (changingHierarchy && req.body.tally_group === undefined)) {
            const mapped = await CommonModel.getSpecificDetails("tally_groups", "group_id", {
              assigned_user_id: user_id
            });
            if (mapped)
              throw Object.assign(new Error("Remove existing Tally groups before changing this user."), {
                httpStatus: 409
              });
          }
          delete data.user_id;
          await CommonModel.updateMasterDetails({ table: MODULE_TABLE, data, where: { user_id } });
          await saveGroupMapping(user_id, data, req.body.tally_group);
        });

        return successResponse(res, {
          code: 1002,
          httpStatus: 200,
          data: []
        });
      }

      case "GET": {
        if (!user_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        const details = await CommonModel.getMasterDetails(MODULE_TABLE, "*", {
          user_id
        });

        if (!details.length) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        return successResponse(res, {
          code: 1004,
          httpStatus: 200,
          data: {
            data: details[0]
          }
        });
      }

      default:
        return failureResponse(res, {
          code: 2000,
          httpStatus: 405
        });
    }
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: error.httpStatus || 500,
      message: error.message
    });
  }
};
export const changeStatus = async (req, res) => {
  try {
    const { action = "", ids = [], status = "active" } = req.body;

    switch (action.trim().toLowerCase()) {
      case "delete":
        await CommonModel.deleteMasterDetails({
          table: MODULE_TABLE,
          where: { user_id: ids }
        });

        return successResponse(res, {
          code: 1003,
          httpStatus: 200,
          data: []
        });

      case "changestatus":
        await CommonModel.changeMasterStatus(MODULE_TABLE, status, ids);

        return successResponse(res, {
          code: 1002,
          httpStatus: 200,
          data: []
        });

      default:
        return failureResponse(res, {
          code: 2000,
          httpStatus: 400
        });
    }
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const updateStatus = async (req, res) => {
  try {
    const user_id = req.user?.user_id;
    const status = req.body?.status;

    if (!user_id) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "User not found"
      });
    }

    if (status === undefined || status === "") {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Status are required"
      });
    }

    const data = sanitizeSqlPayload(
      await buildTablePayload(MODULE_TABLE, {
        status,
        modified_by: user_id,
        modified_date: toMysqlDateTime()
      })
    );

    const result = await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data,
      where: { user_id }
    });
    if (!result.affectedRows) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "User not found"
      });
    }

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: "Status updated successfully",
      data: []
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const getProfile = async (req, res) => {
  try {
    const user_id = req.user?.user_id;

    if (!user_id) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "User not found"
      });
    }

    const rows = await CommonModel.GetMasterListDetails({
      select: `
        t.user_id,
        t.name,
        t.email,
        t.dateOfBirth,
        t.userName,
        t.whatsappNo,
        t.time_zone,
        t.roleID,
        r.roleName AS roleName,
        r.slug AS role_slug,
        t.company_id,
        cm.company_name AS company_name,
        t.status,
        t.address,
        t.contactNo,
        t.created_date,
        t.lastLogin
      `,
      table: MODULE_TABLE,
      where: ["t.user_id = ?"],
      values: [user_id],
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
          table: "company_master",
          alias: "cm",
          key1: "company_id",
          key2: "company_id"
        }
      ]
    });

    if (!rows.length) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "User not found"
      });
    }

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: rows[0]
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
export const updateProfile = async (req, res) => {
  try {
    const user_id = req.user?.user_id;
    if (!user_id) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "User not found"
      });
    }
    const editableData = {
      email: req.body.email,
      dateOfBirth: req.body.dateOfBirth,
      whatsappNo: req.body.whatsappNo ?? req.body.whatsapp_no ?? req.body.wa_no,
      address: req.body.address,
      userName: req.body.userName ?? req.body.user_name
    };
    const profileSchema = Joi.object({
      email: Joi.string().email().required(),
      dateOfBirth: Joi.string().allow("", null),
      whatsappNo: Joi.string().allow("", null),
      address: Joi.string().allow("", null),
      userName: Joi.string().trim().min(3).required()
    });
    const result = validate(profileSchema, editableData);
    if (!result.isValid) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: result.message.replace(/"/g, "")
      });
    }
    const duplicateCheck = await validateUserDetails(result.value.email, result.value.userName, user_id);
    if (duplicateCheck) {
      return failureResponse(res, duplicateCheck);
    }
    await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data: {
        ...result.value,
        modified_by: user_id,
        modified_date: toMysqlDateTime()
      },
      where: { user_id }
    });
    const updatedRows = await CommonModel.getMasterDetails(MODULE_TABLE, "*", {
      user_id
    });
    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: "Profile updated successfully",
      data: {
        data: updatedRows[0] || result.value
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
export const changeProfilePassword = async (req, res) => {
  try {
    const user_id = req.user?.user_id;
    const { current_password, currentPassword, new_password, newPassword, confirm_password, confirmPassword } =
      req.body;
    const current = current_password ?? currentPassword;
    const next = new_password ?? newPassword;
    const confirm = confirm_password ?? confirmPassword;

    if (!user_id) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "User not found"
      });
    }

    if (!current || !next || !confirm) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Current password, new password and confirm password are required"
      });
    }

    if (String(next).length < 6) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "New password must be at least 6 characters"
      });
    }

    if (String(next) !== String(confirm)) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "New password and confirm password must match"
      });
    }

    const rows = await CommonModel.getMasterDetails(MODULE_TABLE, "user_id, password", { user_id });
    const user = rows[0];

    if (!user) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "User not found"
      });
    }

    const isCurrentPasswordValid = await verifyPassword(current, user.password);

    if (!isCurrentPasswordValid) {
      return failureResponse(res, {
        code: 2002,
        httpStatus: 401,
        message: "Current password is incorrect"
      });
    }

    const hashedPassword = await hashPassword(next);

    await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data: {
        password: hashedPassword,
        modified_by: user_id,
        modified_date: toMysqlDateTime()
      },
      where: { user_id }
    });

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: "Password changed successfully",
      data: []
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const validateUserDetails = async (email, userName, user_id = null) => {
  if (email) {
    const emailExist = await CommonModel.getMasterDetails(MODULE_TABLE, "*", {
      email
    });
    if (emailExist.length && Number(emailExist[0].user_id) !== Number(user_id)) {
      return {
        code: 2002,
        httpStatus: 409,
        message: "Email already exists"
      };
    }
  }

  if (userName) {
    const userExist = await CommonModel.getMasterDetails(MODULE_TABLE, "*", {
      userName
    });

    if (userExist.length && Number(userExist[0].user_id) !== Number(user_id)) {
      return {
        code: 2003,
        httpStatus: 409,
        message: "Username already exists"
      };
    }
  }

  return null;
};
export const getLoginAccess = async ({ mode = "create", data = {}, user_id = null, createdBy = null }) => {
  try {
    const { name, email, mobile_no, role_slug, reference_module, reference_id, user_name, company_id } = data;
    if (mode === "create") {
      const userName = user_name;
      const password = generatePassword(8, true, true, true);
      const hashedPassword = await hashPassword(password);

      const roleID = await CommonModel.getRoleIDBySlug(role_slug);
      const duplicateCheck = await validateUserDetails(email, userName);
      if (duplicateCheck) {
        return {
          success: false,
          ...duplicateCheck
        };
      }
      const loginData = await buildTablePayload(MODULE_TABLE, {
        name,
        email,
        userName,
        password: hashedPassword,
        mobile_no,
        roleID,
        created_by: createdBy,
        created_date: toMysqlDateTime(),
        status: "active",
        company_id,
        reference_module,
        reference_id
      });

      const result = await CommonModel.saveMasterDetails({
        table: MODULE_TABLE,
        data: loginData
      });

      const template = await renderTemplate("userAccountCredentials", "email", {
        name: name,
        userName: userName,
        password: password,
        appName: env.appName
      });
      const { success, error } = await sendEmail({
        to: data.email,
        subject: "User Login Credentials",
        html: template,
        text: ""
      });
      return {
        success,
        user_id: result.insertId,
        error: success ? null : error
      };
    }
    if (mode === "update") {
      if (!user_id) {
        return {
          success: false,
          code: 2004,
          httpStatus: 404,
          message: "User ID is required"
        };
      }
      const duplicateCheck = await validateUserDetails(email, userName, user_id);
      if (duplicateCheck) {
        return {
          success: false,
          ...duplicateCheck
        };
      }
      const updateData = {
        name,
        email,
        userName,
        mobile_no,
        clinic_id,
        roleID,
        reference_module,
        reference_id,
        modified_by: createdBy,
        modified_date: toMysqlDateTime()
      };

      if (password) {
        updateData.password = await hashPassword(password);
      }
      const cleanData = sanitizeSqlPayload(updateData);
      await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: cleanData,
        where: { user_id }
      });

      return {
        success: true,
        user_id
      };
    }

    return {
      success: false,
      code: 2000,
      httpStatus: 400,
      message: "Invalid mode. Use create or update"
    };
  } catch (error) {
    return {
      success: false,
      code: 2008,
      httpStatus: 500,
      message: error.message
    };
  }
};
const fail = (message) => {
  throw Object.assign(new Error(message), { httpStatus: 409 });
};

export function checkCompany(user, companyId) {
  if (!Number(companyId) || (!isSuperAdminRole(user) && Number(user.company_id) !== Number(companyId))) {
    fail("Select an accessible company.");
  }
}

export async function userGroups(req, res) {
  try {
    const { company_id, roleID } = req.body;
    checkCompany(req.user, company_id);
    const groups = await groupOptions(company_id, roleID);
    const managers = groups ? await managerOptions(company_id, req.body.user_id) : [];
    return successResponse(res, { data: { data: groups, managers } });
  } catch (error) {
    return failureResponse(res, {
      httpStatus: error.httpStatus || 500,
      message: error.httpStatus ? error.message : "Unable to load Tally groups. Check the group migration."
    });
  }
}
export async function saveGroupMapping(userId, data, selection) {
  if (selection === undefined) return;
  if (!Array.isArray(selection) || selection.some((id) => !Number.isSafeInteger(id) || id < 1))
    fail("Invalid group selection.");
  const groups = await groupOptions(data.company_id, data.roleID, true);
  const ids = new Set(selection);
  const manager = Number(data.reporting_to);
  const [user] = await query(
    `SELECT reference_module, status FROM ${DB_PREFIX}users WHERE user_id = ? AND company_id = ?`,
    [userId, data.company_id]
  );
  if (!user) fail("User company changed. Reload the form.");
  if (ids.size && (!groups || user.reference_module === "dealer" || user.status !== "active")) {
    fail("Only active employees can be assigned Tally groups.");
  }
  if (!groups) fail("Tally settings changed. Reload the form.");
  const byId = new Map(groups.map((group) => [group.group_id, group]));
  if (manager) {
    const managers = await managerOptions(data.company_id, userId);
    if (!managers.some((row) => row.user_id === manager))
      fail("Select an active manager outside this reporting chain of subordinates.");
  }
  for (const id of ids) {
    const group = byId.get(id);
    if (!group || (group.assigned_user_id && group.assigned_user_id !== Number(userId))) {
      fail("Group unavailable. Refresh the list and try again.");
    }
  }
  for (const group of groups) {
    const owner = ids.has(group.group_id) ? Number(userId) : null;
    if (group.assigned_user_id === owner || (!owner && group.assigned_user_id !== Number(userId))) continue;
    await query(`UPDATE ${DB_PREFIX}tally_groups SET assigned_user_id = ? WHERE group_id = ? AND company_id = ?`, [
      owner,
      group.group_id,
      data.company_id
    ]);
  }
}
