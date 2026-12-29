import mysql from "mysql2/promise";
import { withTransaction } from "#config/database.js";
import { getTallyConfig, validTallyHost } from "#tally-sync/config/tally.config.js";
import * as CommonModel from "#shared/models/common.model.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { validateBody } from "#shared/utils/bodyValidator.js";
import { clearCompanyMailerCache, testSmtpConnection } from "#shared/utils/email.js";
import {
  companyValidationRules,
  dbTestValidationRules,
  dumpTable,
  ensureCompanyAssetDir,
  getCompanyAssetDir,
  getLogoExtension,
  mailTestValidationRules,
  normalizeMailConfig,
  testCompanyDbConnection
} from "./company.utils.js";
import { env } from "#config/env.js";
import path from "node:path";
import os from "node:os";
import fs from "fs";
// TENANT SYNC
import { syncToTenant } from "#shared/utils/tenantSync.js";
import { isSuperAdminRole } from "#shared/utils/role.utils.js";

const MODULE_TABLE = "company_master";
const default_columns = {};

const custom_columns = {
  created_by: {
    table: "users",
    alias: "ad",
    column: "name",
    key2: "user_id",
    select: ""
  },
  modified_by: {
    table: "users",
    alias: "am",
    column: "name",
    key2: "user_id",
    select: ""
  }
};

export const getSwitcherOptions = async (req, res) => {
  try {
    if (!isSuperAdminRole(req.user)) {
      return failureResponse(res, {
        code: 2003,
        httpStatus: 403,
        message: "Only Super Admin can select a company"
      });
    }

    const companies = await CommonModel.GetMasterListDetails({
      select: "t.company_id, t.company_name",
      table: MODULE_TABLE,
      where: ["t.status = ?"],
      values: ["active"],
      other: { orderBy: "t.company_name", order: "ASC" }
    });

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: companies }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const selectActiveCompany = async (req, res) => {
  try {
    if (!isSuperAdminRole(req.user)) {
      return failureResponse(res, {
        code: 2003,
        httpStatus: 403,
        message: "Only Super Admin can select a company"
      });
    }

    const requestedCompanyId = req.body?.company_id;
    const isClearRequest = requestedCompanyId === null || requestedCompanyId === undefined || requestedCompanyId === "";
    const companyId = isClearRequest ? null : Number(requestedCompanyId);

    if (!isClearRequest && (!Number.isInteger(companyId) || companyId <= 0)) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "A valid company is required"
      });
    }

    const company = isClearRequest
      ? null
      : await CommonModel.getSpecificDetails(MODULE_TABLE, "company_id, company_name, status", {
          company_id: companyId
        });
    if (!isClearRequest && (!company || company.status !== "active")) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Active company not found"
      });
    }

    await CommonModel.updateMasterDetails({
      table: "users",
      data: {
        company_id: company?.company_id || null,
        modified_by: req.user.user_id,
        modified_date: toMysqlDateTime()
      },
      where: { user_id: req.user.user_id }
    });

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      data: {
        data: {
          company_id: company?.company_id || null,
          company_name: company?.company_name || null
        }
      },
      message: isClearRequest ? "Active company cleared successfully" : "Active company updated successfully"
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
// LIST COMPANIES
// ======================================================
export const list = async (req, res) => {
  try {
    const {
      page = 1,
      searchText = "",
      getAll = "N",
      orderBy = "created_date",
      order = "DESC",
      filters = []
    } = req.body;

    const limit = env.perPage;
    // const limit = 10;
    const currentPage = Number(page) || 1;
    const start = (currentPage - 1) * limit;

    const filterData = prepareFilterData({
      filters,
      searchText,
      other: {
        orderBy,
        order,
        searchColumns: ["company_name", "sender_email", "cc_email", "sender_name", "mobile_number", "pan_number"]
      },
      default_columns,
      custom_columns
    });

    const { select, where, values, join, other } = filterData;
    other.freeTextSearch = searchText;
    other.searchColumns = [
      "t.company_name",
      "t.sender_email",
      "t.cc_email",
      "t.sender_name",
      "t.mobile_number",
      "t.pan_number"
    ];

    const total = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where,
      values,
      join,
      other
    });

    const totalPages = Math.ceil(total / limit);
    const end = Math.min(start + limit, total);

    let companyDetails = [];
    if (getAll === "Y") {
      companyDetails = await CommonModel.GetMasterListDetails({
        select,
        table: MODULE_TABLE,
        where,
        values,
        join,
        other
      });
    } else {
      companyDetails = await CommonModel.GetMasterListDetails({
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
        data: companyDetails.map(publicCompany),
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

export const testMailConfig = async (req, res) => {
  try {
    const validation = validateBody(req.body, mailTestValidationRules);
    if (!validation.isValid) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: validation.message
      });
    }

    const data = normalizeMailConfig(validation.data);
    if (
      data.mail_provider === "custom" &&
      (!data.smtp_host || !data.smtp_port || !data.smtp_username || !data.smtp_encryption)
    ) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "SMTP host, port, username, and encryption are required for Custom SMTP"
      });
    }

    const result = await testSmtpConnection(data);
    const companyId = data.company_id || req.user.company_id || null;

    if (companyId) {
      try {
        await CommonModel.updateMasterDetails({
          table: MODULE_TABLE,
          data: {
            mail_connection_status: result.success ? "connected" : "failed",
            mail_last_tested_at: toMysqlDateTime()
          },
          where: { company_id: companyId }
        });
        await syncToTenant(companyId, async () => {
          await CommonModel.updateMasterDetails({
            table: MODULE_TABLE,
            data: {
              mail_connection_status: result.success ? "connected" : "failed",
              mail_last_tested_at: toMysqlDateTime()
            },
            where: { company_id: companyId }
          });
        });
      } catch (statusError) {
        console.warn("Unable to update SMTP test status:", statusError.message);
      }
      clearCompanyMailerCache(companyId);
    }

    if (!result.success) {
      return failureResponse(res, {
        code: 2008,
        httpStatus: 400,
        message: result.message
      });
    }

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: result.message,
      data: {
        data: {
          mail_connection_status: "connected",
          mail_last_tested_at: toMysqlDateTime()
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
export const testDBConfig = async (req, res) => {
  try {
    const validation = validateBody(req.body, dbTestValidationRules);
    if (!validation.isValid) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: validation.message
      });
    }

    const data = validation.data;
    const result = await testCompanyDbConnection(data);
    const companyId = req.user.company_id || null;

    if (companyId) {
      try {
        await CommonModel.updateMasterDetails({
          table: MODULE_TABLE,
          data: {
            db_status: result.success ? "connected" : "not_connected",
            db_tested_at: toMysqlDateTime()
          },
          where: { company_id: companyId }
        });
        await syncToTenant(companyId, async () => {
          await CommonModel.updateMasterDetails({
            table: MODULE_TABLE,
            data: {
              db_status: result.success ? "connected" : "not_connected",
              db_tested_at: toMysqlDateTime()
            },
            where: { company_id: companyId }
          });
        });
      } catch (statusError) {
        console.warn("Unable to update DB test status:", statusError.message);
      }
    }

    if (!result.success) {
      return failureResponse(res, {
        code: 2008,
        httpStatus: 400,
        message: result.message
      });
    }

    return successResponse(res, {
      code: 1007,
      httpStatus: 200,
      message: result.message,
      data: {
        data: {
          db_status: "connected",
          db_tested_at: toMysqlDateTime()
        }
      }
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
export const uploadCompanyLogo = async (req, res) => {
  try {
    if (!req.file?.buffer) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Company logo file is required"
      });
    }

    const companyId = Number(req.params.id || req.body.company_id);
    if (!companyId)
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Save the company before uploading its logo"
      });
    const extension = getLogoExtension(req.file);
    const fileName = `logo-${Date.now()}${extension}`;
    const relativePath = `/images/company/${companyId}/${fileName}`;
    const assetDirectory = ensureCompanyAssetDir(companyId);
    const absolutePath = path.join(assetDirectory, fileName);

    fs.writeFileSync(absolutePath, req.file.buffer);

    if (companyId) {
      const result = await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: {
          email_logo: relativePath,
          modified_by: req.user.user_id,
          modified_date: toMysqlDateTime()
        },
        where: { company_id: companyId }
      });

      await syncToTenant(companyId, async () => {
        await CommonModel.updateMasterDetails({
          table: MODULE_TABLE,
          data: {
            email_logo: relativePath,
            modified_by: req.user.user_id,
            modified_date: toMysqlDateTime()
          },
          where: { company_id: companyId }
        });
      });

      if (!result.affectedRows) {
        return failureResponse(res, {
          code: 2004,
          httpStatus: 404,
          message: "Company not found"
        });
      }

      clearCompanyMailerCache(companyId);
    }

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: "Company logo uploaded successfully",
      data: {
        data: {
          email_logo: relativePath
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
export const removeCompanyLogo = async (req, res) => {
  try {
    const companyId = req.params.id;
    const company = await CommonModel.getMasterDetails(MODULE_TABLE, "email_logo", {
      company_id: companyId
    });

    if (!company?.length) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Company not found"
      });
    }

    const logoPath = company[0].email_logo;

    // Delete physical file if exists
    if (logoPath) {
      const absolutePath = path.resolve(process.cwd(), logoPath.replace(/^\/+/, ""));

      if (fs.existsSync(absolutePath)) {
        fs.unlinkSync(absolutePath);
      }
    }

    // Update DB
    await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data: {
        email_logo: null,
        modified_by: req.user.user_id,
        modified_date: toMysqlDateTime()
      },
      where: { company_id: companyId }
    });

    await syncToTenant(companyId, async () => {
      await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: {
          email_logo: null,
          modified_by: req.user.user_id,
          modified_date: toMysqlDateTime()
        },
        where: { company_id: companyId }
      });
    });

    // Clear mail cache
    clearCompanyMailerCache(companyId);

    return successResponse(res, {
      code: 1003,
      httpStatus: 200,
      message: "Company logo removed successfully",
      data: {}
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const uploadCompanySignature = async (req, res) => {
  try {
    const companyId = Number(req.params.id);
    if (!companyId || !req.file?.buffer) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Company and signature image are required"
      });
    }

    const companies = await CommonModel.getMasterDetails(MODULE_TABLE, "authority_sign", { company_id: companyId });
    if (!companies.length) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Company not found"
      });
    }

    const assetDirectory = ensureCompanyAssetDir(companyId);
    const extension = getLogoExtension(req.file);
    const fileName = `signature-${Date.now()}${extension}`;
    const relativePath = `/images/company/${companyId}/${fileName}`;
    fs.writeFileSync(path.join(assetDirectory, fileName), req.file.buffer);

    const previousPath = companies[0].authority_sign;
    if (previousPath) {
      const previousFile = path.resolve(process.cwd(), previousPath.replace(/^\/+/, ""));
      if (fs.existsSync(previousFile)) fs.unlinkSync(previousFile);
    }

    const updateData = {
      authority_sign: relativePath,
      modified_by: req.user.user_id,
      modified_date: toMysqlDateTime()
    };
    await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data: updateData,
      where: { company_id: companyId }
    });
    await syncToTenant(companyId, async () => {
      await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: updateData,
        where: { company_id: companyId }
      });
    });

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: "Authorized signature uploaded successfully",
      data: { data: { authority_sign: relativePath } }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const removeCompanySignature = async (req, res) => {
  try {
    const companyId = Number(req.params.id);
    const companies = await CommonModel.getMasterDetails(MODULE_TABLE, "authority_sign", { company_id: companyId });
    if (!companies.length) {
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Company not found"
      });
    }

    const signaturePath = companies[0].authority_sign;
    if (signaturePath) {
      const signatureFile = path.resolve(process.cwd(), signaturePath.replace(/^\/+/, ""));
      if (fs.existsSync(signatureFile)) fs.unlinkSync(signatureFile);
    }

    const updateData = {
      authority_sign: null,
      modified_by: req.user.user_id,
      modified_date: toMysqlDateTime()
    };
    await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data: updateData,
      where: { company_id: companyId }
    });
    await syncToTenant(companyId, async () => {
      await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: updateData,
        where: { company_id: companyId }
      });
    });

    return successResponse(res, {
      code: 1003,
      httpStatus: 200,
      message: "Authorized signature removed successfully",
      data: {}
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
const parseStoredLogos = (value) => {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const deleteCompanyAsset = (companyId, assetPath) => {
  if (!assetPath) return;
  const companyDirectory = path.resolve(getCompanyAssetDir(companyId));
  const absolutePath = path.resolve(process.cwd(), String(assetPath).replace(/^\/+/, ""));
  if (absolutePath.startsWith(`${companyDirectory}${path.sep}`) && fs.existsSync(absolutePath))
    fs.unlinkSync(absolutePath);
};

export const uploadHappyClientLogos = async (req, res) => {
  try {
    const companyId = Number(req.params.id);
    const files = Array.isArray(req.files) ? req.files.slice(0, 5) : [];
    if (!companyId || !files.length)
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "Select at least one client logo"
      });

    const companies = await CommonModel.getMasterDetails(MODULE_TABLE, "footer_logos", { company_id: companyId });
    if (!companies.length)
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Company not found"
      });

    const assetDirectory = ensureCompanyAssetDir(companyId);
    const logos = files.map((file, index) => {
      const fileName = `client-logo-${index + 1}-${Date.now()}${getLogoExtension(file)}`;
      fs.writeFileSync(path.join(assetDirectory, fileName), file.buffer);
      return {
        name: file.originalname || `Client ${index + 1}`,
        path: `/images/company/${companyId}/${fileName}`
      };
    });

    parseStoredLogos(companies[0].footer_logos).forEach((logo) => deleteCompanyAsset(companyId, logo.path || logo.url));
    const updateData = {
      footer_logos: JSON.stringify(logos),
      modified_by: req.user.user_id,
      modified_date: toMysqlDateTime()
    };
    await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data: updateData,
      where: { company_id: companyId }
    });
    await syncToTenant(companyId, async () =>
      CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: updateData,
        where: { company_id: companyId }
      })
    );

    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: "Happy client logos uploaded successfully",
      data: { data: { footer_logos: logos } }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const removeHappyClientLogos = async (req, res) => {
  try {
    const companyId = Number(req.params.id);
    const companies = await CommonModel.getMasterDetails(MODULE_TABLE, "footer_logos", { company_id: companyId });
    if (!companies.length)
      return failureResponse(res, {
        code: 2004,
        httpStatus: 404,
        message: "Company not found"
      });
    parseStoredLogos(companies[0].footer_logos).forEach((logo) => deleteCompanyAsset(companyId, logo.path || logo.url));
    const updateData = {
      footer_logos: null,
      modified_by: req.user.user_id,
      modified_date: toMysqlDateTime()
    };
    await CommonModel.updateMasterDetails({
      table: MODULE_TABLE,
      data: updateData,
      where: { company_id: companyId }
    });
    await syncToTenant(companyId, async () =>
      CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: updateData,
        where: { company_id: companyId }
      })
    );
    return successResponse(res, {
      code: 1003,
      httpStatus: 200,
      message: "Happy client logos removed successfully",
      data: {}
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
// CREATE / UPDATE / GET SINGLE
// ======================================================
function publicCompany({ tally_sync_apikey, ...company }) {
  return { ...company, has_tally_key: Boolean(tally_sync_apikey) };
}

async function validateCompany(req, companyId) {
  console.log(getTallyConfig(companyId));
  const result = validateBody(req.body, companyValidationRules);
  if (!result.isValid) return result;
  const { data } = result;
  const invalid = (message) => ({ isValid: false, message });
  // FORGET FOR NOW WE WILL CHECK THIS LATER

  // if (req.baseUrl?.endsWith('/application-setting') || data.is_tally_sync === undefined) {
  //   for (const key of Object.keys(data)) {
  //     if (key === 'is_tally_sync' || key.startsWith('tally_sync_')) delete data[key];
  //   }
  //   return result;
  // }
  if (data.tally_sync_on_approval && !["invoice", "order"].includes(data.tally_sync_on_approval)) {
    return invalid("Select Sales Invoice or Sales Order");
  }
  if (!data.tally_sync_voucher_type) {
    return invalid("Enter Sales Invoice or Sales Order voucher type");
  }
  if (data.tally_sync_host) {
    if (!validTallyHost(data.tally_sync_host))
      return invalid("Enter an allowed Tally host, including http:// or https://");
    data.tally_sync_host = new URL(data.tally_sync_host).origin;
  }
  if (data.tally_sync_api_path && !/^\/[a-zA-Z0-9_/-]+$/.test(data.tally_sync_api_path)) {
    return invalid("Enter an API path such as /api/v1");
  }
  if (companyId) data.tally_sync_orm_company_id = Number(companyId);
  if (![0, 1].includes(data.is_tally_sync)) return invalid("Invalid Tally sync option");
  if (!data.is_tally_sync && !data.tally_sync_host) return result;
  if (
    data.is_tally_sync &&
    (!data.tally_sync_host || !data.tally_sync_client_id || !data.tally_sync_company_id || !data.tally_sync_api_path)
  ) {
    return invalid("Complete all Tally sync settings");
  }
  if (!data.tally_sync_apikey) {
    const saved =
      companyId &&
      (await CommonModel.getSpecificDetails(
        MODULE_TABLE,
        "tally_sync_host, tally_sync_apikey IS NOT NULL AND tally_sync_apikey <> '' AS has_key",
        { company_id: companyId }
      ));
    if ((saved?.has_key && saved.tally_sync_host !== data.tally_sync_host) || (data.is_tally_sync && !saved?.has_key))
      return invalid("Enter the Tally API key for this host");
  }
  return result;
}

export const getCompanyDetails = async (req, res) => {
  try {
    const method = req.method.toUpperCase();
    const { id: company_id = null } = req.params;

    switch (method) {
      case "PUT": {
        const validation = await validateCompany(req, company_id);
        if (!validation.isValid) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: validation.message
          });
        }
        const data = validation.data;
        delete data.company_id;
        data.created_by = req.user.user_id;
        data.created_date = toMysqlDateTime();
        data.status = data.status || "active";
        const result = await withTransaction(async () => {
          const saved = await CommonModel.saveMasterDetails({ table: MODULE_TABLE, data });
          await CommonModel.updateMasterDetails({
            table: MODULE_TABLE,
            data: { tally_sync_orm_company_id: saved.insertId },
            where: { company_id: saved.insertId }
          });
          return saved;
        });

        clearCompanyMailerCache(result.insertId);
        return successResponse(res, {
          code: 1001,
          httpStatus: 201,
          data: {
            insertId: result.insertId
          }
        });
      }
      case "POST": {
        if (!company_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }
        const validation = await validateCompany(req, company_id);
        if (!validation.isValid) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: validation.message
          });
        }
        const data = validation.data;
        delete data.company_id;
        delete data.created_by;
        delete data.created_date;
        data.modified_by = req.user.user_id;
        data.modified_date = toMysqlDateTime();
        const result = await CommonModel.updateMasterDetails({
          table: MODULE_TABLE,
          data,
          where: { company_id }
        });
        if (!result.affectedRows) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }
        clearCompanyMailerCache(company_id);
        return successResponse(res, {
          code: 1002,
          httpStatus: 200,
          data: []
        });
      }

      case "GET": {
        if (!company_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        const details = await CommonModel.getMasterDetails(MODULE_TABLE, "*", {
          company_id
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
            data: publicCompany(details[0])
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
      httpStatus: 500,
      message: error.message
    });
  }
};

// ======================================================
// DELETE
// ======================================================
export const changeStatus = async (req, res) => {
  try {
    const { action = "", ids = [] } = req.body;

    if (action.trim().toLowerCase() !== "delete") {
      return failureResponse(res, {
        code: 2000,
        httpStatus: 400,
        message: "Invalid action"
      });
    }

    if (!Array.isArray(ids) || !ids.length) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "ids are required"
      });
    }

    await CommonModel.deleteMasterDetails({
      table: MODULE_TABLE,
      where: { company_id: ids }
    });

    return successResponse(res, {
      code: 1003,
      httpStatus: 200,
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

export const exportCompanyDb = async (req, res) => {
  const companyId = Number(req.params.id || 0);

  if (!companyId) {
    return res.status(400).json({ success: false, message: "Company ID required" });
  }

  const fileName = `company-${companyId}-export-${Date.now()}.sql`;
  const outputFile = path.join(os.tmpdir(), fileName);

  try {
    fs.writeFileSync(outputFile, `SET FOREIGN_KEY_CHECKS=0;\n\n`);

    const dumps = [
      ["company_master", `company_id = ${companyId}`],
      ["user_role_master", `(company_id = ${companyId} OR company_id IS NULL OR company_id = 0)`],
      ["users", `(company_id = ${companyId} OR default_company = ${companyId})`],
      ["role_module_access", `company_id = ${companyId}`],
      ["categories", `(is_sys_category = 'yes' OR company_id = ${companyId})`],
      ["products", `(company_id = ${companyId} OR company_id IS NULL)`],
      ["customer", `company_id = ${companyId}`],
      [
        "customer_contacts",
        `customer_id IN (SELECT customer_id FROM ${env.dbPrefix}customer WHERE company_id = ${companyId})`
      ],
      ["tickets", `company_id = ${companyId}`],
      ["ticket_history", `ticket_id IN (SELECT ticket_id FROM ${env.dbPrefix}tickets WHERE company_id = ${companyId})`],
      [
        "tickets_comments",
        `ticket_id IN (SELECT ticket_id FROM ${env.dbPrefix}tickets WHERE company_id = ${companyId})`
      ],
      [
        "ticket_work_logs",
        `ticket_id IN (SELECT ticket_id FROM ${env.dbPrefix}tickets WHERE company_id = ${companyId})`
      ],
      [
        "ticket_feedback",
        `ticket_id IN (SELECT ticket_id FROM ${env.dbPrefix}tickets WHERE company_id = ${companyId})`
      ],
      ["ticket_visits", `ticket_id IN (SELECT ticket_id FROM ${env.dbPrefix}tickets WHERE company_id = ${companyId})`],
      [
        "notifications",
        `user_id IN (SELECT user_id FROM ${env.dbPrefix}users WHERE company_id = ${companyId} OR default_company = ${companyId})`
      ],
      ["reminder_logs", `company_id = ${companyId}`]
    ];

    for (const [table, where] of dumps) {
      fs.appendFileSync(outputFile, `\n-- ${env.dbPrefix}${table}\n`);
      if (table === MODULE_TABLE) {
        await dumpTable({ table, where: "1 = 0", outputFile });
        const company = await CommonModel.getSpecificDetails(table, "*", { company_id: companyId });
        if (company) {
          delete company.tally_sync_apikey;
          company.is_tally_sync = 0;
          fs.appendFileSync(outputFile, mysql.format("INSERT INTO ?? SET ?;\n", [env.dbPrefix + table, company]));
        }
      } else {
        await dumpTable({ table, where, outputFile });
      }
    }

    fs.appendFileSync(outputFile, `\nSET FOREIGN_KEY_CHECKS=1;\n`);

    res.download(outputFile, fileName, () => {
      fs.unlink(outputFile, () => {});
    });
  } catch (error) {
    console.error("error : ", error);
    fs.unlink(outputFile, () => {});
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
