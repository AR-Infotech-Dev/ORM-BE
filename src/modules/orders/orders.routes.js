import express from 'express';
import bookingRoutes from './booking/orderBooking.routes.js';
import confirmationRoutes from './confirmation/confirmation.routes.js';
import invoiceRoutes from './invoice/invoices.routes.js';

const ordersRoutes = express.Router();

ordersRoutes.use('/', confirmationRoutes);
ordersRoutes.use('/', invoiceRoutes);
ordersRoutes.use('/', bookingRoutes);

export default ordersRoutes;
