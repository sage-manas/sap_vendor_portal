import React, { useState } from 'react';
import { AlertCircle, Check, Download, FileText, Search } from 'lucide-react';
import StatusBadge from '@/components/ui/StatusBadge';
import Spinner from '@/components/ui/Spinner';
import { Button } from '@/components/ui/button';
import DataTable from '@/components/ui/DataTable';
import EmptyState from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/Page';
import { Pagination, SegmentedControl } from '@/components/ui/controls';
import { displayDate } from '@/lib/displayDate';
import { poNumberOf as orderNumberOf } from '@/lib/docNumbers';
import { DATE_WINDOWS, inDateWindow } from '@/lib/dateWindow';
import { downloadCsv } from '@/lib/csv';

const inr = (value) => Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Issue #113: the column header used to assert every invoice was taxed at a
// flat 18%, which #66's per-line GST redesign made false — a line's own
// gstRate is nullable and independent of every other line's. This is the
// invoice's real effective rate, derived from its own totals rather than
// asserted, so it only ever reads as what actually happened to this
// document: taxAmount / subTotal, blended across however many rates its
// lines actually carried. subTotal is the pre-tax value, so a 0 or missing
// one means there is nothing honest to divide by — shown as nothing, not 0%.
const effectiveGstRate = (invoice) => {
  const subTotal = Number(invoice?.subTotal);
  const taxAmount = Number(invoice?.taxAmount);
  if (!Number.isFinite(subTotal) || subTotal <= 0 || !Number.isFinite(taxAmount)) return null;
  return (taxAmount / subTotal) * 100;
};

const rateLabel = (invoice) => {
  const rate = effectiveGstRate(invoice);
  return rate === null ? null : `${rate.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
};

// One figure above the list: a value, and what it comes to.
function Figure({ label, value, detail }) {
  return (
    <div className="min-w-0 rounded-tile border border-border bg-surface px-[18px] py-3.5">
      <dt className="text-sm text-fg-muted">{label}</dt>
      <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <span className="text-[24px] leading-[1.2] font-bold tabular-nums text-fg">{value}</span>
        {detail && <span className="text-sm tabular-nums text-fg-muted before:mr-1 before:content-['·']">{detail}</span>}
      </dd>
    </div>
  );
}

// `onOpenOrder(id)`: shows an order this portal holds, on the orders page.
export default function InvoiceProcessingView({ state, onOpenOrder }) {
  const [tab, setTab] = useState('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [dateFilter, setDateFilter] = useState('all');
  // Read once: the clock is not something a render may depend on.
  const [now] = useState(() => Date.now());
  const submittedInvoices = state.invoices;
  const sapMiroDocuments = state.sapMiroDocuments;
  // Filtered, and guarded below: an invoice carries no MIRO number until AP has
  // posted it and reconciliation has recognised it, and `new Set([null])
  // .has(null)` would badge every unposted invoice as confirmed by SAP.
  const sapMiroDocNumbers = new Set((sapMiroDocuments || []).map(d => d.miroDoc).filter(Boolean));
  const isConfirmedInSap = (inv) => Boolean(inv.sapMiroDoc) && sapMiroDocNumbers.has(inv.sapMiroDoc);
  const sapPaymentDetails = state.sapPaymentDetails || {};
  const sapMiroStatus = state.sapMiroStatus ?? 'loading';
  const retrySapMiroStatus = state.retrySapMiroStatus;

  // One list, not two — the same rule PurchaseOrdersView applies to an order
  // SAP raised directly. An invoice AP posted (MIRO) is real whether or not
  // jobs/handlers/sweepInvoices.js has recorded it here, so it belongs in
  // this table, carrying `sapOnly` so the row is honest that nothing here is
  // tracking it yet.
  //
  // This is not only the gap between SAP posting and the next sweep. Where
  // AP invoiced a PO with no goods receipt — legal whenever the vendor
  // master has GR-based invoice verification off — the sweep can create no
  // row at all, because an Invoice must hang off a GRN or an invoicing-plan
  // date (a database CHECK). Until that is fixed (issue #300), this is the
  // only place such an invoice is visible to the supplier at all.
  const trackedMiroDocs = new Set((submittedInvoices || []).map(inv => inv.sapMiroDoc).filter(Boolean));
  const poNumberOf = (document) =>
    (document.items || []).map(item => item.poNumber).filter(Boolean)[0] || document.poNumber || null;

  const sapOnlyInvoices = (Array.isArray(sapMiroDocuments) ? sapMiroDocuments : [])
    .filter(document => document.miroDoc && !trackedMiroDocs.has(document.miroDoc))
    .map((document) => {
      // sweepInvoices.js's own mapping, so a row does not change shape under
      // the supplier at the moment it is finally recorded: the supplier's own
      // reference as the number, and net/tax from the lines — not
      // taxableAmount, which is not the subtotal (issue #349).
      return {
        id: document.miroDoc,
        sapOnly: true,
        invoiceNumber: document.supplierReference || document.miroDoc,
        supplierReference: document.supplierReference || null,
        // An ISO day from the driver; displayDate renders it as a date, not
        // a moment.
        invoiceDate: document.docDate || null,
        sapMiroDoc: document.miroDoc,
        poId: poNumberOf(document) || '—',
        subTotal: Number(document.netAmount) || 0,
        taxAmount: Number(document.taxAmount) || 0,
        totalAmount: Number(document.grossAmount) || 0,
        currency: document.currency || 'INR',
        // Deliberately not 'Submitted': this supplier submitted nothing, AP
        // posted it. The status column renders sapOnly rows on its own.
        status: null,
      };
    });

  const allInvoices = [...(submittedInvoices || []), ...sapOnlyInvoices];

  // Paid: cleared here, or SAP reports a payment against it. Everything else
  // is open — what the "Open" tab and its count mean.
  const isPaid = (inv) => inv.status === 'Cleared' || Boolean(sapPaymentDetails[inv.sapMiroDoc]);
  const paid = allInvoices.filter(isPaid);
  const open = allInvoices.filter((inv) => !isPaid(inv));
  const totalOf = (list) => list.reduce((sum, inv) => sum + (Number(inv.totalAmount) || 0), 0);
  // A sapOnly row came from SAP's own ledger, so it is there by definition.
  const inSap = allInvoices.filter((inv) => inv.sapOnly || isConfirmedInSap(inv)).length;
  // The most recent payment SAP reports against one of these invoices. When
  // the next one is due is not known: no due date reaches this portal.
  const lastPayment = allInvoices
    .map((inv) => sapPaymentDetails[inv.sapMiroDoc])
    .filter((payment) => payment?.clearingDate)
    .sort((a, b) => new Date(b.clearingDate) - new Date(a.clearingDate))[0] || null;
  const q = query.trim().toLowerCase();
  const shown = allInvoices
    .filter((inv) => tab === 'all' || (tab === 'paid') === isPaid(inv))
    .filter((inv) => inDateWindow(inv.invoiceDate, dateFilter, now))
    .filter((inv) => !q || [inv.invoiceNumber, inv.supplierReference, inv.sapMiroDoc, inv.id, orderNumberOf(inv, state.pos)]
      .some((v) => v != null && String(v).toLowerCase().includes(q)));
  const pageCount = Math.max(1, Math.ceil(shown.length / pageSize));
  const current = Math.min(page, pageCount);
  const pageRows = shown.slice((current - 1) * pageSize, current * pageSize);

  // The orders this portal can show: its own, and SAP's not yet recorded here.
  const knownOrders = new Set([
    ...(state.pos || []).map((po) => po.id),
    ...(state.sapPoOrders || []).map((order) => order.poNumber),
  ].filter(Boolean));

  // Where the invoice stands with the buyer's finance system.
  const sapCell = (inv) => {
    if (inv.sapOnly || isConfirmedInSap(inv)) {
      return (
        <span className="status-badge status-badge-active status-badge-plain gap-1.5">
          <Check className="size-3.5" strokeWidth={2.4} aria-hidden="true" />Confirmed in SAP
        </span>
      );
    }
    if (sapMiroStatus === 'error') {
      return (
        <span title="Could not reach your buyer's system to check this invoice. Nothing about the invoice has changed.">
          <StatusBadge label="Could not check" tone="neutral" />
        </span>
      );
    }
    if (sapMiroStatus === 'loading' || sapMiroDocuments === null) return <Spinner size={14} label="Checking with your buyer's system" />;
    return (
      <span title="The buyer’s finance team has not recorded this invoice yet">
        <StatusBadge label="Not confirmed yet" tone="neutral" />
      </span>
    );
  };

  const columns = [
    {
      key: 'invoice',
      header: 'Your invoice',
      primary: true,
      // A sapOnly row has no portal record of the supplier's own — the
      // document is the buyer's, and its MIRO number appears under their
      // reference in the next column. What AP typed as the supplier's
      // reference (XBLNR) is the supplier's own number, so that one is shown
      // here when AP gave one (issue #349); the MIRO number never is.
      render: (inv) => (
        <span className="block leading-tight">
          {(!inv.sapOnly || inv.supplierReference) && (
            <span className="mono block font-semibold text-fg">{inv.sapOnly ? inv.supplierReference : inv.invoiceNumber}</span>
          )}
          <span className="mt-0.5 block text-xs text-fg-muted">{displayDate(inv.invoiceDate)}</span>
          {inv.sapOnly && (
            <span
              className="block text-xs text-fg-subtle"
              title="Your buyer's finance team has posted this invoice. It is not recorded in this portal yet, so there is nothing here to act on."
            >
              Not recorded here yet
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'buyerRef',
      header: 'SAP document',
      // The portal posts nothing to SAP: this number exists only once AP has
      // posted the invoice and the reconciliation has recognised it.
      render: (inv) => (
        <span className="block leading-tight">
          {inv.sapMiroDoc
            ? <span className="mono block text-fg">{inv.sapMiroDoc}</span>
            : <span className="block text-fg-muted">Awaiting the buyer’s finance team</span>}
          {/* `Ref` is this portal's own record number; a sapOnly row has none
              — its id is the MIRO number, and printing it here would read as
              a second, portal-side reference that does not exist. */}
          {!inv.sapOnly && <span className="mono mt-0.5 block text-xs text-fg-muted">Ref {inv.id}</span>}
        </span>
      ),
    },
    // SAP's number for the order; a sapOnly row's poId already is one.
    {
      key: 'poId',
      header: 'Order',
      render: (inv) => (onOpenOrder && knownOrders.has(inv.poId) ? (
        <button
          type="button"
          onClick={() => onOpenOrder(inv.poId)}
          className="mono cursor-pointer text-fg underline-offset-2 hover:text-accent-text hover:underline"
        >
          {orderNumberOf(inv, state.pos)}
        </button>
      ) : <span className="mono">{orderNumberOf(inv, state.pos)}</span>),
    },
    { key: 'taxable', header: 'Taxable (₹)', align: 'right', render: (inv) => <span className="mono">{inr(inv.subTotal)}</span> },
    { key: 'gst', header: 'GST', align: 'right', render: (inv) => <span className="mono">{rateLabel(inv) || '—'}</span> },
    { key: 'value', header: 'Total (₹)', align: 'right', render: (inv) => <span className="mono font-semibold">{inr(inv.totalAmount)}</span> },
    {
      key: 'status',
      header: 'Status',
      className: 'pl-6!',
      // A sapOnly row has no portal status to report — the supplier submitted
      // nothing and there is no local record to carry one. Saying "Submitted"
      // would assert a step that never happened.
      render: (inv) => (
        <span className="block">
          {sapCell(inv)}
          <span className="mt-0.5 block text-xs text-fg-muted">{inv.sapOnly ? 'Posted by your buyer' : inv.status || 'Submitted'}</span>
        </span>
      ),
    },
    {
      key: 'payment',
      header: 'Payment',
      render: (inv) => {
        const payment = sapPaymentDetails[inv.sapMiroDoc];
        if (!payment) return <span className="text-fg-muted">{isPaid(inv) ? 'Paid' : isConfirmedInSap(inv) || inv.sapOnly ? 'Not yet cleared' : '—'}</span>;
        return (
          <span className="block leading-tight">
            <span className="mono block font-medium text-success">Paid ₹{inr(payment.netDisbursed)}</span>
            <span className="mt-0.5 block text-xs text-fg-muted">
              {displayDate(payment.clearingDate)}{payment.utrReference ? <> · UTR <span className="mono">{payment.utrReference}</span></> : null}
            </span>
            {Number(payment.tdsDeducted) > 0 && <span className="block text-xs text-fg-muted">TDS ₹{inr(payment.tdsDeducted)}</span>}
          </span>
        );
      },
    },
  ];

  const handleExport = () => downloadCsv(
    'invoices',
    ['Invoice', 'Invoice date', 'SAP document', 'Portal reference', 'Order', 'Taxable', 'GST amount', 'Total', 'Currency', 'Status', 'Paid', 'Paid on', 'UTR', 'TDS'],
    shown.map((inv) => {
      const payment = sapPaymentDetails[inv.sapMiroDoc];
      return [
        inv.sapOnly ? inv.supplierReference : inv.invoiceNumber, displayDate(inv.invoiceDate), inv.sapMiroDoc, inv.sapOnly ? '' : inv.id,
        orderNumberOf(inv, state.pos), inv.subTotal, inv.taxAmount, inv.totalAmount, inv.currency || 'INR',
        inv.sapOnly ? 'Posted by your buyer' : inv.status || 'Submitted',
        payment?.netDisbursed, payment?.clearingDate ? displayDate(payment.clearingDate) : '', payment?.utrReference, payment?.tdsDeducted,
      ];
    }),
  );

  return (
    <div className="grow-page pb-12 lg:pb-0">
      <PageHeader
        title="Invoices"
        icon={FileText}
        description="Posted by your buyer’s finance team in SAP."
        primary={(
          <Button variant="secondary" onClick={handleExport} disabled={!shown.length}>
            <Download strokeWidth={1.5} /> Export
          </Button>
        )}
      />
      <dl className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Figure label="Open" value={open.length} detail={`₹${inr(totalOf(open))}`} />
        <Figure label="Paid" value={paid.length} detail={`₹${inr(totalOf(paid))}`} />
        <Figure
          label="Confirmed in SAP"
          value={sapMiroStatus === 'ready' ? `${inSap} of ${allInvoices.length}` : '—'}
          detail={sapMiroStatus === 'error' ? 'Could not check' : sapMiroStatus === 'loading' ? 'Checking…' : null}
        />
        <Figure
          label="Last payment"
          value={lastPayment ? displayDate(lastPayment.clearingDate) : '—'}
          detail={lastPayment ? `₹${inr(lastPayment.netDisbursed)}` : 'None recorded yet'}
        />
      </dl>
      {/* The MIRO read supplies both the not-yet-recorded rows merged into the
          table below and the per-row Confirmed badge. When it has not
          answered, say so once here rather than leaving a quietly short
          list — the same notice PurchaseOrdersView shows for its own ledger. */}
      {sapMiroStatus === 'error' && (
        <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-tint px-3 py-2.5 text-sm text-warning" role="status">
          <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <p className="flex-1">
            Could not reach your buyer&rsquo;s records, so any invoice their finance team has
            posted that this portal has not recorded yet is missing from this list. Everything
            already tracked here is unaffected.
          </p>
          {retrySapMiroStatus && (
            <Button size="sm" variant="secondary" onClick={retrySapMiroStatus}>Try again</Button>
          )}
        </div>
      )}
      <DataTable
        grow
        caption="Invoices"
        className="rounded-tile! [&_th]:px-2.5 [&_th]:text-[14px]! [&_td]:px-2.5 [&_tbody_td]:py-2 [&_:is(th,td):first-child]:pl-4 [&_:is(th,td):last-child]:pr-4"
        columns={columns}
        rows={pageRows}
        rowLabel={(inv) => inv.invoiceNumber}
        header={allInvoices.length > 0 && (
          <div className="toolbar toolbar-outlined flex flex-wrap items-center gap-3 px-3.5 py-3">
            <SegmentedControl
              aria-label="Show invoices"
              className="shadow-none!"
              value={tab}
              onChange={(next) => { setTab(next); setPage(1); }}
              options={[['all', 'All', allInvoices.length], ['open', 'Open', open.length], ['paid', 'Paid', paid.length]].map(([value, label, count]) => ({
                value,
                label: <span className="inline-flex items-center gap-1.5">{label} <span className="count-pill">{count}</span></span>,
              }))}
            />
            <div className="relative min-w-52 flex-[2_1_240px]">
              <Search className="toolbar-icon" strokeWidth={1.5} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search invoices"
                placeholder="Invoice, order or reference"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setPage(1); }}
              />
            </div>
            <select
              aria-label="Invoice date"
              value={dateFilter}
              onChange={(e) => { setDateFilter(e.target.value); setPage(1); }}
              className="w-auto! basis-[250px]"
            >
              {DATE_WINDOWS.map((w) => <option key={w.value} value={w.value}>{w.value === 'all' ? 'Invoice date: Any time' : w.label}</option>)}
            </select>
          </div>
        )}
        empty={allInvoices.length ? (
          <EmptyState
            icon={Search}
            title="No invoices match this view."
            action={<Button variant="secondary" size="sm" onClick={() => { setTab('all'); setQuery(''); setDateFilter('all'); setPage(1); }}>Show all invoices</Button>}
          />
        ) : (
          <EmptyState
            icon={FileText}
            title="No invoices yet"
            description="Once your buyer’s finance team posts an invoice against your delivery, it appears here with its payment."
          />
        )}
        footer={shown.length > 0 && (
          <Pagination
            page={current}
            pageCount={pageCount}
            total={shown.length}
            pageSize={pageSize}
            pageSizes={[10, 25, 50, 100]}
            variant="steps"
            onPageChange={setPage}
            onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
          />
        )}
      />
    </div>
  );
}
