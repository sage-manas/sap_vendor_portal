'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Building2, KeyRound, ArrowRight, Loader2, AlertCircle } from 'lucide-react';
import WorkspaceBrand from '@/components/portal/WorkspaceBrand';
import { AuthSplitLayout } from '@/components/portal/SignInHero';
import { useWorkspaceRealm } from '@/lib/workspace-realm';
import { rememberWorkspace, forgetStoredWorkspace, withWorkspace } from '@/lib/workspace-slug';
import { forgetWhoami } from '@/lib/whoami';
import { clearPortalStorage, enterSession } from '@/lib/session';

export default function SignInPage() {
  const router = useRouter();
  const { workspace, known, slug, selfRegistrationOpen, workspaceRequired } = useWorkspaceRealm();
  // Which front door this is, in words. A supplier should know whose portal
  // they are signing in to even when that tenant has set no logo (#255); an
  // address that resolved no workspace says so rather than looking neutral.
  const naming = workspace?.companyName
    ? `Sign in to ${workspace.companyName}'s supplier workspace on VendorConnect.`
    : known && workspaceRequired
      ? 'This address names no workspace. Your account decides which workspace you sign in to.'
      : null;
  const [vendorIdOrEmail, setVendorIdOrEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('jwt_token');
      if (token) {
        // Only a supplier login cached a vendor profile — tenant staff
        // belong on the back office, not the supplier portal home.
        router.push(localStorage.getItem('sap_vendor_profile_data') ? '/' : '/workspace');
      }
    }
  }, [router]);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (!vendorIdOrEmail || !password) {
      setError('Please enter both credentials.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
      const response = await fetch(`${apiUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendorIdOrEmail, password })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || data.errors?.vendorIdOrEmail || data.errors?.password || 'Authentication failed');
      }

      // Save the token. Tenant staff (client_admin/buyer/finance) get back
      // `user`, not `vendor` — only a supplier login carries a vendor profile
      // to cache, and only a supplier belongs on the supplier portal home.
      // Whatever an earlier session cached here is not this account's — a
      // session that expired, or a tab closed without signing out, leaves it.
      clearPortalStorage();
      localStorage.setItem('jwt_token', data.token);
      forgetWhoami();
      // One address for every tenant: the account has just told us whose
      // workspace this is, so the pages after sign-in can wear its branding.
      if (data.workspace?.slug) rememberWorkspace(data.workspace.slug);
      else forgetStoredWorkspace();

      // A full page load into the new session, not router.push: anything an
      // earlier session on this tab left in memory — another supplier's form,
      // orders, payments — must not be shown to this one (issue #373).
      if (data.vendor) {
        localStorage.setItem('clerk_user_id', data.vendor.vendorId);
        localStorage.setItem('sap_vendor_profile_data', JSON.stringify(data.vendor));
        enterSession('/');
      } else {
        enterSession('/workspace');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthSplitLayout>
      {/* Whose front door this is (workspace-realm.js) */}
      <WorkspaceBrand workspace={workspace} caption="Supplier portal · VendorConnect" naming={naming} />

      {/* Form Error Message */}
      {error && (
        <div role="alert" className="mb-5 flex items-start gap-2.5 rounded-md border border-danger/30 bg-danger-tint p-3 text-sm text-fg">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" strokeWidth={1.5} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Login Form */}
      <form onSubmit={handleLogin} className="space-y-4">
        <div>
          <label className="label" htmlFor="signin-identifier">
            Supplier ID or registered email
          </label>
          <div className="relative">
            <input id="signin-identifier"
              type="text"
              required
              disabled={loading}
              placeholder="VND-40012 or you@firm.com"
              value={vendorIdOrEmail}
              onChange={(e) => setVendorIdOrEmail(e.target.value)}
              className="h-10 rounded-xl pl-10 disabled:opacity-55"
            />
            <Building2 className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-fg-subtle" strokeWidth={1.5} aria-hidden="true" />
          </div>
        </div>

        <div>
          <div className="flex justify-between items-center mb-1.5">
            <label className="label mb-0" htmlFor="signin-password">
              Password
            </label>
            <Link
              href={withWorkspace('/forgot-password', slug)}
              className="text-xs font-semibold text-accent-text hover:opacity-80 transition-opacity duration-150"
            >
              Forgot password?
            </Link>
          </div>
          <div className="relative">
            <input id="signin-password"
              type="password"
              required
              disabled={loading}
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-10 rounded-xl pl-10 disabled:opacity-55"
            />
            <KeyRound className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-fg-subtle" strokeWidth={1.5} aria-hidden="true" />
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="btn btn-v w-full h-10 rounded-full justify-center disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              <span>Signing in…</span>
            </>
          ) : (
            <>
              <span>Sign in</span>
              <ArrowRight className="size-4" />
            </>
          )}
        </button>
      </form>

      {/* Footer onboarding links. A workspace that admits suppliers by
          invitation only has no register link to offer. */}
      <div className="mt-6 border-t border-border pt-5 text-center">
        {selfRegistrationOpen ? (
          <p className="text-sm text-fg-muted">
            New supplier?{' '}
            <Link
              href={withWorkspace('/sign-up', slug)}
              className="text-accent-text hover:underline transition-colors duration-150 font-medium ml-1"
            >
              Register profile
            </Link>
          </p>
        ) : workspaceRequired ? (
          <p className="text-sm text-fg-muted">
            New supplier? Use the registration link your buyer sent you.
          </p>
        ) : (
          <p className="text-sm text-fg-muted">
            This workspace admits suppliers by invitation. Contact your buyer for an invite.
          </p>
        )}
      </div>
    </AuthSplitLayout>
  );
}
