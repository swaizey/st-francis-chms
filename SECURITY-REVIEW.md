# Admin Creation and Authentication Security Review

**Review date:** 2026-12-21

**Overall posture:** Moderate

## Scope

This review covers admin account bootstrap and creation, role assignment, password handling, session authentication, and related admin access controls. It is not a full application security audit. No secret values were inspected.

## Finding

| Severity | Confidence | File | Lines | Finding |
|---|---:|---|---:|---|
| Medium | 9/10 | `src/passwords.ts` | 1, 13-25 | Password hashes use PBKDF2-HMAC-SHA-256 with 100,000 iterations. This makes offline guessing more practical if hashes are stolen, especially for short or reused passwords. The eight-character minimum is in `src/http.ts` lines 111-114 and `scripts/create-super-admin.mjs` lines 98-99. |

The README (`README.md` lines 65-66) documents that 100,000 iterations is the maximum supported by the current Workers Web Crypto implementation. Revisit the password-hashing choice if the runtime or supported cryptographic options change; do not simply exceed the runtime limit.

## Existing safeguards

- Admin account creation is a shell operation; public registration is disabled. The bootstrap script requires an interactive TTY for password entry and defaults to local D1 unless `--remote` is explicitly supplied (`src/auth.ts` lines 294-305; `scripts/create-super-admin.mjs` lines 25-27, 73, 120-125).
- Database constraints restrict account roles, limit ordinary admins to one, and cap super-admins at three (`migrations/0002_authentication.sql` lines 9-11, 19-23; `migrations/0005_allow_three_super_admins.sql` lines 3-19).
- Server-side admin checks reject non-admin roles and accounts still required to change their password (`src/auth.ts` lines 147-154). User management and password resets require super-admin privileges; web resets are limited to ordinary admins (`src/auth.ts` lines 211-214, 264-289).
- Sessions are HMAC-signed and expire after 12 hours. Authentication checks the signature, expiry, user, and `auth_version`; password changes and resets increment that version to invalidate existing sessions (`src/auth.ts` lines 12, 48-71, 90-144, 190, 284).
- Login attempts are rate-limited to 10 per IP per 15 minutes (`src/index.ts` lines 76-79).

## Trade-offs and limitations

- **Operational access is security-critical:** shell access and the ability to target the remote database effectively grant admin-provisioning power. The explicit remote flag reduces accidental remote changes but does not replace access controls on the deployment environment.
- **No multi-factor authentication was identified:** admin authentication relies on password plus email/phone identifiers; those identifiers are not a second factor (`src/auth.ts` lines 156-170).
- **Browser token exposure:** bearer tokens are stored in `localStorage` or `sessionStorage` (`../client/src/auth.js` lines 13-16). Any script executing on the frontend origin could access them. This is a design limitation; this review did not verify an XSS vulnerability.
- **Session lifetime:** a valid session can remain usable for up to 12 hours unless its auth version is invalidated.
- **Small privileged-account cap:** limiting account counts reduces the number of privileged accounts but can make recovery and operational continuity harder if all super-admin accounts become unavailable.

## Conditional risks and assumptions

- If an attacker obtains the password database, the fixed hashing cost increases the risk of offline guessing for weak or reused passwords.
- If an attacker can execute JavaScript on the frontend origin, they could potentially use a stored bearer token until it expires or is invalidated. No XSS path was established in this review.
- Deployment is assumed to use the platform's HTTPS endpoint. Production transport configuration and secret entropy were not verified.

## Assessment

The creation path is safer than public admin registration: it is deliberately provisioned, role-limited, and guarded by server-side checks. It is not the safest possible design because there is no MFA, browser-held bearer tokens are exposed to same-origin script execution, and the password-hash work factor is constrained. The highest-value improvements are to strengthen the supported password-hashing approach when runtime constraints permit and to add MFA for privileged accounts.
