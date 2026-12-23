// The SapAdapter contract.
//
// This is the whole surface between VendorConnect and an SAP system. Every
// method a controller can reach is declared here with the transaction it
// speaks; a driver that does not implement all of them fails to load, and
// Phase 8's conformance suite runs this list against a real system and reports
// pass/fail per method without knowing anything else about the drivers.
//
// Two kinds of method:
//
//   immediate — `fn(args) -> { data, log }`. The wrapper stamps `{source,
//               syncedAt}` on `data`, writes `log` to the SapLog, and returns.
//
//   deferred  — `fn(args, handler) -> Promise<boolean>`. SAP answers later, so
//               a deferred method is a one-shot probe: called once per
//               attempt by a durable job (jobs/worker.js — see
//               docs/04-sap-runtime-engineering-plan.md Phase 1), it resolves
//               `false` if SAP doesn't have an answer yet, `true` once it has
//               called `handler(data)` so the caller can persist the answer,
//               or throws on a genuine failure (which the job runtime treats
//               as an error to back off and retry, distinct from "not yet").
//               When `handler` runs the wrapper re-binds the tenant context
//               and writes the logs. Controllers therefore never schedule or
//               poll anything themselves — cadence and retry budget are the
//               job runtime's business (jobs/kinds.js) and the *bookkeeping*
//               is the wrapper's.
//
// `log` is `{ transaction, vendorId, payload, status?, documentRef }`, where
// `transaction` is a key from config/sapTransactions.js. Deferred methods
// return `{ data, logs: [...] }` instead, since one SAP answer can produce
// several entries.

const SAP_METHODS = {
  // Connectivity
  testConnection:   { transaction: 'PING',              logged: false },
  health:           { transaction: null,                logged: false },

  // Vendor master. Approval is a portal-only decision (never SAP-driven), so
  // vendorCreate is called from approveVendor once the client admin has said
  // yes — not at submission, and there is no deferred "SAP approves" method.
  // `createsDocument`: VENDOR_CR brings a vendor master into existence and
  // takes a number from a real SAP number range to do it, so it is in the
  // same category as poAssetCreate rather than the change-in-place writes
  // listed on that method. It went unflagged until a go-live QA pass, which
  // meant `npm run sap:conformance --client <id>` pointed at a real system
  // created a vendor master named after the fixture, once per run. See
  // tests/sap-write-flags.test.js, which now refuses to let a new write
  // reach the conformance runner unclassified.
  vendorCreate:        { transaction: 'VENDOR_CREATE', createsDocument: true },
  vendorVerifyKyc:     { transaction: 'VENDOR_KYC_VERIFY' },
  vendorReject:        { transaction: 'VENDOR_REJECT' },
  // A buyer-approved change to the payout bank account on a vendor master SAP
  // already holds (XK02/FK02 bank data). F110 pays from SAP's master, not the
  // portal's copy, so an approval that never reaches SAP pays the old account.
  // No live endpoint exists yet (docs/abap-requests/vendor-bank-update.md);
  // until one does, a driver throws not_implemented and approveBankChange
  // falls back to a manual "confirmed in SAP" step.
  // `changesMasterData`: the conformance runner skips it, like createsDocument
  // — pointed at a customer's sandbox it would repoint a real vendor's payout
  // account.
  vendorBankUpdate:    { transaction: 'VENDOR_BANK_UPDATE', changesMasterData: true },

  // Reference data VENDOR_CR's own fields are coded against (region, payment
  // terms, payment method) — read-only master-data lookups, not a business
  // transaction, so not logged to the tenant's SAP log like the methods above.
  vendorRegionCatalogue:        { transaction: null, logged: false },
  vendorPaymentTermsCatalogue:  { transaction: null, logged: false },
  vendorPaymentMethodCatalogue: { transaction: null, logged: false },

  // What SAP itself has posted (MIRO) for a vendor — a read against SAP's own
  // records, used to cross-check our internal Invoice/Payment tracking rather
  // than to drive it. Read-only, so not logged like a business transaction.
  vendorMiroDisplay: { transaction: null, logged: false, fields: { 'vendor.sapVendorCode': 'LIFNR' } },

  // Clearing/payment detail for one specific MIRO document (belnr+gjahr) —
  // the natural follow-up read once vendorMiroDisplay has told us which
  // documents SAP actually has. Also read-only.
  invoicePaymentDetail: { transaction: null, logged: false },

  // Every payment SAP has made to a vendor — the ledger behind the Payment
  // Tracking tab. Keyed on the vendor code alone, so unlike
  // invoicePaymentDetail it does not need to be told which documents to ask
  // about. Read-only, so not logged like a business transaction.
  vendorPaymentDisplay: { transaction: null, logged: false, fields: { 'vendor.sapVendorCode': 'LIFNR' } },

  // The RFQs SAP currently has OPEN for a vendor (ME43 Display RFQ) — the
  // authoritative "still open, still invited" list. jobs/handlers/
  // sweepQuotations.js reads this alongside vendorQuotationDisplay below to
  // discover an RFQ SAP raised directly (ME41) and give it a local row, and
  // to tell an open one from a closed one: closed means it has fallen out of
  // this list while still appearing in vendorQuotationDisplay's fuller ledger.
  //
  // Confirmed live 2026-09-24: each document now carries its own line items
  // (material, description, real requested quantity, plant) — sweepQuotations
  // discovers a still-open RFQ's items from here directly. vendorRfqDetail
  // below remains for the one case this cannot cover: a document that had
  // already closed (fallen out of this list) before the portal ever swept it
  // while open, so it was never seen here with items attached.
  vendorRfqDisplay: { transaction: null, logged: false, fields: { 'vendor.sapVendorCode': 'LIFNR' } },

  // Line-item detail for ONE purchasing document SAP holds — confirmed live
  // against both an order number and an RFQ number (6xxxxxxx range): the
  // same zpo_grn/Detail endpoint answers both, keyed only on the document
  // number. sweepQuotations.js falls back to this only for an RFQ discovered
  // already closed (see vendorRfqDisplay above) — its own ORDERED_QUANTITY
  // reports 0 for an RFQ regardless (that field is goods received against a
  // PO, which an RFQ has none of), so a closed RFQ's quantity is honestly
  // unknown rather than reconstructed.
  vendorRfqDetail: { transaction: null, logged: false },

  // Every PO SAP has for a vendor, with line items and GRNs nested in —
  // fetched by vendor code directly. This is how purchase orders reach the
  // portal: read from SAP, never created here. Read-only, so not logged like a
  // business transaction.
  vendorPoGrnDisplay: { transaction: null, logged: false, fields: { 'vendor.sapVendorCode': 'LIFNR' } },

  // Every purchasing document SAP holds against a vendor code (ME48 Display
  // Quotation). Same read-only cross-check family as vendorRfqDisplay, but
  // note the name is SAP's, not a description: verified against the live
  // sandbox, ZCL_ME48/vendor returns the vendor's whole EKKO set — POs in the
  // 45xxxxxxx range as well as the 6xxxxxxx quotation/RFQ documents ME43
  // returns — with no document-category filter. Surfaced as what it is, a
  // purchasing-document ledger, rather than mislabelled "quotations".
  vendorQuotationDisplay: { transaction: null, logged: false, fields: { 'vendor.sapVendorCode': 'LIFNR' } },

  // Sourcing has no SAP *write* path, and never has.
  //
  // There is no rfqCreate/rfqCancel/rfqReissue/infoRecordCreate. Core S/4
  // exposes no public API for issuing an RFQ to, or capturing a bid from, an
  // external portal vendor — that is SAP Ariba/Business Network territory —
  // so these called a custom Z-OData "sourcing" service that was never built,
  // and threw on every real tenant.
  //
  // What changed: every RFQ now originates in SAP (ME41), never
  // in the portal — vendorRfqDisplay/vendorQuotationDisplay/vendorRfqDetail
  // above are how one gets in front of a supplier at all, via
  // sweepQuotations.js giving it a local row to bid, evaluate and award
  // against exactly as a portal-created RFQ always could. What is still true,
  // and is the actual reason there is no rfqCreate: nothing here ever writes
  // an RFQ header or a bid INTO SAP. A bid stays a portal record.
  //
  // quotationUpdatePrice (ME47, ZQUOT_NETPR/QUOT_UPDPR) is the one write this
  // family has: confirmed live against the sandbox, it updates the net price
  // of line items on a document SAP already holds (an `ebeln` from
  // vendorRfqDisplay/vendorQuotationDisplay's 6xxxxxxx range). It is a
  // convenience for pushing a price SAP's own buyer can see there too — it
  // does not create or replace a portal bid. submitBid calls it best-effort
  // after the portal bid is saved, so the net price on an RFQ document in
  // SAP is this vendor's own quote — never a target price (#347).
  quotationUpdatePrice: { transaction: 'QUOTATION_PRICE_UPDATE' },

  // Purchase orders
  // The portal does not create purchase orders in SAP, and does not announce
  // ones it holds. POST /pos/simulate and its poProvision/poProvisioned pair
  // are gone, and so is poInboundSync: awarding an RFQ creates a local order
  // with no SAP number, and real orders are read from SAP via
  // vendorPoGrnDisplay.
  //
  // A supplier's acknowledgement can now reach SAP (ADR-0050): poAcknowledge
  // writes it to the order SAP holds as AB confirmations (ME22N → item →
  // Confirmations, table EKES) plus the supplier's reference (EKPO-LABNR).
  // It creates no document — it changes one SAP already owns, like
  // poInvoicePlanUpdate — and SAP *replaces* the line's AB rows rather than
  // adding to them, so sending the same acknowledgement twice is harmless. A
  // driver that cannot write one answers `{ acknowledged: false }` and the
  // acknowledgement stays a portal record, as it always was.
  // `needsLiveDocument`: there is nothing it can be exercised against but a
  // real order, and rewriting a real order's confirmations is not a test.
  poAcknowledge: { transaction: 'PO_ACKNOWLEDGE', needsLiveDocument: true, fields: { 'po.sapPoNumber': 'EBELN', 'vendor.sapVendorCode': 'LIFNR' } },

  // ...with exactly one exception, added deliberately and scoped narrowly:
  // poAssetCreate creates an **asset** purchase order (account assignment
  // category A) in SAP through the confirmed POST /zasset_po/create, and SAP
  // answers with the real document number.
  //
  // This reverses half of a rule, not the whole of it (ADR-0042). The rule was
  // written against `poProvision`, which *fabricated* a number — `'4500' + six
  // random digits` — and showed it to a supplier as though SAP had issued it.
  // A real creation returning a real number is the cure for that, not a
  // relapse. What the rule still forbids, and what this does not touch: the
  // portal does not post MIRO (AP's transaction against the buyer's own
  // books), does not post goods receipts, and does not create ordinary
  // material purchase orders — ME21N for a material order is still SAP's own,
  // and the export bridge is still how an awarded material order gets there.
  //
  // Capex procurement is also the one place where the portal is the system of
  // record for something SAP has no other way to learn: there is no RFQ, no
  // award and no supplier bid behind an asset PO, so there is no ledger for a
  // discovery sweep to correlate it against later.
  // `createsDocument` separates the two writes that bring something new into
  // existence — this one and vendorCreate — from the two that *change* a
  // document SAP already owns: quotationUpdatePrice and poInvoicePlanUpdate
  // can be run twice harmlessly, so they are deliberately
  // left exercisable by the conformance runner. This one and vendorCreate
  // cannot: each consumes a number range and leaves a document behind on
  // every run. The conformance runner reads the flag and skips it — see
  // runner.js. (This comment used to name only poAssetCreate, while
  // vendorCreate sat unflagged one screen up.)
  poAssetCreate:     { transaction: 'PO_ASSET_CREATE', createsDocument: true, fields: { 'vendor.sapVendorCode': 'LIFNR' } },

  // Invoicing plans (ME22N → item → Invoicing Plan; tables FPLA/FPLT).
  //
  // A PO line item can carry an invoicing plan instead of being invoiced
  // against goods receipts: a periodic plan for a recurring charge, or a
  // partial plan splitting the line across milestone dates. Two methods,
  // because the plan is a thing SAP owns but the portal has to be able to both
  // read and set:
  //
  //   poInvoicePlanDisplay — read the plan SAP holds for an order. Read-only,
  //                          so unlogged like the other display methods.
  //   poInvoicePlanUpdate  — write a plan the buyer configured in the portal
  //                          back to the order. This IS a change to a document
  //                          SAP owns, same category as quotationUpdatePrice, so it is
  //                          logged as a business transaction.
  //
  //   poInvoicePlanNumbers — which plan (FPLA-FPLNR) SAP holds against each
  //                          line of one order. Read-only and unlogged. It
  //                          exists because poInvoicePlanDisplay is keyed on a
  //                          plan number, so something has to say what the plan
  //                          numbers *are*: this is the only read that
  //                          volunteers one the portal did not already assign,
  //                          and it is what makes a plan configured directly in
  //                          ME22N discoverable at all.
  //
  // All three are confirmed against the live sandbox:
  // GET /zinv_milestone/plan (keyed on the FPLA plan number rather than the PO —
  // see the note on it in s4odata.driver.js for what that changes),
  // GET /zpo_grn/Detail (keyed on the PO number) and POST /zinv_plan/update.
  // The update's own customizing values (plan category/type, date category,
  // billing rule, block codes) are connection config rather than constants, and
  // the periodic plan type is deliberately left unset — only partial/milestone
  // plans have been exercised live.
  poInvoicePlanDisplay: { transaction: null, logged: false, fields: { 'po.sapPoNumber': 'EBELN' } },
  poInvoicePlanNumbers: { transaction: null, logged: false, fields: { 'po.sapPoNumber': 'EBELN' } },
  poInvoicePlanUpdate:  { transaction: 'PO_INVOICE_PLAN_UPDATE', fields: { 'po.sapPoNumber': 'EBELN' } },

  // Everything SAP reports about one order (zpo_grn/Detail, mapped in full),
  // for the order's detail page. Read-only and unlogged.
  poDetailDisplay:      { transaction: null, logged: false, fields: { 'po.sapPoNumber': 'EBELN' } },

  // Delivery and goods receipt.
  //
  // A supplier's shipment notice becomes an inbound delivery in SAP (VL31N),
  // against the PO SAP already holds — ADR-0049. This used to be a written
  // "there is no deliveryCreate", for the reason ADR-0042 gives about
  // poProvision: a delivery number the portal invented would be a fabrication.
  // These two do not invent anything. SAP creates the document and answers with
  // its own VBELN; a driver that cannot do that answers `{ created: false }`
  // and the shipment stays a portal record, exactly as before.
  //
  // What the delivery buys: the warehouse sees the shipment before the truck
  // arrives, MIGO posts against the delivery rather than the bare PO, and a
  // goods receipt carries the delivery number back — the only exact way to
  // tell which shipment a receipt was for once an order ships in parts
  // (sap/mappings/goods-receipt-match.js).
  //
  // Both are called from a job (jobs/handlers/createInboundDelivery.js) and
  // from cancelASN, never inline on submission: a slow SAP must not hold up a
  // supplier recording a dispatch.
  //
  // `createsDocument` / `deletesDocument`: never exercised by the conformance
  // runner. One takes a number from a real delivery range; the other removes a
  // document the warehouse may be planning a receipt around.
  inboundDeliveryCreate: { transaction: 'INBOUND_DELIVERY_CREATE', createsDocument: true, fields: { 'po.sapPoNumber': 'EBELN', 'vendor.sapVendorCode': 'LIFNR' } },
  inboundDeliveryCancel: { transaction: 'INBOUND_DELIVERY_CANCEL', deletesDocument: true },
  // Changing a delivery the portal created (ASN design D6). `needsLiveDocument`:
  // there is nothing it can be exercised against but a real delivery, and
  // changing one the warehouse may be planning around is not a test.
  inboundDeliveryChange: { transaction: 'INBOUND_DELIVERY_CHANGE', needsLiveDocument: true },

  // The goods receipt is still discovered by polling SAP's own PO/GRN ledger.
  // It matches on the inbound delivery where SAP reports one against the
  // receipt, and by elimination on the purchase order where it does not.
  awaitGoodsReceipt: { transaction: 'GOODS_RECEIPT', deferred: true, fields: { 'po.sapPoNumber': 'EBELN' } },

  // Invoice and payment.
  //
  // There is no invoiceCreate either, and deliberately so: MIRO is invoice
  // verification, an AP clerk's transaction against the buyer's own books, not
  // something a supplier performs. The portal collects the invoice; AP posts it
  // in SAP on their own schedule; awaitPaymentRun finds the document SAP
  // actually holds (matched on invoice number, PO and amount) and follows it to
  // its payment. Nothing here mints a document number.
  awaitPaymentRun:   { transaction: 'PAYMENT_RUN', deferred: true, fields: { 'vendor.sapVendorCode': 'LIFNR', 'invoice.sapPoNumber': 'EBELN' } },
};

const METHOD_NAMES = Object.keys(SAP_METHODS);
const DEFERRED_METHODS = METHOD_NAMES.filter((name) => SAP_METHODS[name].deferred);

// A write the conformance runner must never send to a real system. One
// predicate, read by the runner and by the tests that check it: when the
// flags were spelled out at each site, adding a third flag left two of them
// counting the old way.
const isUnsafeToExercise = (method) => Boolean(SAP_METHODS[method]?.createsDocument
  || SAP_METHODS[method]?.changesMasterData
  || SAP_METHODS[method]?.deletesDocument
  || SAP_METHODS[method]?.needsLiveDocument);

class NotImplementedError extends Error {
  constructor(driver, method) {
    super(`not_implemented: the ${driver} driver does not implement ${method}() yet`);
    this.name = 'NotImplementedError';
    this.code = 'not_implemented';
    this.statusCode = 501;
    // Safe and useful to show as-is — names a driver and a method, nothing
    // about the request or the tenant's SAP connection (middleware/
    // errorHandler.js, issue #115).
    this.isOperational = true;
  }
}

// A driver's honest "SAP has nothing to say here" — a legitimate business
// response, not a transport or gateway failure. Most read methods in this
// codebase already answer this by returning an empty result (see the several
// `if (response.status === 404) return { data: { ... : [] } }` lines in
// sap/drivers/s4odata.driver.js) rather than throwing, which is why nothing
// throws this yet — it exists for a driver method whose contract genuinely
// has no empty-result shape to return instead, so it doesn't have to invent
// one just to avoid counting against the circuit breaker (issue #70).
class SapNotFoundError extends Error {
  constructor(message) {
    super(`sap_not_found: ${message}`);
    this.name = 'SapNotFoundError';
    this.code = 'sap_not_found';
    this.statusCode = 404;
    // A legitimate business answer ("SAP has nothing here"), not an internal
    // detail (issue #115).
    this.isOperational = true;
  }
}

// Raised when a driver refuses or fails a call. Distinct from a bug in our own
// code, because the circuit breaker counts these and only these.
//
// Deliberately NOT isOperational: `message` is `error.message` from whatever
// the driver threw — s4odata.driver.js composes those from the Z-endpoint
// path it called and SAP's own raw response text (issue #115). Useful in the
// SapLog entry this call already writes, and in a server log; not something
// to hand to whichever tenant-staff member's request happened to trip it.
// middleware/errorHandler.js falls back to a generic message for it.
class SapDriverError extends Error {
  constructor(message, { driver, method, cause } = {}) {
    super(message);
    this.name = 'SapDriverError';
    this.code = 'sap_call_failed';
    this.statusCode = 502;
    this.driver = driver;
    this.method = method;
    this.cause = cause;
  }
}

/**
 * Fails loudly at load time when a driver is missing a method, rather than at
 * 3pm on a Tuesday when someone finally submits an ASN.
 */
const assertImplements = (driver, name) => {
  const missing = METHOD_NAMES.filter((method) => typeof driver[method] !== 'function');
  if (missing.length) {
    throw new Error(`SAP driver "${name}" does not satisfy the contract: missing ${missing.join(', ')}`);
  }
  return driver;
};

/**
 * Builds a driver whose every contract method throws `not_implemented`. The
 * s4_odata and ecc_rfc skeletons start from this and override as they grow, so
 * a half-built driver is honest about which half is built.
 */
const notImplementedDriver = (name) =>
  Object.fromEntries(METHOD_NAMES.map((method) => [
    method,
    () => { throw new NotImplementedError(name, method); },
  ]));

module.exports = {
  SAP_METHODS,
  METHOD_NAMES,
  DEFERRED_METHODS,
  isUnsafeToExercise,
  NotImplementedError,
  SapNotFoundError,
  SapDriverError,
  assertImplements,
  notImplementedDriver,
};
