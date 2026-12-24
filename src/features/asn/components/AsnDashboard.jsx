'use client';

import React, { useMemo, useState } from 'react';
import { Box, Download, FileText, Plus, Search, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import EmptyState from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/Page';
import { StatCard } from '@/components/ui/dashboard';
import DataTable from '@/components/ui/DataTable';
import StatusBadge from '@/components/ui/StatusBadge';
import { SegmentedControl, Tabs } from '@/components/ui/controls';
import { sapDeliveryOf } from '../sapDelivery';
import { displayDate } from '@/lib/displayDate';
import { useResource } from '@/components/console/primitives';
import { poService } from '@/features/purchase-order/services/poService';
import { shippableLines } from '../lines';
import { poNumberOf, poNumberById } from '@/lib/docNumbers';

// ASN design screen V1: the supplier's shipment notices and drafts.

export const ASN_STATUS_TONE = {
  'Pending Approval': 'warn', Rejected: 'danger', Submitted: 'progress', 'In Transit': 'progress', 'Partially Received': 'progress', Received: 'done', Cancelled: 'neutral',
};
const IN_TRANSIT = ['Pending Approval', 'Submitted', 'In Transit', 'Partially Received'];
const STATUS_FILTERS = [
  { value: 'all', label: 'All', match: () => true },
  { value: 'approval', label: 'Waiting for approval', match: (s) => s === 'Pending Approval' },
  { value: 'transit', label: 'On the way', match: (s) => IN_TRANSIT.includes(s) && s !== 'Pending Approval' },
  { value: 'received', label: 'Received', match: (s) => s === 'Received' },
  { value: 'closed', label: 'Rejected or cancelled', match: (s) => s === 'Rejected' || s === 'Cancelled' },
];

const WIZARD_STEPS = ['Select PO lines', 'Quantities', 'Shipment and documents', 'Review and submit'];

// One figure of the four across the top: label, number, note, and an icon in
// a ring at the top right. The first card is the solid accent one, as in the
// supplier-portal design.
// Each order on a shipment, by SAP's number where it has one (lib/docNumbers.js).
const ordersOf = (asn, pos) => [...new Set([asn, ...(asn.items || [])].map((ref) => poNumberOf(ref, pos)).filter(Boolean))];
const totalQty = (asn) => (asn.items || []).reduce((sum, item) => sum + (Number(item.shippedQuantity) || 0), 0);

// `frozen`: shipment notices are switched off for the workspace. The ones
// sent before stay listed; nothing can be created, and drafts are not asked for
// (the API has closed them).
export default function AsnDashboard({ pos, asns, frozen = false, onCreate, onResume, onOpen }) {
  const [tab, setTab] = useState('shipments');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const draftsResource = useResource(
    () => (frozen ? Promise.resolve({ drafts: [] }) : poService.listAsnDrafts()),
    frozen ? 'frozen' : 'open',
  );
  const drafts = draftsResource.data?.drafts || [];
  const draftsError = draftsResource.error;
  // Read once: the clock is not something a render may depend on.
  const [now] = useState(() => Date.now());

  const openLines = useMemo(() => shippableLines(pos).length, [pos]);
  const monthAgo = now - 30 * 86400000;
  const onTheWay = asns.filter((asn) => IN_TRANSIT.includes(asn.status)).length;
  const receivedLately = asns.filter((asn) => asn.status === 'Received' && new Date(asn.updatedAt || asn.submittedAt).getTime() >= monthAgo).length;

  const needle = query.trim().toLowerCase();
  const rows = asns
    .filter((asn) => STATUS_FILTERS.find((f) => f.value === filter).match(asn.status))
    .filter((asn) => !needle || [asn.id, asn.invoiceReference, asn.vehicleNumber, asn.poId, ...ordersOf(asn, pos)]
      .some((value) => String(value || '').toLowerCase().includes(needle)))
    .map((asn) => ({ ...asn, key: asn.id }));

  const columns = [
    { key: 'id', header: 'ASN', primary: true, render: (asn) => <span className="mono font-semibold">{asn.id}</span> },
    { key: 'submittedAt', header: 'Created', render: (asn) => displayDate(asn.submittedAt || asn.createdAt) },
    { key: 'orders', header: 'Orders', wrap: true, render: (asn) => <span className="mono">{ordersOf(asn, pos).join(', ')}</span> },
    { key: 'plant', header: 'Plant', render: (asn) => asn.plant || '—' },
    { key: 'lines', header: 'Lines', align: 'right', render: (asn) => <span className="mono">{(asn.items || []).length}</span> },
    { key: 'qty', header: 'Total qty', align: 'right', render: (asn) => <span className="mono">{totalQty(asn)}</span> },
    { key: 'vehicleNumber', header: 'Vehicle', render: (asn) => <span className="mono">{asn.vehicleNumber || '—'}</span> },
    { key: 'eta', header: 'ETA', render: (asn) => displayDate(asn.estimatedDeliveryDate) },
    { key: 'status', header: 'Status', render: (asn) => <StatusBadge label={asn.status} tone={ASN_STATUS_TONE[asn.status]} /> },
    {
      key: 'sapInboundDelivery',
      header: 'SAP delivery',
      render: (asn) => {
        if (asn.sapInboundDelivery) return <span className="mono">{asn.sapInboundDelivery}</span>;
        const sap = sapDeliveryOf(asn);
        return <span className={sap?.tone === 'danger' ? 'text-danger' : 'text-fg-muted'}>{sap?.label || '—'}</span>;
      },
    },
  ];

  const deleteDraft = async (draft) => {
    if (!confirm('Delete this draft? This cannot be undone.')) return;
    try {
      await poService.deleteAsnDraft(draft.pk);
      draftsResource.reload();
    } catch (e) {
      alert('Could not delete the draft: ' + (e.message || e));
    }
  };

  const draftColumns = [
    { key: 'updatedAt', header: 'Saved', primary: true, render: (draft) => new Date(draft.updatedAt).toLocaleString('en-IN') },
    {
      key: 'orders',
      header: 'Orders',
      wrap: true,
      render: (draft) => {
        const ids = [...new Set([draft.poId, ...((draft.payload?.items) || []).map((item) => item.poId)].filter(Boolean))]
          .map((poId) => poNumberById(poId, pos));
        return <span className="mono font-semibold">{ids.join(', ') || '—'}</span>;
      },
    },
    { key: 'lines', header: 'Lines', align: 'right', render: (draft) => <span className="mono">{(draft.payload?.items || []).length}</span> },
    { key: 'invoice', header: 'Invoice', render: (draft) => <span className="mono">{draft.payload?.invoiceReference || '—'}</span> },
    { key: 'step', header: 'Step', render: (draft) => `${draft.step} of 4 · ${WIZARD_STEPS[(draft.step || 1) - 1] || ''}` },
  ];

  return (
    <div className="grow-page">
      <PageHeader
        title="ASN"
        icon={Truck}
        description={frozen
          ? 'Shipment notices you have sent your buyer.'
          : 'Shipment notices you have sent your buyer, and drafts you have not sent yet.'}
        primary={frozen ? undefined : <Button onClick={onCreate}><Plus className="mr-1.5 size-4" aria-hidden="true" />Create ASN</Button>}
      />

      {frozen && (
        <p role="status" className="mb-4 rounded-tile border border-border bg-surface px-4 py-3 text-sm text-fg-muted">
          Your buyer has paused shipment notices in this portal. The ones you have sent are shown here; they cannot be created, changed or cancelled for now.
        </p>
      )}

      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard featured icon={Box} label="Open PO lines" value={openLines} note="Ready to ship" />
        {!frozen && <StatCard icon={FileText} label="Drafts" value={drafts.length} note="Not sent" />}
        <StatCard icon={Truck} label="On the way" value={onTheWay} note="Sent, not fully received" />
        <StatCard icon={Download} label="Received" value={receivedLately} note="Last 30 days" />
      </div>

      <Tabs
        aria-label="Shipment notices"
        value={tab}
        onValueChange={setTab}
        items={[
          { value: 'shipments', label: `Shipments (${asns.length})` },
          ...(frozen ? [] : [{ value: 'drafts', label: `Drafts (${drafts.length})` }]),
        ]}
      />

      <div className="pt-4 lg:flex lg:flex-1 lg:flex-col">
        {tab === 'shipments' && (
          <>
            {asns.length > 0 && (
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <SegmentedControl aria-label="Status" className="border-transparent! bg-accent-tint! shadow-none!" options={STATUS_FILTERS} value={filter} onChange={setFilter} />
              <label className="relative min-w-64 flex-1">
                <span className="sr-only">Search shipments</span>
                <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="ASN, order, invoice or vehicle"
                  className="h-11! w-full rounded-pill! border-border! bg-surface! pl-10!"
                />
              </label>
            </div>
            )}
            <DataTable
              grow
              caption="Shipments"
              columns={columns}
              rows={rows}
              onRowClick={onOpen}
              rowLabel={(asn) => asn.id}
              empty={asns.length
                ? (
                  <EmptyState
                    icon={Search}
                    title="No shipments match these filters."
                    action={<Button variant="secondary" size="sm" onClick={() => { setFilter('all'); setQuery(''); }}>Show all shipments</Button>}
                  />
                )
                : (
                  <EmptyState
                    icon={FileText}
                    title="No shipment notices yet"
                    description={frozen ? undefined : 'Create one when goods leave for your buyer.'}
                    action={frozen ? undefined : <Button onClick={onCreate}><Plus className="mr-1.5 size-4" aria-hidden="true" />Create ASN</Button>}
                  />
                )}
            />
          </>
        )}

        {tab === 'drafts' && !frozen && (
          <>
            {draftsError && <p className="mb-3 text-sm text-danger">{draftsError}</p>}
            <DataTable
              grow
              caption="Drafts"
              columns={draftColumns}
              rows={drafts.map((draft) => ({ ...draft, key: draft.pk }))}
              rowLabel={(draft) => `draft saved ${new Date(draft.updatedAt).toLocaleString('en-IN')}`}
              inlineActions={(draft) => (
                <span className="flex gap-2">
                  <Button size="sm" variant="secondary" onClick={() => onResume(draft)}>Resume</Button>
                  <Button size="sm" variant="ghost" onClick={() => deleteDraft(draft)}>Delete</Button>
                </span>
              )}
              empty={(
                <EmptyState
                  icon={FileText}
                  title="No drafts"
                  description="Drafts you save while creating an ASN show up here."
                />
              )}
            />
          </>
        )}
      </div>
    </div>
  );
}
