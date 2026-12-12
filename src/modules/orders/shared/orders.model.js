import { DB_PREFIX, query } from "#config/database.js";
// import * as CommonModel from "#shared/models/common.model.js";
// import { prepareFilterData } from "#shared/utils/filter.builder.js";
// import { MODULE_TABLE } from "./ticket.constants.js";
export const getLastOrderNoByPattern = async ({
  prefix,
  company_id,
  resetKey,
  plainPattern = "",
  scopeStart = "",
  scopeEnd = ""
}) => {
  if (!company_id || !prefix) {
    return null;
  }
  const where = ["company_id = ?", "order_no LIKE ?"];
  const values = [company_id ?? null, resetKey ? `${prefix}-${resetKey}%` : `${prefix}-%`];

  if (plainPattern && scopeStart && scopeEnd) {
    where[1] = `(${where[1]} OR (order_no REGEXP ? AND DATE(created_date) BETWEEN ? AND ?))`;
    values.push(plainPattern, scopeStart, scopeEnd);
  }

  const sql = ` SELECT order_no FROM ${DB_PREFIX}orders WHERE ${where.join(" AND ")} ORDER BY order_id DESC LIMIT 1 `;
  const rows = await query(sql, values);
  return rows?.[0]?.order_no || null;
};
