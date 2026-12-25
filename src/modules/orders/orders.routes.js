import { invoiceList, invoiceDetails, invoicePdf } from './invoice/invoice.controller.js';
import { loadTallySettings } from "#tally-sync/config/tally.config.js";
import express from 'express';
import * as bookingController from './booking/booking.controller.js';
import * as confirmationController from './confirmation/confirmation.controller.js';
import * as readyStockController from './ready-stock/ready-stock.controller.js';
import * as dispatchController from './dispatch/dispatch.controller.js';
import * as packingController from './packaging/packaging.controller.js';
import { requirePermission } from '#middlewares/permissions.middleware.js';

const ordersRoutes = express.Router();

ordersRoutes.post('/invoices', requirePermission('invoice', 'view'), invoiceList);
ordersRoutes.get('/invoices/:id/pdf', requirePermission('invoice', 'view'), invoicePdf);
ordersRoutes.get('/invoices/:id', requirePermission('invoice', 'view'), invoiceDetails);

ordersRoutes.post('/confirmation', requirePermission(['confirmation'], 'view'), confirmationController.list);
ordersRoutes.get('/confirmation/:id', requirePermission(['confirmation'], 'view'), confirmationController.details);
ordersRoutes.post(
  '/confirmation/:id/confirm',
  requirePermission(['confirmation'], 'edit'),
  loadTallySettings,
  confirmationController.confirm
);
ordersRoutes.post('/confirmation/:id/tally-invoice', requirePermission(['confirmation'], 'edit'), loadTallySettings, confirmationController.retryTally);
// ordersRoutes.post('/confirmation/:id/tally', requirePermission(['confirmation'], 'edit'), confirmationController.retryTally);
ordersRoutes.post('/confirmation/:id/hold', requirePermission(['confirmation'], 'edit'), confirmationController.hold);
ordersRoutes.post(
  '/confirmation/:id/reject',
  requirePermission(['confirmation'], 'edit'),
  confirmationController.reject
);
ordersRoutes.post(
  '/confirmation/:id/send-back',
  requirePermission(['confirmation'], 'edit'),
  confirmationController.sendBack
);

ordersRoutes.post('/ready-stock', requirePermission(['order-ready-stock'], 'view'), readyStockController.list);
ordersRoutes.get(
  '/ready-stock/order/:orderId',
  requirePermission(['order-ready-stock'], 'view'),
  readyStockController.getDetails
);

ordersRoutes.post('/dispatch', requirePermission(['order-dispatch'], 'view'), dispatchController.list);
ordersRoutes.post(
  '/dispatch/eligible-orders',
  requirePermission(['order-dispatch'], 'create'),
  dispatchController.eligibleOrders
);
ordersRoutes.get(
  '/dispatch/ready-order/:orderId',
  requirePermission(['order-dispatch'], 'create'),
  dispatchController.getReadyOrder
);
ordersRoutes.get('/dispatch/:dispatchId', requirePermission(['order-dispatch'], 'view'), dispatchController.details);
ordersRoutes.put('/dispatch/create', requirePermission(['order-dispatch'], 'create'), dispatchController.save);
ordersRoutes.post(
  '/dispatch/:dispatchId/approve',
  requirePermission(['order-dispatch'], 'edit'),
  dispatchController.approve
);
ordersRoutes.post(
  '/dispatch/:dispatchId/reject',
  requirePermission(['order-dispatch'], 'edit'),
  dispatchController.reject
);
ordersRoutes.post('/packing', requirePermission(['orders/packing'], 'view'), packingController.list);
ordersRoutes.get('/packing/:id', requirePermission(['orders/packing'], 'view'), packingController.getDetails);
ordersRoutes.post('/packing/:id/save', requirePermission(['orders/packing'], 'view'), packingController.saveProgress);
ordersRoutes.post('/packing/:id/pack', requirePermission(['orders/packing'], 'view'), packingController.markPacked);

ordersRoutes.post('/', requirePermission(['orders/booking'], 'view'), bookingController.list);
ordersRoutes.post('/delete', requirePermission(['orders/booking'], 'delete'), bookingController.changeStatus);
ordersRoutes.put('/create', requirePermission(['orders/booking'], 'create'), bookingController.getOrderDetails);
ordersRoutes.get('/:id', requirePermission(['orders/booking'], 'view'), bookingController.getOrderDetails);
ordersRoutes.post('/:id', requirePermission(['orders/booking'], 'edit'), bookingController.getOrderDetails);
ordersRoutes.get('/history/:id', requirePermission('orders/booking', 'view'), bookingController.history);

export default ordersRoutes;
