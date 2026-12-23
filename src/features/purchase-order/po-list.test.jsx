import { describe, it, expect, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal, SUPPLIER_SESSION } from '@/test/renderWithPortal';
import { forgetWhoami } from '@/lib/whoami';
import { EMPTY_SUPPLIER_API, listOf } from '@/test/fixtures';
import PurchaseOrdersPage from '@/app/pos/page';

// The orders list: plant is read from the lines (an order can span plants),
// the type names how the order is billed when that is not on receipt, and
// opening a new order does not acknowledge it.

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
    expect(screen.getByText('Asset', { selector: 'span' })).toBeInTheDocument();
  });
});

describe('the order panel beside the list', () => {
  it('shows the selected order and marks its row, and closes', async () => {
    const user = userEvent.setup();
    renderList([order(), order({ id: 'PO-2026-0002', sapPoNumber: '4500022838', status: 'Paid' })]);
    await user.click(await screen.findByRole('button', { name: 'Open 4500022837' }, { timeout: 4000 }));

    const panel = screen.getByRole('complementary', { name: 'Order 4500022837' });
    expect(within(panel).getByText('₹1,00,000.00')).toBeInTheDocument();
    expect(within(panel).getByText('CONSULTING')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Confirm and ship' })).toBeInTheDocument();
    expect(screen.getByText('4500022837').closest('tr')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('4500022838').closest('tr')).not.toHaveAttribute('aria-current');

    await user.click(within(panel).getByRole('button', { name: 'Close order' }));
    expect(screen.queryByRole('complementary', { name: /^Order / })).not.toBeInTheDocument();
  });

  it('offers no step on an order that is finished', async () => {
    const user = userEvent.setup();
    renderList([order({ status: 'Paid' })]);
    await user.click(await screen.findByRole('button', { name: 'Open 4500022837' }, { timeout: 4000 }));

    expect(screen.queryByRole('button', { name: /^(Confirm and ship|Send shipment)$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View full order' })).toBeInTheDocument();
  });
});

describe('what an order\'s status says', () => {
  const line = (overrides) => ({
    line: 10, description: 'BOLTS', quantity: 10, uom: 'EA', netValue: 100, plant: '1000', grnQuantity: 0, inTransitQuantity: 0, openToShipQuantity: 10, ...overrides,
  });
  const shipment = (overrides) => ({
    id: 'ASN-1', poId: 'PO-2026-0001', status: 'Submitted', items: [{ poId: 'PO-2026-0001', line: 10, shippedQuantity: 4 }], ...overrides,
  });
  const row = async () => (await screen.findByText('4500022837', {}, { timeout: 4000 })).closest('tr');

  it('asks to confirm and ship an order nothing has shipped against, even one acknowledged earlier', async () => {
    const user = userEvent.setup();
    const { navigation } = renderList([order({ status: 'Acknowledged', items: [line()] })]);
    expect(within(await row()).getByText('To acknowledge')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open 4500022837' }));
    await user.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Confirm and ship' }));
    expect(navigation.push).toHaveBeenCalledWith('/asn?new=1&po=PO-2026-0001');
  });

  it('reads acknowledged and partially shipped, and offers the next shipment, while quantity is left', async () => {
    const user = userEvent.setup();
    renderList([order({ status: 'Dispatched', items: [line({ openToShipQuantity: 6, inTransitQuantity: 4 })] })]);
    const cells = within(await row());
    expect(cells.getByText('Acknowledged')).toBeInTheDocument();
    expect(cells.getByText('Partially shipped')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open 4500022837' }));
    expect(within(screen.getByRole('complementary')).getByRole('button', { name: 'Send shipment' })).toBeInTheDocument();
  });

  it('reads fully shipped, with nothing left to do, once every line has gone', async () => {
    const user = userEvent.setup();
    renderList([order({ status: 'Dispatched', items: [line({ openToShipQuantity: 0, inTransitQuantity: 10 })] })]);
    expect(within(await row()).getByText('Fully shipped')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open 4500022837' }));
    expect(screen.queryByRole('button', { name: /^(Confirm and ship|Send shipment)$/ })).not.toBeInTheDocument();
  });

  it('says beside the status when SAP refused the shipment, and why in the panel', async () => {
    const user = userEvent.setup();
    renderList([order({ status: 'Dispatched', items: [line({ openToShipQuantity: 6 })] })], {
      api: { 'GET /asns': listOf('asns', [shipment({ sapDelivery: { state: 'refused', message: 'Order 4500022837 is locked' } })]) },
    });
    expect(await within(await row()).findByText('SAP refused it')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open 4500022837' }));
    expect(within(screen.getByRole('complementary')).getByText(/ASN-1: Order 4500022837 is locked/)).toBeInTheDocument();
  });

  it('has no step on a service order, and says who confirms it', async () => {
    const user = userEvent.setup();
    renderList([order({ items: [line({ accountAssignmentCategory: 'D' })] })]);
    await row();
    await user.click(screen.getByRole('button', { name: 'Open 4500022837' }));
    expect(screen.queryByRole('button', { name: 'Confirm and ship' })).not.toBeInTheDocument();
    expect(screen.getByText(/Services are confirmed by your buyer in SAP/)).toBeInTheDocument();
  });
});

describe('filtering the list', () => {
  it('narrows by saved view and by type', async () => {
    const user = userEvent.setup();
    renderList([
      order(),
      order({ id: 'PO-2026-0002', sapPoNumber: '4500022838', status: 'Paid', items: [{ line: 10, description: 'PRESS', quantity: 1, netValue: 1, accountAssignmentCategory: 'A' }] }),
    ]);
    await user.click(await screen.findByRole('radio', { name: /^To acknowledge\s*1$/ }, { timeout: 4000 }));
    expect(screen.getByText('4500022837')).toBeInTheDocument();
    expect(screen.queryByText('4500022838')).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /^All\s*2$/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'Asset');
    expect(screen.queryByText('4500022837')).not.toBeInTheDocument();
    expect(screen.getByText('4500022838')).toBeInTheDocument();
  });
});

describe('opening a new order', () => {
  // An acknowledgement is the supplier's promise of dates and quantities. It
  // goes to SAP with the first shipment (ADR-0051), never by looking.
  it('does not acknowledge it', async () => {
    const { apiMock } = renderList([order()]);
    await openFirstOrder();
    await screen.findByRole('heading', { level: 2, name: 'PO 4500022837' });
    expect(apiMock.callsTo('PUT', '/pos/PO-2026-0001/acknowledge')).toHaveLength(0);
  });
});
