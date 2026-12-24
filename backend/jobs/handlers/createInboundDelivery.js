const { prisma, rawPrisma } = require('../../db/prisma');
const { withoutTenantScope } = require('../../utils/tenantContext');
const { settingValue } = require('../../config/tenantSettings');
const { PO_INCLUDE, formatPo } = require('../../db/poHelpers');
const { ASN_STATUS } = require('../../config/statuses');
const { sapLinesOf, SAP_REFUSED } = require('../../services/asn.service');
const { EVENTS } = require('../../utils/socketEmitter');
const { notifyVendor } = require('../notify');
const logger = require('../../utils/logger');

// Turns a submitted shipment notice into an inbound delivery in SAP —
// ADR-0049. Enqueued by submitASN, beside the goods-receipt watch.
//
// SAP creates the delivery and reports its number; this records it on the
// ASN. `ASN.sapInboundDelivery` means the delivery SAP holds *now*: it is
// cleared again when the delivery is deleted, and the SAP log keeps the
// history. A driver that cannot create one answers `{ created: false }` and
// the job is done — the shipment stays a portal record, which is all it ever
// was before this existed.
//
// The ASN's own sapSyncState is not touched. It tracks the goods receipt
// (jobs/syncState.js), and a delivery is a step on the way there, not the
// answer; a failure here shows on the jobs board, and the goods-receipt watch
// carries on matching by PO either way.

// The supplier withdrew the shipment while, or before, SAP created its
// delivery. A throw retries the job, which comes back here.
const removeDelivery = async (adapter, asn) => {
  const result = await adapter.inboundDeliveryCancel({ asn, vendorId: asn.vendorId });
  if (!result?.cancelled) {
    logger.warn(`[jobs] createInboundDelivery: ${asn.id} was cancelled, but this connection cannot delete delivery ${asn.sapInboundDelivery} — remove it in VL32N`);
    return;
  }
  await prisma.aSN.updateMany({
    where: { pk: asn.pk, sapInboundDelivery: asn.sapInboundDelivery },
    data: { sapInboundDelivery: null },
  });
};

module.exports = async ({ job, adapter }) => {
  const { asnId } = job.args;

  const asn = await prisma.aSN.findFirst({ where: { id: asnId }, include: { items: { orderBy: { line: 'asc' } } } });
  if (!asn) return { done: true };

  if (asn.status === ASN_STATUS.CANCELLED) {
    if (asn.sapInboundDelivery) await removeDelivery(adapter, asn);
    return { done: true };
  }
  // Already has one (a retry after the write landed), or SAP received the
  // goods before this ran — nothing left to announce.
  if (asn.sapInboundDelivery || asn.status !== ASN_STATUS.SUBMITTED) return { done: true };

  // Shipment notices switched off for the workspace (features.asn): SAP is
  // told nothing new. A throw, not a wait — a wait would run out as "SAP never
  // answered", which is not what happened. The job ends failed with this
  // reason, and the workspace's Retry (POST /api/asns/:asnId/retry) sends it
  // once shipment notices are on again.
  const client = await withoutTenantScope(() => rawPrisma.client.findFirst({ where: { clientId: job.clientId } }));
  if (!settingValue(client, 'features.asn')) {
    throw new Error('Shipment notices are switched off for this workspace, so no inbound delivery was created in SAP. Retry once they are on again.');
  }

  // Every order the shipment's lines belong to: one delivery can carry lines
  // of several (ASN design V2), each line naming its own order.
  const poIds = [...new Set(asn.items.map((item) => item.poId))];
  const pos = await prisma.purchaseOrder.findMany({ where: { id: { in: poIds } }, include: PO_INCLUDE });
  if (pos.length !== poIds.length) return { done: true };
  // A delivery references the orders SAP holds. A portal-awarded order has no
  // SAP number until the sweep correlates it — wait for that rather than fail.
  if (pos.some((po) => !po.sapPoNumber)) return { done: false };

  const vendor = await prisma.vendor.findFirst({ where: { vendorId: asn.vendorId } });
  if (!vendor?.sapVendorCode) return { done: false };

  const formatted = pos.map(formatPo);
  let result;
  try {
    result = await adapter.inboundDeliveryCreate({
      asn,
      po: formatted.find((po) => po.id === asn.poId) || formatted[0],
      pos: formatted,
      vendor,
    });
  } catch (error) {
    // SAP answered and said no: keep its own sentence, for the supplier to
    // read on the shipment (services/asn.service.js's withSapDelivery).
    const said = error.cause?.sapMessage;
    if (said) {
      // Once, on the first refusal: the retries say the same thing.
      if (!job.lastError) notifyVendor(job.clientId, asn.vendorId, EVENTS.ASN_SAP_UPDATED, { asnId: asn.id, state: 'refused' });
      throw new Error(`${SAP_REFUSED}${said}`, { cause: error });
    }
    throw error;
  }
  if (!result?.created) {
    // zasn/post takes one order per request and the portal holds one delivery
    // per shipment (ADR-0050), so a shipment across several orders stays a
    // portal record. Said here, so the jobs board is not the only place it
    // shows up as "done".
    if (result?.reason === 'multiple_orders') {
      logger.warn(`[jobs] createInboundDelivery: ${asn.id} spans orders ${result.orders.join(', ')}; this SAP connection takes one order per delivery, so no inbound delivery was created`);
    }
    return { done: true };
  }

  // Recorded whatever happened to the ASN meanwhile: SAP holds this delivery
  // now, and the portal saying otherwise would hide it.
  await prisma.aSN.updateMany({
    where: { pk: asn.pk, sapInboundDelivery: null },
    // What SAP was given, so a change awaiting approval can be sent later.
    data: { sapInboundDelivery: result.delivery, sapLines: sapLinesOf(asn.items) },
  });
  notifyVendor(job.clientId, asn.vendorId, EVENTS.ASN_SAP_UPDATED, { asnId: asn.id, state: 'confirmed' });

  // cancelASN found no delivery to remove while this was in flight, so it is
  // removed here. The create is idempotent on the ASN id, so a retry after a
  // failed delete finds this same delivery rather than making another.
  const latest = await prisma.aSN.findFirst({ where: { pk: asn.pk } });
  if (latest.status === ASN_STATUS.CANCELLED && latest.sapInboundDelivery) {
    await removeDelivery(adapter, latest);
  }

  return { done: true };
};
