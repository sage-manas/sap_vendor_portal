// The rules a shipment notice is checked against, in one place: the
// controller that accepts an ASN and the response that tells the supplier
// what they can still ship have to agree, or the form offers a quantity the
// API then refuses.

const { toNumber: toQty } = require('../utils/quantity');
const { toNumber: toMoney } = require('../utils/money');
const { ASN_OPEN, ASN_STATUS, ASN_WITHDRAWN, PO_STATUS } = require('../config/statuses');
const { rawPrisma } = require('../db/prisma');
const { withoutTenantScope } = require('../utils/tenantContext');

// Quantities are Decimal(13,3) — SAP's MENGE (issue #65). Compared in
// thousandths so a line shipped as 33.3 + 66.7 is exactly the 100 it adds up
// to, not a float residue short of it.
const milli = (value) => Math.round((toQty(value) || 0) * 1000);
const fromMilli = (value) => value / 1000;

// The Central GST rule: a consignment worth more than ₹50,000 needs an
// e-way bill before it moves. Some states set a higher intra-state limit;
// this is the floor that applies everywhere, so it can only ask for a bill
// a state would also ask for, never waive one. Measured on the invoice's
// GST-inclusive value, the figure the rule itself names (ASN design D5) —
// it used to be the PO's net value, which let a consignment pushed over the
// limit by its tax through without a bill.
const EWAY_BILL_THRESHOLD_INR = 50000;

// A service line is confirmed by a service entry sheet in SAP, never by a
// goods receipt (issue #313), so there is nothing to ship against it.
// 'D' is how this codebase reads EKPO-KNTTP for a service line (see
// PurchaseOrderItem.accountAssignmentCategory in schema.prisma); an entry
// sheet already posted against the line says the same thing. So does the
// order's type: this SAP system raises service orders as ZSER, whose lines
// carry category K (src/features/purchase-order/poKind.js reads it the same).
const SERVICE_DOC_TYPES = ['ZSER'];
const isServiceLine = (item, po) => SERVICE_DOC_TYPES.includes(String(po?.docType || '').trim().toUpperCase())
  || item.accountAssignmentCategory === 'D'
  || (Array.isArray(item.serviceEntries) && item.serviceEntries.length > 0);

/**
 * Per PO line: what was ordered, what SAP has received, what is on an open
 * shipment notice, and what is left to ship.
 *
 * @param {object} client - `prisma` or a transaction client
 * @param {object} po - a PurchaseOrder with its `items`
 * @param {object} [options]
 * @param {string} [options.excludeAsnId] - leave one ASN out of the in-transit sum
 * @returns {Promise<Map<number, {ordered:number, received:number, inTransit:number, open:number}>>}
 */
const shippableByLine = async (client, po, { excludeAsnId } = {}) => {
  // By the line's own order (a shipment can carry several), and only lines
  // not yet received: a received line's quantity is in grnQuantity already.
  const inTransit = await client.asnItem.findMany({
    where: {
      poId: po.id,
      receivedQuantity: null,
      asn: {
        status: { in: ASN_OPEN },
        ...(excludeAsnId ? { id: { not: excludeAsnId } } : {}),
      },
    },
    select: { line: true, shippedQuantity: true },
  });

  const inTransitByLine = new Map();
  for (const row of inTransit) {
    inTransitByLine.set(row.line, (inTransitByLine.get(row.line) || 0) + milli(row.shippedQuantity));
  }

  return new Map((po.items || []).map((item) => {
    const ordered = milli(item.quantity);
    const received = milli(item.grnQuantity);
    const shipped = inTransitByLine.get(item.line) || 0;
    return [item.line, {
      ordered: fromMilli(ordered),
      received: fromMilli(received),
      inTransit: fromMilli(shipped),
      open: isServiceLine(item, po) ? 0 : fromMilli(Math.max(0, ordered - received - shipped)),
    }];
  }));
};

/**
 * Adds `inTransitQuantity` and `openToShipQuantity` to every item of already-
 * formatted POs, so the supplier's form can offer exactly what the API will
 * accept. One query for the whole page, not one per order.
 *
 * @param {object} client - `prisma` or a transaction client
 * @param {object[]} pos - POs as db/poHelpers.js's formatPo returns them
 */
const withShippableQuantities = async (client, pos) => {
  if (!pos.length) return pos;

  const rows = await client.asnItem.findMany({
    where: { poId: { in: pos.map((po) => po.id) }, receivedQuantity: null, asn: { status: { in: ASN_OPEN } } },
    select: { poId: true, line: true, shippedQuantity: true },
  });
  const inTransit = new Map();
  for (const row of rows) {
    const key = `${row.poId}:${row.line}`;
    inTransit.set(key, (inTransit.get(key) || 0) + milli(row.shippedQuantity));
  }

  return pos.map((po) => ({
    ...po,
    items: (po.items || []).map((item) => {
      const shipped = inTransit.get(`${po.id}:${item.line}`) || 0;
      const open = Math.max(0, milli(item.quantity) - milli(item.grnQuantity) - shipped);
      return {
        ...item,
        inTransitQuantity: fromMilli(shipped),
        openToShipQuantity: isServiceLine(item, po) ? 0 : fromMilli(open),
      };
    }),
  }));
};

// What the API returns for an ASN. Quantities become plain numbers (they are
// Decimal columns), and each line says how far SAP's receipt was from what
// was shipped: negative is a short delivery, positive an excess, null not
// received yet.
const ASN_INCLUDE = {
  items: { orderBy: [{ poId: 'asc' }, { line: 'asc' }] },
  documents: { select: { pk: true, originalName: true, mimeType: true, size: true, createdAt: true } },
};

const formatAsn = (asn) => {
  const { items, documents, invoiceValue, taxableValue, grossWeightKg, ...rest } = asn;
  return {
    ...rest,
    invoiceValue: invoiceValue == null ? null : toMoney(invoiceValue),
    taxableValue: taxableValue == null ? null : toMoney(taxableValue),
    grossWeightKg: grossWeightKg == null ? null : toQty(grossWeightKg),
    items: (items || []).map(({ pk, clientId, asnPk, shippedQuantity, receivedQuantity, ...item }) => {
      const received = receivedQuantity == null ? null : toQty(receivedQuantity);
      return {
        ...item,
        shippedQuantity: toQty(shippedQuantity),
        receivedQuantity: received,
        receiptVariance: received == null ? null : fromMilli(milli(received) - milli(shippedQuantity)),
      };
    }),
    documents: (documents || []).map(({ pk, ...doc }) => ({ documentId: pk, ...doc })),
  };
};

const ewayBillRequired = (po, invoiceValue) => (po.currency || 'INR') === 'INR'
  && Number(invoiceValue) > EWAY_BILL_THRESHOLD_INR;

// The Indian financial year (1 April to 31 March) a date falls in, as the
// half-open range [start, end). An invoice number is unique per supplier
// within one — the same number may legitimately recur the next year.
const financialYearOf = (value) => {
  const date = new Date(value);
  const startYear = date.getUTCMonth() >= 3 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  return { start: new Date(Date.UTC(startYear, 3, 1)), end: new Date(Date.UTC(startYear + 1, 3, 1)) };
};

// The lines as SAP's inbound delivery is given them (ASN.sapLines), and
// whether a shipment's lines still match what SAP was last given.
const sapLinesOf = (items) => (items || [])
  .map((item) => ({ poId: item.poId, line: item.line, shippedQuantity: toQty(item.shippedQuantity), uom: item.uom || 'EA' }))
  .sort((a, b) => `${a.poId}:${a.line}`.localeCompare(`${b.poId}:${b.line}`));
const sameSapLines = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

// --- Acknowledgement by shipment (ADR-0051) --------------------------------
//
// There is no separate acknowledgement step: the first shipment that carries
// a PO line acknowledges it, for the quantity and date shipped. "Acknowledged"
// on a line is `PurchaseOrderItem.confirmedQuantity`; which shipment did it is
// `AsnItem.acknowledges`. Both run inside the caller's transaction, under its
// row locks on the orders.

const NOTHING_SHIPPED = [PO_STATUS.OPEN, PO_STATUS.ACKNOWLEDGED];

/**
 * Acknowledges the shipped lines nobody has acknowledged yet.
 *
 * @param {object} tx
 * @param {object} args
 * @param {object[]} args.pos - the orders on the shipment ({ pk, id })
 * @param {object[]} args.items - the shipment's lines ({ poId, line, shippedQuantity })
 * @param {Date} args.deliveryDate - what the supplier promises for them
 * @param {string} [args.acknowledgementNo] - the supplier's own reference
 * @returns {Promise<Set<string>>} `poId:line` of each line this shipment acknowledges
 */
const acknowledgeShippedLines = async (tx, { pos, items, deliveryDate, acknowledgementNo }) => {
  const acknowledged = new Set();
  for (const { pk } of pos) {
    const po = await tx.purchaseOrder.findFirst({ where: { pk }, include: { items: true } });
    const itemByLine = new Map(po.items.map((item) => [item.line, item]));
    for (const shipped of items.filter((item) => item.poId === po.id)) {
      const poItem = itemByLine.get(shipped.line);
      if (poItem.confirmedQuantity == null) {
        await tx.purchaseOrderItem.update({
          where: { pk: poItem.pk },
          data: { confirmedQuantity: shipped.shippedQuantity, confirmedDeliveryDate: deliveryDate },
        });
        acknowledged.add(`${po.id}:${shipped.line}`);
      }
    }
    // The order keeps one reference for all its lines. It can be corrected
    // until something has shipped against it.
    const reference = NOTHING_SHIPPED.includes(po.status)
      ? acknowledgementNo || po.acknowledgementNo
      : po.acknowledgementNo || acknowledgementNo;
    await tx.purchaseOrder.update({
      where: { pk },
      data: { acknowledgedAt: po.acknowledgedAt || new Date(), acknowledgementNo: reference || null },
    });
  }
  return acknowledged;
};

/**
 * Takes back what a shipment acknowledged: it was cancelled, rejected, or is
 * being rewritten. SAP keeps the line's old confirmation until the next
 * shipment of the line acknowledges it again, which replaces it.
 */
const releaseAcknowledgedLines = async (tx, asnPk) => {
  const lines = await tx.asnItem.findMany({ where: { asnPk, acknowledges: true }, select: { poId: true, line: true } });
  for (const { poId, line } of lines) {
    await tx.purchaseOrderItem.updateMany({
      where: { line, po: { id: poId } },
      data: { confirmedQuantity: null, confirmedDeliveryDate: null },
    });
  }
  if (lines.length) await tx.asnItem.updateMany({ where: { asnPk }, data: { acknowledges: false } });
};

// --- Where SAP is with a shipment -------------------------------------------

// createInboundDelivery.js starts a job error with this when SAP answered and
// said no, so SAP's own sentence can be told apart from a connection problem
// (whose text names our endpoints and is not for a supplier).
const SAP_REFUSED = 'SAP refused the shipment: ';

const deliveryStateOf = (asn, job) => {
  if (ASN_WITHDRAWN.includes(asn.status)) return null;
  if (asn.status === ASN_STATUS.PENDING_APPROVAL) return { state: 'awaiting_approval' };
  if (asn.sapInboundDelivery) return { state: 'confirmed' };
  // No job, or one that finished without a delivery: this buyer's connection
  // does not send shipments to SAP. Nothing is claimed either way.
  if (!job || ['succeeded', 'cancelled'].includes(job.status)) return null;
  if (job.lastError?.startsWith(SAP_REFUSED)) return { state: 'refused', message: job.lastError.slice(SAP_REFUSED.length) };
  if (['failed', 'abandoned'].includes(job.status)) return { state: 'failed' };
  return { state: job.lastError ? 'retrying' : 'sending' };
};

/**
 * Adds `sapDelivery` to formatted ASNs: `{ state, message? }`, or null when
 * there is nothing to say. One query for the whole list.
 */
const withSapDelivery = async (clientId, asns) => {
  const keyOf = (asn) => `createInboundDelivery:${clientId}:${asn.id}`;
  const waiting = asns.filter((asn) => !asn.sapInboundDelivery && !ASN_WITHDRAWN.includes(asn.status));
  const jobs = waiting.length
    ? await withoutTenantScope(() => rawPrisma.sapJob.findMany({
      where: { clientId, dedupeKey: { in: waiting.map(keyOf) } },
      select: { dedupeKey: true, status: true, lastError: true },
    }))
    : [];
  const jobByKey = new Map(jobs.map((job) => [job.dedupeKey, job]));
  return asns.map((asn) => ({ ...asn, sapDelivery: deliveryStateOf(asn, jobByKey.get(keyOf(asn))) }));
};

module.exports = {
  acknowledgeShippedLines,
  releaseAcknowledgedLines,
  SAP_REFUSED,
  withSapDelivery,
  sapLinesOf,
  sameSapLines,
  ASN_INCLUDE,
  formatAsn,
  EWAY_BILL_THRESHOLD_INR,
  isServiceLine,
  milli,
  shippableByLine,
  withShippableQuantities,
  ewayBillRequired,
  financialYearOf,
};
