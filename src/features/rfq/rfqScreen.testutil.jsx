import { expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API } from '@/test/fixtures';
import RfqsPage from '@/app/rfqs/page';

// Shared steps for the supplier RFQ screen tests: what a supplier does, in
// the order they do it — pick a list, pick a request, price it, submit, and
// confirm in the "Send this quotation?" dialog.

export const apiWithRfqs = (rfqs, extra = {}) => ({
  ...EMPTY_SUPPLIER_API,
  'GET /rfqs': { rfqs, pagination: { total: rfqs.length, page: 1, limit: 20, pages: 1 } },
  ...extra,
});

export const renderRfqs = (api) => renderWithPortal(<RfqsPage />, { plane: 'supplier', route: '/rfqs', api });

// Queried the way a screen reader resolves them: getByLabelText only finds a
// control whose label is programmatically attached. `exact: false` because a
// required field's visible "*" is part of the label's text content.
export const field = (label) => screen.getByLabelText(label, { exact: false });
export const unitPriceField = (line) => screen.getByLabelText(`Unit price (₹) for line ${line}`);

// The All / To quote / Quoted sub-tabs.
export const showList = async (user, name) => {
  await user.click(await screen.findByRole('tab', { name: new RegExp(`^${name}`, 'i') }));
};

export const selectRfq = async (user, number) => {
  const list = await screen.findByRole('list', { name: /RFQs/i });
  await user.click(within(list).getByRole('button', { name: new RegExp(number) }));
};

// The detail pane once a request is on screen.
export const detailShown = () => screen.findByRole('heading', { name: /^Progress$/ }, { timeout: 4000 });

export const submitQuotation = (user) => user.click(screen.getByRole('button', { name: /^(Submit quotation|Send revised quotation)$/ }));

export const confirmSend = async (user) => {
  const dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: /^Send to buyer$/ }));
};

export const setValue = async (user, el, value) => {
  await user.clear(el);
  if (value !== '') await user.type(el, String(value));
};

export const waitForBid = (apiMock, rfqId, count = 1) =>
  waitFor(() => expect(apiMock.callsTo('POST', `/rfqs/${rfqId}/bid`)).toHaveLength(count));
