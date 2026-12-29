import * as CommonModel from "#shared/models/common.model.js";
import { successResponse, failureResponse } from "#shared/utils/apiResponse.js";
import { prepareFilterData } from "#shared/utils/filter.builder.js";
import { toMysqlDateTime } from "#shared/utils/dateTime.js";
import { validateBody } from "#shared/utils/bodyValidator.js";
import { isSuperAdminRole as isSuperAdmin } from "#shared/utils/role.utils.js";
import { env } from "#config/env.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { getCompanyAssetDir } from "../company/company.utils.js";
import {
  getProductImagesForUpdate,
  isSkuDuplicate,
  getProductWithStock,
  hasStockMovements,
  getLastItemCodeByPattern
} from "./product.model.js";
import * as StockService from "../stock/stock.service.js";
import { withTransaction } from "#config/database.js";
import { getImageExtension } from "#shared/utils/files.js";

const MODULE_TABLE = "products";

// Older products stored multiple filenames.
const getProductImage = (value) => (Array.isArray(value) ? value[0] || null : value || null);

const catalogueFields = [
  "product_id",
  "company_id",
  "product_name",
  "product_type",
  "product_description",
  "item_code",
  "sku",
  "unit",
  "mrp",
  "sale_price",
  "tax_rate",
  "discount",
  "track_stock",
  "available_stock",
  "status"
];

const productView = (product, catalogue) => {
  const data = catalogue ? Object.fromEntries(catalogueFields.map((key) => [key, product[key]])) : product;
  return { ...data, product_images: getProductImage(product.product_images) };
};

const default_columns = {
  product_type: {
    table: "categories",
    alias: "pt",
    column: "categoryName",
    key2: "category_id",
    select: ""
  },
  product_id: {
    table: "stock",
    alias: "st",
    column: "product_id",
    key2: "product_id",
    select: "t.product_id as product_id,st.available_qty as available_stock"
  }
};

const custom_columns = {
  // company_id: {
  //   table: 'company_master',
  //   alias: 'dc',
  //   column: 'company_name',
  //   key2: 'company_id',
  //   select: ''
  // },
  created_by: {
    table: "users",
    alias: "ad",
    column: "name",
    key2: "user_id",
    select: ""
  },
  modified_by: {
    table: "users",
    alias: "am",
    column: "name",
    key2: "user_id",
    select: ""
  }
};

const productValidationRules = {
  product_id: { label: "Product ID", type: "number" },
  item_code: { label: "Item Code" },
  product_name: { label: "Product Name", required: true },
  product_type: { label: "Product Type", required: true },
  sku: { label: "SKU" },
  category_id: { label: "Category ID", type: "number" },
  unit: { label: "Unit" },
  mrp: { label: "MRP", type: "number", min: 0 },
  sale_price: { label: "Sale Price", type: "number", min: 0 },
  tax_rate: { label: "Tax Rate", type: "number", min: 0, max: 28 },
  discount: { label: "Discount", type: "number", min: 0, max: 100 },
  track_stock: { label: "Track Stock" },
  opening_stock: { label: "Opening Stock", type: "number", min: 0 },
  reorder_level: { label: "Reorder Level", type: "number", min: 0 },
  status: { label: "Status" },
  product_description: { label: "Description" },
  company_id: { label: "Company", type: "number" },
  created_by: { label: "Created By", type: "number" },
  modified_by: { label: "Modified By", type: "number" }
};

export const list = async (req, res) => {
  try {
    const {
      page = 1,
      searchText = "",
      getAll = "N",
      orderBy = "created_date",
      order = "DESC",
      filters = []
    } = req.body;

    // const limit = 10;
    const limit = env.perPage;

    const currentPage = Number(page) || 1;
    const start = (currentPage - 1) * limit;

    const filterData = prepareFilterData({
      filters,
      searchText,
      other: {
        orderBy,
        order,
        searchColumns: ["t.product_name", "t.product_description", "t.product_id", "t.item_code"]
      },
      default_columns,
      custom_columns
    });

    const { select, where, values, join, other } = filterData;

    other.freeTextSearch = searchText;
    other.searchColumns = ["t.product_name", "t.product_description", "t.product_id", "t.item_code"];

    if (!isSuperAdmin(req.user) && req.user.company_id) {
      where.push("t.company_id = ?");
      values.push(req.user.company_id);
    }
    const catalogue = req.permissionMenuLink === "catalogue";
    if (catalogue) {
      where.push("t.status = ?");
      values.push("active");
    }
    const total = await CommonModel.getCountsByParameter({
      table: MODULE_TABLE,
      where,
      values,
      join,
      other
    });

    const totalPages = Math.ceil(total / limit);
    const end = Math.min(start + limit, total);

    const productDetails = await CommonModel.GetMasterListDetails({
      select,
      table: MODULE_TABLE,
      where,
      values,
      limit: getAll === "Y" ? "" : limit,
      start,
      join,
      other
    });

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data: productDetails.map((product) => productView(product, catalogue)),
        pagination: {
          total,
          page: currentPage,
          limit,
          totalPages,
          start: total === 0 ? 0 : start + 1,
          end
        }
      }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const getProductDetails = async (req, res) => {
  try {
    const method = req.method.toUpperCase();
    const { id: product_id = null } = req.params;

    switch (method) {
      case "PUT":
      case "POST": {
        const validation = validateBody(req.body, productValidationRules);
        if (!validation.isValid) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: validation.message
          });
        }
        const data = validation.data;

        if (data.mrp != null && data.mrp !== "" && Number(data.sale_price) > Number(data.mrp)) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: "Sales price should be less than mrp !"
          });
        }

        if (data.track_stock !== undefined) {
          data.track_stock = String(data.track_stock).toLowerCase();
          if (!["yes", "no"].includes(data.track_stock)) {
            return failureResponse(res, {
              code: 2001,
              httpStatus: 400,
              message: "Track Stock must be yes or no"
            });
          }
        }

        data.sku = data.sku?.trim() || null;

        if (
          await isSkuDuplicate({
            company_id: req.user.company_id,
            sku: data.sku,
            exclude_product_id: product_id || null
          })
        ) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 409,
            message: "SKU already exists"
          });
        }

        // Stock che fields products table madhe jat nahit, stock module madhe jatat
        const openingStock = data.opening_stock ?? 0;
        const reorderLevel = data.reorder_level;
        delete data.opening_stock;
        delete data.reorder_level;

        // =====================================
        // CREATE
        // =====================================
        if (method === "PUT") {
          delete data.product_id;
          data.created_by = req.user.user_id;
          data.company_id = req.user.company_id;
          data.created_date = toMysqlDateTime();
          data.track_stock = data.track_stock || "no";
          data.item_code = generateAutoNumber({
            prefix: DEFAULT_ITEMCODE_PREFIX,
            padding: DEFAULT_ITEMCODE_PADDING,
            reset: null,
            format: "{PREFIX}-{SEQ}",
            date,
            getLastNumber: ({ prefix, resetKey, scopeStart, scopeEnd }) =>
              getLastItemCodeByPattern({
                prefix,
                company_id: req.user.company_id,
                resetKey: "",
                plainPattern: "",
                scopeStart: "",
                scopeEnd: ""
              })
          });
          const result = await withTransaction(async () => {
            const productResult = await CommonModel.saveMasterDetails({
              table: MODULE_TABLE,
              data
            });

            if (data.track_stock === "yes") {
              await StockService.createStockForProduct({
                company_id: req.user.company_id,
                product_id: productResult.insertId,
                opening_qty: openingStock,
                reorder_level: reorderLevel ?? 0,
                user_id: req.user.user_id
              });
            }
            return productResult;
          });

          return successResponse(res, {
            code: 1001,
            httpStatus: 201,
            data: {
              insertId: result.insertId
            }
          });
        }

        // =====================================
        // UPDATE
        // =====================================
        if (!product_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        const company_id = req.user.company_id;
        const user_id = req.user.user_id;

        if (!company_id) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 400,
            message: "Company is required"
          });
        }

        // 1. Product (ani tyacha stock row) ahe ka, ya company cha ahe ka
        const existing = await getProductWithStock({ company_id, product_id });
        if (!existing || existing.status === "delete") {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        const wasTracked = existing.track_stock === "yes";
        const willTrack = (data.track_stock ?? existing.track_stock) === "yes";
        const hasStockRow = Boolean(existing.stock_id);

        // 2. Unit badalla ani stock movements ahet tar block (qty cha artha badalto)
        if (data.unit !== undefined && String(data.unit) !== String(existing.unit ?? "")) {
          if (Number(existing.total_qty || 0) > 0 || (await hasStockMovements({ company_id, product_id }))) {
            return failureResponse(res, {
              code: 2001,
              httpStatus: 409,
              message: "Unit cannot be changed because stock movements exist for this product"
            });
          }
        }

        // 3. track_stock yes to no: stock shilak asel tar block
        if (
          wasTracked &&
          !willTrack &&
          (Number(existing.total_qty || 0) > 0 || Number(existing.reserved_qty || 0) > 0)
        ) {
          return failureResponse(res, {
            code: 2001,
            httpStatus: 409,
            message: `Stock exists (total: ${Number(existing.total_qty || 0)}, reserved: ${Number(
              existing.reserved_qty || 0
            )}). Adjust stock to zero before turning off stock tracking`
          });
        }

        delete data.product_id;
        delete data.company_id;
        delete data.created_by;
        delete data.created_date;
        data.modified_by = user_id;
        data.modified_date = toMysqlDateTime();

        // 4. Product update + stock row kaam ek transaction madhe
        await withTransaction(async () => {
          await CommonModel.updateMasterDetails({
            table: MODULE_TABLE,
            data,
            where: { product_id, company_id }
          });

          if (willTrack) {
            if (!hasStockRow) {
              // no to yes (kiwa stock row nahi): row 0 ne banav, opening qty movement ne
              await StockService.createStockForProduct({
                company_id,
                product_id,
                opening_qty: openingStock,
                reorder_level: reorderLevel ?? 0,
                user_id
              });
            } else if (reorderLevel !== undefined && Number(reorderLevel) !== Number(existing.stock_reorder_level)) {
              // Fakta reorder level badalla: quantity badalat nahi, ledger entry nako
              await StockService.updateReorderLevel({
                company_id,
                product_id,
                reorder_level: reorderLevel,
                user_id
              });
            }
          }
        });

        return successResponse(res, {
          code: 1002,
          httpStatus: 200,
          data: []
        });
      }
      case "GET": {
        if (!product_id) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        const catalogue = req.permissionMenuLink === "catalogue";
        const where = { "t.product_id": product_id };
        if (catalogue) where["t.status"] = "active";
        if (req.user.company_id) {
          where["t.company_id"] = req.user.company_id;
        }
        const join = [
          {
            type: "LEFT JOIN",
            table: "stock",
            alias: "st",
            key1: "product_id",
            key2: "product_id"
          }
        ];
        const details = await CommonModel.getMasterDetails(
          MODULE_TABLE,
          catalogue
            ? "t.*, st.available_qty AS available_stock"
            : "*, st.available_qty, st.reserved_qty, st.total_qty, st.reorder_level",
          where,
          join
        );

        if (!details.length) {
          return failureResponse(res, {
            code: 2004,
            httpStatus: 404
          });
        }

        return successResponse(res, {
          code: 1004,
          httpStatus: 200,
          data: {
            data: productView(details[0], catalogue)
          }
        });
      }

      default:
        return failureResponse(res, {
          code: 2000,
          httpStatus: 405
        });
    }
  } catch (error) {
    if (error instanceof StockService.StockError) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: error.httpStatus,
        message: error.message
      });
    }
    // Unique index (company_id, sku) var duplicate insert (race condition)
    if (error?.code === "ER_DUP_ENTRY") {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 409,
        message: "SKU already exists"
      });
    }
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

export const changeStatus = async (req, res) => {
  try {
    const { action = "", ids = [] } = req.body;

    if (action.trim().toLowerCase() !== "delete") {
      return failureResponse(res, {
        code: 2000,
        httpStatus: 400,
        message: "Invalid action"
      });
    }

    if (!Array.isArray(ids) || !ids.length) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "ids are required"
      });
    }

    const where = { product_id: ids };
    if (req.user.company_id) {
      where.company_id = req.user.company_id;
    }

    await CommonModel.deleteMasterDetails({
      table: MODULE_TABLE,
      where
    });

    return successResponse(res, {
      code: 1003,
      httpStatus: 200,
      data: []
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};
export const history = async (req, res) => {
  try {
    const { id: product_id = null } = req.params;

    if (!product_id) {
      return failureResponse(res, {
        code: 2001,
        httpStatus: 400,
        message: "product_id is required"
      });
    }
    const select = `
      t.*,
      cb.name AS changed_by_name,
      CASE
        WHEN t.field_name = 'product_type' THEN COALESCE(as_old.categoryName, t.old_value)
        ELSE t.old_value
      END AS old_label,
      CASE
        WHEN t.field_name = 'product_type' THEN COALESCE(as_new.categoryName, t.new_value)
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
        table: "categories",
        alias: "as_new",
        key1: "new_value",
        key2: "category_id"
      },
      {
        type: "LEFT JOIN",
        table: "categories",
        alias: "as_old",
        key1: "old_value",
        key2: "category_id"
      }
    ];

    const where = ["t.product_id = ?"];
    const values = [product_id];
    const other = {
      orderBy: "id",
      order: "DESC"
    };

    const rows = await CommonModel.GetMasterListDetails({
      select,
      table: "product_history",
      where,
      values,
      join,
      other
    });

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: { data: rows }
    });
  } catch (error) {
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: error.message
    });
  }
};

const isProductImage = (file) => {
  const { buffer } = file;
  switch (getImageExtension(file)) {
    case ".png":
      return buffer.toString("hex", 0, 8) === "89504e470d0a1a0a";
    case ".jpg":
      return buffer.toString("hex", 0, 3) === "ffd8ff";
    case ".webp":
      return buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP";
    default:
      return false;
  }
};

export const updateProductImage = async (req, res) => {
  const removing = req.method === "DELETE";
  const product_id = Number(req.params.id);
  const company_id = Number(req.user.company_id);
  const file = req.file;

  if (!Number.isSafeInteger(product_id) || product_id < 1 || !Number.isSafeInteger(company_id) || company_id < 1)
    return failureResponse(res, { code: 2001, httpStatus: 400, message: "Invalid product or company" });

  if (!removing && (!file || !isProductImage(file)))
    return failureResponse(res, { code: 2001, httpStatus: 400, message: "Select a valid PNG, JPG or WebP image" });

  const directory = path.join(getCompanyAssetDir(company_id), "products");
  const name = removing ? null : `${product_id}-${randomUUID()}${getImageExtension(file)}`;
  const target = name && path.join(directory, name);
  const backups = new Map();
  let saved = false;
  let status;

  try {
    status = await withTransaction(async () => {
      const [product] = await getProductImagesForUpdate(product_id, company_id);
      if (!product) return 404;
      const previous = product.product_images;
      if (removing && getProductImage(previous) !== req.params.name) return 409;

      if (target) {
        await mkdir(directory, { recursive: true });
        await writeFile(target, file.buffer, { flag: "wx" });
        saved = true;
      }

      const oldImages = Array.isArray(previous) ? previous : previous ? [previous] : [];
      for (const oldName of oldImages) {
        if (
          typeof oldName !== "string" ||
          !oldName.startsWith(product_id + "-") ||
          !/^\d+-[a-f0-9-]{36}\.(jpg|png|webp)$/.test(oldName)
        )
          throw new Error("Invalid stored product image name");

        const oldPath = path.join(directory, oldName);
        try {
          const buffer = await readFile(oldPath);
          await unlink(oldPath);
          backups.set(oldPath, buffer);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }

      const result = await CommonModel.updateMasterDetails({
        table: MODULE_TABLE,
        data: {
          product_images: removing ? null : JSON.stringify(name),
          modified_by: req.user.user_id,
          modified_date: toMysqlDateTime()
        },
        where: { product_id, company_id }
      });
      if (!result.affectedRows) throw new Error("Product update failed");
      return 200;
    });
  } catch (error) {
    for (const [oldPath, buffer] of backups) await writeFile(oldPath, buffer, { flag: "wx" }).catch(console.error);
    if (saved) await unlink(target).catch(console.error);
    console.error("Product image update failed", error);
    return failureResponse(res, { code: 2008, httpStatus: 500, message: "Could not update product image" });
  }

  if (status === 404) return failureResponse(res, { code: 2004, httpStatus: 404, message: "Product not found" });
  if (status === 409) return failureResponse(res, { httpStatus: 409, message: "Image changed. Reload the product." });

  return successResponse(res, {
    code: 1002,
    message: removing ? "Product image removed" : "Product image uploaded successfully",
    data: { data: { product_id, product_images: name } }
  });
};
