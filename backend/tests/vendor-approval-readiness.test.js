// Approving a supplier on a tenant with real SAP (issue #365).
//
// Approval is where VENDOR_CR creates the vendor master, and SAP refuses an
// incomplete one with a bare "Vendor Creation Failed" that names no field. On
// prod that reached the approver as a 502 reading "Internal Server Error",
// twice: once with the workspace's SAP vendor-creation settings blank, once with
// them filled in with field names. Approval now checks what it can before it
// sends anything, shows what it will send, and passes SAP's own sentence on
// when SAP still says no.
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

const VENDOR_CR = 'http://103.206.131.27:8081/zvendor_create/VENDOR_CR?sap-client=800';

// Values a real SAP holds — the shape of the CLT-0002 sandbox's own.
const COMPLETE_SETTINGS = {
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

// SAP's VENDOR_CR, answering with `body`. Any other call is a test bug.
const sapAnswers = (status, body) => {
  global.fetch = jest.fn(async (url) => {
    if (url !== VENDOR_CR) throw new Error(`unexpected SAP call: ${url}`);
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 200 ? 'OK' : 'Internal Server Error',
      headers: { get: () => null, getSetCookie: () => [] },
      text: async () => JSON.stringify(body),
    };
  });
};

const vendorCreateCalls = () => global.fetch.mock.calls.filter(([url]) => url === VENDOR_CR);

// A supplier whose own registration is complete and submitted — what the
// approver actually sees. Only the workspace's half is left to vary.
const submittedSupplier = async () => {
  const { vendor, token } = await registerVendor(app);
  await completeProfile(app, token);
  const submitted = await request(app).post('/api/vendors/profile/submit').set(auth(token));
  expect(submitted.status).toBe(200);
  return vendor;
};

describe('approving a supplier on a tenant with real SAP', () => {
  beforeEach(async () => {
    await withoutTenantScope(() => rawPrisma.sapConnection.create({
      data: {
        clientId: 'CLT-0001',
        environment: 'sandbox',
        driver: 's4_odata',
        config: { baseUrl: 'http://103.206.131.27:8081', sapClient: '800' },
      },
    }));
    invalidateSapAdapter();
    sapAnswers(200, { TYPE: 'S', MESSAGE: 'Vendor created', VENDOR: '1120250099' });
  });

  afterEach(() => {
    global.fetch = realFetch;
    invalidateSapAdapter();
  });

  it('refuses before calling SAP when the workspace settings are blank, and names them', async () => {
    const vendor = await submittedSupplier();
    const { token } = await createAdminUser();

    const res = await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token));

    expect(res.status).toBe(409);
    expect(res.body.reason).toBe('sap_settings_incomplete');
    // Language is the one with a default (E); the other eight were never set.
    expect(Object.keys(res.body.errors).sort()).toEqual(
      Object.keys(COMPLETE_SETTINGS).sort(),
    );
    expect(res.body.error).toMatch(/Company code/);
    expect(vendorCreateCalls()).toHaveLength(0);

    const stored = await asTenant(() => prisma.vendor.findFirst({ where: { pk: vendor.pk } }));
    expect(stored.status).not.toBe('Approved');
    expect(stored.sapVendorCode).toBeNull();
  });

  it('previews the exact request approval will send, and what stops it', async () => {
    const vendor = await submittedSupplier();
    const { token } = await createAdminUser();

    const blank = await request(app).get(`/api/vendors/${vendor.pk}/approval-preview`).set(auth(token));
    expect(blank.status).toBe(200);
    expect(blank.body).toMatchObject({ driver: 's4_odata', sapVendorMaster: 'created', sapVendorCode: null });
    expect(blank.body.problems).toEqual(expect.arrayContaining([
      { kind: 'setting', key: 'sapVendorCreate.companyCode', label: 'Company code', problem: 'is required' },
    ]));
    expect(blank.body.request.company_code_data.company_code).toBe('');

    await setTenantSettings({ ...COMPLETE_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const ready = await request(app).get(`/api/vendors/${vendor.pk}/approval-preview`).set(auth(token));
    expect(ready.body.problems).toEqual([]);

    // What the preview showed is what SAP is sent — not a second rendering of it.
    await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token)).expect(200);
    const [[, sent]] = vendorCreateCalls();
    expect(JSON.parse(sent.body)).toEqual(ready.body.request);
  });

  it('approves once the settings are complete, with the code SAP issued', async () => {
    const vendor = await submittedSupplier();
    await setTenantSettings({ ...COMPLETE_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const { token } = await createAdminUser();

    const res = await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token));

    expect(res.status).toBe(200);
    expect(res.body.vendor).toMatchObject({ status: 'Approved', sapVendorCode: '1120250099' });
  });

  it("passes SAP's own message on when SAP refuses, and logs the request that was sent", async () => {
    const vendor = await submittedSupplier();
    await setTenantSettings({ ...COMPLETE_SETTINGS, ...PURCHASING_TERM_DEFAULTS });
    const { token } = await createAdminUser();
    sapAnswers(500, { TYPE: 'E', MESSAGE: 'Vendor Creation Failed', VENDOR: '' });

    const res = await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token));

    expect(res.status).toBe(502);
    expect(res.body.reason).toBe('sap_vendor_create_refused');
    expect(res.body.error).toMatch(/"Vendor Creation Failed"/);
    // Our endpoint path is not the approver's business; it stays in the log.
    expect(res.body.error).not.toMatch(/zvendor_create/);

    const failed = await asTenant(() => prisma.sapLog.findFirst({
      where: { vendorId: vendor.vendorId, name: 'BAPI_VENDOR_CREATE', status: 'FAILED' },
    }));
    const logged = JSON.parse(failed.payload);
    expect(logged.request.company_code_data.company_code).toBe('SSDN');
    expect(logged.response).toMatchObject({ TYPE: 'E', MESSAGE: 'Vendor Creation Failed' });

    const stored = await asTenant(() => prisma.vendor.findFirst({ where: { pk: vendor.pk } }));
    expect(stored.status).not.toBe('Approved');
  });

  it('flags a value stored before the length check existed', async () => {
    const vendor = await submittedSupplier();
    // How CLT-0002 was left: field names pasted in as values. Written past the
    // settings API on purpose — that API now refuses them, and this is the
    // row it can no longer produce but which already exists on prod.
    await withoutTenantScope(async () => {
      const client = await rawPrisma.client.findFirst({ where: { clientId: 'CLT-0001' } });
      await rawPrisma.client.update({
        where: { pk: client.pk },
        data: {
          settings: {
            ...(client.settings || {}),
            sapVendorCreate: {
              ...Object.fromEntries(Object.entries(COMPLETE_SETTINGS).map(([key, value]) => [key.split('.')[1], value])),
              companyCode: 'company_code_data.company_code',
            },
          },
        },
      });
    });
    const { token } = await createAdminUser();

    const res = await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token));

    expect(res.status).toBe(409);
    expect(res.body.errors).toEqual({ 'sapVendorCreate.companyCode': 'Company code must be 4 characters or fewer' });
    expect(vendorCreateCalls()).toHaveLength(0);
  });
});

describe('the SAP vendor creation settings', () => {
  it('refuses a value longer than the SAP field it lands in', async () => {
    await registerVendor(app);
    const { token } = await createAdminUser();

    const res = await request(app).patch('/api/workspace/settings').set(auth(token))
      .send({ settings: { 'sapVendorCreate.companyCode': 'company_code_data.company_code' } });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual({ 'sapVendorCreate.companyCode': 'must be 4 characters or fewer' });
  });

  it('reports which required settings are still blank', async () => {
    await registerVendor(app);
    const { token } = await createAdminUser();

    const res = await request(app).get('/api/workspace/settings').set(auth(token));
    const group = res.body.groups.find((candidate) => candidate.key === 'sapVendorCreate');
    const byKey = Object.fromEntries(group.settings.map((setting) => [setting.key, setting]));

    expect(byKey['sapVendorCreate.companyCode']).toMatchObject({ required: true, maxLength: 4, problem: 'is required' });
    expect(byKey['sapVendorCreate.language']).toMatchObject({ value: 'E', problem: '' });
  });
});

describe('approving on the simulator', () => {
  // The simulator reads none of these settings, so a workspace that has never
  // configured SAP approves exactly as it always has.
  it('is not held to the SAP vendor creation settings', async () => {
    const { vendor } = await registerVendor(app);
    const { token } = await createAdminUser();

    const preview = await request(app).get(`/api/vendors/${vendor.pk}/approval-preview`).set(auth(token));
    expect(preview.body).toMatchObject({ driver: 'mock', sapVendorMaster: 'created', problems: [] });

    await request(app).put(`/api/vendors/${vendor.pk}/approve`).set(auth(token)).expect(200);
  });
});
