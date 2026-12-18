'use client';

import React from 'react';
import Image from 'next/image';
import { ClipboardList, Package, CreditCard, ChartNoAxesColumnIncreasing } from 'lucide-react';

/**
 * The signed-out split screen (sign-in and sign-up): a dark art panel on the
 * left with a slanted edge, the product's name, the four things a supplier
 * comes here to do and a photo fading in at the bottom; the screen's own form
 * on the right. Below the `lg` breakpoint the art panel is dropped and the
 * logo heads the form instead.
 *
 * The panel's violets are mixed from the tenant accent (globals.css,
 * `.auth-art`), so a tenant's brand colour carries through.
 */

const FEATURES = [
  { icon: ClipboardList, label: ['RFQ &', 'Quotations'] },
  { icon: Package, label: ['Order', 'Management'] },
  { icon: CreditCard, label: ['Invoices &', 'Payments'] },
  { icon: ChartNoAxesColumnIncreasing, label: ['Track', 'Progress'] },
];

/**
 * The company logo with its tagline set as text: the artwork's own tagline is
 * too small to read at this size, so it was cut from the image and is drawn
 * here instead.
 *
 * `onDark`: the art panel is dark in both themes, so it always takes the
 * light-wordmark file. Elsewhere the file follows the theme (the theme is a
 * class on <html>, so this is the dark: variant, not a media query).
 */
export function UviraLogo({ onDark = false, className = '' }) {
  // unoptimized: the optimiser re-encodes at quality 75, which fringes the
  // logo's gradients; the files are already sized for this use.
  const common = { width: 1000, height: 346, priority: true, unoptimized: true };
  return (
    <div className={`signin-logo inline-flex w-max flex-col ${onDark ? 'signin-logo-on-dark' : ''} ${className}`}>
      {onDark ? (
        <Image src="/uvira-logo-dark.png" alt="UVIRA.ai" {...common} className="h-[59px] w-auto self-start" />
      ) : (
        <>
          <Image src="/uvira-logo.png" alt="UVIRA.ai" {...common} className="h-[59px] w-auto self-start dark:hidden" />
          <Image src="/uvira-logo-dark.png" alt="UVIRA.ai" {...common} className="hidden h-[59px] w-auto self-start dark:block" />
        </>
      )}
      <p className="signin-logo-tag mt-1.5 border-t pt-1 text-[8.5px] font-semibold uppercase tracking-[0.2em]">
        Intelligence with purpose
      </p>
    </div>
  );
}

function ArtPanel() {
  return (
    <section aria-label="About the vendor portal" className="auth-art">
      {/* The panel's slanted right edge (objectBoundingBox: 0–1 of the panel). */}
      <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
        <defs>
          <clipPath id="auth-art-clip" clipPathUnits="objectBoundingBox">
            <path d="M0 0H0.945Q1 0 0.995 0.05L0.875 0.975Q0.866 1 0.84 1H0Z" />
          </clipPath>
        </defs>
      </svg>
      <div className="auth-art-photo" aria-hidden="true" />
      <div className="auth-art-body">
        <UviraLogo onDark />
        <div className="auth-art-hero">
          <p className="auth-art-title">Vendor <span>Portal</span></p>
          <span className="auth-art-bar" aria-hidden="true" />
          <p className="auth-art-lede">Manage your RFQs, quotations, orders, invoices and payments — all in one place.</p>
          <ul className="auth-art-feats">
            {FEATURES.map(({ icon: Icon, label }) => (
              <li key={label.join(' ')}>
                <Icon strokeWidth={1.6} aria-hidden="true" />
                {label[0]}
                <br />
                {label[1]}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

export function AuthSplitLayout({ children }) {
  return (
    <div className="auth-split">
      <ArtPanel />
      <div className="auth-main">
        <div className="auth-main-inner animate-fadeUp">
          <header className="mb-8 flex justify-center lg:hidden">
            <UviraLogo />
          </header>
          {children}
        </div>
      </div>
    </div>
  );
}

export default AuthSplitLayout;
