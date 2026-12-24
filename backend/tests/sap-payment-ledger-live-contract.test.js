// zvend_api/vend — the vendor-keyed payment ledger that replaces assembling
// the ledger from one zpayment_api/payment call per MIRO document. These are
// the verbatim live responses, captured read-only on 2026-12-23, so a change
// SAP makes to the endpoint fails here rather than in front of a supplier.
const { prisma } = require('../db/prisma');
const { runWithTenant } = require('../utils/tenantContext');
const { buildTransientAdapter } = require('../sap');
const { createS4ODataDriver } = require('../sap/drivers/s4odata.driver');
const sweepPayments = require('../jobs/handlers/sweepPayments');
const { seedClient } = require('./helpers');

//   GET /sap/bc/zvend_api/vend/SSDN/1120250000?sap-client=800
const LIVE_ROW = {
  bukrs: 'SSDN', lifnr: '1120250000', belnr: '5120250000', gjahr: 2025, blart: 'RE',
  augbl: '5300000010', augdt: 20260820, stblg: '', is_reversed: false,
  gross_amount: 3910.40, tds_deducted: 0, net_paid: 3910.40, zlsch: '', utr_number: 'DFGHJK',
};
const ledger = (rows) => ({
  status: 'S', message: `${rows.length} Payment record(s) fetched successfully for Vendor 1120250000.`, count: rows.length, data: rows,
});

//   GET /sap/bc/zvend_api/vend/SSDN/1120250081?sap-client=800 — a vendor SAP
// has paid nothing. HTTP 200, not 404.
const LIVE_NONE = {
  status: 'E', message: 'No cleared payment records found for Vendor 1120250081 in Company Code SSDN.', count: 0, data: [],
};

const LEDGER_PATH = '/sap/bc/zvend_api/vend';
const CONFIG = { baseUrl: 'http://sandbox', sapClient: '800', companyCode: 'SSDN', paymentLedgerPath: LEDGER_PATH };

const reply = (body, { status = 200, statusText = 'OK' } = {}) => ({
  status, statusText, ok: status >= 200 && status < 300,
  headers: { get: () => null, getSetCookie: () => [] },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

// Answers the ledger per company code; the payment method catalogue answers
// too, for rows that carry a ZLSCH.
const stubLedger = (byCompanyCode, { methods = [] } = {}) => {
  global.fetch = jest.fn(async (url) => {
    if (url.includes('/ZPAYM_METHOD/')) return reply(methods);
    const companyCode = new URL(url).pathname.split('/').at(-2);
    const answer = byCompanyCode[companyCode];
    return typeof answer === 'function' ? answer() : reply(answer ?? LIVE_NONE);
  });
};

const ledgerFor = (config = CONFIG, vendor = { sapVendorCode: '1120250000' }) => (
  createS4ODataDriver({ config, secrets: {} }).vendorPaymentDisplay({ vendor })
);

afterEach(() => { delete global.fetch; });

describe('zvend_api/vend — the live contract', () => {
  it('maps the live row into the ledger shape the portal reads', async () => {
    stubLedger({ SSDN: ledger([LIVE_ROW]) });

    const { data } = await ledgerFor();

    expect(data.payments).toEqual([{
      miroDoc: '5120250000',
      fiscalYear: '2025',
      poNumber: null,
      supplierReference: null,
      companyCode: 'SSDN',
      currency: null,
      status: 'CLEARED',
      grossAmount: 3910.4,
      tdsDeducted: 0,
      netDisbursed: 3910.4,
      clearingDocument: '5300000010',
      clearingDate: '2026-08-20',
      postingDate: null,
      // Blank ZLSCH is "not reported", not a guessed NEFT (issue #351).
      paymentMethod: null,
      utrReference: 'DFGHJK',
    }]);
  });

  it('asks by company code and vendor in the path, with the SAP client', async () => {
    stubLedger({ SSDN: ledger([LIVE_ROW]) });

    await ledgerFor();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe('http://sandbox/sap/bc/zvend_api/vend/SSDN/1120250000?sap-client=800');
  });

  it('asks once for every company code the tenant covers', async () => {
    stubLedger({
      SSDN: ledger([LIVE_ROW]),
      SSD2: ledger([{ ...LIVE_ROW, bukrs: 'SSD2', belnr: '5120250009', augbl: '5300000099' }]),
    });

    const { data } = await ledgerFor({ ...CONFIG, companyCodes: 'SSDN, SSD2' });

    expect(data.payments.map((p) => [p.companyCode, p.miroDoc])).toEqual([['SSDN', '5120250000'], ['SSD2', '5120250009']]);
  });

  it('reads the live "no cleared payment records" reply as an empty ledger', async () => {
    stubLedger({ SSDN: LIVE_NONE });

    await expect(ledgerFor({ ...CONFIG }, { sapVendorCode: '1120250081' })).resolves.toEqual({ data: { payments: [] } });
  });

  it('fails, rather than reporting nothing paid, on any other "E"', async () => {
    stubLedger({ SSDN: { status: 'E', message: 'Company code SSDN is not defined', count: 0, data: [] } });

    await expect(ledgerFor()).rejects.toThrow(/Company code SSDN is not defined/);
  });

  it('fails on an HTTP error or an unreadable body', async () => {
    stubLedger({ SSDN: () => reply('<html>Internal Server Error</html>', { status: 500, statusText: 'Internal Server Error' }) });
    await expect(ledgerFor()).rejects.toThrow(/500/);

    stubLedger({ SSDN: () => reply('<html>not json</html>') });
    await expect(ledgerFor()).rejects.toThrow(/unreadable/);
  });

  it('leaves out a reversed invoice — its reversal clears it, but nobody was paid', async () => {
    stubLedger({ SSDN: ledger([
      LIVE_ROW,
      { ...LIVE_ROW, belnr: '5120250001', is_reversed: true, stblg: '5120250002' },
      { ...LIVE_ROW, belnr: '5120250003', stblg: '5120250004' },
    ]) });

    const { data } = await ledgerFor();

    expect(data.payments.map((p) => p.miroDoc)).toEqual(['5120250000']);
  });

  it('leaves out an item with no clearing document, and one from another company code', async () => {
    stubLedger({ SSDN: ledger([
      LIVE_ROW,
      { ...LIVE_ROW, belnr: '5120250005', augbl: '', augdt: 0 },
      { ...LIVE_ROW, belnr: '5120250006', bukrs: 'OTHR' },
    ]) });

    const { data } = await ledgerFor();

    expect(data.payments.map((p) => p.miroDoc)).toEqual(['5120250000']);
  });

  it('names the payment method as SAP describes it', async () => {
    stubLedger({ SSDN: ledger([{ ...LIVE_ROW, zlsch: 'C' }]) }, {
      methods: [{ PAYMENT_METHOD: 'C', DESCRIPTION: 'Cheque' }],
    });

    const { data } = await ledgerFor();

    expect(data.payments[0].paymentMethod).toBe('Cheque');
  });

  it('keeps a missing amount null, never 0', async () => {
    const { gross_amount: _gross, ...noGross } = LIVE_ROW;
    stubLedger({ SSDN: ledger([noGross]) });

    const { data } = await ledgerFor();

    expect(data.payments[0].grossAmount).toBeNull();
  });
});

describe('sweepPayments against the live ledger row', () => {
  beforeEach(() => seedClient());

  it('settles the invoice SAP cleared, on the day it cleared, with its UTR', async () => {
    // Preconditions, not what is under test: the vendor, its order, and the
    // invoice sweepInvoices would have recorded from MIRO 5120250000.
    await runWithTenant('CLT-0001', async () => {
      await prisma.vendor.create({ data: {
        vendorId: 'VND-LEDGER', sapVendorCode: '1120250000', companyName: 'Ledger Test Supplies',
        gstin: '27AAECL4821M1Z6', pan: 'AAECL4821M', email: 'ledger@example.com',
      } });
      await prisma.purchaseOrder.create({ data: {
        id: 'PO-2026-0101', vendorId: 'VND-LEDGER', sapPoNumber: '4500022900', sapDocNumber: '4500022900', sapSyncState: 'synced', status: 'Open',
      } });
      await prisma.invoice.create({ data: {
        id: 'INV-2026-0101', poId: 'PO-2026-0101', vendorId: 'VND-LEDGER', invoiceNumber: 'LTS/101',
        invoiceDate: new Date('2025-12-01'), subTotal: 3910.40, taxAmount: 0, totalAmount: 3910.40,
        sapMiroDoc: '5120250000', status: 'Approved',
      } });
    });
    stubLedger({ SSDN: ledger([LIVE_ROW]) });

    await runWithTenant('CLT-0001', () => sweepPayments({
      job: { clientId: 'CLT-0001', args: {} },
      adapter: buildTransientAdapter({ clientId: 'CLT-0001', driver: 's4_odata', config: CONFIG, secrets: {} }),
    }));

    const invoice = await runWithTenant('CLT-0001', () => prisma.invoice.findFirst({ where: { id: 'INV-2026-0101' } }));
    expect(invoice.status).toBe('Cleared');

    const payment = await runWithTenant('CLT-0001', () => prisma.payment.findFirst({ where: { vendorId: 'VND-LEDGER' } }));
    expect(payment).toMatchObject({ utrCode: 'DFGHJK', sapPaymentDoc: '5300000010', paymentMethod: null });
    expect(payment.paymentDate.toISOString().slice(0, 10)).toBe('2026-08-20');
    expect(Number(payment.netAmount)).toBe(3910.4);
  });
});
