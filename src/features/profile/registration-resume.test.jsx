import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { createRequire } from 'module';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, VENDOR_PROFILE } from '@/test/fixtures';
import RegistrationPage from '@/app/registration/page';

// A registration opens on the first step with something outstanding — where a
// supplier whose tenant filled in the company profile has bank details and
// documents left (issue #369).

const require = createRequire(import.meta.url);
const { INDIAN_STATES } = require('../../../backend/config/indianStates');
const { createMockDriver } = require('../../../backend/sap/drivers/mock.driver');

// What a tenant's Add supplier form can fill in: everything but bank and documents.
const PREFILLED = {
  ...VENDOR_PROFILE,
  status: 'Draft',
  submittedAt: null,
  gstin: '27AABCB1234F3Z6',
  tradeName: 'Test Supplier',
  businessType: 'MFGR',
  country: 'IN',
  region: '13',
  phone: '+91 9876543210',
  gstType: '01',
  tdsSection: '194C',
  accountName: '',
  accountNumber: '',
  ifscCode: '',
  bankName: '',
  bankBranch: '',
  cancelledCheque: null,
  panCardCopy: null,
  gstCertificate: null,
};

const render = async (profile) => {
  const regions = (await createMockDriver({ config: {} }).vendorRegionCatalogue()).data.regions;
  renderWithPortal(<RegistrationPage />, {
    plane: 'supplier',
    route: '/registration',
    api: {
      ...EMPTY_SUPPLIER_API,
      'GET /vendors/profile': profile,
      'GET /vendors/sap-reference-data': { regions, paymentTerms: [], paymentMethods: [] },
      'GET /meta/indian-states': { states: INDIAN_STATES },
    },
  });
};

describe('where a registration opens', () => {
  it('opens a profile the tenant filled in on the bank details step', async () => {
    await render(PREFILLED);
    expect(await screen.findByRole('heading', { name: 'Bank account' })).toBeInTheDocument();
  });

  it('opens on the company step while company details are missing', async () => {
    await render({ ...PREFILLED, tradeName: '' });
    expect(await screen.findByRole('heading', { name: 'Company identity' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Bank account' })).not.toBeInTheDocument();
  });
});
