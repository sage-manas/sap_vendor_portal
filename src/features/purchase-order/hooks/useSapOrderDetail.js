'use client';

import { useEffect, useState } from 'react';
import { poService } from '@/features/purchase-order/services/poService';

// Everything SAP reports about one order (GET /pos/:id/sap-detail, which reads
// zpo_grn/Detail live). `status` is 'idle' for an order SAP has not numbered —
// there is nothing to ask — then 'loading' | 'ready' | 'error'; `order` is
// null until SAP has answered with one.
//
// Keyed on the SAP number as well as the id: an order the sweep records while
// the page is open keeps its SAP number but gains a portal id.
export function useSapOrderDetail(po) {
  const key = po?.sapPoNumber ? `${po.id}|${po.sapPoNumber}` : null;
  const [result, setResult] = useState({ key: null, status: 'idle', order: null });

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    const [id] = key.split('|');
    poService.getSapDetail(id)
      .then((response) => {
        if (!cancelled) setResult({ key, status: 'ready', order: response?.order || null });
      })
      .catch(() => {
        if (!cancelled) setResult({ key, status: 'error', order: null });
      });
    return () => { cancelled = true; };
  }, [key]);

  if (!key) return { status: 'idle', order: null };
  // A result for a different order is still loading for this one.
  if (result.key !== key) return { status: 'loading', order: null };
  return { status: result.status, order: result.order };
}
