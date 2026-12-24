'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { Database, LogOut, Search } from 'lucide-react';
import CommandPalette from '../ui/CommandPalette';
import TenantBranding from './TenantBranding';
import { BACK_OFFICE, OVERVIEW, SUPPLIER_MODULES } from './supplierModules';
import AppShell from '../shell/AppShell';
import SapStatus from '../shell/SapStatus';
import NotificationsMenu from '../shell/NotificationsMenu';
import ThemeToggle from '../shell/ThemeToggle';
import UserMenu from '../shell/UserMenu';
import { usePortal } from '@/lib/portal-context';
import { useWhoami } from '@/lib/whoami';
import { useWorkspaceRealm } from '@/lib/workspace-realm';
import { modulesFor, isOnboarding, isAwaitingApproval } from '@/lib/onboarding';
import { hasOwnChrome, isAuthPath } from '@/lib/planes';
import { isToAcknowledge } from '@/features/purchase-order/orderStage';
import { useWorkspaceFeatures } from '@/lib/workspaceFeatures';
import { isOpenForQuote } from '@/features/rfq/openForQuote';

const isDevEnv = process.env.NODE_ENV !== 'production';

export default function PortalLayout({ children }) {
  const pathname = usePathname();
  const { activeTab, setActiveTab, state, handleResetDatabase, logout } = usePortal();
  const { isTenantStaff } = useWhoami();
  const features = useWorkspaceFeatures();
  const { companyName: buyerName } = useWorkspaceRealm();

  const isAuthPage = isAuthPath(pathname);

  // The platform console and the tenant workspace are different planes, each
  // with its own shell, session and navigation. The supplier chrome has no
  // meaning in either, so this layout steps out of the way entirely.
  const hasSeparateChrome = hasOwnChrome(pathname);

  // Client-only values (profile, badge counts) are held back until after
  // hydration so the server's HTML still matches.
  const mounted = React.useSyncExternalStore(() => () => {}, () => true, () => false);

  React.useEffect(() => {
    if (hasSeparateChrome) return undefined;
    if (isAuthPage) {
      document.body.classList.add('auth-mode');
    } else {
      document.body.classList.remove('auth-mode');
    }
    return () => {
      document.body.classList.remove('auth-mode');
    };
  }, [isAuthPage, hasSeparateChrome]);

  if (hasSeparateChrome) {
    return children;
  }

  if (isAuthPage) {
    return (
      <div id="main-content" className="auth-page-wrapper min-h-[calc(100dvh/var(--app-zoom))] w-full flex items-center justify-center py-8 px-4">
        <TenantBranding />
        {children}
      </div>
    );
  }

  const profile = state.profile || {};
  const onboarding = mounted && !isTenantStaff && isOnboarding(profile);
  const awaitingApproval = mounted && !isTenantStaff && isAwaitingApproval(profile);
  const onboardingNote = onboarding
    ? 'Complete and submit your registration to unlock RFQs, purchase orders, invoices and payments.'
    : awaitingApproval
      ? `Your registration is with ${buyerName || 'your buyer'} for approval. RFQs, purchase orders, invoices and payments open once they approve it.`
      : null;
  const modules = modulesFor(SUPPLIER_MODULES, { isSupplier: !isTenantStaff, profile, features });

  // Orders waiting on acknowledgement: none while acknowledgement is on hold.
  const openOrders = mounted && features.acknowledgement ? (state.pos || []).filter(isToAcknowledge).length : 0;
  // The RFQ screen's "To quote": biddable (status and deadline) and not yet quoted.
  const openRfqs = mounted ? (state.rfqs || []).filter((r) => isOpenForQuote(r, profile.vendorId)).length : 0;
  const counts = {
    pos: { count: openOrders, countLabel: `${openOrders} ${openOrders === 1 ? 'order needs' : 'orders need'} acknowledgement` },
    rfqs: { count: openRfqs, countLabel: `${openRfqs} ${openRfqs === 1 ? 'RFQ is' : 'RFQs are'} open for quotation` },
  };

  const item = ({ id, name, icon }) => ({
    key: id, label: name, icon, active: activeTab === id, onClick: () => setActiveTab(id), ...counts[id],
  });

  const nav = [
    item(OVERVIEW),
    // The back office belongs to the buying organisation's own staff. Which
    // accounts those are is the server's answer (ADR-0027).
    ...(isTenantStaff ? [item(BACK_OFFICE)] : []),
    ...modules.filter((m) => m.id !== 'registration').map(item),
  ];
  const footerNav = modules.filter((m) => m.id === 'registration').map(item);
  // RFQs always sit in the pill, never under More: everything up to and
  // including it is shown inline (five items at least).
  const inlineLg = Math.max(5, nav.findIndex((n) => n.key === 'rfqs') + 1);

  const companyName = (mounted && profile.companyName) || 'Guest supplier';
  const vendorCode = mounted && profile.sapVendorCode;

  const openPalette = () => window.dispatchEvent(new CustomEvent('open-command-palette'));

  return (
    <>
      <TenantBranding />
      <CommandPalette />
      <AppShell
        surface="supplier"
        inlineLg={inlineLg}
        identity={{
          title: buyerName || 'VendorConnect',
          caption: 'Vendor Portal',
        }}
        nav={nav}
        footerNav={footerNav}
        note={onboardingNote}
        topbar={{
          start: (
            <button
              type="button"
              onClick={openPalette}
              className="topbar-btn"
              title="Search (Ctrl K)"
            >
              <Search className="size-4" strokeWidth={1.75} aria-hidden="true" />
              <span className="sr-only">Search orders, invoices…</span>
            </button>
          ),
          end: (
            <>
              <SapStatus />
              <NotificationsMenu />
              <ThemeToggle />
              <UserMenu
                name={companyName}
                caption={vendorCode ? `Supplier code ${vendorCode}` : 'Supplier code pending'}
                items={[
                  ...(isDevEnv ? [{ label: 'Reset demo data (dev only)', icon: Database, onClick: handleResetDatabase }] : []),
                  'separator',
                  { label: 'Sign out', icon: LogOut, onClick: logout },
                ]}
              />
            </>
          ),
        }}
      >
        {/* Each page's PageHeader is its h1. */}
        <div className="px-3 py-3 md:px-4 md:py-4">{children}</div>
      </AppShell>
    </>
  );
}
