'use client';

import { createElement, useContext } from 'react';
import { PageIconContext } from '@/components/shell/pageIcon';

// The one page header, for every surface: optional breadcrumb, title,
// description, one primary action on the right and anything else in an
// overflow menu (pass it as `secondary`).
//
// `Page` wraps content with the header; `PageHeader` is the header alone for
// screens that own their own layout.

// `icon`: a lucide component, drawn in a round tile beside the title (the
// design's page heads).
// `badge`: a StatusBadge beside the title, outside the heading's own text.
export function PageHeader({ breadcrumb, title, badge, description, caption, primary, secondary, action, children, icon, className = '' }) {
  // No icon passed: the active nav item's (AppShell). `icon={null}` opts out.
  const navIcon = useContext(PageIconContext);
  const iconType = icon === undefined ? navIcon : icon;
  const desc = description ?? caption;
  const right = primary || secondary || action || children;
  return (
    <header className={`mb-4 flex flex-col gap-3 sm:flex-row sm:gap-2 sm:items-start ${className}`}>
      {iconType && (
        <span className="hidden size-11 shrink-0 place-items-center rounded-full bg-surface text-accent-text sm:grid" aria-hidden="true">
          {createElement(iconType, { className: 'size-[22px]', strokeWidth: 1.6 })}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {breadcrumb && <div className="mb-1 text-sm text-fg-subtle">{breadcrumb}</div>}
        {/* The same wrapper with or without a badge, so a badge arriving with
            the data does not replace the heading element. */}
        {title && <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h1 className="page-title">{title}</h1>{badge}</div>}
        {desc && <p className="mt-0.5 max-w-[72ch] text-sm text-fg-muted">{desc}</p>}
      </div>
      {right && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {children}
          {action}
          {secondary}
          {primary}
        </div>
      )}
    </header>
  );
}

export default function Page({ title, action, children, className = '', ...header }) {
  return (
    <div className={`p-4 md:p-6 ${className}`}>
      {(title || action) && <PageHeader title={title} action={action} {...header} />}
      {children}
    </div>
  );
}
