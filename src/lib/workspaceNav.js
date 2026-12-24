// The tenant back office's navigation registry — the only place its sections
// are listed. Each entry names the permission that reveals it; the layout
// filters against the permissions the API reports for the signed-in account, so
// a buyer simply does not see Settings rather than seeing it and getting a 403.
//
// Same contract as platformNav.js, different plane. Permission strings mirror
// backend/config/permissions.js: a nav item is a static fact about a screen,
// and who holds the permission is the part that comes from the server.

export const WORKSPACE_ROOT = '/workspace';

export const WORKSPACE_NAV = [
  {
    href: '/workspace',
    label: 'Overview',
    description: 'What needs a decision today',
    permission: 'workspace:read',
    exact: true,
  },
  {
    href: '/workspace/suppliers',
    label: 'Suppliers',
    description: 'The directory, and the approval queue',
    permission: 'vendor:read',
  },
  {
    href: '/workspace/rfqs',
    label: 'RFQs',
    description: 'Every request for quotation, across every supplier',
    permission: 'rfq:read',
  },
  {
    href: '/workspace/purchase-orders',
    label: 'Purchase orders',
    description: 'Every order this workspace has raised, and their invoicing plans',
    permission: 'po:read',
  },
  {
    // Finding 4.1. The buying organisation holds asn:read already — the
    // endpoint simply refused them, so there was nothing to navigate to.
    // Sits between orders and invoices because that is where a shipment sits
    // in the flow: ordered, dispatched, received, invoiced.
    href: '/workspace/shipments',
    label: 'Shipments',
    description: 'What suppliers have dispatched, and when it is due',
    permission: 'asn:read',
  },
  {
    href: '/workspace/invoices',
    label: 'Invoices',
    description: 'Every invoice submitted, across every supplier',
    permission: 'invoice:read',
  },
  {
    href: '/workspace/payments',
    label: 'Payments',
    description: 'Settlements and TDS deducted, across every supplier',
    permission: 'payment:read',
  },
  {
    href: '/workspace/audit',
    label: 'Audit',
    description: 'Everything that happened in this workspace',
    permission: 'audit:read',
  },
  // `group: 'admin'` entries configure the workspace rather than work in it;
  // the shell puts them at the foot of the sidebar.
  {
    href: '/workspace/users',
    label: 'Users',
    description: 'Buyers, finance and administrators',
    permission: 'user:read',
    group: 'admin',
  },
  {
    href: '/workspace/settings',
    label: 'Settings',
    description: 'Branding, features, thresholds and notifications',
    permission: 'settings:manage',
    group: 'admin',
  },
];

// Permission strings are shared vocabulary across planes on purpose —
// `po:read`/`rfq:read`/`invoice:read`/`payment:read` mean "may read this kind
// of data" whether that is a supplier's own single-vendor view or a tenant
// staff member's tenant-wide one (backend/config/permissions.js). A supplier
// holds several of these for their own portal, so filtering on the permission
// string alone would show them workspace tabs their account was never meant
// to reach. `plane` is the second, non-bypassable check: it comes from the
// server-verified JWT (`session.auth.plane` in workspace-session.js), not
// anything a client could spoof, and nothing renders unless it is exactly
// `'tenant'` — fail closed rather than trust the permission list alone.
// `features` is useWorkspaceFeatures(): with shipment notices on hold
// (ADR-0052) Shipments leaves the nav, as the supplier's ASN tab does.
export const navFor = (permissions = [], plane, features) => (plane !== 'tenant' ? [] : WORKSPACE_NAV.filter((item) => (
  permissions.includes(item.permission) && !(features && !features.asn && item.href === '/workspace/shipments'))));

export const isActive = (item, pathname) =>
  (item.exact ? pathname === item.href : pathname.startsWith(item.href));
