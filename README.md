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
2.0 Web client ID from Google Cloud Console. Copy `client/.env.example` to
`client/.env` and set `VITE_GOOGLE_CLIENT_ID` to the same value. Leave
`VITE_API_BASE_URL` empty for local development; Vite proxies `/api` to the
local Worker. Add the local and production frontend origins to the Google
OAuth client's authorized JavaScript origins.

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

Authentication endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/auth/register` | Register with `fullName`, `phone`, `email`, and `password` |
| `POST` | `/api/v1/auth/login` | Sign in with `identifier` (email or phone) and `password` |
| `POST` | `/api/v1/auth/google` | Sign in or register with a Google ID `credential` |
| `POST` | `/api/v1/auth/change-password` | Change a password using the current session |
| `GET` | `/api/v1/auth/users` | List accounts for super-admin role assignment |
| `POST` | `/api/v1/auth/admins` | Assign the single ordinary-admin role by account email |

Successful sign-in and registration return a 12-hour bearer token. All record
and media endpoints below require this token and an administrator role.
`/api/health` remains unauthenticated.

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
`https://st-francis-parish-api.thetastebudbyjoy.workers.dev`. It uses the
`st-francis` D1 database and `st-francis` R2 bucket. All three D1 migrations
have been applied remotely. `AUTH_SECRET` is stored as a Worker secret;
`GOOGLE_CLIENT_ID` and `ALLOWED_ORIGINS` are set in `wrangler.jsonc`.

The client files in `client/public/` and `client/src/assets/` have also been
copied into the private R2 bucket under `client-assets/`, preserving their
relative paths. This copy is not a public asset host; the frontend still needs
to be built and deployed separately, and does not currently load these files
from R2.

To connect and redeploy the Vite client, set `VITE_API_BASE_URL` to the Worker
URL and `VITE_GOOGLE_CLIENT_ID` to the same public Google Web client ID in the
client build environment. The configured frontend origin is
`https://st-francis.st-francis.workers.dev`. The Google OAuth client must list
that origin as an authorized JavaScript origin. The Google client ID is public;
never put `AUTH_SECRET` in frontend environment variables or source code.

Create the production super-admin account from an interactive terminal after
the remote schema is ready:

```powershell
npm run admin:create-super-admin -- --remote
```

For future schema changes, review the remote D1 target before running
`npm run db:migrate:remote`. Deploy Worker code updates with `npm run deploy`.

Run `npm run typecheck` to regenerate binding types and check TypeScript, or
`npm run deploy:dry-run` to validate the Worker bundle without deploying it.
