import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API } from '@/test/fixtures';

import PaymentsPage from '@/app/payments/page';

// Copying a Form 16A request confirms on the button that was pressed, not
// only in a toast across the screen — and only when the copy happened.

const QUARTER = {
  id: 'FY2026-Q1',
  quarter: 'Q1',
  quarterLabel: 'Q1 (Apr–Jun)',
  fiscalYearLabel: '2026-27',
  grossAmount: 100000,
  tdsDeducted: 2000,
  netAmount: 98000,
  paymentCount: 1,
};

const renderTds = async (writeText) => {
  const user = userEvent.setup();
  // After setup: user-event installs a clipboard of its own.
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  renderWithPortal(<PaymentsPage />, {
    plane: 'supplier',
    route: '/payments',
    api: { ...EMPTY_SUPPLIER_API, 'GET /payments/tds-summary': { quarters: [QUARTER] } },
  });
  await user.click(await screen.findByRole('tab', { name: /TDS deductions/ }));
  const button = await screen.findByRole('button', { name: /Copy Form 16A request/ });
  const icon = () => button.querySelector('.copy-icon');
  return { user, button, icon };
};

describe('/payments, copying a Form 16A request', () => {
  it('turns the copy icon into a check, beside the toast', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { user, button, icon } = await renderTds(writeText);
    expect(icon()).not.toHaveAttribute('data-copied');

    await user.click(button);

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Form 16A request — Q1 (Apr–Jun), FY 2026-27'));
    await waitFor(() => expect(icon()).toHaveAttribute('data-copied'));
    expect(await screen.findByText(/Certificate request copied/)).toBeInTheDocument();
  });

  it('shows no check when the browser refused the copy', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    const { user, button, icon } = await renderTds(writeText);

    await user.click(button);

    // The reference is shown instead, so the person can still copy it by hand.
    expect(await screen.findByText(/Certificate request: Form 16A request — Q1/)).toBeInTheDocument();
    expect(icon()).not.toHaveAttribute('data-copied');
  });
});
