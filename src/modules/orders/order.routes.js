import express from "express";
import * as orderController from "./order.controller.js";
import { requirePermission } from "#middlewares/permissions.middleware.js";

const productRoutes = express.Router();

productRoutes.post("/", requirePermission(["orders/booking"], "view"), orderController.list);
productRoutes.put("/create", requirePermission(["orders/booking"], "create"), orderController.getOrderDetails);
productRoutes.get("/:id", requirePermission(["orders"], "view"), orderController.getOrderDetails);
productRoutes.post("/:id", requirePermission(["orders"], "update"), orderController.getOrderDetails);
productRoutes.post("/delete", requirePermission(["orders"], "delete"), orderController.list);

export default productRoutes;
