import { describeSyncState } from '@/lib/syncState';

// The number a document is shown by: SAP's, whenever SAP has confirmed one.
//
// Every document here has two identities (docs/04-sap-runtime-engineering-plan.md,
// Phase 3). `id` is the portal's own key ('PO-2026-0081'): the API and every
// route address a document by it, so it stays the key everywhere. But nobody
// outside this portal knows a document by that. SAP's ME23N, the supplier's
// books and every printed document carry SAP's number (4500022828), so that
// is what a person is shown.
//
// Invariant I5 decides when: a number shown is either SAP's or plainly not.
// SAP's number is shown only for a document SAP has confirmed — sapSyncState
// 'synced' (lib/syncState.js's showNumber). A document still pending, failed
// or orphaned shows its portal reference, and the sync-state cell beside it
// says why. A row with no sync state at all is one read straight from SAP (an
// order the ledger reports that the portal has not recorded yet), so its
// number is SAP's by construction.
const confirmedNumber = (doc, sapNumber) => (
  sapNumber && (doc.sapSyncState == null || describeSyncState(doc.sapSyncState).showNumber)
    ? sapNumber
    : null
);

/** A purchase order: SAP's EBELN once SAP has confirmed it. */
export const poNumber = (po) => (po ? confirmedNumber(po, po.sapPoNumber) || po.id : null);

/**
 * An order referred to from another document — a receipt, a shipment line or
 * an invoice — which carries the order's `poId` and, from the API, the order's
 * `sapPoNumber` (backend/utils/poNumbers.js, which only fills it in for a
 * confirmed order). `orders`, when given, is a list of orders already loaded
 * to resolve the number from when the row does not carry one.
 */
export const poNumberOf = (ref, orders) => {
  if (!ref?.poId) return null;
  if (ref.sapPoNumber) return ref.sapPoNumber;
  const order = Array.isArray(orders) ? orders.find((po) => po?.id === ref.poId) : null;
  return order ? poNumber(order) : ref.poId;
};

/** Resolves a bare poId against loaded orders. */
export const poNumberById = (poId, orders) => poNumberOf(poId ? { poId } : null, orders);

/** An RFQ: SAP's quotation document (ME41) for one SAP raised. */
export const rfqNumber = (rfq) => (rfq ? confirmedNumber(rfq, rfq.sapDocNumber) || rfq.id : null);

/** A goods receipt: SAP's material document (MIGO). */
export const grnNumber = (grn) => (grn ? confirmedNumber(grn, grn.sapMigoDoc) || grn.id : null);

/** A payment: SAP's clearing document (F110). */
export const paymentNumber = (payment) => (payment ? confirmedNumber(payment, payment.sapPaymentDoc) || payment.id : null);
