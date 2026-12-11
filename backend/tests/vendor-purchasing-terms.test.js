// The purchasing terms a supplier is created in SAP with are the buyer's
// (issue #368). They used to be the supplier's own registration fields — its
// payment terms, payment method, currency, incoterms, and the two invoice
// controls, which a supplier could simply switch off. Now the workspace sets
// defaults, the approver sees them and may change them for one supplier, and
// they are checked against SAP's own lists before VENDOR_CR is sent.
const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma, rawPrisma } = require('../db/prisma');
const { withoutTenantScope } = require('../utils/tenantContext');
const { invalidateSapAdapter } = require('../sap');
const {
  registerVendor, completeProfile, createAdminUser, setTenantSettings, asTenant, PURCHASING_TERM_DEFAULTS,
} = require('./helpers');

const app = buildTestApp();
const auth = (token) => ({ Authorization: `Bearer ${token}` });

const BASE = 'http://103.206.131.27:8081';
const VENDOR_CR = `${BASE}/zvendor_create/VENDOR_CR?sap-client=800`;

const SAP_SETTINGS = {
  'sapVendorCreate.accountGroup': 'SSDN',
  'sapVendorCreate.industry': 'ZENT',
  'sapVendorCreate.companyCode': 'SSDN',
  'sapVendorCreate.reconciliationAccount': '0000040000',
  'sapVendorCreate.planningGroup': 'A1',
  'sapVendorCreate.accountStatement': '1',
  'sapVendorCreate.purchasingOrganization': 'SSDN',
  'sapVendorCreate.schemaGroupVendor': '01',
};

const realFetch = global.fetch;

// The sandbox's VENDOR_CR and its payment catalogues. `catalogues: false`
// makes the catalogues unreachable.
const fakeSap = ({ catalogues = true } = {}) => {
  global.fetch = jest.fn(async (url, options = {}) => {
    const answer = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 200 ? 'OK' : 'Error',
      headers: { get: () => null, getSetCookie: () => [] },
      text: async () => JSON.stringify(body),
    });
    if (url === VENDOR_CR && options.method === 'POST') return answer(200, { TYPE: 'S', MESSAGE: 'Created', VENDOR: '1120250101' });
    if (!catalogues) throw new Error('connect ETIMEDOUT');
    if (url.startsWith(`${BASE}/zpaym_term/PAY_TERM`)) return answer(200, [{ PAYMENT_TERM: '0001' }, { PAYMENT_TERM: 'NT30' }]);
    if (url.startsWith(`${BASE}/ZPAYM_METHOD/PAYM_METHOD`)) {
      return answer(200, [{ PAYMENT_METHOD: 'T', DESCRIPTION: 'Bank Transfer' }, { PAYMENT_METHOD: 'C', DESCRIPTION: 'Cheque' }]);
    }
    throw new Error(`unexpected SAP call: ${url}`);
  });
};

const sentToSap = () => {
  const calls = global.fetch.mock.calls.filter(([url, options]) => url === VENDOR_CR && options?.method === 'POST');
  return calls.map(([, options]) => JSON.parse(options.body));
};

const submittedSupplier = async () => {
  const { vendor, token } = await registerVendor(app);
  await completeProfile(app, token);
  await request(app).post('/api/vendors/profile/submit').set(auth(token)).expect(200);
  return vendor;
};

const stored = (pk) => asTenant(() => prisma.vendor.findFirst({ where: { pk } }));

describe('purchasing terms on a tenant with real SAP', () => {
  beforeEach(async () => {
    await withoutTenantScope(() => rawPrisma.sapConnection.create({
      data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 's4_odata', config: { baseUrl: BASE, sapClient: '800' } },
    }));
    invalidateSapAdapter();
    fakeSap();
  });

  afterEach(() => {
    global.fetch = realFetch;
    invalidateSapAdapter();
  });

  it("creates the vendor with the workspace's defaults, invoice controls on", async () => {
    const vendor = await submittedSupplier();
    await setTenantSettings({ ...SAP_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const { token } = await createAdminUser();

    await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token)).expect(200);

    const [sent] = sentToSap();
    expect(sent.company_code_data).toMatchObject({ payment_terms: '0001', payment_method: 'T', check_double_invoice: 'X' });
    expect(sent.purchasing_data).toMatchObject({
      payment_terms: '0001', currency: 'INR', incoterms_1: 'FOB', incoterms_2: 'Pune', gr_based_invoice_verification: 'X',
    });
    // The row holds what the vendor master was created with.
    expect(await stored(vendor.pk)).toMatchObject({
      paymentTerms: '0001', paymentMethod: 'T', doubleInvoiceCheck: true, grBasedInvoiceVerification: true,
    });
  });

  it("sends the approver's choice for this supplier over the defaults", async () => {
    const vendor = await submittedSupplier();
    await setTenantSettings({ ...SAP_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const { token } = await createAdminUser();

    await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token))
      .send({ terms: { paymentTerms: 'NT30', paymentMethod: 'C', grBasedInvoiceVerification: false } })
      .expect(200);

    const [sent] = sentToSap();
    expect(sent.company_code_data).toMatchObject({ payment_terms: 'NT30', payment_method: 'C', check_double_invoice: 'X' });
    expect(sent.purchasing_data.gr_based_invoice_verification).toBe('');
    expect(await stored(vendor.pk)).toMatchObject({ paymentTerms: 'NT30', grBasedInvoiceVerification: false });
  });

  it('refuses a blank term before calling SAP', async () => {
    const vendor = await submittedSupplier();
    await setTenantSettings(SAP_SETTINGS); // no default terms set
    const { token } = await createAdminUser();

    const res = await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token))
      .send({ terms: { paymentTerms: '0001', paymentMethod: 'T', incoterms1: 'FOB' } });

    expect(res.status).toBe(409);
    expect(res.body.reason).toBe('purchasing_terms_incomplete');
    expect(res.body.errors).toEqual({ 'terms.incoterms2': 'Incoterms location is required' });
    expect(sentToSap()).toHaveLength(0);
  });

  it("refuses a payment term or method SAP's own catalogue does not hold", async () => {
    const vendor = await submittedSupplier();
    await setTenantSettings({ ...SAP_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const { token } = await createAdminUser();

    const res = await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token))
      .send({ terms: { paymentTerms: 'ZZ99', paymentMethod: 'Q' } });

    expect(res.status).toBe(409);
    expect(Object.keys(res.body.errors).sort()).toEqual(['terms.paymentMethod', 'terms.paymentTerms']);
    expect(res.body.errors['terms.paymentTerms']).toMatch(/"ZZ99" is not a payment term in SAP/);
    expect(sentToSap()).toHaveLength(0);
  });

  it('does not hold an unreadable catalogue against the approver', async () => {
    fakeSap({ catalogues: false });
    const vendor = await submittedSupplier();
    await setTenantSettings({ ...SAP_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const { token } = await createAdminUser();

    await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token)).expect(200);
    expect(sentToSap()).toHaveLength(1);
  });

  it('previews the request the approver\'s choice would send', async () => {
    const vendor = await submittedSupplier();
    await setTenantSettings({ ...SAP_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const { token } = await createAdminUser();

    const res = await request(app)
      .get(`/api/vendors/${vendor.pk}/approval-preview?paymentTerms=NT30&doubleInvoiceCheck=false`)
      .set(auth(token));

    expect(res.status).toBe(200);
    expect(res.body.terms).toMatchObject({ paymentTerms: 'NT30', doubleInvoiceCheck: false, currency: 'INR' });
    expect(res.body.request.company_code_data).toMatchObject({ payment_terms: 'NT30', check_double_invoice: '' });
    expect(res.body.problems).toEqual([]);
  });
});

describe('who sets the purchasing terms', () => {
  it('refuses them on a supplier the tenant adds — they are set at approval', async () => {
    await registerVendor(app);
    const { token } = await createAdminUser();

    const res = await request(app).post('/api/vendors').set(auth(token)).send({
      companyName: 'Kaveri Forge & Fittings', email: 'accounts@kaveriforge.example.com', gstin: '27AAKCN4821P1ZV',
      paymentTerms: '0001',
    });

    expect(res.status).toBe(400);
  });

  it("lets staff read SAP's reference lists, which the approve dialog offers", async () => {
    await registerVendor(app);
    const { token } = await createAdminUser();

    const res = await request(app).get('/api/vendors/sap-reference-data').set(auth(token));

    expect(res.status).toBe(200);
    expect(res.body.paymentTerms).toEqual(expect.arrayContaining(['0001']));
  });

  it('exposes the defaults on the workspace settings screen', async () => {
    await registerVendor(app);
    const { token } = await createAdminUser();

    const res = await request(app).get('/api/workspace/settings').set(auth(token));
    const group = res.body.groups.find((candidate) => candidate.key === 'purchasingTerms');

    expect(Object.fromEntries(group.settings.map((setting) => [setting.key, setting.value]))).toMatchObject({
      'purchasingTerms.currency': 'INR',
      'purchasingTerms.doubleInvoiceCheck': true,
      'purchasingTerms.grBasedInvoiceVerification': true,
    });
  });
});
