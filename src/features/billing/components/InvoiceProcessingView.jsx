import React, { useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { AlertCircle, Bookmark, Box, CheckCircle2, CircleCheck, Coins, CreditCard, FileText, Activity, Info, Search } from 'lucide-react';
import StatusBadge from '@/components/ui/StatusBadge';
import Spinner from '@/components/ui/Spinner';
import { Button } from '@/components/ui/button';
import DataTable from '@/components/ui/DataTable';
import { PageHeader } from '@/components/ui/Page';
import { Pagination, Tabs } from '@/components/ui/controls';
import { invoiceStatusVariant } from '@/lib/statusColors';
import { displayDate } from '@/lib/displayDate';
import { poNumberOf as orderNumberOf } from '@/lib/docNumbers';


const inr = (value) => Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Issue #113: the column header used to assert every invoice was taxed at a
// flat 18%, which #66's per-line GST redesign made false — a line's own
// gstRate is nullable and independent of every other line's. This is the
// invoice's real effective rate, derived from its own totals rather than
// asserted, so it only ever reads as what actually happened to this
// document: taxAmount / subTotal, blended across however many rates its
// lines actually carried. subTotal is the pre-tax value, so a 0 or missing
// one means there is nothing honest to divide by — shown as nothing, not 0%.
const PAGE_SIZE = 10;

const effectiveGstRate = (invoice) => {
  const subTotal = Number(invoice?.subTotal);
  const taxAmount = Number(invoice?.taxAmount);
  if (!Number.isFinite(subTotal) || subTotal <= 0 || !Number.isFinite(taxAmount)) return null;
  return (taxAmount / subTotal) * 100;
};

export default function InvoiceProcessingView({ state }) {
  const [tab, setTab] = useState('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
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
  const counts = { all: allInvoices.length, paid: allInvoices.filter(isPaid).length };
  counts.open = counts.all - counts.paid;
  const q = query.trim().toLowerCase();
  const shown = allInvoices
    .filter((inv) => tab === 'all' || (tab === 'paid') === isPaid(inv))
    .filter((inv) => !q || [inv.invoiceNumber, inv.supplierReference, inv.sapMiroDoc, inv.id, orderNumberOf(inv, state.pos)]
      .some((v) => v != null && String(v).toLowerCase().includes(q)));
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const pageRows = shown.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const columns = [
    {
      key: 'invoice',
      header: 'Your invoice', width: '16%',
      icon: FileText,
      primary: true,
      // A sapOnly row has no portal record of the supplier's own — the
      // document is the buyer's, and its MIRO number appears under their
      // reference in the next column. What AP typed as the supplier's
      // reference (XBLNR) is the supplier's own number, so that one is shown
      // here when AP gave one (issue #349); the MIRO number never is.
      render: (inv) => (
        <div className="flex items-start gap-2.5 leading-tight">
          <FileText className="mt-0.5 size-4 shrink-0 text-accent-text" strokeWidth={1.5} aria-hidden="true" />
          <div>
          {inv.sapOnly ? (
            <>
              {inv.supplierReference && <span className="mono block font-semibold text-fg">{inv.supplierReference}</span>}
              <span
                className="text-fg-muted"
                title="Your buyer's finance team has posted this invoice. It is not recorded in this portal yet, so there is nothing here to act on."
              >
                Not recorded here yet
              </span>
            </>
          ) : (
            <span className="mono font-semibold text-fg">{inv.invoiceNumber}</span>
          )}
          <span className="block text-[11px] text-fg-subtle">{displayDate(inv.invoiceDate)}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'buyerRef',
      header: 'Buyer’s reference', width: '19%',
      icon: Bookmark,
      render: (inv) => (
        // The portal posts nothing to SAP: this number exists only once AP has
        // posted the invoice and the reconciliation has recognised it.
        <div className="leading-tight">
          {inv.sapMiroDoc
            ? <span className="mono text-fg">{inv.sapMiroDoc}</span>
            : <span className="text-fg-muted">Awaiting the buyer’s finance team</span>}
          {/* `Ref` is this portal's own record number; a sapOnly row has none
              — its id is the MIRO number, and printing it here would read as
              a second, portal-side reference that does not exist. */}
          {!inv.sapOnly && <span className="mono block text-[11px] text-fg-subtle">Ref {inv.id}</span>}
        </div>
      ),
    },
    // SAP's number for the order; a sapOnly row's poId already is one.
    { key: 'poId', header: 'Order', width: '12%', icon: Box, render: (inv) => <span className="mono">{orderNumberOf(inv, state.pos)}</span> },
    {
      key: 'value',
      header: 'Value (₹)', width: '11%',
      icon: Coins,
      align: 'right',
      render: (inv) => {
        const rate = effectiveGstRate(inv);
        return (
          <div className="leading-tight">
            <span className="mono text-fg">{inr(inv.totalAmount)}</span>
            {rate !== null && (
              <span className="block text-[11px] text-fg-subtle">
                GST {rate.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: 'Status', width: '13%',
      icon: Activity,
      // A sapOnly row has no portal status to report — the supplier submitted
      // nothing and there is no local record to carry one. Saying "Submitted"
      // would assert a step that never happened.
      render: (inv) => (inv.sapOnly
        ? <span className="text-fg-muted">Posted by your buyer</span>
        : <StatusBadge label={inv.status || 'Submitted'} variant={invoiceStatusVariant(inv.status)} />),
    },
    {
      key: 'confirmed',
      header: 'Confirmed', width: '14%',
      icon: CircleCheck,
      render: (inv) => (sapMiroStatus === 'error' ? (
        <span className="text-fg-muted" title="Could not reach your buyer's system to check this invoice. Nothing about the invoice has changed.">
          Could not check
        </span>
      ) : (sapMiroStatus === 'loading' || sapMiroDocuments === null) ? (
        <Spinner size={14} label="Checking with your buyer's system" />
      ) : inv.sapOnly ? (
        // This row came from that system — the question it answers is already
        // answered, and spinning or "not confirmed" would both be false.
        <span className="inline-flex items-center gap-1.5 font-semibold text-success" title="This invoice is in the buyer's finance system">
          <CheckCircle2 className="size-4" strokeWidth={1.5} aria-hidden="true" /> Confirmed
        </span>
      ) : isConfirmedInSap(inv) ? (
        <span className="inline-flex items-center gap-1.5 font-semibold text-success" title="The buyer’s finance system confirms this invoice">
          <CheckCircle2 className="size-4" strokeWidth={1.5} aria-hidden="true" /> Confirmed
        </span>
      ) : (
        <span className="text-fg-muted" title="The buyer’s finance team has not recorded this invoice yet">Not confirmed yet</span>
      )),
    },
    {
      key: 'payment',
      header: 'Payment', width: '15%',
      icon: CreditCard,
      render: (inv) => {
        const paymentDetail = sapPaymentDetails[inv.sapMiroDoc];
        if (!paymentDetail) {
          return <span className="text-fg-subtle">{isConfirmedInSap(inv) ? 'Not yet cleared' : '—'}</span>;
        }
        return (
          <span className="inline-flex items-center gap-1.5">
            <span className="mono text-fg">₹{inr(paymentDetail.netDisbursed)}</span>
            <Popover.Root>
              <Popover.Trigger
                className="grid size-6 cursor-pointer place-items-center rounded-full text-fg-subtle hover:bg-hover hover:text-fg"
                aria-label={`Payment details for ${inv.invoiceNumber || inv.supplierReference || inv.sapMiroDoc}`}
              >
                <Info className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner align="end" sideOffset={6} className="z-50">
                  <Popover.Popup className="rounded-lg border border-border bg-surface p-3 text-xs text-fg shadow-popover outline-none data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 transition-opacity duration-150">
                    <Popover.Title className="text-[13px] font-semibold">Payment details</Popover.Title>
                    <dl className="mt-2 grid grid-cols-[auto_auto] gap-x-4 gap-y-1.5">
                      <dt className="text-fg-muted">Status</dt>
                      <dd className="text-right">{paymentDetail.status}</dd>
                      <dt className="text-fg-muted">TDS</dt>
                      <dd className="mono text-right">₹{inr(paymentDetail.tdsDeducted)}</dd>
                      <dt className="text-fg-muted">Paid on</dt>
                      <dd className="text-right">{displayDate(paymentDetail.clearingDate)}</dd>
                      {paymentDetail.utrReference && (
                        <>
                          <dt className="text-fg-muted">UTR</dt>
                          <dd className="mono text-right">{paymentDetail.utrReference}</dd>
                        </>
                      )}
                    </dl>
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          </span>
        );
      },
    },
  ];

  return (
    <div className="pb-12">
      <PageHeader
        title="Invoices"
        icon={FileText}
        description="Invoices your buyer’s finance team has posted, and whether they’ve been confirmed and paid."
      />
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
      <Tabs
        aria-label="Show invoices"
        value={tab}
        onValueChange={(v) => { setTab(v); setPage(1); }}
        items={[
          { value: 'all', label: 'All invoices', count: counts.all },
          { value: 'open', label: 'Open', count: counts.open },
          { value: 'paid', label: 'Paid', count: counts.paid },
        ]}
      />
      <div className="toolbar mt-4 mb-4 flex">
        <div className="relative w-full max-w-xl">
          <Search className="toolbar-icon" strokeWidth={1.5} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search invoices"
            placeholder="Search by invoice, order or reference"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(1); }}
          />
        </div>
      </div>
      <DataTable
        caption="Invoices"
        className="[&_th]:font-semibold [&_th]:text-[14px]! [&_th]:px-2.5 [&_td]:px-2.5 [&_tbody_td]:py-1.5 [&_:is(th,td):first-child]:pl-5 [&_:is(th,td):last-child]:pr-5"
        columns={columns}
        rows={pageRows}
        rowLabel={(inv) => inv.invoiceNumber}
        empty={allInvoices.length
          ? 'No invoices match this view.'
          : 'No invoices yet — once your buyer’s finance team posts an invoice against your delivery, it appears here.'}
      />
      {shown.length > PAGE_SIZE && (
        <div className="mt-2">
          <Pagination page={current} pageCount={pageCount} total={shown.length} pageSize={PAGE_SIZE} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
