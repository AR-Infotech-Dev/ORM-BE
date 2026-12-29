import { applyDealerScope } from "#shared/models/hierarchy.model.js";
import * as DealerModel from "./dealer.model.js";
import * as CommonModel from "#shared/models/common.model.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { validateBody } from "#shared/utils/bodyValidator.js";
import { isSuperAdminRole as isSuperAdmin, isAdminRole } from "#shared/utils/role.utils.js";
import { env } from "#config/env.js";
import { getDbPool } from "#config/database.js";
import { getActiveDb, runWithDb } from "#config/db.context.js";
import { getLoginAccess } from "#modules/users/users.controller.js";
import { generateUsername } from "#shared/utils/userNames.js";
import { createLedger, getTallyConfig } from "#tally-sync/index.js";

const MODULE_TABLE = "dealers";

const default_columns = {
  // dealer_type: {
  //   table: "categories",
  //   alias: "pt",
  //   column: "categoryName",
  //   key2: "category_id",
  //   select: "",
  // },
};

const custom_columns = {
  company_id: {
    table: "company_master",
    alias: "dc",
    column: "company_name",
    key2: "company_id",
    select: ""
  },
  created_by: {
    table: "users",
    alias: "ad",
    column: "name",
    key2: "user_id",
    select: ""
  },
  assigned_salesman: {
    table: "users",
    alias: "asd",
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

const dealerValidationRules = {
  dealer_id: { label: "Dealer ID", type: "number" },
  name: { label: "Dealer Name", required: true },
  code: { label: "Dealer Code" },
  mobile: { label: "Mobile", type: "number" },
  email: { label: "E-mail" },
  gstin: { label: "GST IN", Type: "varchar" },
  credit_limit: { label: "Credit limit", type: "number" },
  credit_days: { label: "Credit days" },
  address: { label: "Address", type: "varchar" },
  created_date: { label: "Created date", type: "number" },
  modified_date: { label: "Modify date", type: "number" },
  status: { label: "status", type: "enum" },
  company_id: { label: "Company", type: "number" },
  created_by: { label: "Created By", type: "number" },
  modified_by: { label: "Modified By", type: "number" },
  assigned_salesman: { label: "Assigned by", type: "varchar" },
  dealer_type: { label: "Type", type: "varchar", required: true },
  pan_number: { label: "Pan", type: "string" }
};

export const list = async (req, res) => {
  try {
    const {
      page = 1,
      tab = "all",
      searchText = "",
      getAll = "N",
      type = "list",
      orderBy = "created_date",
      order = "DESC",
      filters = []
    } = req.body;
    const limit = env.perPage;
    const currentPage = Number(page) || 1;
    const start = (currentPage - 1) * limit;
    const filterData = prepareFilterData({
      filters,
      searchText,
      other: {
        orderBy,
        order,
        searchColumns: ["t.name", "t.code", "t.mobile"]
      },
      default_columns,
      custom_columns
    });
    const { select, where, values, join, other } = filterData;

    await applyDealerScope(req.user, where, values, tab);

    const count = (approval) =>
      CommonModel.getCountsByParameter({
        table: MODULE_TABLE,
        where: [...where, "t.approval_status = ?"],
        values: [...values, approval],
        join,
        other
      });
    const requestCount = await count("pending");
    const approval = type === "requests" ? "pending" : "approved";
    const total = approval === "pending" ? requestCount : await count(approval);
    where.push("t.approval_status = ?");
    values.push(approval);
    console.log(where);
    const dealerDetails = await CommonModel.GetMasterListDetails({
      select,
      table: MODULE_TABLE,
      where,
      values,
      limit: getAll === "Y" ? "" : limit,
      start,
      join,
      other
    });
    const totalPages = Math.ceil(total / limit);
    const end = Math.min(start + limit, total);
    const data = {
      data: dealerDetails,
      pagination: {
        total,
        page: currentPage,
        limit,
        totalPages,
        start: total === 0 ? 0 : start + 1,
        end
      }
    };
    if (isSuperAdmin(req.user) || isAdminRole(req.user)) {
      data.requestCount = requestCount;
    }
    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: data
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const getdealerDetails = async (req, res) => {
  try {
    const method = req.method.toUpperCase();
    const { id: dealer_id = null } = req.params;

    switch (method) {
      case "PUT": {
        const validation = validateBody(req.body, dealerValidationRules);
        if (!validation.isValid) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: validation.message
          });
        }

        const data = validation.data;
        delete data.dealer_id;
        data.created_by = req.user.user_id;
        data.company_id = req.user.company_id;
        data.created_date = toMysqlDateTime();
        const result = await CommonModel.saveMasterDetails({
          table: MODULE_TABLE,
          data
        });

        return successResponse(res, {
          code: 1001,
          httpStatus: 201,
          data: {
            insertId: result.insertId
          }
        });
      }

      case "POST": {
        if (!dealer_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        const validation = validateBody(req.body, dealerValidationRules);
        if (!validation.isValid) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: validation.message
          });
        }

        const data = validation.data;

        delete data.dealer_id;
        delete data.company_id;
        delete data.created_by;
        delete data.created_date;
        data.modified_by = req.user.user_id;
        data.modified_date = toMysqlDateTime();
        data.credit_days = String(data.credit_days);
        const where = { dealer_id };
        if (req.user.company_id) {
          where.company_id = req.user.company_id;
        }

        const result = await CommonModel.updateMasterDetails({
          table: MODULE_TABLE,
          data,
          where
        });

        if (!result.affectedRows) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        return successResponse(res, {
          code: 1002,
          httpStatus: 200,
          data: []
        });
      }

      case "GET": {
        if (!dealer_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        const where = { dealer_id };
        if (req.user.company_id) {
          where.company_id = req.user.company_id;
        }

        const details = await CommonModel.getMasterDetails(MODULE_TABLE, "*", where);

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
      httpStatus: 500,
      message: error.message
    });
  }
};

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

    const where = { dealer_id: ids };
    if (req.user.company_id) {
      where.company_id = req.user.company_id;
    }

    await CommonModel.deleteMasterDetails({
      table: MODULE_TABLE,
      where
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
async function sendDealerLedger(dealer) {
  const creditDays = Number(dealer.credit_days || 0);
  if (!Number.isInteger(creditDays) || creditDays < 0) throw new Error("Invalid credit days");

  return createLedger({
    idempotencyKey: `DEALER-${toMysqlDateTime()}-${dealer.dealer_id}`,
    ledger: {
      name: dealer.name,
      alias: "",
      description: "",
      parent: "Sundry Debtors",
      dealer_code: dealer.code,
      bill_wise: true,
      credit_details: {
        default_credit_period_days: creditDays,
        check_credit_days_during_voucher_entry: true
      },
      mailing_details: {
        name: dealer.name,
        address: (dealer.address || "")
          .split(",")
          .map((line) => line.trim())
          .filter(Boolean),
        country: "India"
      },
      tax_details: { pan: dealer.pan_number || "", gstin: dealer.gstin || "" }
      // opening_balance: {
      //   amount: dealer.pan_number,
      //   type: 'Dr'
      // }
    }
  });
}

export const authoriseUser = async (req, res) => {
  const dealer_id = req.params.id;
  const status = String(req.params.approval_status || "")
    .trim()
    .toLowerCase();
  if (!dealer_id || !["approved", "rejected"].includes(status)) {
    return failureResponse(res, { code: 2001, httpStatus: 400, message: "Invalid dealer or approval status" });
  }

  const isApproving = status === "approved";
  const syncLedger = isApproving && getTallyConfig(req.user.company_id).enabled;
  const where = { dealer_id };
  if (req.user.company_id) where.company_id = req.user.company_id;

  let connection;
  let transactionStarted = false;
  let dealer;
  try {
    connection = await (getActiveDb() || getDbPool()).getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const failure = await runWithDb(connection, async () => {
      const current = await DealerModel.getDealerForApproval(where);
      if (!current) return { code: 2004, httpStatus: 404, message: "Dealer not found" };
      if (current.approval_status !== "pending") {
        return { code: 2001, httpStatus: 409, message: "Dealer request already processed" };
      }

      const rules = isApproving
        ? { ...dealerValidationRules, assigned_salesman: { label: "Assigned salesman", required: true } }
        : dealerValidationRules;
      const validation = validateBody(req.body || {}, rules);
      if (!validation.isValid) return { code: 2001, httpStatus: 400, message: validation.message };
      const data = validation.data;
      delete data.dealer_id;
      delete data.company_id;
      delete data.created_by;
      delete data.created_date;
      data.modified_by = req.user.user_id;
      data.modified_date = toMysqlDateTime();
      data.approval_status = status;

      if (isApproving) {
        data.code = current.synced_to_tally === "y" && current.code ? current.code : generateUsername("DEALER");
        const login = await getLoginAccess({
          data: {
            name: data.name,
            email: data.email ?? current.email,
            mobile_no: data.mobile ?? current.mobile,
            role_slug: "dealer",
            reference_module: "dealer",
            reference_id: current.dealer_id,
            company_id: current.company_id,
            user_name: data.code
          },
          createdBy: req.user.user_id
        });
        if (!login.success) {
          return {
            code: 2009,
            httpStatus: login.httpStatus || 500,
            message: login.message || login.error || "Error while creating login access"
          };
        }
        data.user_id = login.user_id;
      }

      const result = await CommonModel.updateMasterDetails({ table: MODULE_TABLE, data, where });
      if (!result.affectedRows) return { code: 2004, httpStatus: 404, message: "Dealer not found" };
      if (syncLedger) {
        [dealer] = await CommonModel.getMasterDetails(MODULE_TABLE, "*", where);
        if (!dealer) throw new Error("Unable to load approved dealer");
      }
    });

    if (failure) {
      await connection.rollback();
      transactionStarted = false;
      return failureResponse(res, failure);
    }
    await connection.commit();
    transactionStarted = false;
    return successResponse(res, { code: 1002, httpStatus: 200, data: {} });
  } catch (error) {
    console.log(error);
    if (transactionStarted) await connection.rollback();
    return failureResponse(res, { code: 2008, httpStatus: 500, message: error.message });
  } finally {
    connection?.release();
  }

  // let message = `Dealer ${status} successfully`;
  // let tally = null;
  // if (syncLedger) {
  //   try {
  //     const result = await sendDealerLedger(dealer);
  //     tally = {
  //       status: result?.status || (result?.success ? 'submitted' : 'unconfirmed'),
  //       request_id: result?.request_id,
  //       duplicate: result?.duplicate
  //     };
  //     message += `. Tally ledger status: ${tally.status}`;
  //   } catch (error) {
  //     tally = { status: 'unconfirmed', code: error.code, request_id: error.requestId };
  //     message += '. Tally ledger sync could not be confirmed. Check Tally before retrying.';
  //     console.error('Dealer ledger sync error', { dealer_id, ...tally });
  //   }
  // }
  // return successResponse(res, { code: 1002, httpStatus: 200, message, data: { data } });
};
export const syncTally = async (req, res) => {
  const dealer_id = req.params.id;
  if (!dealer_id) {
    return failureResponse(res, { code: 2001, httpStatus: 400, message: "Invalid dealer id" });
  }

  const syncLedger = getTallyConfig(req.user.company_id).enabled;
  if (!syncLedger) {
    return failureResponse(res, { code: 2001, httpStatus: 400, message: "Invalid tally syncing is not allowed" });
  }
  try {
    const where = { dealer_id };
    if (req.user.company_id) where.company_id = req.user.company_id;

    const [dealer] = await CommonModel.getMasterDetails(MODULE_TABLE, "*", where);

    if (!dealer) return { code: 2004, httpStatus: 404, message: "Dealer not found" };

    if (dealer.synced_to_tally === "y")
      return { code: 2001, httpStatus: 409, message: "Dealer already synced to tally" };

    const tally_result = await sendDealerLedger(dealer);
    const data = {};
    data.modified_date = toMysqlDateTime();
    data.modified_by = req.user.user_id;
    data.synced_to_tally = tally_result.success ? "y" : "n";
    if (!tally_result.success) {
      if (tally_result.error_code == "LEDGER_ALREADY_EXISTS") {
        data.synced_to_tally = "y";
        await CommonModel.updateMasterDetails({ table: MODULE_TABLE, data, where });
      }
      return failureResponse(res, {
        code: 2010,
        httpStatus: tally_result.type == "SERVICE_UNAVAILABLE" ? 503 : 500,
        message: tally_result.message
      });
    }

    const result = await CommonModel.updateMasterDetails({ table: MODULE_TABLE, data, where });
    if (!result.affectedRows) return { code: 2004, httpStatus: 404, message: "Dealer not found" };
    return successResponse(res, { code: 1002, httpStatus: 200, message: "Ledger Created in tally ", data: { dealer } });
  } catch (error) {
    console.error(error);
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const history = async (req, res) => {
  try {
    const { id: dealer_id = null } = req.params;

    if (!dealer_id) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "dealer_id is required"
      });
    }
    const rows = await DealerModel.getDealerHistory(dealer_id);

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: rows }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
