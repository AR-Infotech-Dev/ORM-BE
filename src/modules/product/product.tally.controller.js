import { createHash } from "node:crypto";
import { withTransaction } from "#config/database.js";
import { saveMasterDetails, updateMasterDetails } from "#shared/models/common.model.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { canViewAllByRole } from "#shared/utils/role.utils.js";
import { DEFAULT_WAREHOUSE_ID } from "../stock/stock.constants.js";
import { adjustStockTo, createStockForProduct } from "../stock/stock.service.js";
import { getStockItems } from "#tally-sync/services/stockItem.service.js";
import { getTallyConfig } from "#tally-sync/config/tally.config.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import {
  getProductsForStockSync,
  getProductsForTallyPreview,
  getTallyProductTypes,
  getTallyProductUnits
} from "./product.model.js";
import { financialYearDates, normalize } from "#shared/utils/common.utils.js";

function indexBy(items, field) {
  const index = new Map();
  for (const item of items) {
    const key = normalize(item[field]);
    if (!key) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(item);
  }
  return index;
}

function tallyRate(item) {
  const value = String(item.rate ?? "").trim();
  if (!value) return null;
  const match = value.match(/^((?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d+)?)(?:\s*\/(.+))?$/);
  if (!match || (match[2] && normalize(match[2]) !== normalize(item.unit))) return null;
  return match[1].replaceAll(",", "");
}

function tallyDetails(item) {
  return {
    synced_to_tally: "y",
    tally_company_id: String(item.company_id),
    tally_item_name: item.stock_item.trim(),
    tally_item_code: item.item_code,
    tally_guid: item.guid || null,
    hsn_code: String(item.hsn ?? "").trim() || null,
    last_synced_at:
      item.last_synced_at && Number.isFinite(Date.parse(item.last_synced_at))
        ? toMysqlDateTime(item.last_synced_at)
        : toMysqlDateTime()
  };
}

function classifyItems(items, products) {
  const names = indexBy(products ?? [], "product_name");
  const codes = indexBy(products ?? [], "item_code");
  const tallyNames = indexBy(items, "stock_item");
  const tallyCodes = indexBy(items, "item_code");

  return items.map((item) => {
    const name = normalize(item.stock_item);
    const itemCode = String(item.item_code ?? "").trim() || null;
    const code = normalize(itemCode);
    const candidates = new Set([...(names.get(name) ?? []), ...(codes.get(code) ?? [])]);
    const [match] = candidates;
    const localCode = normalize(match?.item_code);
    let status = "review";
    if ((tallyNames.get(name)?.length ?? 0) > 1 || (tallyCodes.get(code)?.length ?? 0) > 1 || candidates.size > 1) {
      status = "conflicts";
    } else if (products && name) {
      status = match ? "existing" : "new";
      if (code && localCode && code !== localCode) status = "conflicts";
    }

    const [amount, ...units] = String(item.closing_quantity ?? "")
      .split("=")[0]
      .trim()
      .split(/\s+/);
    const qty = Number(amount.replaceAll(",", ""));
    const tax = Number(item.gst_rate ?? 0);
    const salePrice = tallyRate(item);
    if (
      (match?.tally_company_id && String(match.tally_company_id) !== String(item.company_id)) ||
      (match?.tally_guid && item.guid && match.tally_guid !== item.guid)
    )
      status = "conflicts";
    if (
      status === "new" &&
      ((String(item.rate ?? "").trim() && !salePrice) ||
        itemCode?.length > 45 ||
        item.stock_item?.length > 250 ||
        String(item.hsn ?? "").length > 20 ||
        String(item.guid ?? "").length > 100 ||
        salePrice?.length > 45)
    )
      status = "review";
    if (qty < 0 || (units.length && normalize(units.join(" ")) !== normalize(item.unit))) {
      status = "conflicts";
    } else if (
      status !== "conflicts" &&
      (typeof item.stock_item !== "string" ||
        !normalize(item.unit) ||
        !/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,3})?$/.test(amount) ||
        !Number.isFinite(qty) ||
        !Number.isFinite(tax) ||
        tax < 0 ||
        tax > 28)
    )
      status = "review";

    const canSaveCode = status === "existing" && !!code && !localCode && item.selectable !== false;
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          item.company_id,
          item.guid,
          item.stock_item,
          itemCode,
          item.unit,
          item.hsn,
          salePrice,
          qty,
          tax,
          match?.product_id,
          localCode
        ])
      )
      .digest("hex");
    return {
      ...item,
      sale_price: salePrice,
      item_code: itemCode,
      status,
      key,
      opening_qty: qty,
      canSaveCode,
      product_id: match?.product_id
    };
  });
}

async function syncStock(req, res, items) {
  const { company_id, user_id } = req.user;
  const version = req.body?.version;

  const result = await withTransaction(async () => {
    const products = await getProductsForStockSync(company_id, !!version);
    const byId = new Map(products.map((product) => [product.product_id, product]));
    const matches = classifyItems(items, products).filter((item) => item.product_id != null);
    const targets = indexBy(matches, "product_id");
    const changes = [];
    const skipped = [];
    let unchanged = 0;

    for (const group of targets.values()) {
      const [item] = group;
      const product = byId.get(item.product_id);
      const qty = item.opening_qty;
      let reason = "";
      if (item.status !== "existing" || !product || group.length !== 1) {
        reason = "Check item match or quantity";
      } else if (
        product.status !== "active" ||
        product.track_stock !== "yes" ||
        product.total_qty == null ||
        Number(product.warehouse_id) !== DEFAULT_WAREHOUSE_ID
      ) {
        reason = "Check stock tracking or warehouse";
      } else if (normalize(product.unit) !== normalize(item.unit)) {
        reason = "Unit mismatch";
      } else if (qty < Number(product.total_qty) && Number(product.reserved_qty) > 0) {
        reason = "Review pending reservations";
      }

      if (reason) {
        skipped.push({ name: item.stock_item, reason });
      } else if (qty === Number(product.total_qty)) {
        unchanged++;
      } else {
        changes.push({
          product_id: product.product_id,
          name: product.product_name,
          unit: product.unit,
          current: Number(product.total_qty),
          target: qty,
          reserved: Number(product.reserved_qty)
        });
      }
    }

    changes.sort((a, b) => a.product_id - b.product_id);
    const hash = createHash("sha256")
      .update(JSON.stringify([company_id, changes]))
      .digest("hex");
    if (!version) return { data: { changes, skipped, unchanged, version: hash } };
    if (hash !== version) return null;

    for (const row of changes) {
      await adjustStockTo({
        company_id,
        user_id,
        product_id: row.product_id,
        target_qty: row.target,
        remark: "Tally stock sync"
      });
    }
    return { message: "Stock updated for " + changes.length + " products." };
  });
  return result
    ? successResponse(res, result)
    : failureResponse(res, { httpStatus: 409, message: "Stock changed. Refresh and review again." });
}

export const syncTallyStock = (req, res) => stockItems(req, res, "stock-sync");
export const tallyPreview = (req, res) => stockItems(req, res, "preview");
export const tallyImport = (req, res) => stockItems(req, res, "import");

export const saveTallyItemCode = (req, res) => stockItems(req, res, "item-code");

async function stockItems(req, res, action) {
  const importing = action === "import";
  const saveCode = action === "item-code";
  const companyId = String(req.user?.company_id ?? "");
  const { enabled: isMapped, companyId: tallyCompanyId } = getTallyConfig(companyId);
  if (!isMapped) {
    return failureResponse(res, { httpStatus: 403, message: "Tally is not configured for this company." });
  }

  try {
    const syncing = action === "stock-sync";
    if (syncing && !canViewAllByRole(req.user)) {
      return failureResponse(res, { httpStatus: 403, message: "Only admins can sync stock." });
    }
    const productTypes = saveCode || syncing ? [] : await getTallyProductTypes(companyId);
    const productUnits = saveCode || syncing ? [] : await getTallyProductUnits(companyId);
    const selected = new Map();
    if (importing) {
      const items = req.body?.items;
      const validTypes = new Set(productTypes.map((type) => Number(type.category_id)));
      const validUnits = new Map(productUnits.map((unit) => [Number(unit.category_id), unit.categoryName]));
      if (!Array.isArray(items) || !items.length) {
        return failureResponse(res, { httpStatus: 400, message: "Select products to import." });
      }

      for (const item of items) {
        if (!item?.key || selected.has(item.key) || !validTypes.has(item.product_type)) {
          return failureResponse(res, { httpStatus: 400, message: "Select a valid category for each product." });
        }
        if (!validUnits.get(item.product_unit)) {
          return failureResponse(res, { httpStatus: 400, message: "Select a valid unit for each product." });
        }
        selected.set(item.key, {
          product_type: item.product_type,
          unit: validUnits.get(item.product_unit)
        });
      }
    }

    const dates = financialYearDates();
    const result = await getStockItems(dates);
    if (!result?.success || !Array.isArray(result.data)) {
      return failureResponse(res, {
        httpStatus: 502,
        message: result?.message || "Invalid stock items response from Tally."
      });
    }
    if (result.data.some((item) => !item || String(item.company_id) !== tallyCompanyId)) {
      return failureResponse(res, { httpStatus: 502, message: "Tally returned items for an unexpected company." });
    }

    if (syncing) return await syncStock(req, res, result.data);

    if (saveCode) {
      const updated = await withTransaction(async () => {
        const products = await getProductsForTallyPreview(companyId, true);
        const item = classifyItems(result.data, products).find((row) => row.key === req.body?.key);
        if (!item?.canSaveCode) return false;

        await updateMasterDetails({
          table: "products",
          data: {
            item_code: item.item_code,
            tally_item_code: item.item_code,
            tally_company_id: item.company_id,
            tally_item_name: item.stock_item.trim(),
            synced_to_tally: "y",
            last_synced_at: toMysqlDateTime(),
            modified_by: req.user.user_id,
            modified_date: toMysqlDateTime()
          },
          where: { company_id: companyId, product_id: item.product_id }
        });
        return true;
      });
      if (!updated) {
        return failureResponse(res, { httpStatus: 409, message: "Product changed. Refresh the preview." });
      }
      return successResponse(res, { message: "Item code saved." });
    }

    if (importing) {
      const imported = await withTransaction(async () => {
        const products = await getProductsForTallyPreview(companyId, true);
        const items = classifyItems(result.data, products).filter(
          (item) => selected.has(item.key) && item.status === "new" && item.selectable !== false
        );
        if (items.length !== selected.size) return 0;

        const { company_id, user_id } = req.user;
        for (const item of items) {
          const product = await saveMasterDetails({
            table: "products",
            data: {
              company_id,
              ...selected.get(item.key),
              ...tallyDetails(item),
              source: "tally",
              product_name: item.stock_item.trim(),
              sale_price: item.sale_price,
              item_code: item.item_code,
              tax_rate: Number(item.gst_rate ?? 0),
              track_stock: "yes",
              status: "active",
              created_by: user_id,
              created_date: toMysqlDateTime()
            }
          });
          await createStockForProduct({
            company_id,
            user_id,
            product_id: product.insertId,
            opening_qty: item.opening_qty
          });
        }
        return items.length;
      });
      if (!imported) {
        return failureResponse(res, {
          httpStatus: 409,
          message: "Selection changed. Refresh the preview and try again."
        });
      }
      return successResponse(res, { code: 1001, httpStatus: 201, data: { imported } });
    }

    const products = await getProductsForTallyPreview(companyId);
    return successResponse(res, {
      message: result.message,
      data: {
        product_types: productTypes,
        product_units: productUnits,
        data: classifyItems(result.data, products),
        company: result.data[0]?.company ?? null,
        fetched_at: new Date().toISOString(),
        mapping_configured: isMapped,
        ...dates
      }
    });
  } catch (error) {
    console.error("Tally stock request failed:", error.message);
    if (action === "stock-sync" && error.name !== "TallyError") {
      return failureResponse(res, { httpStatus: 500, message: "Stock sync failed. Refresh and try again." });
    }
    return failureResponse(res, {
      httpStatus: error.name === "TallyError" ? 502 : 500,
      message:
        error.name === "TallyError"
          ? error.message
          : importing
            ? "Unable to import products."
            : "Unable to load Tally stock items."
    });
  }
}
