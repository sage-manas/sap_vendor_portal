import React, { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, ClipboardList, Download, Info, Loader2, PenLine, Search, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import SkeletonLoader from '@/components/shared/SkeletonLoader';
import ErrorBoundary from '@/components/ErrorBoundary';
import StatusBadge from '@/components/ui/StatusBadge';
import EmptyState from '@/components/ui/EmptyState';
import Modal from '@/components/ui/Modal';
import DataTable from '@/components/ui/DataTable';
import { PageHeader } from '@/components/ui/Page';
import { Avatar, DropdownMenu, Tabs } from '@/components/ui/controls';
import FieldCard from '@/components/ui/FieldCard';
import { displayDate } from '@/lib/displayDate';
import { rfqStatusVariant } from '@/lib/statusColors';
import { rfqNumber, poNumberById } from '@/lib/docNumbers';
import { rfqService } from '../services/rfqService';

// The supplier's RFQ screen: one list of requests and the selected one beside
// it, quoted where it is read. There used to be a separate "Submit quotation"
// tab that made the supplier pick the same request a second time from a
// dropdown, and a "My documents" tab (SAP's ME43/ME48 reads plus a manual
// "Update price" push). Submitting a quotation already pushes its prices to
// SAP's quotation record (submitBid in rfq.controller.js), so the manual
// push had nothing left to do here.

// Dates read the same as everywhere else in the app, in the reader's own local
// time (issue #289 — this screen once carried its own formatter that reported
// the UTC calendar day).
const formatDate = (value) => (value ? displayDate(value) : '—');

// RFQ.deadlineDate and a bid's validityDate are dates, stored as UTC midnight
// (schema.prisma). Read as the date they are, not as a moment converted into
// the reader's zone — west of Greenwich that would be the day before.
const dateOnly = (value) => (value ? String(value).slice(0, 10) : '');
const formatDateOnly = (value) => (value ? displayDate(dateOnly(value)) : '—');

const todayKey = (ms) => {
  const now = new Date(ms);
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const addDaysKey = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const dayNumber = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 864e5;
};

const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const GST_OPTIONS = [
  { value: '18%', label: '18% - G1' },
  { value: '12%', label: '12% - G2' },
  { value: '5%', label: '5% - G3' },
  { value: '28%', label: '28% - G4' },
  { value: 'Exempt', label: 'Exempt - G0' },
];
const INCOTERMS = [
  { value: 'EXW', label: 'EXW - Ex Works' },
  { value: 'FOB', label: 'FOB - Free on Board' },
  { value: 'CIF', label: 'CIF - Cost, Insurance & Freight' },
  { value: 'FOR', label: 'FOR - Free on Rail' },
  { value: 'DDP', label: 'DDP - Delivered Duty Paid' },
];
const incotermsLabel = (code) => INCOTERMS.find((o) => o.value === code)?.label || code;

// Drafts are kept per RFQ. The previous single-draft key held one form with
// its own rfqId; it is moved across once and removed.
const DRAFTS_KEY = 'sap_vendor_portal_quote_drafts';
const LEGACY_DRAFT_KEY = 'sap_vendor_portal_quote_draft';

const readDrafts = () => {
  if (typeof window === 'undefined') return {};
  try {
    const drafts = JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}') || {};
    const legacy = JSON.parse(localStorage.getItem(LEGACY_DRAFT_KEY) || 'null');
    if (legacy?.quoteForm?.rfqId && !drafts[legacy.quoteForm.rfqId]) {
      const { rfqId, ...form } = legacy.quoteForm;
      delete form.quoteDate;
      drafts[rfqId] = form;
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    }
    localStorage.removeItem(LEGACY_DRAFT_KEY);
    return drafts;
  } catch {
    return {};
  }
};
const writeDrafts = (drafts) => {
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    return true;
  } catch {
    return false;
  }
};

// The form for one RFQ: blank for a first quotation, the submitted one's own
// numbers for a revision.
const baseForm = (rfq, bid) => ({
  unitPrices: Object.fromEntries((rfq.items || []).map((item) => [
    item.line,
    bid?.unitPrices?.[item.line] != null ? String(bid.unitPrices[item.line]) : '',
  ])),
  quoteRef: bid?.quoteRef || '',
  validityDate: bid?.validityDate ? dateOnly(bid.validityDate) : addDaysKey(30),
  deliveryLeadTime: bid?.deliveryLeadTimeDays != null ? String(bid.deliveryLeadTimeDays) : '7',
  incoterms: bid?.incoterms || 'EXW',
  freight: bid?.freight != null ? String(bid.freight) : '0',
  gstRate: bid?.gstRate || '18%',
  discount: bid?.discountPct != null ? String(bid.discountPct) : '0',
});

// Subtotal → discount → freight → GST on the net, as the supplier would
// invoice it. Informational: the buyer's comparison (getEvaluationMatrix)
// ranks on line prices plus freight, and SAP receives the line prices.
const quoteTotals = (items, prices, { discount, freight, gstRate }) => {
  const subtotal = (items || []).reduce((sum, item) => sum + Number(item.quantity || 0) * (Number(prices?.[item.line]) || 0), 0);
  const discountPct = Number(discount) || 0;
  const discountAmount = (subtotal * discountPct) / 100;
  const freightAmount = Number(freight) || 0;
  const gstPct = parseFloat(gstRate) || 0;
  const net = subtotal - discountAmount + freightAmount;
  const gstAmount = (net * gstPct) / 100;
  return { subtotal, discountPct, discountAmount, freightAmount, gstPct, gstAmount, total: net + gstAmount };
};

function QuoteSummary({ rfq, totals }) {
  const units = new Set((rfq.items || []).map((i) => i.uom));
  const row = (label, value, prefix = '') => (
    <div className="flex justify-between gap-3 py-1 text-sm">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="mono text-fg">{prefix}₹{money(value)}</dd>
    </div>
  );
  return (
    <dl aria-label="Quotation summary">
      {row(rfq.items.length === 1 && units.size === 1
        ? `Subtotal (${rfq.items[0].quantity.toLocaleString()} ${rfq.items[0].uom})`
        : `Subtotal (${rfq.items.length} line${rfq.items.length === 1 ? '' : 's'})`, totals.subtotal)}
      {totals.discountAmount > 0 && row(`Discount (${totals.discountPct}%)`, totals.discountAmount, '− ')}
      {totals.freightAmount > 0 && row('Freight / packing', totals.freightAmount)}
      {row(`GST (${totals.gstPct}%)`, totals.gstAmount)}
      <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-border pt-3">
        <dt className="text-sm font-semibold text-fg">Total</dt>
        <dd className="mono text-xl font-semibold text-fg">₹{money(totals.total)}</dd>
      </div>
    </dl>
  );
}

// The design's progress track: numbered nodes, a tick once done, the current
// step ringed. Each step says only what this supplier actually knows
// (issue #287) — a sealed tender hands them their own bid and nothing else.
function ProgressSteps({ steps }) {
  return (
    <ol className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 xl:gap-0">
      {steps.map((step, i) => (
        <li
          key={step.label}
          aria-current={step.active ? 'step' : undefined}
          className="relative min-w-0 pr-3"
        >
          {/* From just past this node to just short of the next (the design's
              left-aligned track). */}
          {i < steps.length - 1 && (
            <span
              aria-hidden="true"
              className={`absolute top-3.5 left-10 right-2 hidden h-0.5 rounded-full xl:block ${step.done ? 'bg-success' : 'bg-border-strong'}`}
            />
          )}
          {/* The design's palette: green once done, the accent ringed in an
              18% halo for the current step, a quiet outline for what is to come. */}
          <span
            aria-hidden="true"
            className={`relative z-10 mb-2.5 grid size-7 place-items-center rounded-full border-2 text-xs font-semibold ${
              step.done
                ? 'border-success bg-success text-white'
                : step.active
                  ? 'border-accent-solid bg-surface text-accent-text shadow-[0_0_0_4px_color-mix(in_srgb,var(--accent-solid)_18%,transparent)]'
                  : 'border-border-strong bg-surface text-fg-muted'}`}
          >
            {step.done ? <Check className="size-4" strokeWidth={3} /> : i + 1}
          </span>
          <span className={`block text-sm font-semibold ${step.done || step.active ? 'text-fg' : 'text-fg-muted'}`}>{step.label}</span>
          <span className={`mt-0.5 block text-sm ${step.done || step.active ? 'text-fg' : 'text-fg-muted'}`}>{step.value}</span>
          <span className="mt-0.5 block text-xs text-fg-muted">{step.note}</span>
        </li>
      ))}
    </ol>
  );
}

export default function RfqView({ state, selectedRfqId, setSelectedRfqId, handleBidSubmit, addToast }) {
  const vendorId = state.profile.vendorId;
  // The sealed-tender rule (rfqIncludeFor in rfq.controller.js) already scopes
  // a supplier's GET /rfqs to their own bid; the lookup is still explicit,
  // since a staff-shaped payload of the same RFQ carries every vendor's bid.
  const ownBidFor = (rfq) => rfq?.bids?.find((b) => b.vendorId === vendorId);

  // "Now" for deadlines and countdowns, read once per visit to the page
  // rather than on every render. The server's own deadline check still
  // decides; this only decides what the screen offers.
  const [now] = useState(() => Date.now());

  // The same two refusals submitBid makes: status, then deadline. A null
  // deadline (an RFQ SAP raised directly) means no cutoff, not a passed one.
  const deadlinePassed = (rfq) => !!rfq.deadlineDate && now > new Date(rfq.deadlineDate).getTime();
  const isBiddable = (rfq) => rfq.status === 'Bidding Open' && !deadlinePassed(rfq);

  const rfqs = state.rfqs || [];
  const toQuote = rfqs.filter((r) => !ownBidFor(r) && isBiddable(r));
  const quoted = rfqs.filter((r) => ownBidFor(r));

  // All · To quote · Quoted, as the design has them. "All" first: sorted
  // with requests still to quote at the top, it opens on the most urgent one.
  const [scope, setScope] = useState('all');
  const [listSearch, setListSearch] = useState('');

  const [forms, setForms] = useState({});
  const [errors, setErrors] = useState({});
  const [revisingId, setRevisingId] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [exportingFormat, setExportingFormat] = useState(null);
  const detailRef = useRef(null);

  // Saved drafts, after mount: localStorage is absent during the server
  // render, so this cannot be the initial state without a hydration mismatch.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setForms(readDrafts());
  }, []);

  if (!state.rfqsLoaded) {
    return (
      <ErrorBoundary>
        <div className="card space-y-4 p-4">
          <SkeletonLoader type="table" rows={6} cols={4} />
        </div>
      </ErrorBoundary>
    );
  }

  // ---- list --------------------------------------------------------------
  const deadlineDays = (rfq) => (rfq.deadlineDate ? dayNumber(dateOnly(rfq.deadlineDate)) - dayNumber(todayKey(now)) : null);
  const dueText = (rfq) => {
    if (!rfq.deadlineDate) return 'No deadline';
    if (deadlinePassed(rfq)) return 'Closed';
    const days = deadlineDays(rfq);
    if (days <= 0) return 'Due today';
    return `Due in ${days} day${days === 1 ? '' : 's'}`;
  };
  const awardedToMeFor = (rfq) => rfq.status === 'Awarded' && !!rfq.awardedVendorId && rfq.awardedVendorId === vendorId;

  // One tag per request, in the list and the detail header alike.
  const rfqTag = (rfq) => {
    if (awardedToMeFor(rfq)) return { label: 'Awarded to you', tone: 'done' };
    if (rfq.status === 'Awarded') return { label: 'Closed', tone: 'ended' };
    if (rfq.status !== 'Bidding Open') return { label: rfq.status, variant: rfqStatusVariant(rfq.status) };
    if (ownBidFor(rfq)) return { label: 'Quoted', tone: 'done' };
    if (!rfq.deadlineDate) return { label: 'No deadline', tone: 'neutral' };
    if (deadlinePassed(rfq)) return { label: 'Closed', tone: 'ended' };
    const days = deadlineDays(rfq);
    return { label: dueText(rfq), tone: days <= 3 ? 'danger' : days <= 7 ? 'warn' : 'progress' };
  };
  const tagFor = (rfq, className = '') => {
    const t = rfqTag(rfq);
    return <StatusBadge label={t.label} tone={t.tone} variant={t.variant} className={className} />;
  };

  const scoped = scope === 'open' ? toQuote : scope === 'quoted' ? quoted : rfqs;
  const q = listSearch.trim().toLowerCase();
  const matchesSearch = (r) => !q
    || [rfqNumber(r), r.id, r.description].some((v) => String(v || '').toLowerCase().includes(q));
  // Requests still to quote first, then the soonest deadline; no deadline last.
  const sortKey = (r) => (r.deadlineDate ? new Date(r.deadlineDate).getTime() : Number.MAX_SAFE_INTEGER);
  const listed = scoped.filter(matchesSearch).sort((a, b) => {
    const aOpen = !ownBidFor(a) && isBiddable(a);
    const bOpen = !ownBidFor(b) && isBiddable(b);
    if (aOpen !== bOpen) return aOpen ? -1 : 1;
    return sortKey(a) - sortKey(b);
  });

  // The selected request stays shown even once it leaves the current list —
  // quoting one under "To quote" moves it to "Quoted", and the supplier should
  // see what they just sent rather than be moved to another request.
  const activeRfq = rfqs.find((r) => r.id === selectedRfqId) || listed[0] || null;

  const changeScope = (next) => {
    setScope(next);
    setListSearch('');
    setSelectedRfqId(null);
    setRevisingId(null);
    setErrors({});
  };
  const selectRfq = (id) => {
    setSelectedRfqId(id);
    setRevisingId(null);
    setErrors({});
    // Bring the detail's top into view: always on a narrow screen, where it
    // sits below the list, and on a wide one when the page has been scrolled
    // past it — otherwise the newly chosen RFQ opens mid-way down.
    const detail = detailRef.current;
    if (detail && typeof window !== 'undefined') {
      const scroller = detail.closest('main');
      const scrolledPast = scroller && detail.getBoundingClientRect().top < scroller.getBoundingClientRect().top;
      if (window.innerWidth < 1024 || scrolledPast) {
        detail.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }
    }
  };

  // ---- detail ------------------------------------------------------------
  const ownBid = ownBidFor(activeRfq);
  const biddable = activeRfq ? isBiddable(activeRfq) : false;
  const editing = !!activeRfq && biddable && (!ownBid || revisingId === activeRfq.id);
  const form = activeRfq ? (forms[activeRfq.id] || baseForm(activeRfq, ownBid)) : null;

  const awardedToMe = activeRfq ? awardedToMeFor(activeRfq) : false;
  const isAwarded = activeRfq?.status === 'Awarded';
  // An award is a decision, not an order: the PO exists only once awardBid
  // has created and linked one (issue #287).
  const hasLinkedPo = awardedToMe && !!activeRfq.convertedPoId;

  const updateForm = (patch) => {
    setForms((prev) => ({ ...prev, [activeRfq.id]: { ...(prev[activeRfq.id] || baseForm(activeRfq, ownBid)), ...patch } }));
  };
  const clearError = (key, line) => {
    setErrors((prev) => {
      if (line != null) {
        const unitPrices = { ...(prev.unitPrices || {}) };
        delete unitPrices[line];
        return { ...prev, unitPrices: Object.keys(unitPrices).length ? unitPrices : undefined };
      }
      return { ...prev, [key]: undefined };
    });
  };

  const validate = () => {
    const e = {};
    const priceErrors = {};
    activeRfq.items.forEach((item) => {
      if (!(Number(form.unitPrices[item.line]) > 0)) priceErrors[item.line] = 'Enter a price above 0';
    });
    if (Object.keys(priceErrors).length) e.unitPrices = priceErrors;
    if (!form.validityDate) e.validityDate = 'Choose the date this quotation is valid until';
    else if (form.validityDate < todayKey(now)) e.validityDate = 'Choose today or a later date';
    const lead = Number(form.deliveryLeadTime);
    if (!form.deliveryLeadTime || !Number.isInteger(lead) || lead <= 0) e.deliveryLeadTime = 'Enter a whole number of days, 1 or more';
    if (form.freight !== '' && !(Number(form.freight) >= 0)) e.freight = 'Enter 0 or more';
    const disc = Number(form.discount);
    if (form.discount !== '' && !(disc >= 0 && disc <= 100)) e.discount = 'Enter a percentage from 0 to 100';
    return e;
  };

  const startSubmit = () => {
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) {
      addToast('error', e.unitPrices ? 'Enter a unit price for every line to continue.' : 'Fill the highlighted fields to continue.');
      requestAnimationFrame(() => {
        const first = detailRef.current?.querySelector('[aria-invalid="true"]');
        first?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        first?.focus?.();
      });
      return;
    }
    setConfirmOpen(true);
  };

  const confirmSubmit = async () => {
    const rfq = activeRfq;
    setSubmitting(true);
    const result = await handleBidSubmit(rfq.id, {
      // Every line, priced — submitBid refuses a bid that leaves one out.
      unitPrices: Object.fromEntries(rfq.items.map((item) => [item.line, Number(form.unitPrices[item.line])])),
      deliveryLeadTimeDays: Number(form.deliveryLeadTime),
      gstRate: form.gstRate,
      validityDate: form.validityDate,
      freight: Number(form.freight) || 0,
      quoteRef: form.quoteRef.trim(),
      discountPct: form.discount === '' ? undefined : Number(form.discount),
      incoterms: form.incoterms,
    });
    setSubmitting(false);
    setConfirmOpen(false);
    // A refusal keeps the form exactly as typed: a retry, not a re-key.
    if (!result?.success) return;

    setForms((prev) => {
      const rest = { ...prev };
      delete rest[rfq.id];
      writeDrafts(rest);
      return rest;
    });
    setRevisingId(null);
    setErrors({});
    setSelectedRfqId(rfq.id);
  };

  const saveDraft = () => {
    const drafts = { ...readDrafts(), [activeRfq.id]: form };
    if (writeDrafts(drafts)) addToast('success', 'Draft saved. It will be here when you come back to this RFQ.');
    else addToast('error', 'Could not save the draft in this browser.');
  };

  const startRevision = () => {
    setForms((prev) => ({ ...prev, [activeRfq.id]: baseForm(activeRfq, ownBid) }));
    setRevisingId(activeRfq.id);
    setErrors({});
  };
  const cancelRevision = () => {
    setForms((prev) => {
      const rest = { ...prev };
      delete rest[activeRfq.id];
      return rest;
    });
    setRevisingId(null);
    setErrors({});
  };

  const handleExportPo = async (rfqId, format) => {
    setExportingFormat(format);
    try {
      await rfqService.downloadPoExport(rfqId, format);
    } catch (err) {
      addToast('error', err.message || 'Failed to export purchase order.');
    } finally {
      setExportingFormat(null);
    }
  };

  const progressSteps = activeRfq ? [
    { label: 'Request published', value: 'Published', note: formatDate(activeRfq.createdDate), done: true },
    {
      label: 'Your quotation',
      value: ownBid ? 'Submitted' : 'Not submitted',
      note: ownBid
        ? `Submitted ${formatDate(ownBid.submittedAt)}`
        : `Deadline: ${activeRfq.deadlineDate ? formatDateOnly(activeRfq.deadlineDate) : 'No deadline set by buyer'}`,
      done: !!ownBid,
      active: !ownBid && !isAwarded,
    },
    {
      label: 'Buyer evaluation',
      value: isAwarded ? 'Closed' : 'In progress',
      note: isAwarded ? 'Your buyer has decided this request' : 'Your buyer is reviewing the quotations',
      done: isAwarded,
      active: !isAwarded && !!ownBid,
    },
    {
      label: 'Outcome',
      value: awardedToMe ? 'Awarded to you' : isAwarded ? 'Your quotation was not accepted' : 'Pending',
      // A linked purchase order is the only thing that makes "Order raised"
      // true; an award on its own does not.
      note: awardedToMe
        ? (hasLinkedPo ? `Order raised: ${poNumberById(activeRfq.convertedPoId, state.pos)}` : 'Order pending')
        : isAwarded
          ? (ownBid ? 'This request is now closed' : 'You did not quote on this request')
          : 'Awaiting your buyer’s decision',
      done: isAwarded,
    },
  ] : [];

  // ---- item table ----------------------------------------------------------
  const itemColumns = (mode) => {
    const prices = mode === 'edit' ? form.unitPrices : ownBid?.unitPrices;
    const cols = [
      {
        key: 'item',
        header: 'Item',
        primary: true,
        wrap: true,
        render: (item) => (
          <span className="block min-w-0">
            <span className="block font-medium text-fg">{item.description}</span>
            <span className="mono block text-xs text-fg-subtle">Line {item.line}{item.materialCode ? ` · ${item.materialCode}` : ''}</span>
          </span>
        ),
      },
      { key: 'quantity', header: 'Quantity', align: 'right', mono: true, render: (item) => `${Number(item.quantity).toLocaleString()} ${item.uom || ''}` },
    ];
    if (mode === 'none') return cols;
    return [
      ...cols,
      {
        key: 'unitPrice',
        header: 'Your unit price (₹)',
        align: 'right',
        render: (item) => (mode === 'edit' ? (
          <input
            type="number"
            min="0.01"
            step="0.01"
            inputMode="decimal"
            aria-label={`Unit price (₹) for line ${item.line}`}
            aria-invalid={errors.unitPrices?.[item.line] ? true : undefined}
            placeholder="0.00"
            value={form.unitPrices[item.line] ?? ''}
            onChange={(e) => {
              updateForm({ unitPrices: { ...form.unitPrices, [item.line]: e.target.value } });
              if (errors.unitPrices?.[item.line]) clearError('unitPrices', item.line);
            }}
            className="mono w-[12ch]! min-h-8! py-1! text-right"
          />
        ) : (
          <span className="mono">{prices?.[item.line] != null ? money(prices[item.line]) : '—'}</span>
        )),
      },
      {
        key: 'total',
        header: 'Total (₹)',
        align: 'right',
        mono: true,
        render: (item) => <span className="font-medium">{money(Number(item.quantity || 0) * (Number(prices?.[item.line]) || 0))}</span>,
      },
    ];
  };
  const itemsTable = (mode) => (
    <DataTable
      caption={mode === 'edit' ? 'Lines to price' : 'Requested line items'}
      columns={itemColumns(mode)}
      rows={activeRfq.items}
      getRowId={(item) => item.line}
      rowLabel={(item) => `line ${item.line}`}
      empty="This request has no lines."
    />
  );

  // ---- render --------------------------------------------------------------
  const totals = activeRfq
    ? (editing
      ? quoteTotals(activeRfq.items, form.unitPrices, form)
      : ownBid
        ? quoteTotals(activeRfq.items, ownBid.unitPrices, { discount: ownBid.discountPct, freight: ownBid.freight, gstRate: ownBid.gstRate })
        : null)
    : null;

  const sideNote = (
    <p className="mt-3 text-xs text-fg-subtle">
      Your buyer compares quotations on line prices plus freight. The unit prices are what reach SAP.
    </p>
  );

  return (
    <ErrorBoundary>
      <div className="space-y-6 pb-16">
        <PageHeader
          title="RFQs"
          icon={ClipboardList}
          description={(
            <>
              Quote on requests you have been invited to, and revise a quotation while bidding is open.{' '}
              <span className="whitespace-nowrap text-fg-subtle">{toQuote.length} to quote &middot; {quoted.length} quoted</span>
            </>
          )}
        />

        {rfqs.length === 0 ? (
          <EmptyState
            icon={ClipboardList}
            title="No RFQs yet"
            description="Requests your buyer invites you to quote for appear here."
          />
        ) : (
          <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
            {/* LIST. On wide screens the detail sets the row's height, not the
                list: the list is lifted out of flow (absolute) inside a column
                stretched to that row, then pinned (sticky) and capped at both
                the row and the visible scroller, scrolling within itself. A
                list taller than its row could not stay pinned — it scrolled
                up under the header with the page and left two scrollbars.
                The min-height keeps a short detail from squeezing the list.
                11rem = the shell's header and margins plus this page's bottom
                padding, so even scrolled to the end the list is whole. */}
            <div className="relative lg:min-h-[min(32rem,calc(100dvh-16rem))] lg:self-stretch">
            <div className="lg:absolute lg:inset-0">
            <div className="space-y-3 rounded-lg border border-border bg-surface p-3 lg:sticky lg:top-6 lg:max-h-[min(100%,calc(100dvh-11rem))] lg:overflow-y-auto lg:overscroll-contain no-scrollbar">
              <Tabs
                aria-label="Which RFQs to show"
                value={scope}
                onValueChange={changeScope}
                className="[&>div]:flex [&>div]:w-full [&>div>button]:flex-1 [&>div>button]:justify-center [&>div>button]:px-2"
                items={[
                  { value: 'all', label: 'All', count: rfqs.length },
                  { value: 'open', label: 'To quote', count: toQuote.length },
                  { value: 'quoted', label: 'Quoted', count: quoted.length },
                ]}
              />
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" strokeWidth={1.5} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search RFQs"
                  placeholder="Search by number or description"
                  value={listSearch}
                  onChange={(e) => setListSearch(e.target.value)}
                  className="w-full pl-8!"
                />
              </div>
              <ul className="space-y-2" aria-label={scope === 'open' ? 'RFQs to quote' : scope === 'quoted' ? 'Quoted RFQs' : 'All RFQs'}>
                {listed.map((rfq) => {
                  const on = activeRfq?.id === rfq.id;
                  return (
                    <li key={rfq.id}>
                      <button
                        type="button"
                        aria-current={on ? 'true' : undefined}
                        onClick={() => selectRfq(rfq.id)}
                        className={`block w-full cursor-pointer rounded-lg border px-3 py-2.5 text-left transition-colors ${on
                          ? 'border-accent-solid bg-accent-solid text-accent-fg'
                          : 'border-border bg-surface hover:border-accent-solid'}`}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className={`mono text-sm font-semibold ${on ? '' : 'text-fg'}`}>{rfqNumber(rfq)}</span>
                          {tagFor(rfq, on ? 'bg-white/20! text-accent-fg!' : '')}
                        </span>
                        <span className={`mt-1 block truncate text-sm ${on ? 'opacity-90' : 'text-fg-muted'}`} title={rfq.description}>
                          {rfq.description}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {listed.length === 0 && (
                  <li className="px-1 py-4 text-sm text-fg-muted">
                    {q
                      ? <>No RFQs match “{listSearch}”.</>
                      : scope === 'open'
                        ? 'Nothing waiting for your quotation.'
                        : scope === 'quoted'
                          ? 'You have not quoted on any RFQ yet.'
                          : 'No RFQs to show.'}
                  </li>
                )}
              </ul>
            </div>
            </div>
            </div>

            {/* DETAIL */}
            {!activeRfq ? (
              <EmptyState
                icon={ClipboardList}
                title={scope === 'open' ? 'No RFQs to quote' : scope === 'quoted' ? 'No quoted RFQs' : 'No RFQs to show'}
                description={scope === 'open'
                  ? 'Requests you have already quoted are under Quoted, where you can revise them while bidding is open.'
                  : 'Requests you have quoted appear here, with your quotation and its outcome.'}
              />
            ) : (
              <article ref={detailRef} className="min-w-0 space-y-6 scroll-mt-6 rounded-lg border border-border bg-surface p-5 md:p-6">
                <header className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold text-fg">{activeRfq.description}</h2>
                    <p className="mt-1 text-sm text-fg-muted">
                      RFQ <span className="mono">{rfqNumber(activeRfq)}</span>
                      {' · '}Raised {formatDate(activeRfq.createdDate)}
                      {' · '}{activeRfq.deadlineDate
                        ? <>Closes {formatDateOnly(activeRfq.deadlineDate)}{biddable && !ownBid ? ` (${dueText(activeRfq).toLowerCase()})` : ''}</>
                        : 'No deadline set by buyer'}
                      {activeRfq.deliveryLocation ? <> · Deliver to {activeRfq.deliveryLocation}</> : null}
                    </p>
                  </div>
                  {tagFor(activeRfq)}
                </header>

                <section aria-labelledby="rfq-progress-h" className="rounded-[20px] bg-hover px-5 pt-4 pb-[1.125rem]">
                  <h3 id="rfq-progress-h" className="mb-3 text-sm font-semibold text-fg">Progress</h3>
                  <ProgressSteps steps={progressSteps} />
                </section>

                {/* The API withholds the invitee list from suppliers (a sealed
                    tender does not name the competition); it is only present
                    for staff. */}
                {activeRfq.invitedVendors && (
                  <section className="space-y-3">
                    <h3 className="text-sm font-semibold text-fg">Invited vendors</h3>
                    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                      {activeRfq.invitedVendors.map((v) => (
                        <li key={v.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                          <Avatar name={v.name || '?'} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm text-fg" title={v.name}>{v.name}</span>
                            <span className="mono block truncate text-xs text-fg-subtle">{v.id}</span>
                          </span>
                          <span className="mono text-sm text-fg-muted" title={`Vendor rating: ${v.rating}`}>{v.rating}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {editing ? (
                  <form
                    noValidate
                    aria-label={ownBid ? 'Revise quotation' : 'Quotation'}
                    onSubmit={(e) => { e.preventDefault(); startSubmit(); }}
                    className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_17rem]"
                  >
                    <div className="min-w-0 space-y-5">
                      {ownBid && (
                        <p className="flex items-center gap-2 rounded-md bg-accent-tint px-3 py-2 text-sm text-accent-text">
                          <PenLine className="size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                          Revising your quotation. Your buyer keeps the one already sent until you send this one.
                        </p>
                      )}
                      {itemsTable('edit')}
                      {errors.unitPrices && (
                        <p className="text-sm text-danger">Enter a unit price above 0 for every line.</p>
                      )}

                      <div className="grid gap-4 sm:grid-cols-3">
                        <FieldCard label="Quote reference" hint="Your own reference, optional">
                          <input
                            type="text"
                            maxLength={40}
                            placeholder="e.g. QT-2026-014"
                            value={form.quoteRef}
                            onChange={(e) => updateForm({ quoteRef: e.target.value })}
                            className="mono w-full"
                          />
                        </FieldCard>
                        <FieldCard label="Valid until" required error={errors.validityDate}>
                          <input
                            type="date"
                            min={todayKey(now)}
                            value={form.validityDate}
                            onChange={(e) => { updateForm({ validityDate: e.target.value }); clearError('validityDate'); }}
                            className="w-full"
                          />
                        </FieldCard>
                        <FieldCard label="Lead time (days)" required error={errors.deliveryLeadTime}>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            inputMode="numeric"
                            value={form.deliveryLeadTime}
                            onChange={(e) => { updateForm({ deliveryLeadTime: e.target.value }); clearError('deliveryLeadTime'); }}
                            className="mono w-full"
                          />
                        </FieldCard>
                      </div>

                      <details
                        className="group rounded-lg border border-border px-4 py-3"
                        open={errors.freight || errors.discount ? true : undefined}
                      >
                        <summary className="cursor-pointer text-sm font-medium text-fg">
                          More terms <span className="ml-1 font-normal text-fg-subtle">Incoterms, freight, GST, discount</span>
                        </summary>
                        <div className="mt-4 grid gap-4 sm:grid-cols-2">
                          <FieldCard label="Incoterms">
                            <select value={form.incoterms} onChange={(e) => updateForm({ incoterms: e.target.value })} className="w-full">
                              {INCOTERMS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          </FieldCard>
                          <FieldCard label="Freight / packing (₹)" error={errors.freight}>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={form.freight}
                              onChange={(e) => { updateForm({ freight: e.target.value }); clearError('freight'); }}
                              className="mono w-full"
                            />
                          </FieldCard>
                          <FieldCard label="GST rate">
                            <select value={form.gstRate} onChange={(e) => updateForm({ gstRate: e.target.value })} className="w-full">
                              {GST_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          </FieldCard>
                          <FieldCard label="Discount (%)" error={errors.discount}>
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="0.01"
                              value={form.discount}
                              onChange={(e) => { updateForm({ discount: e.target.value }); clearError('discount'); }}
                              className="mono w-full"
                            />
                          </FieldCard>
                        </div>
                      </details>
                    </div>

                    <aside className="rounded-lg border border-border p-4 xl:sticky xl:top-6">
                      <QuoteSummary rfq={activeRfq} totals={totals} />
                      <Button type="submit" className="mt-4 w-full gap-1.5">
                        <Send className="size-4" strokeWidth={1.5} aria-hidden="true" />
                        {ownBid ? 'Send revised quotation' : 'Submit quotation'}
                      </Button>
                      {ownBid ? (
                        <Button type="button" variant="secondary" className="mt-2 w-full" onClick={cancelRevision}>Cancel</Button>
                      ) : (
                        <Button type="button" variant="secondary" className="mt-2 w-full" onClick={saveDraft}>Save draft</Button>
                      )}
                      {sideNote}
                    </aside>
                  </form>
                ) : ownBid ? (
                  <>
                    <p className="flex items-start gap-2 rounded-md bg-success-tint px-3 py-2.5 text-sm text-success">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                      <span>
                        {ownBid.quoteRef
                          ? <>Quotation <b className="mono font-semibold">{ownBid.quoteRef}</b> sent on {formatDate(ownBid.submittedAt)}.</>
                          : <>Your quotation was sent on {formatDate(ownBid.submittedAt)}.</>}
                        {' '}Valid until {formatDateOnly(ownBid.validityDate)}
                        {ownBid.deliveryLeadTimeDays != null ? ` · lead time ${ownBid.deliveryLeadTimeDays} day${ownBid.deliveryLeadTimeDays === 1 ? '' : 's'}` : ''}
                        {ownBid.incoterms ? ` · ${incotermsLabel(ownBid.incoterms)}` : ''}.
                      </span>
                    </p>
                    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_17rem]">
                      <div className="min-w-0">{itemsTable('view')}</div>
                      <aside className="rounded-lg border border-border p-4">
                        <QuoteSummary rfq={activeRfq} totals={totals} />
                        {biddable && (
                          <Button type="button" className="mt-4 w-full gap-1.5" onClick={startRevision}>
                            <PenLine className="size-4" strokeWidth={1.5} aria-hidden="true" /> Revise quotation
                          </Button>
                        )}
                        {sideNote}
                      </aside>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="flex items-start gap-2 rounded-md bg-subtle px-3 py-2.5 text-sm text-fg-muted">
                      <Info className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                      {activeRfq.status === 'Bidding Open'
                        ? 'The deadline for quotations on this request has passed.'
                        : 'Bidding is closed for this request.'}
                    </p>
                    {itemsTable('none')}
                  </>
                )}

                {/* Only a winner is told there is an order, and only a winner
                    is offered it (issue #287). The export needs a PO, which an
                    award does not by itself produce. */}
                {hasLinkedPo && (
                  <footer className="flex justify-end border-t border-border pt-4">
                    <DropdownMenu
                      label="Download the order for SAP import"
                      trigger={<Button variant="secondary" size="sm"><Download className="mr-1.5 size-3.5" strokeWidth={1.5} /> Export order</Button>}
                      items={['csv', 'xlsx', 'json', 'idoc'].map((format) => ({
                        label: exportingFormat === format ? `Preparing ${format.toUpperCase()}…` : `Download ${format.toUpperCase()}`,
                        icon: Download,
                        disabled: exportingFormat !== null,
                        onClick: () => handleExportPo(activeRfq.id, format),
                      }))}
                    />
                  </footer>
                )}
              </article>
            )}
          </div>
        )}

        <Modal
          open={confirmOpen && !!activeRfq}
          onClose={() => { if (!submitting) setConfirmOpen(false); }}
          title={ownBid ? 'Send this revised quotation?' : 'Send this quotation?'}
          footer={(
            <>
              <Button type="button" variant="ghost" onClick={() => setConfirmOpen(false)} disabled={submitting}>Keep editing</Button>
              <Button type="button" onClick={confirmSubmit} disabled={submitting} className="gap-1.5">
                {submitting
                  ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  : <Send className="size-3.5" strokeWidth={1.5} aria-hidden="true" />}
                {submitting ? 'Sending…' : 'Send to buyer'}
              </Button>
            </>
          )}
        >
          {activeRfq && form && (
            <div className="space-y-4">
              <p className="text-sm text-fg-muted">
                RFQ <span className="mono">{rfqNumber(activeRfq)}</span> · valid until {formatDateOnly(form.validityDate)}
                {ownBid ? '. This replaces the quotation you sent before.' : '.'}
              </p>
              <div className="rounded-lg border border-border p-4">
                <QuoteSummary rfq={activeRfq} totals={quoteTotals(activeRfq.items, form.unitPrices, form)} />
              </div>
            </div>
          )}
        </Modal>
      </div>
    </ErrorBoundary>
  );
}
