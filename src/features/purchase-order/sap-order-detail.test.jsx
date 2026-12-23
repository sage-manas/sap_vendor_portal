import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, listOf } from '@/test/fixtures';
import { expectHeadingOutline } from '@/test/outline';
import PurchaseOrdersPage from '@/app/pos/page';

// Opening an order reads it live from SAP (GET /pos/:id/sap-detail, which is
// zpo_grn/Detail) and shows everything SAP reports: the three parties with
// their addresses and GSTINs, and per line the plant, storage location, tax,
// received and invoiced quantities and receipts. The portal's own copy is
// what shows while that read is in flight, or when it fails.

const PO = {
  id: 'PO-2026-0008',
  sapPoNumber: '4500022854',
  vendorId: 'VND-00001',
  status: 'Acknowledged',
  currency: 'INR',
  createdDate: '2026-10-22T00:00:00.000Z',
  sapSyncState: 'synced',
  items: [{ line: 10, description: 'ASSET TESTING', quantity: 5, uom: 'EA', unitPrice: 10000, netValue: 50000, accountAssignmentCategory: 'A' }],
};

// The shape the API answers for PO 4500022854 on the live sandbox.
const SAP_ORDER = {
  poNumber: '4500022854',
  poDate: '2026-09-25',
  lastChangedOn: '2026-09-28',
  createdBy: 'ABAP',
  companyCode: 'SSDN',
  region: 'India',
  status: null,
  currency: 'INR',
  requisitionNumber: null,
  transporter: null,
  netAmount: 50000,
  grossAmount: 50000,
  buyer: { code: 'SSDN', name: 'SSDN Technologies Pvt. Ltd.', street: 'Block-M, Old DLF Colony', street2: 'Near Rajiv chowk', city: 'Gurgaon', state: 'Haryana', postalCode: '122001', gstin: '07AAACC1206D2ZJ' },
  shipTo: { name: 'SSDN Technologies Pvt. Ltd.', street: 'Block-M, Old DLF Colony', street2: 'Near Rajiv chowk', city: 'Gurgaon', state: 'Haryana', postalCode: null, gstin: '07AAACC1206D2ZJ' },
  vendor: { code: '1120250081', name: 'Kaveri Forge & Fittings', street: 'Plot 14, MIDC Bhosari', street2: null, city: 'Pune', state: 'Maharashtra', postalCode: null, gstin: '27AAECK4821M1Z6' },
  lines: [{
    line: 10, itemNumber: '00010', documentType: 'NB', materialCode: '', description: 'ASSET TESTING',
    orderedQuantity: 5, receivedQuantity: 2, invoicedQuantity: 0, uom: 'EA', unitPrice: 10000, netAmount: 50000, grossAmount: 50000,
    grStatus: 'Open', plant: 'SSDN', storageLocation: 'SL01', taxCode: 'V0', taxes: [{ rate: '0 %', amount: 0 }],
    invoicePlanNumber: null, accountAssignmentCategory: 'A',
    grns: [{ grNumber: '5000012345', grItemNumber: '0001', grDate: '2026-10-01', quantity: 2, uom: 'EA', location: 'SSDN', inboundDelivery: null, netAmount: 20000 }],
    serviceEntries: [],
  }],
};

const openOrder = async (api) => {
  const user = userEvent.setup();
  renderWithPortal(<PurchaseOrdersPage />, {
    plane: 'supplier',
    route: '/pos',
    api: { ...EMPTY_SUPPLIER_API, 'GET /pos': listOf('pos', [PO]), ...api },
  });
  await user.click(await screen.findByRole('button', { name: /^Open / }, { timeout: 4000 }));
  await user.click(await screen.findByRole('button', { name: 'View full order' }));
  await screen.findByRole('heading', { level: 1, name: /4500022854/ });
  return user;
};

describe('the order details tab, read from SAP', () => {
  it('shows the parties, their addresses and GSTINs, and SAP\'s own order date', async () => {
    await openOrder({ 'GET /pos/PO-2026-0008/sap-detail': { order: SAP_ORDER, source: 's4_odata' } });

    const parties = await screen.findByRole('heading', { level: 2, name: 'Parties' });
    const section = parties.closest('section');
    expect(within(section).getAllByText('SSDN Technologies Pvt. Ltd.')).toHaveLength(2);
    expect(within(section).getByText('Kaveri Forge & Fittings')).toBeInTheDocument();
    expect(within(section).getByText('27AAECK4821M1Z6')).toBeInTheDocument();
    expect(within(section).getByText('Gurgaon, Haryana, 122001')).toBeInTheDocument();
    expect(within(section).getByText('Plot 14, MIDC Bhosari')).toBeInTheDocument();

    // SAP's order date, not the day the portal first recorded the order.
    expect(screen.getAllByText(/25 Sept? 2026/).length).toBeGreaterThan(0);
    expect(screen.getByText('ABAP')).toBeInTheDocument();
    expectHeadingOutline('the order details tab with SAP data');
  });

  it('shows plant and storage location, received and invoiced quantities, and SAP\'s receipts', async () => {
    await openOrder({ 'GET /pos/PO-2026-0008/sap-detail': { order: SAP_ORDER, source: 's4_odata' } });

    const lines = (await screen.findByRole('heading', { level: 2, name: 'Line items' })).closest('section');
    expect(await within(lines).findByText('SSDN / SL01')).toBeInTheDocument();
    expect(within(lines).getByRole('columnheader', { name: 'Received' })).toBeInTheDocument();
    expect(within(lines).getByRole('columnheader', { name: 'Invoiced' })).toBeInTheDocument();

    const receipts = (await screen.findByRole('heading', { level: 2, name: 'Goods receipts in SAP' })).closest('section');
    expect(within(receipts).getByText('5000012345')).toBeInTheDocument();
  });

  it('falls back to the portal\'s copy, and says so, when SAP cannot be read', async () => {
    // No route for sap-detail: the mock answers 404.
    await openOrder();

    expect(await screen.findByText(/Could not read this order from SAP/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Parties' })).not.toBeInTheDocument();
    expect(screen.getByText('ASSET TESTING')).toBeInTheDocument();
  });
});
