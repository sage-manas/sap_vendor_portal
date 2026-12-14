'use client';

import Link from 'next/link';
import { Menu } from '@base-ui/react/menu';

// A separator only ever sits between two items: leading, trailing and doubled
// ones (e.g. when a dev-only item is left out in production) are dropped.
const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

const tidy = (items) => items.filter((item, i, all) => item !== 'separator'
  || (i > 0 && i < all.length - 1 && all[i - 1] !== 'separator'));

/**
 * The account menu at the right of the top bar.
 *
 * items: [{ label, onClick?, href?, icon?, destructive? } | 'separator']
 */
export default function UserMenu({ name, caption, items }) {
  return (
    <Menu.Root>
      <Menu.Trigger
        className="topbar-btn text-[12px] font-semibold text-fg!"
        aria-label={`Account: ${name || 'signed in'}`}
        title={name || undefined}
      >
        <span aria-hidden="true">{initials(name)}</span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={6} className="z-50">
          <Menu.Popup className="min-w-56 rounded-lg border border-border bg-surface p-1 text-[13px] shadow-popover outline-none data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 transition-opacity duration-150">
            <div className="px-2 pb-2 pt-1.5">
              <p className="truncate font-medium text-fg">{name}</p>
              {caption && <p className="truncate text-[12px] text-fg-subtle">{caption}</p>}
            </div>
            <div role="separator" className="my-1 h-px bg-border" />
            {tidy(items).map((item, i) => (item === 'separator' ? (
              <div key={`s${i}`} role="separator" className="my-1 h-px bg-border" />
            ) : (
              <Menu.Item
                key={item.label}
                onClick={item.onClick}
                render={item.href ? <Link href={item.href} /> : undefined}
                className={`flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 outline-none select-none data-[highlighted]:bg-subtle ${item.destructive ? 'text-danger' : 'text-fg'}`}
              >
                {item.icon && <item.icon className="size-4 text-fg-subtle" strokeWidth={1.5} aria-hidden="true" />}
                {item.label}
              </Menu.Item>
            )))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
