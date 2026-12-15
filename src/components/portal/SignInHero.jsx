'use client';

import React from 'react';
import Image from 'next/image';
import { ClipboardList, Package, FileText, ChartNoAxesColumnIncreasing } from 'lucide-react';

/**
 * The left half of the sign-in screen: the company mark, the product's name,
 * an illustration and the four things a supplier comes here to do.
 *
 * Everything is drawn from the accent variables, so a tenant that sets its own
 * brand colour gets an illustration in that colour, not in ours. The motion is
 * CSS (globals.css, `.signin-illo`) and stops under prefers-reduced-motion.
 */

const FEATURES = [
  { icon: ClipboardList, label: ['RFQ &', 'Quotations'] },
  { icon: Package, label: ['Order', 'Management'] },
  { icon: FileText, label: ['Invoices &', 'Payments'] },
  { icon: ChartNoAxesColumnIncreasing, label: ['Track', 'Progress'] },
];

/**
 * The company logo with its tagline set as text: the artwork's own tagline is
 * too small to read at this size, so it was cut from the image and is drawn
 * here instead.
 *
 * Two files, one per theme. public/uvira-logo.png has a navy wordmark for the
 * light theme; public/uvira-logo-dark.png is the same artwork with the wordmark
 * in the dark theme's --fg (#EAEDF4) and the white it was blended with turned
 * into transparency. The theme is a class on <html>, not the OS setting, so the
 * switch is the dark: variant rather than a <picture> media query.
 */
export function UviraLogo() {
  // unoptimized: the optimiser re-encodes at quality 75, which fringes the
  // logo's gradients; the files are already sized for this use.
  const common = { width: 1000, height: 346, priority: true, unoptimized: true };
  return (
    <div className="signin-logo inline-flex w-max flex-col">
      <Image src="/uvira-logo.png" alt="UVIRA.ai" {...common} className="h-[59px] w-auto self-start dark:hidden" />
      <Image src="/uvira-logo-dark.png" alt="UVIRA.ai" {...common} className="hidden h-[59px] w-auto self-start dark:block" />
      <p className="signin-logo-tag mt-1.5 border-t pt-1 text-[8.5px] font-semibold uppercase tracking-[0.2em]">
        Intelligence with purpose
      </p>
    </div>
  );
}

function Illustration() {
  return (
    <svg viewBox="0 0 520 300" className="signin-illo w-full max-w-[340px]" aria-hidden="true" focusable="false">
      {/* Ground and halo */}
      <ellipse cx="250" cy="262" rx="250" ry="30" className="f-faint" />
      <circle cx="250" cy="120" r="112" className="f-faint illo-halo" />

      {/* The orbit from the laptop to the tick */}
      <path d="M232 24 C 300 -6, 400 10, 432 92" className="illo-orbit" />

      {/* Laptop */}
      <g className="illo-laptop">
        <rect x="128" y="44" width="250" height="168" rx="10" className="f-strong" />
        <rect x="140" y="56" width="226" height="144" rx="4" className="f-paper" />
        {/* sidebar */}
        <rect x="152" y="70" width="50" height="12" rx="3" className="f-strong" />
        <rect x="152" y="92" width="50" height="7" rx="3.5" className="f-soft" />
        <rect x="152" y="108" width="50" height="7" rx="3.5" className="f-soft" />
        <rect x="152" y="124" width="50" height="7" rx="3.5" className="f-soft" />
        <rect x="152" y="140" width="50" height="7" rx="3.5" className="f-soft" />
        {/* content */}
        <rect x="216" y="70" width="134" height="20" rx="4" className="f-soft illo-bar" />
        <rect x="216" y="102" width="92" height="8" rx="4" className="f-soft illo-bar illo-bar-2" />
        <rect x="216" y="118" width="70" height="8" rx="4" className="f-soft illo-bar illo-bar-3" />
        <rect x="216" y="138" width="70" height="20" rx="5" className="f-mid" />
        {/* base */}
        <path d="M100 212 h306 l-14 18 h-278 z" className="f-mid" />
        <rect x="222" y="212" width="62" height="5" rx="2.5" className="f-soft" />
      </g>

      {/* Boxes */}
      <g className="illo-boxes">
        <rect x="58" y="196" width="58" height="50" rx="3" className="f-strong" />
        <rect x="116" y="196" width="58" height="50" rx="3" className="f-mid" />
        <rect x="80" y="144" width="48" height="50" rx="3" className="f-strong" />
        <rect x="128" y="144" width="48" height="50" rx="3" className="f-mid" />
        <rect x="80" y="196" width="12" height="16" className="f-paper" opacity="0.9" />
        <rect x="98" y="144" width="12" height="16" className="f-paper" opacity="0.9" />
      </g>

      {/* RFQ document */}
      <g className="illo-doc">
        <g transform="rotate(5 380 162)">
          <rect x="324" y="84" width="112" height="146" rx="8" className="f-paper illo-doc-sheet" />
          <text x="342" y="126" className="illo-doc-title">RFQ</text>
          <rect x="342" y="146" width="76" height="6" rx="3" className="f-soft" />
          <rect x="342" y="162" width="76" height="6" rx="3" className="f-soft" />
          <rect x="342" y="178" width="60" height="6" rx="3" className="f-soft" />
          <rect x="342" y="194" width="44" height="6" rx="3" className="f-soft" />
        </g>
      </g>

      {/* The tick */}
      <g className="illo-badge">
        <rect x="412" y="72" width="44" height="44" rx="10" className="f-strong" />
        <path d="M423 94 l8 8 l15 -16" className="illo-check" />
      </g>

      {/* A few sparkles */}
      <circle cx="96" cy="70" r="3" className="f-mid illo-spark" />
      <circle cx="470" cy="190" r="2.5" className="f-mid illo-spark illo-spark-2" />
      <circle cx="300" cy="22" r="2" className="f-mid illo-spark illo-spark-3" />
    </svg>
  );
}

export default function SignInHero() {
  return (
    <section aria-label="About the vendor portal" className="max-w-[400px]">
      <div className="mb-10">
        <UviraLogo />
      </div>
      <p className="text-3xl xl:text-4xl font-bold tracking-tight text-fg leading-[1.05]">
        Vendor <span className="text-accent-text">Portal</span>
      </p>
      <p className="mt-3 max-w-[360px] text-sm leading-relaxed text-fg-muted">
        Manage your RFQs, quotations, orders, invoices and payments – all in one place.
      </p>

      <div className="mt-5">
        <Illustration />
      </div>

      <ul className="mt-4 grid max-w-[340px] grid-cols-4 gap-2">
        {FEATURES.map(({ icon: Icon, label }, i) => (
          <li
            key={label.join(' ')}
            className="flex flex-col items-center text-center animate-fadeUp"
            style={{ animationDelay: `${200 + i * 80}ms` }}
          >
            <span className="signin-feature-tile mb-2 flex size-10 items-center justify-center rounded-xl">
              <Icon className="size-[18px] text-accent-text" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span className="text-[11px] leading-snug text-fg">
              {label[0]}
              <br />
              {label[1]}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The signed-out split screen: logo and product hero on the left, the screen's
 * own card on the right. Sign-in and sign-up both wear it, so they stay one
 * design; each passes only what goes inside the card. Below the `lg`
 * breakpoint the hero is dropped and the logo heads the card instead.
 */
export function AuthSplitLayout({ children }) {
  return (
    <div className="signin-stage relative flex w-full max-w-4xl flex-col">
      {/* The lavender ground and its two large circles, behind everything. */}
      <div className="signin-ground" aria-hidden="true">
        <span className="signin-orb signin-orb-tr" />
        <span className="signin-orb signin-orb-bl" />
      </div>

      <header className="relative z-10 mb-8 flex justify-center px-2 sm:px-6 lg:hidden">
        <UviraLogo />
      </header>

      <div className="relative z-10 grid items-center gap-10 px-0 sm:px-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-16">
        <div className="hidden lg:block">
          <SignInHero />
        </div>

        <div className="signin-card w-full max-w-[380px] justify-self-center px-5 py-6 sm:p-7 card animate-fadeUp lg:justify-self-end">
          {children}
        </div>
      </div>
    </div>
  );
}
