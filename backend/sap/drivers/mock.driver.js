const { assertImplements } = require('../contract');
const { toNumber: toQty } = require('../../utils/quantity');
const { sapDateToIso } = require('../mappings/dates');

// The mock SAP system.
//
// Everything in here used to live as `setTimeout` blocks and `Math.random()`
// calls inside five controllers. That arrangement had two costs: the business
// rules of a *simulation* were tangled with the business rules of the product,
// and the two famous delays — ten seconds to a goods receipt, twelve to an
// F110 payment run — were magic numbers nobody could change without editing a
// controller. Both are now this driver's configuration, which means a demo can
// run at 10s, a test at 0ms, and a design partner's pilot somewhere in between,
// with no code change anywhere.
//
// The rule this file obeys: it invents SAP's *answers* — document numbers,
// acceptance quantities, TDS deductions, timing — and nothing else. It does not
// touch the database. Persisting an answer is the caller's job, via the
// handler passed to a deferred method.
//
// awaitGoodsReceipt/awaitPaymentRun no longer own a timer (Phase 1 of
// docs/04-sap-runtime-engineering-plan.md moved that to jobs/worker.js): each
// is now a one-shot probe, called once per job attempt, that answers once
// `timings.*Ms` of wall-clock time has passed since the job was created —
// same delay semantics as before, just measured against a durable timestamp
// instead of owning a setTimeout.

const DEFAULT_TIMINGS = {
  goodsReceiptMs: 10000,
  paymentRunMs:   12000,
};

const DEFAULT_BEHAVIOUR = {
  // Share of a delivered quantity the mock warehouse accepts; the remainder is
  // rejected with an inspection reason, which is what exercises the 3-way match.
  grnAcceptanceRate: 0.95,
  // Section 194C withholding, applied by the payment run.
  tdsRate: 0.01,
  companyCode: '1000',
  plant: '1000',
  bankName: 'HDFC Bank Ltd',
  paymentMethod: 'NEFT',
};

const digits = (n) => Math.floor(10 ** (n - 1) + Math.random() * 9 * 10 ** (n - 1));

// Mirrors s4odata.driver.js's declaredCompanyCodes — unset (the mock's
// default) means no scoping at all, so every existing demo/test keeps
// seeing every order; a test exercising issue #62's filtering sets
// config.companyCodes explicitly, same as a real tenant would.
const declaredCompanyCodes = (config = {}) => {
  if (Array.isArray(config.companyCodes)) return config.companyCodes.map(String).map((s) => s.trim()).filter(Boolean);
  return String(config.companyCodes || '').split(',').map((s) => s.trim()).filter(Boolean);
};

const CATALOGUE = [
  { code: 'MAT-3849', desc: 'Steel Pipe 3" SCH40' },
  { code: 'MAT-9210', desc: 'Flange 3" ANSI 150#' },
  { code: 'MAT-5531', desc: 'Hex Bolt M12x50 Grade 8.8' },
  { code: 'MAT-1029', desc: 'Gasket 3" Non-Asbestos' },
];

/**
 * @param {object} options
 * @param {object} [options.config]  the tenant's SapConnection.config
 * @param {string} [options.clientId]
 */
// A stable stand-in for the purchase order number SAP would have issued.
// Awarding an RFQ creates a local order with `sapPoNumber: null` — the portal
// does not create purchase orders in SAP — so the simulator supplies the number
// its real counterpart would, derived from the order id rather than random so
// repeated reads agree with each other.
const mockSapPoNumber = (po) => {
  if (po.sapPoNumber) return po.sapPoNumber;
  const serial = String(po.id || '').replace(/\D/g, '').padStart(8, '0').slice(-8);
  return `45${serial}`;
};

// The FPLA plan number SAP would have assigned to an item's invoicing plan.
// Derived from the order and item rather than random, for the same reason as
// mockSapPoNumber: two reads of the same plan must agree.
const mockPlanNumber = (po, item) =>
  `${String(po?.id || '').replace(/\D/g, '').padStart(6, '0').slice(-6)}${String(item?.line ?? 0).padStart(4, '0')}`;

// The plan dates cross the driver boundary as ISO "YYYY-MM-DD" strings, never
// as Date objects, so a caller cannot tell which driver answered.
const isoDay = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null);

// A stable stand-in for the MIRO document an AP clerk would have posted.
// Derived from the invoice id rather than random, so every poll of
// vendorMiroDisplay reports the same number for the same invoice. A
// discovery entry (config.discoveries.invoice — see the Discovery section
// below) has no portal id at all, since discovery is exactly the case where
// there isn't one yet — falls back to its poId so it still gets a stable
// number instead of every id-less entry colliding on the same one.
const mockMiroDoc = (invoice) => {
  const serial = String(invoice.id || invoice.poId || '').replace(/\D/g, '').padStart(6, '0').slice(-6);
  return `51${serial}${String(new Date(invoice.invoiceDate || Date.now()).getFullYear()).slice(-2)}`;
};

// The simulated delivery for each ASN, so asking twice answers the same
// number — the idempotency the real endpoint is asked for (PORTAL_ASN). Module
// level, because a driver instance does not outlive one adapter lookup; keyed
// on the ASN's pk, which unlike its business id is unique across tenants.
const mockDeliveries = new Map();
const deliveryKey = (asn) => asn.pk || asn.id;

const createMockDriver = ({ config = {} } = {}) => {
  // Timings default to zero under test: a suite must not wait twelve real
  // seconds to assert that a payment lands, and a timer outliving the test that
  // scheduled it is how a Jest run ends up leaking handles.
  const baseTimings = process.env.NODE_ENV === 'test'
    ? { goodsReceiptMs: 0, paymentRunMs: 0 }
    : DEFAULT_TIMINGS;

  const timings = { ...baseTimings, ...(config.timings || {}) };
  const behaviour = { ...DEFAULT_BEHAVIOUR, ...(config.behaviour || {}) };

  // --- Discovery (Phase 4 of docs/04-sap-runtime-engineering-plan.md) ------
  //
  // The one deliberate exception to this file's "no database access" rule
  // (see the header comment). A discovery sweep exists to find documents SAP
  // originated without portal involvement — a PO raised directly in ME21N, an
  // unsolicited GRN, a payment against an older invoice — which by
  // definition the portal has no record to hand this driver for. Without
  // *some* independent state, the mock can never simulate that, and
  // discovery would be undemoable and untestable end to end.
  // `config.discoveries.{po,payment,quotation,invoice}` is that state: a
  // small, explicit, opt-in seed (set from the platform console's SAP
  // screen or a test's transient config, same as `timings`/`behaviour`),
  // layered on top of — never replacing — whatever the caller already
  // knows about. Each entry is shaped like the caller's own input to the
  // same method, minus a portal `id`, since discovery is exactly the case
  // where there isn't one.
  const discoveries = {
    po: (config.discoveries?.po || []).map((po) => ({ ...po, id: null })),
    payment: (config.discoveries?.payment || []).map((p) => ({ ...p, id: null })),
    quotation: config.discoveries?.quotation || [],
    invoice: (config.discoveries?.invoice || []).map((inv) => ({ ...inv, id: null })),
    // An RFQ SAP raised directly (ME41) — the vendorRfqDisplay/vendorRfqDetail
    // case sweepQuotations.js exists to discover. Each entry is the whole
    // answer both methods need: `{ sapRfqNumber, date, currency,
    // purchasingOrg, open, items: [{ materialCode, description, quantity,
    // uom, plant }] }`. `open` says whether it is still in vendorRfqDisplay's
    // list (true) or only in vendorQuotationDisplay's fuller ledger (false,
    // i.e. closed) — the same open/closed signal a live system gives by an
    // RFQ falling out of ME43 while still appearing in ME48.
    rfq: config.discoveries?.rfq || [],
  };

  const driver = {
    name: 'mock',
    timings,
    behaviour,

    // --- Connectivity -----------------------------------------------------

    testConnection: async () => ({
      data: {
        ok: true,
        message: 'Mock SAP responded to RFC_PING',
        latencyMs: 1,
        detail: { system: 'MOCK', client: behaviour.companyCode, timings },
      },
    }),

    health: async () => ({ data: { status: 'healthy', detail: { simulated: true } } }),

    // --- Vendor master ----------------------------------------------------

    // Mirrors the real VENDOR_CR driver's { TYPE, MESSAGE, VENDOR } response
    // shape (see sap/drivers/s4odata.driver.js and sap/mappings/vendor-create.map.js)
    // without actually calling anything — `settings` (the tenant's
    // sapVendorCreate config group) is accepted for signature parity but
    // ignored, since the mock invents its own vendor code either way. Called
    // from approveVendor, so the code is minted and returned on the spot —
    // there is nothing left to wait on.
    vendorCreate: async ({ vendor, settings = {} }) => ({
      data: { sapVendorCode: vendor.sapVendorCode || `VND-${digits(5)}` },
      log: {
        vendorId: vendor.vendorId,
        payload: {
          vendorId: vendor.vendorId,
          companyName: vendor.companyName,
          gstin: vendor.gstin,
          pan: vendor.pan,
          email: vendor.email,
          accountGroup: settings.accountGroup,
        },
        status: 'SUCCESS',
        documentRef: String(vendor.pk),
      },
    }),

    // Real region/payment-terms codes pulled from a confirmed live sandbox
    // (Z REST catalogues), not invented — so a demo built against the mock
    // exercises the same dropdown shape the real driver's registration form
    // uses, and doesn't quietly let free-text region/payment-terms values
    // back in.
    vendorRegionCatalogue: async () => ({
      data: {
        regions: [
          { code: '01', label: 'Andra Pradesh' }, { code: '02', label: 'Arunachal Pradesh' },
          { code: '03', label: 'Assam' }, { code: '04', label: 'Bihar' },
          { code: '05', label: 'Goa' }, { code: '06', label: 'Gujarat' },
          { code: '07', label: 'Haryana' }, { code: '08', label: 'Himachal Pradesh' },
          { code: '09', label: 'Jammu und Kashmir' }, { code: '10', label: 'Karnataka' },
          { code: '11', label: 'Kerala' }, { code: '12', label: 'Madhya Pradesh' },
          { code: '13', label: 'Maharashtra' }, { code: '14', label: 'Manipur' },
          { code: '15', label: 'Megalaya' }, { code: '16', label: 'Mizoram' },
          { code: '17', label: 'Nagaland' }, { code: '18', label: 'Orissa' },
          { code: '19', label: 'Punjab' }, { code: '20', label: 'Rajasthan' },
          { code: '21', label: 'Sikkim' }, { code: '22', label: 'Tamil Nadu' },
          { code: '23', label: 'Tripura' }, { code: '24', label: 'Uttar Pradesh' },
          { code: '25', label: 'West Bengal' }, { code: '26', label: 'Andaman und Nico.In.' },
          { code: '27', label: 'Chandigarh' }, { code: '28', label: 'Dadra und Nagar Hav.' },
          { code: '29', label: 'Daman und Diu' }, { code: '30', label: 'Delhi' },
          { code: '31', label: 'Lakshadweep' }, { code: '32', label: 'Pondicherry' },
        ],
      },
    }),

    vendorPaymentTermsCatalogue: async () => ({
      data: {
        paymentTerms: [
          '0001', '0002', '0003', '0004', '0005', '0006', '0007', '0008', '0009',
          '0010', '0011', '0012', '0013', '0014', '0015', '0016', '0017',
          '1-01', '1-02', '2-10', 'JP01', 'JP02', 'JP03', 'JP04', 'JP05', 'JP10',
          'MF01', 'NT30', 'NT60', 'R001', 'SR00', 'T00D', 'T20D', 'T20E', 'T301', 'T40D',
          'ZB00', 'ZB01', 'ZB02', 'ZB03', 'ZB04', 'ZB05', 'ZB06', 'ZB07', 'ZB08',
          'ZB09', 'ZB10', 'ZB11', 'ZB13', 'ZB14', 'ZB15', 'ZB50', 'ZB99',
          'ZR01', 'ZR02', 'ZR03',
        ],
      },
    }),

    vendorPaymentMethodCatalogue: async () => ({
      data: {
        paymentMethods: [
          { code: '1', label: 'paymet by check' },
          { code: '5', label: 'paymet by check HPL1' },
          { code: 'C', label: 'Cheque' },
          { code: 'H', label: 'Payment method for HP00' },
          { code: 'K', label: 'cheque for kanvi' },
          { code: 'R', label: 'Cheque' },
          { code: 'S', label: 'check payment spl1' },
          { code: 'T', label: 'Bank Transfer' },
          { code: 'U', label: 'Cheque' },
        ],
      },
    }),

    // Mirrors the shape the real driver's zpo_grn_vendor/Detail endpoint
    // returns. The mock has no database access — the caller passes back the
    // POs it already tracks for this vendor, and this just re-describes them
    // (and their GRN-derived receipt quantities) the way the real endpoint would.
    //
    // `config.discoveries.po` is the one deliberate exception to "no database
    // access" (see the --- Discovery --- note near the bottom of this file):
    // a discovery sweep (Phase 4) needs SAP to have originated *something*
    // the portal doesn't already track, which this driver otherwise has no
    // way to produce. Seeded entries are PO-shaped like the caller's own
    // `pos`, minus a portal `id` — `mockSapPoNumber` falls through to their
    // explicit `sapPoNumber` exactly as it would for a real one.
    // Issue #62: `companyCode` used to be a single simulator-wide value
    // (`behaviour.companyCode`) no matter which order was asked about, which
    // made it impossible to demo or test the one thing that bug was about —
    // a vendor whose orders span more than one company code. A caller's own
    // `po.companyCode` (or a discovery seed's) wins when set; the behaviour
    // default is just what a plain demo PO gets when nobody's said otherwise.
    // Optional company-code scoping mirrors the real driver's
    // declaredCompanyCodes (s4odata.driver.js): set for a test that wants to
    // exercise filtering, left unset for every existing demo/test that
    // doesn't care.
    vendorPoGrnDisplay: async ({ pos = [] }) => {
      const allowed = declaredCompanyCodes(config);
      const inScope = (po) => !allowed.length || allowed.includes(String(po.companyCode || behaviour.companyCode));
      // `config.vanishedPoIds` — issue #73's own testing exception, same
      // shape of concession as `discoveries.po` above: a re-swept order this
      // driver otherwise always echoes straight back (it has no store of its
      // own to have dropped a row from), so the one deliberate way to test
      // "gone from SAP's ledger" is to name the portal id that should stop
      // appearing.
      const vanished = new Set((config.vanishedPoIds || []).map(String));
      const stillInSap = (po) => !vanished.has(String(po.id));

      return {
        data: {
          orders: [...pos.filter(stillInSap), ...discoveries.po].filter(inScope).map((po) => ({
            poNumber: mockSapPoNumber(po),
            // Which of the caller's own PurchaseOrder rows this is — the mock can
            // say so honestly because it built this row from that same `po`. The
            // real driver queries SAP directly by vendor code (see its own
            // vendorPoGrnDisplay) and has no such correlation, so it always
            // answers `poId: null` here; a caller that wants to persist the SAP
            // number it just discovered back onto its own record checks this
            // rather than assuming array order lines up between the two sides.
            poId: po.id,
            // ISO date string, matching the real driver's normalized shape
            // (see sapDotDateToIso in s4odata.driver.js) — callers that sort or
            // compare poDate as a string must not care which driver answered.
            poDate: po.createdDate ? new Date(po.createdDate).toISOString().slice(0, 10) : null,
            // Issue #315: the parties are echoed only when a test's discovery
            // names them, the same way the real endpoint omits them today.
            vendorCode: po.vendorCode || null,
            vendorGstin: po.vendorGstin || null,
            buyerGstin: po.buyerGstin || null,
            buyerName: po.buyerName,
            shipToCity: null,
            shipToState: null,
            companyCode: po.companyCode || behaviour.companyCode,
            docType: po.docType || null,
            currency: po.currency,
            netAmount: po.items.reduce((sum, item) => sum + item.netValue, 0),
            grossAmount: po.items.reduce((sum, item) => sum + item.netValue, 0),
            items: po.items.map((item) => ({
              itemNumber: String(item.line).padStart(5, '0'),
              materialCode: item.materialCode,
              description: item.description,
              orderedQuantity: item.quantity,
              receivedQuantity: item.grnQuantity,
              invoicedQuantity: item.grnQuantity,
              uom: item.uom,
              unitPrice: item.unitPrice,
              netAmount: item.netValue,
              grossAmount: item.netValue,
              grStatus: item.grnQuantity >= item.quantity ? 'Closed' : null,
              // Per line, not guessed from the order as a whole (issue #62) —
              // a real PO can ship from more than one plant.
              plant: item.plant || behaviour.plant,
              // Same two fields the real driver reads from ACC_ASSIGNMNT_CAT
              // and INV_PLANNO (issue #311). Echoed from the caller's line, or
              // from a discovery's own `invoicePlanNumber`; the simulator has
              // no purchasing master to read either from.
              accountAssignmentCategory: item.accountAssignmentCategory || null,
              invoicePlanNumber: item.invoicePlanNumber
                || (item.invoicePlan?.enabled ? item.invoicePlan.planNumber || null : null),
              grns: [],
              // Echoed from the caller's line (issue #313), or from a
              // discovery's own `serviceEntries`; the simulator has no service
              // procurement of its own to post entry sheets from.
              serviceEntries: Array.isArray(item.serviceEntries) ? item.serviceEntries : [],
            })),
          })),
        },
      };
    },

    // --- Invoicing plans (FPLA/FPLT) ------------------------------------
    //
    // The simulator has no invoicing-plan store of its own, and inventing one
    // would be inventing SAP's *records* rather than its *answers* — the line
    // this driver does not cross. So it reads back the plans the portal has
    // already configured on the order, in the same normalized shape the real
    // driver produces, and mints the FPLA plan number SAP would have assigned.
    poInvoicePlanDisplay: async ({ po }) => ({
      data: {
        poNumber: mockSapPoNumber(po || {}),
        plans: (po?.items || [])
          .filter((item) => item.invoicePlan?.enabled)
          .map((item) => {
            const plan = item.invoicePlan;
            return {
              line: item.line,
              planNumber: plan.planNumber || mockPlanNumber(po, item),
              type: plan.type,
              frequency: plan.frequency || null,
              invoicingRule: plan.invoicingRule || null,
              periodicAmount: plan.periodicAmount ?? null,
              currency: plan.currency || po.currency || 'INR',
              startDate: isoDay(plan.startDate),
              endDate: isoDay(plan.endDate),
              reference: plan.reference || null,
              lines: (plan.lines || []).map((line) => ({
                lineNumber: line.lineNumber,
                description: line.description || null,
                settlementDate: isoDay(line.settlementDate),
                billingDate: isoDay(line.billingDate || line.settlementDate),
                percentage: line.percentage || 0,
                amount: line.amount,
                // SAP reports the billing status (FKSAF) and the billing block
                // (FAKSP) separately; the portal's own record of which invoice
                // covered a date is not something SAP would echo back.
                status: line.status,
                blocked: Boolean(line.blocked),
              })),
            };
          }),
      },
    }),

    // The one document the portal creates in SAP (§5.6, ADR-0042). The
    // simulator's job here is to answer with a purchase order number the way
    // SAP would — derived, not random, so two reads of the same order agree,
    // and in the 45xxxxxxx range real orders use. It invents nothing else: the
    // asset number is echoed back exactly as the caller sent it, because the
    // simulator has no asset master either and pretending otherwise would hide
    // the very gap that makes this operator-entered in the first place.
    poAssetCreate: async ({ vendor, order, items }) => {
      const sapPoNumber = `45${String(digits(8))}`;
      return {
        data: { sapPoNumber, message: `Asset PO ${sapPoNumber} created successfully`, items: (items || []).length },
        log: {
          vendorId: vendor.vendorId,
          payload: {
            sapPoNumber,
            companyCode: order.companyCode,
            purchasingOrg: order.purchasingOrg,
            vendor: vendor.sapVendorCode,
            items: (items || []).map((item) => ({
              description: item.description,
              quantity: toQty(item.quantity),
              unitPrice: item.unitPrice,
              assetNumber: item.assetNumber,
              assetSubNumber: item.assetSubNumber,
            })),
          },
          documentRef: sapPoNumber,
        },
      };
    },

    // The simulator's answer to "which plan does SAP hold on each line". Like
    // poInvoicePlanDisplay above it reads back what the portal configured
    // rather than inventing a store — so it can never surface a plan the portal
    // does not already know about, which is precisely the case the real
    // driver's zpo_grn/Detail read exists to cover. Nothing to be done about
    // that here without the simulator growing records of its own.
    // Answers for every line, matching the real driver: `planNumber` is null on
    // an unplanned line rather than the line being absent, and the account
    // assignment category is echoed back from the line the caller passed in —
    // the simulator holds no purchasing master of its own to read it from.
    poInvoicePlanNumbers: async ({ po }) => ({
      data: {
        poNumber: mockSapPoNumber(po || {}),
        lines: (po?.items || []).map((item) => ({
          line: item.line,
          planNumber: item.invoicePlan?.enabled
            ? (item.invoicePlan.planNumber || mockPlanNumber(po, item))
            : null,
          accountAssignmentCategory: item.accountAssignmentCategory || null,
        })),
      },
    }),

    // The single-order detail, built from the caller's own record like every
    // other read here. Parties the portal does not hold are null, not invented:
    // the simulator has no vendor or plant master to read an address from.
    poDetailDisplay: async ({ po }) => {
      if (!po?.sapPoNumber) return { data: { order: null } };
      const lines = (po.items || []).map((item) => ({
        line: item.line,
        itemNumber: String(item.line).padStart(5, '0'),
        materialCode: item.materialCode || null,
        description: item.description,
        orderedQuantity: item.quantity,
        receivedQuantity: item.grnQuantity || 0,
        invoicedQuantity: 0,
        uom: item.uom,
        unitPrice: item.unitPrice,
        netAmount: item.netValue,
        grossAmount: item.netValue,
        grStatus: (item.grnQuantity || 0) >= item.quantity ? 'Closed' : 'Open',
        plant: item.plant || behaviour.plant,
        storageLocation: null,
        taxCode: item.taxCode || null,
        taxes: [],
        expenseAccount: null,
        costCode: null,
        status: null,
        documentType: null,
        invoicePlanNumber: item.invoicePlan?.planNumber || null,
        accountAssignmentCategory: item.accountAssignmentCategory || null,
        grns: [],
        serviceEntries: [],
      }));
      const emptyParty = { name: null, street: null, street2: null, city: null, state: null, postalCode: null, gstin: null };
      const total = lines.reduce((sum, line) => sum + (line.netAmount || 0), 0);
      return {
        data: {
          order: {
            poNumber: po.sapPoNumber,
            poDate: po.createdDate ? new Date(po.createdDate).toISOString().slice(0, 10) : null,
            lastChangedOn: null,
            createdBy: null,
            companyCode: po.companyCode || behaviour.companyCode,
            region: null,
            status: null,
            currency: po.currency || 'INR',
            requisitionNumber: null,
            transporter: null,
            netAmount: total,
            grossAmount: total,
            buyer: { ...emptyParty, code: null, name: po.buyerName || null, gstin: po.buyerGstin || null },
            shipTo: emptyParty,
            vendor: { ...emptyParty, code: null },
            lines,
          },
        },
      };
    },

    poInvoicePlanUpdate: async ({ po, item, plan }) => {
      const planNumber = plan.planNumber || mockPlanNumber(po, item);
      return {
        data: { planNumber, line: item.line, dates: (plan.lines || []).length },
        log: {
          vendorId: po.vendorId,
          payload: {
            poNumber: mockSapPoNumber(po),
            item: String(item.line).padStart(5, '0'),
            planNumber,
            planType: plan.type,
            frequency: plan.frequency || null,
            invoicingRule: plan.invoicingRule || null,
            dates: (plan.lines || []).length,
          },
          documentRef: `${po.id}/${item.line}`,
        },
      };
    },

    // Mirrors the shape the real driver's ZME43/ME43 endpoint returns. The
    // mock has no database access, so the caller passes back the RFQs this
    // vendor was invited to; each becomes a synthetic SAP RFQ document.
    // `discoveries.rfq` entries marked `open` (or with `open` omitted —
    // defaulting open is the common case a test wants) are added alongside,
    // items included — confirmed live 2026-09-24 that the real endpoint now
    // embeds each RFQ's own line items (real requested quantity included,
    // unlike zpo_grn/Detail's ORDERED_QUANTITY). A closed discovery entry is
    // deliberately left out here (matching the real ME43, which drops a
    // closed RFQ from its list) — vendorRfqDetail below is what still
    // answers for one of those.
    vendorRfqDisplay: async ({ rfqs = [] }) => ({
      data: {
        // Dates are the SAP YYYYMMDD string the real endpoint sends, not a Date
        // — same convention as vendorQuotationDisplay below, so a caller that
        // sorts or formats this field cannot care which driver answered.
        documents: [
          ...rfqs.map((rfq) => ({
            sapRfqNumber: `6${digits(9)}`,
            date: rfq.createdDate
              ? new Date(rfq.createdDate).toISOString().slice(0, 10).replace(/-/g, '')
              : null,
            currency: rfq.currency || 'INR',
            purchasingOrg: rfq.purchasingOrg || '1000',
            items: [],
          })),
          ...discoveries.rfq
            .filter((rfq) => rfq.open !== false)
            .map((rfq) => ({
              sapRfqNumber: rfq.sapRfqNumber,
              date: rfq.date || null,
              currency: rfq.currency || 'INR',
              purchasingOrg: rfq.purchasingOrg || '1000',
              items: (rfq.items || []).map((item, index) => ({
                line: item.line || (index + 1) * 10,
                materialCode: item.materialCode || null,
                description: item.description || null,
                quantity: item.quantity || 0,
                uom: item.uom || 'EA',
                plant: item.plant || null,
              })),
            })),
        ],
      },
    }),

    // Mirrors the shape the real driver's ZCL_ME48/vendor endpoint returns.
    // That endpoint is named for ME48 Display Quotation but actually hands
    // back every purchasing document on the vendor code — quotations and POs
    // together (see the note on vendorQuotationDisplay in s4odata.driver.js) —
    // so the mock does the same, from the RFQs and POs the caller passes back.
    // Dates are the SAP YYYYMMDD string the real endpoint sends, not ISO.
    // `config.discoveries.quotation` entries are already shaped like a
    // finished row here (documentNumber/documentType/date/currency/
    // purchasingOrg) — unlike po/payment there is no portal record they
    // could otherwise resemble, so there is nothing to derive them from.
    vendorQuotationDisplay: async ({ rfqs = [], pos = [] }) => {
      const sapDate = (value) => (value ? new Date(value).toISOString().slice(0, 10).replace(/-/g, '') : null);

      return {
        data: {
          documents: [
            ...rfqs.map((rfq) => ({
              documentNumber: `6${digits(9)}`,
              documentType: 'Quotation',
              date: sapDate(rfq.createdDate),
              currency: rfq.currency || 'INR',
              purchasingOrg: rfq.purchasingOrg || '1000',
            })),
            ...discoveries.rfq.map((rfq) => ({
              documentNumber: rfq.sapRfqNumber,
              documentType: 'Quotation',
              date: rfq.date || null,
              currency: rfq.currency || 'INR',
              purchasingOrg: rfq.purchasingOrg || '1000',
            })),
            ...pos.map((po) => ({
              documentNumber: mockSapPoNumber(po),
              documentType: 'Purchase Order',
              date: sapDate(po.createdDate),
              currency: po.currency || 'INR',
              purchasingOrg: po.purchasingOrg || '1000',
            })),
            ...discoveries.quotation,
          ],
        },
      };
    },

    // Mirrors the shape the real driver's zpo_grn/Detail endpoint returns for
    // an RFQ number. Only `discoveries.rfq` entries are answerable — the
    // portal-mirror rows vendorRfqDisplay/vendorQuotationDisplay synthesize
    // above carry a fresh random number on every call, so a caller could
    // never look one back up by number even if this tried; returning null for
    // them is the same "nothing to report" a real vanished/mistyped document
    // number gets, not a special case.
    vendorRfqDetail: async ({ rfqNumber }) => {
      const rfq = discoveries.rfq.find((entry) => entry.sapRfqNumber === rfqNumber);
      if (!rfq) return { data: null };

      return {
        data: {
          rfqNumber: rfq.sapRfqNumber,
          date: rfq.date || null,
          buyerName: rfq.buyerName || 'SAP System Procurement',
          buyerGstin: rfq.buyerGstin || null,
          shipToCity: rfq.shipToCity || null,
          shipToState: rfq.shipToState || null,
          companyCode: rfq.companyCode || null,
          currency: rfq.currency || 'INR',
          items: (rfq.items || []).map((item, index) => ({
            line: item.line || (index + 1) * 10,
            type: item.type || 'AN',
            materialCode: item.materialCode || null,
            description: item.description || null,
            quantity: item.quantity || 0,
            uom: item.uom || 'EA',
            plant: item.plant || null,
          })),
        },
      };
    },

    // Mirrors the shape the real driver's zpayment_api/payment endpoint
    // returns. As above, the mock has no database access — the caller passes
    // back the Payment record it already has for this invoice (if any), and
    // this just re-describes it the way the real endpoint would.
    invoicePaymentDetail: async ({ payment }) => {
      if (!payment) return { data: { found: false } };
      return {
        data: {
          found: true,
          status: 'CLEARED',
          grossAmount: payment.grossAmount,
          tdsDeducted: payment.tdsDeducted,
          netDisbursed: payment.netAmount,
          clearingDocument: payment.sapPaymentDoc || null,
          clearingDate: payment.paymentDate,
          postingDate: payment.paymentDate,
          paymentMethod: payment.paymentMethod || null,
          utrReference: payment.utrCode || null,
        },
      };
    },

    // The vendor's whole payment ledger. The real driver assembles this from
    // SAP's MIRO display plus a clearing read per document; the mock has no
    // database (see file header), so the caller hands back the Payment rows it
    // already holds for the vendor and this re-describes them in the same
    // shape. Every mock payment is by definition cleared — awaitPaymentRun
    // only ever produces settled ones. `config.discoveries.payment` entries
    // are shaped like the caller's own Payment rows (poId is a SAP PO number
    // here, matching poNumber below).
    vendorPaymentDisplay: async ({ payments = [] }) => ({
      data: {
        payments: [...payments, ...discoveries.payment].map((payment) => ({
          miroDoc: payment.sapMiroDoc || null,
          fiscalYear: payment.fiscalYear ? String(payment.fiscalYear) : String(new Date(payment.paymentDate).getFullYear()),
          poNumber: payment.poId,
          supplierReference: payment.invoiceNumber || null,
          companyCode: behaviour.companyCode,
          currency: 'INR',
          status: 'CLEARED',
          grossAmount: payment.grossAmount,
          tdsDeducted: payment.tdsDeducted,
          netDisbursed: payment.netAmount,
          clearingDocument: payment.sapPaymentDoc || null,
          clearingDate: payment.paymentDate,
          postingDate: payment.paymentDate,
          paymentMethod: payment.paymentMethod || behaviour.paymentMethod,
          utrReference: payment.utrCode || null,
        })),
      },
    }),

    // Mirrors the shape the real driver's zmiro_display/MIRO endpoint
    // returns. The mock never touches the database (see file header), so it
    // cannot look invoices up itself — the caller passes back the same
    // invoices it already tracks, and this just re-describes them the way
    // SAP's own MIRO display would.
    //
    // The simulator stands in for an AP clerk who has already posted the
    // invoice: it *mints* the MIRO number here rather than echoing one the
    // portal wrote, because nothing in the portal writes one any more. The
    // number is derived from the invoice id so it is stable across polls —
    // discovery matches on it repeatedly, and a fresh random number each call
    // would never converge.
    vendorMiroDisplay: async ({ vendor, invoices = [] }) => ({
      data: {
        documents: [...invoices, ...discoveries.invoice].map((invoice) => ({
          miroDoc: invoice.sapMiroDoc || mockMiroDoc(invoice),
          fiscalYear: String(new Date(invoice.invoiceDate).getFullYear()),
          docType: 'RD',
          // ISO days, as the s4odata driver returns them (issue #349).
          docDate: sapDateToIso(invoice.invoiceDate),
          postingDate: sapDateToIso(invoice.invoiceDate),
          supplierReference: invoice.invoiceNumber || null,
          poNumber: invoice.poId,
          companyCode: behaviour.companyCode,
          currency: invoice.currency,
          grossAmount: invoice.totalAmount,
          // Same meaning as the s4odata driver's: net is the sum of the lines,
          // tax is gross less net. Not TAXABLE_AMOUNT, which is not the
          // subtotal on the live system (issue #349).
          netAmount: invoice.subTotal,
          taxAmount: Math.max(Number(invoice.totalAmount) - Number(invoice.subTotal), 0),
          taxCode: invoice.taxCode,
          paymentTerm: '',
          items: (invoice.items || []).map((item) => ({
            poNumber: invoice.poId,
            poItem: String(item.line).padStart(5, '0'),
            materialCode: item.materialCode,
            amount: item.amount,
            quantity: item.quantity,
            uom: 'EA',
            totalValue: item.amount,
          })),
        })),
      },
    }),

    vendorVerifyKyc: async ({ vendor, result }) => ({
      data: { gstinValid: result.gstinValid, panValid: result.panValid },
      log: {
        vendorId: vendor.vendorId,
        payload: { gstin: vendor.gstin, pan: vendor.pan, result },
        status: result.gstinValid && result.panValid ? 'SUCCESS' : 'FAILED',
        documentRef: String(vendor.pk),
      },
    }),

    vendorBankUpdate: async ({ vendor, bank }) => ({
      data: {},
      log: {
        vendorId: vendor.vendorId,
        // Never log a full account number — the last four identify it.
        payload: {
          sapVendorCode: vendor.sapVendorCode,
          bankName: bank.bankName,
          ifscCode: bank.ifscCode,
          accountNumber: bank.accountNumber ? `****${String(bank.accountNumber).slice(-4)}` : undefined,
        },
        status: 'SUCCESS',
        documentRef: String(vendor.pk),
      },
    }),

    vendorReject: async ({ vendor, reason }) => ({
      data: {},
      log: {
        vendorId: vendor.vendorId,
        payload: { status: 'Rejected', reason },
        documentRef: String(vendor.pk),
      },
    }),

    // --- Sourcing ---------------------------------------------------------

    // Mirrors the real driver's ZQUOT_NETPR/QUOT_UPDPR: always accepts the
    // price update and echoes the document number back, the way SAP's `{
    // STATUS: 'S', MESSAGE, RFQ_NUMBER }` response does.
    quotationUpdatePrice: async ({ vendor, sapRfqNumber, items = [] }) => ({
      data: { status: 'S', message: 'Quotation updated successfully', sapRfqNumber },
      log: {
        vendorId: vendor?.vendorId,
        payload: { rfq_number: sapRfqNumber, items },
        status: 'SUCCESS',
        documentRef: sapRfqNumber,
      },
    }),

    // --- Purchase order acknowledgement ------------------------------------

    // Mirrors zasn/post's acknowledgement block (ADR-0050): SAP replaces the
    // line's AB confirmations, so the same acknowledgement twice is the same
    // answer. A real SAP warns about a date in the past or on a non-working
    // day; the simulator has no factory calendar, so it warns about neither.
    //
    // Where it differs on purpose: an acknowledgement with no lines. The real
    // driver, once its path is set, refuses one ('no_lines' — an AB row needs
    // a date). The simulator keeps it as a portal record instead, so the
    // one-click acknowledgement the demo tenants and most test suites use
    // still works; tests/po-acknowledge.test.js covers the refusal against
    // the S/4 driver.
    poAcknowledge: async ({ po, vendor, acknowledgementNo, lines = [] }) => {
      if (!lines.length) return { data: { acknowledged: false, reason: 'portal_only' } };
      return {
        data: { acknowledged: true, message: 'PO Confirmation Updated Successfully', warnings: [] },
        log: {
          vendorId: vendor?.vendorId,
          payload: {
            po_number: po.sapPoNumber,
            acknowledgement: { acknowl_no: acknowledgementNo || '', confirmations: lines.length },
          },
          status: 'SUCCESS',
          documentRef: po.sapPoNumber,
        },
      };
    },

    // --- Delivery and goods receipt ---------------------------------------

    // Mirrors the contract docs/abap-requests/inbound-delivery.md asks the
    // real endpoint for, including its idempotency: the same ASN (PORTAL_ASN) asked
    // for twice gets the same delivery, so a retried job never makes a second.
    inboundDeliveryCreate: async ({ asn, po, vendor }) => {
      const existing = mockDeliveries.get(deliveryKey(asn));
      const delivery = existing || `018${digits(7)}`;
      mockDeliveries.set(deliveryKey(asn), delivery);
      return {
        data: { created: true, delivery, existing: Boolean(existing) },
        log: {
          vendorId: vendor?.vendorId || asn.vendorId,
          payload: { PORTAL_ASN: asn.id, INVOICE_NO: asn.invoiceReference, PO_NUMBER: po.sapPoNumber, DELIVERY: delivery, ITEMS: (asn.items || []).length, ACKNOWLEDGED: (asn.items || []).filter((item) => item.acknowledges).length },
          status: 'SUCCESS',
          documentRef: delivery,
        },
      };
    },

    inboundDeliveryChange: async ({ asn, previous }) => ({
      data: { changed: true, delivery: previous.sapInboundDelivery },
      log: {
        vendorId: asn.vendorId,
        payload: { DELIVERY: previous.sapInboundDelivery, PORTAL_ASN: previous.id, ITEMS: (asn.items || []).length },
        status: 'SUCCESS',
        documentRef: previous.sapInboundDelivery,
      },
    }),

    inboundDeliveryCancel: async ({ asn, vendorId }) => {
      mockDeliveries.delete(deliveryKey(asn));
      return {
        data: { cancelled: true, delivery: asn.sapInboundDelivery },
        log: {
          vendorId: vendorId || asn.vendorId,
          payload: { DELIVERY: asn.sapInboundDelivery, PORTAL_ASN: asn.id },
          status: 'SUCCESS',
          documentRef: asn.sapInboundDelivery,
        },
      };
    },

    // One-shot probe, called once per job attempt (jobs/worker.js) rather
    // than owning its own timer — see docs/04-sap-runtime-engineering-plan.md
    // Phase 1.6. `startedAt` is the job's createdAt, threaded through by
    // jobs/handlers/awaitGoodsReceipt.js; timings.goodsReceiptMs keeps its
    // old meaning (a wall-clock delay), just measured against that instead of
    // a driver-owned setTimeout. A caller with no `startedAt` (a direct driver
    // call, e.g. in a test) gets an immediate answer rather than one that can
    // never arrive — the honest failure mode for a simulator is "too eager",
    // not "hangs forever".
    awaitGoodsReceipt: async ({ asn, po, vendorId, startedAt }, handler) => {
      const startedAtMs = startedAt ? new Date(startedAt).getTime() : 0;
      if (Date.now() - startedAtMs < timings.goodsReceiptMs) return false;

      const postingDate = new Date();
      // MBLNR (the bare document number) only becomes unique together with
      // MJAHR, its fiscal year — see the id-collision note on GRN.sapDocYear
      // in schema.prisma. Minting the year into the id here keeps the
      // simulator honest about that even though nothing forces a collision
      // in a short-lived test run.
      const docYear = postingDate.getFullYear();
      await handler({
        data: {
          grnId: `GRN-${docYear}-1800${digits(5)}`,
          sapMigoDoc: `MIGO-18${digits(9)}`,
          sapDocYear: docYear,
          postingDate,
          receivedBy: 'SAP Warehouse Staff',
          items: asn.items.map((item) => {
            // asn is passed in raw (unlike po, which the caller already ran
            // through formatPo) — shippedQuantity is Decimal-typed (issue
            // #65), so this converts before using it in arithmetic.
            const received = toQty(item.shippedQuantity);
            const accepted = Math.round(received * behaviour.grnAcceptanceRate);
            const rejected = received - accepted;
            return {
              line: item.line,
              materialCode: item.materialCode,
              description: item.description,
              receivedQuantity: received,
              acceptedQuantity: accepted,
              rejectedQuantity: rejected,
              rejectionReason: rejected > 0 ? 'Surface inspection defect / Dimensional variance' : undefined,
              uom: item.uom || 'EA',
            };
          }),
        },
        // `grn` is whatever the handler persisted, so the log carries the real
        // stored document rather than the driver's draft of it.
        logs: (answer, grn) => [
          {
            transaction: 'GOODS_RECEIPT',
            vendorId: vendorId || asn.vendorId,
            payload: grn,
            documentRef: grn.id,
          },
          {
            transaction: 'GOODS_RECEIPT_READ',
            vendorId: vendorId || asn.vendorId,
            payload: { migoDoc: grn.sapMigoDoc, items: grn.items },
            documentRef: grn.id,
          },
        ],
      });
      return true;
    },

    // --- Invoice and payment ----------------------------------------------

    // Same one-shot shape as awaitGoodsReceipt above. sapPaymentDoc/runId/
    // utrCode are deterministic — a pure function of the vendor and the
    // calendar day — rather than random (issue #63): an F110 run pays a
    // vendor's several open invoices together, one clearing document for
    // all of them, and jobs/handlers/awaitPaymentRun.js's find-or-create
    // only consolidates invoices whose watch jobs report the *same*
    // sapPaymentDoc. A fresh random one per call could never simulate that;
    // "one run per vendor per day" is the simplest rule that lets it happen
    // without new config, and is realistic enough for a demo besides.
    awaitPaymentRun: async ({ invoice, vendor, vendorId, startedAt }, handler) => {
      const startedAtMs = startedAt ? new Date(startedAt).getTime() : 0;
      if (Date.now() - startedAtMs < timings.paymentRunMs) return false;

      const gross = invoice.totalAmount;
      const tdsDeducted = Math.round(gross * behaviour.tdsRate * 100) / 100;
      const paymentDate = new Date();
      const runDay = paymentDate.toISOString().slice(0, 10).replace(/-/g, '');
      const vendorCode = vendor?.sapVendorCode || vendorId || invoice.vendorId || 'UNKNOWN';

      await handler({
        data: {
          paymentId: `PMT-${runDay}-${vendorCode}`,
          sapPaymentDoc: `PAY-53${runDay}-${vendorCode}`,
          runId: `F110-${runDay}-${vendorCode}`,
          utrCode: `UTR${runDay}${vendorCode}`,
          paymentDate,
          paymentMethod: behaviour.paymentMethod,
          bankName: behaviour.bankName,
          grossAmount: gross,
          tdsDeducted,
          netAmount: gross - tdsDeducted,
          tdsSection: '194C',
          deducteePan: vendor?.pan || 'PAN-MOCK123',
          deductorTan: `TAN-SAP${behaviour.companyCode}`,
        },
        logs: (answer, payment) => [{
          transaction: 'PAYMENT_RUN',
          vendorId: vendorId || invoice.vendorId,
          payload: payment,
          documentRef: payment.id,
        }],
      });
      return true;
    },
  };

  return assertImplements(driver, 'mock');
};

// The mock accepts any config: there is nothing to get wrong about connecting
// to a system that does not exist. Timings must still be sane, though, because
// a negative delay is a typo that would otherwise fire instantly and confuse
// whoever set it.
const validateConfig = (config = {}) => {
  const errors = {};
  for (const [key, value] of Object.entries(config.timings || {})) {
    if (!(key in DEFAULT_TIMINGS)) errors[`timings.${key}`] = `Unknown timing "${key}"`;
    else if (!Number.isFinite(value) || value < 0) errors[`timings.${key}`] = 'Must be a non-negative number of milliseconds';
  }
  return errors;
};

module.exports = {
  createMockDriver,
  validateConfig,
  DEFAULT_TIMINGS,
  DEFAULT_BEHAVIOUR,
  // No credentials: the mock has nothing to authenticate against.
  secretFields: [],
  // `config.discoveries.{po,payment,quotation}` (see the --- Discovery ---
  // note above) is deliberately absent here: configFields drives the
  // platform console's generic scalar-field form, and a discovery seed is a
  // small array of documents, not a text/number input. Set it directly on
  // SapConnection.config (PUT /platform/tenants/:clientId/sap/:environment)
  // for a demo or test that needs the sweeps to find something.
  configFields: [
    { name: 'timings.vendorApprovalMs', label: 'Vendor approval delay (ms)', type: 'number', default: DEFAULT_TIMINGS.vendorApprovalMs },
    { name: 'timings.goodsReceiptMs', label: 'Goods receipt delay (ms)', type: 'number', default: DEFAULT_TIMINGS.goodsReceiptMs },
    { name: 'timings.paymentRunMs', label: 'Payment run delay (ms)', type: 'number', default: DEFAULT_TIMINGS.paymentRunMs },
  ],
};
