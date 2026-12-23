import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, listOf } from '@/test/fixtures';
import InvoicesPage from '@/app/invoices/page';

// The invoices screen: the figures above the list, the open/paid split, and
// the order number as a way to that order.

const PO = {
  id: 'PO-2026-0008', sapPoNumber: '4500022838', sapSyncState: 'synced', vendorId: 'VND-00001', status: 'Paid',
  currency: 'INR', createdDate: '2026-10-01T00:00:00.000Z', items: [{ line: 10, description: 'A', quantity: 1, netValue: 25000 }],
};
const invoice = (overrides) => ({
  id: 'INV-2026-0001', vendorId: 'VND-00001', invoiceNumber: 'BILL-1', invoiceDate: '2026-10-01', poId: PO.id,
  sapMiroDoc: '5105609771', subTotal: 25000, taxAmount: 0, totalAmount: 25000, status: 'Submitted', ...overrides,
});
const PAYMENT = { status: 'CLEARED', netDisbursed: 24500, tdsDeducted: 500, clearingDate: '2026-11-05', utrReference: 'UTR123' };

const renderInvoices = () => renderWithPortal(<InvoicesPage />, {
  plane: 'supplier',
  route: '/invoices',
  api: {
    ...EMPTY_SUPPLIER_API,
    'GET /pos': listOf('pos', [PO]),
    'GET /invoices': listOf('invoices', [
      invoice(),
      invoice({ id: 'INV-2026-0002', invoiceNumber: 'BILL-2', sapMiroDoc: null, totalAmount: 1180, subTotal: 1000, taxAmount: 180, poId: 'PO-UNKNOWN' }),
    ]),
    'GET /invoices/sap-status': { documents: [{ miroDoc: '5105609771', items: [] }], paymentDetails: { 5105609771: PAYMENT } },
  },
});

const figure = (label) => screen.getAllByText(label).find((el) => el.tagName === 'DT').closest('div');

describe('the invoices screen', () => {
  it('sums what is open and what is paid, and names the last payment', async () => {
    renderInvoices();
    expect(await screen.findByText('Paid ₹24,500.00')).toBeInTheDocument();

    expect(figure('Open')).toHaveTextContent('1₹1,180.00');
    expect(figure('Paid')).toHaveTextContent('1₹25,000.00');
    expect(figure('Confirmed in SAP')).toHaveTextContent('1 of 2');
    expect(figure('Last payment')).toHaveTextContent('₹24,500.00');
  });

  it('splits open from paid', async () => {
    const user = userEvent.setup();
    renderInvoices();
    await screen.findByText('Paid ₹24,500.00');

    await user.click(screen.getByRole('radio', { name: /^Open\s*1$/ }));
    expect(screen.queryByText('BILL-1')).not.toBeInTheDocument();
    expect(screen.getByText('BILL-2')).toBeInTheDocument();
  });

  it('links an order this portal holds, and only that', async () => {
    const user = userEvent.setup();
    const { navigation } = renderInvoices();

    const row = (await screen.findByText('BILL-2')).closest('tr');
    expect(within(row).queryByRole('button', { name: 'PO-UNKNOWN' })).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: '4500022838' }));
    expect(navigation.push).toHaveBeenCalledWith('/pos');
  });
});
