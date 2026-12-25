import express from "express";

import { verifyToken } from "#middlewares/auth.middleware.js";
import systemRoutes from "#modules/system/system.routes.js";
import loginRoutes from "#modules/auth/auth.routes.js";
import usersRoutes from "#modules/users/users.routes.js";
import menuRoutes from "#modules/menus/menus.routes.js";
import dashboardRoutes from "#modules/dashboard/dashboard.routes.js";
import notificationRoutes from "#modules/notifications/notifications.routes.js";
import categoryRoutes from "#modules/categories/categories.routes.js";
import companyRoutes from "#modules/company/company.routes.js";
import companySettingRoutes from "#modules/company/company-setting.routes.js";
import moduleAccessRoutes from "#modules/module-access/module-access.routes.js";
import bootstrapRoutes from "#modules/bootstrap/bootstrap.routes.js";
import userroleRoutes from "#modules/userrole/userrole.routes.js";

import productRoutes from "#modules/product/product.routes.js";
import dealerRoutes from "#modules/dealer/dealer.routes.js";
import visitRoutes from "#modules/visit/visit.routes.js";
import myTeamsRoutes from "#modules/myTeams/myTeams.routes.js";
import ordersRoutes from "#modules/orders/orders.routes.js";

const router = express.Router();
router.use("/", loginRoutes);
router.use("/", bootstrapRoutes);
router.use("/dashboard", verifyToken, dashboardRoutes);
router.use("/users", verifyToken, usersRoutes);
router.use("/system", verifyToken, systemRoutes);
router.use("/menus", verifyToken, menuRoutes);
router.use("/categories", verifyToken, categoryRoutes);
router.use("/companies", verifyToken, companyRoutes);
router.use("/application-setting", verifyToken, companySettingRoutes);
router.use("/permissions", verifyToken, moduleAccessRoutes);
router.use("/notifications", verifyToken, notificationRoutes);
router.use("/user-roles", verifyToken, userroleRoutes);

router.use("/dealers", verifyToken, dealerRoutes);
router.use("/products", verifyToken, productRoutes);
router.use("/visits", verifyToken, visitRoutes);
router.use("/teams", verifyToken, myTeamsRoutes);
router.use("/orders", verifyToken, ordersRoutes);

export default router;
