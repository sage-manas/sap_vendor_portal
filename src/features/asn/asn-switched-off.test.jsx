import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithPortal, routeParams, SUPPLIER_SESSION, TENANT_SESSION } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, EMPTY_WORKSPACE_API } from '@/test/fixtures';
import { forgetWhoami } from '@/lib/whoami';
import AsnPage from '@/app/asn/page';
import WorkspaceShipmentsPage from '@/app/workspace/shipments/page';
import PurchaseOrdersPage from '@/app/pos/page';
import WorkspacePurchaseOrdersPage from '@/app/workspace/purchase-orders/page';
import WorkspacePurchaseOrderPage from '@/app/workspace/purchase-orders/[id]/page';

// Shipment notices and PO acknowledgement switched off for the workspace
// (both on hold; backend/config/tenantSettings.js). What was sent stays on
// screen, read-only; nothing offers to create, change, cancel, approve,
// reject or retry one — the API refuses those too.

vi.setConfig({ testTimeout: 20_000 });
beforeEach(() => forgetWhoami());

const OFF = { asn: false, poAcknowledgement: false };
const supplierOff = { ...SUPPLIER_SESSION, workspace: { ...SUPPLIER_SESSION.workspace, features: OFF } };
const tenantOff = { ...TENANT_SESSION, workspace: { ...TENANT_SESSION.workspace, features: OFF } };

const list = (key, rows) => ({ [key]: rows, pagination: { total: rows.length, page: 1, limit: 20, pages: 1 } });

const asn = (overrides = {}) => ({
  id: 'ASN-248585',
  poId: 'PO-2026-0001',
  plant: '1100',
  status: 'Pending Approval',
  submittedAt: '2026-12-21T00:00:00.000Z',
  shipDate: '2026-12-21T00:00:00.000Z',
  estimatedDeliveryDate: '2026-12-24T00:00:00.000Z',
  invoiceReference: '51510',
  items: [{ poId: 'PO-2026-0001', line: 10, shippedQuantity: 1 }],
  documents: [],
  ...overrides,
});

const po = {
  id: 'PO-2026-0001', vendorId: 'VND-00001', status: 'Open', currency: 'INR', createdDate: '2026-12-01T00:00:00.000Z',
  items: [{ line: 10, materialCode: 'MAT-001', description: 'Testing Material', quantity: 10, grnQuantity: 0, uom: 'EA', unitPrice: 10, netValue: 100, plant: '1100', openToShipQuantity: 9 }],
};

const renderSupplier = (route) => renderWithPortal(<AsnPage />, {
  plane: 'supplier',
  route,
  session: supplierOff,
  api: { ...EMPTY_SUPPLIER_API, 'GET /pos': list('pos', [po]), 'GET /asns': list('asns', [asn()]) },
});

describe('the supplier, with shipment notices switched off', () => {
  it('still sees the shipments sent, and is told why nothing can be done with them', async () => {
    const { apiMock } = renderSupplier('/asn');

    expect(await screen.findByText('ASN-248585')).toBeInTheDocument();
    expect(screen.getByText(/paused shipment notices/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create ASN/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Drafts/ })).not.toBeInTheDocument();
    expect(apiMock.callsTo('GET', '/asn-drafts')).toHaveLength(0);
  });

  it('opens a shipment read-only: no change, no cancel', async () => {
    renderSupplier('/asn?id=ASN-248585');

    expect(await screen.findByRole('heading', { name: /ASN-248585/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel shipment' })).not.toBeInTheDocument();
  });

  it('does not open the wizard from a link', async () => {
    renderSupplier('/asn?new=1');

    expect(await screen.findByText('ASN-248585')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Next/ })).not.toBeInTheDocument();
  });
});

describe('the workspace, with shipment notices switched off', () => {
  it('shows a shipment waiting for approval, frozen: no approve or reject', async () => {
    const waiting = { ...asn(), vendorId: 'VND-1', vendorName: 'Northline Polymers' };
    renderWithPortal(<WorkspaceShipmentsPage />, {
      plane: 'workspace',
      route: '/workspace/shipments',
      session: { ...tenantOff, auth: { ...tenantOff.auth, permissions: [...tenantOff.auth.permissions, 'asn:read', 'asn:approve'] } },
      api: {
        ...EMPTY_WORKSPACE_API,
        'GET /asns/monitor': { date: '2026-12-24', today: '2026-12-24', plant: null, plants: ['1100'], expected: [], pendingApproval: [waiting], sapErrors: [], overdue: [] },
      },
    });

    const section = await screen.findByRole('region', { name: 'Waiting for approval' });
    const row = within(section).getByText('ASN-248585').closest('tr');
    expect(within(row).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(screen.getByText(/switched off for this workspace/)).toBeInTheDocument();
  });
});

describe('the orders list, with both switched off', () => {
  it('names an unshipped order Open, not To acknowledge, and offers no shipment', async () => {
    renderWithPortal(<PurchaseOrdersPage />, {
      plane: 'supplier',
      route: '/pos',
      session: supplierOff,
      api: { ...EMPTY_SUPPLIER_API, 'GET /pos': list('pos', [{ ...po, sapPoNumber: '4500022985' }]) },
    });

    const row = (await screen.findByText('4500022985', {}, { timeout: 4000 })).closest('tr');
    expect(within(row).getByText('Open')).toBeInTheDocument();
    expect(screen.queryByText('To acknowledge')).not.toBeInTheDocument();
    expect(screen.queryByText(/Acknowledged/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirm and ship|Send shipment|Create ASN/ })).not.toBeInTheDocument();
  });
});

describe('the back office, with both switched off', () => {
  const acknowledged = { ...po, status: 'Acknowledged', acknowledgedAt: '2026-12-02T00:00:00.000Z' };

  it('lists an order acknowledged before the hold as Open, with no Acknowledged filter', async () => {
    renderWithPortal(<WorkspacePurchaseOrdersPage />, {
      plane: 'workspace',
      route: '/workspace/purchase-orders',
      session: tenantOff,
      api: { ...EMPTY_WORKSPACE_API, 'GET /auth/me': tenantOff, 'GET /pos': list('pos', [acknowledged]) },
    });

    const row = (await screen.findByText('PO-2026-0001', {}, { timeout: 4000 })).closest('tr');
    expect(within(row).getByText('Open')).toBeInTheDocument();
    expect(screen.queryByText('Acknowledged')).not.toBeInTheDocument();
    expect(within(screen.getByRole('combobox', { name: 'Show' })).queryByRole('option', { name: 'Acknowledged' })).not.toBeInTheDocument();
  });

  it('opens that order without calling it acknowledged', async () => {
    renderWithPortal(<WorkspacePurchaseOrderPage params={routeParams({ id: 'PO-2026-0001' })} />, {
      plane: 'workspace',
      route: '/workspace/purchase-orders/PO-2026-0001',
      session: tenantOff,
      api: {
        ...EMPTY_WORKSPACE_API,
        'GET /auth/me': tenantOff,
        'GET /pos/PO-2026-0001': acknowledged,
        'GET /pos/PO-2026-0001/invoice-plan': { plan: null, lines: [] },
      },
    });

    expect(await screen.findByRole('heading', { name: 'PO-2026-0001', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/acknowledged/i)).not.toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
  });
});
