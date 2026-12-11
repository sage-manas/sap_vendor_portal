import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal, routeParams } from '@/test/renderWithPortal';
import { EMPTY_WORKSPACE_API, VENDOR_PROFILE } from '@/test/fixtures';
import SupplierDetailPage from '@/app/workspace/suppliers/[id]/page';

// Approve opens a dialog showing what approval will send to SAP, and refuses to
// send it while SAP would refuse it (issue #365).

const detail = {
  vendor: { ...VENDOR_PROFILE, pk: 'vendor-pk-1', sapVendorCode: null, status: 'Pending Approval' },
  awaitingDecision: true,
  activity: {
    purchaseOrders: { total: 0, value: 0, byStatus: {} },
    invoices: { total: 0, value: 0, byStatus: {} },
    payments: { total: 0, grossPaid: 0, netPaid: 0, tdsDeducted: 0 },
    rfqInvitations: 0,
    goodsReceipts: 0,
    shipments: 0,
  },
  recentOrders: [],
};

const REQUEST = {
  account_group: 'SSDN',
  gstin: '27AAKCN4821P1ZV',
  general_data: { name: VENDOR_PROFILE.companyName, region: '13' },
  company_code_data: { company_code: '', check_double_invoice: 'X' },
  purchasing_data: { purchasing_organization: 'SSDN' },
};

const TERMS = {
  paymentTerms: '0001', paymentMethod: 'T', currency: 'INR', incoterms1: 'FOB', incoterms2: 'Pune',
  doubleInvoiceCheck: true, grBasedInvoiceVerification: true,
};

const preview = (problems, terms = TERMS) => ({
  success: true, driver: 's4_odata', sapVendorMaster: 'created', sapVendorCode: null, terms, request: REQUEST, problems,
});

const REFERENCE = {
  regions: [],
  paymentTerms: ['0001', 'NT30'],
  paymentMethods: [{ code: 'T', label: 'Bank Transfer' }, { code: 'C', label: 'Cheque' }],
};

const renderPage = (api) => renderWithPortal(
  <SupplierDetailPage params={routeParams({ id: 'vendor-pk-1' })} />,
  {
    plane: 'workspace',
    route: '/workspace/suppliers/vendor-pk-1',
    api: { ...EMPTY_WORKSPACE_API, 'GET /vendors/vendor-pk-1': detail, 'GET /vendors/sap-reference-data': REFERENCE, ...api },
  },
);

const openDialog = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  return screen.findByRole('dialog');
};

describe('approving a supplier', () => {
  it('blocks approval and names the settings SAP needs, without calling approve', async () => {
    const { apiMock } = renderPage({
      'GET /vendors/vendor-pk-1/approval-preview': preview([
        { kind: 'setting', key: 'sapVendorCreate.companyCode', label: 'Company code', problem: 'is required' },
      ]),
    });

    const dialog = await openDialog();
    expect(await within(dialog).findByText('Company code is required')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Open Settings' })).toHaveAttribute('href', '/workspace/settings');
    // The request is shown, opened, while something is wrong with it.
    expect(within(dialog).getByText('company_code_data.company_code')).toBeInTheDocument();

    const confirm = within(dialog).getByRole('button', { name: 'Approve' });
    expect(confirm).toBeDisabled();
    await userEvent.click(confirm);
    expect(apiMock.callsTo('PUT', '/vendors/vendor-pk-1/approve')).toHaveLength(0);
  });

  it('approves once nothing blocks it, and says which SAP vendor was created', async () => {
    const { apiMock } = renderPage({
      'GET /vendors/vendor-pk-1/approval-preview': preview([]),
      'PUT /vendors/vendor-pk-1/approve': { vendor: { ...detail.vendor, status: 'Approved', sapVendorCode: '1120250099' } },
    });

    const dialog = await openDialog();
    expect(await within(dialog).findByText(/creates this supplier's vendor master in SAP/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(apiMock.callsTo('PUT', '/vendors/vendor-pk-1/approve')).toHaveLength(1));
    expect(await screen.findByText(/approved as SAP vendor 1120250099/)).toBeInTheDocument();
  });

  // The purchasing terms are the buyer's, decided here (issue #368).
  it("pre-fills the workspace's terms, and sends what the approver changes", async () => {
    const user = userEvent.setup();
    const { apiMock } = renderPage({
      'GET /vendors/vendor-pk-1/approval-preview': preview([]),
      'PUT /vendors/vendor-pk-1/approve': { vendor: { ...detail.vendor, status: 'Approved', sapVendorCode: '1120250099' } },
    });

    const dialog = await openDialog();
    const paymentTerms = await within(dialog).findByLabelText('Payment terms');
    expect(paymentTerms).toHaveValue('0001');
    expect(within(dialog).getByLabelText('Goods-receipt-based invoice verification')).toBeChecked();

    await user.selectOptions(paymentTerms, 'NT30');
    await user.click(within(dialog).getByLabelText('Goods-receipt-based invoice verification'));

    // The choice is previewed before it can be sent.
    await waitFor(() => expect(apiMock.calls.some((call) => call.method === 'GET'
      && call.url.includes('approval-preview?') && call.url.includes('paymentTerms=NT30')
      && call.url.includes('grBasedInvoiceVerification=false'))).toBe(true));

    const confirm = within(dialog).getByRole('button', { name: 'Approve' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await waitFor(() => expect(apiMock.callsTo('PUT', '/vendors/vendor-pk-1/approve')).toHaveLength(1));
    expect(apiMock.lastBody('PUT', '/vendors/vendor-pk-1/approve')).toEqual({
      terms: { ...TERMS, paymentTerms: 'NT30', grBasedInvoiceVerification: false },
    });
  });

  it('points at a term SAP would refuse, and blocks approval', async () => {
    renderPage({
      'GET /vendors/vendor-pk-1/approval-preview': preview(
        [{ kind: 'terms', key: 'incoterms2', label: 'Incoterms location', problem: 'is required' }],
        { ...TERMS, incoterms2: '' },
      ),
    });

    const dialog = await openDialog();
    expect(await within(dialog).findByText('Incoterms location is required')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it("shows SAP's own message when SAP refuses", async () => {
    renderPage({
      'GET /vendors/vendor-pk-1/approval-preview': preview([]),
      'PUT /vendors/vendor-pk-1/approve': {
        status: 502,
        body: {
          error: 'SAP did not create the vendor master: "Vendor Creation Failed". Nothing was changed in the portal; the SAP log has the request that was sent.',
          reason: 'sap_vendor_create_refused',
        },
      },
    });

    const dialog = await openDialog();
    await within(dialog).findByText(/creates this supplier's vendor master in SAP/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));

    expect(await within(dialog).findByText(/"Vendor Creation Failed"/)).toBeInTheDocument();
  });
});
