'use client';

// Ledger controls built on @base-ui/react. Each one is unstyled behaviour from
// Base UI (focus, keyboard, ARIA) plus the design system's tokens.

import { useLayoutEffect, useRef, useState } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Menu } from '@base-ui/react/menu';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Check, ChevronLeft, ChevronRight, Minus, MoreHorizontal } from 'lucide-react';

const cx = (...c) => c.filter(Boolean).join(' ');

/* ── Tabs: a pill segmented bar (redesign v2) ─────────────────────────────
   items: [{ value, label, count? }]. Panels are optional — many screens use
   tabs as a filter and render one list below. */
export function Tabs({ items, value, defaultValue, onValueChange, children, className = '', 'aria-label': ariaLabel }) {
  return (
    <BaseTabs.Root value={value} defaultValue={defaultValue ?? items?.[0]?.value} onValueChange={onValueChange} className={className}>
      <BaseTabs.List aria-label={ariaLabel} className="tabs-list relative inline-flex max-w-full gap-1 overflow-x-auto rounded-pill border border-border bg-surface p-1 shadow-card no-scrollbar">
        {items.map((item) => (
          <BaseTabs.Tab
            key={item.value}
            value={item.value}
            className="group relative z-[1] flex h-9 shrink-0 items-center gap-2 rounded-pill px-4 text-sm font-medium whitespace-nowrap text-fg outline-none transition-colors
              not-data-[active]:hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-solid)]
              data-[active]:text-accent-fg cursor-pointer"
          >
            {item.label}
            {item.count != null && (
              <span className="mono min-w-6 rounded-pill px-1.5 text-center text-xs font-semibold leading-6 text-fg-muted group-data-[active]:bg-accent-fg/20 group-data-[active]:text-accent-fg">
                {item.count}
              </span>
            )}
          </BaseTabs.Tab>
        ))}
        {/* The active pill, drawn once under the tabs and slid between them. */}
        <BaseTabs.Indicator
          className="tabs-indicator absolute top-0 left-0 z-0 h-[var(--active-tab-height)] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] translate-y-[var(--active-tab-top)] rounded-pill bg-accent-solid shadow-card transition-[translate,width] duration-[var(--duration-base)] ease-[var(--ease-out)]"
        />
      </BaseTabs.List>
      {children}
    </BaseTabs.Root>
  );
}
export const TabPanel = ({ value, children, className = '' }) => (
  <BaseTabs.Panel value={value} className={cx('pt-4 outline-none', className)}>{children}</BaseTabs.Panel>
);

/* ── Segmented control: 2–4 mutually exclusive views ───────────────────────
   tone: 'solid' (the accent, as the tabs) or 'soft' (an accent tint — for a
   control inside a card, where a solid pill would outweigh the content). */
export function SegmentedControl({ options, value, onChange, 'aria-label': ariaLabel, size = 'md', tone = 'solid', className = '' }) {
  // The selected pill is one element slid to the checked segment. Until it has
  // been measured (server render, first paint) the segment paints its own
  // background, so the selection never flickers in.
  const groupRef = useRef(null);
  const [pill, setPill] = useState(null);
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return undefined;
    const measure = () => {
      const el = group.querySelector('[aria-checked="true"]');
      setPill(el && el.offsetWidth ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(group);
    for (const child of group.children) ro.observe(child);
    return () => ro.disconnect();
  }, [value, options.length]);

  const selectedBg = tone === 'soft' ? 'bg-accent-tint' : 'bg-accent-solid shadow-card';
  return (
    <div ref={groupRef} role="radiogroup" aria-label={ariaLabel} className={cx('relative inline-flex max-w-full gap-1 overflow-x-auto rounded-pill border border-border bg-surface p-1 shadow-card', className)}>
      {pill && (
        <span
          aria-hidden="true"
          className={cx('pointer-events-none absolute top-0 left-0 z-0 rounded-pill transition-[translate,width] duration-[var(--duration-base)] ease-[var(--ease-out)]', selectedBg)}
          style={{ width: pill.w, height: pill.h, translate: `${pill.x}px ${pill.y}px` }}
        />
      )}
      {/* Segments keep their label on one line; on a narrow screen the group
          scrolls sideways rather than wrapping into uneven two-line buttons. */}
      {options.map((opt) => {
        const on = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange?.(opt.value)}
            className={cx(
              'relative z-[1] shrink-0 whitespace-nowrap rounded-pill px-4 text-sm font-medium transition-colors cursor-pointer',
              size === 'sm' ? 'h-7 px-3 text-xs' : size === 'lg' ? 'h-11 px-6 text-[15px]' : 'h-9',
              on
                // Anything inside the label (a count, say) takes the selected
                // colour: a muted grey would vanish on the solid accent.
                ? cx(!pill && selectedBg, tone === 'soft' ? 'text-accent-text [&_*]:text-accent-text!' : 'text-accent-fg [&_*]:text-accent-fg/80! [&_.count-pill]:bg-white/20 [&_.count-pill]:text-accent-fg!')
                : 'text-fg hover:bg-subtle',
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/* ── Meter: value bar with a visible target tick ─────────────────────────
   Neutral until the target is met — then success. Never a full green bar
   that hides how far off the target a value is. */
export function Meter({ label, value, max = 100, target, format = (v) => `${v}%`, className = '' }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const met = target == null || value >= target;
  return (
    <div className={className}>
      <div className="flex items-baseline gap-3 text-sm">
        <span className="flex-1 text-fg">{label}</span>
        <span className="num text-fg">
          {format(value)}
          {target != null && <span className="text-fg-subtle"> / {format(target)}</span>}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={target != null ? `${format(value)}, target ${format(target)}` : format(value)}
        className="relative mt-2 h-1.5 rounded-full bg-subtle"
      >
        <span className={cx('absolute inset-y-0 left-0 rounded-full', met && target != null ? 'bg-success' : 'bg-fg-muted')} style={{ width: `${pct}%` }} />
        {target != null && (
          <span className="absolute -top-1 h-3.5 w-0.5 rounded-full bg-fg" style={{ left: `calc(${(target / max) * 100}% - 1px)` }} aria-hidden="true" />
        )}
      </div>
    </div>
  );
}

/* ── Avatar: initials in a circle ───────────────────────────────────────── */
export function Avatar({ name = '', src, size = 28 }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- arbitrary user URL
    <img src={src} alt={name} width={size} height={size} className="shrink-0 rounded-full object-cover" />
  ) : (
    <span
      aria-hidden={name ? undefined : true}
      title={name || undefined}
      className="inline-grid shrink-0 place-items-center rounded-full bg-subtle font-medium text-fg-muted border border-border"
      style={{ width: size, height: size, fontSize: size <= 24 ? 11 : 12 }}
    >
      {initials}
    </span>
  );
}

/* ── Tooltip: supplementary text only — never the only label ────────────── */
export function Tooltip({ content, children, side = 'top' }) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6}>
          <BaseTooltip.Popup className="z-50 max-w-xs rounded-md bg-fg px-2 py-1 text-xs text-canvas shadow-popover data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 transition-opacity duration-150">
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
export const TooltipProvider = BaseTooltip.Provider;

/* ── Dropdown menu: the overflow ("more actions") pattern ────────────────
   items: [{ label, onClick, destructive?, disabled? } | 'separator'] */
export function DropdownMenu({ items, trigger, label = 'More actions', align = 'end' }) {
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={trigger ? undefined : label}
        className={trigger ? undefined : 'btn btn-g h-8! w-8! p-0! data-[popup-open]:bg-subtle'}
        render={trigger}
      >
        {trigger ? undefined : <MoreHorizontal className="size-4" strokeWidth={1.5} />}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align={align} sideOffset={4} className="z-50">
          <Menu.Popup className="min-w-44 rounded-lg border border-border bg-surface p-1 text-sm shadow-popover outline-none data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 transition-opacity duration-150">
            {items.map((item, i) => (item === 'separator' ? (
              <div key={`s${i}`} role="separator" className="my-1 h-px bg-border" />
            ) : (
              <Menu.Item
                key={item.label}
                disabled={item.disabled}
                onClick={item.onClick}
                className={cx(
                  'flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 outline-none select-none',
                  'data-[highlighted]:bg-subtle data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45',
                  item.destructive ? 'text-danger' : 'text-fg',
                )}
              >
                {item.icon && <item.icon className="size-4 text-fg-subtle" strokeWidth={1.5} />}
                {item.label}
              </Menu.Item>
            )))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/* ── Checkbox / Switch ───────────────────────────────────────────────────── */
export function Checkbox({ checked, indeterminate, onCheckedChange, disabled, 'aria-label': ariaLabel, id }) {
  return (
    <BaseCheckbox.Root
      id={id}
      checked={checked}
      indeterminate={indeterminate}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className="grid size-4 shrink-0 place-items-center rounded-[4px] border border-input-border bg-surface text-accent-fg outline-none
        data-[checked]:border-accent-solid data-[checked]:bg-accent-solid data-[indeterminate]:border-accent-solid data-[indeterminate]:bg-accent-solid
        data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-solid)] cursor-pointer"
    >
      <BaseCheckbox.Indicator>
        {indeterminate ? <Minus className="size-3" strokeWidth={2.5} /> : <Check className="size-3" strokeWidth={2.5} />}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}

export function Switch({ checked, onCheckedChange, disabled, 'aria-label': ariaLabel, id }) {
  return (
    <BaseSwitch.Root
      id={id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-input-border bg-subtle p-0.5 outline-none transition-colors
        data-[checked]:border-accent-solid data-[checked]:bg-accent-solid data-[disabled]:opacity-45
        focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-solid)] cursor-pointer"
    >
      <BaseSwitch.Thumb className="block size-3.5 rounded-full bg-fg-subtle shadow-sm transition-transform data-[checked]:translate-x-4 data-[checked]:bg-accent-fg" />
    </BaseSwitch.Root>
  );
}

/* ── Pagination ─────────────────────────────────────────────────────────── */
// The page numbers to show: all of them up to seven, otherwise the first,
// the last and the current page's neighbours, with gaps marked.
function pageWindow(page, count) {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1);
  const keep = new Set([1, count, page - 1, page, page + 1].filter((n) => n >= 1 && n <= count));
  const out = [];
  [...keep].sort((a, b) => a - b).forEach((n, i, arr) => {
    if (i > 0 && n - arr[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

// `pageSizes` with `onPageSizeChange` adds a "rows per page" choice.
// `variant="steps"`: Previous and Next buttons instead of page numbers (the
// supplier list screens' design).
export function Pagination({ page, pageCount, total, pageSize, onPageChange, pageSizes, onPageSizeChange, variant = 'pages' }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  if (variant === 'steps') {
    return (
      <nav aria-label="Pagination" className="flex flex-wrap items-center gap-2.5 px-4 py-3 text-sm text-fg-muted">
        <span>Showing <span className="num">{from}–{to}</span> of <span className="num">{total}</span></span>
        {onPageSizeChange && (
          <select aria-label="Rows per page" value={pageSize} onChange={(e) => onPageSizeChange(Number(e.target.value))} className="h-9! w-auto! rounded-pill! text-sm!">
            {pageSizes.map((n) => <option key={n} value={n}>{n} rows</option>)}
          </select>
        )}
        <span className="flex-1" />
        <button type="button" className="btn btn-o h-9! px-4!" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</button>
        <button type="button" className="btn btn-o h-9! px-4!" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>Next</button>
      </nav>
    );
  }
  return (
    <nav aria-label="Pagination" className="flex items-center gap-3 px-3 py-2 text-sm text-fg-muted">
      <span className={onPageSizeChange ? '' : 'flex-1'}>Showing <span className="num">{from}–{to}</span> of <span className="num">{total}</span></span>
      {onPageSizeChange && (
        <span className="flex-1">
          <select aria-label="Rows per page" value={pageSize} onChange={(e) => onPageSizeChange(Number(e.target.value))} className="w-auto! text-sm!">
            {pageSizes.map((n) => <option key={n} value={n}>{n} rows</option>)}
          </select>
        </span>
      )}
      <button type="button" className="pager-btn" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page">
        <ChevronLeft className="size-4" strokeWidth={1.5} />
      </button>
      {pageWindow(page, pageCount).map((n, i) => (n === '…' ? (
        <span key={`gap${i}`} className="w-5 text-center text-fg-subtle" aria-hidden="true">…</span>
      ) : (
        <button
          key={n}
          type="button"
          className={cx('pager-btn num', n === page && 'pager-btn-on')}
          aria-current={n === page ? 'page' : undefined}
          aria-label={`Page ${n}`}
          onClick={() => n !== page && onPageChange(n)}
        >
          {n}
        </button>
      )))}
      <button type="button" className="pager-btn" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)} aria-label="Next page">
        <ChevronRight className="size-4" strokeWidth={1.5} />
      </button>
    </nav>
  );
}
