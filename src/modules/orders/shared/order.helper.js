import * as CommonModel from "#shared/models/common.model.js";
import { validateBody } from "#shared/utils/bodyValidator.js";
import { getLastOrderNoByPattern } from "./orders.model.js";
import { ALLOWED_RESET_PREFERENCES, DEFAULT_ORDER_PADDING, DEFAULT_ORDER_PREFIX } from "../shared/orders.constants.js";

const allowedStatuses = ["draft", "waiting", "hold", "confirmed", "rejected", "dispatched", "delivered"];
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
const firstValidString = (...values) => {
  const value = values.find((item) => item !== undefined && item !== null && String(item).trim() !== "");
  return value === undefined ? null : String(value).trim();
};
const normalizeEnum = (value, allowedValues, fallback) => {
  const normalized = String(value || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_");
  return allowedValues.includes(normalized) ? normalized : fallback;
};

const buildOrderNo = () => {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mi = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `SSO-${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
};

export const normalizePayload = (body = {}, user = {}) => {
  const order = body.order && typeof body.order === "object" ? body.order : body;
  const items = Array.isArray(body.items) ? body.items : [];
  const summary = body.summary && typeof body.summary === "object" ? body.summary : {};
  // ITEMS
  const validItems = items
    .map((item) => {
      const productId = toNumber(item.product_id, 0);
      const qty = toNumber(item.qty ?? item.order_qty, 0);
      const rate = toNumber(item.rate ?? item.unit_rate ?? item.unitRate, 0);
      const discount = toNumber(item.discount, 0);
      const gst = toNumber(item.gst ?? item.tax_rate, 0);
      const itemName = firstValidString(item.item_name, item.product_name, item.product, item.name);
      // CALCULATIONS
      const grossAmount = qty * rate;
      const discountAmount = grossAmount * (discount / 100);
      const taxableAmount = Math.max(grossAmount - discountAmount, 0);
      const taxAmount = toNumber(item.tax_amount ?? item.gst_amount, taxableAmount * (gst / 100));
      const amount = toNumber(item.amount ?? item.line_value, taxableAmount + taxAmount);

      return {
        product_id: productId,
        item_name: itemName,
        qty,
        unit: firstValidString(item.unit),
        rate,
        discount,
        amount,
        tax_amount: taxAmount,
        gst
      };
    })
    .filter((item) => item.product_id > 0);

  const subtotal = validItems.reduce((total, item) => {
    const grossAmount = toNumber(item.qty) * toNumber(item.rate);
    const discountAmount = grossAmount * (toNumber(item.discount) / 100);
    const taxableAmount = Math.max(grossAmount - discountAmount, 0);
    return total + taxableAmount;
  }, 0);

  const calculatedTax = validItems.reduce((total, item) => total + toNumber(item.tax_amount), 0);
  const calculatedValue = validItems.reduce((total, item) => total + toNumber(item.amount), 0);
  const grandTotal = calculatedValue;

  const normalizedOrder = {
    order_id: order.order_id || null,
    dealer_id: toNumber(order.dealer_id, 0),
    order_no: firstValidString(order.order_no) || buildOrderNo(),
    order_date: order.order_date,
    subtotal: toNumber(order.subtotal ?? summary.subtotal, subtotal),
    tax_amount: toNumber(order.tax_amount ?? summary.gstAmount, calculatedTax),
    total_amount: toNumber(order.total_amount ?? summary.grandTotal, grandTotal),
    company_id: toNumber(order.company_id || user?.company_id, 0),
    order_status: normalizeEnum(order.order_status, allowedStatuses, "draft"),
    status: firstValidString(order.status) || "active"
  };
  return { order: normalizedOrder, items: validItems };
};

export const validateOrderPayload = (order, items) => {
  const validation = validateBody(order, orderValidationRules);
  if (!validation.isValid) {
    return validation.message;
  }

  if (!items.length) return "Add at least one product before saving the order";
  if (items.some((item) => item.qty <= 0)) return "Product quantity must be greater than zero";

  return "";
};
const getOrderNoSettings = async (companyId = null) => {
  if (!companyId) {
    return {};
  }
  try {
    return await CommonModel.getSpecificDetails(
      "company_master",
      "order_prefix, order_prefix_padding AS order_number_padding, order_include_year, order_no_reset AS reset_preference, company_id",
      { company_id: companyId }
    );
  } catch (error) {
    if (error?.code === "ER_BAD_FIELD_ERROR") {
      return {};
    }
    throw error;
  }
};

const getResetKey = (resetPreference, date = new Date()) => {
  const { year, monthLabel, day } = getDateParts(date);
  if (resetPreference === "none") return "";
  if (resetPreference === "daily") return `${day}${monthLabel}${year}`;
  if (resetPreference === "monthly") return `${monthLabel}${year}`;
  if (resetPreference === "yearly") return `${year}`;
  return `${year}`;
};
const getResetScope = (resetPreference, date = new Date()) => {
  const { year, month, day } = getDateParts(date);
  if (resetPreference === "daily") {
    const currentDate = `${year}-${month}-${day}`;
    return { scopeStart: currentDate, scopeEnd: currentDate };
  }
  if (resetPreference === "monthly") {
    const firstDay = new Date(year, Number(month) - 1, 1);
    const lastDay = new Date(year, Number(month), 0);
    return {
      scopeStart: toMysqlDate(firstDay),
      scopeEnd: toMysqlDate(lastDay)
    };
  }
  if (resetPreference === "yearly") {
    return { scopeStart: `${year}-01-01`, scopeEnd: `${year}-12-31` };
  }
  return { scopeStart: "", scopeEnd: "" };
};
const escapeRegExp = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const getDateParts = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const monthLabel = date.toLocaleString("en-US", { month: "short" }).toUpperCase();
  const day = String(date.getDate()).padStart(2, "0");
  return { year, month, monthLabel, day };
};
const getDisplayDateKey = (date = new Date()) => {
  const { year, monthLabel, day } = getDateParts(date);
  return `${day}${monthLabel}${year}`;
};
const getOrderNumberLookupPattern = (prefix = "") => {
  const safePrefix = escapeRegExp(prefix);
  return `^${safePrefix}-([0-9]+|[0-9]{4}[0-9]{2}[0-9]{2}-[0-9]+|[0-9]{4}[0-9]{2}-[0-9]+|[0-9]{4}[A-Z]{3}[0-9]{2}-[0-9]+|[0-9]{4}[A-Z]{3}-[0-9]+|[0-9]{2}[A-Z]{3}[0-9]{4}-[0-9]+|[A-Z]{3}[0-9]{4}-[0-9]+)$`;
};
const normalizeResetPreference = (value = "yearly") => {
  const resetPreference = String(value || "yearly")
    .trim()
    .toLowerCase();
  return ALLOWED_RESET_PREFERENCES.includes(resetPreference) ? resetPreference : "yearly";
};
const normalizePadding = (value = DEFAULT_TICKET_PADDING) => {
  const padding = Number(value || DEFAULT_TICKET_PADDING);
  if (!Number.isFinite(padding)) return DEFAULT_TICKET_PADDING;
  return Math.min(Math.max(padding, 1), 12);
};
const isEnabled = (value, defaultValue = true) => {
  if (value === undefined || value === null || value === "") return defaultValue;
  return !["n", "no", "false", "0"].includes(String(value).trim().toLowerCase());
};
const getSequence = (lastTicketNumber, padding) => {
  const lastSequence = Number(
    String(lastTicketNumber || "")
      .split("-")
      .pop() || 0
  );
  const nextSequence = Number.isFinite(lastSequence) ? lastSequence + 1 : 1;

  return String(nextSequence).padStart(padding, "0");
};
const normalizePrefix = (value = "") => {
  const prefix = String(value || DEFAULT_ORDER_PREFIX)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");

  return prefix || DEFAULT_ORDER_PREFIX;
};

export const buildOrderNumber = async ({ settings = {}, date = new Date() } = {}) => {
  const prefix = normalizePrefix(settings.order_prefix);
  const includeYear = isEnabled(settings.order_include_year, true);
  const padding = normalizePadding(settings.order_number_padding);
  const resetPreference = normalizeResetPreference(settings.reset_preference);
  const resetKey = includeYear ? getResetKey(resetPreference, date) : "";
  const displayDateKey = includeYear ? getDisplayDateKey(date) : "";
  const { scopeStart, scopeEnd } = includeYear
    ? getResetScope(resetPreference, date)
    : { scopeStart: "", scopeEnd: "" };
  const lastorderNumber = await getLastOrderNoByPattern({
    prefix,
    resetKey,
    company_id: settings.company_id,
    plainPattern: includeYear ? getOrderNumberLookupPattern(prefix) : "",
    scopeStart,
    scopeEnd
  });
  const number = getSequence(lastorderNumber, padding);
  return displayDateKey ? `${prefix}-${displayDateKey}-${number}` : `${prefix}-${number}`;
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
