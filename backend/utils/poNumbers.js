const { prisma } = require('../db/prisma');
const { SAP_SYNC_STATE } = require('../config/statuses');

// The order a document belongs to, by the number SAP gave it.
//
// A receipt, shipment or invoice names its order by `poId`, the portal's own
// key ('PO-2026-0081'). Nobody in the buying organisation or at the supplier
// knows an order by that: SAP's ME23N, the supplier's own books and every
// printed document carry SAP's number (4500022828). So every row that names an
// order also carries `sapPoNumber`, the number to show, and keeps `poId`, the
// key the API and the detail routes still address it by.
//
// `null` unless SAP has confirmed the order (sapSyncState 'synced') — an order
// awarded here and not yet echoed back by SAP's ledger has no number
// (rfq.controller.js's awardBid creates it with sapPoNumber: null), and one
// whose sync is pending or failed must not show one either: invariant I5, a
// number shown is SAP's or plainly not (docs/04-sap-runtime-engineering-plan.md).
// The caller shows `poId` then, which is the honest answer.
//
// Batched, like utils/vendorNames.js and for the same reason: these are list
// endpoints, and a per-row lookup is one query per row.
const poNumberMap = async (poIds) => {
  const unique = [...new Set(poIds.filter(Boolean))];
  if (!unique.length) return new Map();

  // Tenant-scoped by the Prisma extension, so a poId can only ever resolve
  // inside the caller's own tenant.
  const pos = await prisma.purchaseOrder.findMany({
    where: { id: { in: unique } },
    select: { id: true, sapPoNumber: true, sapSyncState: true },
  });

  return new Map(pos.map((po) => [po.id, po.sapSyncState === SAP_SYNC_STATE.SYNCED ? po.sapPoNumber : null]));
};

// Adds `sapPoNumber` to each row and to each of its `items` that names an
// order of its own (a shipment can carry several orders' lines, ASN design V2).
const withPoNumbers = async (rows) => {
  const poIds = rows.flatMap((row) => [row.poId, ...(row.items || []).map((item) => item.poId)]);
  const numbers = await poNumberMap(poIds);
  const numberOf = (poId) => (poId ? numbers.get(poId) ?? null : null);

  return rows.map((row) => ({
    ...row,
    sapPoNumber: numberOf(row.poId),
    ...(Array.isArray(row.items) && {
      items: row.items.map((item) => (item.poId ? { ...item, sapPoNumber: numberOf(item.poId) } : item)),
    }),
  }));
};

const withPoNumber = async (row) => (await withPoNumbers([row]))[0];

module.exports = { poNumberMap, withPoNumbers, withPoNumber };
