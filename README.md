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

Generate a VAPID key pair for Web Push and add both values to `.dev.vars`:

```powershell
npm run push:generate-vapid
```

Keep `VAPID_PRIVATE_KEY` secret. For production, run these commands and enter
the corresponding generated values when prompted:

```powershell
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
```

Admins can then enable notifications from the Announcements and Events page;
each browser/device must be enabled separately.

The production client calls `https://api.stfrancis.ng`. For local development,
set `VITE_API_BASE_URL` empty in `.env.local` so Vite proxies `/api` to the
local Worker.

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

Passwords use PBKDF2-SHA-256 with 100,000 iterations, the maximum supported by
Cloudflare Workers' Web Crypto implementation. Accounts created with a higher
iteration count must have their password reset before signing in.

Reset an existing account password from the shell with
`npm run admin:reset-super-admin-password` or
`npm run admin:reset-admin-password`. These commands ask for the account email
and a new password, invalidate existing sessions, and require a password
change at next sign-in. They target local D1 by default; append `-- --remote`
to target the configured remote database.

## API

Only accounts with the `admin` or `super_admin` role can sign in. Login checks
the account's email, phone number, and password against D1. Shell-created
accounts must change their initial password after the first successful
sign-in. Google sign-in and public account registration are disabled.

Parishioner registration is a separate public form and does not create a
sign-in account. The form checks for an already-taken phone number when
submitted. A submission creates a parish family, the registrant and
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
| `POST` | `/api/v1/parishioners/families/search` | Find exact-name family matches and member names (without family IDs or relationships) |
| `GET` | `/api/v1/parishioners/families` | List family records and their members (administrator; supports `limit` and `offset`) |
| `GET` | `/api/v1/parishioners/families/count` | Count registered families (administrator) |
| `POST` | `/api/v1/auth/change-password` | Change a password using the current session |
| `GET` | `/api/v1/auth/users` | List accounts for super admins |
| `POST` | `/api/v1/auth/reset-password` | Super-admin reset for an ordinary admin; returns a temporary password once |

Sign-in returns a 12-hour bearer session for the browser; no verification
token or code is sent to the user. Account registration is restricted to the
shell commands above. Administrative record, media, mass-schedule management,
and contact-inbox endpoints require an administrator session. Published
announcements, upcoming events, gallery images, the pastoral team, and the Mass
schedule have public read-only endpoints; contact-form submissions are public.
`/api/health` remains unauthenticated.

Super admins can reset ordinary-admin passwords from the Users panel. The
generated temporary password is displayed once, invalidates the account's
existing sessions, and requires a password change at the next sign-in. Share it
with the account holder through a secure channel.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/announcements` | List published announcements; supports `limit` and `offset` |
| `GET` | `/api/v1/announcements/:id` | Read a published announcement |
| `GET` | `/api/v1/events` | List upcoming parish activities; supports `limit` and `offset` |
| `GET` | `/api/v1/events/:id` | Read a single upcoming event |
| `GET` | `/api/v1/societies` | List active parish societies; supports `limit` and `offset` |
| `GET` | `/api/v1/societies/:id` | Read an active parish society |
| `GET` | `/api/v1/pastoral-team` | List pastoral team names, roles, positions, phone numbers, and portrait URLs |
| `GET` | `/api/v1/pastoral-team/:id/image` | Stream a pastoral team portrait |
| `GET` | `/api/v1/gallery` | List public gallery images; supports `limit` and `offset` |
| `GET` | `/api/v1/gallery/categories` | List gallery categories stored in D1 |
| `GET` | `/api/v1/gallery/:id` | Read public gallery image metadata |
| `GET` | `/api/v1/gallery/:id/file` | Stream a public gallery image |
| `GET` | `/api/v1/mass-schedule` | List Mass schedule entries |
| `POST` | `/api/v1/contact-messages` | Public contact form submission |
| `GET` | `/api/v1/push-subscriptions` | Read Web Push setup for the signed-in administrator |
| `POST` | `/api/v1/push-subscriptions` | Subscribe this browser to admin Web Push alerts |
| `DELETE` | `/api/v1/push-subscriptions` | Unsubscribe this browser from admin Web Push alerts |
| `GET` | `/api/v1/contact-messages` | List messages for administrators |
| `PATCH` | `/api/v1/contact-messages/:id` | Mark an administrator inbox message read or unread |
| `POST` | `/api/v1/mass-schedule` | Create a Mass schedule entry (administrator) |
| `PATCH` | `/api/v1/mass-schedule/:id` | Update a Mass schedule entry (administrator) |
| `DELETE` | `/api/v1/mass-schedule/:id` | Delete a Mass schedule entry (administrator) |
| `GET` | `/api/v1/auth/users` | List user accounts (super administrator) |
| `DELETE` | `/api/v1/auth/users/:id` | Delete a non-super-admin user account (super administrator) |

Image uploads through the admin media endpoint add their category to the
gallery category list, which is used by both the public gallery and upload form.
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

Mass schedule icons accept `sun`, `calendar`, `cross`, `star`, `marriage`,
`baptism`, `chalice`, `confession`, and `dove`.

Supported record resources are `parishioners`, `users` (pastoral team),
`societies`, `activities`, `announcements`, and `audiences`. Record bodies are
JSON objects. Only super admins can create, edit, or delete pastoral team
records; each member requires a name, phone number, position, and a role of
`Pastoral Team` or `Group Leader`. Optional portrait images are uploaded with
the `Pastoral Team` media category and linked to the record by `imageId`.
Super admins can delete other non-super-admin user accounts, but cannot delete
their own account or another super-admin account.
Media uploads accept images, common video formats, and PDF/Word documents up to 20
MiB. Send the file as the request body with its MIME type in `Content-Type`;
`filename` and `category` are optional query parameters. Uploads are stored in
R2 and media metadata, including a relative `/api/v1/media/:id/file` URL, is
stored in D1. File retrieval and deletion require an administrator session;
the admin client fetches the file through the authenticated endpoint instead
of exposing a public R2 URL. Pastoral team portraits are only served publicly
through their linked `/api/v1/pastoral-team/:id/image` endpoint. Parishioner profile images and sacrament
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

The Worker is deployed at `https://api.stfrancis.ng` (also available at its
Workers.dev URL). It uses the `st-francis` D1 database and `st-francis` R2
bucket. `AUTH_SECRET` is stored as a Worker secret; `ALLOWED_ORIGINS` is set
in `wrangler.jsonc`.

The client and Worker are maintained in separate GitHub repositories.
Pushing to `main` in the client repository triggers
`.github/workflows/deploy.yml`, which builds the Vite app and deploys `dist/`
to the existing `st-francis` Worker. The client Wrangler configuration
preserves SPA routing for client-side routes. The configured frontend origin
is `https://stfrancis.ng`.

Public contact messages, appointment requests, parishioner registration,
registration file uploads, announcement submissions, and administrator sign-in
require a valid Cloudflare Turnstile response. The public sitekey is configured
in the client Turnstile hook. Production uses the Worker secret
`TURNSTILE_SECRET` and allows only the `stfrancis.ng` hostname; local
development uses the ignored `.dev.vars` file with `TURNSTILE_SECRET` and
`TURNSTILE_HOSTNAMES=localhost,127.0.0.1`. Do not add local hostnames to the
production hostname allowlist. Turnstile tokens are single-use, so each
registration file upload requires a fresh challenge.

The client deploy workflow builds with `VITE_API_BASE_URL=https://api.stfrancis.ng`.

Pushing Worker source or configuration changes to `main` in the server
repository triggers `.github/workflows/deploy-worker.yml`. It typechecks,
validates the bundle, and deploys the Worker. Add a repository **Actions
secret** named `CLOUDFLARE_API_TOKEN` to both GitHub repositories, using a
Cloudflare token scoped to this account with Worker edit permissions. The
secret is repository-scoped and is not shared between repositories. Never
store it in a repository variable or commit it to source.

Create the production super-admin account from an interactive terminal after
the remote schema is ready:

```powershell
npm run admin:create-super-admin -- --remote
```

The deploy workflow does not apply database migrations automatically. For
future schema changes, review the remote D1 target before running
`npm run db:migrate:remote`. Apply pending migrations before deploying the
Worker; Web Push adds the `0015_web_push_subscriptions.sql` migration.

Run `npm run typecheck` to regenerate binding types and check TypeScript, or
`npm run deploy:dry-run` to validate the Worker bundle without deploying it.
