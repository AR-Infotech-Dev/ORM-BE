import express from "express";
import { requirePermission } from "#middlewares/permissions.middleware.js";
import { loadTallySettings } from "#tally-sync/config/tally.config.js";
import * as confirmationController from "./confirmation.controller.js";

export const ordersConfirmationRoutes = express.Router();

// ORDER CONFIRMATION ROUTES
ordersConfirmationRoutes.post(
  "/confirmation",
  requirePermission(["confirmation"], "view"),
  confirmationController.list
);
ordersConfirmationRoutes.get(
  "/confirmation/:id",
  requirePermission(["confirmation"], "view"),
  confirmationController.details
);
ordersConfirmationRoutes.post(
  "/confirmation/:id/confirm",
  requirePermission(["confirmation"], "edit"),
  loadTallySettings,
  confirmationController.confirm
);
ordersConfirmationRoutes.post(
  "/confirmation/:id/tally-invoice",
  requirePermission(["confirmation"], "edit"),
  loadTallySettings,
  confirmationController.retryTally
);
ordersConfirmationRoutes.post(
  "/confirmation/:id/hold",
  requirePermission(["confirmation"], "edit"),
  confirmationController.hold
);
ordersConfirmationRoutes.post(
  "/confirmation/:id/reject",
  requirePermission(["confirmation"], "edit"),
  confirmationController.reject
);
ordersConfirmationRoutes.post(
  "/confirmation/:id/send-back",
  requirePermission(["confirmation"], "edit"),
  confirmationController.sendBack
);
export default ordersConfirmationRoutes;
