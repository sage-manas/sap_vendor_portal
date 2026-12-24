'use client';

import React, { useState } from 'react';
import { Check, FileText, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/Page';
import DataTable from '@/components/ui/DataTable';
import StatusBadge from '@/components/ui/StatusBadge';
import { displayDate } from '@/lib/displayDate';
import CancelShipmentDialog from './CancelShipmentDialog';
import { ASN_STATUS_TONE } from './AsnDashboard';
import { poNumberOf } from '@/lib/docNumbers';
import { sapDeliveryOf } from '../sapDelivery';

// ASN design screen V6: one shipment notice and how far it has got.
//
// The timeline only shows steps the portal can know about: submitted, the
// inbound delivery SAP created, and the goods receipt. "At gate" joins it
// when the status endpoint (docs/abap-requests/inbound-delivery.md, section 4)
// reports gate-in; nothing here claims a step that has not been reported.

const money = (value) => (value == null ? '—' : `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`);

export default function AsnDetail({ asn, asnId, cancelShipment, onChange, onPrint, onBack }) {
  const [cancelling, setCancelling] = useState(false);

  if (!asn) {
    return (
      <div>
        <PageHeader breadcrumb={<button type="button" className="text-accent-text hover:opacity-80" onClick={onBack}>ASN</button>} title={asnId} />
        <p className="text-sm text-fg-muted">This shipment is not in your list. It may still be loading, or it belongs to another supplier.</p>
      </div>
    );
  }

  const received = ['Partially Received', 'Received'].includes(asn.status);
  // The approval step shows when the workspace requires one: while waiting,
  // or once given.
  const approval = asn.status === 'Pending Approval' || asn.approvedAt
    ? [{ label: asn.approvedAt ? 'Approved by your buyer' : "Waiting for your buyer's approval", done: Boolean(asn.approvedAt), when: asn.approvedAt ? displayDate(asn.approvedAt) : null }]
    : [];
  const sap = sapDeliveryOf(asn);
  // The approval step already says it is waiting for the buyer.
  const sapNote = sap && !['confirmed', 'awaiting_approval'].includes(sap.state) ? ` (${sap.label})` : '';
  const steps = [
    { label: 'Submitted', done: true, when: displayDate(asn.submittedAt || asn.createdAt) },
    ...approval,
    { label: asn.sapInboundDelivery ? `Inbound delivery ${asn.sapInboundDelivery} in SAP` : `Inbound delivery in SAP${sapNote}`, done: Boolean(asn.sapInboundDelivery) },
    { label: asn.status === 'Partially Received' ? 'Partly received' : 'Received', done: received, partial: asn.status === 'Partially Received' },
  ];

  const lineColumns = [
    { key: 'poId', header: 'Order', primary: true, render: (item) => <span className="mono font-semibold">{poNumberOf(item.poId ? item : asn)}</span> },
    { key: 'line', header: 'Line', mono: true },
    { key: 'description', header: 'Item', wrap: true, render: (item) => <span className="font-semibold">{item.description || item.materialCode}</span> },
    { key: 'shipped', header: 'Shipped', align: 'right', render: (item) => <span className="mono">{item.shippedQuantity}</span> },
    { key: 'received', header: 'Received', align: 'right', render: (item) => <span className="mono">{item.receivedQuantity ?? '—'}</span> },
    {
      key: 'variance',
      header: 'Difference',
      align: 'right',
      render: (item) => (item.receiptVariance == null
        ? <span className="text-fg-subtle">—</span>
        : <span className={`mono ${item.receiptVariance !== 0 ? 'font-medium text-danger' : ''}`}>{item.receiptVariance > 0 ? '+' : ''}{item.receiptVariance}</span>),
    },
    { key: 'uom', header: 'Unit', render: (item) => item.uom || 'EA' },
  ];

  const details = [
    ['Invoice', [asn.invoiceReference, displayDate(asn.invoiceDate), money(asn.invoiceValue)].filter(Boolean).join(' · ')],
    ['Taxable value', money(asn.taxableValue)],
    ['Plant', asn.plant || '—'],
    ['Dispatch', displayDate(asn.shipDate)],
    ['Expected arrival', `${displayDate(asn.estimatedDeliveryDate)}${asn.arrivalTime ? ` ${asn.arrivalTime}` : ''}`],
    ['Transporter', [asn.carrierName, asn.transporterGstin].filter(Boolean).join(' · ') || '—'],
    ['LR / docket', asn.trackingNumber || '—'],
    ['Vehicle', [asn.vehicleNumber, asn.vehicleType].filter(Boolean).join(' · ') || '—'],
    ['Driver mobile', asn.driverMobile || '—'],
    ['E-way bill', asn.ewayBillNo ? `${asn.ewayBillNo} · ${displayDate(asn.ewayBillDate)}` : '—'],
    ['Packages', [asn.packages, asn.grossWeightKg != null && `${asn.grossWeightKg} kg`].filter(Boolean).join(' · ') || '—'],
  ];

  // No `cancelShipment` or `onChange`: shipment notices are switched off for
  // the workspace, and this one is read-only.
  const cancellable = Boolean(cancelShipment) && ['Pending Approval', 'Submitted', 'In Transit'].includes(asn.status);
  // The slip travels with the goods; a withdrawn shipment has none.
  const printable = !['Cancelled', 'Rejected'].includes(asn.status);
  // ASN design D6: anything not yet received, and a rejected one to resend.
  const changeable = Boolean(onChange) && ['Pending Approval', 'Rejected', 'Submitted', 'In Transit'].includes(asn.status);

  // The first step not yet reached is the current one.
  const currentStep = steps.findIndex((step) => !step.done || step.partial);

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Truck}
        breadcrumb={<button type="button" className="text-accent-text hover:opacity-80" onClick={onBack}>ASN</button>}
        title={asn.id}
        badge={<StatusBadge label={asn.status} tone={ASN_STATUS_TONE[asn.status]} />}
        caption={(asn.status === 'Cancelled' && asn.cancelReason ? `Cancelled: ${asn.cancelReason}` : undefined)
          || (asn.status === 'Rejected' ? `Rejected by your buyer: ${asn.rejectionReason || 'no reason given'}. Change it and send it again.` : undefined)}
        primary={(changeable || cancellable || printable) ? (
          <span className="flex gap-2.5">
            {printable && <Button variant="secondary" onClick={onPrint}>Print ASN slip</Button>}
            {changeable && <Button variant="secondary" onClick={onChange}>Change</Button>}
            {cancellable && <Button variant="secondary" onClick={() => setCancelling(true)}>Cancel shipment</Button>}
          </span>
        ) : undefined}
        className="mb-0!"
      />

      {!['Cancelled', 'Rejected'].includes(asn.status) && (
        <ol aria-label="Progress" className="card flex flex-wrap items-center gap-x-9 gap-y-3 px-5 py-3 text-[15px]">
          {steps.map((step, i) => {
            const done = step.done && !step.partial;
            const current = i === currentStep;
            return (
              <li key={step.label} aria-current={current ? 'step' : undefined} className={`flex items-center gap-2.5 ${done || current ? 'text-fg' : 'text-fg-muted'}`}>
                <span
                  aria-hidden="true"
                  className={`grid size-[26px] shrink-0 place-items-center rounded-full border-[1.5px] ${done ? 'border-success text-success' : current ? 'border-accent-solid shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent-solid)_18%,transparent)]' : 'border-border'}`}
                >
                  {done ? <Check className="size-3.5" strokeWidth={2.6} /> : null}
                </span>
                {step.label}{step.when ? <span className="text-fg-muted"> · {step.when}</span> : null}
              </li>
            );
          })}
        </ol>
      )}

      {['refused', 'failed'].includes(sap?.state) && (
        <p role="alert" className="rounded-lg border border-danger/30 bg-danger-tint px-3.5 py-2.5 text-sm text-danger">
          {sap.state === 'refused'
            ? `SAP refused this shipment: ${String(sap.message || 'no reason given').replace(/\.$/, '')}. Your buyer's SAP has no delivery for it. Cancel it and send a corrected ASN, or ask your buyer.`
            : 'SAP did not confirm this shipment and the portal has stopped trying. Ask your buyer to retry it.'}
        </p>
      )}

      <section>
        <h2 className="mb-2.5 text-lg font-semibold text-fg">Lines</h2>
        <DataTable
          caption="Lines"
          className="rounded-tile! [&_th]:text-[14px]! [&_td]:text-[14px]! [&_tbody_td]:py-2"
          columns={lineColumns}
          rows={(asn.items || []).map((item) => ({ ...item, key: `${item.poId || asn.poId}:${item.line}` }))}
          getRowId={(item) => item.key}
          rowLabel={(item) => `${poNumberOf(item.poId ? item : asn)} line ${item.line}`}
        />
      </section>

      <div className="grid items-start gap-x-6 gap-y-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section>
          <h2 className="mb-2.5 text-lg font-semibold text-fg">Shipment details</h2>
          <dl className="card grid gap-x-8 px-5 py-3 text-[14px] sm:grid-cols-2">
            {details.map(([term, value], i) => (
              <div key={term} className="grid grid-cols-[150px_minmax(0,1fr)] gap-2.5 py-[3px]">
                <dt className={i === 0 ? 'font-semibold text-fg' : 'text-fg-muted'}>{term}</dt>
                <dd className={`min-w-0 break-words ${i === 0 ? 'font-semibold' : 'font-medium'}`}>{value || '—'}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section>
          <h2 className="mb-2.5 text-lg font-semibold text-fg">Documents</h2>
          {(asn.documents || []).length ? (
            <ul className="text-[14px]">
              {asn.documents.map((doc) => (
                <li key={doc.documentId || doc.pk} className="flex items-center gap-2.5 py-1"><FileText className="size-[18px] shrink-0 text-fg-muted" strokeWidth={1.6} aria-hidden="true" /><span className="min-w-0 break-words">{doc.originalName}</span></li>
              ))}
            </ul>
          ) : <p className="text-sm text-fg-muted">No documents attached.</p>}
        </section>
      </div>

      {cancelling && (
        <CancelShipmentDialog
          asn={asn}
          onClose={() => setCancelling(false)}
          onCancel={(reason) => cancelShipment(asn.id, reason)}
        />
      )}
    </div>
  );
}
