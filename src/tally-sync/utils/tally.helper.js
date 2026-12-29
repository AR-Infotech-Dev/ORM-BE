import { tallyRequest } from "../client/tally.client.js";
import { createHash } from "node:crypto";
import { getTallyConfig } from "../config/tally.config.js";

export const getRequestID = (company_id, uniqueKey) =>
  createHash("sha256")
    .update(JSON.stringify([getTallyConfig().companyId, String(company_id), uniqueKey]))
    .digest("hex");

export function requiredText(value, field) {
  if ((typeof value !== "string" && !Number.isFinite(value)) || !String(value).trim()) {
    throw new TypeError(`Tally ${field} is required`);
  }
  return String(value).trim();
}

function resolveCompany(companyId) {
  const id = requiredText(getTallyConfig().companyId, "companyId");
  if (companyId !== undefined && String(companyId).trim() !== id) throw new TypeError("Tally company mismatch");
  return id;
}

export const companyRequest =
  (endpoint) =>
  ({ companyId, company_id, ...filters } = {}) => {
    return tallyRequest({
      endpoint,
      method: "POST",
      payload: { ...filters, company_id: resolveCompany(companyId === undefined ? company_id : companyId) }
    });
  };

export const pushRequest =
  (endpoint, key, input = key) =>
  ({ companyId, idempotencyKey, [input]: record } = {}) => {
    if (!record || typeof record !== "object" || Array.isArray(record) || !Object.keys(record).length) {
      throw new TypeError(`Tally ${input} must be a non-empty object`);
    }
    return tallyRequest({
      endpoint,
      method: "POST",
      payload: {
        idempotency_key: requiredText(idempotencyKey, "idempotencyKey"),
        destination: { company_id: resolveCompany(companyId) },
        [key]: record
      }
    });
  };
