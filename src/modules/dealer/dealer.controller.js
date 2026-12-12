import * as CommonModel from '#shared/models/common.model.js';
import { successResponse, failureResponse } from '#shared/utils/apiResponse.js';
import { prepareFilterData } from '#shared/utils/filter.builder.js';
import { toMysqlDateTime } from '#shared/utils/dateTime.js';
import { validateBody } from '#shared/utils/bodyValidator.js';
import { isSuperAdminRole as isSuperAdmin, isAdminRole } from '#shared/utils/role.utils.js';
import { env } from '#config/env.js';
import { getDbPool } from '#config/database.js';
import { runWithDb } from '#config/db.context.js';
import { getLoginAccess } from '#modules/users/users.controller.js';
import { generateUsername } from '#shared/utils/userNames.js';

const MODULE_TABLE = 'dealers';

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
    table: 'company_master',
    alias: 'dc',
    column: 'company_name',
    key2: 'company_id',
    select: ''
  },
  created_by: {
    table: 'users',
    alias: 'ad',
    column: 'name',
    key2: 'user_id',
    select: ''
  },
  assigned_salesman: {
    table: 'users',
    alias: 'asd',
    column: 'name',
    key2: 'user_id',
    select: ''
  },
  modified_by: {
    table: 'users',
    alias: 'am',
    column: 'name',
    key2: 'user_id',
    select: ''
  }
};

const dealerValidationRules = {
  dealer_id: { label: 'Dealer ID', type: 'number' },
  name: { label: 'Dealer Name', required: true },
  code: { label: 'Dealer Code' },
  mobile: { label: 'Mobile', type: 'number' },
  email: { label: 'E-mail' },
  gstin: { label: 'GST IN', Type: 'varchar' },
  credit_limit: { label: 'Credit limit', type: 'number' },
  address: { label: 'Address', type: 'varchar' },
  created_date: { label: 'Created date', type: 'number' },
  modified_date: { label: 'Modify date', type: 'number' },
  status: { label: 'status', type: 'enum' },
  company_id: { label: 'Company', type: 'number' },
  created_by: { label: 'Created By', type: 'number' },
  modified_by: { label: 'Modified By', type: 'number' },
  assigned_salesman: { label: 'Assigned by', type: 'varchar' },
  dealer_type: { label: 'Type', type: 'varchar', required: true },
  pan_number: { label: 'Pan', type: 'string' }
};

export const list = async (req, res) => {
  try {
    const {
      page = 1,
      searchText = '',
      getAll = 'N',
      type = 'list',
      orderBy = 'created_date',
      order = 'DESC',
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
        searchColumns: ['t.name', 't.code', 't.mobile']
      },
      default_columns,
      custom_columns
    });

    const { select, where, values, join, other } = filterData;

    if (req.user.company_id) {
      where.push('t.company_id = ?');
      values.push(req.user.company_id);
    }

    const total = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where,
      values,
      join,
      other
    });
    const requestCount = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where: ['t.approval_status = ?', 't.company_id = ?'],
      values: ['pending', req.user.company_id],
      join,
      other
    });

    const totalPages = Math.ceil(total / limit);
    const end = Math.min(start + limit, total);

    if (type === 'requests') {
      where.push('t.approval_status = ?');
      values.push('pending');
    } else {
      where.push('t.approval_status = ?');
      values.push('approved');
    }
    const dealerDetails = await CommonModel.GetMasterListDetails({
      select,
      table: MODULE_TABLE,
      where,
      values,
      limit: getAll === 'Y' ? '' : limit,
      start,
      join,
      other
    });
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
      case 'PUT': {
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

      case 'POST': {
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

      case 'GET': {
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

        const details = await CommonModel.getMasterDetails(MODULE_TABLE, '*', where);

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
    const { action = '', ids = [] } = req.body;

    if (action.trim().toLowerCase() !== 'delete') {
      return failureResponse(res, {
        code: 2000,
        httpStatus: 400,
        message: 'Invalid action'
      });
    }

    if (!Array.isArray(ids) || !ids.length) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: 'ids are required'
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
export const authoriseUser = async (req, res) => {
  let connection;
  let transactionStarted = false;
  try {
    const { id: dealer_id = null, approval_status = null } = req.params;
    const isApproving = String(approval_status).trim().toLowerCase() === 'approved';
    const validationRules = isApproving
      ? {
          ...dealerValidationRules,
          assigned_salesman: {
            ...dealerValidationRules.assigned_salesman,
            label: 'Assigned salesman',
            required: true
          }
        }
      : dealerValidationRules;
    const validation = validateBody(req.body, validationRules);
    if (!validation.isValid) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: validation.message
      });
    }
    const data = validation.data;
    connection = await getDbPool().getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const where = { dealer_id };
    if (req.user.company_id) {
      where.company_id = req.user.company_id;
    }

    data.modified_by = req.user.user_id;
    data.modified_date = toMysqlDateTime();
    data.approval_status = approval_status;
    const result = await runWithDb(connection, async () => {
      if (isApproving) {
        const user_name = generateUsername('DEALER');
        const getLoginAccessResult = await getLoginAccess({
          data: {
            ...data,
            role_slug: 'dealer',
            reference_module: 'dealer',
            reference_id: dealer_id,
            company_id: req.user.company_id,
            user_name: user_name
          },
          createdBy: req.user.user_id
        });
        if (!getLoginAccessResult.success) {
          return {
            success: false,
            code: 2009,
            httpStatus: getLoginAccessResult.httpStatus || 500,
            message: getLoginAccessResult.message || getLoginAccessResult.error || 'Error while creating login access'
          };
        }
        data.user_id = getLoginAccessResult.user_id;
        data.code = user_name;
      }
      const result = await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: { ...data },
        where
      });
      if (!result.affectedRows) {
        return {
          success: false,
          code: 2004,
          httpStatus: 404,
          message: 'Dealer not found'
        };
      }
      return { success: true };
    });

    if (!result.success) {
      await connection.rollback();
      transactionStarted = false;
      return failureResponse(res, {
        code: result.code,
        httpStatus: result.httpStatus,
        message: result.message
      });
    }

    await connection.commit();
    transactionStarted = false;
    return successResponse(res, {
      code: 1002,
      httpStatus: 200,
      message: `Dealer ${approval_status} successfully`,
      data: []
    });
  } catch (error) {
    if (connection && transactionStarted) {
      await connection.rollback();
    }
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  } finally {
    connection?.release();
  }
};

export const history = async (req, res) => {
  try {
    const { id:dealer_id = null} = req.params;

    if (!dealer_id) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: 'dealer_id is required'
      });
    }
    const select = `
      t.*,
      cb.name AS changed_by_name,
      CASE
        WHEN t.field_name = 'assigned_salesman' THEN COALESCE(as_old.name, t.old_value)
        ELSE t.old_value
      END AS old_label,
      CASE
        WHEN t.field_name = 'assigned_salesman' THEN COALESCE(as_new.name, t.new_value)
        ELSE t.new_value
      END AS new_label`;
    const join = [
      {
        type: 'LEFT JOIN',
        table: 'users',
        alias: 'cb',
        key1: 'changed_by',
        key2: 'user_id'
      },
      {
        type: 'LEFT JOIN',
        table: 'users',
        alias: 'as_new',
        key1: 'new_value',
        key2: 'user_id'
      },
      {
        type: 'LEFT JOIN',
        table: 'users',
        alias: 'as_old',
        key1: 'old_value',
        key2: 'user_id'
      }
    ];

    const where = ['t.dealer_id = ?'];
    const values = [dealer_id];
    const other = {
      orderBy: 'id',
      order: 'DESC'
    };

    const rows = await CommonModel.GetMasterListDetails({
      select,
      table: 'dealer_history',
      where,
      values,
      join,
      other
    });
    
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
