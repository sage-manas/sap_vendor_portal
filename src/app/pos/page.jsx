'use client';

import React from 'react';
import { usePortal } from '@/lib/portal-context';
import PurchaseOrdersView from '@/features/purchase-order/components/PurchaseOrdersView';

export default function PurchaseOrdersPage() {
  const {
    state,
    selectedPoId,
    setSelectedPoId,
    poHook,
  } = usePortal();

  // A portal-only record: nothing about it reaches SAP, so there is no SAP
  // outcome to report here.
  const acknowledgePO = (poId) => poHook.acknowledgePO(poId);

  return (
    <PurchaseOrdersView
      state={state}
      selectedPoId={selectedPoId}
      setSelectedPoId={setSelectedPoId}
      acknowledgePO={acknowledgePO}
      cancelASN={poHook.cancelASN}
      retrySapStatus={poHook.refreshSapPoStatus}
    />
  );
}
