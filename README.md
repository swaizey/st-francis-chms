# St Francis Parish API

Cloudflare Worker API with D1 for dashboard records and R2 for media files.
The authentication pages use this API. The admin content-management pages are
not yet connected to the records and media endpoints.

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

For Google sign-in, set `GOOGLE_CLIENT_ID` in `wrangler.jsonc` to the OAuth
2.0 Web client ID from Google Cloud Console. Set the same public ID as
`VITE_GOOGLE_CLIENT_ID` in the client build environment. The production client
uses `.env.production` and calls
`https://st-francis-chms.st-francis.workers.dev`; for local development, set
`VITE_API_BASE_URL` empty in `.env.local` so Vite proxies `/api` to the local
Worker. Add the local and production frontend origins to the Google OAuth
client's authorized JavaScript origins.

Manage the Google OAuth client and its authorized origins in the [Google Cloud
Auth clients page](https://console.cloud.google.com/auth/clients).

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

There can be at most two administrator accounts: one super admin and one
ordinary admin. Only the super admin is bootstrapped from the terminal. The
super admin can assign the ordinary admin role to one existing account in the
Users and Parishioners section. New credential and Google registrations always
receive the parishioner role.

## API

Credential registration requires full name, phone, email, and password and
creates the account immediately without email verification. Sign-in accepts an
email address or phone number and a password. Google sign-in verifies the
Google ID token on the Worker; a first-time Google account is created
automatically with the name and verified email supplied by Google. Google
accounts may add a phone number later.

Parishioner registration is a separate public form and does not create a
sign-in account. It stores a parishioner record, not an `auth_users` account.
Family members and sacraments received are lists; they may be empty when
registering an individual or when no sacraments are selected. Its request
fields are `fullName`, `familyName`, `houseAddress`, `stateOfOrigin`,
`familyMembers`, `sacramentsReceived`, and `zone`.

Authentication endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/auth/register` | Register with `fullName`, `phone`, `email`, and `password` |
| `POST` | `/api/v1/auth/login` | Sign in with `identifier` (email or phone) and `password` |
| `POST` | `/api/v1/auth/google` | Sign in or register with a Google ID `credential` |
| `GET` | `/api/v1/auth/me` | Read the authenticated account |
| `POST` | `/api/v1/parishioners/register` | Public parishioner registration; no bearer token or login account |
| `POST` | `/api/v1/auth/change-password` | Change a password using the current session |
| `GET` | `/api/v1/auth/users` | List accounts for super-admin role assignment |
| `POST` | `/api/v1/auth/admins` | Assign the single ordinary-admin role by account email |
| `POST` | `/api/v1/auth/reset-password` | Super-admin reset; accepts `userId`, returns a temporary password once |

Credential registration and sign-in return a 12-hour bearer token. Public
parishioner registration returns a confirmation and registration ID only; it
does not issue a token. All record and media endpoints below require an
administrator token. `/api/health` remains unauthenticated.

Super admins can reset parishioner and ordinary-admin passwords from the Users
panel. The generated temporary password is displayed once, invalidates the
account's existing sessions, and requires a password change at the next
sign-in. Share it with the account holder through a secure channel.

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
`filename` and `category` are optional query parameters.

## Cloudflare resources

The Worker is deployed at
`https://st-francis-chms.st-francis.workers.dev`. It uses the
`st-francis` D1 database and `st-francis` R2 bucket. All three D1 migrations
have been applied remotely. `AUTH_SECRET` is stored as a Worker secret;
`GOOGLE_CLIENT_ID` and `ALLOWED_ORIGINS` are set in `wrangler.jsonc`.

The client files in `client/public/` and `client/src/assets/` have also been
copied into the private R2 bucket under `client-assets/`, preserving their
relative paths. This copy is not a public asset host; the frontend still needs
to be built and deployed separately, and does not currently load these files
from R2.

To build and redeploy the Vite client, the production environment sets
`VITE_API_BASE_URL` to the Worker URL and `VITE_GOOGLE_CLIENT_ID` to the same
public Google Web client ID. The configured frontend origin is
`https://st-francis.st-francis.workers.dev`. The Google OAuth client must list
that origin as an authorized JavaScript origin. The Google client ID is public;
never put `AUTH_SECRET` in frontend environment variables or source code.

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
| `VITE_GOOGLE_CLIENT_ID` | The public Google Web client ID configured for this app |

Add a repository **Actions secret** named `CLOUDFLARE_API_TOKEN`, created from
Cloudflare's **Edit Cloudflare Workers** token template and scoped to the
account in `client/wrangler.jsonc`. Do not put this token in a repository
variable or commit it to source.

The client sends Google Identity Services ID tokens to
`POST https://st-francis-chms.st-francis.workers.dev/api/v1/auth/google` as
JSON: `{"credential":"<Google ID token>"}`. The API validates the token's
audience against `GOOGLE_CLIENT_ID` and returns the same 12-hour bearer-session
shape as credential sign-in. No Google client secret or OAuth redirect URI is
used by this frontend flow.

Create the production super-admin account from an interactive terminal after
the remote schema is ready:

```powershell
npm run admin:create-super-admin -- --remote
```

For future schema changes, review the remote D1 target before running
`npm run db:migrate:remote`. Deploy Worker code updates with `npm run deploy`.

Run `npm run typecheck` to regenerate binding types and check TypeScript, or
`npm run deploy:dry-run` to validate the Worker bundle without deploying it.
