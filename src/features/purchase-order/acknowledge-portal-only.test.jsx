import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API } from '@/test/fixtures';
import PurchaseOrdersPage from '@/app/pos/page';

// Acknowledging an order is a portal-only record: the supplier is telling the
// buying team, here, and SAP is told nothing. So the screen says nothing about
// SAP either. It used to warn "Your buyer's SAP system was not updated" (issue
// #351), from the days when an acknowledgement could also be written to SAP.

const po = (overrides) => ({
  id: 'PO-2026-0001',
  vendorId: 'VND-00001',
  status: 'Open',
  currency: 'INR',
  createdDate: '2026-01-01T00:00:00.000Z',
  items: [{ line: 10, materialCode: 'MAT-001', description: 'Hex bolts', quantity: 100, uom: 'EA', unitPrice: 11.5, netValue: 1150 }],
  ...overrides,
});

describe('acknowledging a purchase order', () => {
  it('records it in the portal and says nothing about SAP', async () => {
    const user = userEvent.setup();
    const { apiMock } = renderWithPortal(<PurchaseOrdersPage />, {
      plane: 'supplier',
      route: '/pos',
      api: {
        ...EMPTY_SUPPLIER_API,
        'GET /pos': { pos: [po()], pagination: { total: 1, page: 1, limit: 20, pages: 1 } },
        'PUT /pos/PO-2026-0001/acknowledge': { message: 'Purchase Order acknowledged successfully', po: po({ status: 'Acknowledged' }) },
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Open PO-2026-0001' }));
    await user.click(await screen.findByRole('button', { name: 'Acknowledge purchase order' }));
    await waitFor(() => expect(apiMock.callsTo('PUT', '/pos/PO-2026-0001/acknowledge')).toHaveLength(1));

    expect(screen.queryByText(/SAP system was not updated/i)).not.toBeInTheDocument();
  });
});
