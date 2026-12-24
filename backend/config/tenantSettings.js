// The single registry of everything a tenant can configure about its own
// workspace. One entry per setting: where it is stored, what it means, what a
// valid value looks like, and — the field that keeps this honest — which code
// reads it.
//
// Nothing anywhere else may name a settings field. The workspace settings
// screen renders from this list, the PATCH endpoint validates against it, and
// consumers ask for a value by key through `settingValue()` so a default lives
// in exactly one place.
//
// `path` is a dot path on the Client document. Branding and feature flags sit
// on the fields the platform plane already edits (ADR-0023); everything else
// lives under `Client.settings`.

const TYPES = {
  boolean: {
    coerce: (value) => (typeof value === 'string' ? value === 'true' : Boolean(value)),
    check: (value) => (typeof value === 'boolean' ? '' : 'must be true or false'),
  },
  number: {
    coerce: (value) => Number(value),
    check: (value) =>
      (Number.isFinite(value) && value >= 0 ? '' : 'must be a number of zero or more'),
  },
  text: {
    coerce: (value) => String(value ?? '').trim(),
    check: (value) => (value.length <= 200 ? '' : 'must be 200 characters or fewer'),
  },
  url: {
    coerce: (value) => String(value ?? '').trim(),
    check: (value) =>
      (!value || /^https?:\/\/\S+$/i.test(value) ? '' : 'must be an http(s) URL, or empty'),
  },
  // Validated by asking Intl, not by a pattern: the list of IANA zones is the
  // runtime's, and a zone that merely looks well-formed still throws at the
  // point of use. A rejected save is a field error; a stored zone the runtime
  // later stops knowing is handled where it is read (utils/usage.js).
  timezone: {
    coerce: (value) => String(value ?? '').trim(),
    check: (value) => {
      if (!value) return 'must be an IANA timezone like Asia/Kolkata';
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: value });
        return '';
      } catch {
        return 'must be an IANA timezone like Asia/Kolkata';
      }
    },
  },
  color: {
    coerce: (value) => String(value ?? '').trim(),
    check: (value) =>
      (!value || /^#[0-9a-f]{6}$/i.test(value) ? '' : 'must be a hex colour like #2f6f4e, or empty'),
  },
};

const GROUPS = [
  { key: 'branding', label: 'Branding', caption: 'What suppliers see when they sign in to this workspace.' },
  { key: 'features', label: 'Features', caption: 'Modules this workspace offers. Turning one off closes its API, not just its screen.' },
  { key: 'shipments', label: 'Shipments', caption: 'How suppliers\' shipment notices reach SAP.' },
  { key: 'thresholds', label: 'Thresholds', caption: 'The numbers the workspace overview measures against.' },
  { key: 'notifications', label: 'Notifications', caption: 'Which decisions send the supplier an email.' },
  {
    key: 'localization',
    label: 'Localization',
    caption: 'The calendar this workspace is measured on. A monthly quota rolls over at midnight in this zone, never the server\'s.',
  },
  {
    key: 'retention',
    label: 'Data retention',
    caption: 'How long this workspace keeps its operational logs before they are deleted. The audit trail is a compliance record and is never purged.',
  },
  {
    key: 'sourcing',
    label: 'Sourcing',
    caption: 'The organisational scope this workspace raises requests for quotation under, and which an awarded purchase order inherits. Empty means a buyer states it per RFQ — never that a value is assumed (issue #125). These are SAP\'s own EKORG/BUKRS/EKGRP; get them from whoever administers it.',
  },
  {
    key: 'purchasingTerms',
    label: 'Default purchasing terms',
    caption: 'The terms a new supplier is created in SAP with. They are this workspace\'s to decide, not the supplier\'s: the approver sees them pre-filled from here and can change them for one supplier. Payment terms and method are SAP codes (e.g. 0001, T); the approve dialog offers SAP\'s own lists.',
  },
  {
    key: 'sapVendorCreate',
    label: 'SAP vendor creation',
    caption: 'System-controlled values SAP expects on every vendor master record — set once here, never asked of a supplier. These must match the target SAP system\'s own customizing (account group, company code, purchasing organization and so on); get them from whoever administers it.',
  },
];

const SETTINGS = [
  {
    key: 'branding.logo',
    // A flat scalar column (brandingLogo), not a nested subdocument — Client's
    // Mongoose `branding: {logo, primaryColor}` subdocument became two plain
    // columns in the Prisma schema (see prisma/schema.prisma).
    path: 'brandingLogo',
    group: 'branding',
    type: 'url',
    default: '',
    label: 'Logo URL',
    hint: 'Stored, but not currently displayed: every screen shows the UVIRA mark.',
    readBy: 'nothing at present (the shell and sign-in show the UVIRA mark for every tenant)',
  },
  {
    key: 'branding.primaryColor',
    path: 'brandingColor',
    group: 'branding',
    type: 'color',
    default: '',
    label: 'Accent colour',
    hint: 'A hex colour. Empty keeps the console default.',
    readBy: 'supplier portal theme',
  },
  {
    key: 'features.supplierSelfRegistration',
    path: 'featureFlags.supplierSelfRegistration',
    group: 'features',
    type: 'boolean',
    default: true,
    label: 'Supplier self-registration',
    hint: 'When off, suppliers can only join by invitation or by being created from the directory.',
    readBy: 'POST /api/auth/register, POST /api/vendors/profile',
  },
  // Shipment notices and PO acknowledgement are on hold (the manager's
  // decision, Dec 2026), so both are off unless turned on for a workspace.
  // `platformOnly`: the hold is ours to lift, not the workspace's — only a
  // platform operator changes them (PUT /api/platform/tenants/:clientId,
  // `featureFlags`). The workspace settings screen neither shows nor accepts
  // them.
  // Off closes the endpoints that create or change something and stops the
  // SAP writes; what already exists stays readable, and a shipment SAP has
  // not been told about yet waits (jobs/handlers/createInboundDelivery.js).
  {
    key: 'features.asn',
    path: 'featureFlags.asn',
    group: 'features',
    type: 'boolean',
    default: false,
    platformOnly: true,
    label: 'Shipment notices (ASN)',
    hint: 'When off, suppliers cannot send, change or cancel an ASN and admins cannot approve or reject one; existing ASNs stay visible, read-only, and nothing new is sent to SAP. Set by the platform operator.',
    readBy: 'set by PUT /api/platform/tenants/:clientId; read by routes/asn.routes.js, routes/asnDraft.routes.js, routes/po.routes.js (POST /:id/asn, cancel), jobs/handlers/createInboundDelivery.js, GET /api/auth/me',
  },
  {
    key: 'features.poAcknowledgement',
    path: 'featureFlags.poAcknowledgement',
    group: 'features',
    type: 'boolean',
    default: false,
    platformOnly: true,
    label: 'PO acknowledgement',
    hint: 'When off, suppliers cannot acknowledge an order and a first shipment no longer acknowledges it, in the portal or in SAP. Set by the platform operator.',
    readBy: 'set by PUT /api/platform/tenants/:clientId; read by PUT /api/pos/:id/acknowledge, controllers/po.controller.js (createAsn, updateAsn), GET /api/auth/me',
  },
  {
    key: 'shipments.asnApprovalRequired',
    path: 'settings.shipments.asnApprovalRequired',
    group: 'shipments',
    type: 'boolean',
    // On: the user's decision was that every supplier's ASN is approved.
    default: true,
    label: 'Approve shipment notices',
    hint: 'When on, a supplier\'s ASN waits for a workspace admin before its inbound delivery is created in SAP.',
    readBy: 'POST /api/asns, POST /api/pos/:id/asn, POST /api/asn-drafts/:pk/submit',
  },
  {
    key: 'thresholds.invoiceReviewAmount',
    path: 'settings.thresholds.invoiceReviewAmount',
    group: 'thresholds',
    type: 'number',
    default: 500000,
    label: 'Invoice review amount',
    hint: 'Invoices at or above this value are counted as needing a human look.',
    readBy: 'workspace overview',
  },
  {
    key: 'thresholds.supplierApprovalSlaHours',
    path: 'settings.thresholds.supplierApprovalSlaHours',
    group: 'thresholds',
    type: 'number',
    default: 48,
    label: 'Supplier approval SLA (hours)',
    hint: 'A submitted supplier older than this is counted as overdue.',
    readBy: 'workspace overview',
  },
  // Issue #289. utils/usage.js computed the start of the month from the
  // server's own clock, so the same workspace's monthly RFQ quota rolled over
  // at midnight wherever the process happened to run — on a UTC host, 05:30
  // IST, and RFQs raised in the first five and a half hours of the 1st
  // counted against the month that had just ended.
  {
    key: 'localization.timezone',
    path: 'settings.localization.timezone',
    group: 'localization',
    type: 'timezone',
    default: 'Asia/Kolkata',
    label: 'Workspace timezone',
    hint: 'An IANA zone like Asia/Kolkata. The calendar the workspace\'s monthly quotas roll over on.',
    readBy: 'utils/usage.js (startOfMonth, the RFQs-this-month count)',
  },
  {
    key: 'notifications.supplierDecisionEmail',
    path: 'settings.notifications.supplierDecisionEmail',
    group: 'notifications',
    type: 'boolean',
    default: true,
    label: 'Email suppliers on approval or rejection',
    hint: 'The rejection reason is included, so the supplier knows what to fix.',
    readBy: 'vendor approve / reject',
  },

  // --- Default purchasing terms (issue #368) ---------------------------------
  // What VENDOR_CR's payment and shipping fields are filled from. These used
  // to be asked of the supplier on its own registration form — including the
  // two invoice controls, which a supplier could simply switch off on its own
  // vendor master. They are the buyer's: approval pre-fills them from here,
  // the approver may change them per supplier, and the supplier's API no
  // longer accepts them. Not `required` here: a blank default only means the
  // approver chooses, and approval refuses a blank term on a real SAP.
  {
    key: 'purchasingTerms.paymentTerms',
    path: 'settings.purchasingTerms.paymentTerms',
    group: 'purchasingTerms',
    type: 'text',
    maxLength: 4, // ZTERM
    default: '',
    label: 'Payment terms',
    hint: 'SAP payment terms key (e.g. 0001). Empty means the approver picks one for each supplier.',
    readBy: 'controllers/vendor.controller.js approvalPlan → VENDOR_CR company_code_data/purchasing_data.payment_terms',
  },
  {
    key: 'purchasingTerms.paymentMethod',
    path: 'settings.purchasingTerms.paymentMethod',
    group: 'purchasingTerms',
    type: 'text',
    maxLength: 10, // ZWELS: a list of one-character methods
    default: '',
    label: 'Payment method',
    hint: 'SAP payment method (e.g. T for bank transfer).',
    readBy: 'controllers/vendor.controller.js approvalPlan → VENDOR_CR company_code_data.payment_method',
  },
  {
    key: 'purchasingTerms.currency',
    path: 'settings.purchasingTerms.currency',
    group: 'purchasingTerms',
    type: 'text',
    maxLength: 5, // WAERS
    default: 'INR',
    label: 'Order currency',
    hint: 'ISO currency purchase orders to new suppliers are raised in.',
    readBy: 'controllers/vendor.controller.js approvalPlan → VENDOR_CR purchasing_data.currency',
  },
  {
    key: 'purchasingTerms.incoterms1',
    path: 'settings.purchasingTerms.incoterms1',
    group: 'purchasingTerms',
    type: 'text',
    maxLength: 3, // INCO1
    default: '',
    label: 'Incoterms',
    hint: 'Shipping terms (e.g. FOB, EXW, DAP).',
    readBy: 'controllers/vendor.controller.js approvalPlan → VENDOR_CR purchasing_data.incoterms_1',
  },
  {
    key: 'purchasingTerms.incoterms2',
    path: 'settings.purchasingTerms.incoterms2',
    group: 'purchasingTerms',
    type: 'text',
    // The width the registration form used to allow, and SAP accepted.
    maxLength: 35,
    default: '',
    label: 'Incoterms location',
    hint: 'The named place (e.g. Pune plant). SAP requires it once Incoterms is set.',
    readBy: 'controllers/vendor.controller.js approvalPlan → VENDOR_CR purchasing_data.incoterms_2',
  },
  {
    key: 'purchasingTerms.doubleInvoiceCheck',
    path: 'settings.purchasingTerms.doubleInvoiceCheck',
    group: 'purchasingTerms',
    type: 'boolean',
    // On: a buyer control is on unless the buyer turns it off.
    default: true,
    label: 'Check for duplicate invoices',
    hint: 'SAP flags an invoice whose reference and amount match one already posted for the supplier.',
    readBy: 'controllers/vendor.controller.js approvalPlan → VENDOR_CR company_code_data.check_double_invoice',
  },
  {
    key: 'purchasingTerms.grBasedInvoiceVerification',
    path: 'settings.purchasingTerms.grBasedInvoiceVerification',
    group: 'purchasingTerms',
    type: 'boolean',
    default: true,
    label: 'Goods-receipt-based invoice verification',
    hint: 'An invoice is matched against what was received, not only what was ordered.',
    readBy: 'controllers/vendor.controller.js approvalPlan → VENDOR_CR purchasing_data.gr_based_invoice_verification',
  },

  // --- SAP vendor creation (VENDOR_CR) — system-controlled, Phase 7 ---------
  // These are NOT vendor-entered form fields. They are set once per tenant by
  // an admin and read by sap/mappings/vendor-create.map.js when building the
  // VENDOR_CR payload. The field names are CONFIRMED against the live
  // endpoint's contract — see that mapping file's header comment. The *values*
  // are per-system and still come from whoever configures the tenant.
  //
  // Every one is `required`: SAP refuses a VENDOR_CR with any of them blank,
  // with a bare "Vendor Creation Failed" that names no field, so approval
  // checks them first (issue #365). `maxLength` is the width of the SAP field
  // each one lands in (KTOKK, BRSCH, SPRAS, BUKRS, AKONT, FDGRV, EKORG,
  // KALSK): a longer value is never a code SAP holds, only a typo or a pasted
  // field name, and it is refused on save.
  {
    key: 'sapVendorCreate.accountGroup',
    path: 'settings.sapVendorCreate.accountGroup',
    required: true,
    maxLength: 4,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Supplier account group',
    hint: 'SAP account_group for new vendors (e.g. SSDN).',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.industry',
    path: 'settings.sapVendorCreate.industry',
    required: true,
    maxLength: 4,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Industry key',
    hint: 'SAP industry code for new vendors (e.g. ZENT).',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.language',
    path: 'settings.sapVendorCreate.language',
    required: true,
    // SPRAS is one character inside SAP; the two-letter ISO form (EN) is
    // what an external interface often takes instead.
    maxLength: 2,
    group: 'sapVendorCreate',
    type: 'text',
    default: 'E',
    label: 'Language key',
    hint: 'SAP language key on the vendor\'s general data (e.g. E for English).',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.companyCode',
    path: 'settings.sapVendorCreate.companyCode',
    required: true,
    maxLength: 4,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Company code',
    hint: 'SAP company_code new vendors are created under (e.g. SSDN).',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.reconciliationAccount',
    path: 'settings.sapVendorCreate.reconciliationAccount',
    required: true,
    maxLength: 10,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Reconciliation account',
    hint: 'GL reconciliation account for the vendor\'s company code data (e.g. 0000040000).',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.planningGroup',
    path: 'settings.sapVendorCreate.planningGroup',
    required: true,
    maxLength: 10,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Planning group',
    hint: 'Cash management planning group. Unverified — confirm with SAP/ABAP.',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.accountStatement',
    path: 'settings.sapVendorCreate.accountStatement',
    required: true,
    // The SAP field behind this is unconfirmed (see the hint): the
    // account-statement indicator XAUSZ is 1 character, the sort key ZUAWA 3.
    // The wider of the two, so the check never refuses a value SAP takes.
    maxLength: 3,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Account statement group',
    hint: 'Sort key / account statement grouping. Field name is a guess — unverified.',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.purchasingOrganization',
    path: 'settings.sapVendorCreate.purchasingOrganization',
    required: true,
    maxLength: 4,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Purchasing organization',
    hint: 'SAP purchasing_organization for the vendor\'s purchasing view. Unverified — confirm with SAP/ABAP.',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },
  {
    key: 'sapVendorCreate.schemaGroupVendor',
    path: 'settings.sapVendorCreate.schemaGroupVendor',
    required: true,
    maxLength: 2,
    group: 'sapVendorCreate',
    type: 'text',
    default: '',
    label: 'Schema group (vendor)',
    hint: 'Pricing/calculation schema group for the vendor. Unverified — confirm with SAP/ABAP.',
    readBy: 'sap/mappings/vendor-create.map.js via s4odata.driver.js vendorCreate',
  },

  // --- Retention (issue #128) ----------------------------------------------
  {
    key: 'retention.sapLogDays',
    path: 'settings.retention.sapLogDays',
    group: 'retention',
    type: 'number',
    min: 7,
    max: 3650,
    default: 90,
    label: 'SAP log retention (days)',
    hint: 'SAP communication log rows older than this are deleted daily. They hold request and response payloads, so keep this as short as support needs. 7 to 3650.',
    readBy: 'jobs/retention.js (purgeSapLogs)',
  },
  {
    key: 'retention.finishedJobDays',
    path: 'settings.retention.finishedJobDays',
    group: 'retention',
    type: 'number',
    min: 1,
    max: 365,
    default: 14,
    label: 'Finished job retention (days)',
    hint: 'Completed, failed and abandoned background SAP jobs older than this are deleted daily. Jobs still waiting or running are never deleted. 1 to 365.',
    readBy: 'jobs/retention.js (purgeFinishedJobs)',
  },
  // Issue #125. RFQ.purchasingOrg and RFQ.companyCode used to default to
  // '1000' in the schema -- SAP's IDES demo value, and not this project's
  // sandbox, which uses SSDN. So every RFQ in a supplier's list read
  // "Org: 1000" whether or not anyone had chosen it, and because an award
  // carries the RFQ's scope onto the purchase order it creates, the default
  // the PO refuses to invent for itself (issue #62) arrived via the RFQ
  // anyway.
  //
  // The tenant is the natural owner of the answer -- one real purchasing
  // organisation per workspace, stated once -- rather than a literal repeated
  // per document. Empty by default, deliberately: an unset value means a
  // buyer states it on the RFQ, and an RFQ with neither reads as '--'. That is
  // the honest outcome, and the one thing the old default could never give.
  {
    key: 'sourcing.purchasingOrg',
    path: 'settings.sourcing.purchasingOrg',
    group: 'sourcing',
    type: 'text',
    default: '',
    label: 'Purchasing organization',
    hint: 'SAP EKORG this workspace sources under (e.g. SSDN). Empty means each RFQ states its own.',
    readBy: 'POST /api/rfqs (controllers/rfq.controller.js createRFQ)',
  },
  {
    key: 'sourcing.companyCode',
    path: 'settings.sourcing.companyCode',
    group: 'sourcing',
    type: 'text',
    default: '',
    label: 'Company code',
    hint: 'SAP BUKRS an RFQ is raised under (e.g. SSDN). Empty means each RFQ states its own.',
    readBy: 'POST /api/rfqs (controllers/rfq.controller.js createRFQ)',
  },
  {
    key: 'sourcing.purchasingGroup',
    path: 'settings.sourcing.purchasingGroup',
    group: 'sourcing',
    type: 'text',
    default: '',
    label: 'Purchasing group',
    hint: 'SAP EKGRP. Empty means each RFQ states its own, or leaves it unset.',
    readBy: 'POST /api/rfqs (controllers/rfq.controller.js createRFQ)',
  },
];

// A setting may narrow its type further: a retention of 0 days would be "delete
// everything", which is not a policy.
const rangeProblem = (setting, value) => {
  if (setting.min !== undefined && value < setting.min) return `must be at least ${setting.min}`;
  if (setting.max !== undefined && value > setting.max) return `must be at most ${setting.max}`;
  if (setting.maxLength !== undefined && String(value).length > setting.maxLength) {
    return `must be ${setting.maxLength} character${setting.maxLength === 1 ? '' : 's'} or fewer`;
  }
  return '';
};

const BY_KEY = new Map(SETTINGS.map((setting) => [setting.key, setting]));

const readPath = (doc, path) =>
  path.split('.').reduce((node, part) => (node == null ? undefined : node[part]), doc);

const writePath = (doc, path, value) => {
  const parts = path.split('.');
  const last = parts.pop();
  const parent = parts.reduce((node, part) => {
    if (node[part] == null || typeof node[part] !== 'object') node[part] = {};
    return node[part];
  }, doc);
  parent[last] = value;
};

/**
 * The effective value of one setting for a tenant — the stored value, or the
 * registry's default. Every consumer goes through here, so "what happens when
 * it was never set" is answered once.
 */
const settingValue = (client, key) => {
  const setting = BY_KEY.get(key);
  if (!setting) throw new Error(`Unknown tenant setting "${key}" — add it to config/tenantSettings.js`);
  const stored = client ? readPath(client, setting.path) : undefined;
  return stored === undefined || stored === null || stored === '' ? setting.default : stored;
};

// What is wrong with a setting's stored value, or ''. A blank required setting
// may be saved — an admin clearing a wrong value is a step towards fixing it —
// so this is asked of the value in place, not only at save. It also catches a
// value saved before its `maxLength` existed.
const currentProblem = (client, setting) => {
  const value = settingValue(client, setting.key);
  if (setting.required && (value === undefined || value === null || String(value).trim() === '')) return 'is required';
  return rangeProblem(setting, value);
};

/**
 * `{ key: problem }` for every setting in a group whose value would not work,
 * empty when the group is complete. What approval checks before it sends
 * VENDOR_CR (issue #365).
 */
const groupProblems = (client, groupKey) => Object.fromEntries(
  SETTINGS.filter((setting) => setting.group === groupKey)
    .map((setting) => [setting.key, currentProblem(client, setting)])
    .filter(([, problem]) => problem),
);

// The whole settings surface for a tenant, grouped the way the screen renders
// it. The screen has no field list of its own.
const describeSettings = (client) =>
  GROUPS.map((group) => ({
    ...group,
    // A platform-only setting is not the workspace's to see or change.
    settings: SETTINGS.filter((setting) => setting.group === group.key && !setting.platformOnly).map((setting) => ({
      key: setting.key,
      label: setting.label,
      hint: setting.hint,
      type: setting.type,
      default: setting.default,
      ...(setting.required && { required: true }),
      ...(setting.maxLength !== undefined && { maxLength: setting.maxLength }),
      value: settingValue(client, setting.key),
      problem: currentProblem(client, setting),
    })),
  }));

/**
 * Applies a `{ key: value }` patch to a Client document. Returns the keys that
 * actually changed, so the audit entry records a change rather than a save.
 * Throws on an unknown key or an invalid value — a settings write is small
 * enough to reject whole rather than half-apply.
 */
//
// `platform`: the caller is the platform plane, which alone may change a
// `platformOnly` setting. The workspace's own PATCH never passes it.
const applySettings = (client, patch = {}, { platform = false } = {}) => {
  const errors = {};
  const staged = [];

  for (const [key, raw] of Object.entries(patch)) {
    const setting = BY_KEY.get(key);
    if (!setting) {
      errors[key] = 'is not a setting of this workspace';
      continue;
    }
    // Keyed by the registry's own name, not the request's: the two are equal
    // here, but only one of them came from the caller.
    if (setting.platformOnly && !platform) {
      errors[setting.key] = 'is set by the platform operator, not by the workspace';
      continue;
    }
    const type = TYPES[setting.type];
    const value = type.coerce(raw);
    const problem = type.check(value) || rangeProblem(setting, value);
    if (problem) {
      errors[key] = problem;
      continue;
    }
    staged.push({ setting, value });
  }

  if (Object.keys(errors).length) {
    const error = new Error('Invalid settings');
    error.fields = errors;
    throw error;
  }

  // Applies each change to the in-memory `client` object (plain object
  // mutation — no Mongoose markModified() needed here, since the caller
  // persists explicitly afterwards; see workspace.controller.js's
  // updateSettings, which turns the top-level segments named by `changed`'s
  // paths into a Prisma `update` payload).
  const changed = [];
  for (const { setting, value } of staged) {
    if (settingValue(client, setting.key) === value) continue;
    writePath(client, setting.path, value);
    changed.push(setting.key);
  }

  return changed;
};

// The distinct top-level Client columns a set of changed setting keys
// touched — e.g. ['thresholds.invoiceReviewAmount'] -> ['settings']. What
// workspace.controller.js's updateSettings uses to build the Prisma `data`
// payload after applySettings has mutated the in-memory client object.
const topLevelFieldsFor = (changedKeys) => [
  ...new Set(changedKeys.map((key) => BY_KEY.get(key).path.split('.')[0])),
];

module.exports = {
  SETTING_GROUPS: GROUPS,
  SETTING_DEFINITIONS: SETTINGS,
  SETTING_KEYS: SETTINGS.map((setting) => setting.key),
  settingValue,
  groupProblems,
  describeSettings,
  applySettings,
  topLevelFieldsFor,
};
