import { renderTemplate } from '#shared/utils/templateMaker.js';
import { htmlToPdfBuffer } from '#shared/utils/pdf.js';
import { invoicePdfData } from './invoice-pdf.utils.js';
import { readInvoices } from './invoice.model.js';
import { hasMenuAccess } from '#shared/utils/menuAccess.js';
import * as CommonModel from '#shared/models/common.model.js';
import { query, DB_PREFIX, withTransaction } from '#config/database.js';
import { successResponse, failureResponse } from '#shared/utils/apiResponse.js';
import { prepareFilterData } from '#shared/utils/filter.builder.js';
import { toMysqlDateTime } from '#shared/utils/dateTime.js';
import { env } from '#config/env.js';
import { generateOrderNumber, isDealerUser, normalizePayload, validateOrderPayload } from '../shared/orders.helper.js';
import { isSalesmanRole, isSuperAdminRole } from '#shared/utils/role.utils.js';
import { ORDERS_LINE_TABLE, MODULE_TABLE, default_columns, custom_columns } from '../shared/orders.constants.js';
import { saveOrderItems, validateOrderProducts } from '../shared/orders.model.js';

export const list = async (req, res) => {
  try {
    const {
      page = 1,
      tab = 'confirmed',
      searchText = '',
      getAll = 'N',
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
        searchColumns: ['order_no', 'dealer_name']
      },
      default_columns,
      custom_columns
    });

    const { select, where, values, join, other } = filterData;
    where.push("t.status <> 'delete'");

    if (!isSuperAdminRole(req.user) && req.user.company_id) {
      where.push('t.company_id = ?');
      values.push(req.user.company_id);
    }

    if (isSalesmanRole(req.user) && req.user.user_id) {
      where.push('t.sales_person = ?');
      values.push(req.user.user_id);
    }

    if (isDealerUser(req.user) && req.user.reference_id) {
      where.push('t.dealer_id = ?');
      values.push(req.user.reference_id);
    }
    if (tab) {
      where.push(`t.order_status IN ('${tab}')`);
      values.push(...tab);
    }

    const total = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where,
      values,
      join,
      other
    });

    const totalPages = Math.ceil(total / limit);
    const end = Math.min(start + limit, total);

    const orderList = await CommonModel.GetMasterListDetails({
      select,
      table: MODULE_TABLE,
      where,
      values,
      limit: getAll === 'Y' ? '' : limit,
      start,
      join,
      other
    });

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: orderList,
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

export const getOrderDetails = async (req, res) => {
  try {
    const method = req.method.toUpperCase();
    const { id: order_id = null } = req.params;
    const userId = req.user.user_id;

    switch (method) {
      case 'PUT': {
        const { order, items } = normalizePayload(req.body, req.user);

        const payloadError = validateOrderPayload(order, items);
        if (payloadError) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: payloadError
          });
        }
        const productError = await validateOrderProducts({
          items,
          companyId: req.user.company_id
        });
        if (productError)
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: productError
          });
        const data = { ...order, company_id: req.user.company_id };
        if (isDealerUser(req.user)) {
          if (!req.user.reference_id) {
            return failureResponse(res, {
              code: 2001,
              httpStatus: 400,
              message: 'Dealer login is not linked to a dealer record'
            });
          }
          data.dealer_id = req.user.reference_id;
        }
        const dealerDetails = await CommonModel.getMasterDetails(
          'dealers',
          'dealer_id,name,assigned_salesman,status,company_id',
          { dealer_id: data.dealer_id }
        );
        if (
          !dealerDetails?.length ||
          dealerDetails[0].status !== 'active' ||
          String(dealerDetails[0].company_id) !== String(req.user.company_id)
        ) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: 'Select an active dealer from your company'
          });
        }
        const dealerName = dealerDetails?.[0]?.name || '-';

        const orderNO = await generateOrderNumber({
          companyId: data.company_id
        });

        delete data.order_id;
        data.dealer_name = dealerName;
        data.order_no = orderNO;
        data.created_by = userId;
        data.sales_person = isDealerUser(req.user) ? dealerDetails[0].assigned_salesman : userId;
        data.created_date = toMysqlDateTime();
        const result = await withTransaction(async () => {
          const orderResult = await CommonModel.saveMasterDetails({
            table: MODULE_TABLE,
            data
          });
          await saveOrderItems({
            orderId: orderResult.insertId,
            companyId: data.company_id,
            userId,
            items
          });
          return orderResult;
        });
        return successResponse(res, {
          code: 1001,
          httpStatus: 201,
          data: { insertId: result.insertId, order_id: result.insertId },
          message: 'Order created successfully'
        });
      }

      case 'POST': {
        if (!order_id) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        const { order, items } = normalizePayload(req.body, req.user);
        const payloadError = validateOrderPayload(order, items);
        if (payloadError) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: payloadError
          });
        }
        const productError = await validateOrderProducts({
          items,
          companyId: req.user.company_id
        });
        if (productError)
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: productError
          });
        const where = {
          order_id,
          company_id: req.user.company_id,
          created_by: userId,
          order_status: 'draft'
        };
        if (isDealerUser(req.user)) where.dealer_id = req.user.reference_id;
        const data = { ...order };
        delete data.order_id;
        delete data.company_id;
        delete data.created_by;
        delete data.created_date;
        data.modified_by = userId;
        data.modified_date = toMysqlDateTime();
        const result = await withTransaction(async () => {
          const lockConditions = Object.keys(where).map(field => `${field} = ?`);
          const existingOrder = await query(
            `SELECT order_id FROM ${DB_PREFIX}${MODULE_TABLE}
             WHERE ${lockConditions.join(' AND ')}
             FOR UPDATE`,
            Object.values(where)
          );
          if (!existingOrder?.length) return null;

          const updateResult = await CommonModel.updateMasterDetails({
            table: MODULE_TABLE,
            data,
            where
          });
          await saveOrderItems({
            orderId: order_id,
            companyId: req.user.company_id,
            userId,
            items
          });
          return updateResult;
        });
        if (!result) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        return successResponse(res, {
          code: 1002,
          httpStatus: 200,
          data: { order_id },
          message: 'Order updated successfully'
        });
      }

      case 'GET': {
        if (!order_id) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        const where = { order_id, company_id: req.user.company_id };
        if (isSalesmanRole(req.user)) where.sales_person = req.user.user_id;
        if (isDealerUser(req.user)) where.dealer_id = req.user.reference_id;
        const details = await CommonModel.getMasterDetails(MODULE_TABLE, '*', where);
        if (!details.length) {
          return failureResponse(res, { code: 2004, httpStatus: 404 });
        }
        const items = await query(
          `SELECT oi.*, p.product_name, p.sale_price, p.tax_rate, p.unit, ct.categoryName as product_unit
           FROM ${DB_PREFIX}${ORDERS_LINE_TABLE} oi
           LEFT JOIN ${DB_PREFIX}products p ON oi.product_id = p.product_id
           LEFT JOIN ${DB_PREFIX}categories ct ON p.unit = ct.category_id
           WHERE oi.order_id = ?
           ORDER BY oi.item_id ASC`,
          [order_id]
        );
        return successResponse(res, {
          code: 1004,
          httpStatus: 200,
          data: { data: { ...details[0], items } }
        });
      }
      default:
        return failureResponse(res, { code: 2000, httpStatus: 405 });
    }
  } catch (error) {
    const httpStatus = error.httpStatus || 500;
    return failureResponse(res, {
      code: httpStatus === 400 ? 2001 : 2008,
      httpStatus,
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

    const where = { order_id: ids };
    // if (!isSuperAdmin(req.user) && req.user.company_id) {
    //   where.company_id = req.user.company_id;
    // }

    const placeholders = ids.map(() => '?').join(',');
    const orderParams = ['delete', req.user.user_id, toMysqlDateTime(), ...ids];
    let orderSql = `UPDATE ${DB_PREFIX}${MODULE_TABLE} SET status = ?, modified_by = ?, modified_date = ? WHERE order_id IN (${placeholders})`;

    // if (!isSuperAdmin(req.user) && req.user.company_id) {
    //   orderSql += " AND company_id = ?";
    //   orderParams.push(req.user.company_id);
    // }

    await query(orderSql, orderParams);

    await query(
      `UPDATE ${DB_PREFIX}${ORDERS_LINE_TABLE} SET modified_by = ?, modified_date = ? WHERE order_id IN (${placeholders})`,
      [req.user.user_id, toMysqlDateTime(), ...ids]
    );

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

export const history = async (req, res) => {
  try {
    const { id: order_id = null } = req.params;

    if (!order_id) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: 'order_id is required'
      });
    }
    const select = `
      t.*,
      cb.name AS changed_by_name,
      t.old_value as old_label ,
      t.new_value as new_label
     `;
    const join = [
      {
        type: 'LEFT JOIN',
        table: 'users',
        alias: 'cb',
        key1: 'changed_by',
        key2: 'user_id'
      }
    ];

    const where = ['t.order_id = ?'];
    const values = [order_id];
    const other = {
      orderBy: 'id',
      order: 'DESC'
    };

    const rows = await CommonModel.GetMasterListDetails({
      select,
      table: 'order_history',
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

export async function invoiceList (req, res) {
  try {
    const { searchText, filters, orderBy, order, status } = req.body || {};
    const page = Math.max(1, parseInt(req.body?.page, 10) || 1);
    const limit = Number(env.perPage) || 15;
    const offset = (page - 1) * limit;
    const { rows, total } = await readInvoices(req.user, {
      searchText,
      filters,
      status,
      limit,
      offset,
      sort: orderBy,
      direction: order
    });
    let canRetry = false;
    if (!isDealerUser(req.user) && rows.some(row => row.retryable)) {
      const menus = await CommonModel.getMasterDetails('menu_master', 'menu_id,parent_id,is_parent,status,module_name');
      const menu = menus.find(m => m.module_name === 'confirmation');
      canRetry = isSuperAdminRole(req.user) || hasMenuAccess(menu?.menu_id, menus, req.permissions, 'edit');
    }
    return successResponse(res, {
      data: {
        data: rows.map(({ retryable, ...row }) => ({ ...row, can_retry: Boolean(retryable && canRetry) })),
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
          start: rows.length ? offset + 1 : 0,
          end: Math.min(offset + limit, total)
        }
      }
    });
  } catch (error) {
    console.error(error);
    return failureResponse(res, { message: 'Unable to load invoices.' });
  }
}

export async function invoiceDetails (req, res) {
  try {
    const id = Number(req.params.id);
    const row = Number.isSafeInteger(id) && id > 0 && (await readInvoices(req.user, { id }));
    if (!row) return failureResponse(res, { httpStatus: 404, message: 'Invoice not found.' });
    const { subtotal, discount_amount, cgst_amount, sgst_amount, igst_amount, round_off, total_amount } = row;
    const summary = {
      subtotal: Number(subtotal) + Number(discount_amount),
      discount_amount,
      cgst_amount,
      sgst_amount,
      igst_amount,
      round_off,
      grand_total: total_amount
    };
    delete row.tally_sync_key;
    if (isDealerUser(req.user)) {
      delete row.tally_request_id;
      delete row.tally_sync_error;
      delete row.tally_company_id;
    }
    return successResponse(res, { data: { data: { ...row, summary } } });
  } catch (error) {
    console.error(error);
    return failureResponse(res, { message: 'Unable to load invoice.' });
  }
}

export async function invoicePdf (req, res) {
  try {
    const id = Number(req.params.id);
    const invoice = Number.isSafeInteger(id) && id > 0 && (await readInvoices(req.user, { id }));
    if (!invoice) return failureResponse(res, { httpStatus: 404, message: 'Invoice not found.' });
    if (invoice.tally_sync_status !== 'synced') {
      return failureResponse(res, { httpStatus: 409, message: 'Invoice sync is not complete.' });
    }
    const html = await renderTemplate('invoice', 'pdf', invoicePdfData(invoice));
    const pdf = await htmlToPdfBuffer(html);
    res.set('Cache-Control', 'private, no-store');
    return res
      .attachment('invoice-' + id + '.pdf')
      .type('application/pdf')
      .send(pdf);
  } catch (error) {
    console.error('Invoice PDF', error);
    return failureResponse(res, { message: 'Unable to generate invoice PDF.' });
  }
}
