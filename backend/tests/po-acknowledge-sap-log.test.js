// Acknowledging an order is a portal-only record: the supplier is telling the
// buying team, in the portal, and SAP is told nothing. It used to PATCH an
// extension field on the SAP order when a connection named one, and the
// simulator logged an RFC_PO_ACKNOWLEDGE call every time (issue #351 is the
// history of that log claiming calls that were never made).
//
// The simulator is the connection under test because it logs every call it is
// handed: no SapLog row here means the adapter was never asked.
const request = require('supertest');
const buildTestApp = require('./testApp');
const { registerVendor, gstinFor } = require('./helpers');
const { prisma } = require('../db/prisma');
const { runWithTenant } = require('../utils/tenantContext');

const app = buildTestApp();

// Orders reach the portal from SAP's ledger via the sweep; there is no API
// that creates one, so the order is seeded.
const seedPO = (vendorId) => runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
  data: {
    id: 'PO-ACK-1',
    sapPoNumber: '4500022854',
    vendorId,
    buyerName: 'Test Buyer',
    status: 'Open',
    createdDate: new Date('2026-09-25'),
    items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-0001', description: 'Steel pipe', quantity: 5, grnQuantity: 0, unitPrice: 10000, netValue: 50000 }] },
  },
}));

describe('PUT /api/pos/:id/acknowledge', () => {
  it('records the acknowledgement in the portal and tells SAP nothing', async () => {
    const { token, vendor } = await registerVendor(app, { vendorId: 'vendor_ack_1', email: 'vendor-ack-1@example.com', gstin: gstinFor('27AAAAA0021A1Z') }, { onboarded: true });
    await seedPO(vendor.vendorId);

    const res = await request(app).put('/api/pos/PO-ACK-1/acknowledge').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.po.status).toBe('Acknowledged');
    expect(res.body.message).toBe('Purchase Order acknowledged successfully');
    // No "was SAP updated?" flag: the answer is always no, so there is nothing to report.
    expect(res.body).not.toHaveProperty('sapWritten');

    const logs = await runWithTenant('CLT-0001', () => prisma.sapLog.findMany({}));
    expect(logs).toHaveLength(0);
  });
});
