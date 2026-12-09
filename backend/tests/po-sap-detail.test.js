const request = require('supertest');
const buildTestApp = require('./testApp');
const { registerVendor, gstinFor } = require('./helpers');
const { prisma } = require('../db/prisma');
const { runWithTenant } = require('../utils/tenantContext');

// GET /api/pos/:id/sap-detail reads one order live from SAP (zpo_grn/Detail on
// a real system) for the order's detail page. Against the mock driver here; the
// live payload's mapping is pinned in sap-read-contracts.test.js.
//
// The orders are seeded: purchase orders come from SAP's ledger via the sweep,
// not from any API a supplier calls, so there is no API to create one through.

const app = buildTestApp();

const seedPO = (overrides = {}) =>
  runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
    data: {
      id: overrides.id || 'PO-2026-0101',
      sapPoNumber: overrides.sapPoNumber === undefined ? '4500020101' : overrides.sapPoNumber,
      vendorId: overrides.vendorId,
      buyerName: 'Test Buyer',
      status: 'Open',
      createdDate: new Date('2026-01-10'),
      items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-3849', description: 'Steel Pipe', quantity: 10, grnQuantity: 0, unitPrice: 100, netValue: 1000 }] },
    },
  }));

describe('GET /api/pos/:id/sap-detail', () => {
  it('answers SAP\'s view of the supplier\'s own order, by portal id or by SAP number', async () => {
    const { token, vendor } = await registerVendor(app, { vendorId: 'vendor_sapdetail_1', email: 'vendor-sapdetail-1@example.com', gstin: gstinFor('27AAAAA0011A1Z') }, { onboarded: true });
    await seedPO({ vendorId: vendor.vendorId });

    const byId = await request(app).get('/api/pos/PO-2026-0101/sap-detail').set('Authorization', `Bearer ${token}`);
    expect(byId.status).toBe(200);
    expect(byId.body.order).toMatchObject({
      poNumber: '4500020101',
      lines: [expect.objectContaining({ line: 10, description: 'Steel Pipe', orderedQuantity: 10, netAmount: 1000 })],
    });

    const bySapNumber = await request(app).get('/api/pos/4500020101/sap-detail').set('Authorization', `Bearer ${token}`);
    expect(bySapNumber.status).toBe(200);
    expect(bySapNumber.body.order.poNumber).toBe('4500020101');
  });

  it('does not show one supplier another supplier\'s order', async () => {
    const owner = await registerVendor(app, { vendorId: 'vendor_sapdetail_2', email: 'vendor-sapdetail-2@example.com', gstin: gstinFor('27AAAAA0012A1Z') }, { onboarded: true });
    const other = await registerVendor(app, { vendorId: 'vendor_sapdetail_3', email: 'vendor-sapdetail-3@example.com', gstin: gstinFor('27AAAAA0013A1Z') }, { onboarded: true });
    await seedPO({ vendorId: owner.vendor.vendorId, id: 'PO-2026-0102', sapPoNumber: '4500020102' });

    const byId = await request(app).get('/api/pos/PO-2026-0102/sap-detail').set('Authorization', `Bearer ${other.token}`);
    expect(byId.status).toBe(404);
    // The SAP number is not a way round the portal's scoping: this supplier
    // has no SAP vendor code, so nothing can prove the order is theirs.
    const bySapNumber = await request(app).get('/api/pos/4500020102/sap-detail').set('Authorization', `Bearer ${other.token}`);
    expect(bySapNumber.status).toBe(404);
  });

  it('answers order null for an order SAP has not numbered yet, without asking SAP', async () => {
    const { token, vendor } = await registerVendor(app, { vendorId: 'vendor_sapdetail_4', email: 'vendor-sapdetail-4@example.com', gstin: gstinFor('27AAAAA0014A1Z') }, { onboarded: true });
    await seedPO({ vendorId: vendor.vendorId, id: 'PO-2026-0104', sapPoNumber: null });

    const res = await request(app).get('/api/pos/PO-2026-0104/sap-detail').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ order: null });
  });
});
