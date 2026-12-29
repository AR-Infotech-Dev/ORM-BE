import { getStockShortages } from "#modules/orders/shared/orders.model.js";
import { getOpenOrdersTotal } from "./dealer.model.js";

// Approved pan ajun dispatch na zalele orders cha total
export const OPEN_STATUSES = ["confirmed", "packed"];

const money = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

// Ek ch jagi sagle credit numbers, jyacha result screen ani history donhi madhe vaparta yeto
export const buildCreditSnapshot = async ({ dealer, company_id, order_id = 0, order_total }) => {
  const open_total = await getOpenOrdersTotal({
    company_id,
    dealer_id: dealer.dealer_id,
    exclude_order_id: order_id
  });
  const credit_limit = Number(dealer.credit_limit);
  const outstanding = Number(dealer.outstanding_amount);
  const exposure = money(outstanding + open_total);
  const available = money(credit_limit - exposure);
  const total = money(order_total);

  // console.log('credit_limit : ', credit_limit);
  // console.log('outstanding : ', outstanding);
  // console.log('exposure : ', exposure);
  // console.log('available : ', available);
  // console.log('total : ', total);

  return {
    credit_limit,
    outstanding,
    open_orders: open_total,
    available,
    order_total: total,
    exceeds_credit: total > available
  };
};
// Reasons: ek ch function, bookOrder ani approval screen donhi vaparte
export const buildApprovalReasons = async ({ credit, items, company_id }) => {
  const reasons = [];

  if (credit.exceeds_credit) {
    reasons.push({
      code: "CREDIT_EXCEEDED",
      severity: "blocking", // hyamule order pending_approval madhe jato
      data: {
        order_total: credit.order_total,
        available: credit.available,
        over_by: credit.over_by
      }
    });
  }

  const shortages = await getStockShortages({ company_id, items });
  if (shortages.length) {
    reasons.push({
      code: "STOCK_SHORT",
      severity: "warning",
      data: { items: shortages }
    });
  }

  return reasons;
};
