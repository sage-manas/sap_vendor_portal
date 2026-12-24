import { describe, it, expect } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, listOf } from '@/test/fixtures';

import PaymentsPage from '@/app/payments/page';

// "Payments recorded by your buyer" is a live read of SAP. When that read
// failed, the hook kept `sapPayments` at null, which the page reads as "still
// loading": the table and every Confirmed cell in the table above it spun
// forever, with nothing telling the supplier SAP could not be reached. A
// failure must read as a failure — and never as "no payments", which would
// tell a supplier they have not been paid.

const PAYMENT = {
  id: 'pay-1',
  invoiceId: 'inv-1',
  invoiceNumber: 'INV-1001',
  amount: 3910.4,
  netAmount: 3910.4,
  grossAmount: 3910.4,
  tdsDeducted: 0,
  paymentDate: '2026-08-20T00:00:00.000Z',
  utrCode: 'DFGHJK',
  paymentMethod: null,
  sapMiroDoc: '5120250000',
  sapPaymentDoc: '5300000010',
};

const SAP_ROW = {
  miroDoc: '5120250000',
  fiscalYear: '2025',
  clearingDocument: '5300000010',
  clearingDate: '2026-08-20',
  grossAmount: 3910.4,
  tdsDeducted: 0,
  netDisbursed: 3910.4,
  utrReference: 'DFGHJK',
  paymentMethod: null,
  status: 'CLEARED',
};

const SAP_DOWN = { status: 502, body: { error: 'SAP payment ledger GET /sap/bc/zvend_api/vend/SSDN failed: 503 Service Unavailable' } };

const renderPayments = (sapStatus) => renderWithPortal(<PaymentsPage />, {
  plane: 'supplier',
  route: '/payments',
  api: {
    ...EMPTY_SUPPLIER_API,
    'GET /payments': listOf('payments', [PAYMENT]),
    'GET /payments/sap-status': sapStatus,
  },
});

describe('/payments, when the buyer’s payment records cannot be read', () => {
  it('says so in the SAP table and the Confirmed column instead of loading forever', async () => {
    renderPayments(SAP_DOWN);

    expect(await screen.findByText('Couldn’t reach your buyer’s payment records.', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByTitle(/Could not reach your buyer’s payment records/)).toHaveTextContent('Could not check');
    expect(screen.queryByText("Checking your buyer's records")).not.toBeInTheDocument();
    // Not the empty ledger: that would say nothing has been paid.
    expect(screen.queryByText('Your buyer hasn’t recorded any completed payments to your company yet.')).not.toBeInTheDocument();
  });

  it('reads SAP again on Try again, and shows what it answers', async () => {
    let sapUp = false;
    renderPayments(() => (sapUp ? { payments: [SAP_ROW] } : SAP_DOWN));

    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 3000 });
    sapUp = true;
    fireEvent.click(retry);

    await waitFor(() => expect(screen.getByText('5300000010')).toBeInTheDocument());
    expect(screen.getByTitle('Your buyer’s payment records confirm this payment')).toBeInTheDocument();
    expect(screen.queryByText('Couldn’t reach your buyer’s payment records.')).not.toBeInTheDocument();
  });

  it('still tells an empty ledger apart from a failed one', async () => {
    renderPayments({ payments: [] });

    expect(await screen.findByText('Your buyer hasn’t recorded any completed payments to your company yet.', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText('Couldn’t reach your buyer’s payment records.')).not.toBeInTheDocument();
    expect(screen.getByText('Not confirmed yet')).toBeInTheDocument();
  });
});
