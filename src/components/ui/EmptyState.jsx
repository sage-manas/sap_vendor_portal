// What a page, table or card shows when it has little or nothing in it. One
// answer for each case, so a sparse screen looks intended rather than broken:
//
//   Nothing yet      → EmptyState: what will appear here, and the next step.
//   Nothing matches  → EmptyState with an action that clears the filters.
//   Nothing to do    → EmptyState inline: one line, for "all clear" sections
//                      stacked on one page.
//
// Never a dashed box, and never a claim the data cannot back: say "No orders
// yet" only once the server has answered.

import { Inbox } from 'lucide-react';

/** `compact`: for inside a card. `inline`: one line. Default: a whole page or table. */
export default function EmptyState({ icon: Icon, title = 'No data', description, action, inline = false, compact = false, className = '' }) {
  if (inline) {
    return (
      <p className={`flex flex-wrap items-center gap-x-2 gap-y-1 py-3 text-sm text-fg-muted ${className}`}>
        {Icon && <Icon className="size-4 text-fg-subtle" aria-hidden="true" />}
        <span className="text-fg">{title}</span>
        {description && <span>{description}</span>}
        {action}
      </p>
    );
  }
  const Glyph = Icon || Inbox;
  return (
    <div className={`flex flex-col items-center justify-center text-center whitespace-normal ${compact ? 'px-5 py-6' : 'px-6 py-12'} ${className}`}>
      <span aria-hidden="true" className={`grid place-items-center rounded-full bg-accent-tint text-accent-text ${compact ? 'size-11' : 'size-16'}`}>
        <Glyph className={compact ? 'size-5' : 'size-7'} strokeWidth={1.5} />
      </span>
      <p className={`font-semibold text-fg ${compact ? 'mt-3 text-sm' : 'mt-4 text-base'}`}>{title}</p>
      {description && <p className="mt-1 max-w-[52ch] text-sm text-fg-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
