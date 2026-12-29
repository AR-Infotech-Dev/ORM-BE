import * as model from './salesman.model.js'

export async function getSalesmanDashboard (user) {
  const ids = [Number(user.company_id), Number(user.user_id)]
  if (!ids.every(id => Number.isSafeInteger(id) && id > 0)) return null

  const now = new Date(Date.now() + 330 * 60000)
  const iso = date => date.toISOString().slice(0, 10)
  const today = iso(now)
  const month = today.slice(0, 8) + '01'
  const days = Array.from({ length: 7 }, (_, i) => iso(new Date(now.getTime() - (6 - i) * 86400000)))
  const scope = { ids, today, month, start: days[0] < month ? days[0] : month }
  const [orders, sales, recent_orders, pending_orders, top_dealers, dealers] = await Promise.all([
    model.dailyOrders(scope), model.dailySales(scope), model.listOrders(scope),
    model.listOrders(scope, true), model.topDealers(scope), model.dealerBalances(scope)
  ])
  const series = (rows, key) => days.map(day => Number(rows.find(r => r.day === day)?.[key] || 0))
  const weekly_sales = [0, 0, 0, 0, 0]
  for (const sale of sales) {
    if (sale.day >= month) weekly_sales[Math.floor((Number(sale.day.slice(-2)) - 1) / 7)] += Number(sale.amount)
  }
  const collections = []
  const credit_alerts = []
  const inactive = []
  for (const dealer of dealers) {
    const { dealer_id, name, mobile, credit_limit, outstanding_amount, idle_days, reserved } = dealer
    const amount = Number(outstanding_amount)
    const contact = { dealer_id, name, mobile }
    if (amount > 0) collections.push({ ...contact, amount })
    const usage = credit_limit > 0 ? (amount + Number(reserved)) * 100 / credit_limit : 0
    if (usage >= 80) credit_alerts.push({ ...contact, usage: Math.round(usage) })
    if (idle_days >= 30) inactive.push({ ...contact, idle_days })
  }
  return {
    role: user.role_slug, scope: 'salesman', today, recent_orders, pending_orders, top_dealers,
    collections, credit_alerts: credit_alerts.sort((a, b) => b.usage - a.usage),
    inactive: inactive.sort((a, b) => b.idle_days - a.idle_days),
    order_series: series(orders, 'quantity'), sales_series: series(sales, 'amount'), weekly_sales,
    monthly_orders: orders.reduce((sum, r) => sum + (r.day >= month ? Number(r.quantity) : 0), 0)
  }
}
