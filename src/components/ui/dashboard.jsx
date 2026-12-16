import Link from 'next/link';
import StatusBadge from './StatusBadge';
import { Avatar } from './controls';

// Dashboard vocabulary for redesign v2 ("Ledger Night",
// docs/redesign/04-redesign-v2-plan.md §1). Dashboards and detail headers
// only — list pages keep DataTable.

const cx = (...c) => c.filter(Boolean).join(' ');

/* ── DeltaChip: a small round change marker beside a hero figure ────────── */
const DELTA_TONE = {
  up: 'bg-success-tint text-success',
  down: 'bg-danger-tint text-danger',
  warn: 'bg-warning-tint text-warning',
  neutral: 'bg-subtle text-fg-muted',
};
export function DeltaChip({ value, tone = 'neutral', label, className = '' }) {
  return (
    <span
      className={cx('inline-flex h-6 items-center rounded-pill px-2 text-xs font-medium tabular-nums', DELTA_TONE[tone] || DELTA_TONE.neutral, className)}
      aria-label={label}
    >
      {value}
    </span>
  );
}

/* ── MeterPillRow: a row of labelled percentage pills ───────────────────
   Each pill's width follows its value, so the row reads as a proportion at
   a glance; the percentage is always printed, so colour and hatching are
   never the only signal. */
const PILL_VARIANT = {
  solid: 'bg-accent-solid text-accent-fg',
  inverse: 'bg-fg text-canvas',
  muted: 'bg-subtle text-fg border border-border',
  hatched: 'meter-pill-hatched text-fg border border-border',
};
export function MeterPillRow({ items, className = '' }) {
  return (
    <div className={cx('flex flex-wrap gap-x-2 gap-y-3', className)}>
      {items.map(({ label, value, max = 100, variant = 'muted', format = (v) => `${v}%` }) => {
        const pct = Math.max(0, Math.min(100, (value / max) * 100));
        return (
          <div key={label} className="flex min-w-[88px] flex-col justify-end gap-1.5" style={{ flex: `${Math.max(pct, 12)} 1 0` }}>
            <span className="text-sm leading-tight text-fg-muted">{label}</span>
            <span
              role="meter"
              aria-label={label}
              aria-valuemin={0}
              aria-valuemax={max}
              aria-valuenow={value}
              aria-valuetext={format(value)}
              className={cx('flex h-9 items-center rounded-pill px-4 text-sm font-medium tabular-nums', PILL_VARIANT[variant] || PILL_VARIANT.muted)}
            >
              {format(value)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* ── StatTile: a labelled count, optionally a link ──────────────────────── */
const DOT = { accent: 'bg-accent-solid', info: 'bg-info', success: 'bg-success', warn: 'bg-warning', danger: 'bg-danger', neutral: 'bg-fg-subtle' };
export function StatTile({ label, count, tone = 'neutral', href, onClick, className = '' }) {
  const body = (
    <>
      <span className={cx('size-2 shrink-0 rounded-full', DOT[tone] || DOT.neutral)} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-sm text-fg">{label}</span>
      <span className="min-w-6 text-center text-sm font-semibold tabular-nums text-fg">{count}</span>
    </>
  );
  const cls = cx('flex h-10 items-center gap-2.5 rounded-xl border border-border bg-surface px-3.5', className);
  if (onClick && !href) return <button type="button" onClick={onClick} className={cx(cls, 'w-full text-left cursor-pointer transition-colors hover:border-border-strong hover:bg-hover')}>{body}</button>;
  return href
    ? <Link href={href} className={cx(cls, 'transition-colors hover:border-border-strong hover:bg-hover')}>{body}</Link>
    : <div className={cls}>{body}</div>;
}

/* ── MeasureMeter: one scored measure — icon, name, target, and a pill
   meter. The track is the full width; the fill follows the value, and the
   value is always printed, so the colour is never the only signal. ────── */
const METER_FILL = {
  solid: 'bg-gradient-to-r from-accent-solid to-[color-mix(in_oklab,var(--accent-solid)_75%,black)] text-accent-fg',
  inverse: 'bg-fg text-canvas',
  muted: 'bg-accent-tint text-accent-text',
};
export function MeasureMeter({ icon: Icon, name, target, value, max = 100, variant = 'muted', format = (v) => `${v}%`, className = '' }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const label = `${name}, target ${target}%`;
  return (
    <div className={cx('flex min-w-0 flex-col gap-3', className)}>
      <div className="flex items-start gap-2.5">
        {Icon && (
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-tint text-accent-text" aria-hidden="true">
            <Icon className="size-4" strokeWidth={1.75} />
          </span>
        )}
        <div className="min-w-0 leading-tight">
          <p className="truncate text-sm font-medium text-fg" title={name}>{name}</p>
          <p className="text-xs text-fg-muted">Target {target}%</p>
        </div>
      </div>
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={format(value)}
        className="relative flex h-7 overflow-hidden rounded-pill bg-subtle"
      >
        <span
          className={cx('meter-fill flex h-full min-w-[4.5rem] items-center rounded-pill px-3 text-xs font-semibold tabular-nums', METER_FILL[variant] || METER_FILL.muted)}
          style={{ width: `${pct}%` }}
        >
          {format(value)}
        </span>
      </span>
    </div>
  );
}

/* ── FigureColumn: a headline count, its label and a line of context ──── */
export function FigureColumn({ value, suffix, label, hint, className = '' }) {
  return (
    <div className={cx('flex min-w-0 flex-col items-center justify-center px-3 text-center', className)}>
      <p className="flex items-baseline gap-1.5 text-[30px] leading-none font-medium tracking-tight tabular-nums text-fg">
        {value}
        {suffix && <span className="text-sm font-normal tracking-normal text-fg-muted">{suffix}</span>}
      </p>
      <p className="mt-1.5 text-sm font-semibold text-fg">{label}</p>
      {hint && <p className="text-xs text-fg-muted">{hint}</p>}
    </div>
  );
}

/* ── RecordCard: one PO / invoice / RFQ / approval as a card ────────────
   Status top-left, identifier and age top-right, a line of context, and
   the person it belongs to. */
export function RecordCard({ status, statusTone, id, age, title, person, href, className = '' }) {
  const body = (
    <>
      <div className="flex items-start gap-3">
        {status && <StatusBadge label={status} tone={statusTone} />}
        <div className="ml-auto text-right text-xs leading-4 text-fg-subtle">
          {id && <div className="mono text-fg-muted">{id}</div>}
          {age && <div>{age}</div>}
        </div>
      </div>
      {title && <p className="mt-3 line-clamp-3 text-sm text-fg">{title}</p>}
      {person && (
        <div className="mt-4 flex items-center gap-2.5">
          <Avatar name={person.name} src={person.src} size={32} />
          <div className="min-w-0 text-xs leading-4">
            <div className="truncate text-sm font-medium text-fg">{person.name}</div>
            {person.detail && <div className="truncate text-fg-subtle">{person.detail}</div>}
          </div>
        </div>
      )}
    </>
  );
  const cls = cx('flex flex-col rounded-tile border border-border bg-subtle p-4', className);
  return href
    ? <Link href={href} className={cx(cls, 'transition-colors hover:border-border-strong')}>{body}</Link>
    : <div className={cls}>{body}</div>;
}

/* ── DocumentHero: the header of a PO / invoice detail view ─────────────
   RecordCard's layout at detail scale: status pill top-left, identifier
   (mono) and age top-right, then the document's own amount as the hero
   figure. `idAs` lets the identifier be the view's heading;
   `status` may be a ready StatusBadge when the view relabels it. Every value is
   the caller's — this renders, it never derives a figure. */
export function DocumentHero({ status, statusVariant, statusTone, id, idAs: IdTag = 'div', age, amount, amountLabel, meta, children, className = '' }) {
  return (
    <section className={cx('rounded-tile border border-border bg-subtle p-5', className)}>
      <div className="flex items-start gap-3">
        {status && (typeof status === 'string'
          ? <StatusBadge label={status} variant={statusVariant} tone={statusTone} className="w-fit" />
          : status)}
        <div className="ml-auto min-w-0 text-right text-xs leading-4 text-fg-subtle">
          {id && <IdTag className="mono truncate text-sm font-medium text-fg-muted">{id}</IdTag>}
          {age && <div className="mt-0.5">{age}</div>}
        </div>
      </div>
      {amount != null && (
        <div className="mt-4">
          <div className="mono text-[32px] leading-[40px] font-light tracking-[-0.02em] text-fg tabular-nums break-all">{amount}</div>
          {amountLabel && <div className="mt-0.5 text-sm text-fg-muted">{amountLabel}</div>}
        </div>
      )}
      {meta && <div className="mt-3 text-sm text-fg-muted">{meta}</div>}
      {children}
    </section>
  );
}

/**
 * A figure in a card with a round icon — the design's KPI tile. `featured`
 * fills it with the accent (the first tile in a row). `layout="row"` puts the
 * icon on the left of the figure (the Reports tiles); the default puts it in
 * the top-right corner over a label, figure and note (the ASN tiles).
 */
export function StatCard({ icon: Icon, label, value, note, featured = false, layout = 'stack', empty = false }) {
  const shell = featured ? 'border-accent-solid bg-accent-solid text-accent-fg' : 'border-border bg-surface text-fg';
  const chip = featured ? 'border-transparent bg-white/90 text-[var(--accent-ink)]' : 'border-border bg-surface text-fg';
  if (layout === 'row') {
    return (
      <div className={`flex items-center gap-3 rounded-lg border px-4 py-3.5 ${shell}`}>
        <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-full border ${chip}`}>
          <Icon className="size-[18px]" strokeWidth={1.75} />
        </span>
        <span className="min-w-0">
          <span className={`block text-[20px] leading-7 font-semibold tabular-nums ${empty && !featured ? 'text-fg-subtle' : ''}`}>{value}</span>
          <span className={`block text-sm ${featured ? 'text-accent-fg/85' : 'text-fg-muted'}`}>{label}</span>
          {note && <span className={`block text-[13px] ${featured ? 'text-accent-fg/75' : 'text-fg-subtle'}`}>{note}</span>}
        </span>
      </div>
    );
  }
  return (
    <div className={`relative flex min-h-28 flex-col gap-2 rounded-lg border p-4 ${shell}`}>
      <span aria-hidden="true" className={`absolute top-3 right-3 grid size-9 place-items-center rounded-full border ${chip}`}>
        <Icon className="size-[18px]" strokeWidth={1.75} />
      </span>
      <span className="pr-12 text-sm font-medium">{label}</span>
      <span className="text-[28px] leading-8 font-medium tracking-[-0.02em] tabular-nums">{value}</span>
      <span className={`text-sm ${featured ? 'text-accent-fg/80' : 'text-fg-muted'}`}>{note}</span>
    </div>
  );
}
