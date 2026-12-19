import React from 'react';
import { Award, ChartColumn, ChevronDown, Package, ReceiptText, Truck } from 'lucide-react';
import { PageHeader } from '@/components/ui/Page';
import { Section } from '@/components/ui/Card';

// The three measures GET /vendors/performance computes, and the targets they
// are scored against. The Overview's meters read the same list.
export const MEASURES = [
  { key: 'deliveryOTIF', name: 'On-time in full (OTIF)', target: 95 },
  { key: 'qualityAcceptance', name: 'Quality acceptance', target: 98 },
  { key: 'invoiceAccuracy', name: 'Invoice accuracy', target: 90 },
];

const ICONS = { deliveryOTIF: Truck, qualityAcceptance: Package, invoiceAccuracy: ReceiptText };

// What each measure is, and what moves it.
const DEFINITIONS = {
  deliveryOTIF: 'Your delivery score compares when you dispatched against the delivery date agreed on the order. Shipping on time keeps your preferred-supplier standing.',
  qualityAcceptance: 'Items your buyer rejects when checking a delivery lower your quality score. Check and pack goods carefully to avoid rejections.',
  invoiceAccuracy: 'The quantities and prices on your invoices are checked against the order and the delivery receipt. Invoices that match exactly get paid faster.',
};

const fmt = (v) => `${+Number(v).toFixed(2)}%`;
const clamp = (v) => Math.max(0, Math.min(100, Number(v)));
// Ring radii, outermost first (viewBox 220 × 220, centre 110).
const RADII = [96, 73, 50];

function gapLabel(value, target) {
  const gap = +(Number(value) - target).toFixed(2);
  if (gap === 0) return 'Meets the target';
  return `${Math.abs(gap)} pts ${gap > 0 ? 'above' : 'below'} target`;
}

// One ring per measure: the result up to the target in the ring's colour, any
// part above the target lighter, and a mark across the ring at the target.
// A measure the API has not computed draws its empty track only.
function Rings({ measures }) {
  const met = measures.filter((m) => m.value != null && m.value >= m.target).length;
  const scored = measures.filter((m) => m.value != null).length;
  const label = measures
    .map((m) => `${m.name} ${m.value != null ? fmt(m.value) : 'not scored'}, target ${m.target}%`)
    .join('; ');
  return (
    <div className="perf-rings">
      <svg viewBox="0 0 220 220" role="img" aria-label={label}>
        {measures.map((m, k) => {
          const r = RADII[k];
          const v = m.value != null ? clamp(m.value) : null;
          // Flat (butt) caps end exactly on the dash, so the arc is the value.
          const end = v == null ? 0 : Math.min(v, m.target);
          return (
            <g key={m.key} className={`ring ring-${k}`}>
              <circle className="track" cx="110" cy="110" r={r} />
              {end > 0 && (
                <>
                  <circle className="value" cx="110" cy="110" r={r} pathLength="100" strokeDasharray={`${end} 100`} transform="rotate(-90 110 110)" />
                  {v > m.target && (
                    <circle className="above" cx="110" cy="110" r={r} pathLength="100" strokeDasharray={`${v - m.target} 100`} strokeDashoffset={-m.target} transform="rotate(-90 110 110)" />
                  )}
                </>
              )}
              <line className="mark" x1="110" x2="110" y1={110 - r - 10} y2={110 - r + 10} transform={`rotate(${m.target * 3.6} 110 110)`} />
            </g>
          );
        })}
      </svg>
      <div className="perf-rings-centre" aria-hidden="true">
        <b>{scored ? `${met}/${scored}` : '—'}</b>
        <small>targets met</small>
      </div>
      <p className="perf-rings-key" aria-hidden="true">
        <span><i className="k-value" />Up to target</span>
        <span><i className="k-mark" />Target</span>
        <span><i className="k-above" />Above target</span>
      </p>
    </div>
  );
}

export default function PerformanceView({ state }) {
  const perf = state.performance || {};
  // Only the measures the API returned. A score it has not computed shows as
  // "—", never as a stand-in number.
  const hasScore = perf.weightedScore != null;
  const measures = MEASURES.map((m) => ({ ...m, value: perf[m.key] != null ? Number(perf[m.key]) : null }));

  return (
    <div className="pb-12">
      <PageHeader
        title="Performance"
        icon={Award}
        description="Your quality and delivery scores, calculated from your order, delivery and invoice history."
      />

      <Section title="Supplier score">
        <div className="card px-5 py-4">
          <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
            <p className={hasScore ? 'text-[40px] leading-none font-semibold tracking-[-0.02em] text-fg' : 'text-xl text-fg-subtle'}>
              {hasScore ? perf.weightedScore : '—'}
              {hasScore && <span className="ml-1.5 text-[16px] font-normal tracking-normal text-fg-muted">/ 100</span>}
            </p>
            <p className="flex-1 text-sm text-fg-muted">Delivery, quality and invoicing combined.</p>
            <span className="inline-flex items-center gap-1.5 rounded-pill bg-accent-tint px-3 py-1 text-[13px] font-medium text-accent-text">
              <Award className="size-4" strokeWidth={1.6} aria-hidden="true" />
              {perf.grade ? `Grade ${perf.grade}` : 'Not graded yet'}
            </span>
          </div>
          <div
            className="h-3 overflow-hidden rounded-full bg-hover"
            role="img"
            aria-label={hasScore ? `Supplier score ${perf.weightedScore} out of 100` : 'No supplier score yet'}
          >
            {hasScore && <i className="perf-hatch meter-fill block h-full rounded-full" style={{ width: `${clamp(perf.weightedScore)}%` }} />}
          </div>
        </div>
      </Section>

      <Section
        className="mt-6"
        icon={ChartColumn}
        title="Measures"
        description="Each ring shows your result; the mark across it is the target."
      >
        <div className="card flex flex-wrap items-center justify-center gap-x-12 gap-y-6 px-5 py-6">
          <Rings measures={measures} />
          <ul className="perf-list min-w-0 flex-[1_1_320px] max-w-[560px]">
            {measures.map((m, k) => {
              const Icon = ICONS[m.key];
              return (
                <li key={m.key} className={`perf-row ring-${k}`} tabIndex={0}>
                  <span className="perf-row-icon"><Icon className="size-[18px]" strokeWidth={1.75} aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-fg">{m.name}</span>
                    <small className="block text-[12.5px] text-fg-muted">{m.value != null ? gapLabel(m.value, m.target) : 'Not scored yet'}</small>
                  </span>
                  <span className="perf-pill perf-pill-target"><small>Target</small><b>{m.target}%</b></span>
                  <span className="perf-pill perf-pill-achieved"><small>Achieved</small><b>{m.value != null ? fmt(m.value) : '—'}</b></span>
                </li>
              );
            })}
          </ul>
        </div>
      </Section>

      <details className="perf-acc card mt-6 overflow-hidden" open>
        <summary className="flex cursor-pointer list-none items-center gap-3 bg-accent-tint px-5 py-3.5 text-sm font-semibold text-fg [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-5 transition-transform [details:not([open])_&]:-rotate-90" strokeWidth={2} aria-hidden="true" />
          How your score is calculated
        </summary>
        <div className="grid gap-6 px-5 lg:grid-cols-[1fr_1.6fr]" style={{ paddingTop: 4, paddingBottom: 4 }}>
          <p className="self-center text-[15px] text-fg-muted">
            Your supplier score is a combined view of three measures, each scored against a target your buyer has set.
          </p>
          <dl>
            {MEASURES.map((m) => {
              const Icon = ICONS[m.key];
              return (
                <div key={m.key} className="grid grid-cols-[2.25rem_1fr] items-center gap-x-4 gap-y-1 border-t border-border first:border-t-0 md:grid-cols-[2.25rem_13rem_1fr]" style={{ paddingTop: 6, paddingBottom: 6 }}>
                  <span className="grid size-9 place-items-center rounded-full bg-accent-tint text-accent-text" aria-hidden="true">
                    <Icon className="size-[18px]" strokeWidth={1.75} />
                  </span>
                  <dt className="text-sm text-fg" style={{ fontWeight: 700 }}>{m.name}</dt>
                  <dd className="col-span-2 text-sm text-fg-muted md:col-span-1">{DEFINITIONS[m.key]}</dd>
                </div>
              );
            })}
          </dl>
        </div>
      </details>
    </div>
  );
}
