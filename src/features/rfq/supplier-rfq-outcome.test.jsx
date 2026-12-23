import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, VENDOR_PROFILE } from '@/test/fixtures';
import RfqsPage from '@/app/rfqs/page';
import { detailShown } from './rfqScreen.testutil';

// Issue #287: the supplier's RFQ detail described the whole tender while
// holding only this supplier's own slice of it.
//
// The sealed-tender rule (rfqIncludeFor in backend/controllers/rfq.controller.js)
// returns a supplier exactly one bid — theirs — so "N bid(s) received" read
// "1 bid(s) received" on a tender with twenty quotes in it, "Evaluation:
// Review ready" claimed to know the buyer's queue, and "Order raised /
// Conversion completed" fired off `status === 'Awarded'` whoever had won and
// whether or not a purchase order existed. Each fixture below is one of those
// states, asserted from what the API actually hands a supplier.

const OWN_BID = {
  vendorId: 'VND-00001',
  vendorName: 'Test Supplier Pvt Ltd',
  unitPrices: { 10: 1000 },
  gstRate: '18%',
  freight: 0,
  deliveryLeadTimeDays: 7,
  validityDate: '2026-10-24T00:00:00.000Z',
  remarks: 'Quote Ref: N/A | Discount: 0% | Incoterms: EXW',
  submittedAt: '2026-09-24T11:31:29.316Z',
};

const BASE_RFQ = {
  id: 'RFQ-2026-005',
  description: 'Flange order',
  status: 'Bidding Open',
  deadlineDate: '2026-09-30T00:00:00.000Z',
  currency: 'INR',
  rfqType: 'AN',
  createdDate: '2026-09-23T00:00:00.000Z',
  sapDocNumber: '6000000072',
  items: [{ line: 10, materialCode: 'MAT-0032', description: 'Flange 80NB', quantity: 10, uom: 'KG', targetPrice: null }],
  // A supplier's payload carries no invitee list (rfq-sealed-invitees.test.js)
  // and only their own bid.
  bids: [OWN_BID],
};

const apiWith = (rfq, profile = VENDOR_PROFILE) => ({
  ...EMPTY_SUPPLIER_API,
  'GET /vendors/profile': profile,
  'GET /rfqs': { rfqs: [rfq], pagination: { total: 1, page: 1, limit: 20, pages: 1 } },
});

// Each fixture is the one request on the screen, so it opens selected.
const renderRfqs = async (api) => {
  renderWithPortal(<RfqsPage />, { plane: 'supplier', route: '/rfqs', api });
  await detailShown();
};

// The Outcome step of the progress track — the same words also appear on the
// request's tag, so the step is asserted on where it says them.
const outcomeStep = () => within(
  screen.getByRole('heading', { name: /^Progress$/ }).closest('section')
).getByText('Outcome').closest('li');

describe('a supplier is shown only what they know about their own quotation', () => {
  it('reports their own quotation instead of counting the bids they can see', async () => {
    await renderRfqs(apiWith(BASE_RFQ));

    // The sealed-tender count is gone — and so is the static "Score weights
    // active", which was never sourced from anything.
    expect(screen.queryByText(/bid\(s\) received/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/score weights/i)).not.toBeInTheDocument();

    expect(screen.getByText('Quotation sent 24 Sept')).toBeInTheDocument();
    // "24 Sept 2026", not "24.09.2026": this screen's own date formatter was
    // replaced by the app-wide displayDate, which reads a timestamp in local
    // time rather than reporting its UTC calendar day (issue #289).
    expect(screen.getByText('Quoted on').closest('div')).toHaveTextContent('24 Sept 2026');
    // The buyer's side is described as unknown, not as "review ready".
    expect(screen.getByText('Buyer evaluation').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(outcomeStep()).toHaveTextContent(/Outcome$/);
    expect(screen.queryByText(/order raised/i)).not.toBeInTheDocument();
  });

  it('names the order only once one is actually linked to the award', async () => {
    await renderRfqs(apiWith({
      ...BASE_RFQ,
      status: 'Awarded',
      awardedVendorId: 'VND-00001',
      awardedVendorName: 'Test Supplier Pvt Ltd',
      awardedAt: '2026-10-01T00:00:00.000Z',
      convertedPoId: 'PO-2026-0001',
    }));

    expect(within(outcomeStep()).getByText('Awarded to you')).toBeInTheDocument();
    expect(screen.getByText('Order raised: PO-2026-0001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export order/i })).toBeInTheDocument();
  });

  it('says the order is pending when the award produced no purchase order', async () => {
    await renderRfqs(apiWith({
      ...BASE_RFQ,
      status: 'Awarded',
      awardedVendorId: 'VND-00001',
      awardedVendorName: 'Test Supplier Pvt Ltd',
      awardedAt: '2026-10-01T00:00:00.000Z',
      convertedPoId: null,
    }));

    expect(within(outcomeStep()).getByText('Awarded to you')).toBeInTheDocument();
    expect(screen.getByText('Order pending')).toBeInTheDocument();
    // Nothing to export: exportAwardedPo refuses an RFQ with no converted PO.
    expect(screen.queryByRole('button', { name: /Export order/i })).not.toBeInTheDocument();
  });

  it('tells a losing supplier their quotation was not accepted, and nothing else', async () => {
    // The award fields are absent because formatRfqFor strips them for a
    // supplier who did not win — this fixture is the payload that supplier
    // actually receives, not an edited version of the winner's.
    await renderRfqs(apiWith({ ...BASE_RFQ, status: 'Awarded' }));

    expect(screen.getByText('Your quotation was not accepted')).toBeInTheDocument();
    expect(screen.getByText('This request is now closed')).toBeInTheDocument();

    // No winner, no winning price, no order, no export.
    expect(screen.queryByText(/awarded to/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Beta Supplies/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/order raised/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Export order/i })).not.toBeInTheDocument();
  });

  it('shows a bid placed before the terms had their own fields, without inventing them', async () => {
    // OWN_BID predates quoteRef/discountPct/incoterms: only `remarks` holds them.
    await renderRfqs(apiWith(BASE_RFQ));

    expect(screen.getByText('Quoted on').closest('div')).toHaveTextContent('24 Sept 2026');
    expect(screen.queryByText('Quote reference')).not.toBeInTheDocument();
    expect(screen.queryByText('Incoterms')).not.toBeInTheDocument();
    expect(screen.queryByText(/Quote Ref: N\/A/)).not.toBeInTheDocument();
  });
});
