const request = require('supertest');
const buildTestApp = require('./testApp');
const { prisma, rawPrisma } = require('../db/prisma');
const { registerVendor, createTenantUser, createOperatorSession, asTenant, setTenantSettings, gstinFor } = require('./helpers');
const { withoutTenantScope } = require('../utils/tenantContext');
const { settingValue } = require('../config/tenantSettings');
const { getSapAdapterForClient } = require('../sap');
const createInboundDelivery = require('../jobs/handlers/createInboundDelivery');
const { ROLES } = require('../config/roles');

// Shipment notices (features.asn) and PO acknowledgement
// (features.poAcknowledgement) are on hold: off unless a workspace turns them
// on. Off, what exists is frozen — readable, but nothing can create, change,
// cancel, approve, reject or retry it — and SAP is told nothing new.
//
// Seeding note (AGENTS.md): the purchase order and the SAP numbers are
// preconditions. Shipments are produced through the API while the feature is
// on, then the workspace switches it off through the settings registry.

const app = buildTestApp();
const auth = (token) => ({ Authorization: `Bearer ${token}` });

const setup = async () => {
  const supplier = await registerVendor(app, {
    vendorId: 'vendor_hold_a', companyName: 'Hold Supplier Pvt Ltd', gstin: gstinFor('27AAAAA5551A1Z'), pan: 'AAAAA5551A', email: 'hold-a@example.com',
  }, { onboarded: true });
  await asTenant(() => prisma.vendor.updateMany({ where: { vendorId: 'vendor_hold_a' }, data: { sapVendorCode: '1120250099' } }));
  await asTenant(() => prisma.purchaseOrder.create({
    data: {
      id: 'PO-2026-HLD1', vendorId: 'vendor_hold_a', sapPoNumber: '4500029999',
      items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-001', description: 'Hex bolts', quantity: 100, unitPrice: 10, netValue: 1000, plant: '1100' }] },
    },
  }));
  const admin = await createTenantUser({ role: ROLES.CLIENT_ADMIN, email: 'hold-admin@example.com' });
  return { supplier, admin };
};

let invoiceSeq = 0;
const shipment = (quantity = 10) => ({
  invoiceReference: `INV/HLD/${(invoiceSeq += 1)}`,
  invoiceDate: new Date().toISOString(),
  invoiceValue: 1180,
  carrierName: 'Safexpress',
  trackingNumber: 'LR1',
  items: [{ poId: 'PO-2026-HLD1', line: 10, shippedQuantity: quantity }],
});
const ship = (token, quantity) => request(app).post('/api/asns').set(auth(token)).send(shipment(quantity));

const asnRow = (id) => asTenant(() => prisma.aSN.findFirst({ where: { id }, include: { items: true } }));
const poRow = () => asTenant(() => prisma.purchaseOrder.findFirst({ where: { id: 'PO-2026-HLD1' }, include: { items: true } }));

describe('the defaults', () => {
  it('are off for a workspace that never set them', () => {
    const client = { featureFlags: {}, settings: {} };

    expect(settingValue(client, 'features.asn')).toBe(false);
    expect(settingValue(client, 'features.poAcknowledgement')).toBe(false);
  });
});

describe('shipment notices switched off', () => {
  it('refuses a new shipment on every route that makes one', async () => {
    const { supplier } = await setup();
    await setTenantSettings({ 'features.asn': false });

    expect((await ship(supplier.token)).status).toBe(404);
    expect((await request(app).post('/api/pos/PO-2026-HLD1/asn').set(auth(supplier.token))
      .send({ ...shipment(), items: [{ line: 10, shippedQuantity: 10 }] })).status).toBe(404);
    expect((await request(app).get('/api/asn-drafts').set(auth(supplier.token))).status).toBe(404);
    expect((await request(app).post('/api/asn-drafts').set(auth(supplier.token)).send({ poId: 'PO-2026-HLD1', payload: {} })).status).toBe(404);
    expect(await asTenant(() => prisma.aSN.count())).toBe(0);
  });

  it('freezes a shipment waiting for approval: no approve, reject, change or cancel', async () => {
    const { supplier, admin } = await setup();
    const sent = await ship(supplier.token);
    expect(sent.body.asn.status).toBe('Pending Approval');
    await setTenantSettings({ 'features.asn': false });
    const { id } = sent.body.asn;

    expect((await request(app).post(`/api/asns/${id}/approve`).set(auth(admin.token))).status).toBe(404);
    expect((await request(app).post(`/api/asns/${id}/reject`).set(auth(admin.token)).send({ reason: 'Wrong invoice' })).status).toBe(404);
    expect((await request(app).post(`/api/asns/${id}/retry`).set(auth(admin.token))).status).toBe(404);
    expect((await request(app).put(`/api/asns/${id}`).set(auth(supplier.token)).send(shipment(5))).status).toBe(404);
    expect((await request(app).post(`/api/asns/${id}/cancel`).set(auth(supplier.token)).send({ reason: 'Not sent' })).status).toBe(404);
    expect((await request(app).post(`/api/pos/PO-2026-HLD1/asn/${id}/cancel`).set(auth(supplier.token)).send({ reason: 'Not sent' })).status).toBe(404);

    expect((await asnRow(id)).status).toBe('Pending Approval');
  });

  it('still shows the shipments that exist, to the supplier and the workspace', async () => {
    const { supplier, admin } = await setup();
    const sent = await ship(supplier.token);
    await setTenantSettings({ 'features.asn': false });

    const own = await request(app).get('/api/asns').set(auth(supplier.token));
    expect(own.status).toBe(200);
    expect(own.body.asns.map((asn) => asn.id)).toContain(sent.body.asn.id);
    expect((await request(app).get('/api/pos/PO-2026-HLD1/asn').set(auth(supplier.token))).status).toBe(200);
    expect((await request(app).get('/api/asns/monitor').set(auth(admin.token))).status).toBe(200);
  });

  it('creates no inbound delivery in SAP for a shipment it had not reached yet, and says why', async () => {
    const { supplier } = await setup();
    await setTenantSettings({ 'shipments.asnApprovalRequired': false });
    const sent = await ship(supplier.token);
    expect(sent.body.asn.status).toBe('Submitted');
    await setTenantSettings({ 'features.asn': false });

    const run = asTenant(async () => createInboundDelivery({
      job: { clientId: 'CLT-0001', args: { asnId: sent.body.asn.id }, createdAt: new Date() },
      adapter: await getSapAdapterForClient('CLT-0001'),
    }));

    await expect(run).rejects.toThrow(/switched off/);
    expect((await asnRow(sent.body.asn.id)).sapInboundDelivery).toBeNull();
  });
});

describe('PO acknowledgement switched off', () => {
  it('refuses to acknowledge an order', async () => {
    const { supplier } = await setup();
    await setTenantSettings({ 'features.poAcknowledgement': false });

    expect((await request(app).put('/api/pos/PO-2026-HLD1/acknowledge').set(auth(supplier.token))).status).toBe(404);
    expect((await poRow()).acknowledgedAt).toBeNull();
  });

  it('lets a first shipment through without acknowledging the order', async () => {
    const { supplier } = await setup();
    await setTenantSettings({ 'features.poAcknowledgement': false });

    const sent = await ship(supplier.token, 10);

    expect(sent.status).toBe(201);
    const po = await poRow();
    expect(po.acknowledgedAt).toBeNull();
    expect(po.items[0].confirmedQuantity).toBeNull();
    expect((await asnRow(sent.body.asn.id)).items.every((item) => !item.acknowledges)).toBe(true);
  });

  it('keeps what a shipment acknowledged before, when that shipment is changed', async () => {
    const { supplier } = await setup();
    const sent = await ship(supplier.token, 10);
    expect((await asnRow(sent.body.asn.id)).items[0].acknowledges).toBe(true);
    await setTenantSettings({ 'features.poAcknowledgement': false });

    const changed = await request(app).put(`/api/asns/${sent.body.asn.id}`).set(auth(supplier.token)).send(shipment(20));

    expect(changed.status).toBe(200);
    expect((await asnRow(sent.body.asn.id)).items[0].acknowledges).toBe(true);
    expect((await poRow()).acknowledgedAt).not.toBeNull();
  });
});

describe('what a signed-in screen is told', () => {
  it('reports both switches on the session', async () => {
    const { supplier } = await setup();
    await setTenantSettings({ 'features.asn': false, 'features.poAcknowledgement': true });

    const me = await request(app).get('/api/auth/me').set(auth(supplier.token));

    expect(me.body.workspace.features).toMatchObject({ asn: false, poAcknowledgement: true });
  });
});

// The hold is the platform's to lift (ADR-0052): a workspace admin can neither
// see the switches on the settings screen nor set them through its API.
describe('who can switch them', () => {
  it('is not the workspace: its settings screen does not list them and its save refuses them', async () => {
    await setup();
    const admin = await createTenantUser({ role: ROLES.CLIENT_ADMIN, email: 'hold-settings@example.com' });

    const screen = await request(app).get('/api/workspace/settings').set(auth(admin.token));
    const keys = screen.body.groups.flatMap((group) => group.settings.map((setting) => setting.key));
    expect(keys).not.toContain('features.asn');
    expect(keys).not.toContain('features.poAcknowledgement');

    const res = await request(app).patch('/api/workspace/settings').set(auth(admin.token))
      .send({ settings: { 'features.asn': false, 'features.poAcknowledgement': false } });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.errors)).toEqual(expect.arrayContaining(['features.asn', 'features.poAcknowledgement']));
  });

  it('is a platform operator, through the tenant configuration, and it is audited', async () => {
    const { supplier } = await setup();
    await setTenantSettings({ 'features.asn': false });
    const { token } = await createOperatorSession();

    const res = await request(app).put('/api/platform/tenants/CLT-0001').set(auth(token)).send({ featureFlags: { asn: true } });

    expect(res.status).toBe(200);
    expect(res.body.tenant.featureFlags).toMatchObject({ asn: true, poAcknowledgement: true });
    expect((await ship(supplier.token)).status).toBe(201);
    const audit = await withoutTenantScope(() => rawPrisma.auditLog.findFirst({ where: { action: 'tenant.updated' }, orderBy: { at: 'desc' } }));
    expect(JSON.stringify(audit.meta)).toMatch(/featureFlags/);
  });
});
