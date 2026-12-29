# Tally Sync

Use the services from the ORM backend. Set these values in the backend .env file.

```dotenv
TALLY_SYNC_HOST=
TALLY_SYNC_API_PATH=
TALLY_SYNC_CLIENT_ID=
TALLY_SYNC_APIKEY=
TALLY_SYNC_COMPANY_ID=
TALLY_SYNC_TIMEOUT=30000
```

Set the host to the server URL including the protocol. The API path is a relative prefix, skipped for /health. Timeout is in milliseconds. The client reads settings on demand.

## Reading data

```js
import { getHealth, getCompanies, getLedgers, getStockItems, getOutstanding } from "#tally-sync/index.js";

const health = await getHealth();
const companies = await getCompanies();
const companyId = "01";
const dealers = await getLedgers({ companyId }); // defaults to Sundry Debtors
const products = await getStockItems({ companyId });
const outstanding = await getOutstanding({ companyId, dealer_code: "AR-02", to_date: "2026-12-16" });
```

Use a trusted company mapping and preserve leading zeros. Omitting companyId uses the configured default for single-company operations. Pass report filters in the same snake_case as the Postman body. Comparison reports take companyIds as an array. Pass raw query values without URL encoding.

## Posting vouchers

```js
import { pushSales, getSalesPdf } from "#tally-sync/index.js";

export function sendInvoice(companyId, invoiceId, sales) {
  return pushSales({ companyId, idempotencyKey: `orm:${companyId}:invoice:${invoiceId}`, sales });
}

export function readInvoicePdf(company, voucherNumber) {
  return getSalesPdf({ company, voucherNumber });
}
```

Pass the inner voucher object from the collection. The service adds destination and idempotency_key. Use the same key and payload when retrying the same operation. The client never retries automatically.

| Function          | Record property |
| ----------------- | --------------- |
| createLedger      | ledger          |
| pushSales         | sales           |
| pushSalesOrder    | salesOrder      |
| pushPurchase      | purchase        |
| pushPurchaseOrder | purchaseOrder   |
| pushReceipt       | receipt         |
| pushPayment       | payment         |
| pushMfgJournal    | mfgJournal      |

Responses preserve the server JSON including request_id and status. Acceptance can precede connector completion. Check Buffer.isBuffer(result) before serving a PDF, since the server can also return JSON. retrySalesPdf(requestId) retries PDF generation only. getSalesOrder takes { company, ledgerName, voucherNo }.

Invalid arguments throw TypeError. Configuration, network, timeout and API failures throw TallyError with code and optional status and requestId. A timeout may occur after a voucher was accepted. Check its status before resubmitting.
