// Discovery sweeps — Phase 4 of docs/04-sap-runtime-engineering-plan.md.
const request = require('supertest');
const { prisma, rawPrisma } = require('../db/prisma');
const { runWithTenant, withoutTenantScope } = require('../utils/tenantContext');
const { buildTransientAdapter } = require('../sap');
const sweepPurchaseOrders = require('../jobs/handlers/sweepPurchaseOrders');
const sweepPayments = require('../jobs/handlers/sweepPayments');
const sweepQuotations = require('../jobs/handlers/sweepQuotations');
const buildTestApp = require('./testApp');
const { seedClient, registerVendor, onboardVendor } = require('./helpers');

const seedVendor = (clientId, vendorId, sapVendorCode) => runWithTenant(clientId, () => prisma.vendor.create({
  data: {
    vendorId, sapVendorCode,
    companyName: `${vendorId} Pvt Ltd`,
    gstin: `27AAAAA${vendorId.slice(-4).padStart(4, '0')}A1Z${vendorId.length % 10}`,
    pan: `AAAAA${vendorId.slice(-4).padStart(4, '0')}A`,
    email: `${vendorId}@example.com`,
  },
}));

const discoveryPo = (sapPoNumber, overrides = {}) => ({
  sapPoNumber,
  buyerName: 'SAP System Procurement',
  currency: 'INR',
  plant: '1000',
  items: [{ line: 10, materialCode: 'MAT-1', description: 'Widget', quantity: 10, grnQuantity: 0, unitPrice: 50, netValue: 500, uom: 'EA' }],
  ...overrides,
});

const runSweep = (clientId, discoveries, extraConfig = {}) => runWithTenant(clientId, () => sweepPurchaseOrders({
  job: { clientId, args: {} },
  adapter: buildTransientAdapter({ clientId, driver: 'mock', config: { discoveries, ...extraConfig }, secrets: {} }),
}));

describe('sweepPurchaseOrders discovery', () => {
  it('creates a PurchaseOrder for an SAP order the portal never awarded', async () => {
    await seedVendor('CLT-0001', 'vendor_sweep_1', 'VEN0001');

    await runSweep('CLT-0001', { po: [discoveryPo('4500098001')] });

    const po = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({
      where: { sapPoNumber: '4500098001' }, include: { items: true },
    }));
    expect(po).toBeTruthy();
    expect(po.sapSyncState).toBe('synced');
    expect(po.sapDocNumber).toBe('4500098001');
    expect(po.vendorId).toBe('vendor_sweep_1');
    expect(po.items).toHaveLength(1);
    expect(po.status).toBe('Open'); // grnQuantity 0 < quantity 10
  });

  // Issue #62: a supplier can trade with several company codes in the same
  // SAP client, and the Z endpoint this sweep reads has no company-code
  // filter of its own — it answers everything on the vendor code alone. The
  // tenant declares which company codes are actually theirs
  // (config.companyCodes), and an order outside that set must never be
  // imported, whatever SAP hands back for the same vendor.
  it('imports only the declared company code when a sweep returns two', async () => {
    await seedVendor('CLT-0001', 'vendor_sweep_cc', 'VEN00CC');

    await runSweep(
      'CLT-0001',
      {
        po: [
          discoveryPo('4500098010', { companyCode: '1000' }),
          discoveryPo('4500098011', { companyCode: '2000' }),
        ],
      },
      { companyCodes: '1000' },
    );

    const owned = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({ where: { sapPoNumber: '4500098010' } }));
    const outOfScope = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({ where: { sapPoNumber: '4500098011' } }));

    expect(owned).toBeTruthy();
    expect(owned.companyCode).toBe('1000');
    expect(outOfScope).toBeNull();
  });

  it('infers Delivered when SAP already shows every line fully received', async () => {
    await seedVendor('CLT-0001', 'vendor_sweep_2', 'VEN0002');

    await runSweep('CLT-0001', {
      po: [discoveryPo('4500098002', {
        items: [{ line: 10, materialCode: 'MAT-1', description: 'Widget', quantity: 10, grnQuantity: 10, unitPrice: 50, netValue: 500, uom: 'EA' }],
      })],
    });

    const po = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({ where: { sapPoNumber: '4500098002' } }));
    expect(po.status).toBe('Delivered');
  });

  it('a repeated sweep over identical data creates nothing new (idempotent) and advances quietTicks', async () => {
    await seedVendor('CLT-0001', 'vendor_sweep_3', 'VEN0003');
    const discoveries = { po: [discoveryPo('4500098003')] };
    const cursorKey = { clientId_feed_vendorCode: { clientId: 'CLT-0001', feed: 'po', vendorCode: 'VEN0003' } };

    // Adaptive polling (jobs/adaptivePolling.js, tested on its own in
    // sap-adaptive-polling.test.js) correctly refuses to re-sweep a vendor
    // before its lane's interval has elapsed — which two synchronous calls
    // in a test never do. Backdating lastRunAt between sweeps is what makes
    // "due again" true without waiting real minutes, isolating the
    // fingerprint behaviour under test from that separately-tested gating.
    const forceDue = () => withoutTenantScope(() => rawPrisma.sapSyncCursor.updateMany({
      where: { clientId: 'CLT-0001', feed: 'po', vendorCode: 'VEN0003' },
      data: { lastRunAt: new Date(Date.now() - 24 * 3600 * 1000) },
    }));

    // Sweep 1 discovers and creates the PO — local state itself changes (one
    // more PO now exists to echo back), so its own response necessarily
    // differs from a sweep with nothing local yet. Sweep 2 is where local
    // state first stabilises (the PO already exists both times), so that's
    // the pair a "nothing changed" comparison has to be made across.
    await runSweep('CLT-0001', discoveries);
    await forceDue();
    await runSweep('CLT-0001', discoveries);
    const afterSecond = await withoutTenantScope(() => rawPrisma.sapSyncCursor.findUnique({ where: cursorKey }));

    await forceDue();
    await runSweep('CLT-0001', discoveries);
    const afterThird = await withoutTenantScope(() => rawPrisma.sapSyncCursor.findUnique({ where: cursorKey }));

    const count = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.count({ where: { sapPoNumber: '4500098003' } }));
    expect(count).toBe(1); // no duplicate, across all three sweeps

    expect(afterThird.quietTicks).toBe(afterSecond.quietTicks + 1); // truly nothing changed between sweep 2 and 3
  });

  it('a discovered PO for a vendor with no SAP code is never looked at — nothing is created', async () => {
    await seedVendor('CLT-0001', 'vendor_sweep_nocode', null);

    await runSweep('CLT-0001', { po: [discoveryPo('4500098099')] });

    const po = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({ where: { sapPoNumber: '4500098099' } }));
    expect(po).toBeNull();
  });

  it('correlates an existing (portal-awarded, not yet synced) PO instead of creating a duplicate', async () => {
    await seedVendor('CLT-0001', 'vendor_sweep_4', 'VEN0004');
    // No discoveries needed here: the mock driver echoes back *any* local PO
    // it's handed (see vendorPoGrnDisplay's own pos.map — this is the same
    // mock-only poId correlation getSapPoStatus's backfill already relies
    // on), so a portal-awarded, unsynced PO alone is enough to exercise the
    // correlate-not-duplicate path.
    await runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
      data: {
        id: 'PO-SWEEP-EXISTING', vendorId: 'vendor_sweep_4', status: 'Dispatched', sapSyncState: 'pending',
        items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-1', description: 'Widget', quantity: 10, grnQuantity: 0, unitPrice: 50, netValue: 500, uom: 'EA' }] },
      },
    }));

    await runSweep('CLT-0001', {});

    const rows = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findMany({ where: { vendorId: 'vendor_sweep_4' } }));
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('PO-SWEEP-EXISTING');
    expect(rows[0].sapSyncState).toBe('synced');
    expect(rows[0].sapPoNumber).toBeTruthy();
  });

  // Issue #315: an order is imported only when the parties SAP reports on it
  // are this tenant and this vendor.
  describe('order parties', () => {
    const setTenantGstin = (gstin) => withoutTenantScope(() => rawPrisma.client.update({ where: { clientId: 'CLT-0001' }, data: { gstin } }));
    const found = (sapPoNumber) => runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({ where: { sapPoNumber } }));

    it('refuses an order whose reported seller is a different vendor code', async () => {
      await seedVendor('CLT-0001', 'vendor_party_1', 'VENP001');
      await runSweep('CLT-0001', { po: [discoveryPo('4500098201', { vendorCode: 'VENP999' })] });
      expect(await found('4500098201')).toBeNull();
    });

    it('accepts the same seller code with SAP\'s zero padding', async () => {
      await seedVendor('CLT-0001', 'vendor_party_2', '10423');
      await runSweep('CLT-0001', { po: [discoveryPo('4500098202', { vendorCode: '0000010423' })] });
      expect(await found('4500098202')).toBeTruthy();
    });

    // Issue #350: SAP reports the seller's GSTIN on every row. Same PAN rule as
    // the buyer — characters 3-12 identify the legal entity.
    it('refuses an order whose seller GSTIN is another legal entity\'s', async () => {
      const vendor = await seedVendor('CLT-0001', 'vendor_party_7', 'VENP007');
      expect(vendor.gstin).not.toContain('AAACX9999K');
      await runSweep('CLT-0001', { po: [discoveryPo('4500098207', { vendorGstin: '27AAACX9999K1Z8' })] });
      expect(await found('4500098207')).toBeNull();
    });

    it('accepts the vendor\'s own registration in another state (same PAN)', async () => {
      const vendor = await seedVendor('CLT-0001', 'vendor_party_8', 'VENP008');
      const otherState = `29${vendor.gstin.slice(2)}`;
      await runSweep('CLT-0001', { po: [discoveryPo('4500098208', { vendorGstin: otherState })] });
      expect(await found('4500098208')).toBeTruthy();
    });

    it('refuses an order whose buyer GSTIN is another legal entity\'s', async () => {
      await setTenantGstin('27AABCN1234F1ZW');
      await seedVendor('CLT-0001', 'vendor_party_3', 'VENP003');
      await runSweep('CLT-0001', { po: [discoveryPo('4500098203', { buyerGstin: '27AAACX9999K1Z8' })] });
      expect(await found('4500098203')).toBeNull();
    });

    it('accepts the tenant\'s own registration in another state (same PAN)', async () => {
      await setTenantGstin('27AABCN1234F1ZW');
      await seedVendor('CLT-0001', 'vendor_party_4', 'VENP004');
      await runSweep('CLT-0001', { po: [discoveryPo('4500098204', { buyerGstin: '29AABCN1234F1ZS' })] });
      expect(await found('4500098204')).toBeTruthy();
    });

    it('a refused order already in the portal is left untouched, not marked deleted', async () => {
      await seedVendor('CLT-0001', 'vendor_party_5', 'VENP005');
      await runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
        data: {
          id: 'PO-PARTY-5', vendorId: 'vendor_party_5', status: 'Open', buyerName: 'Original', companyCode: '1000',
          sapPoNumber: '4500098205', sapDocNumber: '4500098205', sapSyncState: 'synced',
          items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-1', description: 'Widget', quantity: 10, grnQuantity: 0, unitPrice: 50, netValue: 500, uom: 'EA' }] },
        },
      }));

      await runSweep('CLT-0001', { po: [discoveryPo('4500098205', { vendorCode: 'VENP999', buyerName: 'Someone else' })] }, { vanishedPoIds: ['PO-PARTY-5'] });

      const po = await found('4500098205');
      expect(po.buyerName).toBe('Original');
      expect(po.sapDeletedAt).toBeNull();
    });

    it('stores no buyer name rather than a placeholder when SAP names none', async () => {
      await seedVendor('CLT-0001', 'vendor_party_6', 'VENP006');
      await runSweep('CLT-0001', { po: [discoveryPo('4500098206', { buyerName: null })] });
      expect((await found('4500098206')).buyerName).toBeNull();
    });
  });

  // Issue #351: "Raised" is the day SAP raised the order, not the day this
  // sweep first saw it.
  describe('raised date', () => {
    const raisedDay = async (sapPoNumber) => (await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({ where: { sapPoNumber } })))
      .createdDate.toISOString().slice(0, 10);

    it('records SAP\'s PO_DATE on an order it discovers', async () => {
      await seedVendor('CLT-0001', 'vendor_date_1', 'VENDATE1');
      await runSweep('CLT-0001', { po: [discoveryPo('4500098301', { createdDate: '2026-09-21' })] });
      expect(await raisedDay('4500098301')).toBe('2026-09-21');
    });

    it('corrects an order already recorded with its discovery date', async () => {
      await seedVendor('CLT-0001', 'vendor_date_2', 'VENDATE2');
      // Historical row: what discovery wrote before #351 — the day it ran.
      await runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
        data: {
          id: 'PO-DATE-2', vendorId: 'vendor_date_2', status: 'Open', createdDate: new Date('2026-10-22T11:36:59Z'),
          sapPoNumber: '4500098302', sapDocNumber: '4500098302', sapSyncState: 'synced',
          items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-1', description: 'Widget', quantity: 10, grnQuantity: 0, unitPrice: 50, netValue: 500, uom: 'EA' }] },
        },
      }));

      await runSweep('CLT-0001', { po: [discoveryPo('4500098302', { createdDate: '2026-09-21' })] }, { vanishedPoIds: ['PO-DATE-2'] });

      expect(await raisedDay('4500098302')).toBe('2026-09-21');
    });
  });

  it('two tenants sweeping the same tick see only their own vendors', async () => {
    await seedClient({ clientId: 'CLT-SWEEP-2', slug: 'sweep-two', companyName: 'Sweep Two' });
    await seedVendor('CLT-0001', 'vendor_sweep_a', 'VEN00A');
    await seedVendor('CLT-SWEEP-2', 'vendor_sweep_b', 'VEN00B');

    await runSweep('CLT-0001', { po: [discoveryPo('4500098010')] });
    await runSweep('CLT-SWEEP-2', { po: [discoveryPo('4500098011')] });

    const tenantAPos = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findMany({ where: {} }));
    const tenantBPos = await runWithTenant('CLT-SWEEP-2', () => prisma.purchaseOrder.findMany({ where: {} }));

    expect(tenantAPos.some((po) => po.sapPoNumber === '4500098010')).toBe(true);
    expect(tenantAPos.some((po) => po.sapPoNumber === '4500098011')).toBe(false);
    expect(tenantBPos.some((po) => po.sapPoNumber === '4500098011')).toBe(true);
    expect(tenantBPos.some((po) => po.sapPoNumber === '4500098010')).toBe(false);
  });
});

describe('sweepPayments discovery', () => {
  const runPaymentSweep = (clientId, discoveries) => runWithTenant(clientId, () => sweepPayments({
    job: { clientId, args: {} },
    adapter: buildTransientAdapter({ clientId, driver: 'mock', config: { discoveries }, secrets: {} }),
  }));

  it('settles an open GRN-matched invoice SAP already shows cleared', async () => {
    await seedVendor('CLT-0001', 'vendor_pay_1', 'VENPAY1');
    // Status starts at Invoiced and one real line (fully delivered, fully
    // invoiced) so the PO's status is honestly derivable (issue #60) — the
    // only thing this test is watching for is the payment sweep advancing it
    // the rest of the way to Paid.
    const po = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
      data: {
        id: 'PO-PAYSWEEP-1', vendorId: 'vendor_pay_1', status: 'Invoiced', sapPoNumber: '4500097001', sapDocNumber: '4500097001', sapSyncState: 'synced',
        items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-1', description: 'Widget', quantity: 10, grnQuantity: 10, unitPrice: 50, netValue: 500, uom: 'EA' }] },
      },
    }));
    const asn = await runWithTenant('CLT-0001', () => prisma.aSN.create({
      data: { id: 'ASN-PAYSWEEP-1', poId: po.id, vendorId: 'vendor_pay_1', status: 'Received', shipDate: new Date(), estimatedDeliveryDate: new Date() },
    }));
    const grn = await runWithTenant('CLT-0001', () => prisma.gRN.create({
      data: { id: 'GRN-PAYSWEEP-1', poId: po.id, asnId: asn.id, vendorId: 'vendor_pay_1', postingDate: new Date() },
    }));
    // grnId (not invoicePlanRef) is what makes this a GRN-matched invoice —
    // the two are mutually exclusive at the database level.
    const invoice = await runWithTenant('CLT-0001', () => prisma.invoice.create({
      data: {
        id: 'INV-PAYSWEEP-1', grnId: grn.id, poId: po.id, vendorId: 'vendor_pay_1', invoiceNumber: 'INV-1',
        invoiceDate: new Date(), status: 'Submitted', subTotal: 500, taxAmount: 90, totalAmount: 590,
        items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-1', quantity: 10, unitPrice: 50, amount: 500 }] },
      },
    }));

    await runPaymentSweep('CLT-0001', {
      payment: [{
        poId: po.sapPoNumber, sapMiroDoc: 'MIRO-SWEEP-1', grossAmount: 590, tdsDeducted: 5.9, netAmount: 584.1,
        paymentDate: new Date(), sapPaymentDoc: 'PAY-SWEEP-1', paymentMethod: 'NEFT', utrCode: 'UTR-SWEEP-1',
      }],
    });

    const reloadedInvoice = await runWithTenant('CLT-0001', () => prisma.invoice.findFirst({ where: { pk: invoice.pk } }));
    expect(reloadedInvoice.status).toBe('Cleared');
    expect(reloadedInvoice.sapSyncState).toBe('synced');

    const payment = await runWithTenant('CLT-0001', () => prisma.payment.findFirst({ where: { items: { some: { invoiceId: invoice.id } } } }));
    expect(payment).toBeTruthy();
    expect(payment.sapPaymentDoc).toBe('PAY-SWEEP-1');

    const reloadedPo = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.findFirst({ where: { pk: po.pk } }));
    expect(reloadedPo.status).toBe('Paid');
  });

  // Issue #349: the sweep used to settle "the first open invoice on the PO",
  // whichever SAP document the cleared row named — and then stamp that
  // invoice with the other one's MIRO number.
  it('settles the invoice the cleared SAP document names, not another open one on the same PO', async () => {
    await seedVendor('CLT-0001', 'vendor_pay_4', 'VENPAY4');
    const po = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
      data: { id: 'PO-PAYSWEEP-4', vendorId: 'vendor_pay_4', status: 'Open', sapPoNumber: '4500097004', sapDocNumber: '4500097004', sapSyncState: 'synced' },
    }));
    const openInvoice = (id, sapMiroDoc) => runWithTenant('CLT-0001', () => prisma.invoice.create({
      data: {
        id, poId: po.id, vendorId: 'vendor_pay_4', invoiceNumber: id, sapMiroDoc,
        invoiceDate: new Date(), status: 'Submitted', subTotal: 500, taxAmount: 90, totalAmount: 590,
      },
    }));
    const invoiceA = await openInvoice('INV-PAYSWEEP-4A', 'MIRO-SWEEP-4A');
    const invoiceB = await openInvoice('INV-PAYSWEEP-4B', 'MIRO-SWEEP-4B');

    await runPaymentSweep('CLT-0001', {
      payment: [{
        poId: po.sapPoNumber, sapMiroDoc: 'MIRO-SWEEP-4B', grossAmount: 590, netAmount: 590,
        paymentDate: new Date(), sapPaymentDoc: 'PAY-SWEEP-4', utrCode: 'UTR-SWEEP-4',
      }],
    });

    const [a, b] = await runWithTenant('CLT-0001', () => Promise.all([
      prisma.invoice.findFirst({ where: { pk: invoiceA.pk } }),
      prisma.invoice.findFirst({ where: { pk: invoiceB.pk } }),
    ]));
    expect(b.status).toBe('Cleared');
    expect(a.status).not.toBe('Cleared');
    expect(a.sapMiroDoc).toBe('MIRO-SWEEP-4A');
  });

  it('leaves a payment alone when more than one unmatched invoice on the PO could be it', async () => {
    await seedVendor('CLT-0001', 'vendor_pay_5', 'VENPAY5');
    const po = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
      data: { id: 'PO-PAYSWEEP-5', vendorId: 'vendor_pay_5', status: 'Open', sapPoNumber: '4500097005', sapDocNumber: '4500097005', sapSyncState: 'synced' },
    }));
    for (const id of ['INV-PAYSWEEP-5A', 'INV-PAYSWEEP-5B']) {
      // eslint-disable-next-line no-await-in-loop
      await runWithTenant('CLT-0001', () => prisma.invoice.create({
        data: {
          id, poId: po.id, vendorId: 'vendor_pay_5', invoiceNumber: id,
          invoiceDate: new Date(), status: 'Submitted', subTotal: 500, taxAmount: 90, totalAmount: 590,
        },
      }));
    }

    await runPaymentSweep('CLT-0001', {
      payment: [{ poId: po.sapPoNumber, sapMiroDoc: 'MIRO-SWEEP-5', grossAmount: 590, netAmount: 590, paymentDate: new Date(), sapPaymentDoc: 'PAY-SWEEP-5' }],
    });

    const cleared = await runWithTenant('CLT-0001', () => prisma.invoice.count({ where: { poId: po.id, status: 'Cleared' } }));
    expect(cleared).toBe(0);
  });

  it('never touches a plan-based invoice (invoicePlanRef set)', async () => {
    await seedVendor('CLT-0001', 'vendor_pay_2', 'VENPAY2');
    const po = await runWithTenant('CLT-0001', () => prisma.purchaseOrder.create({
      data: { id: 'PO-PAYSWEEP-2', vendorId: 'vendor_pay_2', status: 'Open', sapPoNumber: '4500097002', sapDocNumber: '4500097002', sapSyncState: 'synced' },
    }));
    await runWithTenant('CLT-0001', () => prisma.invoice.create({
      data: {
        id: 'INV-PAYSWEEP-2', poId: po.id, vendorId: 'vendor_pay_2', invoiceNumber: 'INV-2',
        invoiceDate: new Date(), status: 'Submitted', subTotal: 500, taxAmount: 90, totalAmount: 590,
        invoicePlanRef: { line: 10, planLineNumber: 1, planType: 'Partial', settlementDate: new Date().toISOString() },
      },
    }));

    await runPaymentSweep('CLT-0001', {
      payment: [{ poId: po.sapPoNumber, grossAmount: 590, netAmount: 584, paymentDate: new Date(), sapPaymentDoc: 'PAY-SWEEP-2' }],
    });

    const payment = await runWithTenant('CLT-0001', () => prisma.payment.findFirst({ where: { items: { some: { poId: po.id } } } }));
    expect(payment).toBeNull();
  });

  it('does nothing for a PO the portal has no record of at all', async () => {
    await seedVendor('CLT-0001', 'vendor_pay_3', 'VENPAY3');

    await expect(runPaymentSweep('CLT-0001', {
      payment: [{ poId: '4500097999', grossAmount: 100, netAmount: 99, paymentDate: new Date(), sapPaymentDoc: 'PAY-SWEEP-3' }],
    })).resolves.toEqual({ done: true });

    const payment = await runWithTenant('CLT-0001', () => prisma.payment.findFirst({ where: { sapPaymentDoc: 'PAY-SWEEP-3' } }));
    expect(payment).toBeNull();
  });
});

describe('sweepQuotations discovery — RFQs raised directly in SAP', () => {
  const app = buildTestApp();

  const discoveryRfq = (sapRfqNumber, overrides = {}) => ({
    sapRfqNumber,
    date: '20260923',
    currency: 'INR',
    purchasingOrg: 'SSDN',
    open: true,
    items: [
      { line: 10, materialCode: 'MAT-9210', description: 'Flange 3" ANSI 150#', quantity: 20, uom: 'EA', plant: 'SSDN', type: 'AN' },
    ],
    ...overrides,
  });

  const runQuotationSweep = (clientId, discoveries) => runWithTenant(clientId, () => sweepQuotations({
    job: { clientId, args: {} },
    adapter: buildTransientAdapter({ clientId, driver: 'mock', config: { discoveries }, secrets: {} }),
  }));

  const forceQuotationDue = (clientId, vendorCode) => withoutTenantScope(() => rawPrisma.sapSyncCursor.updateMany({
    where: { clientId, feed: 'quotation', vendorCode },
    data: { lastRunAt: new Date(Date.now() - 24 * 3600 * 1000) },
  }));

  it('creates a local RFQ, with real line items, for one SAP has opened but the portal never raised', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_1', 'VENRFQ1');

    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000901')] });

    const rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({
      where: { sapDocNumber: '6000000901' }, include: { items: true, invitedVendors: true },
    }));
    expect(rfq).toBeTruthy();
    expect(rfq.status).toBe('Bidding Open');
    expect(rfq.sapSyncState).toBe('synced');
    // No SAP source names a bid-by date — honestly null, not invented.
    expect(rfq.deadlineDate).toBeNull();
    expect(rfq.items).toHaveLength(1);
    expect(rfq.items[0].materialCode).toBe('MAT-9210');
    expect(Number(rfq.items[0].quantity)).toBe(20);
    expect(rfq.invitedVendors.map((v) => v.vendorExtId)).toEqual(['vendor_rfq_1']);
  });

  // Issue #351: RFQ-2026-003 read "Raised 20 Nov" for an RFQ SAP raised on
  // 23 Sep (ME48's bedat, discoveryRfq's date).
  it('records the day SAP raised the RFQ, and corrects one recorded with its discovery date', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_date', 'VENRFQDT');
    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000931')] });

    let rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000931' } }));
    expect(rfq.createdDate.toISOString().slice(0, 10)).toBe('2026-09-23');

    // Historical row: the discovery date an older sweep wrote.
    await runWithTenant('CLT-0001', () => prisma.rFQ.updateMany({
      where: { sapDocNumber: '6000000931' }, data: { createdDate: new Date('2026-11-20T09:00:00Z') },
    }));
    await forceQuotationDue('CLT-0001', 'VENRFQDT');
    await withoutTenantScope(() => rawPrisma.sapSyncCursor.updateMany({
      where: { clientId: 'CLT-0001', feed: 'quotation', vendorCode: 'VENRFQDT' }, data: { fingerprint: null },
    }));
    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000931')] });

    rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000931' } }));
    expect(rfq.createdDate.toISOString().slice(0, 10)).toBe('2026-09-23');
  });

  it('discovers a document already fallen out of ME43 as Closed, not Open', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_2', 'VENRFQ2');

    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000902', { open: false })] });

    const rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000902' } }));
    expect(rfq.status).toBe('Closed');
  });

  it('closes an already-discovered RFQ once it falls out of the open list, and reopens it if SAP does', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_3', 'VENRFQ3');

    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000903')] }); // open
    let rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000903' } }));
    expect(rfq.status).toBe('Bidding Open');

    await forceQuotationDue('CLT-0001', 'VENRFQ3');
    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000903', { open: false })] });
    rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000903' } }));
    expect(rfq.status).toBe('Closed');

    await forceQuotationDue('CLT-0001', 'VENRFQ3');
    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000903', { open: true })] });
    rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000903' } }));
    expect(rfq.status).toBe('Bidding Open');
  });

  it('never moves an RFQ the portal has already Awarded, even if SAP shows it closed', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_4', 'VENRFQ4');
    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000904')] });
    await runWithTenant('CLT-0001', () => prisma.rFQ.updateMany({
      where: { sapDocNumber: '6000000904' }, data: { status: 'Awarded', awardedVendorId: 'vendor_rfq_4' },
    }));

    await forceQuotationDue('CLT-0001', 'VENRFQ4');
    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000904', { open: false })] });

    const rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000904' } }));
    expect(rfq.status).toBe('Awarded');
  });

  it('a repeated sweep over identical data creates nothing new (idempotent)', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_5', 'VENRFQ5');
    const discoveries = { rfq: [discoveryRfq('6000000905')] };

    await runQuotationSweep('CLT-0001', discoveries);
    await forceQuotationDue('CLT-0001', 'VENRFQ5');
    await runQuotationSweep('CLT-0001', discoveries);

    const count = await runWithTenant('CLT-0001', () => prisma.rFQ.count({ where: { sapDocNumber: '6000000905' } }));
    expect(count).toBe(1);
  });

  it('a document with no line items on SAP is left undiscovered rather than created empty', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_6', 'VENRFQ6');

    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000906', { items: [] })] });

    const rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000906' } }));
    expect(rfq).toBeNull();
  });

  // The point of all of the above: once discovered, a supplier can actually
  // bid on it — the same submitBid a portal-created RFQ always accepted,
  // unmodified, including a null deadline never blocking the submission.
  it('a supplier can bid on an RFQ that reached the portal only through discovery', async () => {
    const { token, vendor } = await registerVendor(app, { vendorId: 'vendor_rfq_bid_1', gstin: '27AAAAA9010A1ZI' }, { onboarded: true });
    await runWithTenant('CLT-0001', () => prisma.vendor.updateMany({ where: { vendorId: vendor.vendorId }, data: { sapVendorCode: 'VENRFQBID1' } }));

    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000910')] });
    const rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({ where: { sapDocNumber: '6000000910' }, include: { items: true } }));
    expect(rfq.deadlineDate).toBeNull();

    const res = await request(app)
      .post(`/api/rfqs/${rfq.id}/bid`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        unitPrices: { [rfq.items[0].line]: 450 },
        gstRate: '18%',
        freight: 0,
        deliveryLeadTimeDays: 14,
        validityDate: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
      });

    expect(res.status).toBe(200);
    const bid = await runWithTenant('CLT-0001', () => prisma.rfqBid.findFirst({ where: { rfqPk: rfq.pk, vendorId: vendor.vendorId } }));
    expect(bid).toBeTruthy();
  });

  // 2026-09-24: before ME43 embedded items, a discovered RFQ's quantity came
  // from vendorRfqDetail's ORDERED_QUANTITY — always 0 for an RFQ, a
  // goods-received field an RFQ has none of. Three real RFQs were stuck at
  // quantity 0 in exactly this way until ME43 started supplying items. A
  // later sweep, once ME43 does have items for that same still-open
  // document, must correct the line already on the RFQ rather than leaving
  // it stuck at whatever that earlier, poorer read recorded.
  it('backfills a discovered RFQ\'s stale quantity once ME43 supplies a real one', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_7', 'VENRFQ7');

    // Seeds the "before" state directly: an RFQ this sweep already
    // discovered earlier, its one line still carrying the 0 quantity that
    // vendorRfqDetail's fallback would have reported before ME43 embedded
    // items — the precondition under test, not the behaviour being tested.
    const seeded = await runWithTenant('CLT-0001', () => prisma.rFQ.create({
      data: {
        id: 'RFQ-2026-900', clientId: 'CLT-0001', description: 'NEW MATERIAL SAGE TESTING',
        status: 'Bidding Open', rfqType: 'AN', currency: 'INR', purchasingOrg: 'SSDN', companyCode: '1000',
        sapDocNumber: '6000000920', sapSyncState: 'synced',
        items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-9210', description: 'Flange 3" ANSI 150#', quantity: 0, uom: 'EA', plant: 'SSDN' }] },
        invitedVendors: { create: [{ clientId: 'CLT-0001', vendorExtId: 'vendor_rfq_7', name: 'vendor_rfq_7 Pvt Ltd', status: 'Pending' }] },
      },
      include: { items: true },
    }));
    expect(Number(seeded.items[0].quantity)).toBe(0);

    // A sweep where ME43 now supplies this still-open document's real
    // quantity (20, discoveryRfq's default) corrects the existing line.
    await runQuotationSweep('CLT-0001', { rfq: [discoveryRfq('6000000920')] });

    const rfq = await runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({
      where: { sapDocNumber: '6000000920' }, include: { items: true },
    }));
    expect(Number(rfq.items[0].quantity)).toBe(20);
    expect(rfq.items).toHaveLength(1); // corrected in place, not duplicated
  });

  // Issue #347: ME43's netPrice is this vendor's own quote (submitBid writes
  // it via ME47), and an earlier driver stored it as the target price. SAP's
  // RFQ has no target price, so a discovered RFQ never carries one.
  it('never stores a target price on an RFQ discovered from SAP, and clears one left by the old mapping', async () => {
    await seedVendor('CLT-0001', 'vendor_rfq_8', 'VENRFQ8');

    // Historical row: what the old netPrice mapping left behind — the
    // vendor's earlier quote stored as a "target price".
    await runWithTenant('CLT-0001', () => prisma.rFQ.create({
      data: {
        id: 'RFQ-2026-901', clientId: 'CLT-0001', description: 'NEW MATERIAL SAGE TESTING',
        status: 'Bidding Open', rfqType: 'AN', currency: 'INR', purchasingOrg: 'SSDN', companyCode: '1000',
        sapDocNumber: '6000000921', sapSyncState: 'synced',
        items: { create: [{ clientId: 'CLT-0001', line: 10, materialCode: 'MAT-9210', description: 'Flange 3" ANSI 150#', quantity: 20, uom: 'EA', plant: 'SSDN', targetPrice: 150 }] },
        invitedVendors: { create: [{ clientId: 'CLT-0001', vendorExtId: 'vendor_rfq_8', name: 'vendor_rfq_8 Pvt Ltd', status: 'Pending' }] },
      },
    }));

    const quoted = { line: 10, materialCode: 'MAT-9210', description: 'Flange 3" ANSI 150#', quantity: 20, uom: 'EA', plant: 'SSDN', netPrice: 150 };
    await runQuotationSweep('CLT-0001', { rfq: [
      discoveryRfq('6000000921', { items: [quoted] }),
      discoveryRfq('6000000922', { items: [quoted] }),
    ] });

    const items = await runWithTenant('CLT-0001', () => prisma.rfqItem.findMany({
      where: { rfq: { sapDocNumber: { in: ['6000000921', '6000000922'] } } },
    }));
    expect(items).toHaveLength(2);
    for (const item of items) expect(item.targetPrice).toBeNull();
  });
});

// A supplier could see an order SAP raised (the PO screen reads SAP live) and
// not the RFQ raised beside it: an RFQ only reached the portal through this
// sweep, which (1) never retried a discovery once the ledger fingerprint had
// moved past it, (2) only discovered documents the ME48 ledger listed, and
// (3) ran on the worker's adaptive cadence — hourly to daily for a vendor with
// nothing else open. These pin each fix.
describe('sweepQuotations — an open SAP RFQ always reaches the supplier', () => {
  const { sweepOneVendor } = sweepQuotations;
  const { invalidateSapAdapter } = require('../sap');
  const { discoverSupplierRfqs, resetDiscoveryThrottle } = require('../services/rfqDiscovery.service');

  // Shaped like the live gateway's answers for vendor 1120250090 (ME43 with
  // embedded items; ME48 header-only), already mapped by s4odata.driver.js.
  const me43Doc = (sapRfqNumber) => ({
    sapRfqNumber, date: '20261215', currency: null, purchasingOrg: 'SSDN',
    items: [{ line: 10, materialCode: 'ZSRO202500000001', description: 'Testing Material 1', quantity: 10, uom: 'EA', plant: 'SSDN' }],
  });
  const me48Doc = (documentNumber) => ({ documentNumber, documentType: 'Quotation', date: '20261215', currency: null, purchasingOrg: 'SSDN' });
  const stubAdapter = ({ open = [], ledger = [] }) => ({
    vendorRfqDisplay: async () => ({ documents: open }),
    vendorQuotationDisplay: async () => ({ documents: ledger }),
    vendorRfqDetail: async () => null,
  });
  const findBySap = (sapDocNumber) => runWithTenant('CLT-0001', () => prisma.rFQ.findFirst({
    where: { sapDocNumber }, include: { items: true, invitedVendors: true },
  }));

  it('retries an open RFQ whose creation failed, even though SAP\'s answer has not changed', async () => {
    const vendor = await seedVendor('CLT-0001', 'vendor_rfq_heal', 'VENRFQHL');
    const adapter = stubAdapter({ open: [me43Doc('6000000075')], ledger: [me48Doc('6000000075')] });

    const create = jest.spyOn(prisma.rFQ, 'create').mockRejectedValueOnce(new Error('transient'));
    try {
      await runWithTenant('CLT-0001', () => sweepOneVendor({ clientId: 'CLT-0001', vendor, adapter }));
    } finally {
      create.mockRestore();
    }
    expect(await findBySap('6000000075')).toBeNull();

    // Same SAP answer, so the same fingerprint — the RFQ is still created.
    await runWithTenant('CLT-0001', () => sweepOneVendor({ clientId: 'CLT-0001', vendor, adapter }));
    const rfq = await findBySap('6000000075');
    expect(rfq.status).toBe('Bidding Open');
    expect(rfq.currency).toBe('INR');
    expect(rfq.items[0].materialCode).toBe('ZSRO202500000001');
    expect(rfq.invitedVendors.map((v) => v.vendorExtId)).toEqual(['vendor_rfq_heal']);
  });

  it('discovers an open RFQ ME43 lists even when the ME48 ledger does not', async () => {
    const vendor = await seedVendor('CLT-0001', 'vendor_rfq_me43', 'VENRFQ43');
    const adapter = stubAdapter({ open: [me43Doc('6000000076')], ledger: [] });

    await runWithTenant('CLT-0001', () => sweepOneVendor({ clientId: 'CLT-0001', vendor, adapter }));

    expect((await findBySap('6000000076')).status).toBe('Bidding Open');
  });

  it('does not sweep again on an unchanged answer once every open RFQ is in the portal', async () => {
    const vendor = await seedVendor('CLT-0001', 'vendor_rfq_quiet', 'VENRFQQT');
    const adapter = stubAdapter({ open: [me43Doc('6000000077')], ledger: [me48Doc('6000000077')] });
    await runWithTenant('CLT-0001', () => sweepOneVendor({ clientId: 'CLT-0001', vendor, adapter }));

    const create = jest.spyOn(prisma.rFQ, 'create');
    try {
      await runWithTenant('CLT-0001', () => sweepOneVendor({ clientId: 'CLT-0001', vendor, adapter }));
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });

  describe('when the supplier opens their RFQs', () => {
    const app = buildTestApp();

    beforeEach(() => resetDiscoveryThrottle());
    afterEach(() => invalidateSapAdapter());

    it('shows an RFQ SAP raised since the last sweep, without waiting for the worker', async () => {
      const supplier = await registerVendor(app, { vendorId: 'vendor_rfq_live', gstin: '27AAAAA9280A1Z2' }, { onboarded: true });
      await runWithTenant('CLT-0001', () => prisma.vendor.updateMany({
        where: { vendorId: 'vendor_rfq_live' }, data: { sapVendorCode: 'VENRFQLV' },
      }));
      const client = await withoutTenantScope(() => rawPrisma.client.findFirst({ where: { clientId: 'CLT-0001' } }));
      await withoutTenantScope(() => rawPrisma.sapConnection.create({
        data: {
          clientId: 'CLT-0001', environment: client.sapEnvironment, driver: 'mock',
          config: { discoveries: { rfq: [{
            sapRfqNumber: '6000000078', date: '20261215', open: true,
            items: [{ line: 10, materialCode: 'MAT-LIVE', description: 'Live material', quantity: 5, uom: 'EA' }],
          }] } },
        },
      }));
      invalidateSapAdapter();

      const res = await request(app).get('/api/rfqs?page=1&limit=20').set('Authorization', `Bearer ${supplier.token}`);

      expect(res.status).toBe(200);
      const listed = res.body.rfqs.find((r) => r.sapDocNumber === '6000000078');
      expect(listed).toBeTruthy();
      expect(listed.status).toBe('Bidding Open');
      expect(listed.items.map((i) => i.materialCode)).toEqual(['MAT-LIVE']);
    });

    it('still answers from the database when SAP cannot be reached', async () => {
      const failing = { vendorRfqDisplay: async () => { throw new Error('SAP down'); }, vendorQuotationDisplay: async () => ({ documents: [] }) };
      const sap = require('../sap');
      const spy = jest.spyOn(sap, 'getSapAdapterForClient').mockResolvedValue(failing);
      try {
        const supplier = await registerVendor(app, { vendorId: 'vendor_rfq_down', gstin: '27AAAAA9281A1Z1' }, { onboarded: true });
        await runWithTenant('CLT-0001', () => prisma.vendor.updateMany({
          where: { vendorId: 'vendor_rfq_down' }, data: { sapVendorCode: 'VENRFQDN' },
        }));
        await expect(discoverSupplierRfqs({ clientId: 'CLT-0001', vendorId: 'vendor_rfq_down' })).resolves.toBeUndefined();

        resetDiscoveryThrottle();
        const res = await request(app).get('/api/rfqs?page=1&limit=20').set('Authorization', `Bearer ${supplier.token}`);
        expect(res.status).toBe(200);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
