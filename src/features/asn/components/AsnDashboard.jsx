'use client';

import React, { useMemo, useState } from 'react';
import { Box, Download, FileText, Plus, Search, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/Page';
import DataTable from '@/components/ui/DataTable';
import StatusBadge from '@/components/ui/StatusBadge';
import { SegmentedControl, Tabs } from '@/components/ui/controls';
import { displayDate } from '@/lib/displayDate';
import { useResource } from '@/components/console/primitives';
import { poService } from '@/features/purchase-order/services/poService';
import { shippableLines } from '../lines';
import { poNumberOf, poNumberById } from '@/lib/docNumbers';

// ASN design screen V1: the supplier's shipment notices and drafts.

export const ASN_STATUS_TONE = {
  'Pending Approval': 'action', Rejected: 'danger', Submitted: 'progress', 'In Transit': 'progress', 'Partially Received': 'progress', Received: 'done', Cancelled: 'neutral',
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
function StatCard({ icon: Icon, label, value, note, featured = false }) {
  return (
    <div
      className={`relative flex min-h-28 flex-col gap-2 rounded-lg border p-4 ${featured
        ? 'border-accent-solid bg-accent-solid text-accent-fg'
        : 'border-border bg-surface text-fg'}`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-3 right-3 grid size-9 place-items-center rounded-full border ${featured
          ? 'border-transparent bg-white/90 text-accent-text'
          : 'border-border bg-surface text-fg'}`}
      >
        <Icon className="size-[18px]" strokeWidth={1.75} />
      </span>
      <span className="pr-12 text-sm font-medium">{label}</span>
      <span className="text-[28px] leading-8 font-medium tracking-[-0.02em] tabular-nums">{value}</span>
      <span className={`text-sm ${featured ? 'text-accent-fg/80' : 'text-fg-muted'}`}>{note}</span>
    </div>
  );
}

// An empty list: a soft ring with an icon, a line saying why, and the way on.
function EmptyBlock({ icon: Icon, title, text, action }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-4 py-12 text-center whitespace-normal">
      <span aria-hidden="true" className="mb-2 grid size-20 place-items-center rounded-full bg-accent-tint text-accent-text">
        <Icon className="size-9" strokeWidth={1.4} />
      </span>
      <p className="text-lg font-semibold text-fg">{title}</p>
      <p className="max-w-[48ch] text-sm text-fg-muted">{text}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

// Each order on a shipment, by SAP's number where it has one (lib/docNumbers.js).
const ordersOf = (asn, pos) => [...new Set([asn, ...(asn.items || [])].map((ref) => poNumberOf(ref, pos)).filter(Boolean))];
const totalQty = (asn) => (asn.items || []).reduce((sum, item) => sum + (Number(item.shippedQuantity) || 0), 0);

export default function AsnDashboard({ pos, asns, onCreate, onResume, onOpen }) {
  const [tab, setTab] = useState('shipments');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const draftsResource = useResource(() => poService.listAsnDrafts());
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
    { key: 'id', header: 'ASN', mono: true, primary: true },
    { key: 'submittedAt', header: 'Created', render: (asn) => displayDate(asn.submittedAt || asn.createdAt) },
    { key: 'orders', header: 'Orders', wrap: true, render: (asn) => <span className="mono">{ordersOf(asn, pos).join(', ')}</span> },
    { key: 'plant', header: 'Plant', render: (asn) => asn.plant || '—' },
    { key: 'lines', header: 'Lines', align: 'right', render: (asn) => <span className="mono">{(asn.items || []).length}</span> },
    { key: 'qty', header: 'Total qty', align: 'right', render: (asn) => <span className="mono">{totalQty(asn)}</span> },
    { key: 'vehicleNumber', header: 'Vehicle', render: (asn) => <span className="mono">{asn.vehicleNumber || '—'}</span> },
    { key: 'eta', header: 'ETA', render: (asn) => displayDate(asn.estimatedDeliveryDate) },
    { key: 'status', header: 'Status', render: (asn) => <StatusBadge label={asn.status} tone={ASN_STATUS_TONE[asn.status]} /> },
    { key: 'sapInboundDelivery', header: 'SAP delivery', render: (asn) => <span className="mono">{asn.sapInboundDelivery || '—'}</span> },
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
        return <span className="mono">{ids.join(', ') || '—'}</span>;
      },
    },
    { key: 'lines', header: 'Lines', align: 'right', render: (draft) => <span className="mono">{(draft.payload?.items || []).length}</span> },
    { key: 'invoice', header: 'Invoice', render: (draft) => <span className="mono">{draft.payload?.invoiceReference || '—'}</span> },
    { key: 'step', header: 'Step', render: (draft) => `${draft.step} of 4 · ${WIZARD_STEPS[(draft.step || 1) - 1] || ''}` },
  ];

  return (
    <div>
      <PageHeader
        title="ASN"
        icon={Truck}
        description="Shipment notices you have sent your buyer, and drafts you have not sent yet."
        primary={<Button onClick={onCreate}><Plus className="mr-1.5 size-4" aria-hidden="true" />Create ASN</Button>}
      />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard featured icon={Box} label="Open PO lines" value={openLines} note="Ready to ship" />
        <StatCard icon={FileText} label="Drafts" value={drafts.length} note="Not sent" />
        <StatCard icon={Truck} label="On the way" value={onTheWay} note="Sent, not fully received" />
        <StatCard icon={Download} label="Received" value={receivedLately} note="Last 30 days" />
      </div>

      <Tabs
        aria-label="Shipment notices"
        value={tab}
        onValueChange={setTab}
        items={[
          { value: 'shipments', label: `Shipments (${asns.length})` },
          { value: 'drafts', label: `Drafts (${drafts.length})` },
        ]}
      />

      <div className="pt-4">
        {tab === 'shipments' && (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <SegmentedControl aria-label="Status" options={STATUS_FILTERS} value={filter} onChange={setFilter} />
              <label className="relative min-w-64 flex-1">
                <span className="sr-only">Search shipments</span>
                <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="ASN, order, invoice or vehicle"
                  className="h-11! w-full rounded-pill! pl-10! shadow-card"
                />
              </label>
            </div>
            <DataTable
              caption="Shipments"
              columns={columns}
              rows={rows}
              onRowClick={onOpen}
              rowLabel={(asn) => asn.id}
              empty={asns.length
                ? 'No shipments match these filters.'
                : (
                  <EmptyBlock
                    icon={FileText}
                    title="No shipment notices yet"
                    text="Create one when goods leave for your buyer."
                    action={<Button onClick={onCreate}><Plus className="mr-1.5 size-4" aria-hidden="true" />Create ASN</Button>}
                  />
                )}
            />
          </>
        )}

        {tab === 'drafts' && (
          <>
            {draftsError && <p className="mb-3 text-sm text-danger">{draftsError}</p>}
            <DataTable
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
                <EmptyBlock
                  icon={FileText}
                  title="No drafts"
                  text="Drafts you save while creating an ASN show up here."
                />
              )}
            />
          </>
        )}
      </div>
    </div>
  );
}
