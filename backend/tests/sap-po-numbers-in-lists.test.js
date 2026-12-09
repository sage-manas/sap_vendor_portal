const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma } = require('../db/prisma');
const { registerVendor, createTenantUser, asTenant, gstinFor } = require('./helpers');
const { ROLES } = require('../config/roles');

// A receipt, a shipment or an invoice names its order by `poId`, the portal's
// own key ('PO-2026-0010'). Nobody knows an order by that: the supplier's copy
// of the PO, their books and the buyer's ME23N all carry SAP's number
// (4500022828). So each of those rows also carries the order's `sapPoNumber`
// (utils/poNumbers.js) — but only for an order SAP has confirmed, because a
// number shown is either SAP's or plainly not (invariant I5,
// docs/04-sap-runtime-engineering-plan.md).
//
// Seeding note (AGENTS.md): the orders, receipts, shipments and invoices below
// are preconditions. What is under test is what the GET endpoints say about
// them; how SAP confirms an order is covered by the sweep's own suites
// (sweep-purchase-orders-reconcile.test.js, po-sap-status.test.js).

const app = buildTestApp();
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const VENDOR = { vendorId: 'vendor_po_numbers', gstin: gstinFor('27AAAAA4441A1Z'), pan: 'AAAAA4441A' };

// One order SAP confirmed, one whose confirmation is still pending (it holds
// a number SAP has not agreed to yet), one SAP has never numbered.
const ORDERS = [
  { id: 'PO-2026-CONF', sapPoNumber: '4500022828', sapDocNumber: '4500022828', sapSyncState: 'synced' },
  { id: 'PO-2026-PEND', sapPoNumber: '4500022829', sapSyncState: 'pending' },
  { id: 'PO-2026-LOCL', sapPoNumber: null, sapSyncState: 'local' },
];

const seed = (vendorId) => asTenant(async () => {
  for (const order of ORDERS) {
    await prisma.purchaseOrder.create({ data: { ...order, vendorId } });
    await prisma.invoice.create({
      data: {
        id: `INV-${order.id}`, poId: order.id, vendorId,
        invoiceNumber: `INV/${order.id.slice(-4)}`, invoiceDate: new Date(),
        subTotal: 100, taxAmount: 18, totalAmount: 118,
        // grnId and invoicePlanRef are mutually exclusive (a CHECK); the
        // plan-raised shape avoids a PO -> ASN -> GRN chain, as in
        // supplier-names-in-lists.test.js.
        invoicePlanRef: { line: 10, planLineNumber: 1, planType: 'Periodic', settlementDate: new Date().toISOString() },
      },
    });
  }

  await prisma.gRN.create({
    data: {
      id: 'GRN-2026-5000001234', poId: 'PO-2026-CONF', vendorId,
      sapMigoDoc: '5000001234', postingDate: new Date(), sapDocNumber: '5000001234', sapSyncState: 'synced',
    },
  });

  // One shipment carrying lines of two orders (ASN design V2): each line
  // names its own order, and each is resolved on its own.
  await prisma.aSN.create({
    data: {
      id: 'ASN-PONUM-1', poId: 'PO-2026-CONF', vendorId,
      shipDate: new Date(), estimatedDeliveryDate: new Date(),
      items: {
        create: [
          { clientId: 'CLT-0001', poId: 'PO-2026-CONF', line: 10, materialCode: 'MAT-001', shippedQuantity: 1 },
          { clientId: 'CLT-0001', poId: 'PO-2026-PEND', line: 10, materialCode: 'MAT-002', shippedQuantity: 1 },
        ],
      },
    },
  });
});

const byPoId = (rows) => Object.fromEntries(rows.map((row) => [row.poId, row]));

describe('documents name their order by SAP\'s number', () => {
  let supplierToken;
  let staffToken;

  beforeEach(async () => {
    ({ token: supplierToken } = await registerVendor(app, VENDOR, { onboarded: true }));
    await seed(VENDOR.vendorId);
    ({ token: staffToken } = await createTenantUser({ role: ROLES.CLIENT_ADMIN }));
  });

  it('GET /api/invoices carries the order\'s SAP number only once SAP confirmed it', async () => {
    const res = await request(app).get('/api/invoices').set(auth(supplierToken)).query({ limit: 100 });

    expect(res.status).toBe(200);
    const rows = byPoId(res.body.invoices);
    expect(rows['PO-2026-CONF'].sapPoNumber).toBe('4500022828');
    // A number SAP has not confirmed is not shown as if it had (I5).
    expect(rows['PO-2026-PEND'].sapPoNumber).toBeNull();
    expect(rows['PO-2026-LOCL'].sapPoNumber).toBeNull();
    // The key the API and routes address the order by is still there.
    expect(rows['PO-2026-CONF'].poId).toBe('PO-2026-CONF');
  });

  it('GET /api/invoices/:id carries it too', async () => {
    const res = await request(app).get('/api/invoices/INV-PO-2026-CONF').set(auth(supplierToken));

    expect(res.status).toBe(200);
    expect(res.body.sapPoNumber).toBe('4500022828');
  });

  it('GET /api/grns and /api/grns/:id carry it', async () => {
    const list = await request(app).get('/api/grns').set(auth(supplierToken)).query({ limit: 100 });
    const one = await request(app).get('/api/grns/GRN-2026-5000001234').set(auth(supplierToken));

    expect(list.status).toBe(200);
    expect(list.body.grns[0].sapPoNumber).toBe('4500022828');
    expect(one.status).toBe(200);
    expect(one.body.sapPoNumber).toBe('4500022828');
  });

  it('GET /api/asns carries it on the shipment and on each line, per line\'s own order', async () => {
    const res = await request(app).get('/api/asns').set(auth(supplierToken));

    expect(res.status).toBe(200);
    const [asn] = res.body.asns;
    expect(asn.sapPoNumber).toBe('4500022828');
    const lines = byPoId(asn.items);
    expect(lines['PO-2026-CONF'].sapPoNumber).toBe('4500022828');
    expect(lines['PO-2026-PEND'].sapPoNumber).toBeNull();
  });

  it('GET /api/pos/:id/asn carries it', async () => {
    const res = await request(app).get('/api/pos/PO-2026-CONF/asn').set(auth(supplierToken));

    expect(res.status).toBe(200);
    expect(res.body[0].sapPoNumber).toBe('4500022828');
  });

  it('the workspace lists carry it for tenant staff', async () => {
    const invoices = await request(app).get('/api/invoices').set(auth(staffToken)).query({ limit: 100 });
    const asns = await request(app).get('/api/asns').set(auth(staffToken));

    expect(byPoId(invoices.body.invoices)['PO-2026-CONF'].sapPoNumber).toBe('4500022828');
    expect(asns.body.asns.find((asn) => asn.id === 'ASN-PONUM-1').sapPoNumber).toBe('4500022828');
  });
});
