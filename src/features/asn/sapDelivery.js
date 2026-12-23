// What SAP has said about a shipment (GET /asns `sapDelivery`). A shipment is
// sent to SAP in the background, so an order can read "Acknowledged" here
// before SAP has answered; this is what says so. Null means there is nothing
// to say: the buyer's connection does not send shipments to SAP.

// Worst first: an order with several shipments shows the one to look at.
const SAP_DELIVERY = {
  refused: { label: 'SAP refused it', tone: 'danger' },
  failed: { label: 'Not confirmed by SAP', tone: 'danger' },
  retrying: { label: 'Waiting for SAP to answer', tone: 'warn' },
  awaiting_approval: { label: 'Awaiting buyer approval', tone: 'warn' },
  sending: { label: 'Sending to SAP', tone: 'progress' },
  confirmed: { label: 'Confirmed in SAP', tone: 'done' },
};
const ORDER = Object.keys(SAP_DELIVERY);

/** @returns {{state:string, label:string, tone:string, message?:string}|null} */
export const sapDeliveryOf = (asn) => {
  const known = SAP_DELIVERY[asn?.sapDelivery?.state];
  return known ? { ...asn.sapDelivery, ...known } : null;
};

/** The state to show for an order, across its shipments; null when none has one. */
export const orderSapDelivery = (po, asns = []) => asns
  .filter((asn) => asn && (asn.poId === po.id || (asn.items || []).some((item) => item.poId === po.id)))
  .map((asn) => ({ asnId: asn.id, ...sapDeliveryOf(asn) }))
  .filter(({ state }) => state)
  .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))[0] || null;
