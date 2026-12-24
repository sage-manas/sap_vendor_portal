'use client';

import React, { addTransitionType, createContext, startTransition, useContext, useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useShell } from '@/lib/shell-context';
import { useProfile } from '@/features/profile/hooks/useProfile';
import { useRFQs } from '@/features/rfq/hooks/useRFQs';
import { usePOs } from '@/features/purchase-order/hooks/usePOs';
import { useInvoices } from '@/features/billing/hooks/useInvoices';
import { usePayments } from '@/features/payments/hooks/usePayments';
import { useDashboard } from '@/features/dashboard/hooks/useDashboard';
import { usePathname, useRouter } from 'next/navigation';
import { initSocket, closeSocket } from '@/lib/socket';
import { isPlatformPath, isAuthPath } from '@/lib/planes';
import { useWhoami } from '@/lib/whoami';
import { endSession } from '@/lib/session';
import { poNumberOf } from '@/lib/docNumbers';

// Where an account on a provisioned temporary password is sent until it is
// replaced. Not an auth path — it needs a session — so the redirect below has to
// exempt it explicitly or it would bounce against itself.
const CHANGE_PASSWORD_PATH = '/change-password';
import ToastNotification from '@/components/portal/ToastNotification';

const PortalContext = createContext(undefined);

// Whether a supplier/tenant token is in this browser. localStorage is invisible
// to the server, so the server snapshot is "no session": the server render and
// the first client render agree, and React re-reads the real answer straight
// after hydrating. It is read again on every render, so a token written by the
// sign-in page is seen as soon as the route changes.
const subscribeToSession = (onChange) => {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
};
const readSession = () => Boolean(localStorage.getItem('jwt_token'));
const noSessionOnServer = () => false;

// Every field the registration form edits that the vendor record stores.
const REGISTRATION_FORM_FIELDS = [
  'companyName', 'tradeName', 'businessType', 'incorporationDate',
  'gstin', 'gstType', 'pan', 'cin', 'msmeNumber', 'tdsSection',
  'email', 'phone', 'address', 'city', 'state', 'country', 'region', 'postalCode',
  'bankName', 'accountNumber', 'ifscCode', 'accountName', 'bankBranch',
  'cancelledCheque', 'panCardCopy', 'gstCertificate', 'msmeCertificate',
];

const EMPTY_COMPANY_FORM = Object.freeze({
  companyName: '', tradeName: '', businessType: '', incorporationDate: '',
  gstin: '', gstType: '', pan: '', cin: '', msmeNumber: '', tdsSection: '',
  email: '', phone: '', address: '', city: '', state: '', country: '', region: '', postalCode: '',
  bankName: '', accountNumber: '', ifscCode: '', accountName: '', bankBranch: '',
  cancelledCheque: null, panCardCopy: null, gstCertificate: null, msmeCertificate: null,
});

/**
 * The registration form for one supplier's profile: an empty form with their
 * stored values laid over it. Never another form with their values merged in —
 * a field this profile leaves blank must be blank, not someone else's
 * (issue #373).
 */
export const formForProfile = (profile = {}) => ({
  ...EMPTY_COMPANY_FORM,
  ...Object.fromEntries(
    REGISTRATION_FORM_FIELDS
      .filter((field) => profile[field] !== undefined && profile[field] !== null && profile[field] !== '')
      .map((field) => [field, profile[field]]),
  ),
});

export function PortalProvider({ children }) {
  const shell = useShell();
  const profileHook = useProfile();
  const poHook = usePOs(profileHook.profile);
  const paymentHook = usePayments(profileHook.profile);
  const invoiceHook = useInvoices(profileHook.profile);
  const rfqHook = useRFQs(profileHook.profile);
  const dashboardHook = useDashboard(profileHook.profile);

  const [toasts, setToasts] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const addToast = (type, message) => {
    const id = `toast-${Date.now()}-${Math.random()}`;
    setToasts(prev => [...prev, { id, type, message }]);
    setNotifications(prev => [
      { id, type, message, timestamp: new Date().toISOString(), read: false },
      ...prev
    ].slice(0, 30));
  };
  const removeToast = (id) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  };
  const markNotificationsRead = () => {
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  };
  const clearNotifications = () => {
    setNotifications([]);
  };

  const pathname = usePathname();
  const router = useRouter();
  const { mustChangePassword } = useWhoami();

  // Redirect to sign-in if no token is found and not on auth pages.
  //
  // Nothing is known about the session until the browser is reached, so a
  // protected route is held back (`sessionPending`) rather than painted: it
  // used to render the dashboard's sidebar, header and empty panels for a frame
  // and only then bounce a signed-out visitor to /sign-in.
  const hasSession = useSyncExternalStore(subscribeToSession, readSession, noSessionOnServer);
  // The platform console has its own session and its own sign-in flow;
  // bouncing an operator to the supplier login would be nonsense.
  const needsSession = !isAuthPath(pathname) && !isPlatformPath(pathname);
  const sessionPending = needsSession && !hasSession;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!localStorage.getItem('jwt_token') && needsSession) {
      router.push('/sign-in');
    }
  }, [pathname, router, needsSession]);

  // An account still on the temporary password it was provisioned with finishes
  // that before anything else. The platform console enforces the same rule in
  // its own gate; this covers the supplier portal and the tenant workspace,
  // which share this provider and this session.
  useEffect(() => {
    if (!mustChangePassword) return;
    if (isPlatformPath(pathname) || isAuthPath(pathname)) return;
    if (pathname === CHANGE_PASSWORD_PATH) return;
    router.push(CHANGE_PASSWORD_PATH);
  }, [mustChangePassword, pathname, router]);

  // Multi-tab storage sync: logout if jwt_token is removed in another tab
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Another tab signing in as someone else replaces the token under this
    // one, which would otherwise keep showing — and autosaving — the previous
    // account's state with the new account's credentials (issue #373). A
    // fresh page load re-reads everything for whoever the token now names.
    const handleStorageChange = (e) => {
      if (e.key !== 'jwt_token' || e.newValue === e.oldValue) return;
      if (!e.newValue) router.push('/sign-in');
      else window.location.reload();
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, [router]);

  // A full page load, not router.push: this provider holds every supplier
  // hook's state and must not survive into the next session (issue #373).
  const logout = () => endSession('/sign-in');

  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('jwt_token') : null;
    const vendorId = profileHook.profile?.vendorId;
    if (!token || !vendorId) return;

    console.log('[PortalContext] Initializing WebSockets connection for vendor:', vendorId);
    const socket = initSocket(token, vendorId);

    socket.on('po:new', (po) => {
      poHook.refreshPOs();
      // The KPIs and charts are the server's numbers now, so a new document
      // has to re-read them too — refreshing only the list would leave
      // "Open orders" one behind the table under it (issue #280).
      dashboardHook.refreshSummary();
      addToast('info', `New Purchase Order received! ID: ${po.id}`);
    });

    socket.on('po:updated', (po) => {
      poHook.refreshPOs();
      const lineCount = po.lines?.length || 0;
      const what = lineCount
        ? `${lineCount} line${lineCount > 1 ? 's' : ''} changed`
        : 'Details changed';
      addToast('info', `Purchase Order ${po.id} updated by your buyer. ${what} — please review.`);
    });

    socket.on('po:deleted', (po) => {
      poHook.refreshPOs();
      addToast('warning', `Purchase Order ${po.id} was removed in SAP by your buyer.`);
    });

    // The workspace admin's decision on a shipment notice.
    socket.on('asn:approved', ({ asnId }) => {
      poHook.refreshASNs();
      addToast('success', `Shipment ${asnId} approved by your buyer. It is on its way to SAP.`);
    });
    socket.on('asn:rejected', ({ asnId, reason }) => {
      poHook.refreshASNs();
      poHook.refreshPOs();
      addToast('warning', `Shipment ${asnId} was rejected by your buyer: ${reason}`);
    });

    // SAP answered about a shipment: its delivery exists, or it was refused.
    socket.on('asn:sap_updated', ({ asnId, state: answer }) => {
      poHook.refreshASNs();
      if (answer === 'refused') addToast('error', `SAP refused shipment ${asnId}. Open it to see why.`);
    });

    socket.on('grn:received', (grn) => {
      poHook.refreshGRNs();
      poHook.refreshPOs();
      poHook.refreshASNs();
      dashboardHook.refreshSummary();
      addToast('success', `Delivery confirmed for order ${poNumberOf(grn)}. Your buyer has accepted the goods.`);
    });

    socket.on('payment:cleared', (pmt) => {
      paymentHook.refreshPayments();
      paymentHook.refreshSapPayments();
      invoiceHook.refreshInvoices();
      dashboardHook.refreshSummary();
      addToast('success', `Payment cleared! UTR: ${pmt.utrCode} · Net Amount: ₹${pmt.netAmount.toLocaleString('en-IN')}`);
    });

    return () => {
      closeSocket();
    };
  }, [profileHook.profile?.vendorId]);

  // Determine active tab from pathname
  const activeTab = pathname === '/' ? 'dashboard' : pathname.replace(/^\//, '');

  // Tagged 'page' so the shell crossfades the main area (AppShell's
  // <ViewTransition>), as the <Link>-based navs do with transitionTypes.
  const setActiveTab = (tabId) => {
    startTransition(() => {
      addTransitionType('page');
      router.push(tabId === 'dashboard' ? '/' : `/${tabId}`);
    });
  };

  // Legacy state object syntax mapping for component compatibility
  const state = {
    profile: profileHook.profile,
    rfqs: rfqHook.rfqs,
    rfqsLoaded: rfqHook.rfqsLoaded,
    pos: poHook.pos,
    // Whether the first fetch has settled, for the screens that show a
    // skeleton while it has not. `pos`/`invoices` are [] before and after, so
    // they cannot be asked (issue #289).
    posLoaded: poHook.posLoaded,
    sapPoOrders: poHook.sapPoOrders,
    sapPoStatus: poHook.sapPoStatus,
    asns: poHook.asns,
    grns: poHook.grns,
    invoices: invoiceHook.invoices,
    invoicesLoaded: invoiceHook.invoicesLoaded,
    sapMiroDocuments: invoiceHook.sapMiroDocuments,
    sapMiroStatus: invoiceHook.sapMiroStatus,
    retrySapMiroStatus: invoiceHook.retrySapMiroStatus,
    sapPaymentDetails: invoiceHook.sapPaymentDetails,
    payments: paymentHook.payments,
    sapPayments: paymentHook.sapPayments,
    sapPaymentsStatus: paymentHook.sapPaymentsStatus,
    retrySapPayments: paymentHook.refreshSapPayments,
    tdsSummary: paymentHook.tdsSummary,
    performance: dashboardHook.performance,
    // The server's own counts and sums — what every KPI, chart and total on
    // the Overview and Reports screens renders from (issue #280). The arrays
    // above are rows to list, not figures to add up.
    summary: dashboardHook.summary
  };

  const [selectedRfqId, setSelectedRfqId] = useState(null);
  const [selectedPoId, setSelectedPoId] = useState(null);
  // Forms states managed locally
  const [companyForm, setCompanyForm] = useState(EMPTY_COMPANY_FORM);

  const [bidPrices, setBidPrices] = useState({});
  const [bidLeadTime, setBidLeadTime] = useState(7);
  const [bidRemarks, setBidRemarks] = useState('');

  // Seed the registration form from the stored profile — once per supplier.
  //
  // This used to run on every change to `state.profile` and replace the whole
  // form. Every autosave and every profile refresh therefore threw away
  // whatever had been typed since the save left, and — because the replacement
  // listed only some fields — wiped country, region and the trade terms each
  // time, so a supplier who picked India / Maharashtra watched both blank out
  // again a second later. Now the form is seeded when a supplier's profile
  // first arrives; after that the form is the source of truth until it is
  // submitted.
  //
  // Seeded from an empty form, never merged into the one already held (issue
  // #373). The merge skipped every field the new profile left blank, so when a
  // second supplier signed in on the same tab, each field they had not filled
  // yet — the whole bank account, at first — kept the previous supplier's
  // value, and autosave sent it to the server as theirs. A full page load on
  // sign-in and sign-out (lib/session.js) clears this anyway; this does not
  // depend on it.
  const seededFormFor = useRef(null);
  useEffect(() => {
    const profile = state.profile;
    if (!profile.companyName || !profile.vendorId || seededFormFor.current === profile.vendorId) return;
    seededFormFor.current = profile.vendorId;

    const form = formForProfile(profile);
    Promise.resolve().then(() => setCompanyForm(form));
  }, [state.profile]);

  // A form is only ever saved as the supplier it was seeded for. If the
  // signed-in supplier has changed under it, the form belongs to someone else
  // and is dropped, not sent.
  const formIsTheirs = () =>
    Boolean(profileHook.profile?.vendorId) && seededFormFor.current === profileHook.profile.vendorId;
  const saveDraft = (data) => (formIsTheirs() ? profileHook.saveDraft(data) : undefined);
  const submitRegistration = (data) => (formIsTheirs()
    ? profileHook.submitRegistration(data)
    : Promise.resolve({ success: false, error: 'You were signed in as a different supplier. Reload the page and try again.' }));

  // Form Submit Handlers
  const handleCompanySubmit = (e) => {
    e.preventDefault();
    if (!companyForm.companyName || !companyForm.gstin || !companyForm.email) {
      alert('Please fill in all required fields (Company Name, GSTIN, and Contact Email).');
      return;
    }
    submitRegistration(companyForm);
    setActiveTab('registration');
  };

  // `bid` is the object useRFQs.submitBid documents. The selection is left
  // alone: the RFQ screen stays on the request just quoted, to show it back.
  const handleBidSubmit = async (rfqId, bid) => {
    const result = await rfqHook.submitBid(rfqId, bid);
    if (result.success) {
      // sapSync.attempted is false for an RFQ with no SAP document to push
      // to (a portal-only RFQ) — the quote submission is exactly as
      // successful either way, so that case gets the plain message, not a
      // warning about something that was never possible.
      const { sapSync } = result;
      if (sapSync?.attempted && !sapSync.success) {
        addToast('warning', `Your quote for ${rfqId} has been submitted, but it could not be pushed to SAP: ${sapSync.message || 'unknown error'}.`);
      } else if (sapSync?.attempted && sapSync.success) {
        addToast('success', `Your quote for ${rfqId} has been submitted and pushed to SAP.`);
      } else {
        addToast('success', `Your quote for ${rfqId} has been submitted.`);
      }
    } else {
      addToast('error', result.error || `Failed to submit quotation for ${rfqId}.`);
    }
    return result;
  };

  const handleCreateRFQ = async (rfqData) => {
    const result = await rfqHook.createRFQ(rfqData);
    if (result.success) {
      addToast('success', `Request for quotation ${rfqData.id} has been created and sent to suppliers.`);
    } else {
      addToast('error', result.error || 'Failed to create RFQ.');
    }
    return result;
  };

  const handleReissueRFQ = async (rfqId, newDeadline) => {
    const result = await rfqHook.reissueRFQ(rfqId, newDeadline);
    if (result.success) {
      addToast('success', `RFQ ${rfqId} successfully re-issued with new deadline: ${newDeadline}. Bids have been reset.`);
    } else {
      addToast('error', result.error || `Failed to reissue RFQ ${rfqId}.`);
    }
    return result;
  };

  const handleCancelRFQ = async (rfqId) => {
    const result = await rfqHook.cancelRFQ(rfqId);
    if (result.success) {
      addToast('success', `RFQ ${rfqId} has been cancelled.`);
    } else {
      addToast('error', result.error || `Failed to cancel RFQ ${rfqId}.`);
    }
    return result;
  };

  const handleResetDatabase = () => {
    if (confirm('Reset the portal back to its default demo data? This will clear all transactions.')) {
      dashboardHook.clearAllState();
      setActiveTab('dashboard');
    }
  };

  const awardVendorBidWrapper = async (rfqId, vendorId) => {
    const result = await rfqHook.awardVendorBid(rfqId, vendorId);
    if (result.success && result.po) {
      poHook.addPO(result.po);
      poHook.refreshPOs();
      addToast('success', `BAPI_PO_CREATE sync complete — RFQ ${rfqId} converted to Purchase Order ${result.po.id}.`);
    } else {
      addToast('error', result.error || `Failed to award bid and convert RFQ ${rfqId} to a Purchase Order.`);
    }
    return result;
  };

  return (
    <PortalContext.Provider
      value={{
        activeTab,
        setActiveTab,
        state,
        profileHook,
        poHook,
        paymentHook,
        invoiceHook,
        rfqHook,
        dashboardHook,
        selectedRfqId,
        setSelectedRfqId,
        selectedPoId,
        setSelectedPoId,
        companyForm,
        setCompanyForm,
        // The registration form's saves, held to the supplier the form was
        // seeded for — use these, not profileHook's own (issue #373).
        saveRegistrationDraft: saveDraft,
        submitRegistrationForm: submitRegistration,
        bidPrices,
        setBidPrices,
        bidLeadTime,
        setBidLeadTime,
        bidRemarks,
        setBidRemarks,
        handleCompanySubmit,
        handleBidSubmit,
        handleCreateRFQ,
        handleReissueRFQ,
        handleCancelRFQ,
        handleResetDatabase,
        logout,
        awardVendorBidWrapper,
        addToast,
        notifications,
        markNotificationsRead,
        clearNotifications
      }}
    >
      {sessionPending ? null : children}
      <ToastNotification toasts={toasts} removeToast={removeToast} />
    </PortalContext.Provider>
  );
}

export function usePortal() {
  const context = useContext(PortalContext);
  if (context === undefined) {
    throw new Error('usePortal must be used within a PortalProvider');
  }
  return context;
}
