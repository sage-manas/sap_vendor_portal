const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma, rawPrisma } = require('../db/prisma');
const { withoutTenantScope } = require('../utils/tenantContext');
const { registerVendor, asTenant, gstinFor } = require('./helpers');
const { invalidateSapAdapter } = require('../sap');

// ADR-0050: a supplier's acknowledgement says what they promise per line, and
// where the buyer's SAP connection can take it, it is written to the order as
// AB confirmations — SAP first, then the portal.
//
// Seeding note (AGENTS.md): the order and its SAP number, and the vendor's SAP
// code, are preconditions — the PO sweep and vendor approval produce them,
// and neither is under test. Every acknowledgement goes through the API.

const app = buildTestApp();
const auth = (token) => ({ Authorization: `Bearer ${token}` });

const BASE = 'http://103.206.131.27:8081';
const ZASN = `${BASE}/zasn/post?sap-client=800`;
const realFetch = global.fetch;

// A day well in the future, so the "not in the past" rule never trips on the
// date the suite happens to run.
const FUTURE = '2099-01-15';

const setup = async ({ sapPoNumber = '4500022886', sapVendorCode = '1120250081' } = {}) => {
  const a = await registerVendor(app, {
    vendorId: 'vendor_ack_a', companyName: 'Ack Supplier Pvt Ltd', gstin: gstinFor('27AAAAA6671A1Z'), pan: 'AAAAA6671A', email: 'ack-a@example.com',
  }, { onboarded: true });
  if (sapVendorCode) {
    await asTenant(() => prisma.vendor.updateMany({ where: { vendorId: 'vendor_ack_a' }, data: { sapVendorCode } }));
  }
  await asTenant(() => prisma.purchaseOrder.create({
    data: {
      id: 'PO-2026-ACK1',
      vendorId: 'vendor_ack_a',
      sapPoNumber,
      items: {
        create: [
          { clientId: 'CLT-0001', line: 10, materialCode: 'MAT-001', description: 'Hex bolts M8', quantity: 100, unitPrice: 10, netValue: 1000 },
          { clientId: 'CLT-0001', line: 20, materialCode: 'MAT-002', description: 'Washers M8', quantity: 50, unitPrice: 2, netValue: 100 },
        ],
      },
    },
  }));
  return a;
};

const acknowledge = (token, body) => {
  const req = request(app).put('/api/pos/PO-2026-ACK1/acknowledge').set(auth(token));
  return body === undefined ? req : req.send(body);
};

const order = () => asTenant(() => prisma.purchaseOrder.findFirst({
  where: { id: 'PO-2026-ACK1' },
  include: { items: { orderBy: { line: 'asc' } } },
}));

const lines = [
  { line: 10, deliveryDate: FUTURE, quantity: 100 },
  { line: 20, deliveryDate: FUTURE, quantity: 40 },
];

describe('acknowledging an order on the simulator', () => {
  it('still acknowledges with one click and no body, as a portal record', async () => {
    const a = await setup();

    const res = await acknowledge(a.token);

    expect(res.status).toBe(200);
    expect(res.body.po.status).toBe('Acknowledged');
    expect(res.body.sap).toEqual({ sent: false, warnings: [] });
  });

  it('writes the confirmation to SAP and keeps what was promised on each line', async () => {
    const a = await setup();

    const res = await acknowledge(a.token, { acknowledgementNo: 'SO-7781', lines });

    expect(res.status).toBe(200);
    expect(res.body.sap.sent).toBe(true);
    const po = await order();
    expect(po).toMatchObject({ status: 'Acknowledged', acknowledgementNo: 'SO-7781' });
    expect(po.items.map((item) => [item.line, item.confirmedDeliveryDate.toISOString().slice(0, 10), Number(item.confirmedQuantity)]))
      .toEqual([[10, FUTURE, 100], [20, FUTURE, 40]]);
    const log = await asTenant(() => prisma.sapLog.findFirst({ where: { name: 'ZPO_ACKNOWLEDGE', documentRef: '4500022886' } }));
    expect(log).toBeTruthy();
  });

  it('acknowledges an order SAP has not numbered yet in the portal alone', async () => {
    const a = await setup({ sapPoNumber: null });

    const res = await acknowledge(a.token, { lines });

    expect(res.status).toBe(200);
    expect(res.body.sap.sent).toBe(false);
    expect((await order()).items[0].confirmedQuantity).not.toBeNull();
  });
});

describe('what a supplier can promise', () => {
  it.each([
    ['a line the order does not have', { lines: [{ line: 30, deliveryDate: FUTURE, quantity: 1 }] }, /no line 30/],
    ['more than was ordered', { lines: [{ line: 20, deliveryDate: FUTURE, quantity: 51 }] }, /at most 50/],
    ['a date already past', { lines: [{ line: 10, deliveryDate: '2020-01-01', quantity: 1 }] }, /cannot be in the past/],
  ])('refuses %s, and leaves the order open', async (_, body, message) => {
    const a = await setup();

    const res = await acknowledge(a.token, body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
    expect((await order()).status).toBe('Open');
  });

  it('refuses the same line twice', async () => {
    const a = await setup();

    const res = await acknowledge(a.token, { lines: [lines[0], lines[0]] });

    expect(res.status).toBe(400);
  });

  it('refuses a reference longer than SAP keeps (EKPO-LABNR, 20 characters)', async () => {
    const a = await setup();

    expect((await acknowledge(a.token, { acknowledgementNo: 'X'.repeat(21), lines })).status).toBe(400);
  });
});

describe('acknowledging an order on a connection that writes to SAP', () => {
  let answer;

  const connect = async (config = { poAcknowledgePath: '/zasn/post' }) => {
    await withoutTenantScope(() => rawPrisma.sapConnection.create({
      data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 's4_odata', config: { baseUrl: BASE, sapClient: '800', ...config } },
    }));
    invalidateSapAdapter();
  };

  beforeEach(() => {
    answer = {
      TYPE: 'S',
      MESSAGE: 'PO Confirmation Updated Successfully',
      PO_NUMBER: '4500022886',
      MESSAGES: [
        { TYPE: 'S', MESSAGE: 'Standard PO 4500022886 changed' },
        { TYPE: 'W', MESSAGE: 'Delivery date: next workday is 21.12.2026' },
      ],
    };
    global.fetch = jest.fn(async (url, options = {}) => {
      if (url === ZASN && options.method === 'POST') {
        return { ok: true, status: 200, statusText: 'OK', headers: { get: () => null, getSetCookie: () => [] }, text: async () => JSON.stringify(answer) };
      }
      throw new Error(`unexpected SAP call: ${url}`);
    });
  });

  afterEach(() => {
    global.fetch = realFetch;
    invalidateSapAdapter();
  });

  const sent = () => global.fetch.mock.calls
    .filter(([url]) => url === ZASN)
    .map(([, options]) => JSON.parse(options.body));

  it('sends the acknowledgement block, and passes SAP\'s warnings back', async () => {
    const a = await setup();
    await connect();

    const res = await acknowledge(a.token, { acknowledgementNo: 'SO-7781', lines });

    expect(res.status).toBe(200);
    expect(res.body.sap).toEqual({ sent: true, warnings: ['Delivery date: next workday is 21.12.2026'] });
    expect(sent()).toEqual([{
      po_number: '4500022886',
      vendor: '1120250081',
      acknowledgement: {
        acknowl_no: 'SO-7781',
        confirmations: [
          { item_no: '10', deliv_date: FUTURE, quantity: '100' },
          { item_no: '20', deliv_date: FUTURE, quantity: '40' },
        ],
      },
    }]);
    expect((await order()).status).toBe('Acknowledged');
  });

  it('asks for dates when none were given, and sends nothing', async () => {
    const a = await setup();
    await connect();

    const res = await acknowledge(a.token);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/delivery date and quantity for each line/);
    expect(global.fetch).not.toHaveBeenCalled();
    expect((await order()).status).toBe('Open');
  });

  it('leaves the order open, and says why, when SAP refuses', async () => {
    const a = await setup();
    await connect();
    answer = { TYPE: 'E', MESSAGE: 'PO Confirmation Failed', MESSAGES: [{ TYPE: 'E', MESSAGE: 'Confirmation category AB is not allowed for item 00010' }] };

    const res = await acknowledge(a.token, { lines });

    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/Confirmation category AB is not allowed for item 00010/);
    const po = await order();
    expect(po.status).toBe('Open');
    expect(po.items.every((item) => item.confirmedQuantity === null)).toBe(true);
    const log = await asTenant(() => prisma.sapLog.findFirst({ where: { name: 'ZPO_ACKNOWLEDGE', status: 'FAILED' } }));
    expect(log).toBeTruthy();
  });

  it('stays a portal record on a connection with no acknowledgement path', async () => {
    const a = await setup();
    await connect({});

    const res = await acknowledge(a.token, { lines });

    expect(res.status).toBe(200);
    expect(res.body.sap.sent).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('stays a portal record for a supplier SAP has no vendor code for', async () => {
    const a = await setup({ sapVendorCode: null });
    await connect();

    const res = await acknowledge(a.token, { lines });

    expect(res.status).toBe(200);
    expect(res.body.sap.sent).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
