'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { usePortal } from '@/lib/portal-context';
import InvoiceProcessingView from '@/features/billing/components/InvoiceProcessingView';

export default function InvoicesPage() {
  const router = useRouter();
  const { state, setSelectedPoId } = usePortal();

  // The orders page opens whichever order is selected.
  const openOrder = (poId) => {
    setSelectedPoId(poId);
    router.push('/pos');
  };

  return <InvoiceProcessingView state={state} onOpenOrder={openOrder} />;
}
