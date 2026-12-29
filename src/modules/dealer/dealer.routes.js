import { dealerLedger, dealerLedgerPdf } from "./dealer.ledger.js";
import { canAccessDealers } from "#shared/models/hierarchy.model.js";
import { failureResponse } from "#shared/utils/apiResponse.js";
import { importDealers, syncCreditLimits } from "./dealer.import.js";
import { loadTallySettings } from "#tally-sync/config/tally.config.js";
import { syncGroups } from "./dealer.groups.js";
import express from "express";
import * as dealerController from "./dealer.controller.js";
import { requirePermission } from "#middlewares/permissions.middleware.js";

const dealerRoute = express.Router();

async function checkDealerAccess(req, res, next) {
  try {
    const ids = req.params.id ? [req.params.id] : req.body.ids;
    if (!(await canAccessDealers(req.user, ids))) {
      return failureResponse(res, { httpStatus: 403, message: "Dealer outside your team." });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

// 1. Static Routes (फिक्स नावाचे routes नेहमी सर्वात वर)
dealerRoute.get("/ledger", loadTallySettings, dealerLedger);
dealerRoute.get("/ledger/pdf", loadTallySettings, dealerLedgerPdf);
dealerRoute.post("/", requirePermission(["dealers", "dealer"], "view"), dealerController.list);
dealerRoute.post("/tally/import", requirePermission(["dealers", "dealer"], "create"), loadTallySettings, importDealers);
dealerRoute.post(
  "/tally/credit-limits",
  requirePermission(["dealers", "dealer"], "edit"),
  loadTallySettings,
  syncCreditLimits
);
dealerRoute.post("/tally/groups", requirePermission(["dealers", "dealer"], "edit"), loadTallySettings, syncGroups);
dealerRoute.post(
  "/delete",
  requirePermission(["dealers", "dealer"], "delete"),
  checkDealerAccess,
  dealerController.changeStatus
);
dealerRoute.put("/create", requirePermission(["dealers", "dealer"], "create"), dealerController.getdealerDetails);

// 2. Dynamic Routes (एका पॅरामीटरचे routes त्यानंतर)
dealerRoute.get(
  "/:id",
  requirePermission(["dealers", "dealer"], "view"),
  checkDealerAccess,
  dealerController.getdealerDetails
);
dealerRoute.get(
  "/sync-to-tally/:id",
  requirePermission(["dealers", "dealer"], "view"),
  checkDealerAccess,
  loadTallySettings,
  dealerController.syncTally
);
dealerRoute.get("/get-dealer/:id", checkDealerAccess, dealerController.getdealerDetails);
dealerRoute.post(
  "/:id",
  requirePermission(["dealers", "dealer"], "edit"),
  checkDealerAccess,
  dealerController.getdealerDetails
);

// 3. Nested Dynamic Routes (जास्त पॅरामीटरचे routes सर्वात शेवटी)
dealerRoute.get(
  "/history/:id",
  requirePermission(["dealers", "dealer"], "view"),
  checkDealerAccess,
  dealerController.history
);
dealerRoute.post(
  "/:id/:approval_status",
  requirePermission(["dealers", "dealer"], "edit"),
  checkDealerAccess,
  loadTallySettings,
  dealerController.authoriseUser
);

export default dealerRoute;
