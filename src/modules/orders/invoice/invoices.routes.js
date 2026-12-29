import express from "express";
import { requirePermission } from "#middlewares/permissions.middleware.js";
import { loadTallySettings } from "#tally-sync/config/tally.config.js";
import { invoiceList, invoicePdf, invoiceDetails } from "./invoice.controller.js";
import { syncInvoices } from "./invoice.tally.controller.js";

export const ordersInvoicesRoutes = express.Router();

// INVOICE ROUTES
ordersInvoicesRoutes.post("/invoices/sync", requirePermission("invoice", "add"), loadTallySettings, syncInvoices);
ordersInvoicesRoutes.post("/invoices", requirePermission("invoice", "view"), invoiceList);
ordersInvoicesRoutes.get("/invoices/:id/pdf", requirePermission("invoice", "view"), invoicePdf);
ordersInvoicesRoutes.get("/invoices/:id", requirePermission("invoice", "view"), invoiceDetails);

export default ordersInvoicesRoutes;
