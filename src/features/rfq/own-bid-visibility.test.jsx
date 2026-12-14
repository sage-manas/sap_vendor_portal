import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  apiWithRfqs, renderRfqs, field, unitPriceField, detailShown, showList, selectRfq,
  submitQuotation, confirmSend, setValue, waitForBid,
} from './rfqScreen.testutil';

// "Bid submitted successfully" used to be the only feedback a supplier ever
// saw — nothing afterward showed the price back to them. A supplier who
// submitted a real quote (RFQ 6000000072, ₹1000/line) had no way to confirm it
// had landed. A quoted request now shows the quotation itself, and can be
// revised from there while bidding is open.

const OWN_BID = {
  vendorId: 'VND-00001', vendorName: 'Test Supplier Pvt Ltd', unitPrices: { 10: 1000 },
  gstRate: '18%', freight: 0, deliveryLeadTimeDays: 7, validityDate: '2099-10-24T00:00:00.000Z',
  quoteRef: 'QT-2026-001', discountPct: null, incoterms: 'EXW',
  submittedAt: '2026-09-24T11:31:29.316Z',
};

const QUOTED_RFQ = {
  id: 'RFQ-2026-005', description: 'Flange order', status: 'Bidding Open', deadlineDate: null,
  currency: 'INR', rfqType: 'AN', createdDate: '2026-09-23T00:00:00.000Z', sapDocNumber: '6000000072',
  items: [{ line: 10, materialCode: 'MAT-0032', description: 'NEW MATERIAL SAGE TESTING', quantity: 10, uom: 'KG', targetPrice: null }],
  bids: [OWN_BID],
};

const OPEN_RFQ = {
  id: 'RFQ-2026-006', description: 'Gasket kits', status: 'Bidding Open', deadlineDate: '2099-01-01T00:00:00.000Z',
  currency: 'INR', rfqType: 'AN', createdDate: '2026-09-25T00:00:00.000Z',
  items: [{ line: 10, materialCode: 'MAT-0040', description: 'Spiral wound gasket', quantity: 50, uom: 'EA', targetPrice: null }],
  bids: [],
};

// Closed before this supplier quoted: listed under All, never under To quote.
const CLOSED_RFQ = {
  id: 'RFQ-2026-004', description: 'Valve spares', status: 'Closed', deadlineDate: '2026-09-01T00:00:00.000Z',
  currency: 'INR', rfqType: 'AN', createdDate: '2026-08-20T00:00:00.000Z',
  items: [{ line: 10, materialCode: 'MAT-0050', description: 'Valve seat', quantity: 4, uom: 'EA', targetPrice: null }],
  bids: [],
};

const listedNumbers = () => within(screen.getByRole('list', { name: /RFQs/i }))
  .getAllByRole('button')
  .map((b) => b.textContent);

describe('the All, To quote and Quoted lists', () => {
  it('lists each request under the right sub-tab, with counts', async () => {
    const user = userEvent.setup();
    renderRfqs(apiWithRfqs([QUOTED_RFQ, OPEN_RFQ, CLOSED_RFQ]));
    await detailShown();

    expect(screen.getByRole('tab', { name: /^All\s*3$/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^To quote\s*1$/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Quoted\s*1$/ })).toBeInTheDocument();

    // All: the request still to quote first.
    const all = listedNumbers();
    expect(all).toHaveLength(3);
    expect(all[0]).toContain('RFQ-2026-006');

    await showList(user, 'To quote');
    expect(listedNumbers()).toEqual([expect.stringContaining('RFQ-2026-006')]);

    await showList(user, 'Quoted');
    expect(listedNumbers()).toEqual([expect.stringContaining('6000000072')]);
  });

  it('offers no form on a request that closed before the supplier quoted', async () => {
    const user = userEvent.setup();
    renderRfqs(apiWithRfqs([QUOTED_RFQ, OPEN_RFQ, CLOSED_RFQ]));
    await detailShown();

    await selectRfq(user, 'RFQ-2026-004');

    expect(screen.getByText('Bidding is closed for this request.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Unit price/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit quotation|Revise quotation/ })).not.toBeInTheDocument();
  });
});

describe('a supplier can see, and revise, the quotation they sent', () => {
  it('shows the submitted quotation read-only, with its terms', async () => {
    const user = userEvent.setup();
    renderRfqs(apiWithRfqs([QUOTED_RFQ, OPEN_RFQ]));
    await detailShown();
    await showList(user, 'Quoted');

    expect(screen.getByText(/QT-2026-001/)).toBeInTheDocument();
    expect(screen.getByText(/lead time 7 days/)).toBeInTheDocument();
    expect(screen.getByText(/EXW - Ex Works/)).toBeInTheDocument();
    // The price as sent, not an input.
    expect(screen.getAllByText('1,000.00').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/Unit price/)).not.toBeInTheDocument();
  });

  it('opens a revision with the quotation already sent, not a blank form', async () => {
    const user = userEvent.setup();
    renderRfqs(apiWithRfqs([QUOTED_RFQ]));
    await detailShown();

    await user.click(screen.getByRole('button', { name: /Revise quotation/ }));

    expect(unitPriceField(10)).toHaveValue(1000);
    expect(field('Lead time (days)')).toHaveValue(7);
    expect(field('Quote reference')).toHaveValue('QT-2026-001');
  });

  it('sends a revision through the same bid API, and Cancel leaves the quotation as it was', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(apiWithRfqs([QUOTED_RFQ], {
      'POST /rfqs/RFQ-2026-005/bid': { message: 'Bid submitted successfully', bidsCount: 1 },
    }));
    await detailShown();

    await user.click(screen.getByRole('button', { name: /Revise quotation/ }));
    await setValue(user, unitPriceField(10), '950');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText(/Unit price/)).not.toBeInTheDocument();
    expect(apiMock.callsTo('POST', '/rfqs/RFQ-2026-005/bid')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /Revise quotation/ }));
    // Starts again from what was sent, not from the cancelled edit.
    expect(unitPriceField(10)).toHaveValue(1000);
    await setValue(user, unitPriceField(10), '950');
    await setValue(user, field('Quote reference'), 'QT-2026-001-R1');
    await submitQuotation(user);
    expect(await screen.findByText('Send this revised quotation?')).toBeInTheDocument();
    await confirmSend(user);

    await waitForBid(apiMock, 'RFQ-2026-005');
    expect(apiMock.lastBody('POST', '/rfqs/RFQ-2026-005/bid')).toMatchObject({
      unitPrices: { 10: 950 },
      deliveryLeadTimeDays: 7,
      quoteRef: 'QT-2026-001-R1',
      incoterms: 'EXW',
    });
  });

  it('offers no revision once the deadline has passed', async () => {
    renderRfqs(apiWithRfqs([{ ...QUOTED_RFQ, deadlineDate: '2026-09-30T00:00:00.000Z' }]));
    await detailShown();

    expect(screen.getByText(/QT-2026-001/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revise quotation/ })).not.toBeInTheDocument();
  });
});
