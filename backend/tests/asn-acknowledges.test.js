const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma, rawPrisma } = require('../db/prisma');
const { withoutTenantScope } = require('../utils/tenantContext');
const { registerVendor, asTenant, withoutAsnApproval, setTenantSettings, createTenantUser, gstinFor } = require('./helpers');
const { invalidateSapAdapter } = require('../sap');
const { claim } = require('../jobs/queue');
const { processJob } = require('../jobs/worker');
const { ROLES } = require('../config/roles');

// ADR-0051: there is no separate acknowledgement step. The first shipment
// that carries a PO line acknowledges it, and SAP gets both in one zasn/post
// call.
//
// Seeding note (AGENTS.md): the order with its SAP number, the supplier's SAP
// code and the SAP connection are preconditions. Everything else goes through
// the API and the real job worker, with only SAP's HTTP answer stubbed.

const app = buildTestApp();
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const PO = 'PO-2026-ACK1';

const setup = async () => {
  await withoutAsnApproval();
  const supplier = await registerVendor(app, {
    vendorId: 'vendor_ack_a', companyName: 'Ack Supplier Pvt Ltd', gstin: gstinFor('27AAAAA5551A1Z'), pan: 'AAAAA5551A', email: 'ack-a@example.com',
  }, { onboarded: true });
  await asTenant(() => prisma.vendor.updateMany({ where: { vendorId: 'vendor_ack_a' }, data: { sapVendorCode: '0000100045' } }));
  await asTenant(() => prisma.purchaseOrder.create({
    data: {
      id: PO, vendorId: 'vendor_ack_a', sapPoNumber: '4500022886',
      items: { create: [
        { clientId: 'CLT-0001', line: 10, materialCode: 'M-1', description: 'Bolts', quantity: 5, unitPrice: 10, netValue: 50 },
        { clientId: 'CLT-0001', line: 20, materialCode: 'M-2', description: 'Nuts', quantity: 8, unitPrice: 10, netValue: 80 },
      ] },
    },
  }));
  await withoutTenantScope(() => rawPrisma.sapConnection.create({
    data: {
      clientId: 'CLT-0001', environment: 'sandbox', driver: 's4_odata',
      config: { baseUrl: 'http://103.206.131.27:8081', sapClient: '800', companyCode: '1000', inboundDeliveryCreatePath: '/zasn/post', inboundDeliveryCancelPath: '/zasn/cancel' },
    },
  }));
  invalidateSapAdapter();
  return supplier;
};

let sent;
const sapAnswers = (answer) => {
  sent = [];
  global.fetch = jest.fn(async (url, options) => {
    sent.push(JSON.parse(options.body));
    const json = answer || { TYPE: 'S', MESSAGE: 'PO Confirmation Updated Successfully', PO_NUMBER: '4500022886', DELIVERY: `018000012${sent.length}`, MESSAGES: [] };
    return { status: 200, statusText: 'OK', ok: true, headers: { get: () => null, getSetCookie: () => [] }, text: async () => JSON.stringify(json) };
  });
};
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; invalidateSapAdapter(); });

// The worker, for the delivery jobs that are due.
const work = async () => {
  for (const job of await claim('test-worker', 20)) {
    // eslint-disable-next-line no-await-in-loop
    if (job.kind === 'createInboundDelivery') await processJob(job);
  }
};

let seq = 0;
const ship = (token, items, overrides = {}) => request(app).post('/api/asns').set(auth(token)).send({
  invoiceReference: `INV/ACK/${(seq += 1)}`, invoiceDate: '2026-11-19', invoiceValue: 100,
  shipDate: '2026-11-20', estimatedDeliveryDate: '2027-01-11', carrierName: 'Blue Dart', trackingNumber: 'BD-1',
  items: items.map(([line, shippedQuantity]) => ({ poId: PO, line, shippedQuantity })), ...overrides,
});
const order = () => asTenant(() => prisma.purchaseOrder.findFirst({ where: { id: PO }, include: { items: { orderBy: { line: 'asc' } } } }));
const confirmed = async () => (await order()).items.map((item) => (item.confirmedQuantity == null ? null : Number(item.confirmedQuantity)));
const listed = async (token) => (await request(app).get('/api/asns').set(auth(token))).body.asns;
const row = (item_no, quantity) => ({ item_no, deliv_date: '2027-01-11', quantity });

describe('the first shipment of an order', () => {
  it('acknowledges it, in the same SAP call that creates the delivery', async () => {
    const { token } = await setup();
    sapAnswers();
    expect((await order()).status).toBe('Open');

    const res = await ship(token, [[10, 5]], { acknowledgementNo: 'SO-7781' });

    expect(res.status).toBe(201);
    expect(await order()).toMatchObject({ status: 'Dispatched', acknowledgementNo: 'SO-7781', acknowledgedAt: expect.any(Date) });
    await work();
    expect(sent).toEqual([{
      po_number: '4500022886',
      vendor: '0000100045',
      acknowledgement: { acknowl_no: 'SO-7781', confirmations: [row('10', '5')] },
      shipment: { portal_asn: res.body.asn.id, confirmations: [row('10', '5')] },
    }]);
    const [asn] = await listed(token);
    expect(asn).toMatchObject({ sapInboundDelivery: '0180000121', sapDelivery: { state: 'confirmed' } });
  });

  it('needs no acknowledgement number', async () => {
    const { token } = await setup();
    sapAnswers();

    expect((await ship(token, [[10, 5]])).status).toBe(201);
    await work();

    expect(sent[0].acknowledgement).toEqual({ acknowl_no: '', confirmations: [row('10', '5')] });
  });

  it('refuses a number SAP has no room for', async () => {
    const { token } = await setup();
    expect((await ship(token, [[10, 5]], { acknowledgementNo: 'X'.repeat(21) })).status).toBe(400);
  });
});

describe('later shipments', () => {
  it('acknowledge only lines that have not shipped before, with the number already given', async () => {
    const { token } = await setup();
    sapAnswers();

    await ship(token, [[10, 5]], { acknowledgementNo: 'SO-7781' });
    await work();
    await ship(token, [[20, 3]], { acknowledgementNo: 'SO-OTHER' });
    await work();
    await ship(token, [[20, 5]]);
    await work();

    expect(sent[1].acknowledgement).toEqual({ acknowl_no: 'SO-7781', confirmations: [row('20', '3')] });
    // Line 20 is acknowledged already: SAP would replace the 3 with this 5.
    expect(sent[2]).not.toHaveProperty('acknowledgement');
    expect(sent[2].shipment.confirmations).toEqual([row('20', '5')]);
    expect(await confirmed()).toEqual([5, 3]);
  });

  it('on a mixed shipment, acknowledge just the new line', async () => {
    const { token } = await setup();
    sapAnswers();
    await ship(token, [[20, 3]]);
    await work();
    await ship(token, [[10, 5], [20, 5]]);
    await work();

    expect(sent[1].acknowledgement.confirmations).toEqual([row('10', '5')]);
    expect(sent[1].shipment.confirmations).toEqual([row('10', '5'), row('20', '5')]);
  });
});

describe('a shipment taken back', () => {
  it('gives its acknowledgement back when cancelled, so the next one acknowledges again', async () => {
    const { token } = await setup();
    sapAnswers();
    const { body: { asn } } = await ship(token, [[10, 5]], { acknowledgementNo: 'SO-TYPO' });
    await work();

    expect((await request(app).post(`/api/asns/${asn.id}/cancel`).set(auth(token)).send({ reason: 'x' })).status).toBe(200);
    expect(await confirmed()).toEqual([null, null]);
    expect((await listed(token))[0].sapDelivery).toBeNull();

    // Nothing is shipped now, so the number can be corrected.
    await ship(token, [[10, 4]], { acknowledgementNo: 'SO-7781' });
    await work();
    expect(sent.at(-1).acknowledgement).toEqual({ acknowl_no: 'SO-7781', confirmations: [row('10', '4')] });
  });

  it('gives it back when the buyer rejects it, and takes it again when it is resent', async () => {
    const { token } = await setup();
    await setTenantSettings({ 'shipments.asnApprovalRequired': true });
    const admin = await createTenantUser({ role: ROLES.CLIENT_ADMIN, email: 'ack-admin@example.com' });
    const { body: { asn } } = await ship(token, [[10, 5]]);
    expect((await listed(token))[0].sapDelivery).toEqual({ state: 'awaiting_approval' });

    await request(app).post(`/api/asns/${asn.id}/reject`).set(auth(admin.token)).send({ reason: 'Wrong quantity' });
    expect(await confirmed()).toEqual([null, null]);

    const resent = await request(app).put(`/api/asns/${asn.id}`).set(auth(token)).send({
      invoiceReference: 'INV/ACK/R', invoiceDate: '2026-11-19', invoiceValue: 100, carrierName: 'Blue Dart', trackingNumber: 'BD-1',
      items: [{ poId: PO, line: 20, shippedQuantity: 2 }],
    });
    expect(resent.status).toBe(200);
    expect(await confirmed()).toEqual([null, 2]);
  });
});

describe('what the supplier is told about SAP', () => {
  it('says it is being sent, then gives SAP\'s own reason for a refusal', async () => {
    const { token } = await setup();
    sapAnswers({ TYPE: 'E', MESSAGE: 'Quantity exceeds the open quantity of item 00010', MESSAGES: [] });
    await ship(token, [[10, 5]]);
    expect((await listed(token))[0].sapDelivery).toEqual({ state: 'sending' });

    await work();

    expect((await listed(token))[0].sapDelivery).toEqual({ state: 'refused', message: 'Quantity exceeds the open quantity of item 00010' });
  });

  it('does not call a connection problem a refusal, or show its text', async () => {
    const { token } = await setup();
    global.fetch = jest.fn(async () => { throw new Error('connect ECONNREFUSED 103.206.131.27:8081'); });
    await ship(token, [[10, 5]]);
    await work();

    expect((await listed(token))[0].sapDelivery).toEqual({ state: 'retrying' });
  });

  it('refuses a service order raised as ZSER, whose lines say category K, and offers nothing to ship', async () => {
    const supplier = await setup();
    await asTenant(() => prisma.purchaseOrder.update({ where: { clientId_id: { clientId: 'CLT-0001', id: PO } }, data: { docType: 'ZSER' } }));

    const listed = await request(app).get(`/api/pos/${PO}`).set(auth(supplier.token));
    expect((listed.body.po || listed.body).items.map((item) => item.openToShipQuantity)).toEqual([0, 0]);
    const res = await ship(supplier.token, [[10, 5]]);
    expect(res.status).toBe(400);
    expect(res.body.error || res.body.message).toMatch(/service line/);
  });
});
