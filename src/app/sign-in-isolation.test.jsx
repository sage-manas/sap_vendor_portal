import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal } from '@/test/renderWithPortal';
import { setNavigateForTests } from '@/lib/session';
import SignInPage from '@/app/sign-in/page';

// Issue #373: after one supplier used this browser, the next supplier to sign
// in was shown — and autosaved as their own — the first one's bank details.
// Signing in now drops whatever an earlier session left, and enters the new
// one by a full page load so no in-memory state from before survives it.

afterEach(() => setNavigateForTests((path) => window.location.assign(path)));

describe('signing in after another supplier', () => {
  it("leaves nothing of the previous supplier's in this browser, and reloads into the new session", async () => {
    const navigate = vi.fn();
    setNavigateForTests(navigate);
    // What Nirmaan's session left behind.
    localStorage.setItem('sap_vendor_profile_data', JSON.stringify({ vendorId: 'VND-52104', accountNumber: '50100234567812' }));
    localStorage.setItem('sap_vendor_portal_payments', '[{"utrCode":"UTR-NIRMAAN"}]');
    localStorage.setItem('sap_vendor_portal_quote_draft', '{"quoteForm":{}}');

    const user = userEvent.setup();
    renderWithPortal(<SignInPage />, {
      plane: 'bare',
      route: '/sign-in',
      signedOut: true,
      api: {
        'GET /auth/workspace': { workspace: null },
        'POST /auth/login': { token: 'sahyadri-token', vendor: { vendorId: 'VND-61733' } },
      },
    });

    await user.type(await screen.findByLabelText(/supplier id or registered email/i), 'sahyadri@example.com');
    await user.type(screen.getByLabelText(/^password/i), 'Sahyadri@2026');
    await user.click(screen.getByRole('button', { name: /sign in|authenticate|log in/i }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
    expect(localStorage.getItem('jwt_token')).toBe('sahyadri-token');
    expect(JSON.parse(localStorage.getItem('sap_vendor_profile_data')).vendorId).toBe('VND-61733');
    expect(localStorage.getItem('sap_vendor_portal_payments')).toBeNull();
    expect(localStorage.getItem('sap_vendor_portal_quote_draft')).toBeNull();
  });
});
