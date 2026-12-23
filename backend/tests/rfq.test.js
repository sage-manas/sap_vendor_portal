const request = require('supertest');
const zlib = require('zlib');
const buildTestApp = require('./testApp');
const { prisma } = require('../db/prisma');
const { registerVendor, createTenantUser, asTenant } = require('./helpers');
const { DEFAULT_VENDOR_RATING } = require('../config/scoring');

const app = buildTestApp();

// RfqBid.unitPrices was a Mongoose `Map<lineNo, Number>`; it's a child table
// (RfqBidUnitPrice) now. Reassembled into the same `{ [line]: price }` object
// shape the old `.get('10')` callers expect, matching what
// controllers/rfq.controller.js's formatRfq() returns from the real endpoints.
const readRfq = async (id) => {
  const rfq = await prisma.rFQ.findFirst({
    where: { id },
    include: { items: true, invitedVendors: true, bids: { include: { unitPrices: true, uploadedDocs: true } } },
  });
  if (!rfq) return null;
  return {
    ...rfq,
    invitedVendors: rfq.invitedVendors.map((v) => ({ id: v.vendorExtId, name: v.name, status: v.status, rating: v.rating })),
    bids: rfq.bids.map((bid) => ({
      ...bid,
      // RfqBidUnitPrice.price is a Decimal-typed column — Number() here
      // mirrors what controllers/rfq.controller.js's formatBid() does for the
      // real endpoints (see utils/money.js for why a raw Decimal can't be
      // compared with toBe() against a plain number).
      unitPrices: Object.fromEntries(bid.unitPrices.map((u) => [String(u.lineNumber), Number(u.price)])),
    })),
  };
};

const futureDate = (days = 7) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

const rfqPayload = (overrides = {}) => ({
  description: 'Industrial fasteners bulk order',
  deadlineDate: futureDate(),
  items: [
    { line: 10, materialCode: 'MAT-001', description: 'Hex bolts M8', quantity: 100, targetPrice: 12 },
    { line: 20, materialCode: 'MAT-002', description: 'Nuts M8', quantity: 200, targetPrice: 4 }
  ],
  invitedVendors: [{ id: 'vendor_test_001', name: 'Acme Industries Pvt Ltd', rating: 95 }],
  ...overrides
});

const bidPayload = (overrides = {}) => ({
  unitPrices: { 10: 11.5, 20: 3.8 },
  gstRate: '18%',
  deliveryLeadTimeDays: 5,
  validityDate: futureDate(30),
  freight: 500,
  ...overrides
});

let auth;
let auth2;
let buyerAuth;
beforeEach(async () => {
  // Bidding is closed to a supplier who has not submitted their registration
  // (middleware/requireOnboarded.js); this suite is about sourcing, not the gate.
  auth = await registerVendor(app, {}, { onboarded: true });
  // A second competing supplier, for tests where more than one vendor bids
  // on the same RFQ.
  auth2 = await registerVendor(app, {
    vendorId: 'vendor_test_002',
    companyName: 'Beta Supplies Pvt Ltd',
    gstin: '27AABCB1234F4Z5',
    email: 'beta@example.com',
  }, { onboarded: true });
  // Sourcing is a buyer's job: suppliers hold rfq:read and rfq:bid, never
  // rfq:create / rfq:manage / rfq:award (config/permissions.js).
  buyerAuth = await createTenantUser({ role: 'buyer' });
});

const asVendor = (req) => req.set('Authorization', `Bearer ${auth.token}`);
const asVendor2 = (req) => req.set('Authorization', `Bearer ${auth2.token}`);
const asBuyer = (req) => req.set('Authorization', `Bearer ${buyerAuth.token}`);

describe('POST /api/rfqs (create)', () => {
  it('creates an RFQ with a sequential RFQ-YYYY-NNN id and defaults', async () => {
    const res = await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload());

    expect(res.status).toBe(201);
    const year = new Date().getFullYear();
    expect(res.body.id).toBe(`RFQ-${year}-001`);
    expect(res.body.status).toBe('Bidding Open');
    expect(res.body.items).toHaveLength(2);

    const second = await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload());
    expect(second.body.id).toBe(`RFQ-${year}-002`);
  });

  it('rejects missing required fields with 400', async () => {
    const res = await asBuyer(request(app).post('/api/rfqs')).send({ description: 'Too short items', items: [] });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/rfqs', () => {
  it('returns only RFQs the vendor is invited to by default', async () => {
    await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload());
    await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'someone_else' }] })
    );

    const mine = await asVendor(request(app).get('/api/rfqs'));
    expect(mine.status).toBe(200);
    expect(mine.body.rfqs).toHaveLength(1);

    const all = await asBuyer(request(app).get('/api/rfqs?all=true'));
    expect(all.body.rfqs).toHaveLength(2);
  });
});

describe('GET /api/rfqs/:id', () => {
  it('returns the RFQ to an invited vendor', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asVendor(request(app).get(`/api/rfqs/${rfq.id}`));
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(rfq.id);
  });

  it('404s for a supplier who was never invited, matching the cross-tenant 404 exactly', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'someone_else' }] })
    )).body;

    const res = await asVendor(request(app).get(`/api/rfqs/${rfq.id}`));
    // 404, not 403: a sealed tender's existence must not be confirmed to a
    // non-participant, mirroring submitBid and the cross-tenant convention
    // (tests/tenant-isolation.test.js) — same status and same error body.
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, code: 404, error: 'RFQ not found' });
  });

  it("a supplier never sees a rival's bid, on the list endpoint or the detail endpoint", async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'vendor_test_001' }, { id: 'vendor_test_002' }] })
    )).body;

    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(
      bidPayload({ unitPrices: { 10: 11.5, 20: 3.8 } })
    );
    await asVendor2(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(
      bidPayload({ unitPrices: { 10: 99, 20: 88 } })
    );

    const detail = await asVendor(request(app).get(`/api/rfqs/${rfq.id}`));
    expect(detail.status).toBe(200);
    expect(detail.body.bids).toHaveLength(1);
    expect(detail.body.bids[0].vendorId).toBe('vendor_test_001');
    expect(detail.body.bids[0].unitPrices['10']).toBe(11.5);

    const list = await asVendor(request(app).get('/api/rfqs'));
    const listed = list.body.rfqs.find((r) => r.id === rfq.id);
    expect(listed.bids).toHaveLength(1);
    expect(listed.bids[0].vendorId).toBe('vendor_test_001');

    // The other side of the same coin: vendor 2 sees only their own bid too.
    const detail2 = await asVendor2(request(app).get(`/api/rfqs/${rfq.id}`));
    expect(detail2.body.bids).toHaveLength(1);
    expect(detail2.body.bids[0].vendorId).toBe('vendor_test_002');

    // Tenant staff still see every bid — bid visibility is only restricted
    // supplier-to-supplier.
    const staffView = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}`));
    expect(staffView.body.bids.map((b) => b.vendorId).sort()).toEqual(['vendor_test_001', 'vendor_test_002']);
  });
});

describe('POST /api/rfqs/:id/bid', () => {
  it('accepts a valid bid from an invited vendor and maps GST to a tax code', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());

    expect(res.status).toBe(200);
    expect(res.body.bidsCount).toBe(1);

    const stored = await asTenant(() => readRfq(rfq.id));
    expect(stored.status).toBe('Bidding Open');
    expect(stored.bids[0].taxCode).toBe('G1'); // 18% → G1
    expect(stored.bids[0].unitPrices['10']).toBe(11.5);

    // A portal-created RFQ carries no sapDocNumber (only one raised directly
    // in SAP and picked up by sweepQuotations.js gets one) — nothing to push
    // a price onto, so the SAP write is skipped rather than guessed at, and
    // the bid itself still succeeds.
    expect(res.body.sapSync).toEqual({ attempted: false });
  });

  it('also pushes the price to SAP\'s own quotation record when the RFQ has a real SAP document', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    // sweepQuotations.js is what sets sapDocNumber on discovery; seeded
    // directly here as the precondition under test (an already-discovered
    // SAP-native RFQ), not a path this test is exercising itself.
    await asTenant(() => prisma.rFQ.updateMany({ where: { id: rfq.id }, data: { sapDocNumber: '6000000099', sapSyncState: 'synced' } }));

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());

    expect(res.status).toBe(200);
    expect(res.body.sapSync).toMatchObject({ attempted: true, success: true });
  });

  it('lets a second invited vendor bid after the first — the RFQ stays open, not just for one bidder', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'vendor_test_001' }, { id: 'vendor_test_002' }] })
    )).body;

    const first = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    expect(first.status).toBe(200);
    expect(first.body.bidsCount).toBe(1);

    const second = await asVendor2(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    expect(second.status).toBe(200);
    expect(second.body.bidsCount).toBe(2);

    const stored = await asTenant(() => readRfq(rfq.id));
    expect(stored.status).toBe('Bidding Open');
    expect(stored.bids.map((b) => b.vendorId).sort()).toEqual(['vendor_test_001', 'vendor_test_002']);
  });

  it('replaces rather than duplicates a re-bid from the same vendor', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;

    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(
      bidPayload({ unitPrices: { 10: 9.99, 20: 3.5 } })
    );

    expect(res.status).toBe(200);
    expect(res.body.bidsCount).toBe(1);

    const stored = await asTenant(() => readRfq(rfq.id));
    expect(stored.bids).toHaveLength(1);
    expect(stored.bids[0].unitPrices['10']).toBe(9.99);
  });

  it('stores the quote reference, discount and Incoterms, and returns them to the supplier', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(
      bidPayload({ quoteRef: 'QT-2026-014', discountPct: 2.5, incoterms: 'FOB' })
    );
    expect(res.status).toBe(200);

    // Read back through the API the supplier's own screen uses, not the table.
    const read = await asVendor(request(app).get(`/api/rfqs/${rfq.id}`));
    const [bid] = read.body.bids;
    expect(bid).toMatchObject({ quoteRef: 'QT-2026-014', discountPct: 2.5, incoterms: 'FOB' });
  });

  it('a revised quotation replaces its terms, and clears one it no longer gives', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;

    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(
      bidPayload({ quoteRef: 'QT-1', discountPct: 5, incoterms: 'EXW' })
    );
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(
      bidPayload({ quoteRef: 'QT-1-REV', incoterms: 'CIF' })
    );

    const read = await asVendor(request(app).get(`/api/rfqs/${rfq.id}`));
    expect(read.body.bids).toHaveLength(1);
    expect(read.body.bids[0]).toMatchObject({ quoteRef: 'QT-1-REV', discountPct: null, incoterms: 'CIF' });
  });

  it('rejects a discount above 100%', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload({ discountPct: 120 }));

    expect(res.status).toBe(400);
  });

  it('rejects a bid from a non-invited vendor with 404 and creates no invitation', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'someone_else' }] })
    )).body;

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    // 404, not 403: the API must not confirm a sealed tender exists to a
    // non-participant (see tenant-isolation.test.js's cross-tenant convention).
    expect(res.status).toBe(404);

    const stored = await asTenant(() => readRfq(rfq.id));
    expect(stored.invitedVendors.map(v => v.id)).not.toContain('vendor_test_001');
    expect(stored.bids).toHaveLength(0);
  });

  it("excludes an uninvited vendor's rejected bid attempt from the evaluation matrix", async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'someone_else' }] })
    )).body;

    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());

    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/evaluate`));
    expect(res.status).toBe(200);
    expect(res.body.evaluation).toHaveLength(0);
  });

  it('rejects a bid missing a line price with 400', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(
      bidPayload({ unitPrices: { 10: 11.5 } })
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/line 20/);
  });

  it('rejects a bid after the deadline has passed', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asTenant(() => prisma.rFQ.updateMany({ where: { id: rfq.id }, data: { deadlineDate: new Date(Date.now() - 1000) } }));

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/deadline/i);
  });

  it('rejects a bid when bidding is not open', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asTenant(() => prisma.rFQ.updateMany({ where: { id: rfq.id }, data: { status: 'Closed' } }));

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    expect(res.status).toBe(400);
  });

  // Issue #58: the bid as stored/returned must be honest about what it does
  // not know, rather than silently carrying a fabricated default.
  it('stores no technical score and no default rating — only what was actually submitted', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'vendor_test_001' }] }) // no rating on the invitation
    )).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());

    const stored = await asTenant(() => readRfq(rfq.id));
    expect(stored.bids[0].technicalScore).toBeNull();
    expect(stored.bids[0].vendorRating).toBeNull();
  });
});

describe('POST /api/rfqs/:id/sap-quote-price (ME47)', () => {
  // An RFQ that SAP raised. `sapDocNumber` is stamped by
  // jobs/handlers/sweepQuotations.js when it discovers the document, so it is
  // a precondition here rather than something this endpoint can produce --
  // the sweep is covered by tests/discovery-sweeps.test.js.
  const sapOriginRfq = async (docNumber, overrides = {}) => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload(overrides))).body;
    await asTenant(() => prisma.rFQ.updateMany({ where: { id: rfq.id }, data: { sapDocNumber: docNumber } }));
    return rfq;
  };

  it('pushes the net price to SAP and echoes the document number back', async () => {
    const rfq = await sapOriginRfq('6000000062');

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000062',
      items: [{ line: 10, netPrice: 1400 }, { line: 20, netPrice: 3000 }]
    });

    expect(res.status).toBe(200);
    expect(res.body.sapRfqNumber).toBe('6000000062');

    const entry = await asTenant(() => prisma.sapLog.findFirst({ where: { documentRef: '6000000062' } }));
    expect(entry).toMatchObject({ status: 'SUCCESS', direction: 'OUTBOUND' });
  });

  // Issue #245: the document written to is the RFQ's own, so the body need
  // not name one at all.
  it('prices the RFQ own SAP document when the request names none', async () => {
    const rfq = await sapOriginRfq('6000000070');

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      items: [{ line: 10, netPrice: 1400 }]
    });

    expect(res.status).toBe(200);
    expect(res.body.sapRfqNumber).toBe('6000000070');
  });

  // Issue #245: the price must land on the sourcing document this RFQ *is*.
  // A supplier properly invited to its own tender could otherwise name any
  // other `ebeln` in the body and have SAP take the write.
  it('refuses to price a SAP document that is not the one this RFQ is', async () => {
    const rfq = await sapOriginRfq('6000000071');

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000072', // another tender's document
      items: [{ line: 10, netPrice: 1 }]
    });

    expect(res.status).toBe(409);

    // Nothing reached SAP under either number.
    const entries = await asTenant(() => prisma.sapLog.findMany({
      where: { documentRef: { in: ['6000000071', '6000000072'] } },
    }));
    expect(entries).toHaveLength(0);
  });

  // Issue #245: a portal-only RFQ has no SAP document to price. submitBid
  // skips its push in that case; here there is nothing to fall back to, so
  // the request is refused rather than writing against a guessed number.
  it('refuses an ME47 push on an RFQ with no SAP quotation document', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000073',
      items: [{ line: 10, netPrice: 1400 }]
    });

    expect(res.status).toBe(409);

    const entry = await asTenant(() => prisma.sapLog.findFirst({ where: { documentRef: '6000000073' } }));
    expect(entry).toBeNull();
  });

  it('rejects a line number that is not part of this RFQ', async () => {
    const rfq = await sapOriginRfq('6000000062');

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000062',
      items: [{ line: 99, netPrice: 100 }]
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Line 99/);
  });

  it('404s on an unknown RFQ id', async () => {
    const res = await asVendor(request(app).post('/api/rfqs/RFQ-9999-999/sap-quote-price')).send({
      sapRfqNumber: '6000000062',
      items: [{ line: 10, netPrice: 100 }]
    });
    expect(res.status).toBe(404);
  });

  it('rejects a buyer account — this is a vendor action (rfq:bid), not rfq:manage', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;

    const res = await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000062',
      items: [{ line: 10, netPrice: 100 }]
    });
    expect(res.status).toBe(403);
  });

  // The sealed-tender boundary submitBid enforces, on the route that is its
  // SAP-side twin. ME47 *is* submitting a quotation: it pushes this
  // supplier net price against a sourcing document, so a supplier who was
  // never asked to quote must not reach it. Both routes carry the same
  // permission (rfq:bid) and the same 404-not-403 obligation -- a 400 naming
  // a line number, or a 200, tells an uninvited supplier that the tender
  // exists and what is on it. See ADR-0037 and submitBid own comment.
  it('rejects an ME47 price push from a non-invited vendor with 404 and writes nothing to SAP', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'someone_else' }] })
    )).body;

    const res = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000063',
      items: [{ line: 10, netPrice: 1400 }],
    });

    expect(res.status).toBe(404);

    // The push must not have reached SAP. Asserted on the log the adapter
    // writes, so this fails if the handler answers 404 only after calling out.
    const entry = await asTenant(() => prisma.sapLog.findFirst({ where: { documentRef: '6000000063' } }));
    expect(entry).toBeNull();
  });

  it('does not reveal which line numbers an RFQ has to a non-invited vendor', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'someone_else' }] })
    )).body;

    // Line 10 exists on this RFQ; line 99 does not. An uninvited supplier
    // must not be able to tell the two apart -- same status, same body.
    const real = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000064', items: [{ line: 10, netPrice: 1400 }],
    });
    const fake = await asVendor(request(app).post(`/api/rfqs/${rfq.id}/sap-quote-price`)).send({
      sapRfqNumber: '6000000064', items: [{ line: 99, netPrice: 1400 }],
    });

    expect(real.status).toBe(404);
    expect(fake.status).toBe(404);
    expect(real.body.error).toEqual(fake.body.error);
  });
});

describe('GET /api/rfqs/:id/evaluate', () => {
  it('scores bids: lowest total cost gets priceScore 100 and ranks first', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'vendor_test_001' }, { id: 'vendor_test_002' }] })
    )).body;

    // Two competing bids submitted through the real API — both vendors were
    // invited, so neither is refused for being "second" (see the "stays open"
    // test above).
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload({
      unitPrices: { 10: 10, 20: 3 }, freight: 0, deliveryLeadTimeDays: 5,
    }));
    await asVendor2(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload({
      unitPrices: { 10: 20, 20: 6 }, freight: 100, deliveryLeadTimeDays: 10,
    }));

    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/evaluate`));
    expect(res.status).toBe(200);
    expect(res.body.evaluation).toHaveLength(2);

    const [first, second] = res.body.evaluation;
    expect(first.vendorId).toBe('vendor_test_001');
    expect(first.totalCost).toBe(10 * 100 + 3 * 200); // 1600
    expect(first.priceScore).toBe(100);
    expect(first.deliveryScore).toBe(100);
    expect(first.weightedScore).toBeGreaterThan(second.weightedScore);
  });

  it('returns an empty evaluation when there are no bids', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/evaluate`));
    expect(res.body.evaluation).toEqual([]);
  });

  // The invitation rating used to depend on how the invitation was made: an
  // auto-created one stamped 95 while a buyer's own invitation with no rating
  // fell back to 80, so identical bids did not score identically.
  it('scores identical bids identically however the invitation was written', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload({
      invitedVendors: [
        { id: 'vendor_test_001' },                                  // no rating key at all
        { id: 'vendor_test_002', name: 'Beta Supplies Pvt Ltd' },    // named, still no rating
      ],
    }))).body;

    const bid = bidPayload({ unitPrices: { 10: 11.5, 20: 3.8 }, freight: 500, deliveryLeadTimeDays: 5 });
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bid);
    await asVendor2(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bid);

    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/evaluate`));
    expect(res.status).toBe(200);
    expect(res.body.evaluation).toHaveLength(2);

    const [first, second] = res.body.evaluation;
    expect(first.vendorRating).toBe(DEFAULT_VENDOR_RATING);
    expect(second.vendorRating).toBe(DEFAULT_VENDOR_RATING);
    expect(first.weightedScore).toBe(second.weightedScore);
  });

  it('still honours a rating the buyer set explicitly on the invitation', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload({
      invitedVendors: [
        { id: 'vendor_test_001', rating: 95 },
        { id: 'vendor_test_002' },
      ],
    }))).body;

    const bid = bidPayload({ unitPrices: { 10: 11.5, 20: 3.8 }, freight: 500, deliveryLeadTimeDays: 5 });
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bid);
    await asVendor2(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bid);

    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/evaluate`));
    const byVendor = Object.fromEntries(res.body.evaluation.map((row) => [row.vendorId, row]));

    expect(byVendor.vendor_test_001.vendorRating).toBe(95);
    expect(byVendor.vendor_test_002.vendorRating).toBe(DEFAULT_VENDOR_RATING);
    // The only difference between the two bids, worth its 10% weight.
    expect(byVendor.vendor_test_001.weightedScore - byVendor.vendor_test_002.weightedScore)
      .toBeCloseTo((95 - DEFAULT_VENDOR_RATING) * 0.10, 5);
  });

  // Issue #58: DEFAULT_TECHNICAL_SCORE used to be stamped onto every bid and
  // weighted into the ranking as if it were a measurement, even though no
  // code path anywhere captures a real technical evaluation.
  it('never weights technicalScore into the ranking, and reports it as not evaluated', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(
      rfqPayload({ invitedVendors: [{ id: 'vendor_test_001' }, { id: 'vendor_test_002' }] })
    )).body;

    // Identical bids in every dimension except price.
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload({
      unitPrices: { 10: 10, 20: 3 }, freight: 0, deliveryLeadTimeDays: 5,
    }));
    await asVendor2(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload({
      unitPrices: { 10: 12, 20: 3 }, freight: 0, deliveryLeadTimeDays: 5,
    }));

    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/evaluate`));
    expect(res.status).toBe(200);

    for (const row of res.body.evaluation) {
      // Neither vendor was ever offered a way to submit one — so it must
      // read as unmeasured, not as the old fabricated 80.
      expect(row.technicalScore).toBeNull();
      expect(row.technicalScoreSource).toBe('not_evaluated');
      expect(row.vendorRatingSource).toBe('default');
      // The formula no longer has a technical term: price 0.40 + delivery
      // 0.20 + rating 0.10 tops out at 70, not 100.
      expect(row.weightedScore).toBeLessThanOrEqual(70);
    }

    // Two bids that differ only in price rank on price alone.
    const [first, second] = res.body.evaluation;
    expect(first.vendorId).toBe('vendor_test_001'); // the cheaper bid
    expect(first.priceScore).toBeGreaterThan(second.priceScore);
    expect(first.deliveryScore).toBe(second.deliveryScore);
    expect(first.weightedScore).toBeGreaterThan(second.weightedScore);
    // The entire gap between them is exactly the price term — nothing else
    // moved, because nothing else differed. priceScore and weightedScore are
    // each independently rounded to 2dp in the response, so the two sides
    // can differ by a rounding cent — compared to 1dp rather than 5.
    expect(first.weightedScore - second.weightedScore)
      .toBeCloseTo((first.priceScore - second.priceScore) * 0.40, 1);
  });

  it('labels a real, buyer-entered rating as measured rather than default', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload({
      invitedVendors: [{ id: 'vendor_test_001', rating: 95 }],
    }))).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());

    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/evaluate`));
    expect(res.body.evaluation[0].vendorRatingSource).toBe('measured');
  });
});

describe('POST /api/rfqs/:id/award', () => {
  it('awards the RFQ and creates a PO priced from the winning bid', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());

    const res = await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' });

    expect(res.status).toBe(200);
    const year = new Date().getFullYear();
    expect(res.body.po.id).toBe(`PO-${year}-0001`);
    expect(res.body.po.fromRfqId).toBe(rfq.id);
    expect(res.body.po.items[0].unitPrice).toBe(11.5);
    expect(res.body.po.items[0].netValue).toBe(11.5 * 100);

    const storedRfq = await asTenant(() => readRfq(rfq.id));
    expect(storedRfq.status).toBe('Awarded');
    expect(storedRfq.convertedPoId).toBe(res.body.po.id);

    const po = await asTenant(() => prisma.purchaseOrder.findFirst({ where: { id: res.body.po.id } }));
    expect(po).toBeTruthy();
  });

  it('rejects awarding twice', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' });

    const res = await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' });
    expect(res.status).toBe(400);
  });

  // The sequential "award, then award again" test above only proves the
  // status check works once a first award has already committed — it cannot
  // catch two requests that both read "not yet Awarded" before either has
  // written anything, which is the actual race a real double-click or a
  // retried request produces. Firing both through Promise.all reproduces
  // that: without the transaction+conditional-update in awardBid, this used
  // to create two real Purchase Orders from one RFQ.
  it('under a genuine race, only one of two simultaneous awards creates a PO', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());

    const [first, second] = await Promise.all([
      asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' }),
      asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' }),
    ]);

    const outcomes = [first, second];
    const winners = outcomes.filter((res) => res.status === 200);
    const losers = outcomes.filter((res) => res.status !== 200);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].status).toBe(400);

    const pos = await asTenant(() => prisma.purchaseOrder.findMany({ where: { fromRfqId: rfq.id } }));
    expect(pos).toHaveLength(1);
    expect(pos[0].id).toBe(winners[0].body.po.id);

    const storedRfq = await asTenant(() => readRfq(rfq.id));
    expect(storedRfq.convertedPoId).toBe(winners[0].body.po.id);
  });

  it('rejects awarding a vendor with no bid', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'ghost_vendor' });
    expect(res.status).toBe(404);
  });

  // Issue #137. The bid already carries the tax code submitBid derived from
  // the supplier's stated GST rate (gstRateToCode), and the award is the one
  // write that could carry it onto the order — it read the bid for prices and
  // dropped this. Every ordinary line then read `—` in the PO detail view's
  // "GST Tax Code" column, which #113 had just made honest; only a
  // portal-raised asset PO (its own write path) ever had a real one.
  //
  // A non-18% rate on purpose: 'G1' is both the 18% code and
  // DEFAULT_GST_CODE, so asserting on it would pass against a hardcoded
  // default just as happily as against a real carry-forward.
  it('carries the winning bid\'s GST tax code onto every purchase order line', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload({ gstRate: '12%' }));

    const res = await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' });
    expect(res.status).toBe(200);

    // Both lines, not just the first: RfqBid.taxCode is bid-level, so the
    // whole order takes the one value.
    expect(res.body.po.items).toHaveLength(2);
    for (const item of res.body.po.items) {
      expect(item.taxCode).toBe('G2');
    }

    // And it is persisted, not just reflected back in the award response.
    const stored = await asTenant(() => prisma.purchaseOrderItem.findMany({
      where: { po: { id: res.body.po.id } },
      orderBy: { line: 'asc' },
    }));
    expect(stored.map((item) => item.taxCode)).toEqual(['G2', 'G2']);
  });
});

describe('GET /api/rfqs/:id/pdf', () => {
  const readPdf = (req) => req.buffer(true).parse((response, callback) => {
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.on('end', () => callback(null, Buffer.concat(chunks)));
  });
  // pdfkit deflates each page and writes text as hex runs of the characters.
  const textOf = (buffer) => [...buffer.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .map(([, body]) => { try { return zlib.inflateSync(Buffer.from(body, 'latin1')).toString('latin1'); } catch { return ''; } })
    .flatMap((page) => [...page.matchAll(/<([0-9a-fA-F]+)>/g)].map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1')))
    .join('');

  it('gives an invited supplier the request, without the target price or who else was asked', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload({
      items: [{ line: 10, materialCode: 'MAT-001', description: 'Hex bolts M8', quantity: 100, targetPrice: 7319 }],
      invitedVendors: [{ id: 'vendor_test_001', rating: 95 }, { id: 'vendor_test_002', name: 'Rival Supplies', rating: 90 }],
    }))).body;

    const res = await readPdf(asVendor(request(app).get(`/api/rfqs/${rfq.id}/pdf`)));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${rfq.id}.pdf"`);
    const text = textOf(res.body);
    expect(text).toContain(rfq.id);
    expect(text).toContain('Hex bolts M8');
    expect(text).not.toContain('7319');
    expect(text).not.toContain('Rival');
  });

  it('404s for a supplier who was not invited', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asVendor2(request(app).get(`/api/rfqs/${rfq.id}/pdf`));
    expect(res.status).toBe(404);
  });
});

describe('GET /api/rfqs/:id/export (Phase 5.2 export bridge)', () => {
  const awardedRfq = async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    const award = await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' });
    return { rfq, po: award.body.po };
  };

  it('rejects an export before the RFQ has been awarded', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/export`));
    expect(res.status).toBe(400);
  });

  it('rejects an unsupported format', async () => {
    const { rfq } = await awardedRfq();
    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/export?format=pdf`));
    expect(res.status).toBe(400);
  });

  it('defaults to CSV with one row per PO line, headers repeated', async () => {
    const { rfq, po } = await awardedRfq();
    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/export`));

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${po.id}.csv"`);
    const rows = res.text.trim().split('\r\n');
    expect(rows).toHaveLength(3); // header + 2 PO lines
    expect(rows[1]).toContain(po.id);
    expect(rows[1]).toContain('11.5');
  });

  it('exports structured JSON with the same PO/line data', async () => {
    const { rfq, po } = await awardedRfq();
    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/export?format=json`));

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    const body = JSON.parse(res.text);
    expect(body.poId).toBe(po.id);
    expect(body.items).toHaveLength(2);
    expect(body.items[0].unitPrice).toBe(11.5);
  });

  it('exports a SpreadsheetML workbook Excel can open, with header and line-item sheets', async () => {
    const { rfq, po } = await awardedRfq();
    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/export?format=xlsx`));

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${po.id}.xls"`);
    expect(res.text).toContain('ss:Name="PO Header"');
    expect(res.text).toContain('ss:Name="Line Items"');
    expect(res.text).toContain(po.id);
  });

  it('exports an ORDERS05-shaped IDoc flat file with one E1EDP01 segment per line', async () => {
    const { rfq, po } = await awardedRfq();
    const res = await asBuyer(request(app).get(`/api/rfqs/${rfq.id}/export?format=idoc`));

    expect(res.status).toBe(200);
    expect(res.text).toContain('ORDERS05');
    expect(res.text).toContain(po.id);
    expect(res.text.match(/E1EDP01/g)).toHaveLength(2); // one per PO line
  });

  it('lets the awarded vendor download their own PO export', async () => {
    const { rfq, po } = await awardedRfq();
    const res = await asVendor(request(app).get(`/api/rfqs/${rfq.id}/export`));

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${po.id}.csv"`);
  });

  it("404s a losing invited bidder trying to download the winner's PO export", async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload({
      invitedVendors: [{ id: 'vendor_test_001', rating: 95 }, { id: 'vendor_test_002', rating: 90 }],
    }))).body;
    await asVendor(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload());
    await asVendor2(request(app).post(`/api/rfqs/${rfq.id}/bid`)).send(bidPayload({ unitPrices: { 10: 13, 20: 4.5 } }));
    await asBuyer(request(app).post(`/api/rfqs/${rfq.id}/award`)).send({ vendorId: 'vendor_test_001' });

    // vendor_test_002 was invited and bid, but did not win — the export
    // endpoint took no vendorId of its own to check against, so before this
    // fix any supplier who could name the RFQ id got the winner's PO file.
    const res = await asVendor2(request(app).get(`/api/rfqs/${rfq.id}/export`));
    expect(res.status).toBe(404);
  });
});

describe('cancel and reissue', () => {
  it('cancel closes the RFQ', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    const res = await asBuyer(request(app).put(`/api/rfqs/${rfq.id}/cancel`));

    expect(res.status).toBe(200);
    expect(res.body.rfq.status).toBe('Closed');
  });

  it('reissue reopens bidding with a new deadline', async () => {
    const rfq = (await asBuyer(request(app).post('/api/rfqs')).send(rfqPayload())).body;
    await asBuyer(request(app).put(`/api/rfqs/${rfq.id}/cancel`));

    const newDeadline = futureDate(14);
    const res = await asBuyer(request(app).put(`/api/rfqs/${rfq.id}/reissue`)).send({ deadlineDate: newDeadline });

    expect(res.status).toBe(200);
    expect(res.body.rfq.status).toBe('Bidding Open');
    expect(new Date(res.body.rfq.deadlineDate).toISOString()).toBe(newDeadline);
  });

  it('404s on an unknown RFQ id', async () => {
    const res = await asBuyer(request(app).put('/api/rfqs/RFQ-9999-999/cancel'));
    expect(res.status).toBe(404);
  });
});
