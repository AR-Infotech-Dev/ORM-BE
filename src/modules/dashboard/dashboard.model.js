import { isAdminRole } from '#shared/utils/role.utils.js';

export const getDashboardOverview = async (user = {}, filter = {}) => {
  const [] = await Promise.all([]);

  return {
    role: user?.role_slug || 'user',
    scope: isAdminRole(user?.role_slug) ? 'admin' : 'user'
  };
};

import { query, DB_PREFIX } from '#config/database.js';

const monthStart = "DATE_FORMAT(UTC_TIMESTAMP() + INTERVAL 330 MINUTE, '%Y-%m-01')";
const orderScope = "company_id = ? AND dealer_id = ? AND status <> 'delete'";

export const getDealerOrders = ({ company_id, dealer_id }) =>
  query(
    `SELECT COUNT(*) AS total, COUNT(CASE WHEN order_status = 'waiting' THEN 1 END) AS pending,
            COUNT(CASE WHEN order_date >= ${monthStart}
                       AND order_date < DATE_ADD(${monthStart}, INTERVAL 1 MONTH) THEN 1 END) AS monthly
     FROM ${DB_PREFIX}orders WHERE ${orderScope}`,
    [company_id, dealer_id]
  );

export const getRecentOrders = ({ company_id, dealer_id }) =>
  query(
    `SELECT order_id, order_no, dealer_name, total_amount, order_status, order_date, expected_delivery_date
     FROM ${DB_PREFIX}orders WHERE ${orderScope}
     ORDER BY order_date DESC, order_id DESC LIMIT 5`,
    [company_id, dealer_id]
  );

export const getOrderStatusCounts = ({ company_id, dealer_id }) =>
  query(
    `SELECT order_status, COUNT(*) AS quantity
     FROM ${DB_PREFIX}orders WHERE ${orderScope}
       AND order_date >= DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) - INTERVAL 29 DAY
       AND order_date < DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) + INTERVAL 1 DAY
     GROUP BY order_status`,
    [company_id, dealer_id]
  );

export const getDealerInvoices = ({ company_id, dealer_id }) =>
  query(
    `SELECT FLOOR((DAY(invoice_date) - 1) / 7) AS bucket, COUNT(*) AS quantity, SUM(total_amount) AS amount
     FROM ${DB_PREFIX}invoices
     WHERE company_id = ? AND dealer_id = ? AND status = 'active'
       AND invoice_status = 'active' AND tally_sync_status = 'synced'
       AND invoice_date >= ${monthStart} AND invoice_date < DATE_ADD(${monthStart}, INTERVAL 1 MONTH)
     GROUP BY bucket`,
    [company_id, dealer_id]
  );

const productFields = `p.product_id, p.product_name, p.item_code, p.product_images,
  p.sale_price, p.unit, p.track_stock, COALESCE(s.available_qty, 0) AS available_stock`;

const productStock = `LEFT JOIN ${DB_PREFIX}stock s ON s.company_id = p.company_id
  AND s.product_id = p.product_id AND s.warehouse_id = 0`;

const productLimit = limit => (Number.isSafeInteger(limit) && limit > 0 ? limit : 5);

export const getFrequentlyOrderedProducts = ({ company_id, dealer_id, limit = 5 }) =>
  query(
    `SELECT ${productFields}, f.order_count, f.total_quantity, f.total_amount, p.company_id, p.product_type, p.tax_rate, p.discount
     FROM (
       SELECT o.company_id, oi.product_id, COUNT(DISTINCT o.order_id) AS order_count,
              SUM(oi.qty) AS total_quantity, SUM(oi.amount) AS total_amount
       FROM ${DB_PREFIX}orders o
       JOIN ${DB_PREFIX}order_items oi ON oi.company_id = o.company_id AND oi.order_id = o.order_id
       WHERE o.company_id = ? AND o.dealer_id = ? AND o.status <> 'delete'
         AND o.order_status IN ('confirmed', 'packed', 'invoiced')
         AND o.order_date >= DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) - INTERVAL 89 DAY
         AND o.order_date < DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) + INTERVAL 1 DAY
       GROUP BY o.company_id, oi.product_id
     ) f
     JOIN ${DB_PREFIX}products p ON p.company_id = f.company_id AND p.product_id = f.product_id
     JOIN ${DB_PREFIX}categories cat ON p.product_type = cat.category_id AND p.product_id = f.product_id
     ${productStock}
     WHERE p.status = 'active'
     ORDER BY f.order_count DESC, f.total_quantity DESC, p.product_id DESC
     LIMIT ${productLimit(limit)}`,
    [company_id, dealer_id]
  );

export const getNewProducts = ({ company_id, limit = 5 }) =>
  query(
    `SELECT ${productFields}, p.company_id, p.tax_rate, p.discount, p.created_date
     FROM ${DB_PREFIX}products p
     ${productStock}
     WHERE p.company_id = ? AND p.status = 'active'
     ORDER BY p.created_date DESC, p.product_id DESC
     LIMIT ${productLimit(limit)}`,
    [company_id]
  );

export const getDealerSalesman = ({ company_id, dealer_id }) =>
  query(
    `SELECT u.name, u.email, u.contactNo AS phone, u.whatsappNo AS whatsapp, u.country_code
     FROM ${DB_PREFIX}dealers d
     JOIN ${DB_PREFIX}users u ON u.user_id = d.assigned_salesman AND u.company_id = d.company_id
     WHERE d.company_id = ? AND d.dealer_id = ? AND d.status = 'active' AND u.status = 'active'
     LIMIT 1`,
    [company_id, dealer_id]
  );
