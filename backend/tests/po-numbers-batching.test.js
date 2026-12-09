// The batching half of utils/poNumbers.js, pinned separately from the
// integration tests in sap-po-numbers-in-lists.test.js — which assert the
// numbers are right, and so cannot tell a batched resolve from an N+1. Same
// approach, and same reason, as vendor-names-batching.test.js: the exported
// client is wrapped in extensions with no query event to count, so the one
// findMany is stubbed and its calls asserted.

// `mock`-prefixed because jest hoists the factory above this declaration.
const mockFindMany = jest.fn();

jest.mock('../db/prisma', () => {
  const actual = jest.requireActual('../db/prisma');
  return {
    ...actual,
    prisma: new Proxy(actual.prisma, {
      get: (target, property) => (property === 'purchaseOrder'
        ? { ...target.purchaseOrder, findMany: (...args) => mockFindMany(...args) }
        : target[property]),
    }),
  };
});

const { poNumberMap, withPoNumbers } = require('../utils/poNumbers');

beforeEach(() => {
  mockFindMany.mockReset();
  mockFindMany.mockResolvedValue([
    { id: 'PO-1', sapPoNumber: '4500000001', sapSyncState: 'synced' },
    { id: 'PO-2', sapPoNumber: '4500000002', sapSyncState: 'pending' },
  ]);
});

describe('poNumberMap', () => {
  it('resolves many orders in a single query', async () => {
    await poNumberMap(['PO-1', 'PO-2', 'PO-1']);

    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { id: { in: ['PO-1', 'PO-2'] } },
      select: { id: true, sapPoNumber: true, sapSyncState: true },
    });
  });

  it('asks nothing when there is no order to resolve', async () => {
    const map = await poNumberMap([null, undefined, '']);

    expect(map.size).toBe(0);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it('answers a number only for an order SAP has confirmed', async () => {
    const map = await poNumberMap(['PO-1', 'PO-2']);

    expect(map.get('PO-1')).toBe('4500000001');
    expect(map.get('PO-2')).toBeNull();
  });
});

describe('withPoNumbers', () => {
  it('numbers each row and each line naming its own order, leaving the rest alone', async () => {
    const [row] = await withPoNumbers([{
      id: 'ASN-1',
      poId: 'PO-1',
      items: [{ line: 10, poId: 'PO-1' }, { line: 20, poId: 'PO-2' }, { line: 30 }],
    }]);

    expect(row).toEqual({
      id: 'ASN-1',
      poId: 'PO-1',
      sapPoNumber: '4500000001',
      items: [
        { line: 10, poId: 'PO-1', sapPoNumber: '4500000001' },
        { line: 20, poId: 'PO-2', sapPoNumber: null },
        // An invoice or receipt line names no order of its own.
        { line: 30 },
      ],
    });
  });

  it('answers null for an order this tenant does not hold', async () => {
    const [row] = await withPoNumbers([{ id: 'INV-9', poId: 'PO-9' }]);

    expect(row.sapPoNumber).toBeNull();
  });

  it('costs one query for a whole page, headers and lines together', async () => {
    const page = Array.from({ length: 50 }, (unused, index) => ({
      id: `ASN-${index}`,
      poId: index % 2 ? 'PO-1' : 'PO-2',
      items: [{ poId: 'PO-1' }, { poId: 'PO-2' }],
    }));

    await withPoNumbers(page);

    expect(mockFindMany).toHaveBeenCalledTimes(1);
  });
});
