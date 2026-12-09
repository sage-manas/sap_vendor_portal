import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal, SUPPLIER_SESSION } from '@/test/renderWithPortal';
import { forgetWhoami } from '@/lib/whoami';
import { EMPTY_SUPPLIER_API, listOf } from '@/test/fixtures';
import PurchaseOrdersPage from '@/app/pos/page';

// The orders list: plant is read from the lines (an order can span plants),
// the type names how the order is billed when that is not on receipt, and
// opening a new order acknowledges it for the supplier.

const order = (overrides) => ({
  id: 'PO-2026-0001',
  sapPoNumber: '4500022837',
  vendorId: 'VND-00001',
  status: 'Open',
  currency: 'INR',
  createdDate: '2026-10-22T00:00:00.000Z',
  buyerName: 'SSDN Technologies Pvt. Ltd.',
  items: [{ line: 10, description: 'CONSULTING', quantity: 1, uom: 'EA', unitPrice: 100000, netValue: 100000, plant: 'SSDN' }],
  ...overrides,
});

const ACKNOWLEDGER = {
  ...SUPPLIER_SESSION,
  auth: { ...SUPPLIER_SESSION.auth, permissions: [...SUPPLIER_SESSION.auth.permissions, 'po:acknowledge'] },
};

// useWhoami caches the session at module scope; each test brings its own.
beforeEach(() => forgetWhoami());

const renderList =(pos, { session = ACKNOWLEDGER, api = {} } = {}) => renderWithPortal(<PurchaseOrdersPage />, {
  plane: 'supplier',
  route: '/pos',
  session,
  api: { ...EMPTY_SUPPLIER_API, 'GET /pos': listOf('pos', pos), ...api },
});

const openFirstOrder = async () => {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^Open / }, { timeout: 4000 }));
};

describe('the orders list', () => {
  it('shows the plants an order\'s lines go to', async () => {
    renderList([order({
      items: [
        { line: 10, description: 'A', quantity: 1, netValue: 1, plant: '1000' },
        { line: 20, description: 'B', quantity: 1, netValue: 1, plant: '2000' },
      ],
    })]);
    expect(await screen.findByText('1000, 2000', {}, { timeout: 4000 })).toBeInTheDocument();
  });

  it('names a milestone-billed asset order as such', async () => {
    renderList([order({
      items: [{ line: 10, description: 'A', quantity: 1, netValue: 1, accountAssignmentCategory: 'A', invoicePlan: { enabled: true, type: 'Partial' } }],
    })]);
    expect(await screen.findByText(/Milestone/, {},{ timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText('Asset')).toBeInTheDocument();
  });
});

describe('opening a new order', () => {
  it('acknowledges it', async () => {
    const { apiMock } = renderList([order()], { api: { 'PUT /pos/PO-2026-0001/acknowledge': { success: true } } });
    await openFirstOrder();
    await waitFor(() => expect(apiMock.callsTo('PUT', '/pos/PO-2026-0001/acknowledge')).toHaveLength(1));
  });

  it('does not acknowledge one already acknowledged', async () => {
    const { apiMock } = renderList([order({ status: 'Acknowledged' })]);
    await openFirstOrder();
    await screen.findByRole('heading', { level: 1, name: /4500022837/ });
    expect(apiMock.callsTo('PUT', '/pos/PO-2026-0001/acknowledge')).toHaveLength(0);
  });

  it('does not acknowledge for someone who may not acknowledge', async () => {
    const { apiMock } = renderList([order()], { session: SUPPLIER_SESSION });
    await openFirstOrder();
    await screen.findByRole('heading', { level: 1, name: /4500022837/ });
    expect(apiMock.callsTo('PUT', '/pos/PO-2026-0001/acknowledge')).toHaveLength(0);
  });
});
