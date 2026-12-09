import { describe, expect, it } from 'vitest';
import {
  poNumber, poNumberOf, poNumberById, rfqNumber, grnNumber, paymentNumber,
} from './docNumbers';

// A document is shown by SAP's number once SAP has confirmed it, and by the
// portal's reference otherwise — never by an unconfirmed SAP number (I5).

describe('a purchase order', () => {
  it('is shown by SAP\'s number once SAP has confirmed it', () => {
    expect(poNumber({ id: 'PO-2026-0010', sapPoNumber: '4500022828', sapSyncState: 'synced' })).toBe('4500022828');
  });

  it('is shown by its portal reference while SAP has given it no number', () => {
    expect(poNumber({ id: 'PO-2026-0008', sapPoNumber: null, sapSyncState: 'local' })).toBe('PO-2026-0008');
  });

  it.each(['pending', 'failed', 'orphaned', 'needs_manual_match', 'local'])(
    'does not show a number SAP has not confirmed (%s)',
    (sapSyncState) => {
      expect(poNumber({ id: 'PO-2026-0001', sapPoNumber: '4500000123', sapSyncState })).toBe('PO-2026-0001');
    },
  );

  it('shows SAP\'s number for an order read straight from SAP, which has no sync state', () => {
    expect(poNumber({ id: '4500000999', sapPoNumber: '4500000999', sapOnly: true })).toBe('4500000999');
  });
});

describe('an order named from another document', () => {
  const orders = [
    { id: 'PO-2026-0010', sapPoNumber: '4500022828', sapSyncState: 'synced' },
    { id: 'PO-2026-0011', sapPoNumber: '4500022829', sapSyncState: 'pending' },
  ];

  it('uses the number the API put on the row', () => {
    expect(poNumberOf({ poId: 'PO-2026-0010', sapPoNumber: '4500022828' })).toBe('4500022828');
  });

  it('resolves it from loaded orders when the row carries none', () => {
    expect(poNumberOf({ poId: 'PO-2026-0010' }, orders)).toBe('4500022828');
    expect(poNumberById('PO-2026-0010', orders)).toBe('4500022828');
  });

  it('applies the same confirmation rule to the loaded order', () => {
    expect(poNumberOf({ poId: 'PO-2026-0011' }, orders)).toBe('PO-2026-0011');
  });

  it('falls back to the portal reference for an order it cannot resolve', () => {
    expect(poNumberOf({ poId: 'PO-2026-0099' }, orders)).toBe('PO-2026-0099');
    expect(poNumberOf({ poId: 'PO-2026-0099' })).toBe('PO-2026-0099');
  });

  it('names no order for a row without one', () => {
    expect(poNumberOf({})).toBeNull();
    expect(poNumberById(null, orders)).toBeNull();
  });
});

describe('other documents', () => {
  it('shows an RFQ SAP raised by its quotation number', () => {
    expect(rfqNumber({ id: 'RFQ-2026-007', sapDocNumber: '6000000074', sapSyncState: 'synced' })).toBe('6000000074');
    expect(rfqNumber({ id: 'RFQ-2026-008', sapDocNumber: null, sapSyncState: 'local' })).toBe('RFQ-2026-008');
  });

  it('shows a goods receipt by its material document', () => {
    expect(grnNumber({ id: 'GRN-2026-5000001234', sapMigoDoc: '5000001234', sapSyncState: 'synced' })).toBe('5000001234');
  });

  it('shows a payment by its clearing document once posted', () => {
    expect(paymentNumber({ id: 'PAY-001', sapPaymentDoc: '1500000042', sapSyncState: 'synced' })).toBe('1500000042');
    expect(paymentNumber({ id: 'PAY-002', sapPaymentDoc: null, sapSyncState: 'pending' })).toBe('PAY-002');
  });
});
