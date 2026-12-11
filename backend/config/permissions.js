// The single registry of what each role may do. Routes declare a permission
// (see middleware/auth.js `requirePermission`); this file decides who holds it.
// Adding a role means editing exactly one map here — never a route file.

const { ROLES, ALL_ROLES, planeOf } = require('./roles');

const P = {
  // Own account
  SELF_READ: 'self:read',

  // Supplier's own onboarding record
  PROFILE_READ: 'profile:read',
  PROFILE_WRITE: 'profile:write',
  PROFILE_SUBMIT: 'profile:submit',

  // SAP's own master-data lists — regions, payment terms, payment methods —
  // that every form choosing one of those codes offers. Read by a supplier
  // registering and by staff adding or approving one (issue #368), so it is
  // its own permission rather than borrowed from either side.
  SAP_REFERENCE_READ: 'sap:reference:read',

  // Supplier directory (tenant side)
  VENDOR_READ: 'vendor:read',
  VENDOR_APPROVE: 'vendor:approve',
  VENDOR_INVITE: 'vendor:invite',
  VENDOR_CREATE: 'vendor:create',
  PERFORMANCE_READ: 'performance:read',

  // Sourcing
  RFQ_READ: 'rfq:read',
  RFQ_CREATE: 'rfq:create',
  RFQ_MANAGE: 'rfq:manage',
  RFQ_BID: 'rfq:bid',
  RFQ_EVALUATE: 'rfq:evaluate',
  RFQ_AWARD: 'rfq:award',

  // Purchase orders and shipping
  PO_READ: 'po:read',
  PO_CREATE: 'po:create',
  PO_MANAGE: 'po:manage',
  PO_ACKNOWLEDGE: 'po:acknowledge',
  // A supplier proposing a change to their own invoicing plan — never a write
  // to SAP on its own. PO_MANAGE (the buying organisation) is what approves
  // or rejects it and is the only permission that reaches SAP through this
  // family of routes; see controllers/po.controller.js's
  // proposeInvoicePlanChange for why the two are kept apart rather than
  // folded into PO_MANAGE.
  PO_INVOICE_PLAN_PROPOSE: 'po:invoice-plan:propose',
  ASN_READ: 'asn:read',
  ASN_CREATE: 'asn:create',
  // Approving or rejecting a supplier's shipment notice before it goes to
  // SAP (ASN design: the tenant admin approves, for every supplier).
  ASN_APPROVE: 'asn:approve',
  GRN_READ: 'grn:read',

  // Finance
  INVOICE_READ: 'invoice:read',
  INVOICE_APPROVE: 'invoice:approve',
  PAYMENT_READ: 'payment:read',
  PAYMENT_CREATE: 'payment:create',

  // Collaboration and content
  DOCUMENT_READ: 'document:read',
  DOCUMENT_WRITE: 'document:write',
  DOCUMENT_DELETE: 'document:delete',

  // Reporting
  REPORT_READ: 'report:read',
  REPORT_METRICS: 'report:metrics',
  DASHBOARD_READ: 'dashboard:read',
  SAPLOG_READ: 'saplog:read',

  // Tenant administration
  // The back office itself. Deliberately distinct from dashboard:read, which a
  // supplier holds for their own numbers: this one is whole-tenant.
  WORKSPACE_READ: 'workspace:read',
  USER_READ: 'user:read',
  USER_INVITE: 'user:invite',
  USER_MANAGE: 'user:manage',
  SETTINGS_READ: 'settings:read',
  SETTINGS_MANAGE: 'settings:manage',
  AUDIT_READ: 'audit:read',

  // Platform plane
  TENANT_READ: 'tenant:read',
  TENANT_MANAGE: 'tenant:manage',
  OPERATOR_MANAGE: 'operator:manage',
  PLATFORM_AUDIT_READ: 'platform:audit:read',
  PLATFORM_HEALTH_READ: 'platform:health:read',
  SAP_CONFIGURE: 'sap:configure',
};

// Grants that every authenticated principal holds, on any plane.
const COMMON = [P.SELF_READ];

// Read access shared by all three tenant-plane roles.
const TENANT_READ_ONLY = [
  P.VENDOR_READ,
  P.PERFORMANCE_READ,
  P.RFQ_READ,
  P.PO_READ,
  P.ASN_READ,
  P.GRN_READ,
  P.INVOICE_READ,
  P.PAYMENT_READ,
  P.DOCUMENT_READ,
  P.REPORT_READ,
  P.REPORT_METRICS,
  P.DASHBOARD_READ,
  P.SAPLOG_READ,
  P.WORKSPACE_READ,
  // Every tenant role reads the workspace's own configuration — branding and
  // feature flags decide what their screens render. Only client_admin writes it.
  P.SETTINGS_READ,
  P.SAP_REFERENCE_READ,
];

const BUYER = [
  ...TENANT_READ_ONLY,
  P.RFQ_CREATE,
  P.RFQ_MANAGE,
  P.RFQ_EVALUATE,
  P.RFQ_AWARD,
  P.PO_CREATE,
  P.PO_MANAGE,
  P.DOCUMENT_WRITE,
];

const FINANCE = [
  ...TENANT_READ_ONLY,
  P.INVOICE_APPROVE,
  P.PAYMENT_CREATE,
  P.DOCUMENT_WRITE,
];

// The tenant administrator is a superset of buyer + finance, plus the things
// only they may do: supplier approval and staff management.
const CLIENT_ADMIN = [
  ...new Set([
    ...BUYER,
    ...FINANCE,
    P.VENDOR_APPROVE,
    P.ASN_APPROVE,
    P.VENDOR_INVITE,
    P.VENDOR_CREATE,
    P.DOCUMENT_DELETE,
    P.USER_READ,
    P.USER_INVITE,
    P.USER_MANAGE,
    P.SETTINGS_MANAGE,
    P.AUDIT_READ,
  ]),
];

const VENDOR = [
  P.SAP_REFERENCE_READ,
  P.PROFILE_READ,
  P.PROFILE_WRITE,
  P.PROFILE_SUBMIT,
  P.PERFORMANCE_READ,
  P.RFQ_READ,
  P.RFQ_BID,
  P.PO_READ,
  P.PO_ACKNOWLEDGE,
  P.PO_INVOICE_PLAN_PROPOSE,
  P.ASN_READ,
  P.ASN_CREATE,
  P.GRN_READ,
  P.INVOICE_READ,
  P.PAYMENT_READ,
  P.DOCUMENT_READ,
  P.DOCUMENT_WRITE,
  P.REPORT_READ,
  P.DASHBOARD_READ,
  P.SAPLOG_READ,
];

// Platform roles get tenant *configuration* only. There is deliberately no
// overlap with the tenant business permissions above: an operator holding
// rfq:read would be a bug, and the route×role matrix test asserts it stays that
// way.
const SUPER_ADMIN = [
  P.TENANT_READ,
  P.TENANT_MANAGE,
  P.OPERATOR_MANAGE,
  P.PLATFORM_AUDIT_READ,
  P.PLATFORM_HEALTH_READ,
  P.SAP_CONFIGURE,
];

// Watches every tenant's SAP and can read the trail, but cannot create a
// tenant, change a plan, or make another operator.
const SAP_MANAGER = [
  P.TENANT_READ,
  P.PLATFORM_AUDIT_READ,
  P.PLATFORM_HEALTH_READ,
  P.SAP_CONFIGURE,
];

const ROLE_PERMISSIONS = {
  [ROLES.SUPER_ADMIN]: [...COMMON, ...SUPER_ADMIN],
  [ROLES.SAP_MANAGER]: [...COMMON, ...SAP_MANAGER],
  [ROLES.CLIENT_ADMIN]: [...COMMON, ...CLIENT_ADMIN],
  [ROLES.BUYER]: [...COMMON, ...BUYER],
  [ROLES.FINANCE]: [...COMMON, ...FINANCE],
  [ROLES.VENDOR]: [...COMMON, ...VENDOR],
};

const ALL_PERMISSIONS = Object.values(P);

const permissionsFor = (role) => ROLE_PERMISSIONS[role] || [];

const hasPermission = (role, permission) => permissionsFor(role).includes(permission);

// Every role that holds a permission — used by the matrix test and, later, by
// the nav registry.
const rolesWithPermission = (permission) =>
  ALL_ROLES.filter((role) => hasPermission(role, permission));

// The plane a permission belongs to, derived rather than declared: a permission
// no role holds is a typo, and this returns null for it.
const planeOfPermission = (permission) => {
  const holders = rolesWithPermission(permission);
  if (!holders.length) return null;
  const planes = new Set(holders.map(planeOf));
  return planes.has('platform') && planes.size > 1 ? 'mixed' : planes.values().next().value;
};

module.exports = {
  PERMISSIONS: P,
  ALL_PERMISSIONS,
  ROLE_PERMISSIONS,
  permissionsFor,
  hasPermission,
  rolesWithPermission,
  planeOfPermission,
};
