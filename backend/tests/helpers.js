const request = require('supertest');
const { prisma, rawPrisma } = require('../db/prisma');
const { hashPassword } = require('../db/credentials');
const { runWithTenant, withoutTenantScope } = require('../utils/tenantContext');
const { signToken } = require('../utils/authToken');
const { encrypt } = require('../utils/secretBox');
const totp = require('../utils/totp');
const { ROLES } = require('../config/roles');
const mailer = require('../utils/mailer');
const { drainBackground } = require('../utils/background');
const { gstinCheckCharacter } = require('../utils/gstin');
const { applySettings } = require('../config/tenantSettings');

// A valid GSTIN from its first fourteen characters, for a test that builds
// distinct ones in a loop: every write refuses a wrong check character
// (utils/gstin.js), so one cannot simply be made up.
const gstinFor = (first14) => `${first14}${gstinCheckCharacter(first14)}`;

const baseVendor = {
  vendorId: 'vendor_test_001',
  password: 'Secret12345',
  companyName: 'Acme Industries Pvt Ltd',
  gstin: '27AABCB1234F3Z6',
  pan: 'AABCB1234F',
  email: 'acme@example.com',
  phone: '9876543210',
  address: '12 MG Road',
  city: 'Pune',
  state: 'Maharashtra',
  postalCode: '411001',
  bankName: 'HDFC Bank',
  accountNumber: '123456789012',
  ifscCode: 'HDFC0000060',
  accountName: 'Acme Industries Pvt Ltd',
  bankBranch: 'Pune Main'
};

// Every test needs at least one tenant to exist: registration resolves the
// workspace by slug before it will create anything.
const seedClient = async ({ clientId = 'CLT-0001', slug = 'legacy', companyName = 'Legacy' } = {}) =>
  withoutTenantScope(async () => {
    const existing = await rawPrisma.client.findFirst({ where: { clientId } });
    if (existing) return existing;
    // Shipment notices and PO acknowledgement default to off (on hold — see
    // config/tenantSettings.js); the suites that exercise them need them on.
    // tests/asn-po-ack-switched-off.test.js is the suite about them being off.
    return rawPrisma.client.create({
      data: { clientId, slug, companyName, status: 'Active', featureFlags: { asn: true, poAcknowledgement: true } },
    });
  });

// Registration leaves a supplier in Draft, and the transacting modules stay shut
// until they submit (middleware/requireOnboarded.js). A suite testing what
// happens *after* onboarding says so with `onboarded: true` rather than walking
// the registration form again; a suite testing the gate itself leaves it off.
const onboardVendor = (vendorId, { clientId = 'CLT-0001', status = 'Approved' } = {}) =>
  runWithTenant(clientId, () => prisma.vendor.updateMany({ where: { vendorId }, data: { status } }));

// The emailed confirmation token for an address, once the (background) mail has
// been sent. Registration answers before it does its work, so wait for it.
const confirmationTokenFor = async (email) => {
  await drainBackground();
  const mail = mailer.sentMails().reverse().find((sent) => sent.to === email.toLowerCase() && sent.template === 'registrationConfirm');
  const match = mail && /token=([a-f0-9]+)/i.exec(mail.text);
  if (!match) throw new Error(`No registration confirmation was emailed to ${email}`);
  return match[1];
};

// Registers a vendor through the real API — registration, the emailed link,
// confirmation, sign-in — and returns { token, vendor }. Registering only
// produces a pending account (finding 1.4), so a helper that skipped the
// confirmation would hand tests an account the API will not let sign in.
// `clientSlug` picks the workspace (see utils/resolveClient.js).
const registerVendor = async (app, overrides = {}, { clientSlug = 'legacy', onboarded = false } = {}) => {
  const clientId = overrides.clientId || 'CLT-0001';
  await seedClient({ slug: clientSlug, clientId });
  const payload = { ...baseVendor, ...overrides };
  delete payload.clientId;
  // A test naming its own GSTIN gets the PAN inside it: the API derives the
  // PAN and refuses one that disagrees (issue #367), and baseVendor's belongs
  // to baseVendor's GSTIN.
  if (overrides.gstin && !('pan' in overrides)) delete payload.pan;
  const registered = await request(app)
    .post('/api/auth/register')
    .set('x-client-slug', clientSlug)
    .send(payload);
  if (registered.status !== 202) {
    throw new Error(`Test vendor registration failed: ${JSON.stringify(registered.body)}`);
  }

  const token = await confirmationTokenFor(payload.email);
  const confirmed = await request(app)
    .post('/api/auth/confirm-email')
    .set('x-client-slug', clientSlug)
    .send({ token, password: payload.password });
  if (confirmed.status !== 200) {
    throw new Error(`Test vendor confirmation failed: ${JSON.stringify(confirmed.body)}`);
  }

  const login = await request(app)
    .post('/api/auth/login')
    .set('x-client-slug', clientSlug)
    .send({ vendorIdOrEmail: payload.email, password: payload.password });
  if (login.status !== 200) {
    throw new Error(`Test vendor sign-in failed: ${JSON.stringify(login.body)}`);
  }

  // Set-up mail is not the test's business: suites that count what was sent
  // after registering a supplier would otherwise see the confirmation.
  mailer.removeMailsWhere((sent) => sent.to === payload.email.toLowerCase() && sent.template === 'registrationConfirm');

  if (onboarded) {
    await onboardVendor(login.body.vendor.vendorId, { clientId });
  }
  return { token: login.body.token, vendor: login.body.vendor, payload };
};

// What VENDOR_CR needs that sign-up never asks for: registerSchema collects
// identity, address and bank details only, and the registration form supplies
// the rest before submitting. submitRegistration refuses an incomplete
// profile (SAP answers a bare "Vendor Creation Failed" otherwise), so a test
// that needs a *submitted* vendor fills these first — through the real API,
// which is the only thing that makes the refusal meaningful.
//
// The purchasing terms are not here: they are the buyer's, set at approval
// from the workspace's defaults (issue #368) — see PURCHASING_TERM_DEFAULTS.
const VENDOR_CREATE_FIELDS = {
  tradeName: 'Acme',
  region: '13',
  country: 'IN',
};

// A workspace's default purchasing terms, as a tenant that has set them up
// holds them. For suites where approving on a real SAP is the precondition.
const PURCHASING_TERM_DEFAULTS = {
  'purchasingTerms.paymentTerms': '0001',
  'purchasingTerms.paymentMethod': 'T',
  'purchasingTerms.currency': 'INR',
  'purchasingTerms.incoterms1': 'FOB',
  // SAP wants Incoterms part 2 once part 1 is set.
  'purchasingTerms.incoterms2': 'Pune',
};

const completeProfile = async (app, token, overrides = {}) => {
  const res = await request(app)
    .put('/api/vendors/profile')
    .set('Authorization', `Bearer ${token}`)
    .send({ ...VENDOR_CREATE_FIELDS, ...overrides });
  if (res.status !== 200) {
    throw new Error(`completeProfile failed: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

const signTokenFor = (account) => signToken(account);

// Tenant staff live in the User table (ADR-0007) and are created by
// invitation or provisioning, never by the public register endpoint — so tests
// create them directly, the same way the invite-accept flow does. Password
// hashing was an implicit Mongoose pre-save hook; it is explicit here.
const createTenantUser = async ({ role = ROLES.CLIENT_ADMIN, clientId = 'CLT-0001', password = 'secret123', ...rest } = {}) => {
  await seedClient({ clientId, slug: clientId === 'CLT-0001' ? 'legacy' : clientId.toLowerCase() });
  const { password: hashed, passwordChangedAt } = await hashPassword(password);
  const user = await runWithTenant(clientId, () => prisma.user.create({
    data: {
      email: `${role}@example.com`,
      name: `Test ${role}`,
      role,
      status: 'Active',
      password: hashed,
      passwordChangedAt,
      ...rest,
    },
  }));
  return { token: signTokenFor(user), user };
};

const createAdminUser = (overrides = {}) => createTenantUser({ role: ROLES.CLIENT_ADMIN, ...overrides });

const createPlatformUser = async ({ role = ROLES.SUPER_ADMIN, password = 'secret123', ...rest } = {}) => {
  const { password: hashed, passwordChangedAt } = await hashPassword(password);
  const operator = await rawPrisma.platformUser.create({
    data: {
      email: `${role}@platform.example.com`,
      name: `Test ${role}`,
      role,
      status: 'Active',
      password: hashed,
      passwordChangedAt,
      ...rest,
    },
  });
  return { token: signTokenFor(operator), operator };
};

// An operator who has already enrolled and cleared MFA — the only kind of
// session the console proper accepts (ADR-0016). `secret` is returned so a test
// can generate a valid code for itself.
const createOperatorSession = async ({ role = ROLES.SUPER_ADMIN, ...rest } = {}) => {
  const secret = totp.generateSecret();
  const { operator } = await createPlatformUser({
    role,
    mfaEnabled: true,
    mfaSecret: encrypt(secret),
    mfaEnrolledAt: new Date(),
    ...rest,
  });

  return { token: signToken(operator, { mfa: true }), operator, secret };
};

// Test code that touches models directly is subject to the same rule as
// application code: bind a tenant, or the query throws.
const asTenant = (fn, clientId = 'CLT-0001') => runWithTenant(clientId, fn);

// SAP work that used to answer on a setTimeout inside the request now lands
// as a durable SapJob row (docs/04-sap-runtime-engineering-plan.md Phase 1) —
// JOBS_ENABLED defaults to false under test (jobs/worker.js), so nothing
// processes it unless something calls tick() explicitly. This is that call:
// claim whatever's due and run it once, synchronously, for a test to drive
// the job runtime the same way jobs/worker.js's live loop would, without
// racing it. Since the mock driver's timings default to 0ms under test, one
// call is enough for a document created moments ago; a poll loop that calls
// this every iteration (rather than just sleeping) is what makes waiting for
// a GRN/payment deterministic instead of hoping a background loop that isn't
// running gets there first.
const runDueJobs = (...args) => require('../jobs/worker').tick(...args);

// What the supplier form actually PUTs: the GET /vendors/profile response
// narrowed to the columns the API declares. PUT /vendors/profile refuses any
// other key, so a test that "sends back what the API returned" must narrow it
// the way the form does. The list is read from the frontend file — one source.
const PROFILE_WRITABLE_FIELDS = (() => {
  const source = require('fs').readFileSync(
    require('path').join(__dirname, '../../src/features/profile/profileFields.js'), 'utf8');
  const list = source.match(/PROFILE_WRITABLE_FIELDS = \[([\s\S]*?)\];/)[1];
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]);
})();

const profileFormPayload = (profile) =>
  Object.fromEntries(PROFILE_WRITABLE_FIELDS.filter((field) => field in profile).map((field) => [field, profile[field]]));

// A tenant's settings, applied through the same validation the settings API
// uses. For a suite whose subject is not the setting itself — the tenant's
// configuration is a precondition there, like the tenant existing.
// Platform-only settings (features.asn, features.poAcknowledgement) included:
// a precondition is set the way an operator would set it.
const setTenantSettings = (patch, clientId = 'CLT-0001') => withoutTenantScope(async () => {
  const client = await seedClient({ clientId });
  applySettings(client, patch, { platform: true });
  return rawPrisma.client.update({
    where: { pk: client.pk },
    data: { settings: client.settings, featureFlags: client.featureFlags },
  });
});

// Most ASN suites test what happens once a shipment has reached SAP; they say
// so by turning the workspace's approval step off. tests/asn-approval.test.js
// is the suite about the step itself.
const withoutAsnApproval = (clientId) => setTenantSettings({ 'shipments.asnApprovalRequired': false }, clientId);

module.exports = {
  setTenantSettings,
  withoutAsnApproval,
  confirmationTokenFor,
  PROFILE_WRITABLE_FIELDS,
  profileFormPayload,
  baseVendor,
  gstinFor,
  registerVendor,
  completeProfile,
  VENDOR_CREATE_FIELDS,
  PURCHASING_TERM_DEFAULTS,
  onboardVendor,
  createTenantUser,
  createAdminUser,
  createPlatformUser,
  createOperatorSession,
  seedClient,
  signTokenFor,
  asTenant,
  runDueJobs,
};
