import { loadTallySettings } from '#tally-sync/config/tally.config.js';
import express from 'express';
import * as productController from './product.controller.js';
import { tallyPreview, tallyImport, saveTallyItemCode, syncTallyStock } from './product.tally.controller.js';
import { requirePermission } from '#middlewares/permissions.middleware.js';
import { uploadImages } from '#shared/utils/files.js';

const productRoutes = express.Router();
const canViewProduct = requirePermission(['products', 'product', 'catalogue'], 'view', { matchAnyLink: true });

productRoutes.post('/', canViewProduct, productController.list);
productRoutes.post('/delete', requirePermission(['products', 'product'], 'delete'), productController.changeStatus);
productRoutes.put('/create', requirePermission(['products', 'product'], 'create'), productController.getProductDetails);
productRoutes.post(
  '/tally/stock-sync',
  requirePermission(['products', 'product'], 'edit'),
  loadTallySettings,
  syncTallyStock
);
productRoutes.post(
  '/tally/preview',
  requirePermission(['products', 'product'], 'create'),
  loadTallySettings,
  tallyPreview
);
productRoutes.post(
  '/tally/item-code',
  requirePermission(['products', 'product'], 'edit'),
  loadTallySettings,
  saveTallyItemCode
);
productRoutes.post(
  '/tally/import',
  requirePermission(['products', 'product'], 'create'),
  loadTallySettings,
  tallyImport
);
productRoutes.get('/:id', canViewProduct, productController.getProductDetails);
productRoutes.get('/history/:id', requirePermission(['products', 'product'], 'edit'), productController.history);
productRoutes.post('/:id', requirePermission(['products', 'product'], 'edit'), productController.getProductDetails);
productRoutes.post(
  '/:id/images',
  requirePermission(['products', 'product'], 'edit'),
  uploadImages('product_images'),
  productController.updateProductImage
);
productRoutes.delete(
  '/:id/images/:name',
  requirePermission(['products', 'product'], 'edit'),
  productController.updateProductImage
);

export default productRoutes;
