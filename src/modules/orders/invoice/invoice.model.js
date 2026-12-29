import { randomUUID } from "node:crypto";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { DB_PREFIX as db, query } from "#config/database.js";
import { applyDealerScope } from "#shared/models/hierarchy.model.js";
import { isDealerUser } from "../shared/orders.helper.js";

export async function saveInvoice(orderId, user, companyId, source = null, allocations = []) {
  const { company_id, user_id } = user;
  const [existing] = await query(`SELECT invoice_id FROM ${db}invoices WHERE company_id=? AND order_id=?`, [
    company_id,
    orderId
  ]);
  if (existing && source && !allocations.length) {
    throw Object.assign(new Error("Invoice lines could not be matched. Refresh preview."), { httpStatus: 409 });
  }
  if (existing) return existing.invoice_id;

  const result = await query(
    `INSERT INTO ${db}invoices
      (company_id, order_id, order_no, invoice_no, financial_year, invoice_date, due_date,
       dealer_id, dealer_name, dealer_gstin, company_gstin, billing_address, delivery_address,
       payment_terms, credit_days, gst_type, subtotal, tax_amount, total_amount, created_by,
       tally_sync_status, tally_company_id, tally_sync_key, invoice_source)
     SELECT o.company_id, o.order_id, o.order_no, COALESCE(?, CONCAT('INV-',o.order_no)),
       CONCAT(YEAR(o.order_date - INTERVAL 3 MONTH), '-', DATE_FORMAT(o.order_date + INTERVAL 9 MONTH,'%y')),
       o.order_date, DATE_ADD(o.order_date, INTERVAL COALESCE(CAST(d.credit_days AS CHAR),0) DAY),
       d.dealer_id, o.dealer_name, d.gstin, c.gstin, o.billing_address, o.delivery_address,
       o.payment_terms, COALESCE(CAST(d.credit_days AS CHAR),0),
       IF(IF(LENGTH(d.gstin)=15 AND LENGTH(c.gstin)=15, LEFT(d.gstin,2)<>LEFT(c.gstin,2),
          d.state<>'' AND c.state<>'' AND d.state<>c.state), 'igst','cgst_sgst'),
       o.subtotal, o.tax_amount, o.total_amount, ?, 'pending', ?, ?, ?
     FROM ${db}orders o
     JOIN ${db}company_master c ON c.company_id=o.company_id
     JOIN ${db}dealers d ON d.company_id=o.company_id AND d.dealer_id=o.dealer_id
     WHERE o.company_id=? AND o.order_id=? AND o.order_status IN ('confirmed','packed')`,
    [
      source?.invoice_no ?? null,
      user_id,
      companyId,
      source ? null : randomUUID(),
      source ? "tally" : "orm",
      company_id,
      orderId
    ]
  );
  if (!result.affectedRows) throw new Error("Invoice order unavailable");
  const id = result.insertId;
  let items;
  if (source) {
    if (!allocations.length) throw new Error("Invoice has no matched items");
    await query(`DELETE FROM ${db}invoice_items WHERE invoice_id=? AND company_id=?`, [id, company_id]);
    const itemIds = allocations.map((item) => item.item_id);
    const placeholders = itemIds.map(() => "?").join(",");
    const orderItems = await query(
      `SELECT l.item_id,l.product_id,l.item_name,l.unit,l.qty,l.rate,l.discount,l.gst,l.tax_amount
       FROM ${db}order_items l
       WHERE l.company_id=? AND l.order_id=? AND l.item_id IN (${placeholders})`,
      [company_id, orderId, ...itemIds]
    );
    const [invoiceHeader] = await query(`SELECT gst_type FROM ${db}invoices WHERE invoice_id=? AND company_id=?`, [
      id,
      company_id
    ]);
    const itemMap = new Map(orderItems.map((item) => [String(item.item_id), item]));
    const rows = allocations.map((allocation) => {
      const line = itemMap.get(String(allocation.item_id));
      if (!line) throw new Error("Invoice item is no longer available");
      const qty = Number(allocation.qty);
      const amount = Number(allocation.amount);
      const lineQty = Number(line.qty) || 1;
      const taxAmount = (Number(line.tax_amount || 0) * qty) / lineQty;
      const cgst = invoiceHeader?.gst_type === "igst" ? 0 : Math.round((taxAmount / 2) * 100) / 100;
      const sgst = invoiceHeader?.gst_type === "igst" ? 0 : taxAmount - cgst;
      const igst = invoiceHeader?.gst_type === "igst" ? taxAmount : 0;
      return [
        company_id,
        id,
        line.item_id,
        line.product_id,
        line.item_name,
        line.unit,
        qty,
        line.rate,
        Number(line.discount || 0),
        amount - taxAmount,
        Number(line.gst || 0),
        taxAmount,
        amount,
        cgst,
        sgst,
        igst
      ];
    });
    const values = rows.flatMap((row) => row);
    await query(
      `INSERT INTO ${db}invoice_items
        (company_id, invoice_id, order_item_id, product_id, item_name, unit, qty, rate,
         discount_percent, taxable_amount, gst_percent, tax_amount, amount, cgst_amount, sgst_amount, igst_amount)
       VALUES ${rows.map(() => "(" + Array(16).fill("?").join(",") + ")").join(",")}`,
      values
    );
    await query(
      `UPDATE ${db}invoices SET subtotal=?, tax_amount=?, total_amount=? WHERE invoice_id=? AND company_id=?`,
      [
        rows.reduce((sum, row) => sum + Number(row[9]), 0),
        rows.reduce((sum, row) => sum + Number(row[11]), 0),
        Number(source.amount),
        id,
        company_id
      ]
    );
    items = { affectedRows: rows.length };
  } else {
    items = await query(
      `INSERT INTO ${db}invoice_items
        (company_id, invoice_id, order_item_id, product_id, item_name, unit, qty, rate,
         discount_percent, taxable_amount, gst_percent, tax_amount, amount, cgst_amount, sgst_amount, igst_amount)
       SELECT i.company_id, i.invoice_id, l.item_id, l.product_id, l.item_name, l.unit, l.qty, l.rate,
         COALESCE(l.discount,0), l.amount-l.tax_amount, COALESCE(l.gst,0), l.tax_amount, l.amount,
         IF(i.gst_type='igst',0,ROUND(l.tax_amount/2,2)),
         IF(i.gst_type='igst',0,l.tax_amount-ROUND(l.tax_amount/2,2)),
         IF(i.gst_type='igst',l.tax_amount,0)
       FROM ${db}invoices i JOIN ${db}order_items l ON l.order_id=i.order_id AND l.company_id=i.company_id
       WHERE i.invoice_id=? AND i.company_id=?`,
      [id, company_id]
    );
  }
  if (!items.affectedRows) throw new Error("Invoice has no items");
  await query(
    `UPDATE ${db}invoices i JOIN (
       SELECT invoice_id, SUM(ROUND(qty*rate,2)-taxable_amount) discount_total,
         SUM(cgst_amount) cgst, SUM(sgst_amount) sgst, SUM(igst_amount) igst
       FROM ${db}invoice_items WHERE invoice_id=? AND company_id=? GROUP BY invoice_id
     ) s ON s.invoice_id=i.invoice_id JOIN ${db}orders o ON o.order_id=i.order_id AND o.company_id=i.company_id
     SET i.discount_amount=s.discount_total, i.cgst_amount=s.cgst, i.sgst_amount=s.sgst,
         i.igst_amount=s.igst, o.invoice_id=i.invoice_id`,
    [id, company_id]
  );
  if (source) {
    await query(
      `UPDATE ${db}invoices SET tally_master_id=?, tally_reference=?, tally_voucher_no=invoice_no,
        invoice_date=?, due_date=DATE_ADD(?, INTERVAL credit_days DAY),
        financial_year=CONCAT(YEAR(DATE_SUB(?,INTERVAL 3 MONTH)), '-', DATE_FORMAT(DATE_ADD(?,INTERVAL 9 MONTH),'%y')),
        tally_sync_status='synced', tally_synced_at=NOW()
       WHERE invoice_id=? AND company_id=?`,
      [source.master_id, source.reference, source.date, source.date, source.date, source.date, id, company_id]
    );
  }
  return id;
}

export async function getInvoiceSyncState(orderId, company) {
  const [row] = await query(
    `SELECT invoice_id, tally_sync_status, tally_request_id, tally_synced_at, tally_voucher_no
     FROM ${db}invoices WHERE company_id=? AND order_id=? LIMIT 1`,
    [company, orderId]
  );
  return row;
}

export async function claimInvoice(id, company, destination) {
  const result = await query(
    `UPDATE ${db}invoices SET tally_attempt=tally_attempt+IF(tally_sync_status='failed',1,0),
       tally_sync_status='syncing', tally_started_at=NOW(), tally_sync_error=NULL
     WHERE invoice_id=? AND company_id=? AND tally_company_id=? AND invoice_status='active' AND status='active'
       AND (tally_sync_status IN ('pending','failed') OR
           (tally_sync_status='syncing' AND tally_started_at < NOW()-INTERVAL 5 MINUTE))`,
    [id, company, destination]
  );
  if (!result.affectedRows) return null;
  const [row] = await query(
    `SELECT invoice_id, invoice_no, tally_attempt, tally_sync_key FROM ${db}invoices WHERE invoice_id=? AND company_id=?`,
    [id, company]
  );
  return row;
}

export async function finishInvoice(invoice, company, status, result, error = null) {
  const update = await query(
    `UPDATE ${db}invoices SET tally_sync_status=?, tally_request_id=COALESCE(?,tally_request_id),
       tally_voucher_no=?, tally_sync_error=?, tally_synced_at=IF(?='synced',NOW(),NULL)
     WHERE company_id=? AND invoice_id=? AND tally_attempt=? AND tally_sync_status='syncing'`,
    [
      status,
      result?.request_id || null,
      result?.voucher_number || null,
      error,
      status,
      company,
      invoice.invoice_id,
      invoice.tally_attempt
    ]
  );
  if (!update.affectedRows) throw new Error("Invoice sync attempt changed");
}

export async function readInvoices(user, { id, searchText, limit, offset, sort, direction, status, filters }) {
  const where = ["i.status='active'", "i.invoice_status='active'"];
  const values = [];
  await applyDealerScope(user, where, values);
  if (isDealerUser(user)) where.push("i.tally_sync_status='synced'");
  if (id) {
    where.push("i.invoice_id=?");
    values.push(id);
  }
  if (["pending", "syncing", "synced", "failed"].includes(status)) {
    where.push("i.tally_sync_status=?");
    values.push(status);
  }
  if (typeof searchText === "string" && searchText) {
    where.push("(i.invoice_no LIKE ? OR i.order_no LIKE ? OR i.dealer_name LIKE ? OR i.tally_voucher_no LIKE ?)");
    values.push(...Array(4).fill("%" + searchText + "%"));
  }
  const keys = [
    "invoice_no",
    "invoice_date",
    "order_no",
    "dealer_name",
    "total_amount",
    "tally_sync_status",
    "tally_voucher_no"
  ];
  if (Array.isArray(filters)) {
    const filter = prepareFilterData({ filters: filters.filter((f) => keys.includes(f.field)) });
    where.push(...filter.where.map((condition) => condition.replaceAll("t.", "i.")));
    values.push(...filter.values);
  }
  const from = `FROM ${db}invoices i JOIN ${db}dealers t ON t.company_id=i.company_id AND t.dealer_id=i.dealer_id
    ${id ? `LEFT JOIN ${db}company_master c ON c.company_id=i.company_id` : ""}
    WHERE ${where.join(" AND ")}`;
  if (id) {
    const [row] = await query(
      `SELECT i.*, c.company_name, c.company_address, c.city, c.state, c.zip, c.mobile_number ${from}`,
      values
    );
    if (!row) return null;
    const items = await query(
      `SELECT l.*, l.discount_percent AS discount, l.gst_percent AS gst, p.item_code, p.hsn_code, p.product_images
       FROM ${db}invoice_items l
       LEFT JOIN ${db}products p ON p.product_id=l.product_id AND p.company_id=l.company_id
       WHERE l.invoice_id=? AND l.company_id=? ORDER BY l.item_id`,
      [id, user.company_id]
    );
    return { ...row, items };
  }
  const column = keys.includes(sort) ? sort : "invoice_id";
  const [{ total }] = await query(`SELECT COUNT(*) total ${from}`, values);
  const rows = await query(
    `SELECT i.invoice_id,i.order_id,i.invoice_no,i.order_no,i.invoice_date,i.dealer_name,i.total_amount,
       i.tally_sync_status,i.tally_voucher_no,
       (i.tally_sync_status IN ('failed','pending') OR
       (i.tally_sync_status='syncing' AND i.tally_started_at < NOW()-INTERVAL 5 MINUTE)) retryable
     ${from} ORDER BY i.${column} ${direction === "ASC" ? "ASC" : "DESC"}, i.invoice_id DESC LIMIT ? OFFSET ?`,
    [...values, String(limit), String(offset)]
  );
  return { rows, total };
}

export async function getImportData(company, destination, invoices, lock) {
  const numbers = invoices.map((i) => i.invoice_no);
  const refs = invoices.map((i) => i.reference || "");
  const ids = invoices.map((i) => i.master_id || "");
  const slots = invoices.map(() => "?").join(",");
  const lines = await query(
    `SELECT o.order_id,o.order_no,o.order_status,o.invoice_id,o.total_amount,o.tally_sync_status,
       o.tally_push_type,d.name AS dealer,l.item_id,l.item_name,l.qty,l.unit,l.rate,l.amount,l.invoiced_qty,
       p.product_name,p.item_code,p.track_stock,s.reserved_qty
     FROM ${db}orders o
     JOIN ${db}dealers d ON d.dealer_id=o.dealer_id AND d.company_id=o.company_id
     JOIN ${db}order_items l ON l.order_id=o.order_id AND l.company_id=o.company_id
     JOIN ${db}products p ON p.product_id=l.product_id AND p.company_id=l.company_id
     LEFT JOIN ${db}stock s ON s.product_id=p.product_id AND s.company_id=p.company_id AND s.warehouse_id=0
     WHERE o.company_id=? AND o.status<>'delete' AND o.order_no IN (${slots})
     ORDER BY o.order_id,l.product_id ${lock ? "FOR UPDATE" : ""}`,
    [company, ...refs]
  );
  const existing = await query(
    `SELECT invoice_no,tally_voucher_no,tally_master_id,total_amount,dealer_name,tally_reference,tally_sync_status
     FROM ${db}invoices WHERE company_id=? AND (invoice_no IN (${slots}) OR
       (tally_company_id=? AND (tally_voucher_no IN (${slots}) OR tally_master_id IN (${slots}))))`,
    [company, ...numbers, destination, ...numbers, ...ids]
  );
  return { lines, existing };
}

export const markOrderInvoiced = async (company, id, allocations = []) => {
  for (const allocation of allocations) {
    await query(
      `UPDATE ${db}order_items
       SET invoiced_qty=LEAST(qty,COALESCE(invoiced_qty,0)+?)
       WHERE company_id=? AND order_id=? AND item_id=?`,
      [Number(allocation.qty), company, id, allocation.item_id]
    );
  }
  return query(
    `UPDATE ${db}orders o
     SET o.invoice_status=CASE
       WHEN NOT EXISTS (
         SELECT 1 FROM ${db}order_items l
         WHERE l.company_id=o.company_id AND l.order_id=o.order_id
           AND COALESCE(l.invoiced_qty,0) < l.qty
       ) THEN 'invoiced'
       WHEN EXISTS (
         SELECT 1 FROM ${db}order_items l
         WHERE l.company_id=o.company_id AND l.order_id=o.order_id
           AND COALESCE(l.invoiced_qty,0) > 0
       ) THEN 'partial'
       ELSE 'not_invoiced'
     END
     WHERE o.company_id=? AND o.order_id=?`,
    [company, id]
  );
};
