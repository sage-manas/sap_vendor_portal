// A GSTIN already carries its holder's PAN (characters 3–12) and the state it
// is registered in (its first two digits). Nobody is asked for them again, and
// nothing that contradicts the GSTIN is stored (issue #367).
const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma } = require('../db/prisma');
const { registerVendor, createAdminUser, asTenant, gstinFor } = require('./helpers');
const { withGstinIdentity, PAN_MISMATCH } = require('../utils/gstinIdentity');

const app = buildTestApp();
const auth = (token) => ({ Authorization: `Bearer ${token}` });

const MAHARASHTRA = '27AAKCN4821P1ZV';
const KARNATAKA = gstinFor('29AAKCK1234M1Z');

const stored = (vendorId) => asTenant(() => prisma.vendor.findFirst({ where: { vendorId } }));

describe('registering with a GSTIN alone', () => {
  it('stores the PAN and state the GSTIN names', async () => {
    const { vendor } = await registerVendor(app, { gstin: MAHARASHTRA, state: undefined });

    const row = await stored(vendor.vendorId);
    expect(row.pan).toBe('AAKCN4821P');
    expect(row.state).toBe('Maharashtra');
  });

  it('refuses a PAN that is not the one inside the GSTIN', async () => {
    await registerVendor(app); // seeds the workspace
    const res = await request(app).post('/api/auth/register').set('x-client-slug', 'legacy').send({
      companyName: 'Nirmaan Precision Components',
      email: 'accounts@nirmaan.example.com',
      password: 'Nirmaan12345',
      gstin: MAHARASHTRA,
      pan: 'AABCB1234F',
    });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual({ pan: PAN_MISMATCH });
  });

  it('takes the GSTIN\'s state over one typed in', async () => {
    const { vendor } = await registerVendor(app, { gstin: KARNATAKA, state: 'Maharashtra' });
    expect((await stored(vendor.vendorId)).state).toBe('Karnataka');
  });
});

describe('the supplier\'s own profile', () => {
  it('derives the PAN when the GSTIN changes', async () => {
    const { token, vendor } = await registerVendor(app);

    const res = await request(app).put('/api/vendors/profile').set(auth(token)).send({ gstin: KARNATAKA });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ gstin: KARNATAKA, pan: 'AAKCK1234M', state: 'Karnataka' });
    expect((await stored(vendor.vendorId)).pan).toBe('AAKCK1234M');
  });

  it('refuses a PAN alone that disagrees with the stored GSTIN', async () => {
    const { token } = await registerVendor(app);

    const res = await request(app).put('/api/vendors/profile').set(auth(token)).send({ pan: 'AAKCK1234M' });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual({ pan: PAN_MISMATCH });
  });

  it('leaves PAN and state alone on a save that touches neither identity field', async () => {
    const { token, vendor } = await registerVendor(app);
    const before = await stored(vendor.vendorId);

    await request(app).put('/api/vendors/profile').set(auth(token)).send({ city: 'Nashik' }).expect(200);

    const after = await stored(vendor.vendorId);
    expect([after.pan, after.state]).toEqual([before.pan, before.state]);
  });
});

describe('a supplier the tenant adds', () => {
  const supplier = {
    companyName: 'Kaveri Forge & Fittings',
    email: 'accounts@kaveriforge.example.com',
    gstin: KARNATAKA,
  };

  it('needs no PAN', async () => {
    await registerVendor(app);
    const { token } = await createAdminUser();

    const res = await request(app).post('/api/vendors').set(auth(token)).send(supplier);

    expect(res.status).toBe(201);
    expect(res.body.vendor).toMatchObject({ pan: 'AAKCK1234M', state: 'Karnataka' });
  });

  it('refuses a PAN that disagrees, and creates nothing', async () => {
    await registerVendor(app);
    const { token } = await createAdminUser();

    const res = await request(app).post('/api/vendors').set(auth(token)).send({ ...supplier, pan: 'AABCB1234F' });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual({ pan: PAN_MISMATCH });
    expect(await asTenant(() => prisma.vendor.count({ where: { email: supplier.email } }))).toBe(0);
  });
});

describe('withGstinIdentity', () => {
  it('names no state for a code shared by two, or by none', () => {
    expect(withGstinIdentity({ gstin: gstinFor('26AAKCK1234M1Z') }).data.state).toBeUndefined();
    expect(withGstinIdentity({ gstin: gstinFor('99AAKCK1234M1Z') }).data.state).toBeUndefined();
  });

  it('accepts a PAN in either case', () => {
    expect(withGstinIdentity({ gstin: MAHARASHTRA, pan: 'aakcn4821p' })).toEqual({
      data: { gstin: MAHARASHTRA, pan: 'AAKCN4821P', state: 'Maharashtra' },
    });
  });
});
