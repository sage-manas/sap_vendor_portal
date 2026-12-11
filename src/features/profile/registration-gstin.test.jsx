import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRequire } from 'module';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_SUPPLIER_API, VENDOR_PROFILE } from '@/test/fixtures';
import RegistrationPage from '@/app/registration/page';

// The GSTIN fills the PAN and the state, so the supplier types neither
// (issue #367).

const require = createRequire(import.meta.url);
const { INDIAN_STATES } = require('../../../backend/config/indianStates');
const { createMockDriver } = require('../../../backend/sap/drivers/mock.driver');

const render = async (profile) => {
  // The live sandbox's own region catalogue: "Andra Pradesh", no Telangana.
  const regions = (await createMockDriver({ config: {} }).vendorRegionCatalogue()).data.regions;
  const rendered = renderWithPortal(<RegistrationPage />, {
    plane: 'supplier',
    route: '/registration',
    api: {
      ...EMPTY_SUPPLIER_API,
      'GET /vendors/profile': { ...VENDOR_PROFILE, status: 'Draft', submittedAt: null, region: '', country: '', ...profile },
      'GET /vendors/sap-reference-data': { regions, paymentTerms: [], paymentMethods: [] },
      'GET /meta/indian-states': { states: INDIAN_STATES },
    },
  });
  await screen.findByRole('heading', { name: 'Company profile' });
  return rendered;
};

// A required field's label ends in a decorative "*".
const region = () => screen.getByLabelText(/^State \/ Region/);
const pan = () => screen.getByLabelText(/^PAN/);

describe('the GSTIN on the registration form', () => {
  it('fills the PAN and locks the region to the state it is registered in', async () => {
    await render({ gstin: '27AABCB1234F3Z6', pan: '' });

    await waitFor(() => expect(pan()).toHaveValue('AABCB1234F'));
    await waitFor(() => expect(region()).toHaveTextContent('Maharashtra (13)'));
    expect(region()).toBeDisabled();
    expect(screen.getByText('Registered in Maharashtra')).toBeInTheDocument();
  });

  it('finds the state under SAP\'s own spelling of it', async () => {
    // 37 is Andhra Pradesh; the sandbox calls it "Andra Pradesh".
    await render({ gstin: '37AABCB1234F1Z7', pan: '' });

    await waitFor(() => expect(region()).toHaveTextContent('Andra Pradesh (01)'));
  });

  it('asks, and says why, when SAP has no region for the state', async () => {
    // 36 is Telangana, which the sandbox's catalogue does not have.
    await render({ gstin: '36AABCB1234F1Z9', pan: '' });

    expect(await screen.findByText(/SAP has no region named Telangana/)).toBeInTheDocument();
    expect(region()).toBeEnabled();
  });

  it('follows a GSTIN as it is retyped', async () => {
    const user = userEvent.setup();
    await render({ gstin: '27AABCB1234F3Z6' });

    await waitFor(() => expect(pan()).toHaveValue('AABCB1234F'));
    const gstin = screen.getByLabelText(/^GSTIN/);
    await user.clear(gstin);
    await user.type(gstin, '29AAKCK1234M1Z7');

    expect(pan()).toHaveValue('AAKCK1234M');
    await waitFor(() => expect(region()).toHaveTextContent('Karnataka (10)'));
  });
});
