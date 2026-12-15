'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Building2, KeyRound, Mail, ArrowRight, Loader2, AlertCircle, MailCheck } from 'lucide-react';
import WorkspaceBrand from '@/components/portal/WorkspaceBrand';
import { AuthSplitLayout } from '@/components/portal/SignInHero';
import { useWorkspaceRealm } from '@/lib/workspace-realm';
import { currentSlug, withWorkspace } from '@/lib/workspace-slug';
import PasswordChecklist from '@/components/ui/PasswordChecklist';
import { validateField } from '@/features/profile/validation';
import { panOfGstin } from '@/lib/gstin';

export default function SignUpPage() {
  const router = useRouter();
  const { workspace, known, slug, selfRegistrationOpen, workspaceRequired } = useWorkspaceRealm();
  // Which workspace this registration joins, said in words. An unbranded tenant
  // is still a named one; only a screen that resolved no workspace at all names
  // none, and that screen does not offer the form (#255).
  const workspaceName = workspace?.companyName || null;
  const joining = workspaceName
    ? `This registration creates a supplier account in ${workspaceName}'s workspace on VendorConnect.`
    : null;
  const [companyName, setCompanyName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [gstin, setGstin] = useState('');
  // Characters 3–12 of a GSTIN are the PAN, so it is shown, not asked for
  // (issue #367). The API derives it again.
  const gstinProblem = gstin ? validateField('gstin', gstin) : '';
  const pan = gstin && !gstinProblem ? panOfGstin(gstin) : '';

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [submittedTo, setSubmittedTo] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('jwt_token');
      if (token) {
        router.push('/');
      }
    }
  }, [router]);

  const handleRegister = async (e) => {
    e.preventDefault();
    setError('');

    // The realm answer decides which workspace this account joins, so nothing
    // is posted before it arrives. Without it the screen cannot say whose
    // workspace the supplier would be joining, and that is the whole point of
    // naming it (#255).
    if (!known) {
      setError('Still working out which workspace this registration joins. Try again in a moment.');
      return;
    }

    // The registration form's own GSTIN rule, check character included — the
    // fast answer; the API applies it again.
    const problem = validateField('gstin', gstin);
    if (problem) {
      setError(problem);
      return;
    }

    setLoading(true);

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
      // Under account tenancy the link says which workspace this registers
      // into; under subdomain tenancy the address does and this is ignored.
      const response = await fetch(`${apiUrl}${withWorkspace('/auth/register', currentSlug())}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName,
          email,
          password,
          gstin: gstin.toUpperCase(),
        })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || Object.values(data.errors || {})[0] || 'Registration failed');
      }

      // No session comes back: the account exists once the emailed link is
      // followed. The answer is the same whether or not the address was already
      // known, so this screen says only what is true in both cases.
      setSubmittedTo(email);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  if (submittedTo) {
    return (
      <AuthSplitLayout>
        <WorkspaceBrand
          workspace={workspace}
          caption="Supplier registration"
          naming={workspaceName ? `Your registration was sent to ${workspaceName}'s workspace on VendorConnect.` : null}
        />
        <div role="status" className="flex items-start gap-2.5 rounded-md border border-success/30 bg-success-tint p-4 text-sm text-fg">
          <MailCheck className="mt-0.5 size-4 shrink-0 text-success" strokeWidth={1.5} aria-hidden="true" />
          <span>
            Check your email. If {submittedTo} can be registered, a confirmation link is on its way —
            open it and enter your password to finish creating your account.
          </span>
        </div>
        <div className="mt-6 pt-5 border-t border-border text-center">
          <Link href={withWorkspace('/sign-in', slug)} className="text-sm font-medium text-accent-text hover:underline">
            Back to sign in
          </Link>
        </div>
      </AuthSplitLayout>
    );
  }

  // Two reasons there is no form to fill in: no workspace resolved at all, so
  // the registration has nowhere to go and the API refuses it (#254); or a
  // resolved workspace that has closed self-service registration
  // (config/tenantSettings.js). Either way a supplier reads the reason instead
  // of posting into a guess.
  if (known && !selfRegistrationOpen) {
    return (
      <AuthSplitLayout>
        <WorkspaceBrand
          workspace={workspace}
          caption={workspaceRequired ? 'No workspace named' : 'Registration by invitation'}
          naming={workspaceName ? `${workspaceName}'s supplier workspace on VendorConnect.` : null}
        />
        <p className="text-center text-sm text-fg-muted">
          {workspaceRequired
            ? 'This address names no workspace, so there is nothing to register into. Registration starts from the link your buying organisation shares with its suppliers. Ask your contact there to send it — it brings you straight to onboarding.'
            : 'This workspace admits suppliers by invitation. Ask your contact in the buying organisation to send you one — the invitation link brings you straight to onboarding.'}
        </p>
        <div className="mt-6 pt-5 border-t border-border text-center">
          <Link href={withWorkspace('/sign-in', slug)} className="text-sm font-medium text-accent-text hover:underline">
            Back to sign in
          </Link>
        </div>
      </AuthSplitLayout>
    );
  }

  return (
    <AuthSplitLayout>
      {/* Whose front door this is (workspace-realm.js), named in words as well
          as in branding — the form below binds the account to it. */}
      <WorkspaceBrand workspace={workspace} caption="Supplier registration" naming={joining} />

      {/* Error Output */}
      {error && (
        <div role="alert" className="mb-4 flex items-start gap-2.5 rounded-md border border-danger/30 bg-danger-tint p-3 text-sm text-fg">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" strokeWidth={1.5} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Onboarding Form */}
      <form onSubmit={handleRegister} className="space-y-3.5">
        <div className="grid grid-cols-1 gap-3.5">
          {/* Company Name */}
          <div>
            <label className="label" htmlFor="signup-company">
              Company registered name
            </label>
            <div className="relative">
              <input id="signup-company"
                type="text"
                required
                disabled={loading}
                placeholder="Acme Manufacturing Ltd"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="h-10 rounded-xl pl-10 disabled:opacity-55"
              />
              <Building2 className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-fg-subtle" strokeWidth={1.5} aria-hidden="true" />
            </div>
          </div>

          {/* Email */}
          <div>
            <label className="label" htmlFor="signup-email">
              Corporate contact email
            </label>
            <div className="relative">
              <input id="signup-email"
                type="email"
                required
                disabled={loading}
                placeholder="partner@domain.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-10 rounded-xl pl-10 disabled:opacity-55"
              />
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-fg-subtle" strokeWidth={1.5} aria-hidden="true" />
            </div>
          </div>

          {/* Password */}
          <div>
            <label className="label" htmlFor="signup-password">
              Create password
            </label>
            <div className="relative">
              <input id="signup-password"
                aria-describedby="signup-password-rules"
                type="password"
                required
                minLength={10}
                disabled={loading}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-10 rounded-xl pl-10 disabled:opacity-55"
              />
              <KeyRound className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-fg-subtle" strokeWidth={1.5} aria-hidden="true" />
            </div>
            <PasswordChecklist value={password} id="signup-password-rules" />
          </div>

          {/* GSTIN, and the PAN it contains */}
          <div>
            <label className="label" htmlFor="signup-gstin">
              GSTIN number (India)
            </label>
            <input id="signup-gstin"
              type="text"
              required
              maxLength={15}
              disabled={loading}
              placeholder="27AAAAA1111A1ZW"
              value={gstin}
              onChange={(e) => setGstin(e.target.value.toUpperCase())}
              aria-describedby="signup-gstin-note"
              className="mono h-10 rounded-xl uppercase"
            />
            <p id="signup-gstin-note" className="mt-1 text-xs text-fg-muted">
              {pan
                ? <>PAN <span className="mono">{pan}</span>, read from your GSTIN.</>
                : gstin.length === 15 && gstinProblem
                  ? <span className="text-danger">{gstinProblem}</span>
                  : 'Your PAN is read from it.'}
            </p>
          </div>
        </div>

        <button
          type="submit"
          disabled={loading || !known}
          className="btn btn-v w-full h-10 rounded-full justify-center disabled:opacity-50 disabled:cursor-not-allowed mt-2"
        >
          {loading ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              <span>Creating your account…</span>
            </>
          ) : (
            <>
              <span>Create account</span>
              <ArrowRight className="size-4" />
            </>
          )}
        </button>
      </form>

      {/* Footer login redirect */}
      <div className="mt-6 pt-5 border-t border-border text-center">
        <p className="text-sm text-fg-muted">
          Already registered?{' '}
          <Link
            href={withWorkspace('/sign-in', slug)}
            className="text-accent-text hover:underline transition-colors duration-150 font-medium ml-1"
          >
            Sign in here
          </Link>
        </p>
      </div>
    </AuthSplitLayout>
  );
}
