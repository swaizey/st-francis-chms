import {
  HttpError,
  jsonResponse,
  normalizeEmail,
  normalizePhone,
  readJsonObject,
  requiredPassword,
  requiredText,
} from "./http.js";

const PASSWORD_ITERATIONS = 310_000;

const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;

type AuthUser = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string;
  picture_url: string | null;
  password_hash: string | null;
  password_salt: string | null;
  google_sub: string | null;
  role: "parishioner" | "admin" | "super_admin";
  must_change_password: number;
  auth_version: number;
  created_at: string;
};

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function base64Encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64Decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

async function derivePasswordHash(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(salt), iterations: PASSWORD_ITERATIONS },
    key,
    256,
  );
  return new Uint8Array(bits);
}

async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePasswordHash(password, salt);
  return { passwordHash: base64Encode(hash), passwordSalt: base64Encode(salt) };
}

async function verifyPassword(password: string, user: AuthUser): Promise<boolean> {
  if (!user.password_hash || !user.password_salt) return false;
  const expected = base64Decode(user.password_hash);
  const actual = await derivePasswordHash(password, base64Decode(user.password_salt));
  return equalBytes(expected, actual);
}

function authSecret(env: Env): string {
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) {
    throw new HttpError(503, "Authentication is not configured");
  }
  return env.AUTH_SECRET;
}

async function signSession(user: AuthUser, env: Env): Promise<string> {
  const secret = authSecret(env);
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const issuedAt = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        sub: user.id,
        ver: user.auth_version,
        iat: issuedAt,
        exp: issuedAt + SESSION_LIFETIME_SECONDS,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

function publicUser(user: AuthUser) {
  return {
    id: user.id,
    fullName: user.full_name,
    phone: user.phone,
    email: user.email,
    pictureUrl: user.picture_url,
    role: user.role,
    mustChangePassword: user.must_change_password === 1,
  };
}

function sessionResponse(user: AuthUser, token: string, status = 200): Response {
  return jsonResponse({ token, user: publicUser(user) }, status);
}

export async function authenticate(request: Request, env: Env): Promise<AuthUser> {
  const authorization = request.headers.get("Authorization");
  const match = authorization?.match(/^Bearer\s+([A-Za-z0-9._-]+)$/i);
  if (!match) throw new HttpError(401, "A valid sign-in session is required");
  const parts = match[1].split(".");
  if (parts.length !== 3) throw new HttpError(401, "A valid sign-in session is required");

  let header: { alg?: string };
  let claims: { sub?: string; ver?: number; exp?: number };
  let signature: Uint8Array;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0]))) as { alg?: string };
    claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]))) as {
      sub?: string;
      ver?: number;
      exp?: number;
    };
    signature = base64UrlDecode(parts[2]);
  } catch {
    throw new HttpError(401, "A valid sign-in session is required");
  }
  if (
    header.alg !== "HS256" ||
    typeof claims.sub !== "string" ||
    typeof claims.ver !== "number" ||
    typeof claims.exp !== "number" ||
    claims.exp <= Math.floor(Date.now() / 1000)
  ) {
    throw new HttpError(401, "A valid sign-in session is required");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(authSecret(env)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    new Uint8Array(signature),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new HttpError(401, "A valid sign-in session is required");

  const user = await env.PARISH_DB.prepare(
    "SELECT id, full_name, phone, email, picture_url, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE id = ?",
  )
    .bind(claims.sub)
    .first<AuthUser>();
  if (!user || claims.ver !== user.auth_version) {
    throw new HttpError(401, "A valid sign-in session is required");
  }
  return user;
}

export function requireAdmin(user: AuthUser): void {
  if (user.must_change_password) {
    throw new HttpError(403, "Change the temporary password before continuing");
  }
  if (user.role !== "admin" && user.role !== "super_admin") {
    throw new HttpError(403, "Administrator access is required");
  }
}

async function handleCredentialLogin(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  const email = normalizeEmail(body.email);
  const phone = normalizePhone(body.phone);
  const user = await env.PARISH_DB.prepare(
    "SELECT id, full_name, phone, email, picture_url, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE email = ? AND phone = ? AND role IN ('admin', 'super_admin')",
  )
    .bind(email, phone)
    .first<AuthUser>();
  const password = typeof body.password === "string" ? body.password : "";
  if (!user || !(await verifyPassword(password, user))) {
    throw new HttpError(401, "Email, phone, or password is incorrect");
  }
  return sessionResponse(user, await signSession(user, env));
}

async function handlePasswordChange(
  request: Request,
  env: Env,
  user: AuthUser,
): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  if (!(await verifyPassword(currentPassword, user))) {
    throw new HttpError(401, "Current password is incorrect");
  }
  const newPassword = requiredPassword(body.newPassword);
  if (newPassword === currentPassword) {
    throw new HttpError(400, "Choose a password different from the current password");
  }
  const { passwordHash, passwordSalt } = await hashPassword(newPassword);
  const result = await env.PARISH_DB.prepare(
    "UPDATE auth_users SET password_hash = ?, password_salt = ?, must_change_password = 0, auth_version = auth_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  )
    .bind(passwordHash, passwordSalt, user.id)
    .run();
  if (!result.success || result.meta.changes !== 1) throw new Error("D1 failed to update the password");

  const updated = await env.PARISH_DB.prepare(
    "SELECT id, full_name, phone, email, picture_url, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE id = ?",
  )
    .bind(user.id)
    .first<AuthUser>();
  if (!updated) throw new Error("Updated account could not be read from D1");
  return sessionResponse(updated, await signSession(updated, env));
}

async function handleAdminAccounts(
  request: Request,
  env: Env,
  user: AuthUser,
  targetId?: string,
): Promise<Response> {
  if (user.must_change_password) {
    throw new HttpError(403, "Change the temporary password before continuing");
  }
  if (user.role !== "super_admin") throw new HttpError(403, "Super administrator access is required");

  if (request.method === "GET") {
    if (targetId !== undefined) throw new HttpError(405, "Method not allowed");
    const accounts = await env.PARISH_DB.prepare(
      "SELECT id, full_name, phone, email, role, created_at FROM auth_users ORDER BY created_at DESC LIMIT 200",
    ).all<Pick<AuthUser, "id" | "full_name" | "phone" | "email" | "role" | "created_at">>();
    return jsonResponse({
      users: accounts.results.map((account) => ({
        id: account.id,
        fullName: account.full_name,
        phone: account.phone,
        email: account.email,
        role: account.role,
        createdAt: account.created_at,
      })),
    });
  }

  if (request.method === "DELETE") {
    if (!targetId) throw new HttpError(400, "Account ID is required");
    if (targetId === user.id) throw new HttpError(409, "You cannot delete your own account");

    const target = await env.PARISH_DB.prepare("SELECT role FROM auth_users WHERE id = ?")
      .bind(targetId)
      .first<{ role: AuthUser["role"] }>();
    if (!target) throw new HttpError(404, "Account not found");
    if (target.role === "super_admin") {
      throw new HttpError(409, "Super administrator accounts cannot be deleted here");
    }

    const result = await env.PARISH_DB.prepare(
      "DELETE FROM auth_users WHERE id = ? AND role <> 'super_admin'",
    )
      .bind(targetId)
      .run();
    if (!result.success) throw new Error("D1 failed to delete the account");
    if (result.meta.changes !== 1) throw new HttpError(409, "This account cannot be deleted");
    return new Response(null, { status: 204 });
  }

  throw new HttpError(405, "Method not allowed");
}

async function handleAdminPasswordReset(
  request: Request,
  env: Env,
  user: AuthUser,
): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  if (user.must_change_password) {
    throw new HttpError(403, "Change the temporary password before continuing");
  }
  if (user.role !== "super_admin") {
    throw new HttpError(403, "Super administrator access is required");
  }

  const body = await readJsonObject(request);
  const targetId = requiredText(body.userId, "Account ID", 128);
  const target = await env.PARISH_DB.prepare("SELECT id, role FROM auth_users WHERE id = ?")
    .bind(targetId)
    .first<{ id: string; role: AuthUser["role"] }>();
  if (!target) throw new HttpError(404, "Account not found");
  if (target.role !== "admin") {
    throw new HttpError(409, "Only ordinary administrator accounts can be reset");
  }

  const temporaryPassword = base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)));
  const { passwordHash, passwordSalt } = await hashPassword(temporaryPassword);
  const result = await env.PARISH_DB.prepare(
    "UPDATE auth_users SET password_hash = ?, password_salt = ?, must_change_password = 1, auth_version = auth_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND role = 'admin'",
  )
    .bind(passwordHash, passwordSalt, target.id)
    .run();
  if (!result.success) throw new Error("D1 failed to reset the password");
  if (result.meta.changes !== 1) throw new HttpError(409, "This account cannot be reset");

  return jsonResponse({ temporaryPassword });
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

export async function handleAuthRoute(
  request: Request,
  env: Env,
  action: string,
  targetId?: string,
): Promise<Response> {
  if (action === "register") {
    throw new HttpError(410, "Account registration is disabled; contact an administrator");
  }
  if (action === "login") return handleCredentialLogin(request, env);
  if (action === "google") throw new HttpError(410, "Google sign-in is disabled");
  if (action === "me") {
    if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
    const user = await authenticate(request, env);
    if (user.role !== "admin" && user.role !== "super_admin") {
      throw new HttpError(403, "Administrator access is required");
    }
    return jsonResponse({ user: publicUser(user) });
  }
  if (action === "change-password") {
    const user = await authenticate(request, env);
    return handlePasswordChange(request, env, user);
  }
  if (action === "users") {
    const user = await authenticate(request, env);
    return handleAdminAccounts(request, env, user, targetId);
  }
  if (action === "admins") {
    throw new HttpError(410, "Administrator accounts are created from the shell");
  }
  if (action === "reset-password") {
    const user = await authenticate(request, env);
    return handleAdminPasswordReset(request, env, user);
  }
  throw new HttpError(404, "Not found");
}
