# St Francis Parish API

Cloudflare Worker API with D1 for parish records and R2 for media files.
The authentication pages and admin content-management pages use this API.

## Local development

Requirements: Node.js and npm.

```powershell
npm install
Copy-Item .dev.vars.example .dev.vars
```

Replace `AUTH_SECRET` in `.dev.vars` with a random value. For example:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

The production client calls `https://st-francis-chms.st-francis.workers.dev`.
For local development, set `VITE_API_BASE_URL` empty in `.env.local` so Vite
proxies `/api` to the local Worker.

Initialize the local database, start the Worker, and create the initial
super-admin account:

```powershell
npm run db:migrate:local
npm run dev
npm run admin:create-super-admin
```

Local development uses Wrangler's local D1 and R2 emulation. It does not need
Cloudflare account credentials or access to remote resources. The bootstrap
command asks for the super admin's full name, phone, email, and a masked
password; it never sends a verification email. It targets local D1 by default.
Use `npm run admin:create-super-admin -- --remote` only when intentionally
creating the account in a configured remote database.

There can be at most three super-admin accounts and one ordinary admin
account. Create super admins from the shell with
`npm run admin:create-super-admin`; create the ordinary admin with
`npm run admin:create-admin`. Both commands ask for full name, email, phone,
and a password, and require a password change at first sign-in. No email or
SMS verification code is sent.

## API

Only accounts with the `admin` or `super_admin` role can sign in. Login checks
the account's email, phone number, and password against D1. Shell-created
accounts must change their initial password after the first successful
sign-in. Google sign-in and public account registration are disabled.

Parishioner registration is a separate public form and does not create a
sign-in account. A submission creates a parish family, the registrant and
family-member rows, the selected sacraments and societies, plus a compatible
parishioner record for the admin list. Single registrants are linked to at least
one named parent; married registrants can add up to 30 family members. The
form collects name, phone, address, date of birth, state/LGA, marital status,
family role or parent names, sacraments and societies.

Authentication endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/auth/login` | Admin sign-in with `email`, `phone`, and `password` |
| `GET` | `/api/v1/auth/me` | Read the authenticated account |
| `POST` | `/api/v1/parishioners/register` | Public parishioner registration; no bearer token or login account |
| `POST` | `/api/v1/auth/change-password` | Change a password using the current session |
| `GET` | `/api/v1/auth/users` | List accounts for super admins |
| `POST` | `/api/v1/auth/reset-password` | Super-admin reset for an ordinary admin; returns a temporary password once |

Sign-in returns a 12-hour bearer session for the browser; no verification
token or code is sent to the user. Account registration is restricted to the
shell commands above. All record and media endpoints require an administrator
session. `/api/health` remains unauthenticated.

Super admins can reset ordinary-admin passwords from the Users panel. The
generated temporary password is displayed once, invalidates the account's
existing sessions, and requires a password change at the next sign-in. Share it
with the account holder through a secure channel.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/records/:resource` | List records; supports `limit` and `offset` |
| `POST` | `/api/v1/records/:resource` | Create a record from a JSON object |
| `GET` | `/api/v1/records/:resource/:id` | Read a record |
| `PUT` | `/api/v1/records/:resource/:id` | Replace a record |
| `PATCH` | `/api/v1/records/:resource/:id` | Merge fields into a record |
| `DELETE` | `/api/v1/records/:resource/:id` | Delete a record |
| `GET` | `/api/v1/media` | List media metadata |
| `POST` | `/api/v1/media?filename=...&category=...` | Upload raw file bytes |
| `GET` | `/api/v1/media/:id/file` | Stream a stored file |
| `DELETE` | `/api/v1/media/:id` | Delete a media file and its metadata |

Supported record resources are `parishioners`, `users`, `societies`,
`activities`, and `announcements`. Record bodies are JSON objects. Media
uploads accept images, common video formats, and PDF/Word documents up to 20
MiB. Send the file as the request body with its MIME type in `Content-Type`;
`filename` and `category` are optional query parameters. Uploads are stored in
R2 and media metadata, including a relative `/api/v1/media/:id/file` URL, is
stored in D1. File retrieval and deletion require an administrator session;
the admin client fetches the file through the authenticated endpoint instead
of exposing a public R2 URL. Parishioner profile images and sacrament
certificates use the public `/api/v1/parishioners/upload` endpoint and their
URLs are associated with the registration in D1.

The public parishioner registration accepts `fullName`, `phone`, `houseAddress`,
`stateOfOrigin`, `localGovernmentArea`, `dateOfBirth` (`YYYY-MM-DD`),
`maritalStatus` (`Single` or `Married`), and `familyName`. Married registrations
also require `roleInFamily` and at least one `familyMembers` entry, each with
`name`, `gender`, and `role`. Single registrations require `motherName` or
`fatherName`. `sacramentsReceived`, `societies`, `profileImageId`, and
`sacramentCertificates` are optional.

## Cloudflare resources

The Worker is deployed at
`https://st-francis-chms.st-francis.workers.dev`. It uses the
`st-francis` D1 database and `st-francis` R2 bucket. Before deploying this
revision, apply the pending D1 migrations to the intended target. `AUTH_SECRET`
is stored as a Worker secret; `ALLOWED_ORIGINS` is set in `wrangler.jsonc`.

The client files in `client/public/` and `client/src/assets/` have also been
copied into the private R2 bucket under `client-assets/`, preserving their
relative paths. This copy is not a public asset host; the frontend still needs
to be built and deployed separately, and does not currently load these files
from R2.

To build and redeploy the Vite client, set `VITE_API_BASE_URL` to the Worker
URL. The configured frontend origin is
`https://st-francis.st-francis.workers.dev`. Never put `AUTH_SECRET` in
frontend environment variables or source code.

Build and deploy the frontend Worker from the repository root:

```powershell
Set-Location client
npm run build
Set-Location ..\server
npx wrangler deploy --config ..\client\wrangler.jsonc
```

The client Wrangler configuration deploys `client/dist` to the existing
`st-francis` Worker and preserves SPA routing for client-side routes.

The GitHub Actions workflow at `.github/workflows/deploy-frontend.yml` deploys
on changes to the frontend on the repository's default branch, and can also be
started manually. Configure these repository **Actions variables**:

| Name | Value |
| --- | --- |
| `VITE_API_BASE_URL` | `https://st-francis-chms.st-francis.workers.dev` |

Add a repository **Actions secret** named `CLOUDFLARE_API_TOKEN`, created from
Cloudflare's **Edit Cloudflare Workers** token template and scoped to the
account in `client/wrangler.jsonc`. Do not put this token in a repository
variable or commit it to source.

Create the production super-admin account from an interactive terminal after
the remote schema is ready:

```powershell
npm run admin:create-super-admin -- --remote
```

For future schema changes, review the remote D1 target before running
`npm run db:migrate:remote`. Deploy Worker code updates with `npm run deploy`.

Run `npm run typecheck` to regenerate binding types and check TypeScript, or
`npm run deploy:dry-run` to validate the Worker bundle without deploying it.
