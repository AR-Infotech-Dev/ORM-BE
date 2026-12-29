import { getSalesmanDashboard } from './salesman.service.js';
import { getRoleSlug, isSalesmanRole } from '#shared/utils/role.utils.js';
import { isDealerUser } from '../orders/shared/orders.helper.js';
import { getDealerDashboard } from './dealer.service.js';
import * as DashboardService from './dashboard.service.js';
import { successResponse, failureResponse } from '#shared/utils/apiResponse.js';

export const overview = async (req, res) => {
  try {
    let service = DashboardService.getDashboardOverview;
    if (isDealerUser(req.user)) service = getDealerDashboard;
    else if (isSalesmanRole(req.user) || getRoleSlug(req.user) === 'salesman') service = getSalesmanDashboard;
    const data = await service(req.user, req.body);
    if (!data) {
      return failureResponse(res, { code: 2008, httpStatus: 403, message: 'Dashboard account unavailable' });
    }

    return successResponse(res, {
      code: 1004,
      httpStatus: 200,
      data: {
        data
      }
    });
  } catch (error) {
    console.error(error);
    return failureResponse(res, {
      code: 2008,
      httpStatus: 500,
      message: 'Unable to load dashboard'
    });
  }
};
