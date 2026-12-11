const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma } = require('../db/prisma');
const { baseVendor, registerVendor, completeProfile, createAdminUser, asTenant, seedClient, profileFormPayload } = require('./helpers');

const app = buildTestApp();

describe('GET /api/vendors/profile', () => {
  it('returns the authenticated vendor profile with nested bankDetails', async () => {
    const { token } = await registerVendor(app);
    const res = await request(app)
      .get('/api/vendors/profile')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.vendorId).toBe(baseVendor.vendorId);
    expect(res.body.bankDetails).toMatchObject({
      bankName: baseVendor.bankName,
      ifscCode: baseVendor.ifscCode,
      accountType: 'Current'
    });
  });

  it('rejects unauthenticated access with 401', async () => {
    const res = await request(app).get('/api/vendors/profile');
    expect(res.status).toBe(401);
  });
});

// The unauthenticated POST /api/vendors/profile used to create a supplier from
// a request body alone — /api/auth/register is the only self-registration path.
describe('POST /api/vendors/profile', () => {
  const body = {
    vendorId: 'vendor_anon_1',
    companyName: 'Anonymous Corp Ltd',
    gstin: '29AABCN9876Q1Z9',
    pan: 'AABCN9876Q',
    email: 'anon@example.com',
  };
  const supplierRows = () => asTenant(() => prisma.vendor.count({ where: { vendorId: body.vendorId } }));

  it('does not exist for an anonymous caller, and creates nothing', async () => {
    await registerVendor(app); // ensures the workspace exists
    const res = await request(app).post('/api/vendors/profile').set('x-client-slug', 'legacy').send(body);

    expect(res.status).toBe(404);
    expect(await supplierRows()).toBe(0);
  });

  it('does not exist for a signed-in supplier either', async () => {
    const { token } = await registerVendor(app);
    const res = await request(app).post('/api/vendors/profile').set('Authorization', `Bearer ${token}`).send(body);

    expect(res.status).toBe(404);
    expect(await supplierRows()).toBe(0);
  });
});

describe('PUT /api/vendors/profile', () => {
  it('updates fields but never vendorId', async () => {
    const { token } = await registerVendor(app);
    const res = await request(app)
      .put('/api/vendors/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyName: 'Acme Renamed Ltd', city: 'Mumbai', vendorId: 'hacked_id' });

    expect(res.status).toBe(200);
    expect(res.body.companyName).toBe('Acme Renamed Ltd');
    expect(res.body.city).toBe('Mumbai');
    expect(res.body.vendorId).toBe(baseVendor.vendorId);
  });
});

// The registration form reads GET /vendors/profile and sends that object back
// with the supplier's edits merged in. Both defects below stopped every
// supplier who signed up through the portal from registering, and neither was
// visible to a test that registers with a fully populated payload.
describe('the registration form round-trip', () => {
  // What the sign-up screen collects: no bank details. registerVendor merges
  // these over its fully populated baseVendor, so the bank fields are blanked
  // explicitly rather than left out.
  const signUpOnly = {
    vendorId: 'vendor_signup_001',
    password: 'Secret12345',
    companyName: 'Sahyadri Fasteners Pvt Ltd',
    gstin: '27AAHCS4321K1Z8',
    pan: 'AAHCS4321K',
    email: 'accounts@sahyadri.example',
    bankName: '',
    accountNumber: '',
    ifscCode: '',
    accountName: '',
    bankBranch: '',
  };

  const signUpAndRead = async () => {
    const { token } = await registerVendor(app, signUpOnly);
    const read = await request(app).get('/api/vendors/profile').set('Authorization', `Bearer ${token}`);
    return { token, profile: read.body };
  };

  it('accepts the profile the form sends back from what the API returned, nulls included', async () => {
    const { token, profile } = await signUpAndRead();
    // A fresh account holds nulls (vendorCategory among them); the schema used
    // to answer 400 to its own output.
    expect(profile.vendorCategory).toBeNull();

    const saved = await request(app)
      .put('/api/vendors/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...profileFormPayload(profile), city: 'Pune', businessType: 'MFGR' });
    expect(saved.status).toBe(200);

    // The trade terms VENDOR_CR needs are not part of what sign-up collects,
    // so the form fills them before this can be submitted.
    await completeProfile(app, token);

    const submitted = await request(app)
      .post('/api/vendors/profile/submit')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(submitted.status).toBe(200);
  });

  it('saves the GST registration type the form collects and reads it back', async () => {
    const { token, profile } = await signUpAndRead();

    const saved = await request(app)
      .put('/api/vendors/profile')
      .set('Authorization', `Bearer ${token}`)
      .send(profileFormPayload({ ...profile, gstType: '01' }));
    expect(saved.status).toBe(200);

    const read = await request(app).get('/api/vendors/profile').set('Authorization', `Bearer ${token}`);
    expect(read.body.gstType).toBe('01');
  });

  it('keeps bank details typed into the flat fields when the stale nested copy is sent too', async () => {
    const { token, profile } = await signUpAndRead();
    // profile.bankDetails is the response's re-nested copy: all empty strings.
    expect(profile.bankDetails.bankName).toBe('');

    const saved = await request(app)
      .put('/api/vendors/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ...profileFormPayload(profile),
        bankName: 'HDFC Bank',
        accountNumber: '50100234567812',
        ifscCode: 'HDFC0000060',
        accountName: 'Sahyadri Fasteners Pvt Ltd',
        bankBranch: 'Bhosari, Pune',
      });

    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      bankName: 'HDFC Bank',
      accountNumber: '50100234567812',
      ifscCode: 'HDFC0000060',
      bankBranch: 'Bhosari, Pune',
    });
  });
});

describe('registration approval flow', () => {
  it('submit moves status to Pending Approval', async () => {
    const { token } = await registerVendor(app);
    await completeProfile(app, token);
    const res = await request(app)
      .post('/api/vendors/profile/submit')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.vendor.status).toBe('Pending Approval');
    expect(res.body.vendor.submittedAt).toBeTruthy();
  });

  // A registration missing any of these reached SAP as a VENDOR_CR with the
  // field blank, and SAP refused the whole payload with "Vendor Creation
  // Failed" naming nothing — a 502 on the buyer's approve click, about a form
  // only the supplier can fix. It is refused at submission instead, where the
  // supplier is still looking at the form.
  it('refuses to submit a registration missing fields VENDOR_CR needs', async () => {
    const { token } = await registerVendor(app);
    await completeProfile(app, token, { tradeName: '' });

    const res = await request(app)
      .post('/api/vendors/profile/submit')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body.reason).toBe('incomplete_profile');
    expect(Object.keys(res.body.errors)).toEqual(['tradeName']);
  });

  it('names every missing VENDOR_CR field at once, not just the first', async () => {
    const { token } = await registerVendor(app);
    // Straight from sign-up: trade name and address region never filled in.
    const res = await request(app)
      .post('/api/vendors/profile/submit')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(Object.keys(res.body.errors).sort()).toEqual(['country', 'region', 'tradeName']);
  });

  // The purchasing terms are the buyer's, set at approval (issue #368), so a
  // supplier is neither asked for them nor able to set them.
  it('does not ask the supplier for purchasing terms, and ignores them if sent', async () => {
    const { token, vendor } = await registerVendor(app);
    await completeProfile(app, token, {
      paymentTerms: 'ZB99', paymentMethod: 'C', doubleInvoiceCheck: false, grBasedInvoiceVerification: false,
    });

    const res = await request(app).post('/api/vendors/profile/submit').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);

    const stored = await asTenant(() => prisma.vendor.findFirst({ where: { pk: vendor.pk } }));
    expect(stored).toMatchObject({ paymentTerms: null, paymentMethod: null });
  });

  it('admin approve sets Approved and assigns a sapVendorCode', async () => {
    const { vendor } = await registerVendor(app);
    const { token: adminToken } = await createAdminUser();
    const res = await request(app)
      .put(`/api/vendors/${vendor.pk}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.vendor.status).toBe('Approved');
    expect(res.body.vendor.sapVendorCode).toMatch(/^VND-\d{5}$/);
  });

  it('admin reject requires a reason', async () => {
    const { vendor } = await registerVendor(app);
    const { token: adminToken } = await createAdminUser();

    const noReason = await request(app)
      .put(`/api/vendors/${vendor.pk}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(noReason.status).toBe(400);

    const rejected = await request(app)
      .put(`/api/vendors/${vendor.pk}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Incomplete documents' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.vendor.status).toBe('Rejected');
    expect(rejected.body.vendor.rejectionReason).toBe('Incomplete documents');
  });

  // Issue #59: vendorCreate/vendorReject used to reference the Mongo-era
  // `vendor._id`, which no longer exists — every SapLog entry from these
  // calls recorded the literal string "undefined" as its documentRef.
  it("logs the vendor's real pk on approve, not \"undefined\" (issue #59)", async () => {
    const { vendor } = await registerVendor(app);
    const { token: adminToken } = await createAdminUser();

    await request(app)
      .put(`/api/vendors/${vendor.pk}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);

    const createLog = await asTenant(() => prisma.sapLog.findFirst({
      where: { vendorId: vendor.vendorId, name: 'BAPI_VENDOR_CREATE' },
    }));
    expect(createLog.documentRef).toBe(vendor.pk);
    expect(createLog.documentRef).not.toBe('undefined');

    // approveVendor also runs the GSTIN/PAN check when not already verified,
    // logging a second entry with the same dead-field bug.
    const kycLog = await asTenant(() => prisma.sapLog.findFirst({
      where: { vendorId: vendor.vendorId, name: 'GSTIN_PAN_VERIFY' },
    }));
    expect(kycLog.documentRef).toBe(vendor.pk);
    expect(kycLog.documentRef).not.toBe('undefined');
  });

  // SAP only hears about a rejection for a vendor whose master it holds — a
  // supplier rejected at onboarding has none, so none is logged (see
  // tests/vendor-reject-real-sap.test.js). This one has a code, so the SAP
  // call is made and its log entry is what's under test.
  it("logs the vendor's real pk on reject, not \"undefined\" (issue #59)", async () => {
    const { vendor } = await registerVendor(app);
    await asTenant(() => prisma.vendor.update({ where: { pk: vendor.pk }, data: { sapVendorCode: '1120259999' } }));
    const { token: adminToken } = await createAdminUser();

    await request(app)
      .put(`/api/vendors/${vendor.pk}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Incomplete documents' });

    const rejectLog = await asTenant(() => prisma.sapLog.findFirst({
      where: { vendorId: vendor.vendorId, name: 'OData_VENDOR_REJECT' },
    }));
    expect(rejectLog.documentRef).toBe(vendor.pk);
    expect(rejectLog.documentRef).not.toBe('undefined');
  });

  it('a supplier gets 403 from all three directory endpoints', async () => {
    const { token, vendor } = await registerVendor(app);

    const list = await request(app)
      .get('/api/vendors')
      .set('Authorization', `Bearer ${token}`);
    expect(list.status).toBe(403);

    const approve = await request(app)
      .put(`/api/vendors/${vendor.pk}/approve`)
      .set('Authorization', `Bearer ${token}`);
    expect(approve.status).toBe(403);

    const reject = await request(app)
      .put(`/api/vendors/${vendor.pk}/reject`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Some reason' });
    expect(reject.status).toBe(403);
  });
});

describe('GET /api/vendors (admin list)', () => {
  it('filters by status and paginates', async () => {
    await registerVendor(app);
    const { token: adminToken } = await createAdminUser();
    await asTenant(() => prisma.vendor.create({
      data: {
        vendorId: 'vendor_approved_1',
        companyName: 'Approved Co Ltd',
        gstin: '07AABCA1111B1ZR',
        pan: 'AABCA1111B',
        email: 'approved@example.com',
        status: 'Approved'
      },
    }));

    const res = await request(app)
      .get('/api/vendors?status=Approved')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.vendors).toHaveLength(1);
    expect(res.body.vendors[0].status).toBe('Approved');
    expect(res.body.pagination.total).toBe(1);
  });
});

// ADMIN_BOOTSTRAP_EMAILS is gone (ADR-0009). Self-registration is a supplier
// door and nothing else — staff arrive by invitation.
describe('self-registration cannot mint a staff account', () => {
  it('assigns the vendor role to a registration that names none', async () => {
    const { vendor } = await registerVendor(app, {
      vendorId: 'vendor_bootstrap_1',
      email: 'owner@example.com',
    });
    expect(vendor.role).toBe('vendor');
  });

  it('refuses a registration that asks for a role, and creates no account', async () => {
    await seedClient({ slug: 'legacy', clientId: 'CLT-0001' });
    const res = await request(app)
      .post('/api/auth/register')
      .set('x-client-slug', 'legacy')
      .send({ ...baseVendor, vendorId: 'vendor_bootstrap_2', email: 'owner2@example.com', role: 'client_admin' });

    expect(res.status).toBe(400);
    expect(await asTenant(() => prisma.vendor.count({ where: { email: 'owner2@example.com' } }))).toBe(0);
  });
});
