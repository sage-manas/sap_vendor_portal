'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, Box, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Factory, FileText, Info, Layers,
  Loader2, Minus, PenLine, Plus, Truck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/Page';
import DataTable from '@/components/ui/DataTable';
import FieldCard from '@/components/ui/FieldCard';
import FileUploadZone from '@/components/shared/FileUploadZone';
import { displayDate } from '@/lib/displayDate';
import { useResource } from '@/components/console/primitives';
import { poService } from '@/features/purchase-order/services/poService';
import { EWAY_BILL_THRESHOLD_INR, ewayBillRequired, quantityErrors, shipmentErrors } from '../rules';
import { lineKey, plantOf, shippableLines } from '../lines';
import { isToAcknowledge } from '@/features/purchase-order/orderStage';
import { poNumber } from '@/lib/docNumbers';
import { useWorkspaceFeatures } from '@/lib/workspaceFeatures';

// ASN design screens V2–V5: a shipment notice in four steps. Save draft keeps
// the form, at any step, with no ASN number; Submit gives it one. Each step's
// rules are checked before Next (../rules.js), and the API checks them all
// again on Submit against current data.

const STEPS = ['Select PO lines', 'Quantities', 'Shipment and documents', 'Review and submit'];

// The fields of step 3, in the shape POST /asns takes them.
const FORM_FIELDS = [
  'acknowledgementNo',
  'invoiceReference', 'invoiceDate', 'taxableValue', 'invoiceValue',
  'shipDate', 'estimatedDeliveryDate', 'arrivalTime',
  'carrierName', 'trackingNumber', 'vehicleNumber', 'vehicleType', 'driverMobile', 'transporterGstin',
  'ewayBillNo', 'ewayBillDate', 'packages', 'grossWeightKg',
];
const NUMERIC = ['taxableValue', 'invoiceValue', 'packages', 'grossWeightKg'];

const DOC_SLOTS = [
  { slot: 'invoiceCopy', label: 'Invoice copy' },
  { slot: 'ewayBill', label: 'E-way bill' },
  { slot: 'packingList', label: 'Packing list', optional: true },
  { slot: 'certificate', label: 'Certificate of analysis', optional: true },
];

const VEHICLE_TYPES = ['Truck - closed body', 'Truck - open body', 'Container', 'Tempo / LCV', 'Courier', 'Own vehicle'];

const ALL_PLANTS = '__all';

const today = () => new Date().toISOString().slice(0, 10);
const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const money = (value) => (value === '' || value == null ? '—' : `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`);

// A labelled field: FieldCard ties the label, hint and error to the control.
const Field = ({ label, required, error, hint, wide, children }) => (
  <FieldCard label={label} required={required} error={error} hint={hint} className={wide ? '@sm:col-span-2' : ''}>
    {children}
  </FieldCard>
);

// A form card: an icon in a soft ring, a title and what it is for, then its
// fields in two columns once the card is wide enough for them.
function Card({ icon: Icon, title, subtitle, children, grid = true, className = '' }) {
  return (
    <section aria-label={title} className={`@container card flex flex-col gap-4 p-4 md:p-5 ${className}`}>
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-tint text-accent-text">
          <Icon className="size-[18px]" strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <h3 className="text-lg leading-6 font-semibold text-fg">{title}</h3>
          {subtitle && <p className="text-sm text-fg-muted">{subtitle}</p>}
        </div>
      </div>
      {grid ? <div className="grid content-start gap-x-3.5 gap-y-3 @sm:grid-cols-2">{children}</div> : children}
    </section>
  );
}

// A quiet note with an info icon, as on the design's step 2 and step 3 cards.
const Note = ({ children, wide, className = '' }) => (
  <p className={`flex items-start gap-2.5 rounded-lg border border-border bg-subtle px-3.5 py-2.5 text-sm text-fg ${wide ? '@sm:col-span-2' : ''} ${className}`}>
    <Info className="mt-0.5 size-4 shrink-0 text-accent-text" strokeWidth={1.75} aria-hidden="true" />
    <span>{children}</span>
  </p>
);

// The form's values from a shipment being changed (ASN design D6).
const formFromAsn = (asn) => Object.fromEntries(FORM_FIELDS
  .filter((field) => asn[field] !== null && asn[field] !== undefined)
  .map((field) => [field, /Date$/.test(field) ? String(asn[field]).slice(0, 10) : String(asn[field])]));
const ownLines = (asn) => (asn?.items || []).map((item) => ({ key: lineKey(item.poId || asn.poId, item.line), qty: item.shippedQuantity }));

export default function AsnWizard({
  pos, draftPk: initialDraftPk, startPoId, editAsn, submitShipment, submitAsnDraft, updateShipment, onCancel, onSubmitted,
}) {
  // PO acknowledgement switched off for the workspace (on hold): a shipment
  // acknowledges nothing, so the wizard does not say it will or ask for the
  // acknowledgement reference.
  const { poAcknowledgement: ackOn } = useWorkspaceFeatures();
  const [step, setStep] = useState(1);
  // Which way the last step change went: the new step slides in from it.
  const [stepDir, setStepDir] = useState('forward');
  const [draftPk, setDraftPk] = useState(initialDraftPk || null);
  const [savedAt, setSavedAt] = useState(null);
  // Only what the table shows; the lines chosen decide the shipment's plant.
  const [plantFilter, setPlantFilter] = useState(ALL_PLANTS);
  const [selected, setSelected] = useState(() => ownLines(editAsn).map(({ key }) => key));
  const [quantities, setQuantities] = useState(() => Object.fromEntries(ownLines(editAsn).map(({ key, qty }) => [key, String(qty)])));
  const [form, setForm] = useState(() => (editAsn ? formFromAsn(editAsn) : { shipDate: today(), estimatedDeliveryDate: inDays(3) }));
  const [docs, setDocs] = useState({});
  // A changed shipment's documents already on it; kept unless removed.
  const [keptDocs, setKeptDocs] = useState(() => editAsn?.documents || []);
  const [errors, setErrors] = useState({});
  // Bumped on every blocked Next: the effect below takes the person to what
  // is missing instead of leaving them to hunt for the red text.
  const [blocked, setBlocked] = useState(0);
  const rootRef = useRef(null);
  useEffect(() => {
    if (!blocked || !rootRef.current) return;
    const el = rootRef.current.querySelector('[aria-invalid="true"], [data-step-error]');
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    if (el.matches('input, select, textarea, button')) el.focus({ preventScroll: true });
    el.classList.remove('attention');
    void el.offsetWidth; // restart the ring on a second blocked Next
    el.classList.add('attention');
    el.addEventListener('animationend', () => el.classList.remove('attention'), { once: true });
  }, [blocked]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // Read once: the clock is not something a render may depend on.
  const [todayStr] = useState(today);

  // What a shipment being changed holds is still open to it (lines.js).
  const own = useMemo(() => Object.fromEntries(ownLines(editAsn).map(({ key, qty }) => [key, qty])), [editAsn]);
  const lines = useMemo(() => shippableLines(pos, { own }), [pos, own]);
  // SAP's inbound delivery can take new quantities but not new lines.
  const lockedToDelivery = Boolean(editAsn?.sapInboundDelivery);
  const plants = useMemo(() => [...new Set(lines.map(({ item }) => plantOf(item)))].sort(), [lines]);
  const byKey = useMemo(() => new Map(lines.map((line) => [line.key, line])), [lines]);

  // Resuming a draft: the server's copy is the form. There is no read-one
  // endpoint the list does not already answer, so it is found in the list.
  const draftResource = useResource(
    () => (initialDraftPk ? poService.listAsnDrafts() : Promise.resolve(null)),
    initialDraftPk || '',
  );

  // The three set-ups below happen once each, as soon as what they need has
  // arrived. They adjust state during render (React's pattern for state that
  // follows something loaded) rather than in effects.
  const [setUp, setSetUp] = useState({ draft: !initialDraftPk, start: Boolean(initialDraftPk) || !startPoId });

  if (!setUp.draft && !draftResource.loading) {
    setSetUp((prev) => ({ ...prev, draft: true }));
    const draft = (draftResource.data?.drafts || []).find((d) => d.pk === initialDraftPk);
    if (draftResource.error) {
      setNotice(draftResource.error);
    } else if (!draft) {
      setNotice('That draft no longer exists. It may have been submitted or deleted.');
      setDraftPk(null);
    } else {
      const p = draft.payload || {};
      const keys = (p.items || []).map((item) => lineKey(item.poId || draft.poId, item.line));
      setSelected(keys);
      setQuantities(Object.fromEntries((p.items || []).map((item) => [lineKey(item.poId || draft.poId, item.line), item.shippedQuantity ?? ''])));
      setForm((prev) => ({ ...prev, ...Object.fromEntries(FORM_FIELDS.filter((f) => p[f] !== undefined).map((f) => [f, String(p[f])])) }));
      setDocs(p.attachments || {});
      setStep(draft.step || 1);
      setSavedAt(draft.updatedAt);
    }
  }

  // Starting from one order: its open lines, chosen, at the first one's
  // plant — once the orders have loaded.
  if (!setUp.start && lines.some((line) => line.po.id === startPoId)) {
    setSetUp((prev) => ({ ...prev, start: true }));
    const ofOrder = lines.filter((line) => line.po.id === startPoId);
    const orderPlant = plantOf(ofOrder[0].item);
    setSelected(ofOrder.filter((line) => plantOf(line.item) === orderPlant).map((line) => line.key));
  }

  const loadingDraft = !setUp.draft;

  const chosen = selected.map((key) => byKey.get(key)).filter(Boolean);
  // Every open line of every order is listed; the order this began from first.
  const visibleLines = lines
    .filter((line) => (plantFilter === ALL_PLANTS || plantOf(line.item) === plantFilter) && (!lockedToDelivery || line.key in own))
    .sort((a, b) => Number(b.po.id === startPoId) - Number(a.po.id === startPoId));
  // SAP takes one order per shipment, and one plant receives it (ADR-0051). So
  // the first line chosen decides both, and the rest cannot be ticked. A
  // shipment from before that rule keeps the orders it already has.
  const ownOrders = new Set(Object.keys(own).map((key) => byKey.get(key)?.po.id).filter(Boolean));
  const goesWith = (anchor, line) => !anchor || (
    plantOf(line.item) === plantOf(anchor.item)
    && (line.po.id === anchor.po.id || (ownOrders.has(line.po.id) && ownOrders.has(anchor.po.id))));
  const choose = (keys) => {
    const anchor = chosen.find((line) => keys.includes(line.key)) || byKey.get(keys[0]);
    setSelected(keys.filter((key) => byKey.has(key) && goesWith(anchor, byKey.get(key))));
    // Another order can be chosen now, and the reference was this one's.
    if (!anchor) setForm((f) => ({ ...f, acknowledgementNo: undefined }));
  };
  const order = chosen[0]?.po;
  const firstShipment = Boolean(order) && !editAsn && isToAcknowledge(order);
  // The order has one reference; it is fixed once something has shipped.
  const referenceFixed = Boolean(order?.acknowledgementNo) && !firstShipment;
  const reference = referenceFixed ? order.acknowledgementNo : form.acknowledgementNo ?? order?.acknowledgementNo ?? '';
  const currencies = [...new Set(chosen.map(({ po }) => po.currency || 'INR'))];
  const currency = currencies[0] || 'INR';
  const needsEway = ewayBillRequired(form.invoiceValue, currency);
  const setField = (field) => (e) => setForm((prev) => ({ ...prev, [field]: e.target.value }));

  // --- Draft and submit ------------------------------------------------------

  const formPayload = () => Object.fromEntries(FORM_FIELDS
    .filter((field) => form[field] !== undefined && String(form[field]).trim() !== ''
      && !(field === 'acknowledgementNo' && referenceFixed))
    .map((field) => [field, NUMERIC.includes(field) ? Number(form[field]) : String(form[field]).trim()]));

  const items = () => chosen.map(({ po, item, key }) => ({ poId: po.id, line: item.line, shippedQuantity: quantities[key] ?? '' }));

  const draftBody = (atStep = step) => ({
    poId: chosen[0]?.po.id || null,
    step: atStep,
    payload: {
      ...formPayload(),
      items: items().map((item) => ({ ...item, shippedQuantity: String(item.shippedQuantity) })),
      attachments: Object.fromEntries(Object.entries(docs).filter(([, doc]) => doc?.documentId)
        .map(([slot, doc]) => [slot, { documentId: doc.documentId, originalName: doc.originalName, size: doc.size }])),
    },
  });

  const saveDraft = async () => {
    setBusy(true);
    setNotice('');
    try {
      const saved = await poService.saveAsnDraft(draftPk, draftBody());
      setDraftPk(saved.pk);
      setSavedAt(saved.updatedAt);
    } catch (e) {
      setNotice('The draft could not be saved: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setNotice('');
    try {
      let res;
      if (editAsn) {
        res = await updateShipment(editAsn.id, {
          ...formPayload(),
          items: items().map((item) => ({ ...item, shippedQuantity: Number(item.shippedQuantity) })),
          documentIds: [
            ...keptDocs.map((doc) => doc.documentId),
            ...Object.values(docs).filter((doc) => doc?.documentId).map((doc) => doc.documentId),
          ],
        });
      } else if (draftPk) {
        // Through the draft, so the server deletes it in the same transaction
        // that creates the shipment; saved first, so what is submitted is
        // what is on screen.
        await poService.saveAsnDraft(draftPk, draftBody(4));
        res = await submitAsnDraft(draftPk);
      } else {
        res = await submitShipment({
          ...formPayload(),
          items: items().map((item) => ({ ...item, shippedQuantity: Number(item.shippedQuantity) })),
          documentIds: Object.values(docs).filter((doc) => doc?.documentId).map((doc) => doc.documentId),
        });
      }
      onSubmitted(res.asn);
    } catch (e) {
      setNotice(e?.message || 'The shipment could not be submitted.');
      setBusy(false);
    }
  };

  // --- Steps -----------------------------------------------------------------

  const checkStep = (n) => {
    if (n === 1) {
      if (!chosen.length) return { lines: 'Choose at least one line to ship.' };
      if (chosen.some((line) => !goesWith(chosen[0], line))) {
        return { lines: 'One shipment carries lines of one order, for one plant. Leave the others for their own ASN.' };
      }
      if (currencies.length > 1) return { lines: 'These orders are in different currencies. One shipment carries one invoice.' };
      return {};
    }
    if (n === 2) return quantityErrors(chosen, quantities);
    if (n === 3) {
      return shipmentErrors(form, {
        currency,
        invoiceCopyAttached: Boolean(docs.invoiceCopy?.documentId) || keptDocs.length > 0,
        ewayBillAttached: Boolean(docs.ewayBill?.documentId),
      });
    }
    return {};
  };

  const next = () => {
    const found = checkStep(step);
    setErrors(found);
    if (Object.keys(found).length) {
      setBlocked((n) => n + 1);
      return;
    }
    if (step === 1) {
      // Quantities default to what is still open, the usual case.
      setQuantities((prev) => Object.fromEntries(chosen.map(({ key, open }) => [key, prev[key] ?? String(open)])));
    }
    setStepDir('forward');
    setStep(step + 1);
  };

  const back = () => {
    setErrors({});
    setStepDir('back');
    setStep(step - 1);
  };

  const remaining = (n) => Object.keys(checkStep(n)).length;

  // --- Render ----------------------------------------------------------------

  if (loadingDraft) {
    return <p className="flex items-center gap-2 text-sm text-fg-muted"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Loading the draft…</p>;
  }

  const lineColumns = [
    { key: 'po', header: 'Order', primary: true, render: ({ po }) => <span className="mono font-semibold">{poNumber(po)}</span> },
    { key: 'line', header: 'Line', mono: true, render: ({ item }) => item.line },
    { key: 'material', header: 'Item', wrap: true, render: ({ item }) => <span><span className="mono">{item.materialCode || '—'}</span> {item.description}</span> },
    { key: 'plant', header: 'Plant', render: ({ item }) => <span className="mono">{plantOf(item) || '—'}</span> },
    ...(ackOn ? [{
      key: 'acknowledged',
      header: 'Acknowledged',
      render: ({ item }) => (item.confirmedQuantity != null ? 'Yes' : <span className="text-fg-muted">Not yet</span>),
    }] : []),
    { key: 'due', header: 'Due', render: ({ item, po }) => displayDate(item.deliveryDate || po.createdDate) },
    { key: 'qty', header: 'Ordered', align: 'right', render: ({ item }) => <span className="mono font-medium">{item.quantity}</span> },
    { key: 'received', header: 'Received', align: 'right', render: ({ item }) => <span className="mono">{item.grnQuantity || 0}</span> },
    { key: 'transit', header: 'On open ASNs', align: 'right', render: ({ item }) => <span className="mono">{item.inTransitQuantity || 0}</span> },
    { key: 'open', header: 'Open to ship', align: 'right', render: ({ open }) => <span className="mono font-semibold">{open}</span> },
    { key: 'uom', header: 'Unit', render: ({ item }) => item.uom || 'EA' },
  ];

  // The − / + stepper moves by whole units and stays within what is open; the
  // box itself still takes any amount, which the step's rules then check.
  const bump = (key, open, by) => setQuantities((prev) => {
    const next = Math.min(open, Math.max(0, (Number(prev[key]) || 0) + by));
    return { ...prev, [key]: String(next) };
  });

  const quantityColumns = [
    { key: 'po', header: 'Order', mono: true, primary: true, render: ({ po }) => poNumber(po) },
    { key: 'line', header: 'Line', mono: true, render: ({ item }) => item.line },
    { key: 'material', header: 'Item', wrap: true, render: ({ item }) => item.description || item.materialCode },
    { key: 'open', header: 'Open', align: 'right', render: ({ open }) => <span className="mono">{open}</span> },
    {
      key: 'ship',
      header: 'Ship now',
      render: ({ key, open }) => {
        const label = key.replace(':', ' line ');
        return (
          <div className="flex flex-col items-start gap-1 py-1.5">
            <div className={`flex h-9 w-36 items-center overflow-hidden rounded-pill border bg-surface ${errors[key] ? 'border-danger' : 'border-accent-solid'}`}>
              <button
                type="button"
                aria-label={`Ship one less for ${label}`}
                onClick={() => bump(key, open, -1)}
                className="grid h-full w-9 shrink-0 cursor-pointer place-items-center text-accent-text hover:bg-accent-tint"
              >
                <Minus className="size-4" strokeWidth={2} aria-hidden="true" />
              </button>
              <input
                type="number"
                min="0"
                step="any"
                aria-label={`Quantity to ship for ${label}`}
                aria-invalid={errors[key] ? true : undefined}
                value={quantities[key] ?? ''}
                onChange={(e) => setQuantities((prev) => ({ ...prev, [key]: e.target.value }))}
                className="mono h-full! min-h-0! w-full min-w-0 rounded-none! border-0! bg-transparent! px-1! text-center font-semibold shadow-none! [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <button
                type="button"
                aria-label={`Ship one more for ${label}`}
                onClick={() => bump(key, open, 1)}
                className="grid h-full w-9 shrink-0 cursor-pointer place-items-center text-accent-text hover:bg-accent-tint"
              >
                <Plus className="size-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            {errors[key] && <span className="max-w-56 whitespace-normal text-left text-xs text-danger">{errors[key]}</span>}
          </div>
        );
      },
    },
    { key: 'uom', header: 'Unit', render: ({ item }) => item.uom || 'EA' },
  ];

  const summary = [
    ...(editAsn ? [] : [['Acknowledgement', reference || '—']]),
    ['Invoice', `${form.invoiceReference || '—'} · ${displayDate(form.invoiceDate)} · ${money(form.invoiceValue)}`],
    ['Taxable value', money(form.taxableValue)],
    ['Dispatch', displayDate(form.shipDate)],
    ['Expected arrival', `${displayDate(form.estimatedDeliveryDate)}${form.arrivalTime ? ` · ${form.arrivalTime}` : ''}`],
    ['Transporter', form.carrierName || '—'],
    ['LR / docket', form.trackingNumber || '—'],
    ['Vehicle', [form.vehicleNumber, form.vehicleType].filter(Boolean).join(' · ') || '—'],
    ['E-way bill', form.ewayBillNo ? `${form.ewayBillNo} · ${displayDate(form.ewayBillDate)}` : '—'],
    ['Packages', [form.packages, form.grossWeightKg && `${form.grossWeightKg} kg`].filter(Boolean).join(' · ') || '—'],
  ];

  // A finished step can be gone back to from the stepper, as with Back.
  const goTo = (n) => {
    setErrors({});
    setStepDir(n < step ? 'back' : 'forward');
    setStep(n);
  };

  const left = step < 4 ? remaining(step) : 0;
  const attached = DOC_SLOTS.filter(({ slot }) => docs[slot]?.documentId);

  return (
    // At least the visible panel's height (top bar 56px, panel margin 16px,
    // page padding 48px), so the action bar sits at the bottom of the window
    // on a short step instead of straight under the content.
    // Drawn at 90% from sm up, like the other supplier list screens; the
    // height is divided by the same factor so it still fills the window.
    <div ref={rootRef} className="flex min-h-[calc(100dvh_/_var(--app-zoom)_-_7.5rem)] flex-col">
      <PageHeader
        title={editAsn ? `Change ${editAsn.id}` : 'Create ASN'}
        icon={Truck}
        caption={editAsn
          ? (lockedToDelivery
            ? `SAP holds inbound delivery ${editAsn.sapInboundDelivery} for it: quantities and details can change, but new lines go on a new ASN. If your buyer approves shipments, SAP is changed once they approve.`
            : 'Your changes replace what was sent. A shipment your buyer approved goes back to them for approval.')
          : savedAt ? `Draft saved ${new Date(savedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'Not saved yet. It gets an ASN number when you submit it.'}
        action={(
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            <ChevronLeft className="mr-1 size-4" aria-hidden="true" />{editAsn ? 'Back to the shipment' : 'Back to ASN'}
          </Button>
        )}
      />

      <ol aria-label="Steps" className="card mb-5 flex items-center gap-2 overflow-x-auto px-3 py-2.5 no-scrollbar">
        {STEPS.map((label, i) => {
          const n = i + 1;
          const state = n < step ? 'done' : n === step ? 'current' : 'next';
          const inner = (
            <>
              <span
                aria-hidden="true"
                className={`grid size-7 shrink-0 place-items-center rounded-full border text-[13px] font-semibold transition-colors ${
                  state === 'current'
                    ? 'border-accent-solid bg-accent-solid text-accent-fg'
                    : state === 'done'
                      ? 'border-success bg-success text-white'
                      : 'border-border text-fg-muted'}`}
              >
                {state === 'done' ? <Check className="size-4" strokeWidth={2.5} /> : n}
              </span>
              {label}
            </>
          );
          const chip = `flex items-center gap-2 whitespace-nowrap rounded-pill px-3 py-1.5 text-sm font-medium ${
            state === 'current' ? 'bg-accent-tint text-fg' : state === 'done' ? 'text-fg' : 'text-fg-muted'}`;
          return (
            <React.Fragment key={label}>
              {i > 0 && <li aria-hidden="true" className="h-px min-w-4 flex-1 bg-border" />}
              <li aria-current={state === 'current' ? 'step' : undefined} className="shrink-0">
                {state === 'done' ? (
                  <button type="button" onClick={() => goTo(n)} disabled={busy} className={`${chip} cursor-pointer hover:bg-subtle`}>
                    {inner}<span className="sr-only"> (done, go back to it)</span>
                  </button>
                ) : (
                  <span className={chip}>{inner}</span>
                )}
              </li>
            </React.Fragment>
          );
        })}
      </ol>

      {notice && (
        <p role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-tint px-3.5 py-2.5 text-sm text-danger">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{notice}
        </p>
      )}

      {step === 1 && (
        <section aria-label="Select PO lines" className={`step-${stepDir} space-y-5`}>
          {!lines.length ? (
            <Note>Nothing is open to ship. An order appears here while a line still has quantity to send.</Note>
          ) : (
            <>
              <div className="max-w-md">
                <FieldCard label="Plant" hint="Narrows the list below.">
                  {/* The select comes first: FieldCard labels the first control in here. */}
                  <div className="relative">
                    <select
                      value={plantFilter}
                      onChange={(e) => setPlantFilter(e.target.value)}
                      className="h-12! w-full cursor-pointer appearance-none rounded-2xl! border-accent-solid! pr-10! pl-11!"
                    >
                      <option value={ALL_PLANTS}>All plants</option>
                      {plants.map((code) => <option key={code || 'none'} value={code}>{code || 'Not stated on the order'}</option>)}
                    </select>
                    <Factory className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-accent-text" strokeWidth={1.75} aria-hidden="true" />
                    <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
                  </div>
                </FieldCard>
              </div>
              <Note>
                {order
                  ? `This ASN is for order ${poNumber(order)}${plantOf(chosen[0].item) ? `, plant ${plantOf(chosen[0].item)}` : ''}. Clear its lines to choose another order.${firstShipment && ackOn ? ' It is the first shipment, so it also acknowledges the order.' : ''}`
                  : 'Each ASN carries lines of one order, for one plant. The first line you choose sets both.'}
              </Note>
              <DataTable
                caption="Open PO lines"
                columns={lineColumns}
                rows={visibleLines}
                getRowId={(line) => line.key}
                rowLabel={(line) => `${poNumber(line.po)} line ${line.item.line}`}
                selectable
                selected={selected}
                isRowSelectable={(line) => selected.includes(line.key) || goesWith(chosen[0], line)}
                onSelectedChange={choose}
                maxHeight="520px"
                empty="No open lines for this plant."
              />
              {errors.lines && (
                <p data-step-error className="flex items-center gap-1.5 rounded-md text-sm text-danger">
                  <AlertCircle className="size-4 shrink-0" aria-hidden="true" />{errors.lines}
                </p>
              )}
            </>
          )}
        </section>
      )}

      {step === 2 && (
        <section aria-label="Quantities" className={`step-${stepDir} space-y-4`}>
          <Note>Each line starts at what is still open. Lower it for a part shipment.</Note>
          <DataTable caption="Quantities" columns={quantityColumns} rows={chosen} getRowId={(line) => line.key} rowLabel={(line) => `${poNumber(line.po)} line ${line.item.line}`} />
        </section>
      )}

      {step === 3 && (
        <section aria-label="Shipment and documents" className={`step-${stepDir} space-y-4`}>
          <div className="grid items-stretch gap-4 xl:grid-cols-3">
            <Card icon={FileText} title="Invoice" subtitle="Invoice and financial details for this shipment.">
              <Field wide label="Invoice / challan no." required error={errors.invoiceReference} hint="Goes to SAP as the external delivery ID (LIFEX).">
                <input type="text" maxLength={16} value={form.invoiceReference || ''} onChange={setField('invoiceReference')} placeholder="Invoice or challan number" className="mono w-full" />
              </Field>
              <Field label="Invoice date" required error={errors.invoiceDate}>
                <input type="date" max={todayStr} value={form.invoiceDate || ''} onChange={setField('invoiceDate')} className="w-full" />
              </Field>
              <Field label="Taxable value (₹)" error={errors.taxableValue}>
                <input type="number" min="0" step="0.01" value={form.taxableValue || ''} onChange={setField('taxableValue')} placeholder="0.00" className="mono w-full text-right" />
              </Field>
              <Field wide label="Invoice total (₹)" required error={errors.invoiceValue}>
                <input type="number" min="0" step="0.01" value={form.invoiceValue || ''} onChange={setField('invoiceValue')} placeholder="0.00" className="mono w-full text-right" />
              </Field>
            </Card>

            <Card icon={Truck} title="Delivery" subtitle="Dispatch and delivery details.">
              {!editAsn && ackOn && (
                <Field
                  wide
                  label="Order acknowledgement no."
                  hint={referenceFixed
                    ? 'Given with the first shipment of this order.'
                    : 'Optional. Your own reference for this order, such as your sales order number.'}
                >
                  <input type="text" maxLength={20} readOnly={referenceFixed} value={reference} onChange={setField('acknowledgementNo')} className="mono w-full" />
                </Field>
              )}
              <Field label="Dispatch date" required error={errors.shipDate}>
                <input type="date" value={form.shipDate || ''} onChange={setField('shipDate')} className="w-full" />
              </Field>
              <Field label="Expected arrival date" required error={errors.estimatedDeliveryDate}>
                <input type="date" min={form.shipDate || undefined} value={form.estimatedDeliveryDate || ''} onChange={setField('estimatedDeliveryDate')} className="w-full" />
              </Field>
              <Field label="Arrival time" error={errors.arrivalTime}>
                <input type="time" value={form.arrivalTime || ''} onChange={setField('arrivalTime')} className="w-full" />
              </Field>
              <Note wide>
                Unloading point: chosen from SAP&apos;s receiving points for the plant once your buyer&apos;s SAP provides them.
              </Note>
            </Card>

            <Card icon={Truck} title="Transport" subtitle="Transporter and vehicle information.">
              <Field label="Transporter" required error={errors.carrierName}>
                <input type="text" maxLength={100} value={form.carrierName || ''} onChange={setField('carrierName')} placeholder="Transporter name" className="w-full" />
              </Field>
              <Field label="LR / docket no." error={errors.trackingNumber} hint="This, the vehicle number, or both.">
                <input type="text" maxLength={35} value={form.trackingNumber || ''} onChange={setField('trackingNumber')} className="mono w-full" />
              </Field>
              <Field label="Vehicle no." error={errors.vehicleNumber}>
                <input type="text" maxLength={20} value={form.vehicleNumber || ''} onChange={setField('vehicleNumber')} placeholder="HR55AB1234" className="mono w-full uppercase" />
              </Field>
              <Field label="Vehicle type">
                <select value={form.vehicleType || ''} onChange={setField('vehicleType')} className="w-full">
                  <option value="">Not stated</option>
                  {VEHICLE_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
              </Field>
              <Field label="Driver mobile" error={errors.driverMobile} hint="Seen by you and your buyer only.">
                <input type="tel" maxLength={16} value={form.driverMobile || ''} onChange={setField('driverMobile')} placeholder="+91 90000 00000" className="w-full" />
              </Field>
              <Field label="Transporter GSTIN" error={errors.transporterGstin}>
                <input type="text" maxLength={15} value={form.transporterGstin || ''} onChange={setField('transporterGstin')} className="mono w-full uppercase" />
              </Field>
            </Card>
          </div>

          <div className="grid items-stretch gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
            <Card icon={Box} title="E-way bill and packing" subtitle="E-way bill, packaging, and weight details.">
              <Field label="E-way bill no." required={needsEway} error={errors.ewayBillNo}>
                <input type="text" inputMode="numeric" maxLength={14} value={form.ewayBillNo || ''} onChange={setField('ewayBillNo')} placeholder="12 digits" className="mono w-full" />
              </Field>
              <Field label="E-way bill date" required={needsEway || Boolean(form.ewayBillNo)} error={errors.ewayBillDate}>
                <input type="date" value={form.ewayBillDate || ''} onChange={setField('ewayBillDate')} className="w-full" />
              </Field>
              <Field label="Total packages">
                <input type="number" min="1" step="1" value={form.packages || ''} onChange={setField('packages')} className="mono w-full text-right" />
              </Field>
              <Field label="Gross weight (kg)">
                <input type="number" min="0" step="0.001" value={form.grossWeightKg || ''} onChange={setField('grossWeightKg')} className="mono w-full text-right" />
              </Field>
              <Note wide>
                {needsEway
                  ? `E-way bill is required because the invoice total is above ₹${EWAY_BILL_THRESHOLD_INR.toLocaleString('en-IN')}.`
                  : `Needed when the invoice total is above ₹${EWAY_BILL_THRESHOLD_INR.toLocaleString('en-IN')}.`}
              </Note>
            </Card>

            <Card icon={FileText} title="Documents" subtitle="Attach required and optional documents for this ASN." grid={false}>
              {keptDocs.length > 0 && (
                <ul aria-label="Already attached" className="space-y-2">
                  {keptDocs.map((doc) => (
                    <li key={doc.documentId} className="flex items-center gap-3 rounded-lg bg-subtle px-3.5 py-2 text-sm">
                      <FileText className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{doc.originalName}</span>
                      <Button size="sm" variant="ghost" onClick={() => setKeptDocs((prev) => prev.filter((d) => d.documentId !== doc.documentId))}>Remove</Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="grid gap-x-3.5 gap-y-3 @md:grid-cols-2">
                {DOC_SLOTS.map(({ slot, label }) => {
                  const required = slot === 'invoiceCopy' || (slot === 'ewayBill' && needsEway);
                  return (
                    <div key={slot} role="group" aria-label={label}>
                      <FileUploadZone
                        compact
                        label={(
                          <>
                            {label}
                            <span className={`ml-2 rounded-pill px-2 py-0.5 text-xs font-semibold ${required ? 'bg-accent-tint text-accent-text' : 'border border-border bg-subtle text-fg-muted'}`}>
                              {required ? 'Required' : 'Optional'}
                            </span>
                          </>
                        )}
                        value={docs[slot] || null}
                        onUploadComplete={(result) => setDocs((prev) => ({ ...prev, [slot]: result }))}
                        onFileRemoved={() => setDocs((prev) => ({ ...prev, [slot]: null }))}
                        error={Boolean(errors[slot])}
                        linkedTo="ASN"
                        accept=".pdf,.png,.jpg,.jpeg"
                      />
                      {errors[slot] && <p className="mt-1 text-xs text-danger">{errors[slot]}</p>}
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-fg-subtle">PDF, JPG or PNG. Images up to 5 MB, documents up to 10 MB.</p>
            </Card>
          </div>
        </section>
      )}

      {step === 4 && (
        <section aria-label="Review and submit" className={`step-${stepDir} space-y-4`}>
          {firstShipment && ackOn && (
            <Note>
              {`Submitting acknowledges order ${poNumber(order)} and sends this shipment of ${chosen.length} ${chosen.length === 1 ? 'line' : 'lines'}.`}
            </Note>
          )}
          <Card icon={Layers} title="Lines" grid={false}>
            <ul className="divide-y divide-border text-sm">
              {chosen.map(({ key, po, item }) => (
                <li key={key} className="flex flex-wrap justify-between gap-2 py-2.5">
                  <span><span className="mono font-medium">{poNumber(po)}</span> <span className="text-fg-subtle">/</span> <span className="mono">{item.line}</span> {item.description || item.materialCode}</span>
                  <span className="mono font-semibold">{quantities[key]} {item.uom || 'EA'}</span>
                </li>
              ))}
            </ul>
            <div><Button variant="secondary" size="sm" onClick={() => goTo(2)} disabled={busy}><PenLine className="mr-1.5 size-3.5" aria-hidden="true" />Edit quantities</Button></div>
          </Card>
          <Card icon={Truck} title="Shipment" grid={false}>
            <dl className="grid gap-x-10 gap-y-2.5 text-sm md:grid-cols-2">
              {summary.map(([term, value]) => (
                <div key={term} className="flex gap-3"><dt className="w-32 shrink-0 text-fg-muted">{term}</dt><dd className="min-w-0 font-medium break-words">{value}</dd></div>
              ))}
            </dl>
            <div><Button variant="secondary" size="sm" onClick={() => goTo(3)} disabled={busy}><PenLine className="mr-1.5 size-3.5" aria-hidden="true" />Edit shipment details</Button></div>
          </Card>
          <Card icon={FileText} title="Documents" grid={false}>
            {attached.length || keptDocs.length ? (
              <ul className="space-y-2 text-sm">
                {keptDocs.map((doc) => (
                  <li key={doc.documentId} className="flex items-center gap-2.5 rounded-lg bg-subtle px-3.5 py-2.5">
                    <FileText className="size-4 shrink-0 text-accent-text" aria-hidden="true" />{doc.originalName}
                  </li>
                ))}
                {attached.map(({ slot, label }) => (
                  <li key={slot} className="flex items-center gap-2.5 rounded-lg bg-subtle px-3.5 py-2.5">
                    <FileText className="size-4 shrink-0 text-accent-text" aria-hidden="true" />{label}: {docs[slot].originalName || 'attached'}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-fg-muted">No documents attached.</p>
            )}
          </Card>
        </section>
      )}

      <div className="flex-1" aria-hidden="true" />
      <div className="sticky bottom-0 z-10 -mx-4 -mb-5 mt-6 flex md:-mb-6 flex-wrap items-center justify-end gap-2.5 border-t border-border bg-canvas/95 px-4 py-3 shadow-[0_-8px_24px_rgba(20,10,60,0.06)] backdrop-blur md:-mx-6 md:px-6">
        <p className={`mr-auto flex items-center gap-2 text-sm ${step === 4 || !left ? 'text-fg' : 'text-fg-muted'}`}>
          {step === 4 ? (
            <><Info className="size-4 shrink-0 text-accent-text" aria-hidden="true" />Check the summary. Submit sends it to your buyer and SAP.</>
          ) : left ? (
            <><AlertCircle className="size-4 shrink-0 text-warning" aria-hidden="true" />{left} {left === 1 ? 'thing' : 'things'} left on this step</>
          ) : (
            <><CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />All required fields are filled</>
          )}
        </p>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>Close</Button>
        {step > 1 && <Button variant="secondary" onClick={back} disabled={busy}>Back</Button>}
        {!editAsn && (
          <Button variant="secondary" onClick={saveDraft} disabled={busy || !chosen.length} className="border-accent-solid! text-accent-text!">Save draft</Button>
        )}
        {step < 4 && (
          <Button onClick={next} disabled={busy}>
            Next: {STEPS[step].toLowerCase()}<ChevronRight className="ml-1 size-4" aria-hidden="true" />
          </Button>
        )}
        {step === 4 && (
          <Button onClick={submit} disabled={busy}>
            {busy ? <><Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />Submitting…</> : editAsn ? 'Save changes' : 'Submit ASN'}
            {!busy && <ChevronRight className="ml-1 size-4" aria-hidden="true" />}
          </Button>
        )}
      </div>
    </div>
  );
}
