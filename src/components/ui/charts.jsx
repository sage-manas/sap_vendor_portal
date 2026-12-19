'use client';

// Charts for the reports screens, styled per the dataviz method
// (docs/redesign/design-system.md § Charts):
//   - one hue per single-series chart (--chart-series); no legend box, the
//     title names the series
//   - an ordinal ramp (--chart-seq-1..4) for ordered buckets such as ageing
//   - thin marks, 4px rounded data ends, recessive grid and axes, one y-axis
//   - a hover tooltip on every plotted mark; text in text tokens, never the
//     series colour
// Every chart sits beside a table of the same numbers, which is its
// accessible view.

import { useId, useState, useSyncExternalStore } from 'react';
import {
  Area, Bar, BarChart, CartesianGrid, ComposedChart, LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { formatMoney, formatMoneyCompact } from '@/lib/money';

// Both formatters live in lib/money.js (issue #285), so a chart and the
// table beside it cannot disagree about the same figure.

const AXIS = { fill: 'var(--chart-axis)', fontSize: 12 };

function ChartTooltip({ active, payload, label, format = formatMoney, name }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-popover">
      <p className="text-fg-muted">{label}</p>
      <p className="mono text-sm text-fg">{format(payload[0].value)}{name ? <span className="font-sans text-fg-muted"> {name}</span> : null}</p>
    </div>
  );
}

/** Columns over a discrete axis (months). data: [{ label, value }] */
// The design's columns: a top-to-bottom accent gradient, rounded tops, the
// value over each non-zero column, dashed grid lines.
export function ColumnChart({ data, ariaLabel, height = 220, format = formatMoney }) {
  const gradientId = `col-${useId().replace(/:/g, '')}`;
  return (
    <div role="img" aria-label={ariaLabel} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 22, right: 8, bottom: 0, left: 0 }} barCategoryGap={8}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="color-mix(in oklab, var(--chart-series) 70%, white)" />
              <stop offset="1" stopColor="var(--chart-series)" />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeDasharray="4 4" />
          <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={56} tickFormatter={formatMoneyCompact} />
          <Tooltip cursor={{ fill: 'var(--hover)' }} content={<ChartTooltip format={format} />} />
          <Bar dataKey="value" fill={`url(#${gradientId})`} radius={[10, 10, 2, 2]} maxBarSize={44} isAnimationActive={false}>
            <LabelList dataKey="value" position="top" offset={6} formatter={(v) => (v ? formatMoneyCompact(v) : '')} style={{ fill: 'var(--fg)', fontSize: 12, fontWeight: 600 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** A value over time as a step line (a ledger balance changes in steps). */
export function StepLineChart({ data, ariaLabel, height = 220, format = formatMoney }) {
  return (
    <div role="img" aria-label={ariaLabel} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: 'var(--chart-grid)' }} minTickGap={24} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={56} tickFormatter={formatMoneyCompact} />
          <Tooltip cursor={{ stroke: 'var(--chart-axis)', strokeDasharray: '3 3' }} content={<ChartTooltip format={format} />} />
          <Line
            type="stepAfter"
            dataKey="value"
            stroke="var(--chart-series)"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, fill: 'var(--chart-series)', stroke: 'var(--surface)', strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Ranked horizontal bars in HTML — label, bar, exact value — for categories
 * (material, plant). Direct labels, so no tooltip or legend is needed. Rows
 * past `limit` fold into "Other" rather than shrinking into slivers.
 */
export function RankedBars({ data, limit = 6, format = formatMoney, ariaLabel }) {
  const top = data.slice(0, limit);
  const rest = data.slice(limit);
  const rows = rest.length
    ? [...top, { label: `Other (${rest.length})`, value: rest.reduce((s, r) => s + r.value, 0), other: true }]
    : top;
  const max = Math.max(...rows.map((r) => r.value), 0) || 1;
  return (
    <ul aria-label={ariaLabel} className="space-y-2.5">
      {rows.map((row) => (
        <li key={row.label} className="grid grid-cols-[minmax(0,10rem)_1fr_9rem] items-center gap-3 text-sm">
          <span className={`truncate ${row.other ? 'text-fg-muted' : 'text-fg'}`} title={row.title || row.label}>{row.label}</span>
          <span className="h-3 overflow-hidden rounded-full bg-hover" aria-hidden="true">
            <span className={`meter-fill block h-3 rounded-full ${row.other ? '' : 'perf-hatch'}`} style={{ width: `${(row.value / max) * 100}%`, background: row.other ? 'var(--chart-axis)' : undefined }} />
          </span>
          <span className="mono text-right text-fg">{format(row.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One bar split into ordered buckets (invoice ageing), with a legend that
 * names every bucket and its amount — the colour is never the only label.
 * buckets: [{ label, value }] in order, youngest first.
 */
export function BucketBar({ buckets, format = formatMoney, ariaLabel }) {
  const total = buckets.reduce((s, b) => s + b.value, 0);
  const steps = ['var(--chart-seq-1)', 'var(--chart-seq-2)', 'var(--chart-seq-3)', 'var(--chart-seq-4)'];
  return (
    <div>
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-subtle" role="img" aria-label={ariaLabel}>
        {total > 0 && buckets.map((b, i) => (b.value > 0 ? (
          <span key={b.label} title={`${b.label}: ${format(b.value)}`} style={{ width: `${(b.value / total) * 100}%`, background: steps[i] }} />
        ) : null))}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        {buckets.map((b, i) => (
          <div key={b.label}>
            <dt className="flex items-center gap-1.5 text-fg-muted">
              <span className="size-2.5 shrink-0 rounded-sm" style={{ background: steps[i] }} aria-hidden="true" />
              {b.label}
            </dt>
            <dd className={`mono mt-0.5 ${b.value > 0 ? 'text-fg' : 'text-fg-subtle'}`}>{format(b.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * Two series over months (redesign v2 dashboards): series 1 a smooth line in
 * the tenant accent over a fading area, with a dot on every month; series 2
 * the cyan, dotted (so a cyan brand cannot make the two look alike). One
 * tooltip lists both. Direct labels sit in the caller's legend row, never in
 * a legend box.
 *
 * Both series draw in from the left when the chart mounts and again when its
 * data changes (the period switch) — unless the user has asked the system
 * for reduced motion.
 * data: [{ label, a, b }]; series: [{ key: 'a', name }, { key: 'b', name }]
 */
function usePrefersReducedMotion() {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
      mq?.addEventListener?.('change', onChange);
      return () => mq?.removeEventListener?.('change', onChange);
    },
    () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    () => true,
  );
}

export function SplineChart({ data, series, ariaLabel, height = 200, className, format = formatMoney }) {
  const colors = ['var(--chart-series)', 'var(--chart-series-2)'];
  const fillId = `spline-fill-${useId().replace(/:/g, '')}`;
  const animate = !usePrefersReducedMotion();
  // A new key per data set replays the draw-in when the period changes.
  const replay = data.map((d) => d.label).join('|');
  // The month dots wait for the line to reach them, then appear together.
  const [drawnFor, setDrawnFor] = useState(null);
  const showDots = !animate || drawnFor === replay;
  const [first, second] = series;
  return (
    <div role="img" aria-label={ariaLabel} className={className} style={className ? undefined : { height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart key={replay} data={data} margin={{ top: 12, right: 16, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={colors[0]} stopOpacity={0.35} />
              <stop offset="100%" stopColor={colors[0]} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="var(--chart-grid)" />
          <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} minTickGap={16} height={22} tickMargin={4} padding={{ left: 0, right: 0 }} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={40} tickFormatter={formatMoneyCompact} />
          <Tooltip
            cursor={{ stroke: 'var(--chart-axis)', strokeDasharray: '3 3' }}
            content={({ active, payload, label }) => (active && payload?.length ? (
              <div className="rounded-tile border border-border bg-surface px-3 py-2 text-xs shadow-popover">
                <p className="text-fg-muted">{label}</p>
                {payload.map((p) => (
                  <p key={p.dataKey} className="flex items-center gap-2 text-sm text-fg">
                    <span className="size-2 rounded-full" style={{ background: p.stroke || p.color }} aria-hidden="true" />
                    <span className="font-sans text-fg-muted">{p.name}</span>
                    <span className="mono ml-auto">{format(p.value)}</span>
                  </p>
                ))}
              </div>
            ) : null)}
          />
          {first && (
            <Area
              type="monotone"
              dataKey={first.key}
              name={first.name}
              stroke={colors[0]}
              strokeWidth={3}
              fill={`url(#${fillId})`}
              dot={showDots ? { r: 3.5, fill: 'var(--color-surface)', stroke: colors[0], strokeWidth: 2, className: 'chart-dot-in' } : false}
              activeDot={{ r: 6, fill: colors[0], stroke: 'var(--color-surface)', strokeWidth: 3 }}
              isAnimationActive={animate}
              animationDuration={1400}
              animationEasing="ease-out"
              onAnimationEnd={() => setDrawnFor(replay)}
            />
          )}
          {second && (
            <Line
              type="monotone"
              dataKey={second.key}
              name={second.name}
              stroke={colors[1]}
              strokeWidth={2}
              strokeDasharray="5 5"
              dot={false}
              activeDot={{ r: 5, fill: colors[1], stroke: 'var(--color-surface)', strokeWidth: 3 }}
              isAnimationActive={animate}
              animationBegin={250}
              animationDuration={1400}
              animationEasing="ease-out"
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
