import express from 'express';
import * as dealerController from './dealer.controller.js';
import { requirePermission } from '#middlewares/permissions.middleware.js';

const dealerRoute = express.Router();

// 1. Static Routes (फिक्स नावाचे routes नेहमी सर्वात वर)
dealerRoute.post('/', requirePermission(['dealers', 'dealer'], 'view'), dealerController.list);
dealerRoute.post('/delete', requirePermission(['dealers', 'dealer'], 'delete'), dealerController.changeStatus);
dealerRoute.put('/create', requirePermission(['dealers', 'dealer'], 'create'), dealerController.getdealerDetails);

// 2. Dynamic Routes (एका पॅरामीटरचे routes त्यानंतर)
dealerRoute.get('/:id', requirePermission(['dealers', 'dealer'], 'view'), dealerController.getdealerDetails);
dealerRoute.post('/:id', requirePermission(['dealers', 'dealer'], 'edit'), dealerController.getdealerDetails);

// 3. Nested Dynamic Routes (जास्त पॅरामीटरचे routes सर्वात शेवटी)
dealerRoute.get(
  '/history/:id',
  requirePermission(['dealers', 'dealer'], 'view'),
  dealerController.history
);
dealerRoute.post(
  '/:id/:approval_status',
  requirePermission(['dealers', 'dealer'], 'edit'),
  dealerController.authoriseUser
);


export default dealerRoute;
