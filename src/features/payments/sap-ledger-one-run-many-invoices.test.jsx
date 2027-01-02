import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, listOf } from '@/test/fixtures';

import PaymentsPage from '@/app/payments/page';

// One SAP payment run settles many invoices at once: every ledger row it
// clears carries the same clearing document (AUGBL). The clearing document
// names the payment, not the row — a row is the invoice (MIRO document, or
// the accounting document of a direct FI posting) it settled. Keyed by the
// clearing document alone, React saw one row seven times over and every
// "Payment details" button had the same name.

const RUN = '5300000019';
const row = (miroDoc, netDisbursed) => ({
  miroDoc, fiscalYear: '2026', companyCode: 'SSDN',
  clearingDocument: RUN, clearingDate: '2026-12-25',
  grossAmount: netDisbursed, tdsDeducted: 0, netDisbursed, status: 'CLEARED',
});
const ROWS = [row('5105609853', 240000), row('5105609854', 4720), row('5105609855', 9200)];

const renderLedger = (payments) => renderWithPortal(<PaymentsPage />, {
  plane: 'supplier',
  route: '/payments',
  api: {
    ...EMPTY_SUPPLIER_API,
    'GET /payments': listOf('payments', []),
    'GET /payments/sap-status': { payments },
  },
});

describe('/payments, one payment run that cleared several invoices', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('shows each invoice it settled as its own row', async () => {
    const consoleError = vi.spyOn(console, 'error');
    renderLedger(ROWS);

    const table = await screen.findByRole('table', { name: 'Payments recorded by your buyer' }, { timeout: 3000 });
    for (const { miroDoc } of ROWS) expect(within(table).getByText(miroDoc)).toBeInTheDocument();
    expect(within(table).getAllByText(RUN)).toHaveLength(ROWS.length);

    const sameKey = consoleError.mock.calls.filter(([message]) => String(message).includes('same key'));
    expect(sameKey).toEqual([]);
  });

  it('names each row’s details button by the payment and the invoice', async () => {
    renderLedger(ROWS);

    for (const { miroDoc } of ROWS) {
      expect(await screen.findByRole('button', { name: `Payment details for ${RUN}, invoice ${miroDoc}` }, { timeout: 3000 })).toBeInTheDocument();
    }
  });

  it('names a direct FI posting by its accounting document', async () => {
    renderLedger([{ ...row(null, 12000), accountingDoc: '3100000000' }]);

    expect(await screen.findByRole('button', { name: `Payment details for ${RUN}, document 3100000000` }, { timeout: 3000 })).toBeInTheDocument();
  });
});
