import { validateBody } from "#shared/utils/bodyValidator.js";
import { getLastOrderNoByPattern, getOrderNoSettings } from "./orders.model.js";
import { allowedStatuses, DEFAULT_ORDER_PADDING, DEFAULT_ORDER_PREFIX } from "./orders.constants.js";
import { generateAutoNumber } from "#shared/utils/autoNumber.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";

const orderValidationRules = {
  order_id: { label: "Order ID", type: "number" },
  order_no: { label: "Order No" },
  company_id: { label: "Company Id", type: "number" },
  dealer_id: { label: "Customer", type: "number", required: true },
  order_date: { label: "Order Date", required: true },
  order_status: { label: "Order Status" },
  subtotal: { label: "Subtotal", type: "number" },
  tax_amount: { label: "Tax Amount", type: "number" },
  total_amount: { label: "Total Amount", type: "number" },
  status: { label: "Status" },
  created_by: { label: "Created By", type: "number" },
  modified_by: { label: "Modified By", type: "number" }
};
const toNumber = (value, fallback = 0) => {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : fallback;
};
const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const firstValidString = (...values) => {
  const value = values.find((item) => item !== undefined && item !== null && String(item).trim() !== "");
  return value === undefined ? null : String(value).trim();
};
export const normalizePayload = (body = {}, user = {}) => {
  const order = body.order && typeof body.order === "object" ? body.order : body;
  const items = Array.isArray(body.items) ? body.items : [];
  // ITEMS
  const normalizedItems = items
    .map((item) => {
      const productId = toNumber(item.product_id, 0);
      const itemId =
        item.item_id === undefined || item.item_id === null || item.item_id === ""
          ? null
          : toNumber(item.item_id, Number.NaN);
      const qty = toNumber(item.qty ?? item.order_qty, 0);
      const rate = toNumber(item.rate ?? item.unit_rate ?? item.unitRate, 0);
      const discount = toNumber(item.discount, 0);
      const gst = toNumber(item.gst ?? item.tax_rate, 0);
      const itemName = firstValidString(item.item_name, item.product_name, item.product, item.name);
      // CALCULATIONS
      const grossAmount = qty * rate;
      const discountAmount = grossAmount * (discount / 100);
      const taxableAmount = Math.max(grossAmount - discountAmount, 0);
      const taxAmount = roundMoney(taxableAmount * (gst / 100));
      const amount = roundMoney(taxableAmount + taxAmount);

      return {
        item_id: itemId,
        product_id: productId,
        item_name: itemName || "",
        qty,
        unit: firstValidString(item.unit),
        rate,
        discount,
        amount,
        tax_amount: taxAmount,
        gst
      };
    })
    .filter((item) => item.product_id > 0 || item.item_id !== null);
  const validItems = normalizedItems;

  const subtotal = validItems.reduce((total, item) => {
    const grossAmount = toNumber(item.qty) * toNumber(item.rate);
    const discountAmount = grossAmount * (toNumber(item.discount) / 100);
    const taxableAmount = Math.max(grossAmount - discountAmount, 0);
    return total + roundMoney(taxableAmount);
  }, 0);

  const calculatedTax = roundMoney(validItems.reduce((total, item) => total + toNumber(item.tax_amount), 0));
  const calculatedValue = roundMoney(validItems.reduce((total, item) => total + toNumber(item.amount), 0));
  const grandTotal = calculatedValue;

  const normalizedOrder = {
    order_id: order.order_id || null,
    dealer_id: toNumber(order.dealer_id, 0),
    order_date: order.order_date,
    expected_delivery_date: order.expected_delivery_date,
    subtotal: roundMoney(subtotal),
    tax_amount: calculatedTax,
    total_amount: grandTotal,
    company_id: toNumber(order.company_id || user?.company_id, 0),
    order_status: String(order.order_status ?? "draft")
      .trim()
      .toLowerCase(),
    payment_terms: order.payment_terms || "",
    billing_address: order.billing_address || "",
    delivery_address: order.delivery_address || "",
    status: "active"
  };
  const orderNo = firstValidString(order.order_no);
  if (orderNo) normalizedOrder.order_no = orderNo;

  return { order: normalizedOrder, items: validItems };
};
export const validateOrderPayload = (order, items) => {
  if (!allowedStatuses.includes(order.order_status)) return "Booking status must be draft or waiting";
  const validation = validateBody(order, orderValidationRules);
  if (!validation.isValid) {
    return validation.message;
  }

  if (!items.length) return "Add at least one product before saving the order";
  if (items.some((item) => !Number.isSafeInteger(item.product_id) || item.product_id <= 0)) {
    return "Select a valid product for every order line";
  }
  if (
    items.some(
      (item) =>
        item.item_id !== null &&
        item.item_id !== undefined &&
        (!Number.isSafeInteger(item.item_id) || item.item_id <= 0)
    )
  ) {
    return "Order item identifier is invalid";
  }
  if (items.some((item) => item.qty <= 0)) return "Product quantity must be greater than zero";
  if (items.some((item) => item.rate < 0)) return "Product rate cannot be negative";
  if (items.some((item) => item.discount < 0 || item.discount > 100)) {
    return "Discount must be between 0 and 100 percent";
  }
  if (items.some((item) => item.gst < 0)) return "GST rate cannot be negative";

  return "";
};
const escapeRegExp = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const getOrderNumberLookupPattern = (prefix = "") => {
  const safePrefix = escapeRegExp(prefix);
  return `^${safePrefix}-([0-9]+|[0-9]{4}[0-9]{2}[0-9]{2}-[0-9]+|[0-9]{4}[0-9]{2}-[0-9]+|[0-9]{4}[A-Z]{3}[0-9]{2}-[0-9]+|[0-9]{4}[A-Z]{3}-[0-9]+|[0-9]{2}[A-Z]{3}[0-9]{4}-[0-9]+|[A-Z]{3}[0-9]{4}-[0-9]+)$`;
};
export const buildOrderNumber = async ({ settings = {}, date = new Date() } = {}) => {
  const includeYear = !["n", "no", "false", "0"].includes(
    String(settings.order_include_year ?? "Y")
      .trim()
      .toLowerCase()
  );
  return generateAutoNumber({
    prefix: settings.order_prefix || DEFAULT_ORDER_PREFIX,
    padding: settings.order_number_padding || DEFAULT_ORDER_PADDING,
    reset: settings.reset_preference,
    format: includeYear ? "{PREFIX}-{DD}{MON}{YYYY}-{SEQ}" : "{PREFIX}-{SEQ}",
    date,
    getLastNumber: ({ prefix, resetKey, scopeStart, scopeEnd }) =>
      getLastOrderNoByPattern({
        prefix,
        company_id: settings.company_id,
        resetKey: includeYear ? resetKey : "",
        plainPattern: includeYear ? getOrderNumberLookupPattern(prefix) : "",
        scopeStart: includeYear ? scopeStart : "",
        scopeEnd: includeYear ? scopeEnd : ""
      })
  });
};
export const generateOrderNumber = async ({ companyId = null } = {}) => {
  const settings = await getOrderNoSettings(companyId);
  return buildOrderNumber({
    settings: {
      ...settings,
      company_id: settings.company_id || companyId || null
    }
  });
};
export const isDealerUser = (user = {}) =>
  ["dealer", "dealer_user"].includes(String(user.role_slug || "").toLowerCase());

// HELPERS REQUIRED FOR UPDATE ORDER STATUS
export const getActionConfig = (action = "") => {
  const normalizedAction = String(action || "")
    .trim()
    .toLowerCase()
    .replace(/-/g, "_");
  const actionMap = {
    confirm: {
      nextStatus: "confirmed",
      message: "Order confirmed successfully",
      requireReason: false
    },
    hold: {
      nextStatus: "hold",
      message: "Order put on hold",
      requireReason: true
    },
    reject: {
      nextStatus: "rejected",
      message: "Order rejected",
      requireReason: true
    },
    send_back: {
      nextStatus: "draft",
      message: "Order sent back to sales",
      requireReason: true
    }
  };

  return actionMap[normalizedAction] || null;
};
export const buildActionRemarks = ({ currentRemarks = "", nextStatus, remarks = "" }) => {
  const note = String(remarks || "").trim();
  if (!note) return currentRemarks || "";
  return `${currentRemarks || ""}\n[${String(nextStatus).toUpperCase()} ${toMysqlDateTime()}] ${note}`.trim();
};
export const canApproveCompanyOrders = (user = {}) =>
  ["owner", "admin", "super_admin", "superadmin", "administrator"].includes(String(user.role_slug || "").toLowerCase());
