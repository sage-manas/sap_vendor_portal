import { describe, it, expect, vi, afterEach } from 'vitest';
import { clearPortalStorage, endSession, setNavigateForTests } from './session';
import { formForProfile } from './portal-context';

// One supplier's details must never reach the next supplier to sign in on the
// same browser (issue #373).

const NIRMAAN = {
  vendorId: 'VND-52104',
  companyName: 'Nirmaan Precision Components Pvt Ltd',
  gstin: '27AAKCN4821P1ZV',
  email: 'pranjal@example.com',
  accountName: 'Nirmaan Precision Components Pvt Ltd',
  accountNumber: '50100234567812',
  ifscCode: 'HDFC0000060',
  bankName: 'HDFC Bank',
  bankBranch: 'FORT',
  cancelledCheque: { documentId: 'doc-nirmaan-cheque', originalName: 'sample cheque.jpg' },
};

// Signed up a moment ago: identity only, nothing on the bank step yet.
const SAHYADRI = {
  vendorId: 'VND-61733',
  companyName: 'Sahyadri Steel Fabricators Pvt Ltd',
  gstin: '27AAKCS7315M1ZT',
  email: 'sahyadri@example.com',
  accountName: null,
  accountNumber: '',
  cancelledCheque: null,
};

afterEach(() => setNavigateForTests((path) => window.location.assign(path)));

describe('the registration form for a supplier', () => {
  it("carries none of the previous supplier's values into the next one", () => {
    const form = formForProfile(SAHYADRI);

    expect(form).toMatchObject({ companyName: SAHYADRI.companyName, gstin: SAHYADRI.gstin });
    expect(form).toMatchObject({
      accountName: '', accountNumber: '', ifscCode: '', bankName: '', bankBranch: '', cancelledCheque: null,
    });
    for (const value of Object.values(form)) {
      expect(JSON.stringify(value ?? '')).not.toMatch(/Nirmaan|HDFC|50100234567812|doc-nirmaan/);
    }
  });

  it("holds the supplier's own stored values", () => {
    expect(formForProfile(NIRMAAN)).toMatchObject({ accountNumber: '50100234567812', bankBranch: 'FORT' });
  });
});

describe('ending a session', () => {
  it('removes the token and every cached supplier record, and nothing else', () => {
    localStorage.setItem('jwt_token', 'token-of-nirmaan');
    localStorage.setItem('clerk_user_id', 'VND-52104');
    localStorage.setItem('sap_vendor_profile_data', JSON.stringify(NIRMAAN));
    localStorage.setItem('sap_vendor_portal_payments', '[{"utr":"X"}]');
    localStorage.setItem('sap_vendor_portal_quote_draft', '{}');
    localStorage.setItem('vc-theme', 'dark');

    clearPortalStorage();

    expect(Object.keys({ ...localStorage })).toEqual(['vc-theme']);
  });

  it('ends with a full page load, so no in-memory state survives', () => {
    const navigate = vi.fn();
    setNavigateForTests(navigate);
    localStorage.setItem('jwt_token', 'token-of-nirmaan');

    endSession('/sign-in');

    expect(localStorage.getItem('jwt_token')).toBeNull();
    expect(navigate).toHaveBeenCalledWith('/sign-in');
  });
});
