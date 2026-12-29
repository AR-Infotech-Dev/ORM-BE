import { getTallyConfig } from "../config/tally.config.js";
import { TALLY_ENDPOINTS } from "../config/tally.endpoints.js";
import { TallyError } from "../utils/tally.error.js";

async function readResponse(response) {
  const type = (response.headers.get("content-type") || "").toLowerCase();
  const status = response.status;
  const bytes = Buffer.from(await response.arrayBuffer());
  if (response.ok && (type.includes("application/pdf") || bytes.subarray(0, 5).toString() === "%PDF-")) {
    return bytes;
  }

  let data = null;
  const body = bytes.toString("utf8").trim();
  if (body) {
    try {
      data = JSON.parse(body);
    } catch {
      if (!type.startsWith("text/plain")) {
        throw new TallyError(`Unexpected Tally response (HTTP ${status})`, { code: "TALLY_RESPONSE", status });
      }
      data = body;
    }
  }
  if (!response.ok || data?.success === false || data?.flag === "F") {
    const message = typeof data === "string" ? data : data?.message || data?.msg;
    throw new TallyError(message || `Tally request failed (HTTP ${status})`, {
      data,
      code: data?.code ?? "TALLY_API",
      requestId: data?.request_id,
      status
    });
  }
  return data;
}
export async function tallyRequest({ endpoint, method = "GET", payload, params = {} }) {
  const { enabled, host, apiPath, clientId, apiKey, timeout } = getTallyConfig();
  if (!enabled) throw new TallyError("Tally sync is disabled for this company.", { code: "TALLY_CONFIG" });
  const prefix = endpoint === TALLY_ENDPOINTS.HEALTH || !apiPath ? "" : "/" + apiPath;
  const url = new URL(host + prefix + endpoint);
  if (url.origin !== new URL(host).origin) {
    throw new TallyError("Invalid Tally endpoint", { code: "TALLY_CONFIG" });
  }
  for (const [key, value] of Object.entries(params)) {
    if (value != null) url.searchParams.set(key, value);
  }
  const headers = { "X-Client-ID": clientId, "X-API-Key": apiKey };
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const body = JSON.stringify(payload);
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await fetch(url, { method, headers, body, signal, redirect: "error" });
    if (endpoint === TALLY_ENDPOINTS.LEDGER_STATEMENT_PDF) return await readResponse(response);
    return await response.json();
  } catch (cause) {
    if (cause instanceof TallyError) throw cause;
    if (signal.aborted) throw new TallyError("Tally request timed out", { code: "TALLY_TIMEOUT", cause });
    throw new TallyError("Tally connection failed", { code: "TALLY_NETWORK", cause });
  }
}
