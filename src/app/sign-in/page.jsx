'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Building2, KeyRound, ArrowRight, Loader2, AlertCircle, Eye, EyeOff } from 'lucide-react';
import WorkspaceBrand from '@/components/portal/WorkspaceBrand';
import { AuthSplitLayout } from '@/components/portal/SignInHero';
import { useWorkspaceRealm } from '@/lib/workspace-realm';
import { rememberWorkspace, forgetStoredWorkspace, withWorkspace } from '@/lib/workspace-slug';
import { forgetWhoami } from '@/lib/whoami';
import { clearPortalStorage, enterSession } from '@/lib/session';

export default function SignInPage() {
  const router = useRouter();
  const { workspace, slug, selfRegistrationOpen, workspaceRequired } = useWorkspaceRealm();
  // Which front door this is, in words. A supplier should know whose portal
  // they are signing in to even when that tenant has set no logo (#255); an
  // address that resolved no workspace says so rather than looking neutral.
  const naming = workspace?.companyName
    ? `Sign in to ${workspace.companyName}'s supplier workspace on VendorConnect.`
    : null;
  const [vendorIdOrEmail, setVendorIdOrEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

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
      <div style={{ maxWidth: 400, marginInline: 'auto' }}>
      {/* Whose front door this is (workspace-realm.js) */}
      <WorkspaceBrand workspace={workspace} caption="Vendor Portal · VendorConnect" naming={naming} layout="row" />

      <h1 className="text-[28px] leading-[1.1] font-bold tracking-[-0.015em] text-fg sm:text-[32px]">Welcome back</h1>
      <p className="mt-1 mb-5 text-[15px] text-fg-muted">Log in to your vendor account</p>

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
          <label className="label mb-1! text-[14px]! font-semibold! text-fg!" htmlFor="signin-identifier">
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
              className="auth-field disabled:opacity-55" style={{ height: 44, fontSize: 15 }}
            />
            <Building2 className="absolute left-5 top-1/2 -translate-y-1/2 size-[18px] text-fg-muted" strokeWidth={1.5} aria-hidden="true" />
          </div>
        </div>

        <div>
          <div className="flex justify-between items-center mb-1">
            <label className="label mb-0 text-[14px]! font-semibold! text-fg!" htmlFor="signin-password">
              Password
            </label>
            <Link
              href={withWorkspace('/forgot-password', slug)}
              className="text-[13px] font-bold text-accent-text hover:opacity-80 transition-opacity duration-150"
            >
              Forgot password?
            </Link>
          </div>
          <div className="relative">
            <input id="signin-password"
              type={showPassword ? 'text' : 'password'}
              required
              disabled={loading}
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="auth-field pr-14! disabled:opacity-55" style={{ height: 44, fontSize: 15 }}
            />
            <KeyRound className="absolute left-5 top-1/2 -translate-y-1/2 size-[18px] text-fg-muted" strokeWidth={1.5} aria-hidden="true" />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              className="absolute right-3 top-1/2 grid size-9 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-fg-muted hover:bg-hover hover:text-fg"
            >
              {showPassword ? <EyeOff className="size-5" strokeWidth={1.5} aria-hidden="true" /> : <Eye className="size-5" strokeWidth={1.5} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="btn auth-go w-full justify-center disabled:opacity-50 disabled:cursor-not-allowed" style={{ height: 46, fontSize: 16 }}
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
      <div className="mt-5 border-t border-border pt-4 text-center">
        {selfRegistrationOpen ? (
          <p className="text-[14px] leading-relaxed text-fg-muted">
            New supplier?{' '}
            <Link
              href={withWorkspace('/sign-up', slug)}
              className="link-arrow text-accent-text transition-colors duration-150 font-medium ml-1"
            >
              Register profile
            </Link>
          </p>
        ) : workspaceRequired ? (
          <p className="text-[14px] leading-relaxed text-fg-muted">
            New supplier? Use the registration link your buyer sent you.
          </p>
        ) : (
          <p className="text-[14px] leading-relaxed text-fg-muted">
            This workspace admits suppliers by invitation. Contact your buyer for an invite.
          </p>
        )}
      </div>
      </div>
    </AuthSplitLayout>
  );
}
