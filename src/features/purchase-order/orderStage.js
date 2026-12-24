import { openToShip } from '@/features/asn/rules';
import { isServiceLine } from '@/features/asn/lines';

// Where an order is, in the supplier's words (ADR-0051). There is no separate
// acknowledgement step: the first shipment acknowledges the order. So an order
// nothing has shipped against is "To acknowledge" — whatever its stored status
// says, since one acknowledged before this rule, or whose only shipment was
// cancelled, still needs a shipment — and one that has started shipping is
// "Acknowledged", partly or fully shipped.
//
// Every supplier screen that names an order's status reads it from here, so
// the list, the panel, the full page and the Overview cannot disagree.
//
// While a workspace has acknowledgement on hold (ADR-0052) no shipment
// acknowledges anything, so the words change and nothing else does: an order
// nothing has shipped against is "Open", one that has started shipping is
// "In delivery". Pass `{ acknowledgement: false }` for that wording;
// useWorkspaceFeatures().acknowledgement says which applies.

const NOT_SHIPPED = ['Open', 'Acknowledged'];

/** Nothing has shipped against this order yet. */
export const isToAcknowledge = (po) => NOT_SHIPPED.includes(po?.status);

const goodsLines = (po) => (po?.items || []).filter((item) => item && !isServiceLine(item, po));

/** 0 to 1: how much of the order's goods is shipped or received. */
export const shippedShare = (po) => {
  const lines = goodsLines(po).filter((item) => Number(item.quantity) > 0);
  if (!lines.length) return 0;
  const share = (item) => Math.min(1, Math.max(0, 1 - openToShip(item) / Number(item.quantity)));
  return lines.reduce((sum, item) => sum + share(item), 0) / lines.length;
};

/** Whether the supplier can send (more) goods on it now. */
export const canShip = (po) => Boolean(po) && !po.sapOnly && !po.sapDeletedAt
  && [...NOT_SHIPPED, 'Dispatched'].includes(po.status)
  && goodsLines(po).some((item) => openToShip(item) > 0);

/** The one button an order still to be shipped carries. */
export const shipLabel = (po, { acknowledgement = true } = {}) => (
  acknowledgement && isToAcknowledge(po) ? 'Confirm and ship' : 'Send shipment');

export const ORDER_STEPS = [
  { key: 'created', label: 'Created' },
  { key: 'shipped', label: 'Acknowledged & shipped', short: 'Shipped' },
  { key: 'received', label: 'Received' },
  { key: 'invoiced', label: 'Invoiced' },
  { key: 'paid', label: 'Paid' },
];

/** ORDER_STEPS, with the shipping step named for the workspace's wording. */
export const orderSteps = ({ acknowledgement = true } = {}) => (acknowledgement
  ? ORDER_STEPS
  : ORDER_STEPS.map((step) => (step.key === 'shipped' ? { key: 'shipped', label: 'Shipped' } : step)));

/**
 * @returns {{label:string, detail:string|null, tone:string, step:number, partial:boolean}}
 *   `step` indexes ORDER_STEPS; `partial` is true while that step is under way.
 */
export const orderStage = (po, { acknowledgement = true } = {}) => {
  switch (po?.status) {
    case 'Dispatched': {
      const label = acknowledgement ? 'Acknowledged' : 'In delivery';
      const goods = goodsLines(po);
      if (!goods.length) return { label, detail: 'Work in progress', tone: 'progress', step: 1, partial: true };
      const partial = goods.some((item) => openToShip(item) > 0);
      return { label, detail: partial ? 'Partially shipped' : 'Fully shipped', tone: 'progress', step: 1, partial };
    }
    case 'Delivered': return { label: 'Received', detail: null, tone: 'done', step: 2, partial: false };
    case 'Invoiced': return { label: 'Invoiced', detail: null, tone: 'done', step: 3, partial: false };
    case 'Paid': return { label: 'Paid', detail: null, tone: 'done', step: 4, partial: false };
    case 'Open':
    case 'Acknowledged': return acknowledgement
      ? { label: 'To acknowledge', detail: null, tone: 'warn', step: 0, partial: false }
      : { label: 'Open', detail: null, tone: 'neutral', step: 0, partial: false };
    default: return { label: po?.status || '—', detail: null, tone: 'neutral', step: 0, partial: false };
  }
};

/**
 * The stored status as the back office names it. While acknowledgement is on
 * hold no order is called "Acknowledged" — one acknowledged before the hold
 * still has nothing shipped against it, so it is "Open".
 */
export const statusLabel = (status, { acknowledgement = true } = {}) => (
  !acknowledgement && status === 'Acknowledged' ? 'Open' : status);

/** The stage as one phrase: "Acknowledged · Partially shipped". */
export const stageText = (po, options) => {
  const { label, detail } = orderStage(po, options);
  return detail ? `${label} · ${detail}` : label;
};
