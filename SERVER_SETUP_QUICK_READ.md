 # VendorConnect Server Quick Read

VendorConnect runs as three Node.js processes (web, API, job worker) behind one
Nginx domain. Only the web and the API take traffic.

```text
Browser
  -> Nginx /             -> Next.js frontend on 127.0.0.1:3000
  -> Nginx /api/         -> Express API on 127.0.0.1:5000
  -> Nginx /socket.io/   -> Express Socket.io on 127.0.0.1:5000
```

## What To Run

```text
Root package      frontend    Next.js 16 + React 19
backend package   API         Express 5 + Socket.io + PostgreSQL/Prisma
PostgreSQL        database    external Postgres URL or local PostgreSQL
PM2               process     keeps frontend and backend alive
Nginx             proxy       routes web, API and websocket traffic
```

PM2 config is already present:

```text
deploy/ecosystem.config.js
  vendorconnect-web  -> repo root, next start -p 3000
  vendorconnect-api  -> backend/server.js, port 5000
  vendorconnect-jobs -> backend/jobs/worker.js (SAP job worker, no port)
```

The job worker is required. It records goods receipts, invoices and payments
from SAP and runs data retention. Without it, a shipped order never gets a
goods receipt and an invoice is never paid.

Nginx config is already present:

```text
deploy/nginx.conf
  /api/       -> backend:5000
  /socket.io/ -> backend:5000 with websocket upgrade headers
  /           -> frontend:3000
```

## Install And Start

```bash
# frontend
npm ci
npm run build

# backend
cd backend
npm ci
npx prisma generate      # npm 11.21+ skips Prisma's install script; run it yourself
npx prisma migrate deploy
cd ..

# production processes
pm2 start deploy/ecosystem.config.js
pm2 save
```

## Required Backend Environment

Create `backend/.env`.

Important values:

```text
PORT=5000
DATABASE_URL=postgresql://<user>:<password>@localhost:5432/sap_vendor_portal?schema=public
FRONTEND_URL=https://your-domain.com
PORTAL_BASE_DOMAIN=your-domain.com
ALLOWED_ORIGINS=https://your-domain.com
NODE_ENV=production
JWT_SECRET=<random, 32+ characters: openssl rand -hex 32>
INTERNAL_KEY=<a different random value, 32+ characters>
MASTER_KEY=<strong key/passphrase for encrypted SAP/MFA secrets>
MAIL_TRANSPORT=smtp
SMTP_HOST=<smtp host>
SMTP_PORT=<smtp port>
SMTP_USER=<smtp user>
SMTP_PASSWORD=<smtp password>
MAIL_FROM=<sender email>
STORAGE_DRIVER=s3
S3_BUCKET=<private bucket name>
S3_REGION=<region, e.g. ap-south-1>
S3_ACCESS_KEY_ID=<access key for a user limited to that bucket>
S3_SECRET_ACCESS_KEY=<its secret>
```

Uploaded documents (bank proofs, PAN, GST certificates) live in that bucket, not
on this server. `S3_ENDPOINT` and `S3_FORCE_PATH_STYLE=true` are for a provider
other than AWS. See `docs/runbooks/object-storage.md`.

Use `backend/.env.example` as the full reference.

These are exactly the variables the server requires: it validates them at boot
(`backend/config/validateEnv.js`) and exits rather than starting half-configured.
Retired variables (`CLERK_*`, `MONGO_URI`, `ADMIN_BOOTSTRAP_EMAILS`) are also
refused at boot — remove them if an older `.env` still carries them.

## Tenancy Mode

```text
PORTAL_TENANCY_MODE unset or "subdomain"   each tenant at <slug>.PORTAL_BASE_DOMAIN
PORTAL_TENANCY_MODE=account                one address for everyone
```

The default needs wildcard DNS, a wildcard certificate and a matching Nginx
`server_name`. With `PORTAL_TENANCY_MODE=account` none of that is needed:
everyone signs in at the one address, the account decides which workspace it
belongs to, and `PORTAL_BASE_DOMAIN` becomes optional. A tenant's administrator
shares `https://<your-domain>/sign-in?workspace=<slug>` (branded sign-in) and
`https://<your-domain>/sign-up?workspace=<slug>` (supplier self-registration) with
their suppliers. A value other than `subdomain` or `account` stops the server
at boot. See ADR-0044.

## Database

PostgreSQL stores everything, through Prisma. Apply the schema before the first
boot:

```bash
cd backend
npx prisma migrate deploy
```

Tables:

```text
Client tenants
Vendor suppliers
User tenant staff
PlatformUser platform operators
RFQ, PurchaseOrder, ASN, GRN, Invoice, Payment
Document metadata
SapLog
SapConnection and SapConnectionAudit
AuditLog
Invitation
```

This is a multi-tenant app. Most data is scoped by `clientId`. Do not manually edit tenant data unless you know the tenant boundary.

## Login Planes

```text
/             supplier portal      uses localStorage jwt_token
/workspace    tenant back office   uses same jwt_token
/platform     platform console     uses separate vc_platform_token
```

Roles:

```text
platform: super_admin, sap_manager
tenant:   client_admin, buyer, finance
supplier: vendor
```

## SAP Reality

SAP is abstracted through `backend/sap`.

Current production-safe default:

```text
mock driver -> simulates SAP calls, GRN, MIRO and payment
```

Real SAP driver paths exist:

```text
s4_odata -> implemented: speaks the custom Z REST endpoints of a live S/4 system.
            One method (vendor bank update) still needs a manual XK02 confirmation.
            The inbound-delivery writes stay off until a connection sets their paths.
ecc_rfc  -> skeleton: only the connection test is real
```

The driver is chosen per tenant (the `SapConnection` row), not by an
environment variable. A tenant with no connection uses the mock driver.

SAP credentials are stored encrypted in PostgreSQL and are configured from `/platform`.

## Health Checks

```text
GET /api/health
GET /api/status
GET /api/platform/health
```

`/api/health` confirms API, PostgreSQL and socket connection count.

## Logs

```text
backend/logs/
pm2 logs vendorconnect-api
pm2 logs vendorconnect-web
pm2 logs vendorconnect-jobs
```

SAP call history is also stored in PostgreSQL as `SapLog`. The job worker
deletes rows older than the tenant's `retention.sapLogDays` setting (default
90 days, range 7-3650), once a day.

## Files

Uploads are handled by the backend with `multer` and stored by the driver that
`STORAGE_DRIVER` names:

```text
s3     -> the private bucket (required in production)
local  -> backend/uploads/ (development; production refuses it unless STORAGE_ALLOW_LOCAL=true)
```

With `local`, make sure `backend/uploads/` is writable by the API process.
See `docs/runbooks/object-storage.md`.

## Do Not Miss

1. Build frontend before `next start`.
2. Backend needs `backend/.env`, not root `.env`.
3. In production, `JWT_SECRET`, `MASTER_KEY` and SMTP config must be real.
4. Keep `/socket.io/` proxy upgrade headers in Nginx.
5. Do not run Socket.io in PM2 cluster mode unless sticky sessions are added.
6. Platform admin is seeded with:

```bash
cd backend
npm run seed:platform-admin -- --email you@example.com --name "Your Name"
```

The script prints a temporary password once. The operator must change it and
enrol an authenticator app (MFA) at first sign-in to `/platform`.

7. Frontend talks to backend through `NEXT_PUBLIC_API_URL`; set it before build if API is not same domain/proxy.
8. Start the job worker (`vendorconnect-jobs`) with the API. PM2 does this from
   `deploy/ecosystem.config.js`.

