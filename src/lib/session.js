'use client';

import { forgetStoredWorkspace } from './workspace-slug';
import { forgetWhoami } from './whoami';
import { clearPortalStorage } from './session-storage';

// Ending and starting a portal session, in one place (issue #373).
//
// Everything a supplier sees is held in two places that outlive a sign-out
// unless something clears them: localStorage (lib/session-storage.js), and the
// React state in PortalProvider, which wraps every page and so survives a
// client-side navigation. Sign-out used to remove three keys and
// `router.push('/sign-in')` — so the next supplier to sign in on that tab was
// handed the previous one's registration form, bank details included, and its
// autosave wrote them into the new supplier's record.
//
// So a session ends, and starts, with a full page load rather than a
// client-side navigation: the one reliable way to drop every hook's in-memory
// state at once, including state added later by code that never heard of this
// file.

export { clearPortalStorage };

// A seam for tests, which cannot perform a real page load.
let navigate = (path) => window.location.assign(path);
export const setNavigateForTests = (fn) => { navigate = fn; };

/**
 * Signs out: clears what this browser holds for the session, then loads `path`
 * afresh so no in-memory state survives.
 */
export const endSession = (path = '/sign-in') => {
  if (typeof window === 'undefined') return;
  clearPortalStorage();
  forgetStoredWorkspace();
  forgetWhoami();
  navigate(path);
};

/**
 * Enters a freshly signed-in session by a full page load into `path`, so
 * nothing an earlier session left in memory on this tab is shown to it.
 */
export const enterSession = (path) => {
  if (typeof window === 'undefined') return;
  navigate(path);
};
