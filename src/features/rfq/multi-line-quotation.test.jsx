import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  apiWithRfqs, renderRfqs, field, unitPriceField, detailShown, submitQuotation, confirmSend, setValue, waitForBid,
} from './rfqScreen.testutil';

// The quotation form once sent a price for exactly one "selected" line no
// matter how many lines the RFQ actually had — submitBid refuses a bid
// missing any line's price, so a real multi-line RFQ (like 6000000074,
// discovered from SAP with 3 lines) could never be quoted at all. Every line
// gets its own price input, all sent together.

const MULTI_LINE_RFQ = {
  id: 'RFQ-2026-007', description: 'Multi-line testing order', status: 'Bidding Open', deadlineDate: null,
  currency: 'INR', rfqType: 'AN', createdDate: '2026-09-23T00:00:00.000Z', sapDocNumber: '6000000074',
  items: [
    { line: 10, materialCode: 'MAT-0032', description: 'NEW MATERIAL SAGE TESTING', quantity: 10, uom: 'KG', targetPrice: null },
    { line: 20, materialCode: 'MAT-0033', description: 'NEW MAT TESTING SERILISED PROCREMENT', quantity: 5, uom: 'PC', targetPrice: null },
    { line: 30, materialCode: 'MAT-0034', description: 'NEW MATERIAL SAGE TESTING 2', quantity: 10, uom: 'KG', targetPrice: null },
  ],
  bids: [],
};

describe('quoting a multi-line RFQ', () => {
  it('shows one price input per line, not one shared field', async () => {
    renderRfqs(apiWithRfqs([MULTI_LINE_RFQ]));
    await detailShown();

    expect(unitPriceField(10)).toBeInTheDocument();
    expect(unitPriceField(20)).toBeInTheDocument();
    expect(unitPriceField(30)).toBeInTheDocument();
  });

  it('refuses to submit when any line is left unpriced, and marks only that line', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(apiWithRfqs([MULTI_LINE_RFQ]));
    await detailShown();

    await user.type(unitPriceField(10), '1000');
    await user.type(unitPriceField(20), '150');
    // Line 30 deliberately left blank.
    await setValue(user, field('Lead time (days)'), '14');
    await setValue(user, field('Valid until'), '2099-06-30');
    await submitQuotation(user);

    expect(unitPriceField(30)).toHaveAttribute('aria-invalid', 'true');
    expect(unitPriceField(10)).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock.callsTo('POST', '/rfqs/RFQ-2026-007/bid')).toHaveLength(0);
  });

  it('sends every line\'s price in one bid — the fix for RFQ 6000000074', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(apiWithRfqs([MULTI_LINE_RFQ], {
      'POST /rfqs/RFQ-2026-007/bid': { message: 'Bid submitted successfully', bidsCount: 1 },
    }));
    await detailShown();

    await user.type(unitPriceField(10), '1000');
    await user.type(unitPriceField(20), '150');
    await user.type(unitPriceField(30), '10');
    await user.type(field('Quote reference'), 'QT-1');
    await setValue(user, field('Lead time (days)'), '14');
    await setValue(user, field('Valid until'), '2099-06-30');
    await submitQuotation(user);
    await confirmSend(user);

    await waitForBid(apiMock, 'RFQ-2026-007');
    expect(apiMock.lastBody('POST', '/rfqs/RFQ-2026-007/bid').unitPrices).toEqual({ 10: 1000, 20: 150, 30: 10 });
  });
});
