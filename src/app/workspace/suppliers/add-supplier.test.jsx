import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRequire } from 'module';
import { renderWithPortal, TENANT_SESSION } from '@/test/renderWithPortal';
import { EMPTY_WORKSPACE_API } from '@/test/fixtures';
import SuppliersPage from '@/app/workspace/suppliers/page';

// A tenant adding a supplier can fill in the whole company profile, so the
// supplier is left with bank details and documents (issue #369).

const require = createRequire(import.meta.url);
const { INDIAN_STATES } = require('../../../../backend/config/indianStates');
const { createMockDriver } = require('../../../../backend/sap/drivers/mock.driver');

const ADMIN_SESSION = {
  ...TENANT_SESSION,
  auth: { ...TENANT_SESSION.auth, permissions: [...TENANT_SESSION.auth.permissions, 'vendor:create'] },
};

const created = { pk: 'vendor-pk-9', vendorId: 'VND-20617', companyName: 'Nirmaan Precision Components', status: 'Draft' };

const openForm = async () => {
  const regions = (await createMockDriver({ config: {} }).vendorRegionCatalogue()).data.regions;
  const rendered = renderWithPortal(<SuppliersPage />, {
    plane: 'workspace',
    route: '/workspace/suppliers',
    api: {
      ...EMPTY_WORKSPACE_API,
      'GET /auth/me': ADMIN_SESSION,
      'GET /meta/indian-states': { states: INDIAN_STATES },
      'GET /vendors/sap-reference-data': { regions, paymentTerms: [], paymentMethods: [] },
      'POST /vendors': { status: 201, body: { success: true, vendor: created } },
    },
  });
  await userEvent.click(await screen.findByRole('button', { name: /Add supplier/ }));
  return { ...rendered, dialog: await screen.findByRole('dialog') };
};

describe('adding a supplier with their company profile', () => {
  it('sends everything filled in, with the region the GSTIN names', async () => {
    const user = userEvent.setup();
    const { apiMock, dialog } = await openForm();
    const field = (label) => within(dialog).getByLabelText(label, { exact: true });

    await user.type(field('GSTIN'), '27AAKCN4821P1ZV');
    await user.type(field('Legal entity name'), 'Nirmaan Precision Components');
    await user.type(field('Trade / brand name'), 'Nirmaan');
    await user.selectOptions(field('Business type'), 'MFGR');
    await user.type(field('Contact email'), 'accounts@nirmaan.example.com');
    await user.type(field('Street address'), 'Plot 42, MIDC Bhosari');
    await user.type(field('City'), 'Pune');
    await user.type(field('PIN code'), '411026');
    await user.selectOptions(field('GST registration type'), '01');
    await user.selectOptions(field('TDS section'), '194C');

    expect(within(dialog).getByText('PAN AAKCN4821P, registered in Maharashtra')).toBeInTheDocument();
    await waitFor(() => expect(field('State / region')).toHaveValue('13'));
    expect(field('State / region')).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: 'Create and email them' }));

    await waitFor(() => expect(apiMock.callsTo('POST', '/vendors')).toHaveLength(1));
    expect(apiMock.lastBody('POST', '/vendors')).toEqual({
      gstin: '27AAKCN4821P1ZV',
      companyName: 'Nirmaan Precision Components',
      tradeName: 'Nirmaan',
      businessType: 'MFGR',
      email: 'accounts@nirmaan.example.com',
      address: 'Plot 42, MIDC Bhosari',
      city: 'Pune',
      postalCode: '411026',
      country: 'IN',
      region: '13',
      gstType: '01',
      tdsSection: '194C',
    });
    // Ten fields typed key by key: about 3s alone, past the 5s default on a
    // loaded runner.
  }, 20_000);

  it('asks only for the legal name, email and GSTIN', async () => {
    const user = userEvent.setup();
    const { apiMock, dialog } = await openForm();

    await user.click(within(dialog).getByRole('button', { name: 'Create and email them' }));

    expect(await within(dialog).findByText('Legal Entity Name is required')).toBeInTheDocument();
    expect(within(dialog).getByText('Contact Email is required')).toBeInTheDocument();
    expect(within(dialog).getByText('GSTIN is required')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Trade \/ Brand Name is required/)).not.toBeInTheDocument();
    expect(apiMock.callsTo('POST', '/vendors')).toHaveLength(0);
  });
});
