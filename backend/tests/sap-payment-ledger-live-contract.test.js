// zvend_api/vend — the vendor-keyed payment ledger that replaces assembling
// the ledger from one zpayment_api/payment call per MIRO document. These are
// the verbatim live responses, captured read-only on 2026-12-23 and
// 2026-12-25, so a change SAP makes to the endpoint fails here rather than in
// front of a supplier.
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
  status: 'S', message: `${rows.length} Payment record(s) fetched successfully for Vendor ${rows[0]?.lifnr}.`, count: rows.length, data: rows,
});

//   GET /sap/bc/zvend_api/vend/SSDN/1120250081?sap-client=800 — a vendor SAP
// has paid nothing. HTTP 200, not 404.
const LIVE_NONE = {
  status: 'E', message: 'No cleared payment records found for Vendor 1120250081 in Company Code SSDN.', count: 0, data: [],
};

// Vendor 1120250010, captured 2026-12-25. The ledger lists the invoice under
// its accounting document 5120250224; the portal knows it as MIRO document
// 5105609742. Only zpayment_api/payment pairs the two (SAP_DOC_NO).
//   GET /sap/bc/zvend_api/vend/SSDN/1120250010?sap-client=800
const LIVE_TDS_ROW = {
  bukrs: 'SSDN', lifnr: '1120250010', belnr: '5120250224', gjahr: 2026, blart: 'RE',
  augbl: '5300000017', augdt: 20260824, stblg: '', is_reversed: false,
  gross_amount: 800.00, tds_deducted: 0, net_paid: 800.00, zlsch: '', utr_number: '',
};
//   GET /zmiro_display/MIRO?sap-client=800  { "vendor": "1120250010" } — the
// row for 5105609742, one of ~140.
const LIVE_MIRO_ROW = {
  INV_DOC_NO: '5105609742', FISCAL_YEAR: '2026', DOC_TYPE: 'RE', DOC_DATE: '20260824', POST_DATE: '20260824', USERNAME: 'ABAP',
  REFERENCE: '', COM_CODE: 'SSDN', VENDOR: '1120250010', CURRENCY: 'INR', EXCH_RATE: '1.00000 ', GROSS_AMOUNT: '1000.00 ',
  TAXABLE_AMOUNT: '0.00 ', TAX_CODE: '', PAYMENT_TERM: '', BASELINE_DATE: '20260824',
  ITEM: [{
    MIRO_NO: '5105609742', FISCAL_YEAR: '2026', INVOICE_ITEM: '000001', PO_NO: '4500022787', PO_ITEM: '00010',
    MATERIAL: 'ZSRO202500000001', VALUATION_AREA: 'SSDN', COM_CODE: 'SSDN', PLANT: 'SSDN', AMOUNT: 1000,
    DEBIT_CREDIT_IND: 'S', TAX_CODE: 'R2', QUANTITY: 10, UNIT: 'EA', COND_TYPE: '', TOT_VALUE: 72607000,
  }],
};
//   GET /zpayment_api/payment?sap-client=800&belnr=5105609742&gjahr=2026
const LIVE_TDS_DETAIL = {
  INVOICE_NO: '5105609742', FISCAL_YEAR: 2026, VENDOR_NO: '1120250010', COMPANY_CODE: 'SSDN', SAP_DOC_NO: '5120250224',
  SPECIAL_GL_IND: '', CLEARING_DOCUMENT: '5300000017', ASSIGNMENT_NO: '', POSTING_DATE: '2026-08-24', DOCUMENT_DATE: '2026-08-24',
  AMOUNT_LOCAL_CUR: 800.00, AMOUNT_DOC_CUR: 800.00, CLEARING_DATE: '2026-08-24', DOCUMENT_TYPE: 'RE', GROSS_AMOUNT: 1000.00,
  TDS_DEDUCTED: 200.00, NET_DISBURSED: 800.00, PAYMENT_METHOD: '', STATUS: 'CLEARED', UTR_REFERENCE: '',
};
// Another of the vendor's MIRO documents, open, posted under 5120250127:
//   GET /zpayment_api/payment?sap-client=800&belnr=5105609675&gjahr=2026
const LIVE_OPEN_MIRO_ROW = { ...LIVE_MIRO_ROW, INV_DOC_NO: '5105609675', GROSS_AMOUNT: '8260.00 ', ITEM: [] };
const LIVE_OPEN_DETAIL = {
  ...LIVE_TDS_DETAIL, INVOICE_NO: '5105609675', SAP_DOC_NO: '5120250127', CLEARING_DOCUMENT: '', POSTING_DATE: '', CLEARING_DATE: '',
  DOCUMENT_DATE: '2026-06-24', AMOUNT_LOCAL_CUR: 8260.00, AMOUNT_DOC_CUR: 8260.00, GROSS_AMOUNT: 8260.00, TDS_DEDUCTED: 0, NET_DISBURSED: 8260.00, STATUS: 'OPEN',
};
// A parked MIRO document (in the MIRO list, not posted): the detail is a 404,
// as 5105609852 is live.
const PARKED_MIRO_ROW = { ...LIVE_MIRO_ROW, INV_DOC_NO: '5105609852', ITEM: [] };

const LEDGER_PATH = '/sap/bc/zvend_api/vend';
const CONFIG = { baseUrl: 'http://sandbox', sapClient: '800', companyCode: 'SSDN', paymentLedgerPath: LEDGER_PATH };

const reply = (body, { status = 200, statusText = 'OK' } = {}) => ({
  status, statusText, ok: status >= 200 && status < 300,
  headers: { get: () => null, getSetCookie: () => [] },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

// The MIRO list is a GET with a body, so it goes through Node's http, not
// fetch — same stub as tests/sap-miro-live-contract.test.js.
let restoreHttp;
const stubMiro = (rows) => {
  if (restoreHttp) restoreHttp();
  const http = require('http');
  const original = http.request;
  http.request = (url, options, callback) => ({
    write: () => {},
    end: () => callback({
      statusCode: 200,
      statusMessage: 'OK',
      on: (event, handler) => {
        if (event === 'data') handler(Buffer.from(JSON.stringify(rows)));
        if (event === 'end') handler();
      },
    }),
    on: () => {},
    destroy: () => {},
  });
  restoreHttp = () => { http.request = original; };
};

// Answers the ledger per company code, the payment detail per MIRO document
// (404 for any not given), and the payment method catalogue. The MIRO list
// is empty unless a test says otherwise.
const stubSap = (byCompanyCode, { methods = [], details = {}, miro = [] } = {}) => {
  stubMiro(miro);
  global.fetch = jest.fn(async (url) => {
    if (url.includes('/ZPAYM_METHOD/')) return reply(methods);
    if (url.includes('/zpayment_api/payment')) {
      const answer = details[new URL(url).searchParams.get('belnr')];
      return answer ? reply(answer) : reply('', { status: 404, statusText: 'Not Found' });
    }
    const companyCode = new URL(url).pathname.split('/').at(-2);
    const answer = byCompanyCode[companyCode];
    return typeof answer === 'function' ? answer() : reply(answer ?? LIVE_NONE);
  });
};
const detailCalls = () => global.fetch.mock.calls.map(([url]) => url).filter((url) => url.includes('/zpayment_api/payment'))
  .map((url) => new URL(url).searchParams.get('belnr'));

const ledgerFor = (config = CONFIG, vendor = { sapVendorCode: '1120250000' }) => (
  createS4ODataDriver({ config, secrets: {} }).vendorPaymentDisplay({ vendor })
);

afterEach(() => {
  if (restoreHttp) restoreHttp();
  restoreHttp = null;
  delete global.fetch;
});

describe('zvend_api/vend — the live contract', () => {
  it('maps the live row into the ledger shape the portal reads', async () => {
    stubSap({ SSDN: ledger([LIVE_ROW]) });

    const { data } = await ledgerFor();

    expect(data.payments).toEqual([{
      // No MIRO document in SAP pairs with this one, so none is claimed.
      miroDoc: null,
      accountingDoc: '5120250000',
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
    stubSap({ SSDN: ledger([LIVE_ROW]) });

    await ledgerFor();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe('http://sandbox/sap/bc/zvend_api/vend/SSDN/1120250000?sap-client=800');
  });

  it('asks once for every company code the tenant covers', async () => {
    stubSap({
      SSDN: ledger([LIVE_ROW]),
      SSD2: ledger([{ ...LIVE_ROW, bukrs: 'SSD2', belnr: '5120250009', augbl: '5300000099' }]),
    });

    const { data } = await ledgerFor({ ...CONFIG, companyCodes: 'SSDN, SSD2' });

    expect(data.payments.map((p) => [p.companyCode, p.accountingDoc])).toEqual([['SSDN', '5120250000'], ['SSD2', '5120250009']]);
  });

  it('reads the live "no cleared payment records" reply as an empty ledger', async () => {
    stubSap({ SSDN: LIVE_NONE });

    await expect(ledgerFor({ ...CONFIG }, { sapVendorCode: '1120250081' })).resolves.toEqual({ data: { payments: [] } });
  });

  it('fails, rather than reporting nothing paid, on any other "E"', async () => {
    stubSap({ SSDN: { status: 'E', message: 'Company code SSDN is not defined', count: 0, data: [] } });

    await expect(ledgerFor()).rejects.toThrow(/Company code SSDN is not defined/);
  });

  it('fails on an HTTP error or an unreadable body', async () => {
    stubSap({ SSDN: () => reply('<html>Internal Server Error</html>', { status: 500, statusText: 'Internal Server Error' }) });
    await expect(ledgerFor()).rejects.toThrow(/500/);

    stubSap({ SSDN: () => reply('<html>not json</html>') });
    await expect(ledgerFor()).rejects.toThrow(/unreadable/);
  });

  it('leaves out a reversed invoice — its reversal clears it, but nobody was paid', async () => {
    stubSap({ SSDN: ledger([
      LIVE_ROW,
      { ...LIVE_ROW, belnr: '5120250001', is_reversed: true, stblg: '5120250002' },
      { ...LIVE_ROW, belnr: '5120250003', stblg: '5120250004' },
    ]) });

    const { data } = await ledgerFor();

    expect(data.payments.map((p) => p.accountingDoc)).toEqual(['5120250000']);
  });

  it('leaves out an item with no clearing document, and one from another company code', async () => {
    stubSap({ SSDN: ledger([
      LIVE_ROW,
      { ...LIVE_ROW, belnr: '5120250005', augbl: '', augdt: 0 },
      { ...LIVE_ROW, belnr: '5120250006', bukrs: 'OTHR' },
    ]) });

    const { data } = await ledgerFor();

    expect(data.payments.map((p) => p.accountingDoc)).toEqual(['5120250000']);
  });

  it('names the payment method as SAP describes it', async () => {
    stubSap({ SSDN: ledger([{ ...LIVE_ROW, zlsch: 'C' }]) }, {
      methods: [{ PAYMENT_METHOD: 'C', DESCRIPTION: 'Cheque' }],
    });

    const { data } = await ledgerFor();

    expect(data.payments[0].paymentMethod).toBe('Cheque');
  });

  it('keeps a missing amount null, never 0', async () => {
    const { gross_amount: _gross, ...noGross } = LIVE_ROW;
    stubSap({ SSDN: ledger([noGross]) });

    const { data } = await ledgerFor();

    expect(data.payments[0].grossAmount).toBeNull();
  });
});

describe('linking a ledger row to the MIRO document the portal knows', () => {
  const vendor = { sapVendorCode: '1120250010' };
  const liveTds = (overrides = {}) => [{ SSDN: ledger([LIVE_TDS_ROW]) }, {
    miro: [LIVE_OPEN_MIRO_ROW, PARKED_MIRO_ROW, LIVE_MIRO_ROW],
    details: { 5105609742: LIVE_TDS_DETAIL, 5105609675: LIVE_OPEN_DETAIL },
    ...overrides,
  }];

  it('names the MIRO document, PO and currency, and the gross and TDS before withholding', async () => {
    stubSap(...liveTds());

    const { data } = await ledgerFor(CONFIG, vendor);

    expect(data.payments).toEqual([expect.objectContaining({
      miroDoc: '5105609742',
      accountingDoc: '5120250224',
      poNumber: '4500022787',
      currency: 'INR',
      // The ledger says 800 / 0; the invoice is 1000 with 200 withheld.
      grossAmount: 1000,
      tdsDeducted: 200,
      netDisbursed: 800,
    })]);
  });

  it('learns each pairing once: a second read asks SAP nothing new', async () => {
    stubSap(...liveTds());
    const driver = createS4ODataDriver({ config: CONFIG, secrets: {} });

    await driver.vendorPaymentDisplay({ vendor });
    const asked = detailCalls();
    global.fetch.mockClear();
    const { data } = await driver.vendorPaymentDisplay({ vendor });

    expect(asked).toEqual(expect.arrayContaining(['5105609742']));
    expect(detailCalls()).toEqual([]);
    expect(data.payments[0].miroDoc).toBe('5105609742');
  });

  it('asks a parked invoice again only after the recheck interval', async () => {
    // A ledger row no MIRO document pairs with keeps the search going.
    stubSap({ SSDN: ledger([{ ...LIVE_TDS_ROW, belnr: '3100000000', blart: 'KR' }]) }, {
      miro: [PARKED_MIRO_ROW], details: {},
    });
    const driver = createS4ODataDriver({ config: { ...CONFIG, unpostedInvoiceRecheckMs: 60_000 }, secrets: {} });
    const now = jest.spyOn(Date, 'now');
    const start = Date.now();

    now.mockReturnValue(start);
    await driver.vendorPaymentDisplay({ vendor });
    now.mockReturnValue(start + 30_000);
    await driver.vendorPaymentDisplay({ vendor });
    now.mockReturnValue(start + 61_000);
    await driver.vendorPaymentDisplay({ vendor });
    now.mockRestore();

    expect(detailCalls()).toEqual(['5105609852', '5105609852']);
  });

  it('leaves a direct FI posting (no MIRO document) unlinked', async () => {
    const [, sap] = liveTds();
    stubSap({ SSDN: ledger([{ ...LIVE_TDS_ROW, belnr: '3100000000', blart: 'KR', gross_amount: 12000, net_paid: 12000 }]) }, sap);

    const { data } = await ledgerFor(CONFIG, vendor);

    expect(data.payments).toEqual([expect.objectContaining({ miroDoc: null, accountingDoc: '3100000000', grossAmount: 12000 })]);
  });

  it('keeps the ledger\'s amounts when the MIRO document nets to something else', async () => {
    stubSap(...liveTds({ details: { 5105609742: { ...LIVE_TDS_DETAIL, NET_DISBURSED: 750, TDS_DEDUCTED: 250 } } }));

    const { data } = await ledgerFor(CONFIG, vendor);

    expect(data.payments[0]).toMatchObject({ miroDoc: '5105609742', grossAmount: 800, tdsDeducted: 0 });
  });

  it('asks again for the amounts of an invoice first seen open, once it has cleared', async () => {
    stubSap(...liveTds({ details: { 5105609742: { ...LIVE_TDS_DETAIL, STATUS: 'OPEN', TDS_DEDUCTED: 0, NET_DISBURSED: 1000 } } }));
    const driver = createS4ODataDriver({ config: CONFIG, secrets: {} });
    // First seen while open: linked, but no cleared amounts to trust.
    const first = await driver.vendorPaymentDisplay({ vendor });
    expect(first.data.payments[0]).toMatchObject({ miroDoc: '5105609742', grossAmount: 800 });

    stubSap(...liveTds());
    const { data } = await driver.vendorPaymentDisplay({ vendor });

    expect(detailCalls()).toEqual(['5105609742']);
    expect(data.payments[0]).toMatchObject({ grossAmount: 1000, tdsDeducted: 200 });
  });

  it('still shows the ledger when the MIRO list cannot be read', async () => {
    stubSap(...liveTds());
    const http = require('http');
    http.request = () => { throw new Error('connect ECONNREFUSED'); };

    const { data } = await ledgerFor(CONFIG, vendor);

    expect(data.payments).toEqual([expect.objectContaining({ miroDoc: null, accountingDoc: '5120250224', netDisbursed: 800 })]);
  });
});

describe('sweepPayments against the live ledger row', () => {
  beforeEach(() => seedClient());

  it('settles the invoice sweepInvoices recorded, at its full gross with the TDS SAP withheld', async () => {
    // Preconditions, not what is under test: the vendor, its order, and the
    // invoice exactly as sweepInvoices records it from the live MIRO row —
    // keyed by its MIRO document 5105609742, never the ledger's 5120250224.
    await runWithTenant('CLT-0001', async () => {
      await prisma.vendor.create({ data: {
        vendorId: 'VND-LEDGER', sapVendorCode: '1120250010', companyName: 'Ledger Test Supplies',
        gstin: '27AAECL4821M1Z6', pan: 'AAECL4821M', email: 'ledger@example.com',
      } });
      await prisma.purchaseOrder.create({ data: {
        id: 'PO-2026-0101', vendorId: 'VND-LEDGER', sapPoNumber: '4500022787', sapDocNumber: '4500022787', sapSyncState: 'synced', status: 'Open',
      } });
      await prisma.invoice.create({ data: {
        id: 'INV-2026-0101', poId: 'PO-2026-0101', vendorId: 'VND-LEDGER', invoiceNumber: 'LTS/101',
        invoiceDate: new Date('2026-08-24'), subTotal: 1000, taxAmount: 0, totalAmount: 1000,
        sapMiroDoc: '5105609742', status: 'Approved',
      } });
    });
    stubSap({ SSDN: ledger([LIVE_TDS_ROW]) }, {
      miro: [LIVE_OPEN_MIRO_ROW, PARKED_MIRO_ROW, LIVE_MIRO_ROW],
      details: { 5105609742: LIVE_TDS_DETAIL, 5105609675: LIVE_OPEN_DETAIL },
    });

    await runWithTenant('CLT-0001', () => sweepPayments({
      job: { clientId: 'CLT-0001', args: {} },
      adapter: buildTransientAdapter({ clientId: 'CLT-0001', driver: 's4_odata', config: CONFIG, secrets: {} }),
    }));

    const invoice = await runWithTenant('CLT-0001', () => prisma.invoice.findFirst({ where: { id: 'INV-2026-0101' } }));
    expect(invoice).toMatchObject({ status: 'Cleared', sapMiroDoc: '5105609742' });

    const payment = await runWithTenant('CLT-0001', () => prisma.payment.findFirst({ where: { vendorId: 'VND-LEDGER' }, include: { items: true } }));
    expect(payment).toMatchObject({ sapPaymentDoc: '5300000017', utrCode: null, paymentMethod: null });
    expect(payment.paymentDate.toISOString().slice(0, 10)).toBe('2026-08-24');
    expect(Number(payment.netAmount)).toBe(800);
    // Settled in full: an item at the ledger's 800 would leave 200 "owed".
    expect(payment.items.map((item) => [Number(item.grossAmount), Number(item.tdsDeducted)])).toEqual([[1000, 200]]);
  });
});
