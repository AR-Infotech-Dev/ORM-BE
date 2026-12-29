import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import fs from "fs";
import fsp from "fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { env } from "node:process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const COMPANY_ASSET_ROOT = path.resolve(__dirname, "../../../public/images/company");
export const getCompanyAssetDir = (companyId) => path.join(COMPANY_ASSET_ROOT, String(Number(companyId)));
export const testCompanyDbConnection = async (config) => {
  let connection;
  try {
    connection = await mysql.createConnection({
      host: config.db_host,
      port: config.db_port,
      user: config.db_username,
      password: config.db_password,
      database: config.db_name,
      connectTimeout: 10000
    });

    await connection.query("SELECT 1");

    return {
      success: true
    };
  } catch (error) {
    return {
      success: false,
      message: error.message
    };
  } finally {
    if (connection) {
      await connection.end();
    }
  }
};
export const normalizeMailConfig = (data = {}) => {
  const provider = String(data.mail_provider || "gmail").toLowerCase();
  const defaults = MAIL_PROVIDER_DEFAULTS[provider] || {};

  return {
    ...data,
    mail_provider: provider,
    smtp_host: data.smtp_host || defaults.smtp_host,
    smtp_port: data.smtp_port || defaults.smtp_port || "587",
    smtp_encryption: data.smtp_encryption || defaults.smtp_encryption || "tls",
    smtp_username: data.smtp_username || data.sender_email
  };
};
export const MAIL_PROVIDER_DEFAULTS = {
  gmail: {
    smtp_host: "smtp.gmail.com",
    smtp_port: "587",
    smtp_encryption: "tls"
  },
  yahoo: {
    smtp_host: "smtp.mail.yahoo.com",
    smtp_port: "587",
    smtp_encryption: "tls"
  },
  outlook: {
    smtp_host: "smtp.office365.com",
    smtp_port: "587",
    smtp_encryption: "tls"
  }
};
export const ensureCompanyAssetDir = (companyId) => {
  const directory = getCompanyAssetDir(companyId);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
};
export const companyValidationRules = {
  company_id: { label: "Company ID", type: "number" },
  company_name: { label: "Company Name", required: true },
  mobile_number: { label: "Mobile Number" },
  company_address: { label: "Company Address" },
  country: { label: "Country" },
  state: { label: "State" },
  city: { label: "City" },
  zip: { label: "Zip" },
  pan_number: { label: "PAN" },
  gstin: { label: "GSTIN", max: 15 },

  cc_email: { label: "CC Email", type: "email" },
  sender_email: { label: "Sender Email", type: "email" },
  sender_name: { label: "Sender Name" },
  mail_provider: { label: "Mail Provider" },
  smtp_host: { label: "SMTP Host" },
  smtp_port: { label: "SMTP Port" },
  smtp_encryption: { label: "SMTP Encryption" },
  smtp_username: { label: "SMTP Username" },
  email_app_password: { label: "App password" },
  time_format: { label: "Time Format" },
  date_format: { label: "Date Format" },
  email_logo: { label: "Email Logo" },
  order_prefix: { label: "Order Prefix" },
  order_include_year: { label: "Include Year" },
  order_prefix_padding: { label: "Padding", type: "number" },
  order_no_reset: { label: "Reset Preference" },
  tally_sync_on_approval: { label: "Push to Tally on Approval" },
  is_tally_sync: { label: "Tally Sync", type: "number" },
  tally_sync_host: { label: "Tally Sync Host", max: 255 },
  tally_sync_client_id: { label: "Tally Client ID", max: 150 },
  tally_sync_apikey: { label: "Tally API Key", max: 512 },
  tally_sync_voucher_type: { label: "Tally Voucher type", max: 512 },
  tally_sync_company_id: { label: "Tally Company ID", max: 100 },
  tally_sync_api_path: { label: "Tally API Path", max: 150 },

  created_by: { label: "Created By", type: "number" },
  modified_by: { label: "Modified By", type: "number" },
  status: { label: "Status" }
};
export const mailTestValidationRules = {
  company_id: { label: "Company ID", type: "number" },
  company_name: { label: "Company Name" },
  sender_name: { label: "Sender Name", required: true },
  sender_email: { label: "Sender Email", type: "email", required: true },
  mail_provider: { label: "Mail Provider", required: true },
  smtp_host: { label: "SMTP Host" },
  smtp_port: { label: "SMTP Port" },
  smtp_encryption: { label: "SMTP Encryption" },
  smtp_username: { label: "SMTP Username" },
  email_app_password: { label: "Email App Password", required: true }
};
export const dbTestValidationRules = {
  db_host: { label: "DB Host" },
  db_port: { label: "DB Port" },
  db_name: { label: "DB Name" },
  db_username: { label: "DB Username" },
  db_password: { label: "DB Password" }
};
export const getLogoExtension = (file = {}) => {
  const mime = String(file.mimetype || "").toLowerCase();
  if (mime === "image/png") return ".png";
  if (mime === "image/webp") return ".webp";
  if (mime === "image/svg+xml") return ".svg";
  return ".jpg";
};
export const dumpTable = ({ table, where, outputFile }) =>
  new Promise((resolve, reject) => {
    const args = [
      `-h${env.DB_HOST}`,
      `-P${env.DB_PORT || 3306}`,
      `-u${env.DB_USER}`,
      `-p${env.DB_PASSWORD}`,

      "--single-transaction",
      "--skip-lock-tables",
      "--no-tablespaces",
      "--set-gtid-purged=OFF",

      env.DB_NAME,
      `${env.DB_PREFIX}${table}`
    ];

    if (where) args.push(`--where=${where}`);
    const mysqldumpPath = env.MYSQLDUMP_BIN || "mysqldump";
    const child = spawn(mysqldumpPath, args, {
      stdio: ["ignore", "pipe", "pipe"]
    });
    const writeStream = fs.createWriteStream(outputFile, { flags: "a" });

    child.stdout.pipe(writeStream, { end: false });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", reject);

    child.on("close", (code) => {
      writeStream.end(() => {
        if (code === 0) resolve();
        else reject(new Error(stderr || `mysqldump failed for ${table}`));
      });
    });
  });
