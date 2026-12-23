const { prisma } = require('../db/prisma');
const { getTenantId } = require('../utils/tenantContext');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { getSapAdapterForClient } = require('../sap');
const { EVENTS, emitToVendor } = require('../utils/socketEmitter');

const { requireVendorScope, vendorScope, isSupplier, scopedWhere } = require('../utils/requestScope');
const { assertCanCreate } = require('../utils/usage');
const { toNumber } = require('../utils/money');
const { toNumber: toQty } = require('../utils/quantity');
const { formatPo } = require('../db/poHelpers');
const { nextSequentialId } = require('../utils/nextSequentialId');
const { buildExportPayload, EXPORT_FORMATS } = require('../services/export.service');
const { buildRfqPdf, rfqDocumentNumber } = require('../services/rfqPdf.service');
const {
  DEFAULT_VENDOR_RATING, DEFAULT_LEAD_TIME_DAYS,
} = require('../config/scoring');
const { gstRateToCode } = require('../config/gstCodes');
const { settingValue } = require('../config/tenantSettings');
const { listWhere } = require('../utils/listFilters');
const logger = require('../utils/logger');
const { discoverSupplierRfqs } = require('../services/rfqDiscovery.service');

// The full nested shape a controller/frontend expects an RFQ in, matching
// what the Mongoose document used to serialize as. `items`/`invitedVendors`
// are child tables now (RfqItem/RfqInvitedVendor) but map back onto plain
// arrays; `bids[].unitPrices` was a Mongoose `Map<lineNo, Number>` and is now
// its own child table (RfqBidUnitPrice) — reassembled here into the same
// `{ [line]: price }` object shape callers already expect.
const RFQ_INCLUDE = {
  items: true,
  invitedVendors: true,
  bids: { include: { unitPrices: true, uploadedDocs: true } },
};

// A supplier reading a tender must never see another supplier's bid — this is
// the portal's one sealed-tender guarantee. Scoped at the include itself
// (rather than filtering the response afterwards) so there is no code path
// that ever assembles a rival's unit prices before discarding them.
const rfqIncludeFor = (req) => {
  if (!isSupplier(req)) return RFQ_INCLUDE;
  return {
    items: true,
    invitedVendors: true,
    bids: { where: { vendorId: vendorScope(req) }, include: { unitPrices: true, uploadedDocs: true } },
  };
};

// unitPrices[].price and freight are Decimal-typed columns — converted to
// plain numbers here, the one place every consumer (API responses, the
// evaluation matrix and awardBid's own price math below) reads a bid back
// through. See utils/money.js for why a raw Decimal can't be left in either.
const formatBid = (bid) => ({
  vendorId: bid.vendorId,
  vendorDbId: bid.vendorPk,
  vendorName: bid.vendorName,
  unitPrices: Object.fromEntries(bid.unitPrices.map((u) => [String(u.lineNumber), toNumber(u.price)])),
  gstRate: bid.gstRate,
  taxCode: bid.taxCode,
  freight: toNumber(bid.freight),
  deliveryLeadTimeDays: bid.deliveryLeadTimeDays,
  vendorRating: bid.vendorRating,
  technicalScore: bid.technicalScore,
  validityDate: bid.validityDate,
  moq: bid.moq,
  remarks: bid.remarks,
  quoteRef: bid.quoteRef ?? null,
  discountPct: bid.discountPct == null ? null : toNumber(bid.discountPct),
  incoterms: bid.incoterms ?? null,
  uploadedDocs: bid.uploadedDocs.map((d) => ({ documentId: d.documentId, originalName: d.originalName, url: d.url })),
  submittedAt: bid.submittedAt,
});

// targetPrice is Decimal-typed; quantity is too (issue #65).
const formatRfqItem = ({ pk, clientId, rfqPk, targetPrice, quantity, ...item }) => ({
  ...item,
  targetPrice: toNumber(targetPrice),
  quantity: toQty(quantity),
});

const formatRfq = ({ invitedVendors, ...rfq }) => ({
  ...rfq,
  items: (rfq.items || []).map(formatRfqItem),
  invitedVendors: (invitedVendors || []).map((v) => ({ id: v.vendorExtId, name: v.name, status: v.status, rating: v.rating })),
  bids: (rfq.bids || []).map(formatBid),
});

// What a caller is shown. The invitee list names every competitor, so it is as
// sealed as their bids: a supplier gets the tender without it. Only tenant
// staff, who ran the invitation, see who was asked.
//
// The award is sealed on the same principle (issue #287). A supplier who won
// is told so, with the order it produced; a supplier who did not learns only
// that the tender closed — `status` stays 'Awarded', but the winner's id and
// name, the award timestamp and the converted PO id are all stripped, because
// each of them names or prices a competitor's success. The frontend reads
// "awardedVendorId present" as "you won" precisely because of this: see the
// Outcome step in src/features/rfq/components/RfqView.jsx.
const formatRfqFor = (req, rfq) => {
  const formatted = formatRfq(rfq);
  if (!isSupplier(req)) return formatted;
  const { invitedVendors, ...sealed } = formatted;
  if (sealed.awardedVendorId && sealed.awardedVendorId !== vendorScope(req)) {
    const {
      awardedVendorId, awardedVendorName, awardedAt, convertedPoId, ...withoutAward
    } = sealed;
    return withoutAward;
  }
  return sealed;
};


// @desc    Get RFQs (invited or all)
// @route   GET /api/rfqs
// @access  Public (unauth development)
const getRFQs = asyncHandler(async (req, res, next) => {
  // Numbers with a ceiling by now — see the note in po.controller.js's
  // getPOs on why there is no default written here (#118, #280).
  const { page, limit } = req.query;

  // A supplier only ever sees RFQs they were invited to. `?all=true` widens the
  // view for tenant staff and for them only — a supplier who asked for it used
  // to receive every RFQ in the tenant, competitors' invitations included.
  const vendorId = vendorScope(req);
  let invitation = {};
  if (vendorId && (isSupplier(req) || req.query.all !== 'true')) {
    invitation = { invitedVendors: { some: { vendorExtId: vendorId } } };
  }

  // `?status=` (one value or a comma-separated set) and `?from`/`?to` on the
  // deadline — the date a sourcing reader thinks of an RFQ by (issue #281).
  // The invitation scope is the base, so neither filter can widen it.
  const where = listWhere(invitation, req.query, { dateField: 'deadlineDate' });

  // A supplier's first page asks SAP for RFQs it raised since the last sweep,
  // so one is here when they look rather than whenever the worker next polls
  // them (services/rfqDiscovery.service.js). Throttled, time-boxed, and never
  // an error for the list.
  if (vendorId && isSupplier(req) && Number(page) === 1) {
    await discoverSupplierRfqs({ clientId: req.clientId, vendorId });
  }

  const skip = (page - 1) * limit;
  const [rfqs, total] = await Promise.all([
    prisma.rFQ.findMany({ where, include: rfqIncludeFor(req), orderBy: { createdDate: 'desc' }, skip, take: Number(limit) }),
    prisma.rFQ.count({ where }),
  ]);

  res.json({
    rfqs: rfqs.map((rfq) => formatRfqFor(req, rfq)),
    pagination: {
      total,
      page: Number(page),
      limit: Number(limit),
      pages: Math.ceil(total / limit)
    }
  });
});

// @desc    What SAP itself has issued (ME43 Display RFQ) to this vendor —
//          a cross-check against our internal RFQ tracking, not a
//          document-by-document match (our RFQs carry no SAP RFQ number).
// @route   GET /api/rfqs/sap-status
// @access  Public
const getSapRfqStatus = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const vendor = await prisma.vendor.findFirst({ where: { vendorId } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }

  const rfqs = await prisma.rFQ.findMany({ where: { invitedVendors: { some: { vendorExtId: vendorId } } }, include: RFQ_INCLUDE });

  const sap = await getSapAdapterForClient(req.clientId);
  const result = await sap.vendorRfqDisplay({ vendor, rfqs: rfqs.map(formatRfq) });

  res.json({ documents: result.documents });
});

// @desc    Every purchasing document SAP holds against this vendor's code
//          (ME48 Display Quotation). Despite the transaction name the endpoint
//          returns POs alongside quotations — see vendorQuotationDisplay in
//          sap/drivers/s4odata.driver.js — so this is presented as SAP's
//          purchasing-document ledger, with `documentType` splitting the two.
//          Read-only cross-check, like sap-status above; not matched to our
//          internal RFQ ids.
// @route   GET /api/rfqs/sap-quotations
// @access  Public
const getSapQuotationStatus = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const vendor = await prisma.vendor.findFirst({ where: { vendorId } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }

  // Without a vendor code the underlying SAP endpoint returns every document
  // in the client, for every supplier. Stop here rather than let that be
  // asked for — the driver guards it too, but this vendor genuinely has
  // nothing to show until SAP has given them a code.
  if (!String(vendor.sapVendorCode || '').trim()) {
    return res.json({ documents: [] });
  }

  // The mock driver has no database of its own; the real one keys off the
  // vendor code alone and ignores both of these.
  const [rfqs, pos] = await Promise.all([
    prisma.rFQ.findMany({ where: { invitedVendors: { some: { vendorExtId: vendorId } } }, include: RFQ_INCLUDE }),
    prisma.purchaseOrder.findMany({ where: { vendorId }, include: { items: true } }),
  ]);

  const sap = await getSapAdapterForClient(req.clientId);
  const result = await sap.vendorQuotationDisplay({ vendor, rfqs: rfqs.map(formatRfq), pos });

  const { type } = req.query;
  const documents = type
    ? result.documents.filter((doc) => doc.documentType === type)
    : result.documents;

  res.json({ documents });
});

// @desc    Get RFQ by ID (string id)
// @route   GET /api/rfqs/:id
// @access  Public
const getRFQById = asyncHandler(async (req, res, next) => {
  const rfq = await prisma.rFQ.findFirst({ where: { id: req.params.id }, include: rfqIncludeFor(req) });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  // A supplier absent from the invitee list gets the same 404 as a tender
  // that doesn't exist — the API must not confirm a sealed tender exists (or
  // leak its status/deadline/line structure) to a non-participant, mirroring
  // submitBid's existing behaviour.
  if (isSupplier(req)) {
    const invited = rfq.invitedVendors.some((v) => v.vendorExtId === vendorScope(req));
    if (!invited) {
      return next(ApiError.notFound('RFQ not found'));
    }
  }

  res.json(formatRfqFor(req, rfq));
});

// @desc    Create RFQ
// @route   POST /api/rfqs
// @access  Public
const createRFQ = asyncHandler(async (req, res, next) => {
  const {
    description, deadlineDate, rfqType, items, invitedVendors, paymentTerms, deliveryLocation,
    purchasingOrg, companyCode, purchasingGroup,
  } = req.body;

  if (!description || !deadlineDate || !items || !items.length) {
    return next(ApiError.badRequest('Description, deadlineDate, and items are required'));
  }

  await assertCanCreate(req.client, 'rfqsPerMonth');

  const year = new Date().getFullYear();
  const id = await nextSequentialId('rFQ', `RFQ-${year}-`, 3);

  // items/invitedVendors are nested writes — Prisma Client Extensions do not
  // re-intercept a nested `create`, so clientId must be stamped explicitly
  // here (see backend/db/tenantExtension.js's note on this). The top-level
  // RFQ row itself still gets clientId injected automatically.
  const clientId = getTenantId();
  const rfq = await prisma.rFQ.create({
    data: {
      id,
      description,
      deadlineDate: new Date(deadlineDate),
      rfqType: rfqType || 'AN',
      paymentTerms: paymentTerms || 'NET 30 Days',
      // Issue #125: 'Plant 1000' was the same invention as the '1000' org
      // defaults -- a delivery address nobody stated, printed to suppliers as
      // though someone had.
      deliveryLocation: deliveryLocation || null,
      // Organisational scope, in order of decreasing authority: what the
      // buyer stated on this RFQ, then what the workspace is configured to
      // source under, then nothing. Never '1000' (issue #125) -- that was
      // SAP's IDES demo value, and since awardBid copies this scope onto the
      // purchase order it creates, it defeated issue #62's rule on the PO by
      // arriving through the RFQ.
      //
      // `|| null` rather than `?? null` on purpose: the tenant setting's
      // "unset" is the empty string (config/tenantSettings.js uses '' as the
      // default for every text setting), and '' must read as absent, not as
      // a company code of zero characters.
      purchasingOrg: purchasingOrg || settingValue(req.client, 'sourcing.purchasingOrg') || null,
      companyCode: companyCode || settingValue(req.client, 'sourcing.companyCode') || null,
      purchasingGroup: purchasingGroup || settingValue(req.client, 'sourcing.purchasingGroup') || null,
      items: {
        create: items.map((item) => ({
          clientId,
          line: item.line,
          materialCode: item.materialCode,
          description: item.description,
          quantity: item.quantity,
          uom: item.uom || 'EA',
          targetPrice: item.targetPrice,
          // null, not '1000' (issue #125). awardBid copies this onto
          // PurchaseOrderItem.plant, whose own comment says "null means
          // genuinely unknown, not '1000'" -- so inventing one here defeated
          // that the moment the RFQ was awarded.
          plant: item.plant || null,
          deliveryDate: item.deliveryDate ? new Date(item.deliveryDate) : null,
        })),
      },
      invitedVendors: {
        create: (invitedVendors || []).map((v) => ({
          clientId,
          vendorExtId: v.id,
          name: v.name,
          status: v.status || 'Pending',
          rating: v.rating,
        })),
      },
    },
    include: RFQ_INCLUDE,
  });

  res.status(201).json(formatRfq(rfq));
});

// @desc    Cancel RFQ
// @route   PUT /api/rfqs/:id/cancel
// @access  Public
const cancelRFQ = asyncHandler(async (req, res, next) => {
  const rfq = await prisma.rFQ.findFirst({ where: { id: req.params.id } });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  const updated = await prisma.rFQ.update({ where: { pk: rfq.pk }, data: { status: 'Closed' }, include: RFQ_INCLUDE });
  res.json({ message: 'RFQ cancelled successfully', rfq: formatRfq(updated) });
});

// @desc    Reissue RFQ
// @route   PUT /api/rfqs/:id/reissue
// @access  Public
const reissueRFQ = asyncHandler(async (req, res, next) => {
  const { deadlineDate } = req.body;
  if (!deadlineDate) {
    return next(ApiError.badRequest('New deadlineDate is required'));
  }

  const rfq = await prisma.rFQ.findFirst({ where: { id: req.params.id } });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  const updated = await prisma.rFQ.update({
    where: { pk: rfq.pk },
    data: { deadlineDate: new Date(deadlineDate), status: 'Bidding Open' },
    include: RFQ_INCLUDE,
  });
  res.json({ message: 'RFQ reissued successfully', rfq: formatRfq(updated) });
});

// @desc    Submit Quotation / Bid (ME47)
// @route   POST /api/rfqs/:id/bid
// @access  Public
const submitBid = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const {
    unitPrices, gstRate, freight, deliveryLeadTimeDays, validityDate, remarks, uploadedDocs,
    quoteRef, discountPct, incoterms,
  } = req.body;

  if (!unitPrices) {
    return next(ApiError.badRequest('unitPrices map is required'));
  }

  const rfq = await prisma.rFQ.findFirst({ where: { id: req.params.id }, include: { items: true, invitedVendors: true } });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  // A supplier absent from the invitee list gets the same 404 as a tender in
  // another tenant — the API must not confirm a sealed tender exists (or leak
  // its status/deadline/line structure) to a non-participant (see cross-tenant
  // isolation convention).
  const invitation = rfq.invitedVendors.find((v) => v.vendorExtId === vendorId);
  if (!invitation) {
    return next(ApiError.notFound('RFQ not found'));
  }

  if (rfq.status !== 'Bidding Open') {
    return next(ApiError.badRequest('Bidding is closed for this RFQ'));
  }

  // An RFQ SAP raised directly carries no deadline on either read that could
  // supply one (see the RFQ.deadlineDate comment in schema.prisma) — null
  // means no cutoff is enforced, not that the (nonexistent) deadline has
  // already passed.
  if (rfq.deadlineDate && new Date() > new Date(rfq.deadlineDate)) {
    return next(ApiError.badRequest('RFQ submission deadline has passed'));
  }

  // Fetch Vendor's DB row & rating
  const vendor = await prisma.vendor.findFirst({ where: { OR: [{ vendorId }, { clerkId: vendorId }] } });
  // rfq:bid is a supplier-only permission (config/permissions.js), so the
  // caller's own Vendor row is what scoped this request — it not resolving
  // means the data is inconsistent, not that an anonymous bid arrived. Refuse
  // rather than writing a bid that names no real supplier.
  if (!vendor) {
    return next(ApiError.badRequest('Bidding vendor could not be resolved'));
  }

  // Verify all line items are priced
  for (const item of rfq.items) {
    if (unitPrices[item.line] === undefined) {
      return next(ApiError.badRequest(`Missing unit price for line ${item.line}`));
    }
  }

  const taxCode = gstRateToCode(gstRate);

  const bidFields = {
    vendorId,
    vendorPk: vendor.pk,
    vendorName: vendor.companyName,
    gstRate: String(gstRate),
    taxCode,
    freight: Number(freight || 0),
    deliveryLeadTimeDays: Number(deliveryLeadTimeDays || DEFAULT_LEAD_TIME_DAYS),
    // Stored as-is: null when the invitation carries no rating, rather than
    // silently resolving to DEFAULT_VENDOR_RATING here — that resolution now
    // happens only where it's labelled as a default (getEvaluationMatrix
    // below), so a caller reading the bid directly sees the real data it has.
    vendorRating: invitation.rating != null ? Number(invitation.rating) : null,
    // No technical evaluation is captured anywhere in the portal (issue #58)
    // — left null ("not evaluated") rather than stamped with an invented
    // score that would then sit in the ranking as if it were measured.
    validityDate: validityDate ? new Date(validityDate) : null,
    remarks,
    // Written on every submit, including a revision: a revised quotation
    // that drops its reference or discount must not keep the old one.
    quoteRef: quoteRef || null,
    discountPct: discountPct == null ? null : Number(discountPct),
    incoterms: incoterms || null,
    submittedAt: new Date(),
  };

  // Check if vendor already bid, replace or insert
  let bid = await prisma.rfqBid.findFirst({ where: { rfqPk: rfq.pk, vendorId } });
  if (bid) {
    bid = await prisma.rfqBid.update({ where: { pk: bid.pk }, data: bidFields });
    await prisma.rfqBidUnitPrice.deleteMany({ where: { bidPk: bid.pk } });
    await prisma.rfqBidDocument.deleteMany({ where: { bidPk: bid.pk } });
  } else {
    bid = await prisma.rfqBid.create({ data: { rfqPk: rfq.pk, ...bidFields } });
  }

  await prisma.rfqBidUnitPrice.createMany({
    data: Object.entries(unitPrices).map(([line, price]) => ({
      bidPk: bid.pk, lineNumber: Number(line), price: Number(price),
    })),
  });
  if (uploadedDocs?.length) {
    await prisma.rfqBidDocument.createMany({
      data: uploadedDocs.map((doc) => ({
        bidPk: bid.pk, documentId: doc.documentId, originalName: doc.originalName, url: doc.url,
      })),
    });
  }

  const bidsCount = await prisma.rfqBid.count({ where: { rfqPk: rfq.pk } });

  // Push the same prices straight to SAP's own quotation record (ME47,
  // ZQUOT_NETPR/QUOT_UPDPR) — the write updateSapQuotationPrice below already
  // does, now folded into submitting a quotation itself rather than needing
  // a second, separate "Update Price" action for your buyer's system to see
  // it too. Only possible for an RFQ SAP actually raised (sapDocNumber set by
  // jobs/handlers/sweepQuotations.js) — a portal-only RFQ predating that (or
  // one from a tenant not yet on the SAP-origin sourcing model) has no SAP
  // document to push a price onto, so this is skipped rather than guessed.
  //
  // The portal bid above is already committed and is the system of record
  // for evaluation/award — a slow or unreachable SAP must not cost a
  // supplier their bid. So this is best-effort: failure is reported back in
  // the response and logged, not thrown, and never rolls back the bid.
  let sapSync = { attempted: false };
  if (rfq.sapDocNumber) {
    sapSync = { attempted: true, success: false };
    try {
      const sap = await getSapAdapterForClient(req.clientId);
      const result = await sap.quotationUpdatePrice({
        vendor,
        sapRfqNumber: rfq.sapDocNumber,
        items: Object.entries(unitPrices).map(([line, price]) => ({ item: line, netPrice: price })),
      });

      const io = req.app.get('io');
      if (result.transaction) {
        emitToVendor(io, req.clientId, vendorId, EVENTS.LOG_NEW, { type: result.transaction.type, name: result.transaction.code });
      }

      sapSync = { attempted: true, success: true, message: result.message || 'Quotation price updated in SAP' };
    } catch (error) {
      logger.warn(`[rfq] submitBid: SAP price push failed for ${rfq.id} (${rfq.sapDocNumber}): ${error.message}`);
      sapSync = { attempted: true, success: false, message: error.message };
    }
  }

  res.json({ message: 'Bid submitted successfully', bidsCount, sapSync });
});

// @desc    Push an updated net price for a SAP-native quotation document
//          (ME47, ZQUOT_NETPR/QUOT_UPDPR) — a real SAP write, distinct from
//          submitBid above. The SAP document (ebeln, e.g. "6000000062") the
//          price is written against is this RFQ's own `sapDocNumber`, never a
//          number the request names: `sapRfqNumber` in the body is only an
//          assertion about which document the vendor believes it is pricing,
//          and a mismatch is refused. `items` reuses this portal RFQ's own
//          line numbers so the vendor is only ever pricing lines they can
//          already see in RFQ Monitor & History.
// @route   POST /api/rfqs/:id/sap-quote-price
// @access  Public
const updateSapQuotationPrice = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const { sapRfqNumber, items } = req.body;

  const rfq = await prisma.rFQ.findFirst({
    where: { id: req.params.id },
    include: { items: true, invitedVendors: true },
  });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  // ME47 is this supplier submitting its quotation, so it carries the same
  // sealed-tender rule submitBid enforces a few handlers up: a supplier
  // absent from the invitee list gets the same 404 as a tender in another
  // tenant. Checked before the line-number validation below, which would
  // otherwise answer 400 naming a line and confirm both that the tender
  // exists and what is on it -- and before the SAP call, which pushed a
  // price against a sourcing document this supplier was never asked to
  // quote on. Both were reachable until this check was added.
  const invitation = rfq.invitedVendors.find((v) => v.vendorExtId === vendorId);
  if (!invitation) {
    return next(ApiError.notFound('RFQ not found'));
  }

  // The SAP document written to is the one this RFQ is, not the one the
  // request asks for (issue #245). Authorising against an RFQ the supplier
  // *is* invited to while naming any other `ebeln` in the body let a
  // supplier push its own net price onto a sourcing document belonging to a
  // different tender, a different supplier, or a different tenant
  // altogether -- the portal's invitee check said yes, and SAP only ever saw
  // the number from the payload. submitBid already does it the right way:
  // it pushes `rfq.sapDocNumber` and skips the push entirely when the RFQ
  // has none.
  if (!rfq.sapDocNumber) {
    return next(ApiError.conflict(
      `RFQ ${rfq.id} has no SAP quotation document to price; submit the bid in the portal instead`
    ));
  }
  // The body's number is kept as an assertion rather than ignored: the SAP
  // Documents tab is where the vendor read it, so a mismatch means their
  // view is stale (the RFQ was re-raised in SAP) or the client crossed two
  // RFQs -- either way the write would land somewhere they did not intend.
  if (sapRfqNumber && String(sapRfqNumber) !== String(rfq.sapDocNumber)) {
    return next(ApiError.conflict(`RFQ ${rfq.id} is not SAP document ${sapRfqNumber}`));
  }

  const validLines = new Set(rfq.items.map((item) => String(item.line)));
  const unknownLine = items.find((item) => !validLines.has(String(item.line)));
  if (unknownLine) {
    return next(ApiError.badRequest(`Line ${unknownLine.line} is not part of RFQ ${rfq.id}`));
  }

  const vendor = await prisma.vendor.findFirst({ where: { OR: [{ vendorId }, { clerkId: vendorId }] } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }

  const sap = await getSapAdapterForClient(req.clientId);
  const result = await sap.quotationUpdatePrice({
    vendor,
    sapRfqNumber: rfq.sapDocNumber,
    items: items.map(({ line, netPrice }) => ({ item: line, netPrice })),
  });

  const io = req.app.get('io');
  if (result.transaction) {
    emitToVendor(io, req.clientId, vendorId, EVENTS.LOG_NEW, { type: result.transaction.type, name: result.transaction.code });
  }

  res.json({ message: result.message || 'Quotation price updated in SAP', sapRfqNumber: result.sapRfqNumber });
});

// @desc    Get Evaluation Matrix (ME48)
// @route   GET /api/rfqs/:id/evaluate
// @access  Public
const getEvaluationMatrix = asyncHandler(async (req, res, next) => {
  const rfq = await prisma.rFQ.findFirst({ where: { id: req.params.id }, include: RFQ_INCLUDE });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  if (!rfq.bids || rfq.bids.length === 0) {
    return res.json({ rfqId: rfq.id, evaluation: [] });
  }

  // Calculate total costs and find minimums
  const vendorsAnalysis = rfq.bids.map((bid) => {
    const prices = new Map(bid.unitPrices.map((u) => [String(u.lineNumber), u.price]));
    let totalCost = 0;
    rfq.items.forEach((item) => {
      const price = toNumber(prices.get(String(item.line))) || 0;
      totalCost += price * toQty(item.quantity);
    });
    // Add freight
    totalCost += Number(bid.freight || 0);

    return {
      vendorId: bid.vendorId,
      vendorName: bid.vendorName,
      totalCost,
      deliveryLeadTimeDays: bid.deliveryLeadTimeDays || DEFAULT_LEAD_TIME_DAYS,
      // Reported as the bid actually holds it — null means genuinely not
      // evaluated, not "0". Never fed into weightedScore below: no code path
      // captures a real technical score anywhere in the portal (issue #58),
      // so there is nothing to weight it against.
      technicalScore: bid.technicalScore ?? null,
      technicalScoreSource: bid.technicalScore != null ? 'measured' : 'not_evaluated',
      // Unlike technicalScore, a rating can be real (a buyer's own invitation
      // may set one) — DEFAULT_VENDOR_RATING is applied only here, for
      // ranking, and only when the bid has none; source says which happened.
      vendorRating: bid.vendorRating ?? DEFAULT_VENDOR_RATING,
      vendorRatingSource: bid.vendorRating != null ? 'measured' : 'default',
    };
  });

  const lowestTotalCost = Math.min(...vendorsAnalysis.map(v => v.totalCost));
  const lowestLeadTime = Math.min(...vendorsAnalysis.map(v => v.deliveryLeadTimeDays));

  // Formula:
  // priceScore    = (lowestTotalCost / vendorTotalCost) × 100
  // deliveryScore = (shortestLeadTime / vendorLeadTime) × 100
  // weightedScore = priceScore×0.40 + deliveryScore×0.20 + rating×0.10
  //
  // Technical evaluation used to contribute a further ×0.30 here, but that
  // term was always DEFAULT_TECHNICAL_SCORE — a constant, not a measurement,
  // fed into a weighted ranking as if it were one (issue #58). It is no
  // longer part of the formula at all; weightedScore now tops out at 70, not
  // 100, and technicalScore is reported for information only, alongside
  // technicalScoreSource, so a "not evaluated" bid reads as exactly that.
  const scoredVendors = vendorsAnalysis.map(v => {
    const priceScore = v.totalCost > 0 ? (lowestTotalCost / v.totalCost) * 100 : 0;
    const deliveryScore = v.deliveryLeadTimeDays > 0 ? (lowestLeadTime / v.deliveryLeadTimeDays) * 100 : 0;

    const weightedScore = (priceScore * 0.40) +
                          (deliveryScore * 0.20) +
                          (v.vendorRating * 0.10);

    return {
      ...v,
      priceScore: Math.round(priceScore * 100) / 100,
      deliveryScore: Math.round(deliveryScore * 100) / 100,
      weightedScore: Math.round(weightedScore * 100) / 100
    };
  });

  // Sort by weightedScore desc
  scoredVendors.sort((a, b) => b.weightedScore - a.weightedScore);

  res.json({
    rfqId: rfq.id,
    evaluation: scoredVendors
  });
});

// @desc    Award Bid (ME58) & Create PO
// @route   POST /api/rfqs/:id/award
// @access  Public
const awardBid = asyncHandler(async (req, res, next) => {
  const { vendorId } = req.body;
  if (!vendorId) {
    return next(ApiError.badRequest('Winner vendorId is required'));
  }

  const rfq = await prisma.rFQ.findFirst({ where: { id: req.params.id }, include: RFQ_INCLUDE });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  if (rfq.status === 'Awarded') {
    return next(ApiError.badRequest('This RFQ has already been awarded'));
  }

  const winningBid = rfq.bids.find((b) => b.vendorId === vendorId);
  if (!winningBid) {
    return next(ApiError.notFound('Bid not found for the specified vendor'));
  }
  // u.price is a Decimal-typed column — converted to a plain number here
  // rather than left to `netValue: unitPrice * item.quantity` below's implicit
  // coercion (see utils/money.js for why that split behavior isn't something
  // to lean on, even where `*` happens to get it right).
  const winningPrices = new Map(winningBid.unitPrices.map((u) => [String(u.lineNumber), toNumber(u.price)]));

  // Get Vendor DB row
  const vendor = await prisma.vendor.findFirst({ where: { OR: [{ vendorId }, { clerkId: vendorId }] } });

  const year = new Date().getFullYear();

  const clientId = getTenantId();
  // Map RFQ items and bid prices to PO items — a nested write, so clientId is
  // stamped explicitly on each item (see createRFQ's note above).
  const poItemsData = rfq.items.map((item) => {
    const unitPrice = winningPrices.get(String(item.line)) || 0;
    return {
      clientId,
      line: item.line,
      materialCode: item.materialCode,
      description: item.description,
      quantity: item.quantity,
      grnQuantity: 0,
      unitPrice,
      netValue: unitPrice * toQty(item.quantity),
      uom: item.uom || 'EA',
      // Real per-line data the RFQ already carried, not a guess (issue #62)
      // — a multi-line PO can ship from more than one plant.
      plant: item.plant || null,
      // SAP's MWSKZ, carried from the bid that won (issue #137). submitBid
      // already derived this from the supplier's stated GST rate
      // (gstRateToCode), and this write — the one place an RFQ becomes a
      // purchase order — read the bid for its per-line prices and dropped
      // it, so every ordinary line's tax code stayed null. `RfqBid.taxCode`
      // is bid-level, not per-line, so every line of the awarded order takes
      // the same value; there is nothing per-line to look up.
      //
      // `|| null` rather than a default code: a bid with no tax code on file
      // (nothing submits one that way today, but the column is nullable)
      // means the rate was never stated, and DEFAULT_GST_CODE here would put
      // an 18% code on a line nobody quoted 18% for — the same fabrication
      // #113 removed from the display side.
      taxCode: winningBid.taxCode || null,
    };
  });

  // Create Purchase Order.
  //
  // sapPoNumber is deliberately null. This used to invent one — '4500' plus six
  // random digits, indistinguishable from a real SAP order number to anyone
  // reading the screen. The portal does not create purchase orders in SAP, so
  // the order carries no SAP number until it is matched against SAP's own
  // ledger (vendorPoGrnDisplay). The goods-receipt and payment polls both wait
  // on that number rather than acting on a fabricated one.
  //
  // The RFQ's flip to Awarded and the PO create are one transaction, and the
  // flip is a conditional update (`status: { not: 'Awarded' }`) run FIRST —
  // this is what actually closes the race the early status check above only
  // optimises for. Two concurrent awards of the same RFQ both pass that
  // check and both reach here; without the conditional update, both would go
  // on to create a real PO from one RFQ. Postgres serialises the two UPDATEs
  // against the same row: the second one blocks until the first commits, then
  // re-evaluates its WHERE against the now-committed row and matches zero
  // rows. `count === 0` is this transaction's signal that it lost the race,
  // and throwing inside a `$transaction` callback rolls back everything in
  // it, so the loser leaves nothing behind.
  //
  // Flipping the RFQ before generating the PO id (rather than after, or
  // before the transaction at all) is still what makes the loser fail with
  // the "already awarded" 400 that explains itself, rather than getting as
  // far as allocating a PO number it will never use. Only the transaction
  // that wins the flip above reaches the id generation below.
  //
  // Two allocators no longer collide regardless: nextSequentialId hands out
  // numbers from an atomic per-tenant counter, not a scan of existing rows
  // (see its header). A rolled-back award burns its number, which is
  // expected — an unused document number is not a problem.
  const po = await prisma.$transaction(async (tx) => {
    const flipped = await tx.rFQ.updateMany({
      where: { pk: rfq.pk, status: { not: 'Awarded' } },
      data: {
        status: 'Awarded',
        awardedVendorId: vendorId,
        awardedVendorName: vendor ? vendor.companyName : winningBid.vendorName,
        awardedAt: new Date(),
      },
    });

    if (flipped.count === 0) {
      throw ApiError.badRequest('This RFQ has already been awarded');
    }

    const poId = await nextSequentialId('purchaseOrder', `PO-${year}-`, 4, tx);
    const created = await tx.purchaseOrder.create({
      data: {
        id: poId,
        sapPoNumber: null,
        // A PO always needs matching against SAP's own ledger, unlike an RFQ
        // (portal-internal by design — see the note on RFQ.sapSyncState in
        // schema.prisma) — Phase 3 of docs/04-sap-runtime-engineering-plan.md.
        // getSapPoStatus (po.controller.js) flips this to `synced` the moment
        // vendorPoGrnDisplay correlates it.
        sapSyncState: 'pending',
        vendorId,
        vendorPk: vendor ? vendor.pk : winningBid.vendorPk,
        // Unknown until the PO sweep correlates this order and reads SAP's
        // BUYER_NAME (issue #315) — the RFQ carries no buyer of its own, and a
        // placeholder name would read as a real, attributed buyer.
        buyerName: null,
        // Carried from the RFQ that was actually awarded, not guessed (issue
        // #62) — plant moved to the line item (poItemsData above) since a
        // multi-line order can ship from more than one.
        companyCode: rfq.companyCode || null,
        purchasingOrg: rfq.purchasingOrg || null,
        purchasingGroup: rfq.purchasingGroup || null,
        paymentTerms: rfq.paymentTerms || 'NET 30 Days',
        currency: rfq.currency || 'INR',
        deliveryAddress: rfq.deliveryLocation || 'Plant 1000 Address',
        status: 'Open',
        fromRfqId: rfq.id,
        items: { create: poItemsData },
      },
      include: { items: true },
    });

    await tx.rFQ.update({ where: { pk: rfq.pk }, data: { convertedPoId: created.id } });

    return created;
  });

  res.json({ message: 'RFQ awarded and Purchase Order created successfully', po: formatPo(po) });
});

// @desc    Download the request itself as a PDF. The same document for every
//          reader: nothing sealed is on it (services/rfqPdf.service.js).
// @route   GET /api/rfqs/:id/pdf
// @access  Invited suppliers and tenant staff
const downloadRfqPdf = asyncHandler(async (req, res, next) => {
  // Not invited: the same 404 as a tender that does not exist.
  const rfq = await prisma.rFQ.findFirst({
    where: {
      id: req.params.id,
      ...(isSupplier(req) ? { invitedVendors: { some: { vendorExtId: vendorScope(req) } } } : {}),
    },
    include: { items: true },
  });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }

  const doc = buildRfqPdf({ rfq: { ...rfq, items: rfq.items.map(formatRfqItem) }, buyerName: req.client?.companyName });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="RFQ-${rfqDocumentNumber(rfq).replace(/^RFQ-/, '')}.pdf"`);
  doc.pipe(res);
  doc.end();
});

// @desc    Download the awarded PO as a file (Phase 5.2 of
//          docs/04-sap-runtime-engineering-plan.md — the export bridge). A
//          file the buyer's own MM team imports on their own schedule, not a
//          live SAP write: sourcing has no confirmed write path (see
//          sap/contract.js's notes) so this is the deliberate alternative to
//          the screen-scrape the original spec asked for.
// @route   GET /api/rfqs/:id/export?format=csv|xlsx|json|idoc
// @access  Public
const exportAwardedPo = asyncHandler(async (req, res, next) => {
  const format = String(req.query.format || 'csv').toLowerCase();
  const exporter = EXPORT_FORMATS[format];
  if (!exporter) {
    return next(ApiError.badRequest(`Unsupported export format '${format}'. Use one of: ${Object.keys(EXPORT_FORMATS).join(', ')}`));
  }

  // A supplier who was not invited gets the same 404 as a tender that does not
  // exist, before this endpoint says anything about whether it was awarded.
  const rfq = await prisma.rFQ.findFirst({
    where: {
      id: req.params.id,
      ...(isSupplier(req) ? { invitedVendors: { some: { vendorExtId: vendorScope(req) } } } : {}),
    },
  });
  if (!rfq) {
    return next(ApiError.notFound('RFQ not found'));
  }
  if (!rfq.convertedPoId) {
    return next(ApiError.badRequest('This RFQ has not been awarded yet'));
  }

  // Scoped to the calling supplier's own vendorId — same as every other
  // by-id PO lookup (po.controller.js). Without it, any supplier in the
  // tenant with RFQ_READ could pull another vendor's awarded PO just by
  // guessing/enumerating an RFQ id, since this endpoint takes no vendorId
  // of its own to check against.
  const po = await prisma.purchaseOrder.findFirst({
    where: scopedWhere(req, { id: rfq.convertedPoId }),
    include: { items: { orderBy: { line: 'asc' } }, vendor: true },
  });
  if (!po) {
    return next(ApiError.notFound('Purchase order not found for this RFQ'));
  }

  const payload = buildExportPayload({ rfq, po });
  const body = exporter.build(payload);

  res.setHeader('Content-Type', exporter.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${po.id}.${exporter.extension}"`);
  // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write -- a file download: fixed exporter content type and attachment disposition, never rendered as HTML
  res.send(body);
});

module.exports = {
  downloadRfqPdf,
  getRFQs,
  getRFQById,
  createRFQ,
  cancelRFQ,
  reissueRFQ,
  submitBid,
  getEvaluationMatrix,
  awardBid,
  getSapRfqStatus,
  getSapQuotationStatus,
  updateSapQuotationPrice,
  exportAwardedPo
};
