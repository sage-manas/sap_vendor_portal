'use client';

import { useEffect, useRef } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ArrowDown, ArrowUp, ChevronRight, Columns3 } from 'lucide-react';
import { Checkbox, DropdownMenu } from './controls';
import EmptyState from './EmptyState';
import TableSkeleton from './TableSkeleton';
import { useNarrow } from './useNarrow';


/**
 * The table every list screen should be built on.
 *
 * columns: [{
 *   key, header,
 *   render?(row)        cell content (default: row[key])
 *   align?: 'right'     numbers and money — right-aligned, tabular
 *   mono?: boolean      identifiers (PO-2026-0080, GSTIN) and amounts
 *   sortable?: boolean
 *   width?: string      CSS width
 *   primary?: boolean   the card title on narrow screens
 *   mobile?: false      leave out of the narrow-screen card
 *   wrap?: true         let long text wrap (cells are single-line by default)
 * }]
 *
 * maxHeight (e.g. '60dvh') makes the body scroll inside the table with a sticky
 * header — use it for long lists.
 *
 * `isRowSelectable(row)`: false dims the row and disables its checkbox, and
 * "Select all" leaves it alone.
 *
 * `empty`: a sentence, or an <EmptyState>; shown centred in the card.
 *
 * `fill`: on wide screens the card fits its rows, up to the height of its
 * container, and the rows scroll between a sticky header and the pager. `scrollKey`: change it (the
 * page number) to start again at the top.
 * `grow`: the last box of a .grow-page. It is as tall as its rows, and the
 * page scrolls when there are many.
 *
 * `header` / `footer`: a toolbar above the table and a pager below it, inside
 * the same card. `currentId`: the row whose record is open beside the table.
 *
 * `changeKey(row)`: what counts as "this record changed" (default: its
 * updatedAt, else its status). A row on screen whose key changes between two
 * renders — a live SAP update, a refetch after an action — washes with the
 * accent once, so the person sees what moved. Rows that arrive (a new page, a
 * new record) are not flashed; only rows that were already there.
 *
 * Presentation only: sorting, selection and column visibility are controlled
 * — the screen owns the state and decides what they mean.
 */
export default function DataTable({
  columns,
  rows,
  getRowId = (row, i) => row.id ?? row.key ?? i,
  loading = false,
  empty = 'Nothing here yet.',
  density = 'comfortable',
  sort,
  onSortChange,
  selectable = false,
  selected = [],
  onSelectedChange,
  isRowSelectable = () => true,
  onRowClick,
  rowLabel = (row) => String(getRowId(row, 0)),
  inlineActions,
  rowActions,
  rowInfo,
  totals,
  totalsClassName = '',
  totalsStyle,
  hiddenColumns = [],
  caption,
  maxHeight,
  fill = false,
  grow = false,
  scrollKey,
  header,
  footer,
  currentId,
  changeKey = (row) => row.updatedAt ?? row.status,
  className = '',
}) {
  const narrow = useNarrow();
  const rootRef = useRef(null);
  const seen = useRef(null);

  // Flash rows whose changeKey moved since the last settled render. The DOM is
  // touched directly: a one-off class restart is not state worth re-rendering
  // the table for, and React rewrites className on the row's next real change.
  useEffect(() => {
    if (loading) return;
    const next = new Map(rows.map((row, i) => [String(getRowId(row, i)), changeKey(row)]));
    const prev = seen.current;
    seen.current = next;
    if (!prev || !rootRef.current) return;
    for (const el of rootRef.current.querySelectorAll('[data-row-id]')) {
      const id = el.dataset.rowId;
      const key = next.get(id);
      if (key == null || !prev.has(id) || prev.get(id) === key) continue;
      el.classList.remove('row-flash');
      void el.offsetWidth; // restart the animation if it is already running
      el.classList.add('row-flash');
      el.addEventListener('animationend', () => el.classList.remove('row-flash'), { once: true });
    }
  });

  const visible = columns.filter((c) => !hiddenColumns.includes(c.key));
  const ids = rows.map((row, i) => [row, getRowId(row, i)]).filter(([row]) => isRowSelectable(row)).map(([, id]) => id);
  const allSelected = ids.length > 0 && ids.every((id) => selected.includes(id));
  const someSelected = !allSelected && ids.some((id) => selected.includes(id));
  const hasActions = Boolean(inlineActions || rowActions || rowInfo || onRowClick);
  const colCount = visible.length + (selectable ? 1 : 0) + (hasActions ? 1 : 0);
  const rowH = density === 'compact' ? 'h-9 py-0.5' : 'h-10 py-1';

  const toggle = (id) => onSelectedChange?.(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  const toggleAll = () => onSelectedChange?.(allSelected ? [] : ids);

  const cell = (col, row) => {
    const value = col.render ? col.render(row) : row[col.key];
    return col.mono ? <span className="mono">{value}</span> : value;
  };

  const sortHeader = (col) => {
    const active = sort?.key === col.key;
    const dir = active ? sort.dir : undefined;
    // `icon`: a small glyph before the header text (the design's table
    // headers). Decorative — the header's name is its text.
    // Every header is the same inline-flex box, so a header with an icon and
    // one without sit on the same line.
    const label = (
      <span className="inline-flex items-center gap-1 align-middle">
        {col.icon && <col.icon className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />}
        {col.header}
      </span>
    );
    if (!col.sortable) return label;
    return (
      <button
        type="button"
        onClick={() => onSortChange?.({ key: col.key, dir: active && dir === 'asc' ? 'desc' : 'asc' })}
        className={`inline-flex items-center gap-1 align-middle hover:text-fg cursor-pointer ${col.align === 'right' ? 'flex-row-reverse' : ''} ${active ? 'text-fg' : ''}`}
      >
        {label}
        {active && (dir === 'asc' ? <ArrowUp className="size-3.5" strokeWidth={1.5} aria-hidden="true" /> : <ArrowDown className="size-3.5" strokeWidth={1.5} aria-hidden="true" />)}
      </button>
    );
  };

  const stretch = fill || grow;
  const isEmpty = !loading && rows.length === 0;
  const emptyBlock = isEmpty && (
    <div className={`grid place-items-center ${fill ? 'lg:flex-1' : ''}`}>
      {typeof empty === 'string' ? <EmptyState compact={!stretch} title={empty} /> : empty}
    </div>
  );

  return (
    <div ref={rootRef} className={`overflow-hidden rounded-lg border border-border bg-surface shadow-card ${stretch ? `lg:flex lg:flex-col ${fill ? 'lg:max-h-full' : ''}` : ''} ${className}`}>
      {header && <div className="border-b border-border">{header}</div>}
      {/* ≥ 768px: a real table */}
      {/* A header can only stick inside a box that scrolls vertically, so the
          sticky header needs maxHeight or fill; without it the page scrolls. */}
      {!narrow && (
      <div key={scrollKey} className={`relative overflow-auto ${stretch ? 'lg:flex lg:flex-col' : ''} ${fill ? 'lg:min-h-0 lg:flex-1 lg:overscroll-contain' : ''}`} style={maxHeight ? { maxHeight } : undefined}>
        <table className={`w-full border-collapse ${stretch && !isEmpty ? '[&_tbody_tr:last-child>td]:border-b [&_tbody_tr:last-child>td]:border-border' : ''}`}>
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead className={maxHeight ? 'sticky top-0 z-10' : fill ? 'lg:sticky lg:top-0 lg:z-10' : undefined}>
            <tr>
              {selectable && (
                <th className="w-10 pr-0">
                  <Checkbox checked={allSelected} indeterminate={someSelected} onCheckedChange={toggleAll} aria-label="Select all rows" />
                </th>
              )}
              {visible.map((col) => (
                <th
                  key={col.key}
                  style={col.width ? { width: col.width } : undefined}
                  className={`${col.align === 'right' ? 'text-right' : ''} ${col.className || ''}`.trim() || undefined}
                  aria-sort={sort?.key === col.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {sortHeader(col)}
                </th>
              ))}
              {hasActions && <th className="w-px"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          {/* Keyed on loading, so real rows mount fresh and fade in over the
              skeleton's place instead of popping. */}
          <tbody key={loading ? 'loading' : 'rows'} className={loading ? undefined : 'table-reveal'}>
            {loading ? (
              <tr className="hover:[&>td]:bg-transparent"><td colSpan={colCount} className="p-0"><TableSkeleton rows={5} cols={Math.min(visible.length, 6)} /></td></tr>
            ) : rows.map((row, i) => {
              const id = getRowId(row, i);
              const isSel = selected.includes(id);
              const isCurrent = currentId != null && id === currentId;
              const locked = selectable && !isRowSelectable(row);
              return (
                <tr
                  key={id}
                  data-row-id={id}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  aria-selected={selectable ? isSel : undefined}
                  aria-current={isCurrent ? 'true' : undefined}
                  className={`group ${onRowClick ? 'cursor-pointer' : ''} ${locked ? '[&>td]:opacity-50' : ''} ${isSel || isCurrent ? '[&>td]:bg-accent-tint' : ''} ${isCurrent ? '[&>td:first-child]:shadow-[inset_3px_0_0_var(--accent-solid)]' : ''}`}
                >
                  {selectable && (
                    <td className={`${rowH} w-10 pr-0`} onClick={(e) => e.stopPropagation()}>
                      <Checkbox checked={isSel} disabled={locked} onCheckedChange={() => toggle(id)} aria-label={`Select ${rowLabel(row)}`} />
                    </td>
                  )}
                  {visible.map((col) => (
                    <td key={col.key} className={`${rowH} ${col.wrap ? '' : 'whitespace-nowrap'} ${col.align === 'right' ? 'text-right' : ''} ${col.className || ''}`}>
                      {cell(col, row)}
                    </td>
                  ))}
                  {hasActions && (
                    <td className={`${rowH} pl-0 text-right whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                      <span className="inline-flex items-center gap-1">
                        {inlineActions && (
                          <span className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                            {inlineActions(row)}
                          </span>
                        )}
                        {rowActions && <DropdownMenu items={rowActions(row)} label={`Actions for ${rowLabel(row)}`} />}
                        {rowInfo && rowInfo(row)}
                        {!rowActions && !rowInfo && onRowClick && (
                          <button type="button" onClick={() => onRowClick(row)} aria-label={`Open ${rowLabel(row)}`} className="grid size-8 place-items-center rounded-full text-fg-subtle hover:bg-subtle hover:text-fg cursor-pointer">
                            <ChevronRight className="size-4" strokeWidth={1.5} />
                          </button>
                        )}
                      </span>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          {totals && !loading && rows.length > 0 && (
            <tfoot>
              <tr>
                {selectable && <td className={`border-t border-border bg-subtle ${totalsClassName}`} style={totalsStyle} />}
                {visible.map((col, i) => (
                  <td key={col.key} className={`border-t border-border bg-subtle font-semibold whitespace-nowrap ${col.align === 'right' ? 'text-right' : ''} ${totalsClassName}`} style={totalsStyle}>
                    {totals[col.key] != null
                      ? (col.mono ? <span className="mono">{totals[col.key]}</span> : totals[col.key])
                      : i === 0 ? totals.label : null}
                  </td>
                ))}
                {hasActions && <td className={`border-t border-border bg-subtle ${totalsClassName}`} style={totalsStyle} />}
              </tr>
            </tfoot>
          )}
        </table>
        {emptyBlock}
      </div>
      )}

      {/* < 768px: one card per row */}
      {narrow && emptyBlock}
      {narrow && !isEmpty && (
      <ul key={loading ? 'loading' : 'rows'} className={`divide-y divide-border ${loading ? '' : 'table-reveal'}`} aria-label={caption}>
        {loading ? (
          <li><TableSkeleton rows={4} cols={2} /></li>
        ) : rows.map((row, i) => {
          const id = getRowId(row, i);
          const primary = visible.find((c) => c.primary) || visible[0];
          const rest = visible.filter((c) => c !== primary && c.mobile !== false);
          return (
            <li key={id} data-row-id={id} className="flex gap-3 px-4 py-3">
              {selectable && (
                <div className="pt-0.5"><Checkbox checked={selected.includes(id)} disabled={!isRowSelectable(row)} onCheckedChange={() => toggle(id)} aria-label={`Select ${rowLabel(row)}`} /></div>
              )}
              <div
                className={`min-w-0 flex-1 ${onRowClick ? 'cursor-pointer' : ''}`}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                <div className="text-sm font-medium text-fg">{cell(primary, row)}</div>
                <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  {rest.map((col) => (
                    <div key={col.key} className="contents">
                      <dt className="text-fg-subtle">{col.header}</dt>
                      <dd className="min-w-0 text-fg">{cell(col, row)}</dd>
                    </div>
                  ))}
                </dl>
                {/* Inline actions are hover-revealed in the table; on a card
                    there is no hover, so they are always shown. */}
                {inlineActions && (() => {
                  const actions = inlineActions(row);
                  return actions ? <div className="mt-2" onClick={(e) => e.stopPropagation()}>{actions}</div> : null;
                })()}
              </div>
              {rowActions && <DropdownMenu items={rowActions(row)} label={`Actions for ${rowLabel(row)}`} />}
              {rowInfo && <div onClick={(e) => e.stopPropagation()}>{rowInfo(row)}</div>}
              {/* The card's own click is a pointer shortcut; this is the
                  keyboard and screen-reader way in. */}
              {!rowActions && !rowInfo && onRowClick && (
                <button type="button" onClick={() => onRowClick(row)} aria-label={`Open ${rowLabel(row)}`} className="-mr-2 grid size-8 shrink-0 place-items-center rounded-md text-fg-subtle hover:bg-subtle hover:text-fg cursor-pointer">
                  <ChevronRight className="size-4" strokeWidth={1.5} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      )}
      {footer && <div className="shrink-0 border-t border-border">{footer}</div>}
    </div>
  );
}

/** "Columns" menu for a table toolbar: toggles entries in `hidden`. */
export function ColumnsMenu({ columns, hidden = [], onHiddenChange }) {
  return (
    <Menu.Root>
      <Menu.Trigger className="btn btn-o h-8!">
        <Columns3 className="size-4" strokeWidth={1.5} /> Columns
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="z-50">
          <Menu.Popup className="min-w-48 rounded-lg border border-border bg-surface p-1 text-sm shadow-popover outline-none data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 transition-opacity duration-150">
            {columns.map((col) => (
              <Menu.CheckboxItem
                key={col.key}
                checked={!hidden.includes(col.key)}
                onCheckedChange={(on) => onHiddenChange?.(on ? hidden.filter((k) => k !== col.key) : [...hidden, col.key])}
                className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 outline-none data-[highlighted]:bg-subtle"
              >
                <span className="grid size-4 place-items-center rounded-[4px] border border-input-border">
                  <Menu.CheckboxItemIndicator className="size-2 rounded-[2px] bg-accent-solid" />
                </span>
                {col.header}
              </Menu.CheckboxItem>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
