'use client';

import React from 'react';
import { brandMark } from '@/lib/branding';

// The square mark: always the product's own (the U from the UVIRA logo), never
// a tenant's logo; the workspace is named in words below it.
function Mark() {
  // eslint-disable-next-line @next/next/no-img-element -- a small static PNG; the optimiser would re-encode its gradient
  return <img src="/uvira-mark.png" alt="" aria-hidden="true" width={128} height={128} className="mb-4 size-10 shrink-0 object-contain" />;
}

/**
 * The mark at the top of a signed-out screen: whose workspace this is.
 *
 * A supplier arrives at their buyer's address, not at ours, so the buyer's name
 * is the heading and VendorConnect is the caption underneath. Before the realm
 * answers, `workspace` is null and this falls back to the product's own mark —
 * the same thing an unbranded tenant shows.
 *
 * `naming` is the line that says, in words rather than in branding, which
 * workspace this screen belongs to. A tenant's logo is optional and its accent
 * colour is optional, so neither can be what tells a supplier whose portal they
 * are agreeing to join (#255); this line is not optional when a workspace
 * resolved.
 */
export default function WorkspaceBrand({ workspace, caption, naming, layout = 'stack' }) {
  const { name } = brandMark(workspace);
  const shownCaption = name === 'VendorConnect' ? caption?.replace(/ · VendorConnect$/, '') : caption;

  // `row`: the mark beside the name, centred above a screen that sets its own
  // heading (sign-in's "Welcome back"), so the name is not a heading here.
  if (layout === 'row') {
    return (
      <div className="mb-10 flex flex-col items-center text-center">
        <div className="flex items-center gap-3.5 text-left">
          {/* eslint-disable-next-line @next/next/no-img-element -- a small static PNG; the optimiser would re-encode its gradient */}
          <img src="/uvira-mark.png" alt="" aria-hidden="true" width={128} height={128} className="size-9 shrink-0 object-contain" />
          <div className="min-w-0 leading-tight">
            <p className="text-[17px] font-bold text-fg">{name}</p>
            <p className="text-[13px] text-fg-muted">{shownCaption}</p>
          </div>
        </div>
        {naming ? <p className="mt-2 max-w-[40ch] text-[13px] text-balance text-fg-muted">{naming}</p> : null}
      </div>
    );
  }

  return (
    <div className="mb-8 flex flex-col items-center text-center">
      <Mark />
      <h1 className="text-xl font-semibold text-fg">{name}</h1>
      {/* Unbranded, the heading is already "VendorConnect"; don't say it twice. */}
      <p className="mt-1 text-sm text-fg-muted">{shownCaption}</p>
      {naming ? <p className="mt-3 text-sm text-balance text-fg-muted">{naming}</p> : null}
    </div>
  );
}

/**
 * The same opening for a signed-out screen that is about a task rather than a
 * workspace (reset a password, accept an invitation): the product mark, the
 * task as the heading, and a quiet caption.
 */
export function AuthHeader({ title, caption = 'VendorConnect' }) {
  return (
    <div className="mb-8 flex flex-col items-center text-center">
      <Mark />
      <h1 className="text-xl font-semibold text-fg">{title}</h1>
      <p className="mt-1 text-sm text-fg-muted">{caption}</p>
    </div>
  );
}
