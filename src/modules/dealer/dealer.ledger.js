import { getSpecificDetails } from '#shared/models/common.model.js';
import { failureResponse } from '#shared/utils/apiResponse.js';
import { isDealerUser } from '../orders/shared/orders.helper.js';
import { getLedgerStatement, getLedgerStatementPdf } from '#tally-sync/services/reports.service.js';
import { getTallyConfig } from '#tally-sync/config/tally.config.js';

export const dealerLedgerPdf = (req, res) => statement(req, res, true);
export const dealerLedger = (req, res) => statement(req, res, false);

async function statement (req, res, asPdf) {
  const fail = (httpStatus, message) => failureResponse(res, { httpStatus, message });
  const company_id = Number(req.user.company_id);
  const dealer_id = Number(req.user.reference_id);
  if (!isDealerUser(req.user) || ![company_id, dealer_id].every(id => Number.isSafeInteger(id) && id > 0)) {
    return fail(403, 'Dealer access required');
  }
  if (!getTallyConfig(company_id).enabled) return fail(503, 'Tally sync is disabled');

  try {
    const dealer = await getSpecificDetails('dealers', 'name, credit_limit, credit_days', { company_id, dealer_id, status: 'active' });
    const ledger_name = dealer?.name?.trim();
    if (!ledger_name) return fail(403, 'Dealer ledger unavailable');

    const today = new Date(Date.now() + 330 * 60000);
    const startYear = today.getUTCFullYear() - (today.getUTCMonth() < 3 ? 1 : 0);
    const { from_date = startYear + '-04-01', to_date = today.toISOString().slice(0, 10) } = req.query;
    const valid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
    if (!valid(from_date) || !valid(to_date) || from_date > to_date || Date.parse(to_date) - Date.parse(from_date) > 365 * 86400000) {
      return fail(400, 'Select a valid period of up to 366 days');
    }
    res.set('Cache-Control', 'private, no-store');
    if (!asPdf) {
      const { data } = await getLedgerStatement({ ledger_name, from_date, to_date });
      if (!Array.isArray(data?.entries) || data.ledger_name?.trim() !== ledger_name) {
        return fail(502, 'Unable to verify the Tally ledger');
      }
      return res.json({ success: true, data: {
        ...data, credit_limit: Number(dealer.credit_limit), credit_days: dealer.credit_days
      } });
    }
    const pdf = await getLedgerStatementPdf({
      ledger_name,
      from_date,
      to_date,
      report_format: 'condensed',
      enable_stripe_view: 'yes'
    });
    if (!Buffer.isBuffer(pdf) || pdf.subarray(0, 5).toString() !== '%PDF-') {
      return fail(502, 'Tally did not return a PDF');
    }
    return res
      .set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="ledger-${from_date}-${to_date}.pdf"`,
        'Cache-Control': 'private, no-store'
      })
      .send(pdf);
  } catch (error) {
    console.error('Dealer ledger', error.code, error.requestId);
    return fail(error.code === 'TALLY_TIMEOUT' ? 504 : 502, 'Unable to load the Tally ledger statement');
  }
}
