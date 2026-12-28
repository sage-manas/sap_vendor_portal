import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, listOf } from '@/test/fixtures';

import PaymentsPage from '@/app/payments/page';

// The SAP ledger names each paid invoice by its accounting document; the
// backend pairs it with the MIRO document the supplier's invoices carry
// (s4odata.driver.js, linkLedgerToMiro). A direct FI posting has no MIRO
// document at all, and its accounting document is then the only reference
// there is: it must be shown, not a dash.

const LINKED = {
  miroDoc: '5105609742', accountingDoc: '5120250224', fiscalYear: '2026',
  clearingDocument: '5300000017', clearingDate: '2026-08-24',
  grossAmount: 1000, tdsDeducted: 200, netDisbursed: 800, status: 'CLEARED',
};
const DIRECT_FI = {
  miroDoc: null, accountingDoc: '3100000000', fiscalYear: '2026',
  clearingDocument: '2100000000', clearingDate: '2026-06-18',
  grossAmount: 12000, tdsDeducted: 0, netDisbursed: 12000, status: 'CLEARED',
};

describe('/payments, the SAP ledger’s invoice reference', () => {
  it('shows the MIRO document when SAP pairs one, and the accounting document when it cannot', async () => {
    renderWithPortal(<PaymentsPage />, {
      plane: 'supplier',
      route: '/payments',
      api: {
        ...EMPTY_SUPPLIER_API,
        'GET /payments': listOf('payments', []),
        'GET /payments/sap-status': { payments: [LINKED, DIRECT_FI] },
      },
    });

    expect((await screen.findAllByText('5105609742', {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    expect(screen.getAllByText('3100000000').length).toBeGreaterThan(0);
    // The linked row is named by its MIRO document, not its accounting one.
    expect(screen.queryByText('5120250224')).not.toBeInTheDocument();
  });
});
