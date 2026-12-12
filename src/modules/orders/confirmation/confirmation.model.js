import { query, DB_PREFIX } from "#config/database.js";

const canApproveCompanyOrders = (user = {}) =>
  ["owner", "admin", "super_admin", "superadmin", "administrator"].includes(String(user.role_slug || "").toLowerCase());

export const getApproverSalesPersonIds = async (user = {}) => {
  if (canApproveCompanyOrders(user)) return null;
  if (!user?.user_id || !user?.company_id) return [];

  const rows = await query(
    `WITH RECURSIVE team AS (
       SELECT user_id
       FROM ${DB_PREFIX}users
       WHERE user_id = ? AND company_id = ?
       UNION ALL
       SELECT child.user_id
       FROM ${DB_PREFIX}users child
       INNER JOIN team parent ON child.reporting_to = parent.user_id
       WHERE child.company_id = ? AND child.status = 'active'
     )
     SELECT user_id FROM team WHERE user_id <> ?`,
    [user.user_id, user.company_id, user.company_id, user.user_id]
  );

  return rows.map((row) => row.user_id);
};

export const getApprovalOrder = async ({ orderId, user }) => {
  const where = ["o.order_id = ?", "o.status <> 'delete'"];
  const values = [orderId];

  if (user?.company_id) {
    where.push("o.company_id = ?");
    values.push(user.company_id);
  }

  const allowedSalesPeople = await getApproverSalesPersonIds(user);
  if (Array.isArray(allowedSalesPeople)) {
    if (!allowedSalesPeople.length) return null;
    where.push(`o.sales_person IN (${allowedSalesPeople.map(() => "?").join(",")})`);
    values.push(...allowedSalesPeople);
  }

  const rows = await query(
    `SELECT o.order_id, o.company_id, o.order_status, o.remarks, o.sales_person
     FROM ${DB_PREFIX}orders o
     WHERE ${where.join(" AND ")}
     LIMIT 1`,
    values
  );

  return rows[0] || null;
};
