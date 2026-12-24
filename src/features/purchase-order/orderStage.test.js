import { describe, it, expect } from 'vitest';
import { canShip, isToAcknowledge, orderStage, orderSteps, shippedShare, shipLabel, stageText } from './orderStage';
import { orderSapDelivery } from '@/features/asn/sapDelivery';

const line = (quantity, openToShipQuantity, overrides = {}) => ({ line: 10, quantity, openToShipQuantity, ...overrides });
const po = (status, items = [line(10, 10)], overrides = {}) => ({ id: 'PO-1', status, items, ...overrides });

describe('an order\'s stage', () => {
  it.each([
    [po('Open'), 'To acknowledge', 0],
    [po('Acknowledged'), 'To acknowledge', 0],
    [po('Dispatched', [line(10, 6)]), 'Acknowledged · Partially shipped', 1],
    // One line gone, the other untouched: still part-shipped.
    [po('Dispatched', [line(10, 0), line(5, 5)]), 'Acknowledged · Partially shipped', 1],
    [po('Dispatched', [line(10, 0)]), 'Acknowledged · Fully shipped', 1],
    [po('Delivered', [line(10, 0)]), 'Received', 2],
    [po('Invoiced', [line(10, 0)]), 'Invoiced', 3],
    [po('Paid', [line(10, 0)]), 'Paid', 4],
  ])('%o', (order, text, step) => {
    expect(stageText(order)).toBe(text);
    expect(orderStage(order).step).toBe(step);
  });

  // ADR-0052: no shipment acknowledges anything while acknowledgement is on
  // hold, so no order is "To acknowledge" or "Acknowledged".
  it.each([
    [po('Open'), 'Open', 0],
    [po('Acknowledged'), 'Open', 0],
    [po('Dispatched', [line(10, 6)]), 'In delivery · Partially shipped', 1],
    [po('Dispatched', [line(10, 0)]), 'In delivery · Fully shipped', 1],
    [po('Delivered', [line(10, 0)]), 'Received', 2],
  ])('with acknowledgement on hold, %o', (order, text, step) => {
    expect(stageText(order, { acknowledgement: false })).toBe(text);
    expect(orderStage(order, { acknowledgement: false }).step).toBe(step);
    expect(shipLabel(order, { acknowledgement: false })).toBe('Send shipment');
    expect(orderSteps({ acknowledgement: false }).map((step) => step.label).join(' ')).not.toMatch(/Acknowledged/);
  });

  it('measures how much has shipped across the goods lines only', () => {
    expect(shippedShare(po('Dispatched', [line(10, 5), line(4, 4), line(1, 1, { accountAssignmentCategory: 'D' })]))).toBe(0.25);
  });
});

describe('what the supplier can do next', () => {
  it('names the step by whether anything has shipped', () => {
    expect(shipLabel(po('Open'))).toBe('Confirm and ship');
    expect(shipLabel(po('Dispatched'))).toBe('Send shipment');
    expect(isToAcknowledge(po('Dispatched'))).toBe(false);
  });

  it('offers no shipment where none can be sent', () => {
    expect(canShip(po('Open'))).toBe(true);
    expect(canShip(po('Dispatched', [line(10, 0)]))).toBe(false);
    expect(canShip(po('Delivered'))).toBe(false);
    expect(canShip(po('Open', [line(1, 1, { accountAssignmentCategory: 'D' })]))).toBe(false);
    // A service order's own document type, whose lines say category K.
    expect(canShip(po('Open', [line(1, 1, { accountAssignmentCategory: 'K' })], { docType: 'ZSER' }))).toBe(false);
    expect(canShip(po('Open', undefined, { sapOnly: true }))).toBe(false);
    expect(canShip(po('Open', undefined, { sapDeletedAt: '2026-12-01' }))).toBe(false);
  });
});

describe('SAP\'s answer for an order', () => {
  const asn = (id, state) => ({ id, poId: 'PO-1', items: [], sapDelivery: state && { state } });

  it('is the one to look at when shipments differ', () => {
    expect(orderSapDelivery(po('Dispatched'), [asn('A', 'confirmed'), asn('B', 'refused'), asn('C', 'sending')])).toMatchObject({ asnId: 'B', state: 'refused' });
  });

  it('is nothing when no shipment goes to SAP', () => {
    expect(orderSapDelivery(po('Dispatched'), [asn('A', null), { ...asn('B', 'refused'), poId: 'PO-2' }])).toBeNull();
  });
});
