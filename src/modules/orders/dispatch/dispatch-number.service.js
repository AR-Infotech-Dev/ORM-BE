import { DB_PREFIX, getDbPool } from "#config/database.js";
import { getActiveDb } from "#config/db.context.js";

const normalizePrefix = (value) =>
  String(value || "DSP")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "") || "DSP";
const normalizePadding = (value) => Math.min(Math.max(Number(value) || 4, 1), 12);
const includeYear = (value) => !["n", "no", "false", "0"].includes(String(value || "y").toLowerCase());

export const generateDispatchNumber = async ({ companyId, dispatchDate = new Date() }) => {
  const database = getActiveDb() || getDbPool();
  const connection = await database.getConnection();
  try {
    await connection.beginTransaction();
    const [companies] = await connection.execute(
      `SELECT dispatch_prefix, dispatch_include_year, dispatch_prefix_padding, dispatch_last_number
       FROM ${DB_PREFIX}company_master
       WHERE company_id = ? AND status = 'active'
       FOR UPDATE`,
      [companyId]
    );
    if (!companies.length) throw new Error("Active company not found for dispatch number generation");

    const settings = companies[0];
    const nextNumber = Number(settings.dispatch_last_number || 0) + 1;
    await connection.execute(
      `UPDATE ${DB_PREFIX}company_master
       SET dispatch_last_number = ?
       WHERE company_id = ?`,
      [nextNumber, companyId]
    );
    await connection.commit();

    const prefix = normalizePrefix(settings.dispatch_prefix);
    const year = includeYear(settings.dispatch_include_year) ? `-${new Date(dispatchDate).getFullYear()}` : "";
    return `${prefix}${year}-${String(nextNumber).padStart(normalizePadding(settings.dispatch_prefix_padding), "0")}`;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
