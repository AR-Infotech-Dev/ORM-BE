import { query, DB_PREFIX as db } from '#config/database.js'

const orderScope = "o.company_id = ? AND o.sales_person = ? AND o.status <> 'delete'"
const salesScope = `FROM ${db}invoices i
  JOIN ${db}orders o ON o.company_id = i.company_id AND o.order_id = i.order_id
  WHERE ${orderScope} AND i.status = 'active' AND i.invoice_status = 'active'`

export const dailyOrders = ({ ids, start, today }) => query(
  `SELECT DATE(o.order_date) AS day, COUNT(*) AS quantity FROM ${db}orders o
   WHERE ${orderScope} AND o.order_status NOT IN ('draft','cancelled','rejected')
     AND o.order_date >= ? AND o.order_date < DATE_ADD(?, INTERVAL 1 DAY)
   GROUP BY DATE(o.order_date)`, [...ids, start, today]
)

export const dailySales = ({ ids, start, today }) => query(
  `SELECT DATE(i.invoice_date) AS day, SUM(i.total_amount) AS amount ${salesScope}
   AND i.invoice_date >= ? AND i.invoice_date < DATE_ADD(?, INTERVAL 1 DAY)
   GROUP BY DATE(i.invoice_date)`, [...ids, start, today]
)

export const topDealers = ({ ids, month, today }) => query(
  `SELECT i.dealer_id, MAX(i.dealer_name) AS name, SUM(i.total_amount) AS amount ${salesScope}
   AND i.invoice_date >= ? AND i.invoice_date < DATE_ADD(?, INTERVAL 1 DAY)
   GROUP BY i.dealer_id ORDER BY amount DESC, i.dealer_id`, [...ids, month, today]
)

export const listOrders = ({ ids }, pending = false) => query(
  `SELECT o.order_id, o.order_no, o.dealer_name, o.order_date, o.total_amount, o.order_status
   FROM ${db}orders o WHERE ${orderScope}
   ${pending ? "AND o.order_status IN ('waiting','hold')" : ''}
   ORDER BY o.order_date DESC, o.order_id DESC ${pending ? '' : 'LIMIT 5'}`, ids
)

export const dealerBalances = ({ ids, today }) => query(
  `SELECT d.dealer_id, d.name, d.mobile, d.credit_limit, d.outstanding_amount,
          DATEDIFF(?, COALESCE(MAX(o.order_date), d.created_date)) AS idle_days,
          SUM(CASE WHEN o.order_status IN ('confirmed','packed') THEN o.total_amount ELSE 0 END) AS reserved
   FROM ${db}dealers d
   LEFT JOIN ${db}orders o ON o.company_id = d.company_id AND o.dealer_id = d.dealer_id
     AND o.status <> 'delete' AND o.order_status NOT IN ('draft','cancelled','rejected')
   WHERE d.company_id = ? AND d.assigned_salesman = ? AND d.status = 'active'
   GROUP BY d.dealer_id, d.name, d.mobile, d.credit_limit, d.outstanding_amount, d.created_date
   ORDER BY d.outstanding_amount DESC, d.dealer_id`, [today, ...ids]
)
