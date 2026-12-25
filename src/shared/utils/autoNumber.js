const DEFAULT_PADDING = 4;
const ALLOWED_RESET_TYPES = ["none", "daily", "monthly", "yearly"];
/**
 * Escape special regex characters
 */
const escapeRegExp = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Get date parts
 */
const getDateParts = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const monthLabel = date.toLocaleString("en-US", { month: "short" }).toUpperCase();
  const day = String(date.getDate()).padStart(2, "0");
  return {
    year,
    month,
    monthLabel,
    day
  };
};

/**
 * Convert Date to MySQL date
 */
const toMysqlDate = (date) => {
  const { year, month, day } = getDateParts(date);
  return `${year}-${month}-${day}`;
};

/**
 * Normalize reset type
 */
const normalizeResetType = (value = "yearly") => {
  const resetType = String(value || "yearly")
    .trim()
    .toLowerCase();

  return ALLOWED_RESET_TYPES.includes(resetType) ? resetType : "yearly";
};
/**
 * Normalize padding
 */
const normalizePadding = (value = DEFAULT_PADDING) => {
  const padding = Number(value);
  if (!Number.isFinite(padding)) {
    return DEFAULT_PADDING;
  }
  return Math.min(Math.max(Math.floor(padding), 1), 12);
};
/**
 * Normalize prefix
 */
const normalizePrefix = (value = "") => {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");
};
/**
 * Get reset key
 *
 * Used when identifying the sequence period.
 */
const getResetKey = (resetType, date = new Date()) => {
  const { year, month, monthLabel, day } = getDateParts(date);
  switch (resetType) {
    case "daily":
      return `${day}${monthLabel}${year}`;

    case "monthly":
      return `${monthLabel}${year}`;

    case "yearly":
      return `${year}`;

    case "none":
    default:
      return "";
  }
};

/**
 * Get reset scope
 *
 * Used by caller's getLastNumber() to query the database.
 */
const getResetScope = (resetType, date = new Date()) => {
  const { year, month, day } = getDateParts(date);

  switch (resetType) {
    case "daily": {
      const currentDate = `${year}-${month}-${day}`;

      return {
        scopeStart: currentDate,
        scopeEnd: currentDate
      };
    }

    case "monthly": {
      const firstDay = new Date(year, Number(month) - 1, 1);
      const lastDay = new Date(year, Number(month), 0);

      return {
        scopeStart: toMysqlDate(firstDay),
        scopeEnd: toMysqlDate(lastDay)
      };
    }

    case "yearly":
      return {
        scopeStart: `${year}-01-01`,
        scopeEnd: `${year}-12-31`
      };

    case "none":
    default:
      return {
        scopeStart: "",
        scopeEnd: ""
      };
  }
};

/**
 * Extract sequence from last generated number
 *
 * Example:
 *
 * ORD-28SEP2026-0005 -> 0005
 * TKT-2026-0042     -> 0042
 * INV-0001          -> 0001
 */
const getSequence = (lastNumber, padding) => {
  if (!lastNumber) {
    return String(1).padStart(padding, "0");
  }
  const sequence = String(lastNumber).match(/(\d+)$/);
  if (!sequence) {
    return String(1).padStart(padding, "0");
  }
  const lastSequence = Number(sequence[1]);
  if (!Number.isFinite(lastSequence)) {
    return String(1).padStart(padding, "0");
  }
  return String(lastSequence + 1).padStart(padding, "0");
};

/**
 * Build replacement values for number format
 */
const getFormatValues = ({ date, sequence, resetKey }) => {
  const { year, month, monthLabel, day } = getDateParts(date);

  return {
    YYYY: String(year),
    YY: String(year).slice(-2),
    MM: month,
    MON: monthLabel,
    DD: day,
    SEQ: sequence,
    RESET: resetKey
  };
};

/**
 * Apply format
 *
 * Supported placeholders:
 *
 * {YYYY}
 * {YY}
 * {MM}
 * {MON}
 * {DD}
 * {SEQ}
 * {RESET}
 *
 * Example:
 *
 * {PREFIX}-{DD}{MON}{YYYY}-{SEQ}
 */
const applyFormat = ({ format, prefix, date, sequence, resetKey }) => {
  const values = getFormatValues({ date, sequence, resetKey });
  const finalFormat = format || "{PREFIX}-{SEQ}";
  const allValues = { PREFIX: prefix, ...values };
  return finalFormat.replace(/\{([A-Z]+)\}/g, (match, key) => {
    return Object.prototype.hasOwnProperty.call(allValues, key) ? allValues[key] : match;
  });
};

/**
 * Generic Auto Number Generator
 *
 * @param {Object} options
 *
 * @param {String} options.prefix
 * @param {Number} options.padding
 * @param {String} options.reset
 * @param {String} options.format
 * @param {Date} options.date
 *
 * @param {Function} options.getLastNumber
 *
 * getLastNumber receives:
 *
 * {
 *   prefix,
 *   resetType,
 *   resetKey,
 *   scopeStart,
 *   scopeEnd,
 *   date
 * }
 *
 * and must return the last generated number.
 */
export const generateAutoNumber = async ({
  prefix = "",
  padding = DEFAULT_PADDING,
  reset = "yearly",
  format = "{PREFIX}-{SEQ}",
  date = new Date(),
  getLastNumber
} = {}) => {
  if (typeof getLastNumber !== "function") {
    throw new Error("generateAutoNumber: getLastNumber function is required");
  }
  const normalizedPrefix = normalizePrefix(prefix);
  const normalizedPadding = normalizePadding(padding);
  const resetType = normalizeResetType(reset);
  const resetKey = getResetKey(resetType, date);
  const { scopeStart, scopeEnd } = getResetScope(resetType, date);
  const lastNumber = await getLastNumber({
    prefix: normalizedPrefix,
    resetType,
    resetKey,
    scopeStart,
    scopeEnd,
    date
  });
  const sequence = getSequence(lastNumber, normalizedPadding);
  const number = applyFormat({
    format,
    prefix: normalizedPrefix,
    date,
    sequence,
    resetKey
  });
  return number;
};

/**
 * Utility helpers
 *
 * Exported in case caller needs them.
 */
export {
  escapeRegExp,
  getDateParts,
  getResetKey,
  getResetScope,
  getSequence,
  normalizePadding,
  normalizePrefix,
  normalizeResetType
};
