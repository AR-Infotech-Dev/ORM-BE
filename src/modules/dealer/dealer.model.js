import { applyDealerScope } from "#shared/models/hierarchy.model.js";
import * as CommonModel from "#shared/models/common.model.js";
import { query, DB_PREFIX } from "#config/database.js";
import { OPEN_STATUSES } from "./dealer.credit.service.js";

export const getOpenOrdersTotal = async ({ company_id, dealer_id, exclude_order_id = 0 }) => {
  const rows = await query(
    `SELECT COALESCE(SUM(total_amount), 0) AS open_total
     FROM ${DB_PREFIX}orders
     WHERE company_id = ? AND dealer_id = ?
       AND order_status IN (${OPEN_STATUSES.map(() => "?").join(",")})
       AND order_id <> ?`,
    [company_id, dealer_id, ...OPEN_STATUSES, exclude_order_id]
  );
  return Number(rows[0].open_total);
}; // Dealer row lock: transaction madhe vaparla pahije, nahitar lock lagat nahi.

export const getDealerForUpdate = async ({ company_id, dealer_id }) => {
  const rows = await query(
    `SELECT dealer_id, status, credit_limit, outstanding_amount
     FROM ${DB_PREFIX}dealers
     WHERE company_id = ? AND dealer_id = ?
     LIMIT 1
     FOR UPDATE`,
    [company_id, dealer_id]
  );
  return rows[0] || null;
};
// Lock nasleli read-only version (approval screen dakhvayla)

export const getDealerCredit = async ({ company_id, dealer_id }) => {
  const rows = await query(
    `SELECT dealer_id, status, credit_limit, outstanding_amount
     FROM ${DB_PREFIX}dealers WHERE company_id = ? AND dealer_id = ? LIMIT 1`,
    [company_id, dealer_id]
  );
  return rows[0] || null;
};

export const getDealerForApproval = async ({ dealer_id, company_id }) => {
  const [current] = await query(
    `SELECT * FROM ${DB_PREFIX}dealers WHERE dealer_id = ?${company_id ? " AND company_id = ?" : ""} FOR UPDATE`,
    company_id ? [dealer_id, company_id] : [dealer_id]
  );
  return current;
};

export const getDealerHistory = (dealer_id) => {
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
      type: "LEFT JOIN",
      table: "users",
      alias: "cb",
      key1: "changed_by",
      key2: "user_id"
    },
    {
      type: "LEFT JOIN",
      table: "users",
      alias: "as_new",
      key1: "new_value",
      key2: "user_id"
    },
    {
      type: "LEFT JOIN",
      table: "users",
      alias: "as_old",
      key1: "old_value",
      key2: "user_id"
    }
  ];

  const where = ["t.dealer_id = ?"];
  const values = [dealer_id];
  const other = {
    orderBy: "id",
    order: "DESC"
  };

  return CommonModel.GetMasterListDetails({
    select,
    table: "dealer_history",
    where,
    values,
    join,
    other
  });
};

export const saveTallyGroup = ({ company_id, companyId, name, parentId, syncedAt, user_id }) =>
  query(
    `INSERT INTO ${DB_PREFIX}tally_groups
     (company_id, tally_company_id, group_name, parent_group_id, last_synced_at, synced_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE group_id = LAST_INSERT_ID(group_id), parent_group_id = VALUES(parent_group_id),
     last_synced_at = VALUES(last_synced_at), synced_by = VALUES(synced_by)`,
    [company_id, companyId, name, parentId, syncedAt, user_id]
  );

export const getDealerColumns = async () => {
  return new Set((await query("SHOW COLUMNS FROM " + DB_PREFIX + "dealers")).map((row) => row.Field));
};

export const getTallyGroups = ({ company_id, companyId, lock }) =>
  query(
    `SELECT g.group_id, g.group_name, u.user_id, u.name AS salesman
     FROM ${DB_PREFIX}tally_groups g
     LEFT JOIN ${DB_PREFIX}users u ON u.user_id = g.assigned_user_id AND u.company_id = g.company_id
       AND u.status = 'active' AND u.roleID IN (SELECT roleID FROM ${DB_PREFIX}user_role_master WHERE slug = 'salesman')
     WHERE g.company_id = ? AND g.tally_company_id = ? ${lock ? "FOR UPDATE" : ""}`,
    [company_id, companyId]
  );

export const getExistingDealers = async ({ user, columns, lock }) => {
  const where = [];
  const values = [];
  await applyDealerScope(user, where, values);
  return query(
    `SELECT dealer_id, name, code, credit_limit, synced_to_tally,
      (${where.join(" AND ")}) AS visible${columns.has("tally_guid") ? ", tally_guid" : ""}
     FROM ${DB_PREFIX}dealers t WHERE company_id = ? AND status <> 'delete' ${lock ? "FOR UPDATE" : ""}`,
    [...values, user.company_id]
  );
};

export const updateCreditLimit = ({ company_id, dealerId, creditLimit, user_id }) =>
  query(
    `UPDATE ${DB_PREFIX}dealers SET credit_limit = ?, modified_by = ?, tally_synced_at = NOW()
     WHERE dealer_id = ? AND company_id = ? AND synced_to_tally = 'y'`,
    [creditLimit, user_id, dealerId, company_id]
  );

export const insertTallyDealer = ({ company_id, user_id, data, columns }) => {
  const extraFields = ["tally_guid", "tally_master_id", "contact_person"];
  const fields = Object.keys(data).filter((k) => !extraFields.includes(k) || columns.has(k));
  return query(
    `INSERT INTO ${DB_PREFIX}dealers
     (company_id, created_by, ${fields.join(", ")}, dealer_type, approval_status, synced_to_tally, tally_synced_at)
     VALUES (?, ?, ${fields.map(() => "?").join(", ")}, 'dealer', 'pending', 'y', NOW())`,
    [company_id, user_id, ...fields.map((k) => data[k])]
  );
};
