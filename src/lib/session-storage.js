// What this browser holds for a portal session, and how to drop all of it
// (issue #373). Its own module, with no imports, so api-client.js can use it
// without a cycle through whoami.js — see lib/session.js for the rest.
//
// Every supplier record cached in localStorage is under a `sap_vendor_` key:
// the profile, POs, GRNs, ASNs, invoices, payments, RFQs, a quote draft. Sign-out
// used to remove three named keys and leave the rest for the next supplier on
// the same browser. Clearing by prefix also catches a cache added later.

const SUPPLIER_CACHE_PREFIX = 'sap_vendor_';
const SESSION_KEYS = ['jwt_token', 'clerk_user_id'];

/** Removes the session token and every cached supplier record. */
export const clearPortalStorage = () => {
  if (typeof window === 'undefined') return;
  try {
    for (const key of SESSION_KEYS) localStorage.removeItem(key);
    // Collected first: removing while indexing shifts the keys.
    const cached = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(SUPPLIER_CACHE_PREFIX)) cached.push(key);
    }
    for (const key of cached) localStorage.removeItem(key);
  } catch {
    // Storage blocked (private mode, a policy): there is nothing to clear.
  }
};
