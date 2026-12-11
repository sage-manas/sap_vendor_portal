import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithPortal } from '@/test/renderWithPortal';
import { EMPTY_WORKSPACE_API, WORKSPACE_SETTINGS } from '@/test/fixtures';
import WorkspaceSettingsPage from '@/app/workspace/settings/page';

// The SAP vendor creation settings say what is wrong with them where they are
// edited, not only when an approval fails (issue #365).

const setting = (overrides) => ({
  key: 'sapVendorCreate.companyCode',
  label: 'Company code',
  hint: 'SAP company_code new vendors are created under (e.g. SSDN).',
  type: 'text',
  default: '',
  required: true,
  maxLength: 4,
  value: '',
  problem: 'is required',
  ...overrides,
});

const renderPage = (settings) => renderWithPortal(<WorkspaceSettingsPage />, {
  plane: 'workspace',
  route: '/workspace/settings',
  api: {
    ...EMPTY_WORKSPACE_API,
    'GET /workspace/settings': {
      ...WORKSPACE_SETTINGS,
      groups: [{ key: 'sapVendorCreate', label: 'SAP vendor creation', caption: '', settings }],
    },
  },
});

describe('SAP vendor creation settings', () => {
  it('marks a required setting and says it is blank', async () => {
    renderPage([setting()]);

    expect(await screen.findByText('Company code is required')).toBeInTheDocument();
    expect(screen.getByText('required')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Company code' })).toHaveAttribute('maxLength', '4');
  });

  it('stops flagging the problem once the value is being edited', async () => {
    renderPage([setting()]);

    await userEvent.type(await screen.findByRole('textbox', { name: 'Company code' }), 'SSDN');
    expect(screen.queryByText('Company code is required')).not.toBeInTheDocument();
  });

  it('says nothing about a setting that is fine', async () => {
    renderPage([setting({ value: 'SSDN', problem: '' })]);

    expect(await screen.findByRole('textbox', { name: 'Company code' })).toHaveValue('SSDN');
    expect(screen.queryByText(/Company code is required/)).not.toBeInTheDocument();
  });
});
