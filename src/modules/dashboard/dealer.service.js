import { getDealerCredit } from '../dealer/dealer.model.js';
import { buildCreditSnapshot } from '../dealer/dealer.credit.service.js';
import {
  getOrderStatusCounts,
  getDealerOrders,
  getRecentOrders,
  getDealerInvoices,
  getFrequentlyOrderedProducts,
  getNewProducts,
  getDealerSalesman
} from './dashboard.model.js';

export async function getDealerDashboard (user) {
  const company_id = Number(user.company_id);
  const dealer_id = Number(user.reference_id);
  if (![company_id, dealer_id].every(id => Number.isSafeInteger(id) && id > 0)) return null;

  const scope = { company_id, dealer_id };
  const dealer = await getDealerCredit(scope);
  if (!dealer || dealer.status !== 'active') return null;

  const [credit, [orders], recent_orders, invoices, frequently_ordered, new_products, [salesman], order_status_counts] = await Promise.all([
    buildCreditSnapshot({ dealer, company_id, order_total: 0 }),
    getDealerOrders(scope),
    getRecentOrders(scope),
    getDealerInvoices(scope),
    getFrequentlyOrderedProducts(scope),
    getNewProducts(scope),
    getDealerSalesman(scope),
    getOrderStatusCounts(scope)
  ]);
  console.log('da : ', frequently_ordered);
  return {
    role: user.role_slug,
    order_status_counts,
    salesman: salesman ?? null,
    scope: 'dealer',
    credit_limit: credit.credit_limit,
    outstanding: credit.outstanding,
    available_credit: credit.available,
    open_orders_amount: credit.open_orders,
    total_orders: Number(orders.total),
    pending_orders: Number(orders.pending),
    monthly_orders: Number(orders.monthly),
    monthly_invoices: invoices.reduce((sum, row) => sum + Number(row.quantity), 0),
    weekly_sales: Array.from({ length: 5 }, (_, index) =>
      Number(invoices.find(row => Number(row.bucket) === index)?.amount ?? 0)
    ),
    recent_orders,
    frequently_ordered,
    new_products
  };
}
