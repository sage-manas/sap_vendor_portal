'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Activity, AlertCircle, Bookmark, Building2, Calendar, Check, CheckCircle2, CircleCheck, Coins, Copy, Download, FileText, Info, MinusCircle, Search, Wallet } from 'lucide-react';
import { Popover } from '@base-ui/react/popover';
import { Button } from '@/components/ui/button';
import ErrorBoundary from '@/components/ErrorBoundary';
import TableSkeleton from '@/components/ui/TableSkeleton';
import StatusBadge from '@/components/ui/StatusBadge';
import Spinner from '@/components/ui/Spinner';
import DataTable from '@/components/ui/DataTable';
import EmptyState from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/Page';
import { Section } from '@/components/ui/Card';
import { Tabs } from '@/components/ui/controls';
import { paymentStatusVariant } from '@/lib/statusColors';
import { usePortal } from '@/lib/portal-context';
import { displayDate } from '@/lib/displayDate';
import { formatAmount } from '@/lib/money';

// dd.mm.yyyy — kept as a search key: people type dates the way their bank
// statement prints them.
const formatDate = (dateStr) => {
  if (!dateStr) return '';
  if (typeof dateStr === 'string' && dateStr.includes('T')) {
    dateStr = dateStr.split('T')[0];
  }
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}.${month}.${year}`;
};


const sum = (rows, pick) => rows.reduce((total, row) => total + (Number(pick(row)) || 0), 0);

// A row of the SAP ledger is the document it settled: the MIRO invoice, or
// the accounting document of a direct FI posting that has none. Not the
// clearing document — one payment run clears many invoices, and every row it
// clears carries the same one (seven rows of 5300000019 on 25 Dec 2026).
const sapRowDoc = (row) => row.miroDoc || row.accountingDoc || null;
const sapRowId = (row, i) => {
  const doc = sapRowDoc(row);
  // The clearing document as well: one invoice paid in two runs is two rows.
  return doc ? [row.companyCode, row.fiscalYear, doc, row.clearingDocument].join('/') : `row-${i}`;
};
// "5300000019, invoice 5105609853": the payment, then what it paid.
const sapRowLabel = (row) => [
  row.clearingDocument,
  row.miroDoc ? `invoice ${row.miroDoc}` : row.accountingDoc ? `document ${row.accountingDoc}` : null,
].filter(Boolean).join(', ') || 'payment';

// "Copied" shown on the button that was pressed, for a moment, alongside the
// toast that says what to do with it: the confirmation lands where the
// person is looking.
function useCopied(ms = 1500) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const flash = () => {
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), ms);
  };
  return [copied, flash];
}

// The copy icon, crossfading to a check while `copied`.
function CopyIcon({ copied, className = 'size-4', strokeWidth = 1.75 }) {
  return (
    <span className="copy-icon relative inline-grid place-items-center" data-copied={copied ? '' : undefined} aria-hidden="true">
      <Copy className={className} strokeWidth={strokeWidth} />
      <Check className={`${className} text-success`} strokeWidth={2.25} />
    </span>
  );
}

// "Copy Form 16A request" on a TDS row; its own component so each row keeps
// its own "Copied" moment.
function CopyRequestButton({ onCopy }) {
  const [copied, flash] = useCopied();
  return (
    <Button variant="ghost" size="sm" onClick={async () => { if (await onCopy()) flash(); }} title="Copy a Form 16A request to send to your buyer's finance team">
      <CopyIcon copied={copied} className="size-4" strokeWidth={1.5} /> Copy Form 16A request
    </Button>
  );
}

// The "i" button on a payment row: the details that are not columns (UTR and
// payment method, as SAP reported them — "—" rather than a guessed NEFT, issue
// #351), plus the row's optional actions.
function PaymentInfo({ label, utr, method, onCopy, onDownload }) {
  const [copied, flash] = useCopied();
  return (
    <Popover.Root>
      <Popover.Trigger
        className="grid size-8 cursor-pointer place-items-center rounded-full text-fg-subtle hover:bg-hover hover:text-fg"
        aria-label={`Payment details for ${label}`}
      >
        <Info className="size-4" strokeWidth={1.75} aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={6} className="z-50">
          <Popover.Popup className="rounded-lg border border-border bg-surface p-3 text-xs text-fg shadow-popover outline-none popup-motion">
            <div className="flex items-center justify-between gap-6">
              <Popover.Title className="text-[13px] font-semibold">Payment details</Popover.Title>
              {onCopy && (
                <button
                  type="button"
                  onClick={async () => { if (await onCopy()) flash(); }}
                  title={copied ? 'Copied' : 'Copy query for your buyer'}
                  aria-label="Copy query for your buyer"
                  style={{ color: '#6C2CF2', backgroundColor: '#E3EEFC' }}
                  className="grid size-7 cursor-pointer place-items-center rounded-full"
                >
                  <CopyIcon copied={copied} />
                </button>
              )}
            </div>
            <dl className="mt-2 grid grid-cols-[auto_auto] gap-x-4 gap-y-1.5">
              <dt className="text-fg-muted">UTR</dt>
              <dd className="mono text-right">{utr || '—'}</dd>
              <dt className="text-fg-muted">Method</dt>
              <dd className="text-right">{method || '—'}</dd>
            </dl>
            {onDownload && (
              <button
                type="button"
                onClick={onDownload}
                style={{ color: '#6C2CF2', backgroundColor: '#E3EEFC' }}
                className="mt-3 flex h-8 w-full cursor-pointer items-center justify-center gap-2 rounded-md px-3 font-semibold"
              >
                <FileText className="size-4" strokeWidth={1.5} aria-hidden="true" /> Download statement (PDF)
              </button>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export default function PaymentTrackingView({ state }) {
  const portal = usePortal();
  const [isLoading, setIsLoading] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsLoading(false);
    }, 800);
    return () => clearTimeout(timer);
  }, []);

  const [detailTab, setDetailTab] = useState('status'); // 'status' | 'tds'

  // Filter and Search States
  const [searchQuery, setSearchQuery] = useState('');
  const [fromDateFilter, setFromDateFilter] = useState('');
  const [toDateFilter, setToDateFilter] = useState('');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState('all');

  // TDS Certificates Filter and Search States
  const [tdsYearFilter, setTdsYearFilter] = useState('all');
  const [tdsQuarterFilter, setTdsQuarterFilter] = useState('all');

  // SAP's own payment ledger for this vendor (GET /api/payments/sap-status).
  // null while the read is still in flight; an empty array means SAP genuinely
  // has nothing. Our rows stay the ones on screen — this is the cross-check
  // column beside them, the same arrangement the invoice registry uses.
  // 'loading' | 'ready' | 'error' — a failed read is said as such rather than
  // left spinning. Falls back to the old null-means-loading reading for a
  // caller that does not pass a status.
  const sapStatus = state?.sapPaymentsStatus ?? (state?.sapPayments == null ? 'loading' : 'ready');
  const sapPayments = sapStatus === 'ready' ? (state?.sapPayments || []) : null;
  const retrySapPayments = state?.retrySapPayments;

  // A payment is "in SAP" if SAP's ledger holds a row for the same MIRO
  // document, the same clearing document, or the same UTR. Three keys rather
  // than one because which of them is populated depends on how far through the
  // F110 cycle the document is.
  const sapPaymentKeys = new Set(
    (sapPayments || []).flatMap((row) => [row.miroDoc, row.clearingDocument, row.utrReference].filter(Boolean))
  );
  const isConfirmedBySap = (payment) =>
    [payment.sapMiroDoc, payment.sapPaymentDoc, payment.utrCode].some((key) => key && sapPaymentKeys.has(key));

  // Real rows only. This used to merge in a hardcoded ₹42,570 payment with a
  // fabricated UTR "to guarantee rich dummy data is always visible for
  // testing" — fine in development, not something to show a supplier.
  const cleanPayments = state?.payments || [];

  // Every invoice this payment settled — a remittance can cover more than
  // one (an F110 run pays several invoices under one clearing document, see
  // issue #63), so `payment.items` is a list, not a single invoiceId. It
  // used to synthesise a match when none was found — inventing a SAP MIRO
  // number as "510560" + the last four digits of the payment id, plus a
  // back-computed 18% tax split. A number shaped exactly like SAP's own is
  // the worst kind of placeholder, so an unsettled item now simply has no
  // invoice and the fields render as dashes.
  //
  // The item itself is read first. It used to be resolved by searching
  // `state.invoices`, which held one page of the invoice list (issue #280):
  // a payment settling an invoice older than that page showed no invoice
  // number at all — indistinguishable here from an unsettled item. The API
  // returns `items[].invoiceNumber` and `items[].sapMiroDoc`, so the lookup
  // is only a fallback for an item that carries neither.
  const getInvoicesForPayment = (payment) => {
    if (!payment) return [];
    const items = payment.items?.length ? payment.items : [{ invoiceId: payment.invoiceId, invoiceNumber: payment.invoiceNumber, sapMiroDoc: payment.sapMiroDoc }];
    return items.map((item) => {
      if (item.invoiceNumber && item.sapMiroDoc) return item;
      const invoice = (state?.invoices || []).find(
        (i) => i.id === item.invoiceId || i.invoiceNumber === item.invoiceId || i.invoiceNumber === item.invoiceNumber,
      );
      // The item wins where it has a value; the invoice only fills a gap.
      return invoice ? { ...invoice, ...Object.fromEntries(Object.entries(item).filter(([, v]) => v != null)) } : item;
    });
  };
  // Comma-joined invoice numbers for a table cell or CSV column — the common
  // case (one invoice) reads exactly as it always did.
  const invoiceLabelFor = (payment) => getInvoicesForPayment(payment)
    .map((inv) => inv?.invoiceNumber || inv?.invoiceId)
    .filter(Boolean)
    .join(', ') || null;
  const miroDocLabelFor = (payment) => getInvoicesForPayment(payment)
    .map((inv) => inv?.sapMiroDoc)
    .filter(Boolean)
    .join(', ') || null;

  // Amounts come off the payment SAP reported. Only the gross falls back, and
  // only arithmetically — net plus the TDS actually deducted, never a guessed
  // rate applied to a number nobody supplied. Sums per remittance (issue #63):
  // one row is one Payment, and these are its totals across every invoice it
  // settled, matching what the bank shows.
  const netOf = (payment) => (payment.amount !== undefined ? payment.amount : (payment.netAmount || 0));
  const tdsOf = (payment) => Number(payment.tdsDeducted) || 0;
  const grossOf = (payment) => (payment.grossAmount !== undefined ? payment.grossAmount : netOf(payment) + tdsOf(payment));

  // TDS deducted per fiscal quarter, from the payments this portal has actually
  // recorded (GET /payments/tds-summary). This is deliberately NOT a Form 16A:
  // that is a statutory certificate the buyer issues from TRACES after filing
  // its quarterly Form 26Q return, and nothing here knows whether that was
  // filed. This screen used to render five hardcoded quarters — invented
  // amounts and reference numbers, badged "Filed & Signed" — against the
  // supplier's real PAN.
  const tdsSummary = state?.tdsSummary;
  const tdsQuarters = tdsSummary?.quarters || [];
  const tdsLoading = tdsSummary === null || tdsSummary === undefined;

  // Offered from the data rather than hardcoded, so the filter cannot list a
  // year the supplier has no deductions in.
  const tdsYears = [...new Set(tdsQuarters.map((row) => row.fiscalYearLabel))];

  const filteredTds = tdsQuarters.filter(row => {
    const matchesYear = tdsYearFilter === 'all' || row.fiscalYearLabel === tdsYearFilter;
    const matchesQuarter = tdsQuarterFilter === 'all' || row.quarter === tdsQuarterFilter;
    return matchesYear && matchesQuarter;
  });

  // Filter payments based on query, date range, and method
  // The methods these payments actually carry — SAP's own descriptions
  // ("Cheque", "Bank Transfer"), not a fixed NEFT/RTGS list (issue #351).
  const paymentMethods = [...new Set(cleanPayments.map((payment) => payment.paymentMethod).filter(Boolean))].sort();

  const filteredPayments = cleanPayments.filter(payment => {
    const invoiceNo = (invoiceLabelFor(payment) || '').toLowerCase();
    const sapDoc = (miroDocLabelFor(payment) || '').toLowerCase();
    const utr = (payment.utrCode || '').toLowerCase();
    const query = searchQuery.toLowerCase();
    // Both the dd.mm.yyyy form and the date as displayed.
    const dates = `${formatDate(payment.paymentDate)} ${displayDate(payment.paymentDate)}`.toLowerCase();

    // 1. Search Query filter (matches invoice number, sap doc no, UTR, or date)
    const matchesSearch = invoiceNo.includes(query) ||
                          sapDoc.includes(query) ||
                          utr.includes(query) ||
                          dates.includes(query);

    // 2. Date range filter (clearing date within [fromDateFilter, toDateFilter])
    let matchesDate = true;
    if (payment.paymentDate) {
      try {
        const d = new Date(payment.paymentDate);
        if (!isNaN(d.getTime())) {
          const y = d.getFullYear();
          const m = String(d.getMonth() + 1).padStart(2, '0');
          const dayVal = String(d.getDate()).padStart(2, '0');
          const clearingDateStr = `${y}-${m}-${dayVal}`; // "YYYY-MM-DD"

          if (fromDateFilter && clearingDateStr < fromDateFilter) {
            matchesDate = false;
          }
          if (toDateFilter && clearingDateStr > toDateFilter) {
            matchesDate = false;
          }
        }
      } catch (_) {}
    } else {
      if (fromDateFilter || toDateFilter) {
        matchesDate = false;
      }
    }

    // 3. Payment Method filter
    let matchesMethod = true;
    if (paymentMethodFilter !== 'all') {
      matchesMethod = payment.paymentMethod === paymentMethodFilter;
    }

    return matchesSearch && matchesDate && matchesMethod;
  });

  const handleDownloadStatement = async () => {
    try {
      const headers = {};
      const token = localStorage.getItem('jwt_token');
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
      const response = await fetch(`${baseUrl}/reports/statement`, { headers });
      if (!response.ok) throw new Error('Failed to download statement');
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `statement-Q1-2026.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      alert(err.message || 'Failed to download statement PDF');
    }
  };

  // No dedicated backend CSV export endpoint exists, so build one client-side from the
  // already-filtered ledger rows (keeps the export consistent with what's on screen).
  const handleExportLedger = () => {
    const headers = ['Invoice Number', 'Buyer Reference', 'Payment Date', 'Gross Amount', 'TDS Deducted', 'Net Disbursed', 'UTR Reference', 'Method'];
    const rows = filteredPayments.map(payment => [
      invoiceLabelFor(payment) || '',
      miroDocLabelFor(payment) || '',
      formatDate(payment.paymentDate),
      grossOf(payment),
      tdsOf(payment),
      netOf(payment),
      payment.utrCode || '',
      payment.paymentMethod || ''
    ]);

    const csvContent = [headers, ...rows]
      .map(row => row.map(val => `"${String(val).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `payment-ledger-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  };

  // These two used to promise the supplier a buyer officer would respond
  // (issue #109) and later route through supplier messaging, which was
  // confirmed out of scope and removed entirely (issue #168). This does the
  // part the portal can honestly do: assemble the reference the supplier
  // needs to quote and put it on the clipboard. Routing it is the supplier's
  // own email or phone call, and the copy says so instead of promising a
  // reply.
  const copyForBuyer = async (text, what) => {
    try {
      await navigator.clipboard.writeText(text);
      portal.addToast('success', `${what} copied. The portal cannot message your buyer — send this to their accounts team.`);
      return true;
    } catch (err) {
      // Clipboard is unavailable over plain HTTP and in some browsers. Showing
      // the reference is still better than silently doing nothing.
      portal.addToast('info', `${what}: ${text}`);
      return false;
    }
  };

  const handleRaiseInquiry = (payment) =>
    copyForBuyer(
      `Query regarding settlement UTR ${payment.utrCode || payment.id}, invoice ${invoiceLabelFor(payment) || 'N/A'}. Please review and advise.`,
      'Query reference',
    );

  // Form 16A is issued by the buyer from TRACES after filing its quarterly
  // return — the portal cannot generate one, and the registry below is a
  // deduction ledger rather than a filing record.
  const handleRequestForm16A = (row) =>
    copyForBuyer(
      `Form 16A request — ${row.quarterLabel}, FY ${row.fiscalYearLabel}`
      + `${row.deducteePan ? `, PAN ${row.deducteePan}` : ''}`
      + `, TDS deducted ₹${Number(row.taxWithheld).toLocaleString('en-IN')} across ${row.paymentCount} payment(s).`,
      'Certificate request',
    );

  const confirmedCell = (payment) => (sapStatus === 'error' ? (
    <span className="text-fg-muted" title="Could not reach your buyer’s payment records to check this payment. Nothing about the payment has changed.">Could not check</span>
  ) : sapPayments == null ? (
    <Spinner size={14} label="Checking your buyer's records" />
  ) : isConfirmedBySap(payment) ? (
    <span className="inline-flex items-center gap-1.5 font-semibold text-success" title="Your buyer’s payment records confirm this payment">
      <CheckCircle2 className="size-4" strokeWidth={1.5} aria-hidden="true" /> Confirmed
    </span>
  ) : (
    <span className="text-fg-muted" title="Not yet in your buyer’s payment records">Not confirmed yet</span>
  ));

  const paymentColumns = [
    { key: 'invoice', header: 'Invoice', icon: FileText, primary: true, render: (p) => <span className="mono text-fg" style={{ fontWeight: 700 }}>{invoiceLabelFor(p) || '—'}</span> },
    { key: 'buyerRef', header: 'Buyer’s reference', icon: Bookmark, render: (p) => <span className="mono text-fg" style={{ fontWeight: 700 }}>{miroDocLabelFor(p) || '—'}</span> },
    { key: 'date', header: 'Paid on', icon: Calendar, render: (p) => displayDate(p.paymentDate) },
    { key: 'gross', header: 'Gross (₹)', icon: Coins, render: (p) => <span className="mono">{formatAmount(grossOf(p))}</span> },
    { key: 'tds', header: 'TDS (₹)', icon: MinusCircle, render: (p) => <span className="mono text-fg-muted">{formatAmount(tdsOf(p))}</span> },
    { key: 'net', header: 'Net paid (₹)', icon: Wallet, render: (p) => <span className="mono font-bold text-fg">{formatAmount(netOf(p))}</span> },
    { key: 'status', header: 'Status', icon: Activity, render: () => <StatusBadge label="Cleared" variant={paymentStatusVariant('Cleared')} /> },
    { key: 'confirmed', header: 'Confirmed', icon: CircleCheck, render: confirmedCell },
  ];

  const sapColumns = [
    {
      key: 'miroDoc',
      header: 'Invoice reference',
      icon: FileText,
      primary: true,
      render: (row) => (
        <span className="mono text-fg" style={{ fontWeight: 700 }}>
          {/* The MIRO document when SAP pairs one; a direct FI posting has
              none, so its accounting document is the only reference. */}
          {row.miroDoc || row.accountingDoc || '—'}
          {row.fiscalYear && <span className="font-normal text-fg-subtle"> / {row.fiscalYear}</span>}
        </span>
      ),
    },
    { key: 'clearingDocument', header: 'Payment reference', icon: Bookmark, render: (row) => <span className="mono" style={{ fontWeight: 700 }}>{row.clearingDocument || '—'}</span> },
    { key: 'clearingDate', header: 'Paid on', icon: Calendar, render: (row) => displayDate(row.clearingDate) },
    { key: 'gross', header: 'Gross (₹)', icon: Coins, render: (row) => <span className="mono">{formatAmount(row.grossAmount)}</span> },
    { key: 'tds', header: 'TDS (₹)', icon: MinusCircle, render: (row) => <span className="mono text-fg-muted">{formatAmount(row.tdsDeducted)}</span> },
    { key: 'net', header: 'Net paid (₹)', icon: Wallet, render: (row) => <span className="mono font-bold text-fg">{formatAmount(row.netDisbursed)}</span> },
    { key: 'status', header: 'Status', icon: Activity, render: (row) => <StatusBadge label={row.status || 'CLEARED'} variant={paymentStatusVariant('Cleared')} /> },
  ];

  const tdsColumns = [
    { key: 'fiscalYearLabel', header: 'Fiscal year', primary: true },
    { key: 'quarterLabel', header: 'Quarter' },
    // Section and TAN come from SAP's remittance advice. They are null until
    // it supplies them — shown as a dash rather than a plausible placeholder.
    { key: 'section', header: 'Section', render: (row) => <span className="mono">{row.section || '—'}</span> },
    { key: 'deductorTan', header: 'Deductor TAN', render: (row) => <span className="mono">{row.deductorTan || '—'}</span> },
    { key: 'deducteePan', header: 'Deductee PAN', render: (row) => <span className="mono">{row.deducteePan || '—'}</span> },
    { key: 'taxWithheld', header: 'Tax withheld (₹)', align: 'right', render: (row) => <span className="mono">{formatAmount(row.taxWithheld)}</span> },
    { key: 'paymentCount', header: 'Payments', align: 'right', render: (row) => <span className="mono">{row.paymentCount}</span> },
  ];

  if (isLoading) {
    return (
      <ErrorBoundary>
        <div className="card">
          <TableSkeleton rows={6} cols={5} />
        </div>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div className="grow-page pb-16 lg:pb-0">
        <PageHeader
          title="Payments"
          icon={Coins}
          description="Which invoices have been paid, when the money was sent, and how much TDS was deducted."
          primary={detailTab === 'status' ? (
            <Button variant="secondary" onClick={handleExportLedger}>
              <Download strokeWidth={1.5} /> Export CSV
            </Button>
          ) : null}
        />

        <Tabs
          aria-label="Payments views"
          value={detailTab}
          onValueChange={setDetailTab}
          items={[
            { value: 'status', label: 'Payments', count: cleanPayments.length },
            { value: 'tds', label: 'TDS deductions', count: tdsLoading ? undefined : tdsQuarters.length },
          ]}
        />

        {detailTab === 'status' && (
          <div className="pt-4 lg:flex lg:flex-1 lg:flex-col">
            {cleanPayments.length > 0 && (
            <div className="toolbar mb-3 flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-60 flex-[3_1_280px]">
                <Search className="toolbar-icon" strokeWidth={1.5} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search payments"
                  placeholder="Invoice, reference, UTR or date"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              {/* The label sits inside the pill, as the design has it. */}
              <label className="relative flex-[1_1_170px]">
                <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-sm text-fg-muted">From</span>
                <input type="date" value={fromDateFilter} onChange={(e) => setFromDateFilter(e.target.value)} className="w-full pl-14!" />
              </label>
              <label className="relative flex-[1_1_170px]">
                <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-sm text-fg-muted">To</span>
                <input type="date" value={toDateFilter} onChange={(e) => setToDateFilter(e.target.value)} className="w-full pl-11!" />
              </label>
              {(fromDateFilter || toDateFilter) && (
                <Button variant="ghost" size="sm" onClick={() => { setFromDateFilter(''); setToDateFilter(''); }}>Clear dates</Button>
              )}
              <select
                aria-label="Payment method"
                value={paymentMethodFilter}
                onChange={(e) => setPaymentMethodFilter(e.target.value)}
                className="w-44!"
              >
                <option value="all">All methods</option>
                {paymentMethods.map((method) => <option key={method} value={method}>{method}</option>)}
              </select>
            </div>
            )}

            <DataTable
              caption="Payments"
              className="keep-table-size [&_th]:font-semibold [&_th]:text-[12px]! [&_th]:px-2.5 [&_td]:px-1 [&_:is(th,td):first-child]:pl-5"
              columns={paymentColumns}
              rows={filteredPayments}
              getRowId={(p, i) => p.id || i}
              rowLabel={(p) => invoiceLabelFor(p) || p.utrCode || 'payment'}
              maxHeight="520px"
              empty={cleanPayments.length ? (
                <EmptyState
                  icon={Search}
                  title="No payments match these filters."
                  action={<Button variant="secondary" size="sm" onClick={() => { setSearchQuery(''); setFromDateFilter(''); setToDateFilter(''); setPaymentMethodFilter('all'); }}>Show all payments</Button>}
                />
              ) : (
                <EmptyState icon={Coins} title="No payments yet" description="They appear here once your buyer clears an invoice, with the bank reference and any TDS deducted." />
              )}
              rowInfo={(p) => (
                <PaymentInfo
                  label={invoiceLabelFor(p) || p.utrCode || 'payment'}
                  utr={p.utrCode}
                  method={p.paymentMethod}
                  onCopy={() => handleRaiseInquiry(p)}
                  onDownload={handleDownloadStatement}
                />
              )}
              totalsStyle={{ color: "var(--accent-text)", backgroundColor: "var(--info-tint)", height: 48, fontWeight: 700, fontSize: "0.9rem" }} totals={filteredPayments.length > 1 ? {
                label: `${filteredPayments.length} payments`,
                gross: <span className="mono">{formatAmount(sum(filteredPayments, grossOf))}</span>,
                tds: <span className="mono">{formatAmount(sum(filteredPayments, tdsOf))}</span>,
                net: <span className="mono">{formatAmount(sum(filteredPayments, netOf))}</span>,
              } : undefined}
            />

            {/* SAP'S OWN PAYMENT LEDGER — what the ERP says, unfiltered.
                Kept as a separate block rather than merged into the table
                above, because a row here that has no counterpart above is
                itself the useful signal: SAP paid something the portal has
                no record of. */}
            <Section
              className="mt-6 lg:flex lg:flex-1 lg:flex-col"
              icon={Building2}
              title="Payments recorded by your buyer"
              description={`Read straight from your buyer’s records for your company, exactly as reported${sapPayments == null ? '' : ` · ${sapPayments.length} payment${sapPayments.length === 1 ? '' : 's'}`}.`}
            >
              <DataTable
                grow
                caption="Payments recorded by your buyer"
                className="keep-table-size [&_th]:font-semibold [&_th]:text-[14px]! [&_th]:px-2.5 [&_td]:px-2.5 [&_:is(th,td):first-child]:pl-5"
                columns={sapColumns}
                rows={sapPayments || []}
                loading={sapStatus === 'loading'}
                getRowId={sapRowId}
                rowLabel={sapRowLabel}
                maxHeight="420px"
                rowInfo={(row) => (
                  <PaymentInfo
                    label={sapRowLabel(row)}
                    utr={row.utrReference}
                    method={row.paymentMethod}
                  />
                )}
                empty={sapStatus === 'error' ? (
                  <EmptyState
                    compact
                    icon={AlertCircle}
                    title="Couldn’t reach your buyer’s payment records."
                    description="This is not the same as no payments. Your payments above are unaffected; try again in a moment."
                    action={retrySapPayments ? <Button variant="secondary" size="sm" onClick={retrySapPayments}>Try again</Button> : undefined}
                  />
                ) : (
                  <EmptyState compact icon={Building2} title="Your buyer hasn’t recorded any completed payments to your company yet." />
                )}
              />
            </Section>
          </div>
        )}

        {detailTab === 'tds' && (
          <div className="pt-4 lg:flex lg:flex-1 lg:flex-col">
            {tdsQuarters.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2">
              <select aria-label="Fiscal year" value={tdsYearFilter} onChange={(e) => setTdsYearFilter(e.target.value)} className="w-40!">
                <option value="all">All years</option>
                {tdsYears.map((year) => <option key={year} value={year}>{year}</option>)}
              </select>
              <select aria-label="Quarter" value={tdsQuarterFilter} onChange={(e) => setTdsQuarterFilter(e.target.value)} className="w-44!">
                <option value="all">All quarters</option>
                <option value="Q1">Q1 (Apr–Jun)</option>
                <option value="Q2">Q2 (Jul–Sep)</option>
                <option value="Q3">Q3 (Oct–Dec)</option>
                <option value="Q4">Q4 (Jan–Mar)</option>
              </select>
            </div>
            )}
            <DataTable
              grow
              caption="TDS deducted by quarter"
              className="keep-table-size [&_th]:font-semibold [&_th]:text-[14px]! [&_th]:px-2.5 [&_td]:px-2.5 [&_:is(th,td):first-child]:pl-5"
              columns={tdsColumns}
              rows={filteredTds}
              loading={tdsLoading}
              rowLabel={(row) => `${row.quarterLabel} ${row.fiscalYearLabel}`}
              maxHeight="520px"
              empty={tdsQuarters.length ? (
                <EmptyState
                  icon={Search}
                  title="No TDS in the period you chose."
                  action={<Button variant="secondary" size="sm" onClick={() => { setTdsYearFilter('all'); setTdsQuarterFilter('all'); }}>Show all periods</Button>}
                />
              ) : (
                <EmptyState icon={MinusCircle} title="No TDS deducted yet" description="Tax withheld appears here once a payment with a TDS deduction is recorded against your account." />
              )}
              inlineActions={(row) => (
                <CopyRequestButton onCopy={() => handleRequestForm16A(row)} />
              )}
            />
            <p className="mt-3 max-w-[72ch] text-xs text-fg-subtle">
              A deduction ledger from the payments this portal has recorded — not a Form 16A. Your buyer issues the certificate from TRACES after filing its quarterly return.
            </p>
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
}
