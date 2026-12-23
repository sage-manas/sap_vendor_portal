# PROJECT CONTEXT — VendorConnect / SAP Vendor Portal

> **Purpose of this file.** A single, self-contained reference that gives any developer or AI agent the *complete* mental model of this project — architecture, data model, every module, every API endpoint, the SAP-simulation design, conventions, and known gotchas — **without needing the codebase open**. Read this top to bottom and you can navigate, extend, or debug the system.
>
> **Last synced with code:** 2026-12-14 — a documentation audit against the code at commit
> `fd85d27`. It corrected: the versions in §2; local-setup notes in §3 (Node 25+, npm install
> scripts); the removed auto-approve timer (§7.1, §13); the job worker (§5.7); the frontend
> chrome, which moved to `src/components/shell/` (§8.2, §8.5); the session-isolation fix of
> issue #373 (§8.3, §8.6, §8.7); the tenant-filled supplier profile of issue #369 (§7.1, §8.9);
> current test counts (§10); and references to docs that were deleted (§1, §5.6, §11, §12).
> `DECISIONS.md` is current through ADR-0049.
>
> **Previous sync:** 2026-09-27 — a large go-live remediation pass (issues #107–#120,
> plus untracked fixes) landed since the sync before it. Highlights: RFQs SAP raises directly
> (ME41) are now **discovered** into the portal, not portal-authored only (§5.6, §6); a
> supplier can **propose** an invoice-plan date change for a buyer to approve/reject, on top
> of the buyer's existing direct edit (§6 `InvoicePlan`); a bank-change approval no longer
> shows as applied until SAP actually holds it (§6 `Vendor`, §5.6); goods receipts SAP posted
> with no portal ASN behind them are reconciled in (§6 `GRN`); `?page`/`?limit` are capped and
> validated everywhere; the `storageMb` plan limit is now actually enforced (§5.7); asset-PO
> line values no longer drop SAP's price-unit divisor; client error responses no longer leak
> internal exception text; the test suites' database-isolation guard (issue #107) was
> hardened twice more after a real incident wiped the development database (§10); and the
> app's Google-hosted fonts were replaced with self-hosted files (§8.2) after a CI build broke
> on the network fetch. At that sync no ADR had been written for any of this (the newest was
> then ADR-0042); the RFQ-discovery and bank-change-gating changes are still flagged in §5.6
> rather than given invented ADR numbers. Before that: 2026-09-17 (asset PO
> creation — ADR-0042, §5.6 — and the invoicing-plan write contract with plan-number
> discovery — ADR-0041); 2026-09-12 (QA remediation: sealed-tender fixes, `trust proxy`, CORS
> gating, the document-counter allocator, and the frontend test harness + Playwright suite —
> see §10). If code and this file disagree, the code wins — but please update this file.
>
> ⚠️ **This app is now multi-tenant** (SaaS Phase 1 complete). Every tenant-scoped query
> runs inside a bound tenant context or it *throws*. Read §5.5 before writing any backend
> code; the decisions live in `DECISIONS.md`. (The SaaS plan, `SAAS_IMPLEMENTATION_PLAN.md`,
> was removed from the repository after it was carried out — `git show 8d0381d:SAAS_IMPLEMENTATION_PLAN.md`.) Operational concerns — plan limits, billing, rate limits, structured
> logging, backups — are §5.7.

---

## 0. TL;DR

**VendorConnect Portal** is a full-stack, SAP-integrated **supplier self-service platform** for Indian manufacturing procurement. It digitizes the entire **Procure-to-Pay (P2P)** lifecycle — vendor onboarding → RFQ/bidding → PO → dispatch (ASN) → goods receipt (GRN) → invoice (MIRO) → payment (F110) — and surfaces every step as **simulated SAP BAPI/RFC/OData/IDoc payloads** in a live console.

- **Frontend:** Next.js 16 (App Router) + React 19 + Tailwind CSS v4, one client-side SPA shell. `src/`
- **Backend:** Express 5 REST API + Socket.io + PostgreSQL (Prisma). `backend/`
- **Auth:** JWT (bcrypt password hashing), **six roles across three planes** — `super_admin`/`sap_manager` (platform) · `client_admin`/`buyer`/`finance` (tenant) · `vendor` (supplier) — **tenant-scoped**: the token carries `clientId` + `roleScope`. There is no `admin` role any more.
- **Three front ends, one app:** the supplier portal (`/`), the platform console (`/platform`, §8.8) and the tenant back office (`/workspace`, §8.9). Each has its own layout, session and permission-filtered nav registry; they share the design system.
- **Multi-tenant:** every business document belongs to a `Client` tenant; isolation is enforced by a Prisma Client extension, not by convention (§5.5).
- **SAP is simulated** — no real RFC connection. "SAP sync" = writing `SapLog` records + `setTimeout`-driven fake GRN/payment runs. This is intentional and clearly boundaried in code.
- **Two separate npm packages** with two separate test suites: root (frontend, Vitest) and `backend/` (Jest + Supertest, against a real Postgres instance — `tests/setup.js` resets it between tests, see §10).

> ⚠️ **AGENTS.md warning (repo-wide):** This is a *modified* Next.js 16 — APIs/conventions may differ from training data. Before writing Next.js code, read the relevant guide under `node_modules/next/dist/docs/`.

---

## 1. Repository Layout (top level)

```
sap_vendor_portal/
├── src/                     ← Next.js frontend (App Router SPA)
├── backend/                 ← Express + Prisma/Postgres API server (own package.json)
├── public/                  ← static assets
├── deploy/                  ← ecosystem.config.js (PM2) and deploy tooling — `deploy.sh` now runs `npm ci --include=dev` → `prisma generate` → build → **`prisma migrate deploy`**, in that order, so a failed build stops the release before touching the database or restarting a process (it didn't run migrations at all before; the first release with a schema change would have restarted the API against a database missing the new columns)
├── docs/                    ← runbooks (docs/runbooks/) and forward-looking engineering plans
├── docker-compose.yml       ← local Postgres service matching DATABASE_URL
├── .github/workflows/test.yml ← CI: runs BOTH frontend + backend test suites
├── AGENTS.md / CLAUDE.md    ← agent instructions (CLAUDE.md just @-includes AGENTS.md)
├── DECISIONS.md             ← the ADR log — every numbered decision cited elsewhere in this file
├── claude/DESIGN.md         ← reference for the retired "Cream & Coral" system (current system: §11)
├── SERVER_SETUP_QUICK_READ.md ← deploy/ops reference (plus docs/runbooks/)
├── README.md                ← short project readme: what it is, how to run it locally
├── package.json             ← FRONTEND package (Next, React, Vitest, Playwright)
├── next.config.ts           ← reactCompiler: true
├── components.json          ← shadcn/ui registry config
├── vitest.config.mjs        ← frontend test config (src/**/*.test.{js,jsx})
├── tsconfig.json, eslint.config.mjs, postcss.config.mjs
└── .cursor/ .gemini/ .impeccable/ ← "impeccable" design-linter tool skill (dev tooling, ignorable)
```

`backend/logs/` and `backend/uploads/` **were** committed artifacts (winston logs / an uploaded PDF) — already `.gitignore`d but committed before that rule existed. A repo-hygiene pass (deploy fix, below) purged them from the git index along with a Windows-built `backend/node_modules` that had also been committed, ~860k deletions in one commit; none of the three is application source and none is expected to reappear. The old `mongodb_data/` (a committed local MongoDB data dir) was removed once the Postgres migration was confirmed complete; nothing recreates it. `src/app/fonts/` holds the self-hosted Inter variable `.woff2` (one file, Latin Extended and ₹ included) and its OFL licence (§8.2, §11); `docs/abap-requests/` holds endpoint specs handed to the SAP team for not-yet-implemented writes (currently `inbound-delivery.md` and `zpo_grn_vendor-party-fields.md`; the earlier `vendor-bank-update.md`, §5.6/§6, was removed in `a444deb` — `git show a444deb^:docs/abap-requests/vendor-bank-update.md`).

**Two `package.json` files:** the root one is the frontend's and lists only what the Next app imports (plus dev tooling). The backend runs from `backend/package.json` with its own `node_modules`; `backend/tests/dependency-hygiene.test.js` keeps API dependencies out of the root file. When touching the API, use `backend/`.

---

## 2. Tech Stack

| Layer | Choice | Version | Notes |
|---|---|---|---|
| Frontend framework | Next.js (App Router) | 16.5.1 | `reactCompiler: true`; **modified** per AGENTS.md |
| UI runtime | React / React DOM | 19.3.1 | React Compiler auto-memoization |
| Styling | Tailwind CSS | v4 | `@tailwindcss/postcss`; tokens in `globals.css` |
| UI primitives | shadcn/ui + `@base-ui/react` | — | only `button.tsx` is a shadcn primitive; most UI is hand-rolled in `src/components/ui/` |
| Icons | lucide-react | ^1.89 | |
| QR (MFA enrolment) | qrcode | ^1.5 | renders the operator's TOTP `otpauth://` URI client-side in `PlatformGate.jsx` so the secret never leaves the browser |
| Charts | recharts | ^3.11 | analytics/performance; shared chart components and theming in `src/components/ui/charts.jsx` |
| Realtime (client) | socket.io-client | ^4.8 | `src/lib/socket.js` |
| Frontend tests | Vitest | ^4.1 | `npm test` at root |
| Backend framework | Express | ^5.2 | v5 async error propagation |
| DB / ORM | PostgreSQL / Prisma | `@prisma/client` ^6.16 | `backend/prisma/schema.prisma`; `db/prisma.js` is the single client |
| Realtime (server) | socket.io | ^4.8 | per-vendor rooms + `procurement` room |
| Auth | jsonwebtoken + bcryptjs | ^9 / ^3 | 30-day JWT default |
| Validation | zod | ^4 | `backend/validators/*` via `validate` middleware |
| Security | helmet, cors, express-rate-limit, express-mongo-sanitize, hpp, compression | — | see `server.js`. `express-mongo-sanitize` is kept post-migration — despite the name it's a generic `$`/`.`-key stripper on request bodies, not Mongo-specific |
| Logging | winston + winston-daily-rotate-file, morgan | — | `backend/logs/` |
| PDF | pdfkit | ^0.21 | statement / invoice PDFs (`reports.controller`) |
| Uploads | multer | ^2.1 | `backend/uploads/` |
| Backend tests | jest + supertest, against a real Postgres instance | — | `backend` package; `NODE_ENV=test`, `--forceExit`; `tests/setup.js` resets between tests (§10) |
| Node | v24 (CI) | | CI pins 24. Node 25+ also runs the app, but see §3 for the frontend-test flag it needs. |

---

## 3. How to Run

**Backend** (`cd backend`): copy `.env.example` → `.env`, set `DATABASE_URL` (`docker compose up -d postgres` at repo root starts a matching local instance), run `npx prisma migrate deploy` (or `migrate dev` for a fresh schema change), then `npm install` → `npm run dev` (nodemon, port **5000**) or `npm start`. **Also start the job worker in a second terminal: `npm run dev:jobs` (or `npm run jobs`).** Goods receipts, payment runs and SAP sweeps are completed by `jobs/worker.js`, not the API — without it a shipped order never gets a GRN and an invoice is never paid. (The worker used to exit silently after its first tick when run on its own; `run({ standalone: true })` keeps its timer referenced.) Tests: `npm test` — it runs against a **separate** database (`TEST_DATABASE_URL`, or `DATABASE_URL`'s name plus `_test`) and refuses to touch the development one, because it deletes every row; `pretest` creates and migrates it for you.

**Frontend** (repo root): `npm install` → `npm run dev` (Next dev, port **3000**). Build: `npm run build`. Tests: `npm test` (Vitest). Lint: `npm run lint`.

Frontend talks to backend via `NEXT_PUBLIC_API_URL` (default `http://localhost:5000/api`). Socket connects to the same host with `/api` stripped.

**Demo data:** `npm run seed:demo` in `backend/` creates tenant `CLT-0001` (slug `legacy`) with a supplier, a client admin, a buyer and a finance user (all `Demo@12345`; the script prints the emails). `npm run seed:platform-admin -- --email <address>` creates a platform operator for `/platform` and prints a one-time password. Without Docker, a native PostgreSQL 16 works: create the role `sap_portal` (password `sap_portal_dev`, with `CREATEDB` so the test database can be created) and the database `sap_vendor_portal`, to match `backend/.env.example`.

**Local toolchain gotchas** (found setting up a Windows machine on 2026-12-14):
- **Node 25 and later:** Node's own experimental `localStorage` global hides jsdom's, and every frontend test fails at `localStorage.clear()`. Run the suite with `NODE_OPTIONS=--no-experimental-webstorage npm test`, or use Node 24 as CI does. The app itself is not affected.
- **npm 11.21 and later** skips package install scripts that are not approved, including Prisma's. After `npm ci` in `backend/`, run `npx prisma generate` yourself (or approve the scripts with `npm install-scripts approve`).
- `tests/statement-timeout.test.js` ("resetDatabase() surfaces the blocker…") failed every time on that machine with a native Windows PostgreSQL, while CI passes it. It tests a diagnostic in the test harness, not application behaviour.

**CI:** `.github/workflows/test.yml` runs both suites on PRs and pushes to `master`. `.github/workflows/audit.yml` runs `npm audit --audit-level=high` against both lockfiles on every PR, push and weekly, and `.github/dependabot.yml` opens weekly update PRs (Next and Prisma majors are ignored on purpose: those are deliberate migrations). The root `package.json` lists only what the Next app imports; the API's runtime dependencies live in `backend/package.json` only (`backend/tests/dependency-hygiene.test.js`). `backend/package.json` carries one `overrides` entry, `deepmerge-ts`, because the Prisma 6 CLI pins a 7.x with an advisory; drop it when Prisma is next upgraded.

---

## 4. Environment Variables (`backend/.env`)

| Var | Purpose |
|---|---|
| `PORT` | API port (default 5000) |
| `DATABASE_URL` | Postgres connection string for Prisma (`backend/db/prisma.js`, `backend/prisma/schema.prisma`). `docker compose up -d postgres` (repo root) starts a matching local instance. **Strictly required** — the app refuses to start without it (`config/validateEnv.js`). |
| `FRONTEND_URL`, `ALLOWED_ORIGINS` | CORS allowlist. Outside production any loopback origin (`localhost`, `127.0.0.1`, `[::1]`) on any port is also allowed; under `NODE_ENV=production` these two variables are the *only* accepted origins. One predicate in `config/corsOrigins.js` serves Express CORS, Socket.io CORS and the helmet CSP `connect-src`. CORS also sets `exposedHeaders: ['Content-Disposition']` (issue #110) — without it the browser withholds that header from JS even though the server sends it correctly, so every download in the app (RFQ exports, statements, invoice PDFs, uploads, the platform tenant export) used to save under a generic filename with no extension; `src/lib/api-client.js`'s `getBlob()` now warns loudly if this regresses. |
| `NODE_ENV` | `development` \| `test` \| `production`. Gates rate limiting, mailer transport selection, and the dev-only "Reset ERP Database" UI. |
| `JWT_SECRET` | JWT signing key, HS256 only (`utils/authToken.js` pins the algorithm). Falls back to `'secret'` outside production; **required in production, 32+ characters**, or boot fails. |
| `INTERNAL_KEY` | Authenticates the loopback relay the job worker uses to ask the API to emit Socket.io events (`utils/internalAuth.js`, compared in constant time). **Required in production, 32+ characters and different from `JWT_SECRET`**; the API and the worker must carry the same value. Dev/test derive one from `JWT_SECRET`. |
| `JWT_EXPIRES_IN` | default `30d` |
| `STORAGE_DRIVER`, `S3_*`, `STORAGE_SSE`, `SIGNED_URL_TTL_SECONDS` | Where uploaded documents live (`backend/storage/`). `local` (dev default) keeps files under `backend/uploads/`; `s3` uses any S3-compatible bucket, private, encrypted at rest (SSE-S3 or KMS), keyed `<clientId>/<vendorId>/<uuid>`, and handed out only as presigned URLs from `GET /api/uploads/:id/link` (default 120 s, max 900). Production refuses to boot on `local` unless `STORAGE_ALLOW_LOCAL=true`. A `Document` remembers its `storageDriver`, so rows not yet moved by `scripts/migrate-uploads-to-object-storage.js` keep working. Runbook: `docs/runbooks/object-storage.md`. |
| `MASTER_KEY` | encrypts secrets at rest via `utils/secretBox.js` (operator MFA secrets now, SAP credentials in Phase 4). 32 bytes as hex/base64, or any passphrase. **Required in production**; dev/test derive one from `JWT_SECRET`. Rotating it makes existing ciphertext unreadable. |
| `ADMIN_BOOTSTRAP_EMAILS` | **Removed (ADR-0009).** If it is still set, the server refuses to start. Provision staff with `npm run seed:platform-admin` + the invitation flow. |
| `MAIL_TRANSPORT` | `smtp` \| `log` \| `memory`. Defaults: smtp in production, memory under test, log in development. Production accepts only `smtp`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE`, `MAIL_FROM` | nodemailer SMTP config. `SMTP_HOST` is required whenever the transport is smtp. |
| `MAIL_DEBUG_BODY` | `true` prints email bodies to the log. Development only — bodies carry reset tokens and temporary passwords. |
| `PLATFORM_ADMIN_EMAIL` / `_NAME` / `_PASSWORD` | optional inputs to `scripts/seed-platform-admin.js` (CLI flags take precedence). |
| `DEFAULT_CLIENT_SLUG` | tenant an unauthenticated request registers into when no subdomain/`x-client-slug` says otherwise. **Unset, there is no such tenant** — the request names no workspace and signed-out routes answer 404 (ADR-0046). Set it to `legacy` (= `CLT-0001`) for a single-tenant deployment or local `subdomain` development; `validateEnv` warns at boot if neither this nor `PORTAL_BASE_DOMAIN` is set. |
| `TEST_DATABASE_URL` | Where the Jest and Playwright suites run. Both **refuse** to run against `DATABASE_URL` (issue #107): they delete every row and rewrite tenant SAP configuration. Unset, it is `DATABASE_URL`'s database name plus a `_test` suffix; `npm run test:db:setup` in `backend/` creates and migrates it. Derivation and the guard live in `backend/config/testDatabase.js`. |
| `SAP_ALLOWED_PRIVATE_HOSTS` | Comma-separated hostnames, IPs or CIDR ranges (prefix /8+ for IPv4) of an **on-premises SAP** on a private address. `sap/networkGuard.js` refuses loopback, private, CGNAT and link-local targets for every SAP request, resolved at call time; this is the only way to permit a private one. The link-local/metadata range (169.254.0.0/16, fd00:ec2::/32) is refused even if listed. Unset by default — a cloud or public SAP needs nothing. |
| ~~`SAP_MOCK_MODE`~~ | **Removed.** It selected nothing — the driver is per tenant, from the `SapConnection` row (§5.6) — but `/api/health` reported it as if it did, so a deployment talking to a real SAP could answer "Mock Mode". |
| `GSTIN_PAN_VERIFY_MOCK_MODE` + `_API_URL` / `_API_KEY` | KYC verification mock vs live (see `services/verification.service.js`) |
| `LOG_LEVEL` | winston level |
| `TRUST_PROXY_HOPS` | reverse-proxy hops in front of the API; unset means `loopback` (the shipped nginx on the same host). See `config/trustProxy.js` — never `true`, which would let a client spoof `X-Forwarded-For`. |
| `UPLOAD_DIR`, `MAX_FILE_SIZE_MB` | multer config |
| `CLERK_*`, `MONGO_URI`, `ADMIN_BOOTSTRAP_EMAILS` | **Retired — the server refuses to boot if any is set** (`config/validateEnv.js`). Clerk was the original auth plan, replaced by local JWT (`clerkId`/`clerkUserId` names survive as legacy identifiers); `MONGO_URI` predates the Postgres migration and is now `DATABASE_URL`. |
| `TENANT_RATE_LIMIT_MAX` | per-tenant request cap, default 300/minute (`middleware/rateLimiter.js` `tenantLimiter`, §5.7). Disabled under `NODE_ENV=test`. |
| `BILLING_PROVIDER` | selects the billing provider, default `null` (logs and no-ops). See `services/billing.service.js`, §5.7. |
| `BACKUP_DRILL_DIR` | where `scripts/backup-restore-drill.js` writes its JSON dump. Defaults to `backend/backups/drill-<timestamp>/`. |

Frontend uses `NEXT_PUBLIC_API_URL` only.

---

## 5. Domain Model & the P2P Lifecycle

The whole app models one pipeline. Each stage produces a Postgres row and emits SAP log(s):

```
Vendor onboarding → RFQ (bidding) → award → Purchase Order → ASN (dispatch)
   → GRN (goods receipt) → Invoice (MIRO) → Payment (F110 / UTR)
```

**SAP transaction-code mapping** (simulated, surfaced in UI/logs):
ME41 create RFQ · ME47 submit quotation · ME48 evaluate · ME58 award→PO · MIGO/MB01 goods receipt · MIRO invoice verification · F110 payment run · FBL1N ledger clearing · XK01/FI02 vendor master. **The portal writes only the vendor master (XK01) and sourcing documents; MIGO, MIRO and F110 are read, never posted.**

**Two deferred SAP answers — driver behaviour run by the job worker, not controller timers** (see §5.6; the contract marks exactly `awaitGoodsReceipt` and `awaitPaymentRun` as `deferred`):
- After an **ASN is submitted** (and approved, when the workspace requires ASN approval) → the MIGO goods receipt; on the mock driver after `timings.goodsReceiptMs` (default 10s). This creates a GRN and emits `grn:received`.
- After an **invoice exists** → the F110 payment run; on the mock driver after `timings.paymentRunMs` (default 12s). This creates a Payment and emits `payment:cleared`. The portal no longer submits invoices: `jobs/handlers/sweepInvoices.js` discovers the MIRO document AP posted, and `awaitPaymentRun`/`sweepPayments.js` settle it.

Both timings default to **0ms under test**, are configurable per tenant on `SapConnection.config.timings`, and live in `sap/drivers/mock.driver.js`. There is no `setTimeout` left in any controller for SAP work. **Registration submit no longer triggers anything in SAP:** a tenant user approves the supplier (§7.1). The mock driver still offers a `timings.vendorApprovalMs` field in its config form, but nothing reads it.

The frontend `portal-context.js` also sets fallback refresh `setTimeout`s (~11s / ~13s) explicitly commented `// MOCK —` so they aren't mistaken for real polling.

---

### 5.5 Multi-tenancy (read this before touching the backend)

Every business document belongs to a **tenant** (`Client`, e.g. `CLT-0001`). Three
mechanisms enforce it; none of them is optional:

1. **Tenant context** (`utils/tenantContext.js`) — an `AsyncLocalStorage` store.
   `protect` binds the authenticated account's `clientId` for the whole request.
   Out-of-request work (scripts, jobs) must re-bind it itself with
   `runWithTenant(clientId, fn)`. Deferred SAP answers no longer do this by hand — the
   adapter wrapper re-binds the tenant before calling the handler (§5.6).
2. **Tenant extension** (`db/tenantExtension.js`, a Prisma Client extension) — applied to
   every tenant-scoped model listed in `TENANT_SCOPED_MODELS` (mirrors
   `config/tenantModels.js` plus the relational child/line-item tables the Mongoose
   version didn't have, e.g. `RfqItem`, `PurchaseOrderItem`). Auto-injects `clientId` into
   `findMany`/`findFirst`/`updateMany`/`deleteMany`/`count`/`aggregate`/`groupBy`,
   auto-stamps it on `create`, ignores caller-supplied `clientId`, and **throws
   `MissingTenantContextError` when nothing is bound**. `Client`, `AuditLog`,
   `SapConnection`, `SapConnectionAudit` and `PlatformUser` are deliberately absent —
   no plugin was ever applied to them under Mongoose either. **Nested writes bypass the
   extension** (a nested `create` on a relation doesn't re-enter it) — a child row must
   either carry `clientId` explicitly in the nested payload or be written as a top-level
   call.
3. **Socket rooms** — `client:{clientId}:vendor:{vendorId}` and
   `client:{clientId}:procurement`. The handshake requires a JWT carrying a `clientId`;
   `emitToVendor(io, clientId, vendorId, …)` and `emitToProcurement(io, clientId, …)` take
   it as a required argument.

**The escape hatch** is `withoutTenantScope(fn)` — deliberately greppable, for
platform-plane work and the handful of pre-authentication lookups (login, register,
password reset, `protect`'s own account lookup) that must run before a tenant is known.
Never call it from a tenant endpoint.

**Gotcha that will bite you:** a Prisma query is a lazily-started `PrismaPromise`, so it
must be *awaited* inside the context — returning one un-awaited executes it after the
store has unwound and the tenant filter is lost. `runWithTenant`/`withoutTenantScope`
await their callback for exactly this reason; if you write your own wrapper, do the same.

**JWT** now carries `clientId` and `roleScope` (plane). **Roles → planes live in one
registry**, `config/roles.js` — never inline a role list. Platform-plane accounts are
rejected at tenant endpoints with 403 before any query runs.

**Cross-tenant reads answer 404, never 403** — the API must not confirm another tenant's
document exists.

**Migration:** `npm run migrate:tenancy` (`:dry` for a dry run) creates `CLT-0001 "Legacy"`,
back-fills every existing document, drops the obsolete global unique indexes and syncs the
new per-tenant compound ones. It is idempotent and covered by `tests/migrate-tenancy.test.js`.

**Adding a tenant-scoped model?** Register it with the plugin **and** add a case to
`MODEL_CASES` in `tests/tenant-isolation.test.js` in the same commit.

---

### 5.6 The SAP adapter (read this before touching anything SAP)

Since Phase 4 there is exactly one way to talk to SAP:

```js
const sap = await getSapAdapterForClient(req.clientId);   // backend/sap/index.js
const { documents } = await sap.vendorMiroDisplay({ vendor });   // the portal reads; it never posts
```

**`backend/sap/`**

| File | What it is |
|---|---|
| `contract.js` | the `SapAdapter` method list — every method, the transaction it speaks, whether it is deferred. `assertImplements` fails at load time on an incomplete driver; `notImplementedDriver()` builds one whose every method throws `not_implemented`. |
| `drivers/index.js` | the driver registry: `mock`, `s4_odata`, `ecc_rfc` — label, description, `implemented`, `validateConfig`, and the `configFields`/`secretFields` the console renders a form from. |
| `drivers/mock.driver.js` | the simulator, moved here wholesale. Invents SAP's *answers* (document numbers, accepted quantities, TDS, timing) and touches no database. |
| `drivers/s4odata.driver.js` | the production driver: every contract method speaks the custom Z REST endpoints and runs against a live S/4 sandbox (the catalogue marks it `implemented: true`). `vendorBankUpdate` is the one method still answered by the manual XK02 confirmation flow. |
| `drivers/eccrfc.driver.js` | a skeleton. Only `testConnection` is real, and it honestly reports there is no transport; everything else throws `not_implemented`. ECC is not a go-live target. |
| `circuitBreaker.js` | one breaker per tenant adapter: closed → open after N consecutive failures → half-open after a cooldown. State is computed on read, so an idle tenant costs nothing. |
| `index.js` | `getSapAdapterForClient` / `invalidateSapAdapter` / `buildTransientAdapter`, and the wrapper described below. |
| `conformance/runner.js` · `conformance/fixtures.js` | Phase 8's conformance suite (ADR-0036): runs every contract method against a live adapter and reports `passed`/`not_implemented`/`failed` per method, with a timeout so a driver that never answers can't hang it. `scripts/sap-conformance.js` is the CLI — `--client <id>` against a configured tenant, `--driver s4_odata --config f.json --secrets f.json` against a throwaway adapter for a sandbox with no tenant yet. This is the tool to point at a design-partner sandbox the moment one exists; `s4_odata`/`ecc_rfc` themselves are still the Phase 4 skeletons. |

**The portal does not write documents into SAP (except the vendor master).**
The contract is now read-mostly. Removed by design: `invoiceCreate`,
`deliveryCreate` (the old fabricating one), `poProvision`/`poProvisioned`, `poInboundSync`, and the five
sourcing writes (`rfqCreate`, `rfqCancel`, `rfqReissue`, `rfqSubmitBid`,
`infoRecordCreate`). What remains that writes: `vendorCreate` (the vendor master,
on approval), `poAssetCreate` (an asset PO SAP numbers, ADR-0042), `poAcknowledge`
(the supplier's acknowledgement as AB confirmations on the order SAP holds, through the SAP
team's `zasn/post` — ADR-0050, **switched off** until a connection sets `poAcknowledgePath`),
`inboundDeliveryCreate`/`inboundDeliveryCancel` (the inbound delivery for a
shipment notice, ADR-0049; since ADR-0050 in the SAP team's `zasn/post`/`zasn/cancel` format —
**switched off** until the additions in `docs/abap-requests/po-confirmations.md` exist and a connection sets
`inboundDeliveryCreatePath`/`inboundDeliveryCancelPath`), `quotationUpdatePrice` (ME47 net price on a document SAP holds) and
`poInvoicePlanUpdate` (the invoicing plan on an order SAP holds — a buyer's
change to a document SAP owns, same category as the quotation price, and paired
with two read-only methods, `poInvoicePlanDisplay` and `poInvoicePlanNumbers`).
All three are now confirmed against the live sandbox (ADR-0041); what remains
provisional inside the update is narrower and flagged inline — the SAP
customizing values it sends are connection config with the observed sandbox
values as defaults, the *periodic* plan type has no default and is refused until
a tenant names it, and the block code for a blocked date is unverified.

**A supplier can also *propose* a change, for a buyer to apply.** Alongside the
buyer's own direct edit (`PUT /pos/:id/items/:line/invoice-plan`, which still
writes SAP immediately) there is now a supplier-facing proposal path that never
touches SAP by itself: `PUT .../invoice-plan/propose` (new permission
`po:invoice-plan:propose`, scoped to the supplier's own PO) stores the request
on `InvoicePlan.pendingChange` (JSON) without applying it; `.../propose/approve`
(`po:manage`) revalidates it against the plan's *current* state — not the stale
snapshot taken when it was proposed — and applies it through a shared
`applyInvoicePlan` helper (SAP first, then persist, same ordering as the direct
edit); `.../propose/reject` (`po:manage`) clears it, no SAP call. A supplier's
proposal is restricted to **moving dates only** (or a periodic plan's start/end)
— same type, same instalment count/percentages/descriptions/frequency/amount,
and an instalment already invoiced keeps its date (`assertDatesOnlyChange` in
`services/invoicePlan.service.js`). A pending proposal shows as a badge/icon on
both the supplier's and the client_admin's PO list (`poKind.js`'s
`hasPendingInvoicePlanChange`, gated on `po:manage` for the buyer-side badge).

**A vendor's bank details also need SAP's confirmation before they're "applied."**
F110 pays from SAP's own vendor master, so approving a bank-change request used
to update only the portal's copy while SAP kept paying the old account. A new
contract method, `vendorBankUpdate`, is called on approval; only on SAP success
does the live row move. Neither real driver implements it yet (`VENDOR_CR` only
creates a vendor, it doesn't update one — the endpoint spec handed to the SAP team,
`docs/abap-requests/vendor-bank-update.md`, was removed in `a444deb`; recover it with
`git show a444deb^:docs/abap-requests/vendor-bank-update.md`), so today the approval is recorded
on the pending request (`sapApproval`) and the live account stays the SAP-true
one until an operator manually confirms the XK02 change via
`PUT /vendors/:id/bank-change/confirm-sap` (`vendor:approve`); a reject can
withdraw an approval still waiting on that confirmation. Marked `skipped` in
the conformance runner, same as `poAssetCreate` — running it against a sandbox
would repoint a real vendor's payments. **This also looks ADR-worthy and has
none written.**

Why the
portal writes this at all: the invoicing plan is the buyer's own instruction
about when an order bills, and it is the one thing on a PO the portal lets a
buyer change. Note the trap: **`zinv_plan/update` takes `MM/DD/YYYY` while
`zinv_milestone/plan` returns `YYYYMMDD`** — two helpers, deliberately. Why the
rest is read-only:

- **MIRO is AP's transaction, not a supplier's.** Invoice verification is a
  three-way match performed against the buyer's own books; a portal that posts it
  on the vendor's behalf puts the supplier inside the buyer's ledger and skips the
  AP review the `finance` role exists for. `POST /invoices` records the invoice and
  leaves `sapMiroDoc` **null**. `awaitPaymentRun` then does two reads: it
  *discovers* the document AP posted by matching `zmiro_display/MIRO` on purchase
  order and gross amount (`sap/mappings/invoice-match.js`), then follows it to its
  clearing via `zpayment_api/payment`. The discovered number is written back, so a
  match happens once. The matcher returns null on ambiguity rather than guessing —
  paying against the wrong invoice is worse than showing one as unrecognised.
- **An inbound delivery only where the connection can make one (ADR-0049).** `submitASN`
  enqueues `createInboundDelivery`; on a connection with `inboundDeliveryCreatePath` set,
  SAP creates the delivery (idempotent on the ASN id, sent as `PORTAL_ASN` and kept in Z-table ZVP_ASN_HDR; LIKP-LIFEX carries the supplier's invoice number) and its number
  lands in `ASN.sapInboundDelivery` — the delivery SAP holds *now*, cleared again when
  `cancelASN` deletes it (SAP first, then the portal; refused if SAP refuses). With no path
  set — every tenant today — nothing is sent or logged and the shipment stays a portal
  record. `awaitGoodsReceipt` still polls SAP's PO/GRN ledger on the **purchase order
  number**; it matches by delivery when the feed reports `INB_DELIVERY` on a receipt, and
  by elimination otherwise.
- **Sourcing is portal-internal — but an RFQ can now originate on either side.**
  Core S/4 exposes no public API for issuing an RFQ to, or capturing a bid from,
  an external portal vendor — that is SAP Ariba/Business Network territory. The
  five sourcing methods called a custom Z-OData `sourcing` service that was never
  built, so **`POST /rfqs`, cancel, reissue and bid submission all threw a 502 on
  any tenant using `s4_odata`**; only the mock made them appear to work. RFQs,
  bids and awards live entirely in this application — but a document a *buyer*
  raised directly in SAP (ME41) is no longer left as a read-only "My SAP
  Documents" row: `jobs/handlers/sweepQuotations.js` calls `vendorRfqDisplay`
  (ME43, "still open") alongside the existing `vendorQuotationDisplay` (ME48,
  full ledger) and, on first sight of a document neither table has recorded
  locally, creates an ordinary local `RFQ` — line items sourced from ME43 (falls
  back to `vendorRfqDetail` only once the document is already closed, since ME43
  stops listing it), `deadlineDate: null` (no invented bid cutoff — the column
  was made nullable for this), `sapDocNumber` set. From that point it is
  biddable/evaluable/awardable through the same flow as a portal-authored RFQ.
  `syncStatus` only ever moves the sweep's own two states (Bidding
  Open/Closed) and never regresses a status a buyer or the award flow already
  set. Two live-data corrections this needed: `zpo_grn/Detail`'s
  `ORDERED_QUANTITY` is a goods-receipt field and reports 0 for an RFQ, so ME43's
  own line quantities are used instead for still-open documents; and
  `zpo_grn_vendor/Detail` (the PO/GRN bulk read `sweepPurchaseOrders.js` uses)
  turned out to also return RFQ numbers (the 6xxxxxxx range) mixed into a
  vendor's purchasing-document set, spuriously creating ₹0, item-less
  `PurchaseOrder` rows for them — `vendorPoGrnDisplay` now filters that range out
  before it reaches any persisting caller, the same rule `src/lib/sapDocuments.js`
  already used on the frontend. Submitting a bid on a document that carries a
  real `sapDocNumber` also best-effort pushes the same prices to SAP via
  `quotationUpdatePrice` (ME47) in the same request — reported back as
  `sapSync: {attempted, success, message}`, never thrown, so an unreachable SAP
  never costs a supplier their bid; a portal-only RFQ (no `sapDocNumber`) skips
  the push. **This looks ADR-worthy and has none written** — flagged, not
  invented.
- **The portal creates no *material* purchase orders in SAP.** `POST /pos/simulate` (the
  "Simulate SAP PO (ME21N)" button) and its `poProvision`/`poProvisioned` pair are
  gone. Awarding an RFQ still creates the local `PurchaseOrder` the ASN → GRN →
  invoice chain hangs off, but `sapPoNumber` is now **null**: it used to be
  `'4500' + six random digits`, indistinguishable from a real SAP order number.
  An order gets a real number only by being matched against SAP's own ledger
  (`vendorPoGrnDisplay`). **Consequence:** `awaitGoodsReceipt` and
  `awaitPaymentRun` both key on `sapPoNumber`, so a portal-awarded order sits
  waiting until SAP's order is correlated — honest, but it means the end-to-end
  chain only completes for orders SAP actually knows about.
- **…with exactly one exception: asset POs** (ADR-0042). `poAssetCreate` →
  `POST /zasset_po/create` (confirmed live) raises an **asset** purchase order —
  account assignment category A — and SAP answers with the real document number.
  `POST /api/pos/asset` (behind `po:manage`) calls SAP *first* and persists only
  on success, storing SAP's number with `sapSyncState: 'synced'`; nothing is
  written if SAP refuses. This is not a relapse into `poProvision`: that method's
  sin was *fabricating* a number, and this one refuses a success response that
  arrives without a `PO_NUMBER`. Capex is also the one path where read-only leaves
  the portal wrong — an asset PO has no RFQ, award or bid behind it, so there is no
  SAP ledger for a sweep to correlate it against later. **The asset number
  (ANLN1) is operator-entered and cannot be validated** — the portal holds no asset
  master — so it is shape-checked only and the audit trail (`po.asset_created`)
  records who chose it. Marked `createsDocument: true` in the contract, which makes
  the conformance runner report it `skipped` rather than run it. **`netValue` is
  computed via the shared `utils/lineValue.js#lineNetValue`, not `quantity *
  unitPrice`** (issue #108 — the naive formula silently dropped SAP's price-unit
  divisor (PEINH), overstating any line whose real price unit wasn't 1 by exactly
  that factor; `priceUnit` is now persisted on the line for the figure to be
  auditable). Raising the form itself is gated on `po:manage` **at both the
  button and the form's own render** (issue #117) — finance holds `po:read` but
  not `po:manage`, and used to see the button and reach the whole form (including
  looking up a real ANLN1 in AS03) with only a 403 after clicking "Create in SAP"
  to reveal it wasn't theirs to do.
- **There is no simulation fallback in `s4_odata`.** It used to fall back to the mock
  when the OData gateway had no credentials, which handed a misconfigured tenant an
  invented MIRO number and, seconds later, a fabricated payment — a made-up UTR and
  TDS figure a supplier could reconcile their books against. A tenant that declares a
  real SAP now waits for real answers; the simulator is reachable only by selecting the
  `mock` driver outright.

**What the wrapper does, so no driver has to:** runs the call through the tenant's circuit
breaker; writes the `SapLog` entry using the transaction registry's own code, type and
direction; stamps `{ source, syncedAt, transaction }` on every result (ADR-0021); and, for
deferred methods, re-binds the tenant context before calling the handler (ADR-0022).

**Immediate vs deferred.** An immediate method is `fn(args) -> { data, log }`. A deferred
one is `fn(args, handler)`: the driver decides *when* SAP answers, the handler — in the
controller — decides what to persist, and returning `null` declines the answer so no log is
written and any pending call stays open. Pass `onCall` in `args` to be told about each log
entry (used to emit `log:new` over sockets without retyping BAPI names).

**Configuration.** `SapConnection` is unique on `{clientId, environment}` with `sandbox` and
`production`; `Client.sapEnvironment` says which one the tenant's traffic uses, and only the
promote endpoint writes it. Credentials are envelope-encrypted (ADR-0019) and never
returned. A tenant with no connection row gets the mock driver on defaults. Adapters are
cached per client and keyed on the connection's `updatedAt`, so an edit takes effect on the
next call.

---

### 5.7 Operations & commercial (Phase 7)

| Concern | Where | Notes |
|---|---|---|
| **Usage metering** | `utils/usage.js` | `usageAgainstLimits(client)` — vendors, RFQs-this-month **and storageMb** (issue #116) against `Client.limits`, shared by the workspace overview, the platform health board, and enforcement. `storageMb` is `SUM(Document.size)` across the tenant's documents, computed fresh (no cached counter) and converted/rounded to MB. `null` limit = unlimited; `0` is a real limit, not "unset" (they are checked differently — see the gotcha below). Before #116, `limits.storageMb` was settable and displayed on the console but had no METRICS entry at all — a configured storage cap silently did nothing. |
| **Plan enforcement** | `usage.js` `assertCanCreate(client, metric, amount = 1)` | Called before the write in `POST /auth/register`, `POST /vendors`, `POST /rfqs` and (issue #116) `POST /uploads`. Throws `402` with `reason: 'plan_limit_reached'` when `used + amount > limit`. The `amount` parameter (default 1, so the pre-existing "count of things" call sites are unaffected) exists because storage isn't a count-of-1-per-call metric — `upload.controller.js` passes the file's actual size in MB and unlinks multer's already-written temp file on rejection. Counted fresh on every call — no cached counter to drift. |
| **Billing** | `services/billing.service.js` | `getBillingProvider()` — one interface (`onTenantCreated`, `onTenantStatusChanged`, `reportUsage`), one implementation today (`null`, logs and no-ops), selected by `BILLING_PROVIDER`. Wired into tenant create/suspend/reactivate/terminate; `POST /platform/tenants/:clientId/billing/sync-usage` reports on demand (operator-triggered). The job worker (`jobs/worker.js`) runs SAP sweeps, goods-receipt and payment watches and data retention, but has no billing job, so usage is not reported on a schedule. |
| **Structured logging** | `middleware/requestLogger.js` | `req.log.{info,warn,error}` stamps `requestId` and, once bound, `clientId` on every call automatically. The request-completion and error-handler log lines carry `clientId` too, so any log line can be traced to the tenant and request that produced it. |
| **Per-tenant rate limits** | `middleware/rateLimiter.js` `tenantLimiter` | Keyed on `req.clientId` (falls back to IP), mounted after `protect` on every tenant/supplier route (`routes/index.js` `protectTenant = [protect, tenantLimiter]`). Independent of `apiLimiter`, which is per-IP and production-only — this one guards against one noisy tenant regardless of how many addresses it calls from. Disabled under `NODE_ENV=test`. `TENANT_RATE_LIMIT_MAX` (default 300/min). |
| **Backup/restore drill** | `scripts/backup-restore-drill.js`, `npm run backup:drill` | Dumps every table to JSON, restores into a scratch schema, asserts counts match, drops the scratch schema. No `pg_dump`/`pg_restore` binary required — goes through the Prisma driver directly. Talks to the real `DATABASE_URL` over the network (read-only against `public`) — see `docs/runbooks/backup-restore.md` before running it. |
| **Status page** | `GET /api/status` (`controllers/status.controller.js`) | Public, unauthenticated, deliberately anonymous — aggregate counts only (DB connectivity, count of operational tenants, summed SAP call/failure rate), never a tenant name, slug or `clientId`. JSON by default; renders a minimal HTML page for a browser (`Accept: text/html`). Per-tenant detail stays behind `GET /platform/health`. |
| **Runbooks** | `docs/runbooks/` | Incident response, tenant suspension/termination, key rotation (`JWT_SECRET` vs `MASTER_KEY` — very different blast radius), the backup drill, and diagnosing a SAP outage. |

**Gotcha:** `assertCanCreate` treats a limit as unlimited only when it is `null`/`undefined`
(`limit == null`) — a limit of `0` is enforced. The older `usage.js` `against()` helper (used
for *display* on the health board and workspace overview, inherited from Phase 3/5) reads
`0` as falsy and so displays it the same as unlimited; that display quirk was not changed
alongside enforcement to avoid touching an already-tested read path. Don't copy that
`Boolean(limit && …)` pattern into new enforcement code — use `limit == null`.

---

## 6. Database Schemas (Prisma / Postgres, `backend/prisma/schema.prisma`)

**Every tenant-scoped table carries a required, indexed `clientId`** (stamped by
`db/tenantExtension.js`, not written by hand) plus compound indexes — `{clientId, id}`
unique, `{clientId, vendorId}`, `{clientId, status}`. **Business IDs are unique per tenant,
not globally**: two tenants may both hold `RFQ-2026-001`. The exception is `Vendor`, whose
`vendorId`/`email`/`gstin` remain globally unique because they are login identities
(ADR-0002); its `sapVendorCode` is per-tenant.

### Client — the tenant. **Not** tenant-scoped; only the platform plane owns it
- `clientId` (`CLT-0001`, unique), `companyName`, `slug` (subdomain, unique), `status`
  (`Trial|Active|Suspended|Terminated`), `plan`, `branding{logo,primaryColor}`,
  `gstin`/`state` (issue #66 — the buyer's own GST registration, real columns rather
  than a `tenantSettings.js` key since this is legal identity, not preference; nullable,
  nothing sets them through the API yet — needed to derive an invoice's `placeOfSupply`
  and tell intra- from inter-state supply),
  `featureFlags{}`, `settings{}` (thresholds + notification policy; shape declared by
  `config/tenantSettings.js`, never here — ADR-0023),
  `limits{vendors,rfqsPerMonth,storageMb}`, `createdBy`,
  `activatedAt`/`suspendedAt`/`terminatedAt`, `sapEnvironment` (`sandbox|production` —
  which `SapConnection` the tenant's traffic uses; **only** the promote endpoint writes it).
- `isOperational()` — only `Trial`/`Active` tenants may authenticate or transact.

Every table has its own Postgres-generated `pk` (a UUID, the Prisma `@id`) that nothing
outside its own row ever references. All string business IDs (`id`, `vendorId`, `poId`, …)
are the human-readable, application-level identifiers everything else is joined and
displayed on. `vendorId` (a string like `VND-40013`) is the cross-table link to a vendor —
**not** its `pk`. Legacy field `clerkId`/`vendorId` are matched with a Prisma `OR` in
several places (a holdover from the abandoned Clerk-auth plan, §4).

### Vendor — master data / auth principal
- `vendorId` (unique, e.g. `VND-40013`), `clerkId` (deprecated), `role` (`vendor` only — validated against `config/roles.js` `SUPPLIER_ROLES`; there is no `admin` role).
- `password` (bcrypt, `select:false`), `resetPasswordToken`/`resetPasswordExpires` (`select:false`).
- Company: `companyName`(req), `tradeName`, `businessType`, `incorporationDate`, `gstin`(req, unique, upper), `gstType`, `pan`(req, upper), `cin`, `msmeNumber`, `tdsSection`, `email`(req, unique, lower), `phone`.
- **Flat** address (`address/city/state/postalCode`) and bank (`bankName/accountNumber/ifscCode/accountName/bankBranch`). Responses re-nest bank into a `bankDetails` object for backward compat (`formatVendorResponse`).
- Compliance doc filenames: `cancelledCheque, panCardCopy, gstCertificate, msmeCertificate`.
- KYC: `gstinVerified`, `panVerified`, `verifiedAt`, `verificationDetails`.
- SAP/status: `sapVendorCode` (unique sparse), `status` (`Draft`|`Pending`|`Pending Approval`|`Under Review`|`Approved`|`Rejected`, default `Draft`), `rejectionReason`, `vendorCategory`, `submittedAt`, `approvedAt`.
- Hooks: pre-save bcrypt hash; `comparePassword()` method.
- **`status` cannot be set by the vendor.** `PUT /vendors/profile` used to accept a `status` field straight from the request body — a Draft supplier could set itself `Approved` and reach every onboarded-only route; the supplier UI's own "save draft" also sent `status: 'Draft'` on *every* save, silently un-rejecting an already-`Rejected` account. `status` is now stripped from the profile schema entirely; the create path always starts from the server-chosen status. Once `Approved`, company name/GSTIN/PAN/email are **locked** (409 `identity_locked`) — the identity the SAP vendor master was built from and the buyer approved; before approval, changing GSTIN/PAN clears any completed KYC verification so approval re-checks the new number rather than the stale one.
- **A supplier SAP already holds is linked, not re-created.** `POST /vendors` (the tenant's "Add supplier", `vendor:create`) accepts an optional `sapVendorCode`: the vendor master the supplier already has in SAP. The API confirms it before writing anything — not already linked to another supplier in the workspace (409 `sap_vendor_code_taken`), and SAP holds at least one purchasing document for it via ME48 `vendorQuotationDisplay` (400 `sap_vendor_not_found`; 502 `sap_unreachable`) — since the contract has no vendor-master read. The supplier then claims the account and submits as usual (submit skips the VENDOR_CR completeness check for them, and its "already approved" guard is keyed on status, not on holding a code), and `approveVendor` adopts the code instead of calling VENDOR_CR; its audit entry records `sapVendorMaster: 'linked'` vs `'created'`. Only the tenant may set the code — never the supplier's own profile schemas.
- **A bank-change approval isn't "applied" until SAP holds it.** Approving a pending bank-detail change now calls the SAP adapter's `vendorBankUpdate` first (§5.6) and only moves the live account on success; when the driver can't do it yet (both real drivers today), the approval is recorded on the pending request (`sapApproval`) and the live account stays the SAP-true one until an operator confirms the XK02 change out-of-band via `PUT /vendors/:id/bank-change/confirm-sap`.

### RFQ — transaction; bids and items are **child tables**, not embedded documents
- Every line-item `quantity` field in this section — `RfqItem`, `PurchaseOrderItem` (`quantity`/`grnQuantity`), `AsnItem.shippedQuantity`, `GrnItem` (`receivedQuantity`/`acceptedQuantity`/`rejectedQuantity`), `InvoiceItem.quantity` — is `Decimal(13,3)`, matching SAP's own MENGE (issue #65), not `Float`. A Float quantity that accumulates across partial receipts drifts (0.1+0.2+0.7 as Float is 0.9999999999999999, not 1), which is exactly what made a fully-received line's `grnQuantity >= quantity` false; read via `utils/quantity.js`'s `toNumber()` (a re-export of `utils/money.js`'s, since the conversion is identical), same discipline as the money columns. `RfqBid.moq` stays `Float` — a display-only threshold, never summed or compared against another quantity.
- `id` `RFQ-YYYY-NNN` (unique, sequential), `description`, `status` (`Draft`|`Bidding Open`|`Submitted`|`Under Review`|`Awarded`|`Closed`, default `Bidding Open`), `deadlineDate` (**nullable** — a document discovered from SAP, below, carries no invented bid cutoff), `rfqType` (`AN`|`AB`), `paymentTerms`, `purchasingOrg`/`companyCode`/`purchasingGroup` (**nullable, no default** — issue #125: these defaulted to `1000`, SAP's IDES demo value, so every RFQ read "Org: 1000" chosen or not, and an award carried that onto the purchase order, defeating issue #62's rule by the back door. A value now means the buyer stated it on the RFQ, or the workspace's `sourcing` setting supplied it), `currency` (`INR`), `deliveryLocation` (nullable — no more `Plant 1000`), `sapDocNumber` (set when the row originated from, or was later matched to, a real SAP document — the field the Update Price modal and the bid-submit SAP push both key on); plus `awardedVendorId/Name/awardedAt/convertedPoId`.
- **An RFQ can now originate in SAP.** `jobs/handlers/sweepQuotations.js` discovers an ME41 document a buyer raised directly in SAP the first time it sees it (via `vendorRfqDisplay`/ME43) and creates an ordinary `RFQ` row from it — from then on it is biddable/evaluable/awardable exactly like a portal-authored one. See §5.6.
- `RfqItem[]` (`rfqPk` FK, cascade delete): `line, materialCode, description, quantity, uom(EA), targetPrice, plant` (**nullable, no default** — issue #125, same reason; `PurchaseOrderItem.plant` already said "null means genuinely unknown, not '1000'" and an award copies this onto it), `deliveryDate`.
- `RfqBid[]` (`rfqPk` FK): `vendorId` (legacy external id string) + optional `vendorPk` FK to `Vendor`, `vendorName, gstRate, taxCode(G1..G4), freight, deliveryLeadTimeDays, vendorRating, technicalScore(80), validityDate, moq, remarks, submittedAt`. Its own children: `RfqBidUnitPrice[]` (`lineNumber, price` — replaces the old Mongoose `Map<lineNo,price>` with a joinable row per line) and `RfqBidDocument[]` (`documentId, originalName, url`).
- `RfqInvitedVendor[]` (`rfqPk` FK): `vendorExtId, name, status, rating`.

### PurchaseOrder
- `id` `PO-YYYY-NNNN`, `sapPoNumber` (`4500######`), `vendorId` + optional `vendorPk` FK, `buyerName`, `companyCode, purchasingOrg, purchasingGroup, docType` (organisational scope, issue #62 — none default to a demo value; a value here means a real one was either carried from the awarding RFQ or reported by SAP for a discovered order), `paymentTerms`, `currency`, `incoterms`, `deliveryAddress`, `status` (`Open`|`Acknowledged`|`Dispatched`|`Delivered`|`Invoiced`|`Paid`), `acknowledgedAt`, `acknowledgementNo` (EKPO-LABNR, ADR-0050), `fromRfqId`. Items carry `confirmedDeliveryDate`/`confirmedQuantity`: what the supplier promised when acknowledging, null when they promised nothing per line.
- `PurchaseOrderItem[]` (`poPk` FK, cascade delete): `line, materialCode, description, quantity, grnQuantity, unitPrice, priceUnit` (SAP's PEINH — issue #108: `netValue` used to assume a price unit of 1 and overstated any line whose real price unit wasn't 1 by exactly that factor; now persisted so the figure is auditable), `netValue` (computed by the shared `utils/lineValue.js#lineNetValue`, used by both the controller and the New Asset PO form's live total), `uom, plant` (plant lives here, not on the header — issue #62: a multi-line order can ship from more than one plant), and a 1:1 optional `InvoicePlan`. Plus five nullable **asset-procurement** columns set only on a line the portal raised through `POST /api/pos/asset` (ADR-0042): `assetNumber` (ANLN1), `assetSubNumber` (ANLN2), `materialGroup` (MATKL), `storageLocation` (LGORT), `taxCode` (MWSKZ). Null means "not an asset line", never "unknown". An asset line is text-only — SAP takes `SHORT_TEXT` and no MATNR — so its `materialCode` is `''`, matching what `zpo_grn_vendor/Detail` returns for a text line rather than making the column nullable.
- `InvoicePlan` (one row per item, `itemPk` unique FK) — SAP's invoicing plan (FPLA header + FPLT dates), **off unless `enabled`**: `enabled, planNumber (FPLA-FPLNR), type` (`Periodic`|`Partial`)`, startDate, endDate, frequency` (`Weekly`|`Monthly`|`Quarterly`|`Half-Yearly`|`Yearly`)`, invoicingRule` (`Advance`|`Arrears`, FPLA-FAKKO)`, periodicAmount, currency, reference, source` (`portal`|`sap`)`, syncedAt, pendingChange` (Json, nullable — a supplier's not-yet-applied dates-only proposal: `{input, requestedAt, requestedBy}`, see §5.6), and `InvoicePlanLine[]` — the FPLT dates: `lineNumber (FPLTR), description, settlementDate (AFDAT), billingDate (FKDAT), percentage (FPROZ), amount (FAKWR), status` (`Open`|`Invoiced`|`Blocked`|`Cancelled`, from FKSAF)`, blocked (FAKSP), invoiceId, invoiceNumber, invoicedAt, sapMiroDoc`.
- **A plan can now be seen before its dates are.** `sweepPurchaseOrders.js`'s bulk `zpo_grn_vendor/Detail` read now also carries `INV_PLANNO` and `ACC_ASSIGNMNT_CAT` (both confirmed live 23–24 Sept, contradicting an earlier comment that neither field was returned there) — the moment a plan number appears, `upsertOrder` creates a bare stub (`enabled: true, planNumber, source: 'sap'`, no lines yet, `syncedAt: null`) honestly recording "a plan exists, dates/amounts not read yet"; the pre-existing per-order `zinv_milestone/plan` read fills them in as before.
- **A line with an invoicing plan is not invoiced against goods receipts.** Periodic bills the same amount each period; partial splits the line value across milestone dates that must reconcile to it exactly. The arithmetic lives in `services/invoicePlan.service.js` (pure — periodic dates are anchored to the plan start date, not stepped, so a 31 Jan monthly plan is twelve dates and not thirteen; a partial split absorbs its rounding remainder into the last instalment). Re-planning a schedule carries every already-invoiced date forward untouched.

### ASN — advance shipping notice
- `id` `ASN-######`, `poId` (the **first** order on the shipment — per-order logic reads `AsnItem.poId`), `plant` (the one plant every line shares), `vendorId`, `status` (`Submitted`|`In Transit`|`Partially Received`|`Received`|`Cancelled` — `config/statuses.js` `ASN_STATUS`; `ASN_OPEN` is the first three, `ASN_CANCELLABLE` the first two), `shipDate`, `estimatedDeliveryDate`, `carrierName`, `trackingNumber`, `vehicleNumber`, `invoiceReference` + `invoiceDate` + `invoiceValue` (the supplier's tax invoice — **required** on submit; number ≤16 chars of `A-Z0-9/-`, unique per supplier per Indian financial year among non-cancelled ASNs, checked under a per-supplier advisory lock; value is GST-inclusive), `ewayBillNo` (12 digits), `sapInboundDelivery`, `cancelledAt`, `cancelReason`. `AsnItem[]` (`asnPk` FK): `poId` (the line's own order), `line, materialCode, description, shippedQuantity, uom, receivedQuantity` (what SAP's goods receipt recorded; null until received). `Document[]` via `Document.asnId`.
- **The first shipment acknowledges the order (ADR-0051).** No screen has a separate acknowledge step. Submitting an ASN acknowledges each of its lines that no earlier ASN did (`acknowledgeShippedLines`; `AsnItem.acknowledges`), and the SAP call carries both. The supplier UI's order status comes from `src/features/purchase-order/orderStage.js`, not the stored status: `Open` and `Acknowledged` both read "To acknowledge". `GET /asns` returns `sapDelivery`, SAP's answer about the shipment.
- **An order ships in parts.** `submitASN` accepts an order that is `Open`, `Acknowledged` or already `Dispatched`. Each line's open quantity is ordered − received (`grnQuantity`) − shipped on **open** ASNs (`services/asn.service.js` `shippableByLine`); the check and the create run under a `FOR UPDATE` lock on the PO row, so two simultaneous ASNs cannot both take the same quantity. A line appears at most once per ASN; service lines (KNTTP `D` or carrying entry sheets) are refused. An invoice worth more than ₹50,000 with tax on an INR order needs an e-way bill (ASN design D5). `GET /pos` and `GET /pos/:id` add `inTransitQuantity`/`openToShipQuantity` to each item so the form offers what the API accepts.
- **A new shipment carries one order (ADR-0051)**; `createAsn` refuses more (`multiple_orders`). Shipments sent before that rule can span orders, and the rest of this point is about them: their lines come from several of the supplier's orders if they share one plant (a line with no plant does not match one with a plant) and one currency; it locks every order involved in `pk` order. In-transit quantity is counted per line by `AsnItem.poId`, and only for lines not yet received. SAP receives per order, so `awaitGoodsReceipt` asks the driver about each waiting order separately and records one GRN per order; the shipment is `Partially Received` until all are in, and a cancel is refused once anything is received. On a shipment spanning orders the GRN id gets the order's position (`GRN-2026-5000000001-2`), because one SAP material document can cover lines of several orders and a GRN belongs to one. The inbound delivery names each line's own SAP order.
- **A supplier can cancel an open ASN** (`POST /pos/:id/asn/:asnId/cancel`, reason required, audited as `asn.cancelled`). Received is final. Cancelling cancels the `awaitGoodsReceipt` job, stops counting the quantity, and is the one case `syncPoStatus` may step a PO back (`Dispatched` → `Acknowledged`, via `shipmentWithdrawn`). The ASN keeps its `sapSyncState` (`local` is not re-enterable); the reconciliation queue and its retry skip cancelled ASNs instead. There is no edit — cancel and resend keeps both versions in the history.
- **Which SAP receipt is which shipment's** (`sap/mappings/goods-receipt-match.js`): where the receipt feed reports `INB_DELIVERY`, a receipt is only ever the shipment whose `sapInboundDelivery` it names (ADR-0049), and the sweep links a later posting against the same delivery to that ASN. Otherwise, the earliest GR document not already recorded in the portal, dated no earlier than a day before the ASN, touching any shipped line — with that document's own quantities, not the line total. Best guess where SAP gives no key; a truck split across two MIGO postings leaves the second for the sweep. `awaitGoodsReceipt` refuses to adopt a receipt already recorded against a different ASN.

### GRN — goods receipt (MIGO)
- `id` `GRN-{year}-…`, `poId`, `asnId` (**nullable** — a receipt SAP posted with no portal ASN behind it, discovered below, has none), `vendorId`, `sapMigoDoc` (bare MBLNR), `sapDocYear` (MJAHR — SAP's own document number is only unique together with its fiscal year; minted into the `id` and stored here too, since the number range recycles across a fiscal-year boundary. The live Z endpoint carries no MJAHR field yet, so this is derived from the receipt's posting date — see sap/drivers/s4odata.driver.js's `grFiscalYear`), `postingDate`, `receivedBy`, `invoiceSubmitted`. `GrnItem[]` (`grnPk` FK): `line, materialCode, description, receivedQuantity, acceptedQuantity, rejectedQuantity, rejectionReason, uom`.
- **`zpo_grn_vendor/Detail`'s `RECEIVED_QUANTITY` is not trustworthy** — confirmed live, it mirrors `ORDERED_QUANTITY` on every line regardless of `GRN[]`, so a naive read made every discovered PO "Delivered" the moment it was found. `s4odata.driver.js`'s `vendorPoGrnDisplay` derives `receivedQuantity` by summing `GRN[]` itself instead; `GR_EXPECTED` corroborates ("Closed" iff `GRN[]` is non-empty).
- **A receipt with no portal ASN is reconciled in, not dropped.** `sweepPurchaseOrders.js`'s `reconcileReceipts` records any SAP goods receipt the portal holds no local `GRN` for — a supplier who shipped without ever submitting a shipment through the portal — grouping multiple PO lines' GR entries into one document by `(year, grNumber)`, since one GR document spans several lines. It skips any PO whose ASN is still being watched by the targeted `awaitGoodsReceipt` job, to avoid double-recording, and runs unconditionally rather than only when the sweep's fingerprint changed, since it only reads already-fetched data.
- `totalAccepted`/`rejectionRate` were Mongoose virtuals; now an app-layer compute-after-fetch helper over `GrnItem[]` (same formula), not a stored/generated column.

### Invoice
- `id`, `grnId` (**optional, nullable FK** — a plan invoice has no goods receipt; mutually exclusive with `invoicePlanRef` via a CHECK constraint in the migration SQL, since Prisma has no native cross-field CHECK), `invoicePlanRef` (Json: `line, planLineNumber, planType, settlementDate` — set instead of `grnId` when the invoice bills an invoicing-plan date), `poId`, `vendorId`, `invoiceNumber`, `invoiceDate`, `sapMiroDoc`, `status` (`Submitted`|`Under Review`|`Match Warning`|`Approved`|`Posted in SAP`|`Cleared`), `subTotal`, `taxAmount` (issue #66: derived — the sum of every item's own cgst+sgst+igst+cess, never an input), `totalAmount`, `taxCode`(G1, display-only legacy field — no longer drives any rate computation), `placeOfSupply`/`reverseCharge` (issue #66), `currency`, `matchWarning`, `postedAt`, `clearedAt`; `PaymentItem[]` (`paymentItems`, issue #63) — every settlement this invoice has ever appeared in, across however many Payments; `db/invoiceHelpers.js`'s `formatInvoice` sums them into `amountPaid`/`outstandingAmount` when queried with that relation included (`controllers/invoice.controller.js`'s list/detail reads do; the shared `INVOICE_INCLUDE` used by the job runtime does not, to keep that per-tick fetch lean).
- `InvoiceItem[]` (`invoicePk` FK): `line, materialCode, description, quantity, unitPrice, amount` (the line's own pre-tax taxable value), plus per-line GST (issue #66) — `hsnCode, gstRate, cgstAmount, sgstAmount, igstAmount, cessAmount`. `gstRate` stays `null` (not `0`) when never derived, distinguishing "unknown" from a genuinely nil-rated/exempt line. `services/gst.service.js`'s `deriveGst`/`splitLineTax` are the pure functions that compute this — intra-state (`Vendor.state` matches `Invoice.placeOfSupply`, sourced from `Client.state`) splits CGST+SGST evenly, inter-state charges the full rate as IGST, and neither ever assumes an 18% rate the way the old header-only model's callers did. `config/gstCodes.js` is the SAP tax-code (G1..G6) ↔ rate registry, replacing an inline four-branch function. `Client.gstin`/`Client.state` (the buyer's own registration) exist for this derivation but nothing yet has an onboarding/settings screen to set them — seed-demo.js and tests set them directly. Decimal columns — read via `utils/money.js`/`utils/quantity.js`'s `toNumber()`, never implicit coercion.
- **The frontend had its own, independent flat-18%-GST bug (issue #113), backend untouched.** `#66`'s per-line/nullable GST redesign above was all backend; two UI literals survived it entirely on their own: the PO screen labelled every line's tax code `"G1 (18%)"` regardless of its real `taxCode`, and the invoice ledger's value column was headed `"GST Invoice Value (18%)"` regardless of the invoice's actual lines. Fixed to render the raw `taxCode` (`-` when absent) and a per-invoice computed blended rate (`taxAmount / subTotal`, shown only when `subTotal` is real). Surfaced a genuine, separate gap while fixing it: `awardRfq` never carries a winning bid's tax code onto the awarded `PurchaseOrderItem`, so `taxCode` is null on every non-asset PO line — worth its own issue.

### Payment — F110 (issue #63: a header over PaymentItem, not 1:1 with Invoice)
- A payment run settles several invoices — potentially across different POs — under one clearing document, one UTR. `Payment` is that clearing event: `id`, `vendorId`, `paymentDate`, `utrCode`, `paymentMethod` (`NEFT`|`RTGS`|`IMPS`), `sapPaymentDoc` (the F110 clearing document — `@@unique([clientId, sapPaymentDoc])`, the natural key `db/paymentHelpers.js`'s `recordPaymentItem` find-or-creates a header by, so every invoice settled under the same document converges on one row regardless of which of their independent watch jobs discovers it first), `bankName`, `runId`; TDS certificate fields `fiscalYear, quarter, tdsSection, deducteePan, deductorTan`; and `grossAmount, tdsDeducted, netAmount, totalTds` — denormalised **sums across every item**, recomputed by `recordPaymentItem` whenever one is added, not stored per invoice any more.
- `PaymentItem[]` (`paymentPk` FK, cascade delete): one settled invoice — `invoiceId` (+FK), `poId` (+FK — a different item can belong to a different PO), `invoiceNumber`, `sapMiroDoc`, `grossAmount`, `tdsDeducted`, `netAmount`. `@@unique([paymentPk, invoiceId])` stops one clearing document double-settling the same invoice; it does **not** stop the reverse case (one invoice settled across two separate runs) — that's two items under two different Payments, which `formatInvoice`'s `amountPaid` sums across.
- `jobs/handlers/awaitPaymentRun.js` (the per-invoice watch) and `jobs/handlers/sweepPayments.js` (the discovery backstop) are the only two writers, both through `recordPaymentItem`. `controllers/payment.controller.js`'s `POST /api/payments` (a manual/off-cycle record, no live UI caller) accepts either a real `items` array or the old flat single-invoice fields folded into one item.
- Issue #282: because #63 took `invoiceId`/`invoiceNumber` off the header, **the invoice reference a payment screen shows comes from the items, never the header** — `formatPayment` derives `invoiceRefs: string[]` (each item's `invoiceNumber || invoiceId`, omitted entirely when `items` was not queried) and `src/lib/paymentInvoiceLabel.js` renders it as `INV-1, INV-2 +3`. Any new screen showing a payment uses that helper. The account ledger and the TDS CSV are **per-invoice views** — one row per `PaymentItem`, each carrying that item's own gross (net + TDS), so every invoice's debit has a matching credit instead of one lumped credit per remittance. That split exists twice, deliberately in step: on screen in `ReportsAnalyticsView.jsx`, and in the CSVs, which are server reads since #280 (`controllers/reportExport.controller.js`). Change one and change the other, or the file and the screen stop agreeing row for row.
- Every SAP driver's `vendorPaymentDisplay`/`invoicePaymentDetail` still speak the pre-#63 flat per-invoice shape (one MIRO document's amounts, not a whole remittance's) — `db/paymentHelpers.js`'s `flattenPaymentItems` bridges a header+items Payment back into that shape for the two callers that read them (`payment.controller.js`'s `getSapPaymentStatus`, `sweepPayments.js`).

### SapLog — the BAPI/RFC audit trail (drives the console)
- `vendorId`, `type` (`BAPI`|`RFC`|`OData`|`IDoc`|`SYS`|`KYC`), `direction` (`OUTBOUND`|`INBOUND`), `name` (a code from `config/sapTransactions.js`, e.g. `VENDOR_CREATE`), `payload` (JSON-serialized **string**, kept verbatim — deliberately not a `Json` column), `status` (`SUCCESS`|`PENDING`|`FAILED`), `errorMessage`, `documentRef`, `timestamp`. Retention: Mongoose's TTL index used to purge rows after 30 days; Postgres has no schema-level equivalent, so the recurring `purgeSapLogs` job (`jobs/retention.js`, issue #128) deletes a tenant's rows older than its `retention.sapLogDays` setting (default 90, range 7–3650) in bounded batches, daily. `purgeFinishedJobs` does the same for finished `sap_jobs` rows (`retention.finishedJobDays`, default 14). Both settings live in the workspace settings screen's *Data retention* group; neither job touches `AuditLog` or `SapConnectionAudit`, and neither needs the tenant's SAP connection to be healthy (`needsAdapter: false` in `jobs/kinds.js`).

### AuditLog — the platform + tenant action trail. **Not** tenant-scoped (ADR-0014)
- `clientId` (optional — null for platform actions concerning no tenant), `actorId`, `actorRole`, `actorEmail`, `plane`, `action` (from `config/auditActions.js`), `target` (Json `{type,id,label}`), `meta` (Json, secrets redacted), `ip`, `at`. Indexes: `{at desc}`, `{clientId,at desc}`, `{action,at desc}`, `{actorId,at desc}`. **Append-only** — enforced by `db/appendOnlyExtension.js` plus a Postgres `REVOKE` on `UPDATE`/`DELETE`, not a Mongoose hook. Written only through `utils/audit.js`.

### SapConnection — one tenant's SAP config, per environment. **Not** tenant-scoped (ADR-0019)
- `clientId` (indexed), `environment` (`sandbox|production`), `driver` (`mock|s4_odata|ecc_rfc`), `config` (Json, validated by the driver), `wrappedDataKey` (never returned — see `omit` in `db/prisma.js`), `lastTest` (Json: `ok,message,latencyMs,driver,detail,at,testedBy`), `promotedAt`/`promotedBy`, `createdBy`/`updatedBy`. Unique on `{clientId, environment}`. Its own child table `SapConnectionSecret[]` (`connectionPk` FK, unique on `{connectionPk, name}`) replaces Mongoose's `Map<String,String>` of `v2:`-prefixed ciphertext with one row per credential name.
- `setSecrets(values)` (empty string clears a name, absent names are left alone), `decryptSecrets()` (one caller: the driver factory), `secretNames()` (what the API returns) — now plain functions in `db/sapConnectionHelpers.js`/`utils/secretBox.js`, not model methods.

### SapConnectionAudit — the connection change trail. **Not** tenant-scoped, **append-only**
- `clientId`, `environment`, `action` (a `sap.*` value from `config/auditActions.js`), `driver`, `changes` (Json, field-level `{from,to}` for **non-secret** config), `secretsChanged` (`String[]` — credential **names** only, never a value, hash or length), `result` (Json test outcomes), `actorId`/`actorEmail`/`actorRole`/`ip`, `at`. Append-only the same way as `AuditLog`.

### Document — uploaded files metadata
- `vendorId`, `fileName`, `originalName`, `mimeType`, `size`, `filePath`, `linkedTo` (`ASN`|`RFQ`|`Profile`|`Invoice`), `asnId` (the shipment a packing list / invoice copy / transport document was attached to — set by `submitASN` from `documentIds`, which must be the supplier's own unattached `linkedTo: ASN` uploads). Actual files land in `backend/uploads/`.

---

## 7. Backend Architecture (`backend/`)

**Entry:** `server.js` — loads `.env`, `validateEnv()`, builds Express app + HTTP server + Socket.io. Middleware order: helmet(CSP) → compression → Express-5 query redefinition shim → `express-mongo-sanitize` → `hpp` → CORS → JSON body limit (10kb, skipped for `/uploads`) → `requestLogger` → (prod only) `apiLimiter` → `/api` routes → `errorHandler`. Connects DB **before** listening.

**Socket.io auth (`io.use`)**: requires a valid JWT in `handshake.auth.token` carrying a `clientId` — there is no anonymous or `x-vendor-id` fallback any more (ADR-0006). On connect the socket joins `client:{clientId}:vendor:{vendorId}`; `join_procurement_room` joins `client:{clientId}:procurement`. A client cannot name the room it joins. `app.set('io', io)` so controllers can emit.

**Routing (`routes/index.js`):** everything under `/api`.
- `/api/health`, `/api/test-error` — public.
- `/api/auth` — public arms (workspace realm, register, login, forgot/reset password, invitation preview + accept); `/me` and `/change-password` carry their own guard.

**Which tenant is an unauthenticated request for? (`utils/resolveClient.js`, ADR-0028)** With `PORTAL_BASE_DOMAIN` set (required in production) only `<slug>.<PORTAL_BASE_DOMAIN>` names a workspace: the bare domain, the reserved labels and any host outside it name none (`slug: null`), and login/registration/the realm endpoint answer 404 for them. The hostname comes from Express's `req.hostname`, so `X-Forwarded-Host` is believed only from a proxy `trust proxy` names (nginx overwrites it). Without the variable (local development) the older rule applies: the **hostname's first label** decides it — `northwind.vendorconnect.io` → slug `northwind` — with `www`/`platform`/`api`/`app`/`admin` reserved and a bare IP never read as a subdomain. `x-client-slug` overrides it **outside production only** (it is how localhost and the test suite act as any tenant) and is ignored when `NODE_ENV=production`; last comes `DEFAULT_CLIENT_SLUG`, and with that unset the answer is `{ slug: null, source: 'none' }` — no workspace, rather than the `legacy` tenant it used to name silently (ADR-0046). `realmFromRequest()` reports the `source` (`subdomain` / `header` / `default` / `none`, plus `apex` / `reserved` / `unknown_host` under a base domain), because only a real subdomain is trusted enough to refuse a login. Registration, the realm endpoint and login all read this one resolver. **Account tenancy (ADR-0044):** with `PORTAL_TENANCY_MODE=account` none of the above is read — one address serves every tenant, the account decides its own workspace at login, and a `?workspace=<slug>` link (validated against the provisioning slug pattern, `source: 'link'`) picks only the branding and the self-registration target; `PORTAL_BASE_DOMAIN` is then optional. Unset or `subdomain` is the behaviour described here, unchanged. The browser half is `src/lib/workspace-slug.js` (reads the link, remembers the workspace after sign-in, forgets it when the session ends) and `src/lib/workspace-realm.js`.
- `/api/platform` — the platform plane, behind `protectPlatform`. **No tenant is bound here.** The `/auth/*` arm carries `protectPlatform` alone (it is how an operator reaches a full session); **everything else sits behind `router.use(protectPlatform, requireMfa)`** — tenants, operators, audit, health.
- **All other route groups are mounted behind `protect`** (JWT): `vendors, workspace, users, rfqs, pos, grns, invoices, payments, uploads, reports, asns, logs, dashboard`. Inside each group **every route declares one permission** with `requirePermission(...)`; `config/permissions.js` decides which roles hold it (ADR-0012). `vendor.routes.js` still applies `protect` per-route (it used to, because the anonymous `POST /vendors/profile` was public; that endpoint was removed — `/auth/register` is the only self-registration path).
- **Feature-gated groups** additionally carry `requireFeature('features.…')` (`middleware/requireFeature.js`), which reads the tenant settings registry and answers **404** when the workspace has switched that module off (ADR-0023) — supplier messaging was the original worked example but was confirmed out of scope and removed entirely (issue #168); `tests/requireFeature.test.js` now exercises the middleware directly rather than through a route.

**The registries (one module each, and nothing else may restate them):** `config/roles.js` (roles, planes, descriptions) · `config/permissions.js` (role→permission) · `config/statuses.js` (the supplier lifecycle, served to the directory with the list) · `config/tenantSettings.js` (what a tenant may configure) · `config/auditActions.js` (what may be recorded) · `config/sapTransactions.js` (transaction codes) · `config/emailTemplates.js` · `config/tenantModels.js`.

**Identity (three collections, three planes — ADR-0007/0008):**
- `Vendor` — supplier plane. Supplier master record *and* supplier login. Role enum is `vendor` only.
- `User` — tenant plane (`client_admin`, `buyer`, `finance`). Tenant-scoped. Created by invitation or tenant provisioning, never by public registration.
- `PlatformUser` — platform plane (`super_admin`, `sap_manager`). Not tenant-scoped; its own login surface under `/api/platform/auth`.
- All three share `models/plugins/credentialsPlugin.js` (bcrypt hashing, single-use hashed reset tokens, `mustChangePassword`, `lastLoginAt`).
- `Invitation` — tenant-scoped, covers staff *and* supplier invites; only the token hash is stored, 7-day expiry, one live invite per email per tenant.

**Auth middleware (`middleware/auth.js`):**
- `protect` — verifies the `Bearer` token, loads the account from the collection its `accountType` names (unscoped, since identity precedes tenancy), **401s if the account's role no longer matches the token** (ADR-0013), rejects platform accounts with 403, then sets `req.auth` (`accountType/id/role/plane/email/clientId/permissions`) plus `req.client`, `req.clientId`, and either `req.vendor`/`req.vendorId`/`req.scopeVendorId` (suppliers) or `req.user` with a null `req.scopeVendorId` (staff), and **binds the tenant context for the rest of the request**. There is no `x-vendor-id` fallback in any environment (ADR-0010).
- `protectPlatform` — the same resolution for `/api/platform/*`, but binds **no** tenant, and answers **404** to a tenant-plane account so the console's existence is never confirmed.
- `requireMfa` — the platform plane's second gate (ADR-0016). Requires that the operator has enrolled an authenticator **and** that this token cleared it (`mfa: true` claim, minted only by `POST /platform/auth/mfa/verify`). Its two refusals are distinguishable via the response's `reason`: `mfa_enrolment_required` vs `mfa_verification_required`.
- `requirePermission(permission)` — the only route guard. Reads `config/permissions.js`; the declaration is discoverable as `fn.permission`, which `tests/route-role-matrix.test.js` walks.
- `requireOnboarded` (`middleware/requireOnboarded.js`) — the **second** supplier gate, and not a permission. Holding `rfq:bid` is a fact about the role; whether the supplier has actually registered is a fact about the record, and a `Draft` account holds the whole supplier permission set from the moment it exists. Refuses `403 { reason: 'registration_incomplete' }` to a supplier whose status is in `VENDOR_PRE_SUBMISSION` (`Draft`/`Pending`/`Rejected` — `config/statuses.js`). Mounted in `routes/index.js` as `protectOnboarded` on rfqs, pos, grns, invoices, payments, reports, asns and logs; deliberately **not** on `/vendors`, `/uploads` or `/dashboard`, which are the registration form, the documents it collects and the shell it renders in. Tenant staff pass through untouched. The frontend mirror is `src/lib/onboarding.js`, and `onboarding.test.js` checks the two status lists against each other.
- `requirePlane(...planes)` — plane assertion for permissions held on more than one plane.

**Other middleware:** `errorHandler` (central, uses `ApiError`; issue #115 — it used to return `err.message` verbatim for **any** error in every environment, only gating `stack` by env, which leaked raw internals to a client whenever a non-`ApiError` reached it — concretely, a `SapDriverError`'s message is composed from the Z-endpoint path called plus SAP's own raw response text. Now a message reaches the client only when `isOperational === true`; the flag already existed on `ApiError` — default `true` — but was completely unread until this fix. `NotImplementedError`, `SapNotFoundError` and `CircuitOpenError` are explicitly `isOperational = true`, their messages being legitimate, already-curated ones a caller needs), `rateLimiter` (`apiLimiter`), `requestLogger`, `validate(schema)` (zod body) / `validateQuery(schema)` (zod query string — issue #118, see §7.1), `upload` (multer).

**Utils:** `ApiError` (badRequest/unauthorized/forbidden/notFound/conflict factories), `asyncHandler`, `redact` (the one definition of what may not reach a log: secrets become `[REDACTED]`, bank account / IFSC / PAN / GSTIN / UTR keep only their last four characters, by key name in objects and by shape in text; used by `logger`, `requestLogger` and `sapLogger`), `logger` (winston), `sapLogger.createSapLog(...)` (writes `SapLog`), `socketEmitter` (`EVENTS` map + `emitToVendor` / `emitToProcurement`), `authToken` (signs/verifies session tokens for all three planes), `requestScope` (`vendorScope` / `requireVendorScope` / `withVendorScope` — the one answer to "whose rows is this request about"), `mailer` (smtp/log/memory transports; `assertMailerConfigured()` runs at boot).

**Registries — one module each, read everywhere, duplicated nowhere:** `config/roles.js` (roles → planes → account collection), `config/permissions.js` (role → permissions), `config/emailTemplates.js` (all outbound copy), `config/auditActions.js` (every auditable action; `recordAudit` rejects anything else), `config/tenantModels.js` (the tenant-scoped collections, iterated by the export and the per-tenant counts), `config/sapTransactions.js` (every BAPI/RFC/OData call — code, type, direction, label; `transaction()` throws on anything else), `sap/drivers/index.js` (the driver catalogue, including the form fields the console renders), and on the frontend `src/lib/platformNav.js` (console nav → permission, asserted against the backend map in `platformNav.test.js`).

**Secrets (Phase 3, extended in Phase 4):** `utils/secretBox.js` — AES-256-GCM with a versioned envelope, keyed by `MASTER_KEY`; production refuses to boot without it, dev/test derive one from `JWT_SECRET`. Two versions: `v1:iv:tag:ciphertext` encrypted directly under the master key (operator MFA secrets), and `v2:…` encrypted under a random per-connection **data key** which is itself wrapped as a `v1` blob (SAP credentials — ADR-0019). A KMS swap replaces `wrapDataKey`/`unwrapDataKey` and nothing else. `utils/totp.js` — RFC 6238, hand-rolled on node crypto, verified against the RFC vectors in `tests/crypto-primitives.test.js`. **Field-level encryption (2.4):** `db/fieldEncryptionExtension.js`, mounted on the base Prisma client beneath both `prisma` and `rawPrisma`, seals `Vendor.pan`, `Vendor.accountNumber`, `Vendor.pendingBankChange.accountNumber` and `Payment.deducteePan` as `v1:` blobs on write and opens them on read (including rows reached through a relation), so no caller changes. A plain value is returned as it is (rows written earlier keep working until `scripts/encrypt-existing-fields.js` seals them); a blob that will not open **throws on access** (wrong or lost `MASTER_KEY`), never returns ciphertext; filtering on these columns is refused; `$queryRaw` sees ciphertext. **Consequence: `MASTER_KEY` now protects supplier bank data. Losing it loses that data, a restored database needs it, and rotating it requires `scripts/encrypt-existing-fields.js --rotate-from-env` (docs/runbooks/key-rotation.md).** `utils/audit.js` — the only writer of `AuditLog`: stamps actor/plane/tenant, redacts secret-shaped keys, throws on an unregistered action (it does **not** mask bank identifiers in `meta`: see finding 2.4 follow-up).

**Services:** `tenantProvisioning.service.js` — creates a `Client` **and** its first `client_admin` as one operation (generated password, emailed once, `mustChangePassword`), rolling the Client back if the admin cannot be created. Also owns slug rules (reserved list, format) and `CLT-####` allocation.

**Socket events** (`utils/socketEmitter.js` `EVENTS`): `po:new`, `grn:received`, `asn:sap_updated`, `payment:cleared`, `rfq:awarded`, `rfq:bid_received`, `vendor:approved`, `log:new`. Emitters take `clientId` as a required first argument after `io`.

**Services:** `verification.service.js` — GSTIN/PAN KYC verification (mock or live third-party per env).

**Ad-hoc scripts:** none. `backend/` used to carry a handful of hand-run probe/`test_*` scripts (one of which printed every client and vendor, emails included); they were deleted and `*.tmp.js` is gitignored. Real tooling lives in `backend/scripts/`.

### 7.1 Complete API Endpoint Map

Base path `/api`. Auth column: **Public** / the permission the route declares (see `config/permissions.js` for who holds it). Phase 2 additions: `/api/users` (staff + invitations, plus `GET /users/roles` — the invitable roles and what each means, served from `config/roles.js`), `/api/vendors/invitations`, `POST /api/auth/invitations/lookup` (a POST for a read: the invitation token is a bearer credential and must not reach an access log — issue #248), `/api/auth/invitations/accept`, `/api/auth/change-password`, `/api/platform/auth/*`. Phase 5 additions: `/api/workspace/*` and `POST /api/vendors`. Phase 6 addition: `GET /api/auth/workspace`. Phase 7 additions: `GET /api/status` (public), `POST /platform/tenants/:clientId/billing/sync-usage`.

`GET /health` (liveness — DB state, socket count) and `GET /status` (public status page — see §5.7) sit directly on the router, ahead of everything else, with no `clientId`.

**Auth** (`auth.routes.js`, public):
| Method | Path | Controller | Notes |
|---|---|---|---|
| POST | `/auth/register` | register | zod `registerSchema`; `pan` optional — derived from the GSTIN, and refused if sent and different (`utils/gstinIdentity.js`, issue #367, also applied by `PUT /vendors/profile` and `POST /vendors`); assigns `vendorId` server-side if absent (`VND-#####`); self-reg starts `Draft`; refused when the workspace has closed self-registration unless the email holds an invitation (ADR-0023); returns `{token, vendor}` |
| POST | `/auth/login` | login | by email or vendorId; returns `{token, vendor}`. On a **real subdomain**, an account belonging to another tenant is refused with the same `Invalid credentials` as a wrong password (ADR-0028) |
| GET | `/auth/workspace` | getWorkspace | Public. Which tenant this hostname is — identity, branding, feature flags — for the signed-out screens. **404** for an unknown slug *and* for a suspended tenant |
| GET | `/auth/me` | getMe | JWT; returns `auth` (role, plane, **permissions**) + `workspace` (identity, branding, feature flags) — the three front ends filter their nav on it |
| POST | `/auth/forgot-password` | forgotPassword | generic response (no enumeration); the link is **emailed**, never logged (ADR-0011) |
| POST | `/auth/reset-password` | resetPassword | SHA-256 token, 1h expiry |

**Vendors** (`vendor.routes.js`):
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/vendors/profile` | JWT | current vendor profile |
| PUT | `/vendors/profile` | JWT | update (`profileUpdateSchema`); flattens legacy nested address/bank |
| POST | `/vendors/profile/submit` | JWT | submit registration → status `Under Review` (from `Pending`) or `Pending Approval`. There is **no** automatic approval any more: a tenant user with `vendor:approve` decides (`PUT /vendors/:id/approve`). Refused if already `Approved` |
| GET | `/vendors/performance` | JWT | scorecard KPIs |
| POST | `/vendors/invitations` | `vendor:invite` | invite a supplier into this workspace |
| POST | `/vendors` | `vendor:create` | **tenant-side create** (`vendorCreateSchema` = the self-registration schema minus `vendorId`/`status`); random password + emailed set-password link (ADR-0026). Since issue #369 the tenant can fill in most of the company profile (GSTIN — PAN and SAP region derived from it — names, business type, contact, address, GST type, TDS section, CIN, MSME number); only legal name, email and GSTIN are required. The welcome email lists what the supplier still has to provide, from `config/registrationChecklist.js`, and the supplier's form opens on the first step with something outstanding |
| GET | `/vendors` | `vendor:read` | `?status` (validated against the registry) · `?search` (name/ID/email/GSTIN) · paginated; response carries `filters.statuses` |
| GET | `/vendors/:id/approval-preview` | `vendor:approve` | what approval will do in SAP: `sapVendorMaster` (`created`/`linked`), the exact VENDOR_CR `request`, and `problems` that would stop it (issue #365) |
| PUT | `/vendors/:id/approve` | `vendor:approve` | approve; body `{ terms? }` — the purchasing terms for this supplier, over the workspace's `purchasingTerms.*` defaults (issue #368; a supplier can no longer set them); audits `vendor.approved`, emails the supplier if the workspace wants that. On a real SAP driver, refuses first (409 `sap_settings_incomplete` / `incomplete_profile`) when VENDOR_CR could not succeed; a SAP refusal answers 502 `sap_vendor_create_refused` with SAP's own message |
| PUT | `/vendors/:id/reject` | `vendor:approve` | reject (`rejectVendorSchema`); audits `vendor.rejected`; only tells SAP about it (`sap.vendorReject`) when the vendor already holds a SAP master (`sapVendorCode` set — never true for a rejection at onboarding, since the master is created only on approval) — it used to call SAP unconditionally, and since no real driver implements `vendorReject`, every real-SAP tenant got a 501 **after** the status had already changed, with no audit entry or decision email produced at all |
| GET | `/vendors/:id` | `vendor:read` | **one supplier in full** — profile, KYC state and documents, plus `activity` (PO/invoice counts and values by status, payments net of TDS, RFQ invitations, GRNs, ASNs — all aggregated live), `recentOrders` (5) and `awaitingDecision` from the status registry. Accepts either the Postgres `pk` (uuid) or the `vendorId`. **Registered last**, or `/:id` swallows `/profile`, `/performance` and `/sap-reference-data` above it |
| PUT | `/vendors/:id/bank-change/confirm-sap` | `vendor:approve` | manual confirmation that an operator applied the XK02 bank-detail change in SAP by hand — only reachable while an approval is waiting on it because the driver couldn't push `vendorBankUpdate` itself (§5.6, §6 `Vendor`) |

`GET /vendors` and every other paginated list endpoint (grn, invoice, payment, po, rfq, plus the platform-plane tenants/sap-audit/jobs lists) validate `?page`/`?limit` through a shared `pagination.validator.js` + `validateQuery` middleware — coerced, positive, `limit` capped at 200 — rather than passing them to Prisma raw (issue #118: an uncapped `?limit` could return every row, and a non-numeric one surfaced as an uncontrolled 500).

**Workspace — the tenant back office** (`workspace.routes.js`, behind `protect`; nothing here takes a `clientId`, it comes from the token):
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/workspace/overview` | `workspace:read` | supplier queue + SLA breaches, sourcing/finance counts, staff, usage vs `limits` |
| GET | `/workspace/settings` | `settings:read` | the registry, grouped, with effective values |
| PATCH | `/workspace/settings` | `settings:manage` | `{settings:{key:value}}`; rejected whole on any bad key (`errors` map); audits `settings.updated` |
| GET | `/workspace/audit` | `audit:read` | this tenant's rows only; platform actors anonymised (ADR-0025) |

**The supplier RFQ screen** (`src/features/rfq/components/RfqView.jsx`) is one searchable list, requests still to quote first, and the selected request beside it. A request is quoted inline in its detail pane — per-line prices with live line totals, quote reference (required on this form, optional in the API), valid until, lead time, Incoterms, freight, GST and discount; the quotation date is read-only because the server dates a bid when it is sent — then confirmed in a "Send this quotation?" dialog. A quoted request shows the bid back read-only, with *Revise quotation* while bidding is open; a revision is the same `POST /rfqs/:id/bid`, which replaces the supplier's bid. Drafts are kept per RFQ in localStorage (`sap_vendor_portal_quote_drafts`). The quote reference, discount and Incoterms are their own `RfqBid` columns (`quoteRef`, `discountPct`, `incoterms`); bids placed before those existed carry them only inside `remarks`, and the screen does not parse them out. Discount and GST are shown to the supplier but are not in the buyer's ranking (`getEvaluationMatrix`: line prices + freight) or the SAP push (line prices).

There used to be a *Submit Quotation* tab (choose the request again from a dropdown) and a *My SAP Documents* tab. The latter merged the two vendor-scoped SAP reads — `GET /rfqs/sap-status` (ME43) and `GET /rfqs/sap-quotations` (ME48) — via `src/lib/sapDocuments.js`, and offered a manual **Update Price (ME47)** action. Both were removed from the screen in Dec 2026: `submitBid` already pushes the bid's prices to SAP's quotation record for any RFQ with a `sapDocNumber` (reported back as `sapSync` and shown in the toast), so the manual push duplicated it. The endpoints below, and `src/lib/sapDocuments.js`, remain and are still tested; no screen calls them.

The **Update Price (ME47)** endpoint — a genuine SAP write, `POST /rfqs/:id/sap-quote-price` → `quotationUpdatePrice` → `ZQUOT_NETPR/QUOT_UPDPR`, confirmed live against the sandbox. This is the one sourcing write that survived the "sourcing is portal-internal" decision above: it updates the net price on line items of a document **SAP already holds**, not a bid against a portal RFQ. ME48 returns no line items; ME43 now does (confirmed live 2026-09-24 — see `LIVE_ME43` in `backend/tests/sap-read-contracts.test.js`), but keyed on SAP's own quotation number with no portal RFQ id to correlate it against. The `:id` in the route is the portal RFQ whose `sapDocNumber` the discovery sweep matched to the document: its items are what `sap-quote-price` validates the line numbers against, **and its own `sapDocNumber` is the document the price is written to**. `sapRfqNumber` in the body is optional and only an assertion about which document the client thinks it is pricing — a mismatch, or an RFQ with no `sapDocNumber` at all, is refused with 409 (issue #245; it used to be the number SAP was actually given, so an invited supplier could price any other tender's document). See `contract.js`'s `quotationUpdatePrice` and `sapTransactions.js`'s `QUOTATION_PRICE_UPDATE` for the full rationale.

**RFQs** (`rfq.routes.js`, all JWT):
| Method | Path | Notes |
|---|---|---|
| GET | `/rfqs` | invited-vendor filtered unless `?all=true`; paginated |
| POST | `/rfqs` | create (`rfqCreateSchema`); portal-internal, so no SAP call and no SAP log (§5.6) |
| GET | `/rfqs/:id` | |
| PUT | `/rfqs/:id/cancel` | → status `Closed` |
| PUT | `/rfqs/:id/reissue` | new deadline, status → `Bidding Open` (`reissueRfqSchema`) |
| POST | `/rfqs/:id/bid` | submit quotation (`bidSchema`); validates invitation/deadline/status/all-lines-priced; GST→taxCode; RFQ stays `Bidding Open` so every invited vendor can bid, not just the first |
| POST | `/rfqs/:id/sap-quote-price` | ME47 — pushes a net price to a SAP-native quotation document (real SAP write, see above); `:id` is the portal RFQ supplying both the line numbers and, via its `sapDocNumber`, the document written to |
| GET | `/rfqs/:id/evaluate` | ME48 weighted scoring matrix |
| POST | `/rfqs/:id/award` | award winner → creates PO with bid prices, status `Awarded` |
| GET | `/rfqs/:id/pdf` | the request itself as a PDF, for an invited supplier or staff; carries nothing sealed (no invitees, bids, award or target price) |
| GET | `/rfqs/:id/export?format=` | the export bridge (see below); `csv` \| `xlsx` \| `json` \| `idoc`, default `csv` |

**The export bridge** (`backend/services/export.service.js`, docs/04-sap-runtime-engineering-plan.md §5.2): once an RFQ is awarded, `GET /rfqs/:id/export` hands back the resulting PO as a downloadable file rather than a live SAP write — the deliberate alternative to the `Z_PORTAL_MAINTAIN_RFQ`/BDC screen-scrape the original spec asked for, which needs ABAP this project doesn't have and breaks on any SAP patch or screen variant. Four formats, all built from one `buildExportPayload({ rfq, po })`: **CSV** (one row per PO line, header fields repeated — the pragmatic default), **structured JSON** (for a buyer's own middleware), an **XLSX-equivalent** (SpreadsheetML/Excel-2003-XML, written by hand with no third-party library — the `xlsx` npm package carries unpatched prototype-pollution/ReDoS CVEs, and this service only ever *produces* a workbook, never parses one, so the dependency wasn't worth taking on), and a **flat-file IDoc** shaped like `ORDERS05`/`PORDCR` (`EDI_DC40`/`E1EDK01`/`E1EDP01` segments, tab-separated — illustrative of the layout, not a byte-exact binary IDoc dump) that a buyer's Basis team can feed through WE19/WE16 if they choose. No WE20 partner profile, no ABAP, no inbound network path from this service. The RFQ detail pane's "Order raised" card (`RfqView.jsx`) surfaces the four format buttons once `status === 'Awarded'`, alongside a "managed in VendorConnect" label making the sourcing boundary a stated product decision rather than a code comment — sourcing itself has no SAP write path (see the "Sourcing is portal-internal" note above); only the resulting PO leaves as a file.

**Evaluation formula (ME48):** `weighted = price*0.40 + technical*0.30 + delivery*0.20 + rating*0.10`, where `priceScore = lowestTotalCost/vendorTotalCost*100`, `deliveryScore = shortestLeadTime/vendorLeadTime*100`, technical default 80. Every default in that formula — vendor rating, technical score, lead time — comes from `config/scoring.js`, so the two invitation paths cannot disagree about them again. **GST→tax code:** 5%→G3, 12%→G2, 18%→G1, 28%→G4.

**POs** (`po.routes.js`, JWT): `GET /pos`, `GET /pos/sap-status` (SAP's own PO/GRN ledger), `GET /pos/:id`, `GET /pos/:id/sap-detail` (one order read live from SAP's `zpo_grn/Detail` for the detail page: parties, addresses, GSTINs, plant, tax, receipts; takes the portal id or SAP's number), `PUT /pos/:id/acknowledge` (`poAcknowledgeSchema`: optional `acknowledgementNo` and per-line `lines[{line, deliveryDate, quantity}]`; where the connection sets `poAcknowledgePath` it writes AB confirmations to the SAP order **first** and needs `lines`, otherwise it is a portal record — ADR-0050; the response's `sap: {sent, warnings}` says which), `POST /pos/:id/asn` (`asnCreateSchema`; recorded locally, GRN discovered from SAP; partial shipments, open-quantity and e-way bill rules in §6 `ASN`), `GET /pos/:id/asn`, `POST /pos/:id/asn/:asnId/cancel` (`asn:create`, `asnCancelSchema` — the supplier withdraws their own open ASN), and `POST /pos/asset` (`po:manage`, `assetPoSchema` — raises an **asset** PO in SAP and records it with the number SAP returns; the only endpoint here that creates an SAP document, ADR-0042). `POST /pos/simulate` is **gone** — see §5.6; `POST /pos/asset` is not its replacement, and does not create material orders. `PUT /pos/:id/status` is also **gone** (issue #60): `PurchaseOrder.status` is derived from line-item/document facts (`services/poStatus.service.js`, applied by `db/poHelpers.js`'s `syncPoStatus`) rather than settable directly.
Invoicing plans: `GET /pos/:id/invoice-plan` (`po:read`, now scoped to the caller's own PO for a supplier — the plans on the order, each with a summary, plus a flat `billable[]` of what may be invoiced today), `PUT /pos/:id/items/:line/invoice-plan` (`po:manage`, `invoicePlanSchema` — configures or replaces a plan and pushes it to SAP before saving), `DELETE /pos/:id/items/:line/invoice-plan` (`po:manage`; refused once a date has been billed), `PUT /pos/:id/items/:line/invoice-plan/lines/:lineNumber/block` (`po:manage` — FPLT-FAKSP, withholds one date without touching the schedule), `POST /pos/:id/invoice-plan/sync` (`po:manage` — adopt what SAP holds). Suppliers hold `po:read` but never `po:manage`, so they read a plan and bill it; they do not set one directly — but they can **propose** a dates-only change for a buyer to act on (§5.6, §6 `InvoicePlan`): `PUT /pos/:id/items/:line/invoice-plan/propose` (new permission `po:invoice-plan:propose`, own PO only), `PUT .../propose/approve` (`po:manage` — revalidates against current state, then applies through SAP the same way the direct edit does), `PUT .../propose/reject` (`po:manage`, no SAP call).

**ASNs** (`asn.routes.js`, JWT): `GET /asns`; `POST /asns` (`asn:create`, `asnCreateMultiSchema` — every line names its `poId`, all of one order since ADR-0051; optional `acknowledgementNo`); `POST /asns/:asnId/cancel` (`asn:create`). `POST /pos/:id/asn` and `POST /pos/:id/asn/:asnId/cancel` stay for one order; the cancel accepts any order the shipment has a line on.

**ASN approval** (workspace setting `shipments.asnApprovalRequired`, **on by default** — the user's decision that every supplier's ASN is approved): a submitted ASN is `Pending Approval` — it holds its quantity and invoice number, but no SAP job is queued and `sapSyncState` stays `local`. `POST /asns/:asnId/approve` (`asn:approve`, **client_admin only**) moves it to `Submitted` and starts the goods-receipt watch and the inbound-delivery job (`startSapWork`, the same call a workspace without approval makes on submit). `POST /asns/:asnId/reject` (`asn:approve`, reason required) makes it `Rejected`: quantity and invoice number freed, its orders step back like a cancel, the reason shown to the supplier. Both are conditional updates, so a double approval or an approval racing a cancel settles once; both are audited (`asn.approved`/`asn.rejected`) and pushed to the supplier's socket. The supplier can still cancel a pending ASN. Backend suites that test what happens after approval turn it off with `tests/helpers.js` `withoutAsnApproval()`; `tests/lifecycle-e2e.test.js` and the e2e specs approve through the API instead.

**Changing an ASN** (ASN design D6): `PUT /asns/:asnId` (`asn:create`, own only, `asnCreateMultiSchema`) takes the whole shipment again and replaces lines, details and attachments. Allowed while `Pending Approval`, `Rejected`, `Submitted` or `In Transit` (nothing received). `createAsn` and `updateAsn` share `prepareShipment` (orders, plant, currency, e-way, documents), `checkShipmentInTx` (invoice number and open quantity under the PO locks, with `excludeAsnId` so the shipment's own quantity and number do not count against it) and `shipmentHeader`. A changed `Rejected` ASN is resubmitted: back to `Pending Approval` (or straight to SAP with approval off), rejection cleared. **With approval on, every change to an approved shipment is approved again** (the user's decision): it goes back to `Pending Approval` and SAP is not told. `approveAsn` then changes SAP's delivery from `ASN.sapLines` (what SAP was last given — written when the delivery is created and after each SAP change) to the shipment's lines, and approves only if that worked; `startSapWork` restarts a delivery job that finished while the change waited. With approval off, SAP is changed at once, first. Either way the change uses `inboundDeliveryChange` (contract flag `needsLiveDocument` — never conformance-run; connection field `inboundDeliveryChangePath`, blank refuses with 409) and new lines are refused. The goods-receipt watch keeps running while a change waits: if SAP receives the goods first, the receipt stands. Every order touched before or after is re-derived (`shipmentWithdrawn`). Audited as `asn.changed` with the lines before and after. The admin gets the `asn:changed` socket event; the audit entry records `reapproval`.

**ASN monitor** (ASN design B1; `controllers/asnMonitor.controller.js`): `GET /asns/monitor?plant=&date=YYYY-MM-DD` (`workspace:read` **and** `asn:read` — tenant-wide, so a supplier, who holds `asn:read`, is refused) answers four sections, each capped at 100: `expected` (on the way, expected-arrival date = the day), `pendingApproval`, `sapErrors` (`sapSyncState` failed/orphaned/needs_manual_match, **or** a stopped `createInboundDelivery`/`awaitGoodsReceipt` job — the delivery job's failure never moves `sapSyncState`; each row carries `sapError`) and `overdue` (on the way, expected before the tenant's today). "Today" is the tenant's calendar day (`utils/usage.js` `todayIn`, `localization.timezone`), compared with expected-arrival dates stored as UTC-midnight calendar dates. `POST /asns/:asnId/retry` (`asn:approve`) restarts the shipment's stopped jobs and puts a failed receipt watch back to pending (audited `job.retried`, `via: asn-monitor`). The workspace **Shipments** page shows the monitor (plant and day pickers, tiles, sections with approve/reject/retry for `asn:approve`) above the all-shipments list.

**ASN drafts** (`asnDraft.routes.js`, JWT, all `asn:create` — a supplier's own only; staff have no view): `GET /asn-drafts`, `POST /asn-drafts`, `GET|PUT|DELETE /asn-drafts/:pk`, `POST /asn-drafts/:pk/submit`. A draft (`AsnDraft`: `poId`, `step`, `payload`) has **no ASN number**, reserves no quantity and claims no invoice number; its payload is checked for shape only (`asnDraftSchema`). Submit parses it with `asnCreateSchema` (missing fields come back as `errors` by field) and runs `createAsn` — the same function `POST /pos/:id/asn` uses — deleting the draft inside that transaction, so one draft can only ever become one shipment. At most 50 drafts per supplier.

**GRNs** (`grn.routes.js`, JWT): `GET /grns`, `GET /grns/:id`.

**Invoices** (`invoice.routes.js`, JWT): `GET /invoices`, `GET /invoices/:id`, `PUT /invoices/:id/status`, `GET /invoices/sap-status` (reconciliation against SAP's own MIRO ledger). `POST /invoices` and `POST /invoices/plan` (portal-side invoice submission against a GRN or an invoicing-plan date) are **gone**: MIRO is invoice verification, AP's own transaction against their books, and the portal never posts to SAP on a supplier's behalf, so a local "submit" was only ever a record waiting to be matched against what AP posts — removed entirely, per product decision, along with the frontend submission form and the `invoice:submit` permission. `POST /invoices/:id/miro` and the `invoice:post` permission were already gone before that — see §5.6. An `Invoice` row now comes into existence only via SAP-side discovery: `jobs/handlers/sweepInvoices.js` reads a vendor's MIRO ledger (`vendorMiroDisplay`) the same way `sweepPurchaseOrders.js` reads the PO/GRN ledger, correlates each document to a PO the portal already knows, and claims the oldest not-yet-invoiced GRN against it — a conditional `updateMany` (`invoiceSubmitted: false` in the `WHERE`) inside the same transaction as the `Invoice` create, so a concurrent sweep tick racing for the same receipt loses cleanly rather than double-invoicing it. **`upsertInvoice` can defer a document whose PO or GRN hasn't synced yet — the sweep used to lose that deferral silently.** A "nothing changed since last tick" shortcut compared only SAP's own MIRO answer; once the missing PO/GRN arrived, SAP's answer hadn't changed, so the shortcut fired and the deferred invoice was never recorded, potentially indefinitely (until something unrelated changed SAP's answer). Fixed: the shortcut now also requires that every document SAP lists is already recorded locally — while any is still outstanding, the vendor's documents are reprocessed every tick. `jobs/handlers/sweepPayments.js` then settles it exactly as before.

**Payments** (`payment.routes.js`, JWT): `GET /payments`, `POST /payments`, `GET /payments/sap-status` (SAP's own ledger for this vendor), `GET /payments/tds-summary` (TDS deducted per fiscal quarter — see below), `GET /payments/:id`, `PUT /payments/:id/status`.

**TDS and Form 16A.** `GET /payments/tds-summary` aggregates the tenant's own `Payment`
rows by **Indian fiscal quarter** (`utils/fiscalPeriod.js` — FY runs Apr–Mar, Q1 is
Apr–Jun; the older code filed rows by *calendar* quarter of *now*, which put a January
payment in the wrong return period). It reports tax actually withheld, and leaves
`section`/`deductorTan` **null** until SAP supplies them — they need the withholding-tax
reporting API. It is deliberately **not** a Form 16A: that is a statutory certificate the
buyer issues from TRACES after filing its quarterly Form 26Q, and the portal cannot know
whether that happened, so no row carries a filing status. The screen's "Request
Certificate" action copies a request for the supplier to send to their buyer's
finance team — the portal has no channel that reaches a person (issue #109). Until Phase 8 this
registry was five **hardcoded** quarters with invented amounts and reference numbers,
badged "Filed & Signed" against the supplier's real PAN.

**Chats** — removed entirely (issue #168). Supplier↔buyer messaging was confirmed out of scope; nothing in the application had ever called the routes (issue #109 already stripped the frontend's fetch/send calls), so the routes, `chat.controller.js`, `ChatMessage`/`ChatSender`, the `chat:read`/`chat:write` permissions and the `features.supplierChat` flag were deleted rather than kept as unused foundation. `PurchaseOrdersView.jsx`'s "Communication Desk" drawer — a local-only fake chat UI never wired to any of the above — went with it.

**Uploads** (`upload.routes.js`, JWT): `POST /uploads` (multer single `file`), `GET /uploads` (list), `GET /uploads/:id` (download), `DELETE /uploads/:id`.

**Reports** (`report.routes.js`, JWT): `GET /reports/statement` (PDF account statement), `GET /reports/invoice/:id` (PDF), `GET /reports/metrics` (this *workspace's* own totals — suppliers, RFQs, orders, invoices, payments and payment volume, every count bound to the caller's tenant. It was named "platform metrics", which it has never been; the platform plane's cross-tenant board is `platform.controller.js`, issue #289), and the supplier's four CSV exports — `GET /reports/exports/{spend-by-material,invoice-ageing,account-ledger,tds}` (`reportExport.controller.js`, `report:read`, vendor-scoped). Each writes **every** matching row: they exist because the browser used to build these files from one page of a list endpoint and name the result a complete export (issue #280). They take no `page`/`limit`.

**SAP logs** (`saplog.routes.js`, JWT): `GET /logs` — the BAPI console feed.

**Dashboard** (`dashboard.routes.js`, JWT, `dashboard:read`): `GET /dashboard/summary` — **every headline figure the supplier's Overview and Reports screens show**, counted and summed in the database by `services/supplierSummary.service.js`: PO counts by status with order value by month/material/plant, GRNs awaiting invoice, invoice counts/values with ageing buckets and the outstanding amount net of part payments, payment gross/net/TDS totals, the twelve-month invoiced-vs-paid series, RFQs invited vs quoted, and the ledger balance. Vendor-scoped for a supplier, tenant-wide for staff (`scope` says which). The screens *render* this; they do not aggregate `state.pos`/`state.invoices` themselves, which is what made every supplier figure a function of page size (issue #280). Status groupings come from `config/statuses.js`. `GET /dashboard/sap-status` — the caller's own workspace SAP state (`healthy`/`degraded`/`failing`/`unknown`, circuit breaker included), environment and last successful sync, from `utils/sapHealth.js` (shared with `GET /platform/health`). No SAP error text: suppliers read it too. Feeds the single SAP indicator in the app top bar.

**Platform console** (`platform.routes.js`). `/auth/*` needs an operator token; **everything below it also needs `requireMfa`**. A tenant or supplier token gets **404** anywhere here.
| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/platform/auth/login` | Public | returns a half-session (`mfa:false`) + `next`: `change_password` \| `enrol_mfa` \| `verify_mfa` |
| POST | `/platform/auth/forgot-password` · `/reset-password` | Public | generic response; link points at `/platform/reset-password` |
| GET | `/platform/auth/me` | `self:read` | adds `mfa: {enrolled, verified}` so the console knows which step to show |
| POST | `/platform/auth/change-password` | `self:read` | returns a fresh token keeping its MFA standing |
| POST | `/platform/auth/mfa/enrol` | `self:read` | returns the secret + `otpauth://` URI **once**; stored encrypted |
| POST | `/platform/auth/mfa/verify` | `self:read` | completes enrolment or clears the factor; mints the only token `requireMfa` accepts. Per-operator lockout (5 wrong codes → 429), each failure audited `operator.mfa_failed`, and a code works once (ADR-0045) |
| GET | `/platform/tenants` | `tenant:read` | `?status`, `?plan`, `?q`, paginated |
| POST | `/platform/tenants` | `tenant:manage` | **creates the tenant and its first `client_admin`**; credentials emailed, never returned |
| GET | `/platform/tenants/:clientId` | `tenant:read` | configuration + administrators + per-collection counts |
| PUT | `/platform/tenants/:clientId` | `tenant:manage` | `companyName/plan/limits/branding/featureFlags` only — `clientId` and `slug` are immutable |
| POST | `/platform/tenants/:clientId/suspend` · `/reactivate` · `/terminate` | `tenant:manage` | termination is **soft** (ADR-0015); takes effect on the tenant's next request |
| GET | `/platform/tenants/:clientId/export` | `tenant:manage` | the one place an operator sees tenant documents; one audited action |
| POST | `/platform/tenants/:clientId/administrators/:userId/credentials` | `tenant:manage` | re-issues a temporary password by email |
| POST | `/platform/tenants/:clientId/billing/sync-usage` | `tenant:manage` | computes current usage and reports it to the billing provider (§5.7); operator-triggered |
| GET/POST | `/platform/operators` | `operator:manage` | super_admin only; new operators get emailed credentials + must enrol MFA |
| PUT | `/platform/operators/:id` | `operator:manage` | name/role; cannot change your own role |
| POST | `/platform/operators/:id/suspend` · `/reactivate` | `operator:manage` | cannot suspend yourself or the last active super admin |
| POST | `/platform/operators/:id/mfa/reset` | `operator:manage` | lost-device recovery; kills their sessions' console access |
| GET | `/platform/audit` | `platform:audit:read` | `?clientId,?action,?subject,?actorId,?plane,?from,?to`, paginated |
| GET | `/platform/audit/filters` | `platform:audit:read` | filter values from the registries, not from the data |
| GET | `/platform/health` | `platform:health:read` | per-tenant SAP status, driver, circuit, error rate, usage vs limits, active users |
| GET | `/platform/tenants/:clientId/sap` | `sap:configure` | both environments + the driver catalogue; credential **names** only |
| PUT | `/platform/tenants/:clientId/sap/:environment` | `sap:configure` | configure/edit; validated by the driver; clears `lastTest` |
| POST | `/platform/tenants/:clientId/sap/:environment/test` | `sap:configure` | tests on a transient adapter; never trips the live circuit |
| POST | `/platform/tenants/:clientId/sap/promote` | `sap:configure` | switches `Client.sapEnvironment`; production requires a passing test |
| GET | `/platform/tenants/:clientId/sap/audit` | `sap:configure` | the append-only `SapConnectionAudit` for this tenant |

---

## 8. Frontend Architecture (`src/`)

### 8.1 App Router routes (`src/app/*/page.jsx`)
This *is* a real multi-route App Router app. (Earlier `workflow/` docs described a single-page `activeTab` router; they were removed on 14 Sep 2026 — see `git log` if that history is needed.) Each page is a thin `'use client'` wrapper that pulls state from `usePortal()` and renders a feature View:

| Route | Renders | Feature |
|---|---|---|
| `/` | `DashboardView` | dashboard |
| `/registration` | `RegistrationView` | profile |
| `/rfqs` | `RfqView` | rfq (full lifecycle UI, large) |
| `/pos` | `PurchaseOrdersView` | purchase-order |
| `/invoices` | `InvoiceProcessingView` | billing |
| `/payments` | `PaymentTrackingView` | payments |
| `/performance` | `PerformanceView` | dashboard |
| `/analytics` | `ReportsAnalyticsView` | dashboard |
| `/admin` | — | **gone**: redirects to `/workspace` (Phase 5 promoted it, ADR-0024) |
| `/workspace`, `/workspace/suppliers`, `/workspace/suppliers/[id]` (one supplier in full — profile, compliance documents, trading history; the row click from the directory), `/workspace/users`, `/workspace/settings`, `/workspace/audit` | the tenant back office | **a different plane** — see §8.9 |
| `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password` | auth pages | rendered in a centered "auth-mode" layout, no shell |
| `/platform`, `/platform/tenants`, `/platform/tenants/[clientId]`, `/platform/operators`, `/platform/audit`, `/platform/reset-password` | the platform console | **a different plane** — see §8.8 |

`activeTab` is derived from `pathname`; `setActiveTab(id)` does `router.push`.

### 8.2 Providers & layout (`src/app/layout.jsx`)
Nesting: `ThemeProvider` → `ShellProvider` → `PortalProvider` → `PortalLayout` → `{children}`. A `beforeInteractive` inline script resolves dark/light theme pre-paint (localStorage `vc-theme`) to avoid flash. Font: Inter, **self-hosted** as one variable `.woff2` under `src/app/fonts/` via `next/font/local` (not `next/font/google`) — a build that fetched them from `fonts.gstatic.com` at build time failed CI on a network hiccup with nothing wrong in the code; no build-time network dependency.

- **`ThemeProvider`** (`lib/theme-context.js`) — light/dark toggle.
- **`ShellProvider`** (`lib/shell-context.js`) — now only holds the legacy `activeTab` state (`useShell()`). The SAP payload-log feed and the docked `BapiConsole` it used to drive are gone.
- **`PortalProvider`** (`lib/portal-context.js`) — **the central orchestrator** (see §8.3).
- **`PortalLayout`** (`components/portal/PortalLayout.jsx`) — if on an auth page, renders a centered wrapper; otherwise the supplier chrome through the shared `components/shell/AppShell.jsx` (sidebar and top bar), with `SapStatus`, `NotificationsMenu`, `ThemeToggle`, `UserMenu` and `CommandPalette`. The supplier's modules come from `components/portal/supplierModules.js`, filtered by `modulesFor` (`lib/onboarding.js`); the back-office link comes from `useWhoami()`.

### 8.3 `PortalProvider` — the hub (`lib/portal-context.js`)
Composes all feature hooks and exposes them plus cross-cutting handlers via `usePortal()`:
- Instantiates: `useProfile`, `usePOs(profile)`, `usePayments(profile)` (issue #111 — it used to take no arguments, so its mount effect never re-ran once a token appeared after the sign-in page mount; the dashboard's first render post-login showed "No payments yet" regardless of real history until a manual reload. Now shaped like `usePOs`/`useInvoices`; `payments` starts `null` rather than `[]` so "not loaded yet" is distinguishable from "genuinely none"), `useInvoices(profile, …)`, `useRFQs(profile)`, `useDashboard(profile, clearSapLogs)`.
- **Toasts + notifications:** `addToast(type, message)` pushes an auto-dismissing toast **and** appends to a capped (30) `notifications` history (for the top bar's `NotificationsMenu`). `<ToastNotification>` is mounted here app-wide.
- **Auth gating:** redirects to `/sign-in` when no `jwt_token` (except on auth pages); multi-tab logout via `storage` event; `logout()` clears localStorage + redirects.
- **Socket wiring:** on `profile.vendorId`, `initSocket(token, vendorId)` and subscribes to `po:new`, `grn:received`, `asn:sap_updated`, `payment:cleared`, `log:new` — each refreshes the relevant hook, fires a toast, and writes SAP logs.
- **Cross-cutting action handlers** (async, toast success/error from real backend results): `handleCreateRFQ`, `handleBidSubmit`, `handleReissueRFQ`, `handleCancelRFQ`, `awardVendorBidWrapper`, `handleSapQuotePriceUpdate`, `handleCompanySubmit`, `handleResetDatabase` (dev-only; only clears localStorage + reloads — never hit a real DB despite the label). (`handleInvoiceSubmit` and `handleSendMessage` went with invoice submission and chat.)
- **Session isolation (issue #373).** Signing in as a second supplier in the same tab used to show the first supplier's registration form, bank details included, and autosave could write it into the second supplier's record. Now sign-in, sign-out (portal and workspace) and accepting an invitation end in a **full page load** (`lib/session.js`), which drops all in-memory state; sign-out, session expiry and sign-in clear **every** `sap_vendor_*` cache key (`lib/session-storage.js`); a token changed in another tab reloads this one (`handleStorageChange`); and the registration form is built fresh for each supplier and refuses to save unless it was seeded for the supplier now signed in. Do not add a client-side-only sign-out path.
- A legacy `state` object (`{profile, rfqs, pos, asns, grns, invoices, payments, logs, performance}`) is assembled for component back-compat.

### 8.4 Feature-sliced structure (`src/features/<domain>/`)
Each domain follows **`components/` + `hooks/` + `services/`** (+ sometimes `constants.js`, `validation.js`):

| Domain | Key pieces |
|---|---|
| `profile/` | `RegistrationView`, `useProfile`, `profileService`, `validation.js` (+`.test.js`) — pure `validateField` (PIN/email/phone/PAN/GSTIN/account/IFSC) |
| `rfq/` | `RfqView` (create/bid/evaluate/award, largest component), `useRFQs`, `rfqService`, `constants.js` |
| `purchase-order/` | `PurchaseOrdersView`, `usePOs`, `poService`, `poKind.js` (shared PO-kind/pending-invoice-plan-change helper — `hasPendingInvoicePlanChange` badges both the supplier's PO list and, separately, the client_admin's own `workspace/purchase-orders` list component), the New Asset PO form (`src/app/workspace/purchase-orders/new-asset/page.jsx`, `po:manage`-gated, §7.1) |
| `asn/` | The supplier's **ASN** module at `/asn` (sidebar item, ASN design screens V1–V6), one route switched by query: `AsnDashboard` (tiles, shipments list, Drafts tab), `AsnWizard` (`?new=1[&po=]` or `?draft=<pk>` — four steps: plant and PO lines across orders, quantities, shipment details and documents, review; Save draft at any step), `AsnDetail` (`?id=` — progress, lines with receipt variance, details, change, cancel, print), `AsnSlip` (`?slip=` — the A4 slip that travels with the goods; QR text `<ASN>|<SAP delivery>`, `slipCode`, documented in the ABAP request for the SAP gate-entry transaction; `globals.css` prints it alone). Gate entry itself is SAP's Z-transaction: there is no portal gate app. `rules.js` (+`.test.js`) mirrors the API's rules so errors show on the step; `lines.js` is which PO lines can ship. An order's "Send shipment" opens the wizard on that order; the old per-order form is gone |
| `billing/` | `InvoiceProcessingView`, `InvoicesView`, `useInvoices`, `invoiceService` |
| `payments/` | `PaymentTrackingView` (ledger CSV export, TDS registry, dispute and Form-16A request → copied to clipboard for the supplier to send on), `usePayments`, `paymentService` |
| `dashboard/` | `DashboardView`, `PerformanceView`, `ReportsAnalyticsView`, `useDashboard`, `dashboardService`, `constants.js` (INITIAL_PERFORMANCE seed) |

**Convention:** `service` = thin `apiClient` wrappers per endpoint; `hook` = React state + calls the service, returns `{success, error, ...}` shaped results (errors propagate, not swallowed); `View` = presentation, reads from `usePortal()`/props.

### 8.5 Shared UI (`src/components/`)
- `shell/`: the chrome shared by the planes — `AppShell` (sidebar + top bar), `SapStatus` (the single SAP indicator, fed by `GET /dashboard/sap-status`), `NotificationsMenu`, `ThemeToggle`, `UserMenu`, `roleLabel.js`.
- `portal/`: `PortalLayout`, `supplierModules.js` (the supplier's destinations, read by the sidebar and the command palette), `TenantBranding`, `WorkspaceBrand`, `ToastNotification`. The old `Header`, `Sidebar` and `BapiConsole` components no longer exist.
- `ui/`: hand-rolled primitives — `Card, KPICard, FieldCard, Modal, Drawer, StatusBadge, EmptyState, Spinner, TableSkeleton, DataTable, CommandPalette, Page, PasswordChecklist`, `charts.jsx`, `controls.jsx`, `dashboard.jsx`, plus shadcn `button.tsx`. `Modal`'s focus-on-open effect depends on `[open]` alone, not `[open, onClose]` — it used to re-run (and yank focus back to the panel) on every keystroke of a field inside it, because a typical inline `onClose` is a fresh function every render.
- `shared/`: `FileUploadZone`, `SkeletonLoader`. `ErrorBoundary.jsx`.

### 8.6 `src/lib/`
`api-client.js` (fetch wrapper: attaches `Bearer` JWT, 401→clears storage+redirect to `/sign-in` unless on a public auth page; a dropped network connection on a **GET** still returns `null` as before, but on a write method — POST/PUT/PATCH/DELETE — it now **throws** a marked `err.offline` error instead, issue #119, so a caller creating something irreversible (e.g. the New Asset PO screen) can distinguish "confirmed failed" from "connection dropped, outcome unknown" instead of inviting a reflex resubmit on top of a possibly-already-created document), `socket.js` (singleton socket init/close), `portal-context.js`, `shell-context.js`, `theme-context.js`, `session.js` (sign-in/sign-out end in a full page load — issue #373, §8.3), `session-storage.js` (`clearPortalStorage()`: the session token plus every `sap_vendor_*` cache key; no imports, so `api-client.js` can use it), `statusColors.js`, `utils.ts` (`cn()`). Plus small pure helpers with their own tests: `money`, `displayDate`, `docNumbers`, `documentStatus`, `gstin`, `indianStates`, `sapRegion`, `sapFields`, `sapDocuments`, `syncState`, `paymentInvoiceLabel`, `monitoring` (Sentry), `security-headers`.

### 8.7 Client-side persistence (localStorage keys)
`jwt_token`, `clerk_user_id` (legacy), `vc-theme`, `vc_workspace` (the workspace slug remembered after sign-in, `lib/workspace-slug.js`), and the supplier caches — all under the `sap_vendor_` prefix: `sap_vendor_profile_data`, `sap_vendor_portal_{pos,asns,grns,invoices,payments,rfqs,performance,logs}` and `sap_vendor_portal_quote_draft`. **Any new supplier cache must use the `sap_vendor_` prefix**, because `clearPortalStorage()` clears by prefix (issue #373). Deliberately separate from all of the above: `vc_platform_token` for the platform console.

### 8.8 The platform console (`src/app/platform/`)
A second plane inside the same Next app, sharing only the design system.

- **`src/lib/planes.js`** — `isPlatformPath` / `isWorkspacePath` / `hasOwnChrome(pathname)`. Three places consult it, and they are the whole integration with the supplier portal: `PortalLayout` renders `children` bare under `/platform` and `/workspace`, `PortalProvider` does not redirect an operator to `/sign-in`, and `api-client.js` does not hijack a 401 on the platform plane.
- **`src/lib/platform-client.js`** — its own fetch wrapper, its own token key (`vc_platform_token`), and `PlatformApiError` carrying `status` / `reason` / field `errors`.
- **`src/lib/platform-session.js`** — `PlatformSessionProvider` + `usePlatformSession()`. The server decides the flow: `STAGE.SIGNED_OUT → CHANGE_PASSWORD → ENROL_MFA → VERIFY_MFA → CONSOLE`, derived from `/platform/auth/me`. Exposes `can(permission)`.
- **`src/components/platform/PlatformGate.jsx`** — renders the right step of that flow, or the console. `/platform/reset-password` is its only public route.
- **`src/lib/platformNav.js`** — the nav registry; the layout filters it by the operator's permissions, so an `sap_manager` never sees Operators.
- **`src/components/console/primitives.jsx`** — `PageHeader, Notice, Field, Status, Table, Loading, useResource, formatDate`, **shared with the tenant workspace** (it moved out of `components/platform/` in Phase 5). `useResource(loader, key)` reloads when `key` changes and exposes `reload`.

### 8.9 The tenant workspace (`src/app/workspace/`)
The third plane: the client's own back office, for `client_admin` / `buyer` / `finance`. Same contract as §8.8, different plane — and it shares the supplier portal's token (`jwt_token`) and `api-client.js`, because tenant staff and suppliers authenticate through the same `/api/auth` surface.

- **`src/lib/workspace-session.js`** — `WorkspaceSessionProvider` + `useWorkspaceSession()`. Reads `GET /api/auth/me`; stages are `LOADING → SIGNED_OUT | WRONG_PLANE | WORKSPACE`. Exposes `user`, `workspace` (identity + branding + feature flags), `permissions`, `can()`, `refresh()`.
- **`src/lib/workspaceNav.js`** — the nav registry, filtered by the permissions the API reports. `workspaceNav.test.js` checks its permission strings against the **real** backend map, so a typo cannot silently hide a tab.
- **`src/app/workspace/layout.jsx`** — the chrome (tenant name, branding logo, permission-filtered nav) plus the gate: signed-out redirects to `/sign-in`, a supplier gets "not your workspace" rather than a 403 wall.
- **Screens.** `/workspace` overview (queue, SLA breaches, sourcing/finance counts, usage vs limits — every tile links to the screen that acts on it) · `/suppliers` (directory, search, status filter, approve/decline, invite, and the tenant-side **Add supplier** form, `features/profile/components/AddSupplier.jsx` — since issue #369 the company profile, not just identity fields; it shares `REGISTRATION_STEPS` and the option lists with the supplier's own form through `features/profile/registrationSteps.js` and runs the same `validateField` rules) · `/users` (staff, role changes, suspend/reactivate, invitations; roles come from `GET /users/roles`) · `/settings` (renders entirely from the settings registry the API serves — it knows how to draw a boolean, a number and a string, and nothing about which settings exist) · `/audit`.
- **`src/lib/whoami.js`** — `useWhoami()`, the one bit of session the supplier portal's sidebar and command palette need in order to show the back-office link (ADR-0027).

**The supplier plane under tenancy (Phase 6).**
- **`src/lib/workspace-realm.js`** — `useWorkspaceRealm()`, reading `GET /auth/workspace` once (module-cached, like `whoami.js`): whose front door this is, before anyone is signed in. `known` separates "still loading" from "no workspace at this address"; `selfRegistrationOpen` assumes open until told otherwise, because the API is the enforcement point.
- **`src/lib/branding.js`** — pure. `accentVariables(hex)` moves **one** variable, `--color-emerald-default-rgb`, and returns `{}` for anything that is not a six-digit hex colour (ADR-0030); `brandMark(workspace)` picks the tenant's logo or the product's. `branding.test.js` checks it against the real settings registry.
- **`src/components/portal/TenantBranding.jsx`** — sets those variables on `<html>` for the supplier portal and its auth pages; renders nothing. The platform console is deliberately not branded.
- **`src/components/portal/WorkspaceBrand.jsx`** — the mark on a signed-out screen: the buyer's name and logo, VendorConnect as the caption. `/sign-in` hides the register link and `/sign-up` explains itself when the workspace admits suppliers by invitation only.

---

## 9. Authentication & Authorization (current, real)

- **Registration** (`POST /auth/register`): resolves the target workspace first (`utils/resolveClient.js`, ADR-0004) and creates the vendor inside that tenant; bcrypt-hashed password; server assigns `vendorId` (`VND-#####`) unless supplied; self-registered vendors start `Draft`. Self-registration only ever produces a supplier — staff accounts come from an invitation or from tenant provisioning, and `ADMIN_BOOTSTRAP_EMAILS` is gone (ADR-0009). A workspace may close self-registration entirely; an invited supplier still gets in. Returns JWT (30d).
- **Login**: by email or vendorId; bcrypt compare; JWT. Password hash is stripped from all responses (`formatVendorResponse` deletes it — `select:false` alone doesn't cover `create()`/`+password`).
- **Password reset**: `forgot-password` issues a SHA-256-hashed 1h token and **emails** the link (ADR-0011), returning a generic message (no user enumeration); `reset-password` consumes it. The same mechanism gives a tenant-created supplier their first password (ADR-0026).
- **RBAC**: every route declares one permission with `requirePermission(...)`; `config/permissions.js` decides who holds it, and `route-role-matrix.test.js` fails CI on a route that declares none. Nav registries on all three planes filter on the permission list `/auth/me` reports, so a hidden tab and a refused request are the same rule (UX only; the server is the boundary).
- **Identity is server-derived**: the frontend no longer sends `x-vendor-id`; JWT is the source of truth. The `x-vendor-id` header only works as a **dev/test** fallback and is inert when `NODE_ENV=production`.
- **A supplier's scope is not negotiable.** `?all=true` widens a list for tenant staff only. `GET /rfqs` and `GET /logs` used to honour it for anyone, which handed a supplier every RFQ in the tenant and every SAP log payload in it — `VENDOR_CREATE` entries carry other suppliers' bank details. Both now check `isSupplier(req)` first; every other list endpoint already went through `withVendorScope`, which is unconditional. `tests/rbac-hardening.test.js` covers it.
- **Temporary passwords are enforced, not just reported.** Tenant provisioning and operator creation both issue a generated password with `mustChangePassword`. `req.auth.mustChangePassword` is reported on **every** session by `GET /auth/me` (not only in the login response), and `lib/portal-context.js` redirects to `/change-password` until it clears — so a refresh is not a way past it. The platform console enforces the same rule in its own gate (`lib/platform-session.js`).
- **Invitations land on `/accept-invitation`.** `POST /users/invitations` and `POST /vendors/invitations` email a link to that page, which previews the invitation, then creates the staff account outright or hands a supplier off to `/sign-up` when the API answers `next: 'register'`. The public-path list the layout, the session provider and `api-client.js` each need lives once, in `lib/planes.js` (`isAuthPath`).

---

## 10. Testing

**Backend** (`backend/`, Jest + Supertest against a real Postgres instance, `NODE_ENV=test`, `--forceExit`):
`tests/env.js` (Jest `setupFiles`, so it runs before `db/prisma.js` constructs the client) points `DATABASE_URL` at the test database and **throws** if the target's name does not end in `_test` — the suite cannot be pointed at development or production data (issue #107, `backend/config/testDatabase.js`'s `assertSafeToWipe`). **This guard was insufficient on its own**: on 2026-09-23 a run wiped the live development database (a stale checkout, working theory, predating #107's merge) — `tests/setup.js` had trusted that `env.js` had already run rather than checking for itself, and "runs first" is Jest's normal case, not a guarantee. Recovery needed hand-run `pg_surgery` with no backup to fall back on. Fix (issue #143): `tests/setup.js` now calls `assertSafeToWipe` on `process.env.DATABASE_URL` itself, before requiring `db/prisma` at all, independent of whether `env.js` ran — a no-op reconfirmation on a correct run, the one thing standing between a broken run and repeating the incident (`tests/setup-guards-itself.test.js` spawns real child processes to exercise both paths). A separate hardening pass (issue #120, prompted by an unexplained `job-runtime.test.js` timeout that gave no diagnostic information) gives every resolved test `DATABASE_URL` a 15s Postgres `statement_timeout` via the libpq `options=-c statement_timeout=...` startup parameter — a bare `?statement_timeout=` query param is confirmed **not** honored by Prisma's connector — so a genuinely blocked write now fails with a named Postgres error well under Jest's own 30s ceiling, and `resetDatabase()` runs a concurrent watcher polling `pg_locks`/`pg_stat_activity` while its `DELETE` waits, logging the blocking pid/query (checking only from the `catch` is confirmed too late — Postgres clears the canceled backend's lock-wait entry the instant the timeout fires); `jobs/worker.js` exposes `isRunning()` and `afterEach` asserts no test left its tick loop running. `tests/setup.js` then resets every table (`DELETE` with `session_replication_role = 'replica'` to skip FK-trigger ordering, falling back to `TRUNCATE ... CASCADE` if the DB role lacks the privilege) before and after each test; `tests/testApp.js` (real routes + errorHandler, no sockets/CORS/rate-limit), `tests/helpers.js` (`registerVendor`, `createTenantUser`, `createPlatformUser`, `createOperatorSession` — an operator who has already cleared MFA — and `asTenant`). Suites include: `auth.test.js`, `auth-middleware.test.js`, `vendor.test.js`, `vendor-detail.test.js`, `vendor-create-map.test.js`, `rfq.test.js` (full lifecycle + scoring math + award), `rfq-sap-quotations.test.js`, `password-reset.test.js`, `identity.test.js`, **`route-role-matrix.test.js`** (walks the real router; a route with no permission fails CI), **`tenant-isolation.test.js`** (2 tenants × every model × read/update/delete/count, plus API-level 404s), **`tenant-wide-visibility.test.js`**, **`rbac-hardening.test.js`**, **`platform-console.test.js`** (tenant lifecycle, the end-to-end provisioning acceptance test, MFA gating, operator management, audit, health, plane separation), **`crypto-primitives.test.js`** (TOTP against the RFC 6238 vectors; AES-GCM round-trip and tamper rejection), **`sap-adapter.test.js`**, **`sap-conformance.test.js`**, **`sap-read-contracts.test.js`**, **`po-sap-status.test.js`**, **`decimal-money-fields.test.js`**, **`sequential-id-overflow.test.js`**, **`id-collision-retry.test.js`**, **`prisma-error-mapping.test.js`**, **`tds-summary.test.js`**, **`phase7-operations.test.js`**, **`invoice-plan.test.js`**, **`workspace.test.js`** (the tenant back office: overview scoping and SLA counting, the settings registry and its whole-or-nothing patch, self-registration closed but invitations still admitted (the feature-flag-closes-the-API pattern's other half — the 404-per-tenant half — moved to `tests/requireFeature.test.js` when its worked example, supplier messaging, was removed in issue #168), tenant-side supplier creation, decision emails, and the audit view's tenant scope and operator anonymisation), **`tenant-realm.test.js`** (subdomain resolution and its reserved labels, the header ignored in production, the public realm endpoint's 404s, registration and login addressed to one workspace), **`lifecycle-e2e.test.js`** (the phase-6 acceptance test: a full RFQ→bid→award→PO→ASN→GRN→invoice→payment cycle on the mock driver, with a second tenant running the same cycle and seeing none of it — 404 per document, empty lists, no cross-realm login; ADR-0029). New since the last full count (40 suites, 581 passing + 2 skipped, as of 2026-09-17): **`setup-guards-itself.test.js`** (#143, above), **`statement-timeout.test.js`** (#120, above), **`discovery-sweeps.test.js`** (SAP-raised RFQ discovery, §5.6/§6), **`asset-po.test.js`** and **`line-value.test.js`** (issue #108, price-unit division), **`vendor-status-integrity.test.js`** (issue #8c7c19e, status/identity lock), **`vendor-reject-real-sap.test.js`** (rejecting a supplier that already holds a SAP vendor master), plus expansions of `sweep-invoices.test.js` (retry-until-recorded) and `invoice-plan.test.js` (the dates-only proposal rule). **Count on 2026-12-14: 137 suites, 1,726 tests** (1,720 passed, 2 skipped, 4 failed on a loaded Windows machine — see §3). Run `npm test` for the current count rather than trusting a number here — this file is not re-synced on every commit.

**Before adding a test, read the rule in `AGENTS.md`:** if you have to write through Prisma to build a state the API is supposed to produce, that is a finding about the API, not a test helper — and no test name may describe a defect approvingly. This repo's two worst defects both survived inside *passing* tests that did one or the other (ADR-0037). Seeding preconditions you are not exercising stays normal.

**Running them.** `npx jest --runInBand` in `backend/` — parallel is unreliable (shared Postgres instance, table-reset races), so serial is the dependable way to run the whole suite locally and in CI.

`tests/setup.js` seeds the `CLT-0001` tenant before each test, because every request path now resolves one. Test code touching models directly must bind a tenant with the `asTenant()` helper — the same rule application code follows.

**Frontend** (root, Vitest + jsdom + Testing Library, `src/**/*.test.{js,jsx}`). 20 files, 191 tests as of 2026-09-17; since then also **`gst-display.test.jsx`** (issue #113, honest GST display — see §6 `Invoice`/§8.6), **`post-signin-hydration.test.jsx`** (issue #111, a real sign-in→dashboard transition with the token arriving post-mount — no existing page-load suite exercised that), and **`po-manage-gating.test.jsx`** (issue #117, the New Asset PO form refuses to render for a caller lacking `po:manage`, not just hide its button). Later additions include **`sign-in-isolation.test.jsx`** and **`lib/session.test.js`** (issue #373) and **`add-supplier.test.jsx`**, **`registration-resume.test.jsx`** and **`registrationSteps.test.js`** (issue #369). **Count on 2026-12-14: 88 files, 665 tests, all passing** (on Node 25+ only with `NODE_OPTIONS=--no-experimental-webstorage`, §3). Run `npm test` for the current count.

*Pure functions:* `src/features/profile/validation.test.js`, `src/lib/platformNav.test.js` and `src/lib/workspaceNav.test.js` — the two nav registries are checked against the real backend permission map via `createRequire`, so the two languages cannot drift silently — plus `branding`, `onboarding`, `sapDocuments`, `sapFields` and `syncState`.

*The harness* — `src/test/renderWithPortal.jsx`. **The seam is `fetch`, not the modules above it**: stubbing `api-client.js` would skip the code that builds the request, attaches the token and turns a non-2xx body into an error carrying `errors`/`reason`, which is exactly the code a form test needs to be real. A test declares what the *server* says and everything below the component runs for real.

```js
renderWithPortal(<RfqsPage />, {
  plane: 'supplier',            // 'supplier' | 'workspace' | 'platform' | 'bare'
  route: '/rfqs',               // what usePathname() returns
  api: { 'GET /rfqs': { rfqs: [] } },   // '<METHOD> <path>' → body, or { status, body }, or a fn
});
// → { apiMock, socket, navigation, ...RTL }
```

Each plane wraps the page in the provider stack its real layout gives it. `apiMock.unmatched` lists routes the page asked for that the fixture set does not describe; `apiMock.lastBody(method, path)` is the submitted payload. `socket.emitServerEvent('po:new', …)` pushes a server event at the mounted tree. `src/test/fixtures.js` holds empty-but-correctly-shaped responses per endpoint, taken from the controllers that serve them. Two gotchas the harness absorbs: a dynamic route's `params` must be passed through `routeParams()` (a plain `Promise` never settles under the test renderer, and the page suspends forever), and `next/navigation`, `next/link` and `lib/socket` are mocked globally in `src/test/setup.jsx`.

*Coverage:* every `src/app/**/page.jsx` has a render/heading/empty-state smoke test (`supplier-routes`, `workspace-routes`, `platform-routes`, `auth-routes`, `detail-routes`), and **`route-coverage.test.jsx` fails if a new route has none** — the same drift guard the nav registries use, applied to routes. Submit-path tests cover the bid form, ASN, invoice and registration (`bid-submission`, `asn-invoice-submission`, `registration-form`). Behaviour tests cover the platform MFA gate (`platform-gate`), the realtime listeners (`socket-events`) and the honest-SAP-state rule the product rests on (`honest-sap-state`). **End-to-end** (root, Playwright + Chromium, `e2e/*.spec.mjs`). A real browser against the real Next app, the real Express API and a real Postgres, with SAP on the mock driver. `npm run e2e`.

`playwright.config.mjs` brings the stack up itself on ports of its own (5100 API, 3100 web, so a running `npm run dev` is neither disturbed nor mistaken for the server under test) **and on a database of its own** — it resolves `TEST_DATABASE_URL` through the same `backend/config/testDatabase.js` guard Jest uses, and passes it to both web servers. Three pieces are easy to miss:

- **The job worker runs inside the API process** (`e2e/api-server.cjs`). A goods receipt is not posted by the API — `submitASN` enqueues an `awaitGoodsReceipt` job and the worker completes it, the way `deploy/ecosystem.config.js` runs `vendorconnect-api` and `vendorconnect-jobs` as two PM2 apps. Without it a purchase order never gets past "shipped", and it fails *silently*: the job sits at `attempts: 0`. It is not spawned from `globalSetup` because on Windows Playwright puts setup's children in a job object that closes when setup returns.
- **`globalSetup` zeroes the mock SAP's delays** by writing a real `SapConnection` row for the tenant (`timings.goodsReceiptMs`/`paymentRunMs`). The 10s/12s defaults are right for a demo and poison for a test: the first poll finds nothing and re-polls on a 30s interval (`jobs/kinds.js`). It **merges** into the existing `config` rather than replacing it — Prisma writes a Json column wholesale, and the bare `{ timings }` it used to pass dropped every endpoint path the connection held (issue #107).
- **There is no environment variable that selects the mock driver.** `globalSetup`'s `SapConnection` row is what does it. `SAP_MOCK_MODE` is gone; it never selected anything.

Four specs. `demo-sweep.spec.mjs` loads every route as every demo role (supplier, admin, buyer, finance, and a super admin through real MFA) and fails on console errors, uncaught exceptions, 4xx/5xx API calls, leaked template text or a missing h1; screenshots land in `test-results/demo-sweep/`. `demo-flows.spec.mjs` drives the two demo stories entirely through the UI — a supplier signs up, completes all four registration steps with real uploads (third-party IFSC/PIN lookups blocked, so the manual-entry path is exercised) and is approved by the client admin in the workspace; and a supplier acknowledges, ships and invoices an order through the screens and sees the payment. To run any spec against an already-running `npm run dev` instead of a fresh build: `E2E_HOST=localhost E2E_WEB_PORT=3000 E2E_API_PORT=5000 npx playwright test` (Next's dev server refuses its bundles to a `127.0.0.1` origin). The suite runs against the test database, never `backend/.env`'s, so a demo seeded in development survives an E2E run. The other two: `procure-to-pay.spec.mjs` walks all eight stages (RFQ → bid → award → PO → ASN → GRN → invoice → payment), checking the supplier's own screens along the way — every step driven through the API rather than the UI is marked with why. `competitive-tender.spec.mjs` is the regression net for the two defects issue #24 was written about: two invited suppliers each bid **through the browser** on one tender (#18), and an uninvited one is refused with a 404 that does not confirm the tender exists (#17).

The seed is idempotent and the specs create their own tenders, so a warm database is fine — what they need from `seed-demo` is the accounts.

**Bugs found & fixed by tests (historical — the audit log that documented these, `IMPLEMENTATION_PLAN.md`, has since been removed; see `git log` for detail):** RFQ `submitBid` TDZ crash on non-invited vendors; password hash leaking in register/login responses.

---

## 11. Design System — "Ledger" (`src/app/globals.css`)

**`src/app/globals.css` holds the tokens and is now the reference**, together with the
rules below. Ledger replaced "Cream & Coral" in the 2026-10 redesign. The written reference,
`docs/redesign/design-system.md`, and the rest of `docs/redesign/` were removed in `a444deb`
(recover with `git show a444deb^:docs/redesign/design-system.md`). `/__design` (dev only,
`src/app/%5F%5Fdesign/`) renders every primitive in both themes.

Rules that matter when writing UI:
- Three token layers: primitives (`--slate-*`) → semantic (`--surface`, `--fg-muted`,
  `--accent-text`, `--danger-tint` …, as Tailwind utilities `bg-surface`, `text-fg-muted`)
  → legacy (`--color-*-rgb`, `text-text-tertiary`, `.btn-v` …) mapped onto Ledger values
  until each is unused.
- Cool slate neutrals; one accent, default ink blue `#1E4FD0`. Semantic colours only on state.
- **`--color-emerald-default-rgb` must not be renamed** — it is the one variable
  `src/lib/branding.js` (ADR-0030) writes a tenant's brand colour into. Every accent role
  (`--accent-text`, `--accent-solid`, `--accent-fg`, `--accent-tint`) is derived from it in
  CSS so any tenant colour stays legible in both themes; `npm run check:contrast` verifies.
  Use the derived tokens, never `rgb(var(--color-emerald-default-rgb))` directly.
- Dark mode keys off a `.dark` class on `<html>` (`theme-context.js`), not OS
  `prefers-color-scheme` — so `dark:` utilities must key off that class
  (`@custom-variant dark` at the top of globals.css).
- **Fonts:** Inter for everything; `.num` (column amounts) adds tabular figures, `.mono` stays proportional; `font-mono` is the system monospace, for code and key labels only
  (not dates, statuses or prose). `tabular-nums` everywhere. Sentence case; no
  uppercase-tracked labels; nothing under 12px.
- Statuses go through `StatusBadge` and the one domain map in `src/components/ui/status.js`.

## 12. Docs in `docs/`

`docs/runbooks/` holds the operational playbooks (incident response, tenant
suspension/termination, key rotation, the backup drill — §5.7). `docs/*.md` at that level
holds forward-looking engineering plans meant to be executed phase-by-phase (e.g.
`docs/04-sap-runtime-engineering-plan.md`) — read a plan's own "Status" line before assuming
it is still current against the code.

Removed from the repository, recoverable via `git log`/`git show`:
`PRODUCT.md` and `IMPLEMENTATION_PLAN.md` (an earlier audit + remediation log);
the whole `workflow/` directory and `PROJECT_ARCHITECTURE_FLOW.md` (pre-auth, pre-Postgres,
pre-multi-route planning docs describing SAP methods that no longer exist);
`docs/01-PRD.md` and `docs/02-TRD-architecture.md` (a v1.0 PRD/TRD for "CustomerConnect"
specifying a NestJS + TypeScript stack that was never built);
`DESIGN.md` (superseded by §11);
`SAAS_IMPLEMENTATION_PLAN.md` (the SaaS plan, carried out — last in `8d0381d`);
`HOSTING_PROVIDER_HANDOFF.md`, `docs/redesign/` and `docs/abap-requests/vendor-bank-update.md`
(all removed in `a444deb`; use `git show a444deb^:<path>`).

Still present in `docs/` besides the runbooks: `03-verification-layer-design.md`,
`04-sap-runtime-engineering-plan.md`, `guardrails.md`, `open-decisions.md`,
`design/sessions-and-csrf.md`, the two `abap-requests/` specs (§1), and two `.docx`
project descriptions.

**When docs conflict with code, trust the code**, then this PROJECT_CONTEXT.md, then `docs/`.

---

## 13. Conventions & Gotchas (read before editing)

1. **Two packages, two test suites.** Backend changes → `cd backend`. Frontend build/test at root.
2. **SAP goes through the adapter, always.** No controller imports a driver or writes a SapLog: it calls `getSapAdapterForClient(req.clientId)` and then a contract method (§5.6). The simulator is the `mock` driver. Adding a call means adding a transaction to `config/sapTransactions.js`, a method to `sap/contract.js`, and an implementation to every driver — the skeletons inherit `not_implemented` automatically.
3. **`vendorId` (string) is the link, not `pk`.** Many queries use `OR: [{vendorId}, {clerkId: vendorId}]` for legacy compat.
4. **`clerk*` names are legacy.** Clerk auth was abandoned for local JWT; `clerkUserId`/`clerkId` persist as identifiers only.
5. **App Router is real** — pages live in `src/app/*/page.jsx`; navigation is `router.push`. Ignore older "activeTab-only SPA" descriptions.
6. **Feature-sliced pattern:** put new domain logic in `src/features/<domain>/{components,hooks,services}`; hooks return `{success, error}`; don't swallow errors; surface via `addToast`.
7. **Design rules are strict:** 0px radius, no shadows, mono font for data. See §11.
8. **There is no role-elevation endpoint, and no `admin` role.** `ADMIN_BOOTSTRAP_EMAILS` was removed by ADR-0009 and the server refuses to start if it is still set (§4) — staff arrive by invitation or tenant provisioning. Roles and their planes live in `config/roles.js`; statuses in `config/statuses.js` — never inline either list.
9. **Modified Next.js 16** — consult `node_modules/next/dist/docs/` before using Next APIs (AGENTS.md mandate).
10. **Committed artifacts** (`backend/logs/`, `backend/uploads/`, root `node_modules` entries in git) are not source; don't treat them as such.
11. **`apiClient` returns `null` on network failure for GET; a write method (POST/PUT/PATCH/DELETE) throws a marked `err.offline` error instead** (issue #119) — callers must handle both, and a screen that creates something irreversible should show a dedicated "could not confirm the outcome" state rather than an ordinary error banner.
12. **Backend tests run with `--forceExit`** (in the `npm test` script). The 5s registration auto-approve timer that first required it is gone (§7.1); the flag stays as a guard against open handles such as sockets and pooled database connections.
13. **Sequential business ids come from a counter, not a scan.** `utils/nextSequentialId.js` allocates `RFQ-YYYY-NNN` / `PO-YYYY-NNNN` with one atomic `UPDATE ... RETURNING` against `document_counters` (one row per tenant + prefix), so it is O(1) in the tenant's document count and two allocators — an award inside its transaction, a discovery sweep outside one — can never be handed the same number. A counter with no row yet seeds itself past the highest suffix already present, which is how rows predating the table and SAP-originated documents are absorbed. Gaps from rolled-back transactions are expected and harmless. Never compare id suffixes as strings (`'1000' < '999'`); see `tests/sequential-id-overflow.test.js`.
```
