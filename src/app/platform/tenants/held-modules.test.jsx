import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal, routeParams, OPERATOR_SESSION } from '@/test/renderWithPortal';
import { EMPTY_PLATFORM_API } from '@/test/fixtures';
import TenantDetailPage from '@/app/platform/tenants/[clientId]/page';

// Shipment notices and PO acknowledgement are on hold (ADR-0052), and only the
// platform switches them for a workspace: on the tenant page, through the
// tenant's feature flags.

afterEach(() => vi.restoreAllMocks());

const operatorWith = (...permissions) => ({
  ...OPERATOR_SESSION,
  auth: { ...OPERATOR_SESSION.auth, permissions: [...OPERATOR_SESSION.auth.permissions, ...permissions] },
});

const tenant = (featureFlags = {}) => ({
  clientId: 'CLT-0001', companyName: 'Nucleus Industries', slug: 'nucleus', status: 'Active', plan: 'growth',
  branding: {}, gstin: null, state: null, featureFlags,
  limits: { vendors: 50, rfqsPerMonth: 100, storageMb: 1024 },
  createdAt: '2026-01-01T00:00:00.000Z',
});

const renderPage = ({ flags = {}, permissions = ['tenant:manage'] } = {}) => renderWithPortal(
  <TenantDetailPage params={routeParams({ clientId: 'CLT-0001' })} />,
  {
    plane: 'platform',
    route: '/platform/tenants/CLT-0001',
    params: { clientId: 'CLT-0001' },
    api: {
      ...EMPTY_PLATFORM_API,
      'GET /platform/auth/me': operatorWith(...permissions),
      'GET /platform/tenants/CLT-0001': { tenant: tenant(flags), administrators: [], counts: {} },
      'GET /meta/indian-states': { states: [] },
      'PUT /platform/tenants/CLT-0001': { success: true, tenant: tenant({ ...flags, asn: true }) },
    },
  },
);

const row = async (label) => within(await screen.findByRole('region', { name: 'Modules on hold' })).getByText(label).closest('li');

describe('modules on hold, on the tenant page', () => {
  it('reads an unset flag as off', async () => {
    renderPage();

    expect(within(await row('Shipment notices (ASN)')).getByText('Off')).toBeInTheDocument();
    expect(within(await row('PO acknowledgement')).getByText('Off')).toBeInTheDocument();
  });

  it('turns one on, after saying what that does, through the tenant\'s feature flags', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { apiMock } = renderPage();

    await userEvent.click(within(await row('Shipment notices (ASN)')).getByRole('button', { name: 'Turn on' }));

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/inbound deliveries are created in SAP/));
    await waitFor(() => expect(apiMock.callsTo('PUT', '/platform/tenants/CLT-0001')).toHaveLength(1));
    expect(apiMock.lastBody('PUT', '/platform/tenants/CLT-0001')).toEqual({ featureFlags: { asn: true } });
  });

  it('sends nothing when the operator backs out', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { apiMock } = renderPage({ flags: { poAcknowledgement: true } });

    await userEvent.click(within(await row('PO acknowledgement')).getByRole('button', { name: 'Turn off' }));

    expect(apiMock.callsTo('PUT', '/platform/tenants/CLT-0001')).toHaveLength(0);
  });

  it('shows the state, without the switch, to an operator who cannot manage tenants', async () => {
    renderPage({ flags: { asn: true }, permissions: [] });

    const asn = await row('Shipment notices (ASN)');
    expect(within(asn).getByText('On')).toBeInTheDocument();
    expect(within(asn).queryByRole('button')).not.toBeInTheDocument();
  });
});
