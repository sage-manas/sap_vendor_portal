import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  apiWithRfqs, renderRfqs, field, unitPriceField, detailShown, submitQuotation, confirmSend, setValue, waitForBid,
} from './rfqScreen.testutil';

// The bid form carries money into a sealed tender, and it is the flow the two
// most serious defects in this repo (an uninvited supplier bidding, and the
// first bid closing the tender) both run through. This drives the real form,
// quoted inline on the selected request: what the supplier types, what
// validation refuses, and the exact payload that reaches POST /rfqs/:id/bid.

const OPEN_RFQ = {
  id: 'RFQ-2026-001',
  description: 'Industrial fasteners bulk order',
  status: 'Bidding Open',
  deadlineDate: '2099-01-01T00:00:00.000Z',
  currency: 'INR',
  rfqType: 'AN',
  createdDate: '2026-01-01T00:00:00.000Z',
  items: [
    { line: 10, materialCode: 'MAT-001', description: 'Hex bolts M8', quantity: 100, uom: 'EA', targetPrice: 12 },
  ],
  bids: [],
};

const withRfq = (extra) => apiWithRfqs([OPEN_RFQ], extra);

// Everything the form requires, filled the way a supplier would.
const fillQuote = async (user) => {
  await setValue(user, unitPriceField(10), '11.5');
  await setValue(user, field('Quote reference'), 'QT-2026-001');
  await setValue(user, field('Lead time (days)'), '5');
  await setValue(user, field('Valid until'), '2099-06-30');
};

describe('submitting a quotation', () => {
  it('opens on the request with its form, without a second "choose a request" step', async () => {
    renderRfqs(withRfq());
    await detailShown();

    expect(screen.getByRole('heading', { name: 'Industrial fasteners bulk order' })).toBeInTheDocument();
    expect(unitPriceField(10)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Choose a request/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Submit quotation/i })).not.toBeInTheDocument();
  });

  it('sends nothing when no price is entered, and marks the line', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(withRfq());
    await detailShown();

    await submitQuotation(user);

    expect(unitPriceField(10)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock.callsTo('POST', '/rfqs/RFQ-2026-001/bid')).toHaveLength(0);
  });

  it('refuses a zero unit price — no tender is quoted for free', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(withRfq());
    await detailShown();

    await fillQuote(user);
    await setValue(user, unitPriceField(10), '0');
    await submitQuotation(user);

    expect(unitPriceField(10)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock.callsTo('POST', '/rfqs/RFQ-2026-001/bid')).toHaveLength(0);
  });

  it('asks for the supplier\'s own reference before sending', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(withRfq());
    await detailShown();

    await fillQuote(user);
    await setValue(user, field('Quote reference'), '');
    await submitQuotation(user);

    expect(field('Quote reference')).toHaveAttribute('aria-invalid', 'true');
    expect(apiMock.callsTo('POST', '/rfqs/RFQ-2026-001/bid')).toHaveLength(0);
  });

  it('shows every term on the form, and a quotation date that is not the supplier\'s to change', async () => {
    renderRfqs(withRfq());
    await detailShown();

    ['Incoterms', 'Freight / packing (₹)', 'GST rate', 'Discount (%)'].forEach((label) => expect(field(label)).toBeInTheDocument());
    expect(field('Quotation date')).toHaveAttribute('readonly');
  });

  it('refuses a validity date already in the past', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(withRfq());
    await detailShown();

    await fillQuote(user);
    await setValue(user, field('Valid until'), '2020-01-01');
    await submitQuotation(user);

    expect(field('Valid until')).toHaveAttribute('aria-invalid', 'true');
    expect(apiMock.callsTo('POST', '/rfqs/RFQ-2026-001/bid')).toHaveLength(0);
  });

  it('shows the line total and quotation total as the price is typed', async () => {
    const user = userEvent.setup();
    renderRfqs(withRfq());
    await detailShown();

    await setValue(user, unitPriceField(10), '11.5');

    // 100 EA × ₹11.50 = ₹1,150.00, plus 18% GST = ₹1,357.00.
    const summary = screen.getByRole('form', { name: 'Quotation' });
    expect(within(summary).getAllByText('₹1,150.00').length).toBeGreaterThan(0);
    expect(within(summary).getByText('₹1,357.00')).toBeInTheDocument();
  });

  it('asks before sending, and sends nothing if the supplier keeps editing', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(withRfq());
    await detailShown();

    await fillQuote(user);
    await submitQuotation(user);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Send this quotation?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock.callsTo('POST', '/rfqs/RFQ-2026-001/bid')).toHaveLength(0);
    expect(unitPriceField(10)).toHaveValue(11.5);
  });

  it('sends the priced lines, terms and lead time the supplier entered', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderRfqs(withRfq({
      'POST /rfqs/RFQ-2026-001/bid': { message: 'Bid submitted successfully', bidsCount: 1 },
    }));
    await detailShown();

    await fillQuote(user);
    await setValue(user, field('Quote reference'), 'QT-2026-014');
    await user.selectOptions(field('Incoterms'), 'FOB');
    await setValue(user, field('Discount (%)'), '2.5');
    await setValue(user, field('Freight / packing (₹)'), '500');
    await user.selectOptions(field('GST rate'), '12%');
    await submitQuotation(user);
    await confirmSend(user);

    await waitForBid(apiMock, 'RFQ-2026-001');
    const body = apiMock.lastBody('POST', '/rfqs/RFQ-2026-001/bid');
    expect(body).toMatchObject({
      unitPrices: { 10: 11.5 },
      gstRate: '12%',
      deliveryLeadTimeDays: 5,
      freight: 500,
      quoteRef: 'QT-2026-014',
      discountPct: 2.5,
      incoterms: 'FOB',
    });
    expect(body.validityDate).toContain('2099-06-30');
    // Terms have their own fields now, not a packed `remarks` string — and the
    // bid API declares no `moq`, refusing keys it does not declare.
    expect(body).not.toHaveProperty('remarks');
    expect(body).not.toHaveProperty('moq');
  });

  it('keeps the typed quote when the server refuses it', async () => {
    const user = userEvent.setup();
    // What an uninvited supplier gets — the fix for the sealed-tender defect
    // answers 404 rather than silently creating an invitation.
    const { apiMock } = renderRfqs(withRfq({
      'POST /rfqs/RFQ-2026-001/bid': { status: 404, body: { error: 'RFQ not found' } },
    }));
    await detailShown();

    await fillQuote(user);
    await submitQuotation(user);
    await confirmSend(user);

    await waitForBid(apiMock, 'RFQ-2026-001');
    // A refused submission must not clear the form: re-entering a whole quote
    // because the server said no is the difference between a retry and a
    // re-key.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(unitPriceField(10)).toHaveValue(11.5);
    expect(field('Lead time (days)')).toHaveValue(5);
  });

  it('keeps a saved draft per request, there when the supplier comes back', async () => {
    const user = userEvent.setup();
    const first = renderRfqs(withRfq());
    await detailShown();

    await setValue(user, unitPriceField(10), '9.75');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    first.unmount();

    renderRfqs(withRfq());
    await detailShown();
    await waitFor(() => expect(unitPriceField(10)).toHaveValue(9.75));
  });
});
