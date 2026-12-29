import { DB_PREFIX, query } from "#config/database.js";

export const getProductsForTallyPreview = (companyId, lock = false) =>
  query(
    `SELECT product_id, product_name, item_code, tally_company_id, tally_guid FROM ${DB_PREFIX}products WHERE company_id = ? AND status <> 'delete' ${
      lock ? "FOR UPDATE" : ""
    }`,
    [companyId]
  );

export const getProductImagesForUpdate = (productId, companyId) =>
  query(
    `SELECT product_images FROM ${DB_PREFIX}products
     WHERE product_id = ? AND company_id = ? AND status <> 'delete' FOR UPDATE`,
    [productId, companyId]
  );

export const isSkuDuplicate = async ({ company_id, sku, exclude_product_id = null }) => {
  const cleanSku = String(sku ?? "").trim();
  if (!cleanSku) return false; // rikama SKU allow, duplicate check nako

  const where = ["company_id = ?", "LOWER(TRIM(sku)) = LOWER(?)", "status <> 'delete'"];
  const values = [company_id, cleanSku];

  if (exclude_product_id) {
    where.push("product_id <> ?");
    values.push(exclude_product_id);
  }

  const rows = await query(`SELECT product_id FROM ${DB_PREFIX}products WHERE ${where.join(" AND ")} LIMIT 1`, values);
  return rows.length > 0;
};

// Product + tyacha stock row (Phase 1: ek warehouse, warehouse_id = 0). Stock row nasel tar stock_id NULL yeto.
export const getProductWithStock = async ({ company_id, product_id }) => {
  const rows = await query(
    `SELECT t.*,
            sk.stock_id,
            sk.total_qty,
            sk.reserved_qty,
            sk.available_qty,
            sk.reorder_level AS stock_reorder_level
     FROM ${DB_PREFIX}products t
     LEFT JOIN ${DB_PREFIX}stock sk
       ON sk.product_id = t.product_id AND sk.company_id = t.company_id AND sk.warehouse_id = 0
     WHERE t.product_id = ? AND t.company_id = ?
     LIMIT 1`,
    [product_id, company_id]
  );
  return rows[0] || null;
};

// Ya product che kahi stock movement (ledger entry) zale ahet ka?
export const hasStockMovements = async ({ company_id, product_id }) => {
  const rows = await query(
    `SELECT ledger_id FROM ${DB_PREFIX}stock_ledger WHERE company_id = ? AND product_id = ? LIMIT 1`,
    [company_id, product_id]
  );
  return rows.length > 0;
};

export const getLastItemCodeByPattern = async ({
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
  const where = ["company_id = ?", "item_code LIKE ?"];
  const values = [company_id ?? null, resetKey ? `${prefix}-${resetKey}%` : `${prefix}-%`];

  if (plainPattern && scopeStart && scopeEnd) {
    where[1] = `(${where[1]} OR (item_code REGEXP ? AND DATE(created_date) BETWEEN ? AND ?))`;
    values.push(plainPattern, scopeStart, scopeEnd);
  }

  const sql = ` SELECT item_code FROM ${DB_PREFIX}products WHERE ${where.join(
    " AND "
  )} ORDER BY product_id DESC LIMIT 1 `;
  const rows = await query(sql, values);
  return rows?.[0]?.item_code || null;
};

export const getTallyProductTypes = (companyId) =>
  query(
    `SELECT c.category_id, c.categoryName FROM ${DB_PREFIX}categories c
     JOIN ${DB_PREFIX}categories p ON p.category_id = c.parent_id
     WHERE p.slug = 'product-types' AND c.status = 'active' AND p.status = 'active'
       AND (c.company_id = ? OR c.is_sys_category = 'yes')
     ORDER BY c.categoryName`,
    [companyId]
  );
export const getTallyProductUnits = (companyId) =>
  query(
    `SELECT c.category_id, c.categoryName FROM ${DB_PREFIX}categories c
     JOIN ${DB_PREFIX}categories p ON p.category_id = c.parent_id
     WHERE p.slug = 'product-units' AND c.status = 'active' AND p.status = 'active'
       AND (c.company_id = ? OR c.is_sys_category = 'yes')
     ORDER BY c.categoryName`,
    [companyId]
  );

export const getProductsForStockSync = (companyId, lock) =>
  query(
    `SELECT p.product_id, p.product_name, p.item_code, p.tally_company_id, p.tally_guid, p.unit, p.track_stock, p.status,
            s.warehouse_id, s.total_qty, s.reserved_qty
     FROM ${DB_PREFIX}products p
     LEFT JOIN ${DB_PREFIX}stock s ON s.product_id = p.product_id AND s.company_id = p.company_id
     WHERE p.company_id = ? AND p.status <> 'delete'
     ORDER BY p.product_id ${lock ? "FOR UPDATE" : ""}`,
    [companyId]
  );
