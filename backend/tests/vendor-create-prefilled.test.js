// A tenant adding a supplier can fill in the company profile itself, and the
// welcome email tells the supplier what is still theirs to provide
// (issue #369).
const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma } = require('../db/prisma');
const { createAdminUser, seedClient, asTenant } = require('./helpers');
const { lastMailTo, clearMails } = require('../utils/mailer');

const app = buildTestApp();
const auth = (token) => ({ Authorization: `Bearer ${token}` });

const PROFILE = {
  gstin: '27AAKCN4821P1ZV',
  companyName: 'Nirmaan Precision Components',
  tradeName: 'Nirmaan',
  businessType: 'MFGR',
  email: 'accounts@nirmaan.example.com',
  phone: '+91 9823456710',
  address: 'Plot 42, MIDC Bhosari',
  city: 'Pune',
  postalCode: '411026',
  country: 'IN',
  region: '13',
  gstType: '01',
  tdsSection: '194C',
  cin: 'U29299MH2018PTC305512',
};

beforeEach(() => clearMails());

describe('a supplier the tenant adds with their company profile', () => {
  it('stores the profile, and tells the supplier only bank details and documents are left', async () => {
    await seedClient();
    const { token } = await createAdminUser();

    const res = await request(app).post('/api/vendors').set(auth(token)).send(PROFILE);
    expect(res.status).toBe(201);

    const stored = await asTenant(() => prisma.vendor.findFirst({ where: { email: PROFILE.email } }));
    expect(stored).toMatchObject({ ...PROFILE, pan: 'AAKCN4821P', state: 'Maharashtra', status: 'Draft' });

    const mail = lastMailTo(PROFILE.email);
    expect(mail.template).toBe('supplierWelcome');
    expect(mail.text).toMatch(/Still to provide: Bank account, Documents \(PAN card and GST certificate\)\./);
    expect(mail.text).not.toMatch(/Company details|Tax details/);
  });

  it('lists the company details too when the tenant entered only the identity', async () => {
    await seedClient();
    const { token } = await createAdminUser();

    await request(app).post('/api/vendors').set(auth(token))
      .send({ gstin: PROFILE.gstin, companyName: PROFILE.companyName, email: PROFILE.email })
      .expect(201);

    expect(lastMailTo(PROFILE.email).text).toMatch(/Still to provide: Company details, Tax details, Bank account/);
  });
});
