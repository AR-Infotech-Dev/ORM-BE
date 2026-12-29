import express from "express";
import { requirePermission } from "#middlewares/permissions.middleware.js";
import * as bookingController from "./booking.controller.js";
export const ordersBookingRoutes = express.Router();
// ORDER BOOKING ROUTES
ordersBookingRoutes.post("/", requirePermission(["orders/booking"], "view"), bookingController.list);
ordersBookingRoutes.post("/delete", requirePermission(["orders/booking"], "delete"), bookingController.changeStatus);
ordersBookingRoutes.put("/create", requirePermission(["orders/booking"], "create"), bookingController.getOrderDetails);
ordersBookingRoutes.get("/:id", requirePermission(["orders/booking"], "view"), bookingController.getOrderDetails);
ordersBookingRoutes.post("/:id", requirePermission(["orders/booking"], "edit"), bookingController.getOrderDetails);
ordersBookingRoutes.get("/history/:id", requirePermission("orders/booking", "view"), bookingController.history);
export default ordersBookingRoutes;
