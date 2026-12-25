export const DEFAULT_ORDER_PREFIX = 'ORD';
export const DEFAULT_ORDER_PADDING = 3;
export const ALLOWED_RESET_PREFERENCES = ['none', 'daily', 'monthly', 'yearly'];
export const MODULE_TABLE = 'orders';
export const ORDERS_LINE_TABLE = 'order_items';
export const default_columns = {};
export const custom_columns = {
  order_status: {
    table: 'categories',
    alias: 'ct',
    column: 'categoryName',
    key2: 'slug',
    select: 'ct.cat_color as order_status_color'
  },
  company_id: {
    table: 'company_master',
    alias: 'dc',
    column: 'company_name',
    key2: 'company_id',
    select: ''
  },

  sales_person: {
    table: 'users',
    alias: 'sp',
    column: 'name',
    key2: 'user_id',
    select: ''
  },
  approved_by: {
    table: 'users',
    alias: 'ap',
    column: 'name',
    key2: 'user_id',
    select: ''
  },
  created_by: {
    table: 'users',
    alias: 'ad',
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
export const allowedStatuses = ['draft', 'waiting'];
export const allowedConfirmationStatuses = ['waiting', 'hold'];
export const allowedConfirmationActions = ['confirm', 'hold', 'reject', 'send_back', 'send-back'];

// SPECIFIC FOR PACKAGING
export const PACKABLE_STATUSES = ['confirmed'];
export const PACKED_STATUS = 'packed';
export const ALLOW_PARTIAL_PACKING = false;

