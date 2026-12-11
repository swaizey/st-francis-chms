const RECORD_RESOURCES = new Set([
  "parishioners",
  "users",
  "societies",
  "activities",
  "announcements",
]);

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const MAX_PAGE_SIZE = 100;

const MEDIA_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

type JsonObject = Record<string, unknown>;

type RecordRow = {
  resource: string;
  id: string;
  payload: string;
  created_at: string;
  updated_at: string;
};

type MediaRow = {
  id: string;
  object_key: string;
  filename: string;
  content_type: string;
  size: number;
  category: string;
  created_at: string;
};

type AuthUser = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string;
  password_hash: string | null;
  password_salt: string | null;
  google_sub: string | null;
  role: "parishioner" | "admin" | "super_admin";
  must_change_password: number;
  auth_version: number;
  created_at: string;
};

const PASSWORD_ITERATIONS = 310_000;
const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function jsonResponse(data: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
}

function errorResponse(status: number, message: string): Response {
  return jsonResponse({ error: message }, status);
}

function parseResource(value: string | undefined): string {
  if (!value || !RECORD_RESOURCES.has(value)) {
    throw new HttpError(404, "Resource not found");
  }
  return value;
}

function parsePageParameter(value: string | null, fallback: number, maximum: number): number {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) throw new HttpError(400, "Invalid pagination parameter");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > maximum) {
    throw new HttpError(400, "Pagination parameter is out of range");
  }
  return parsed;
}

async function readBodyWithinLimit(request: Request, maximumBytes: number): Promise<Uint8Array> {
  if (!request.body) throw new HttpError(400, "Request body is required");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maximumBytes) {
      await reader.cancel();
      throw new HttpError(413, "Request body is too large");
    }
    chunks.push(value);
  }

  if (totalBytes === 0) throw new HttpError(400, "Request body is empty");
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function readJsonObject(request: Request): Promise<JsonObject> {
  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new HttpError(415, "Content-Type must be application/json");
  }

  const body = await readBodyWithinLimit(request, MAX_JSON_BYTES);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new HttpError(400, "Request body must contain valid JSON");
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  return value as JsonObject;
}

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
    role: user.role,
    mustChangePassword: user.must_change_password === 1,
  };
}

function sessionResponse(user: AuthUser, token: string, status = 200): Response {
  return jsonResponse({ token, user: publicUser(user) }, status);
}

function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "A valid email address is required");
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "A valid email address is required");
  }
  return email;
}

function normalizePhone(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "A valid phone number is required");
  const phone = value.trim().replace(/[^\d+]/g, "");
  if (!/^\+?\d{7,15}$/.test(phone)) throw new HttpError(400, "A valid phone number is required");
  return phone;
}

function requiredText(value: unknown, label: string, maximumLength: number): string {
  if (typeof value !== "string") throw new HttpError(400, `${label} is required`);
  const text = value.trim();
  if (!text || text.length > maximumLength) throw new HttpError(400, `${label} is invalid`);
  return text;
}

function requiredPassword(value: unknown): string {
  if (typeof value !== "string" || value.length < 8 || value.length > 256) {
    throw new HttpError(400, "Password must be between 8 and 256 characters");
  }
  return value;
}

async function authenticate(request: Request, env: Env): Promise<AuthUser> {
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
    "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE id = ?",
  )
    .bind(claims.sub)
    .first<AuthUser>();
  if (!user || claims.ver !== user.auth_version) {
    throw new HttpError(401, "A valid sign-in session is required");
  }
  return user;
}

function requireAdmin(user: AuthUser): void {
  if (user.must_change_password) {
    throw new HttpError(403, "Change the temporary password before continuing");
  }
  if (user.role !== "admin" && user.role !== "super_admin") {
    throw new HttpError(403, "Administrator access is required");
  }
}

async function handleCredentialRegistration(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  const fullName = requiredText(body.fullName ?? body.name, "Full name", 120);
  const phone = normalizePhone(body.phone);
  const email = normalizeEmail(body.email);
  const password = requiredPassword(body.password);
  const { passwordHash, passwordSalt } = await hashPassword(password);
  const id = crypto.randomUUID();
  const result = await env.PARISH_DB.prepare(
    "INSERT INTO auth_users (id, full_name, phone, email, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
  )
    .bind(id, fullName, phone, email, passwordHash, passwordSalt)
    .run();
  if (!result.success) throw new Error("D1 failed to create the account");
  if (result.meta.changes === 0) throw new HttpError(409, "An account with that email or phone already exists");

  const user = await env.PARISH_DB.prepare(
    "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE id = ?",
  )
    .bind(id)
    .first<AuthUser>();
  if (!user) throw new Error("Created account could not be read from D1");
  return sessionResponse(user, await signSession(user, env), 201);
}

async function handleCredentialLogin(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  const identifier = requiredText(body.identifier ?? body.email ?? body.phone, "Email or phone", 254);
  const isEmail = identifier.includes("@");
  const user = await env.PARISH_DB.prepare(
    "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE email = ? OR phone = ?",
  )
    .bind(isEmail ? identifier.trim().toLowerCase() : "", isEmail ? "" : identifier.replace(/[^\d+]/g, ""))
    .first<AuthUser>();
  const password = typeof body.password === "string" ? body.password : "";
  if (!user || !(await verifyPassword(password, user))) {
    throw new HttpError(401, "Email/phone or password is incorrect");
  }
  return sessionResponse(user, await signSession(user, env));
}

async function handleGoogleLogin(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  if (!env.GOOGLE_CLIENT_ID) throw new HttpError(503, "Google sign-in is not configured");
  const body = await readJsonObject(request);
  const credential = requiredText(body.credential, "Google credential", 8192);
  const tokenUrl = new URL("https://oauth2.googleapis.com/tokeninfo");
  tokenUrl.searchParams.set("id_token", credential);

  let tokenResponse: Response;
  try {
    tokenResponse = await fetch(tokenUrl);
  } catch {
    throw new HttpError(503, "Google sign-in is temporarily unavailable");
  }
  if (!tokenResponse.ok) throw new HttpError(401, "Google sign-in could not verify this account");
  let claimsValue: unknown;
  try {
    claimsValue = await tokenResponse.json();
  } catch {
    throw new HttpError(503, "Google sign-in returned an invalid response");
  }
  if (typeof claimsValue !== "object" || claimsValue === null || Array.isArray(claimsValue)) {
    throw new HttpError(503, "Google sign-in returned an invalid response");
  }
  const claims = claimsValue as {
    aud?: string;
    iss?: string;
    exp?: string;
    sub?: string;
    email?: string;
    email_verified?: string;
    name?: string;
  };
  if (
    claims.aud !== env.GOOGLE_CLIENT_ID ||
    (claims.iss !== "accounts.google.com" && claims.iss !== "https://accounts.google.com") ||
    !claims.exp ||
    Number(claims.exp) <= Math.floor(Date.now() / 1000) ||
    !claims.sub ||
    claims.email_verified !== "true"
  ) {
    throw new HttpError(401, "Google sign-in could not verify this account");
  }

  const email = normalizeEmail(claims.email);
  let user = await env.PARISH_DB.prepare(
    "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE google_sub = ?",
  )
    .bind(claims.sub)
    .first<AuthUser>();
  if (!user) {
    user = await env.PARISH_DB.prepare(
      "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE email = ?",
    )
      .bind(email)
      .first<AuthUser>();
    if (user) {
      if (user.google_sub && user.google_sub !== claims.sub) {
        throw new HttpError(409, "This email is already linked to another Google account");
      }
      const linked = await env.PARISH_DB.prepare(
        "UPDATE auth_users SET google_sub = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND google_sub IS NULL",
      )
        .bind(claims.sub, user.id)
        .run();
      if (!linked.success) throw new Error("D1 failed to link the Google account");
      if (linked.meta.changes !== 1) {
        const linkedUser = await env.PARISH_DB.prepare(
          "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE id = ?",
        )
          .bind(user.id)
          .first<AuthUser>();
        if (!linkedUser || linkedUser.google_sub !== claims.sub) {
          throw new HttpError(409, "This email is already linked to another Google account");
        }
        user = linkedUser;
      } else {
        user.google_sub = claims.sub;
      }
    } else {
      const id = crypto.randomUUID();
      const fullName = requiredText(claims.name ?? email.split("@")[0], "Google profile name", 120);
      const created = await env.PARISH_DB.prepare(
        "INSERT INTO auth_users (id, full_name, email, google_sub) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
      )
        .bind(id, fullName, email, claims.sub)
        .run();
      if (!created.success) throw new Error("D1 failed to create the Google account");
      user = await env.PARISH_DB.prepare(
        "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE google_sub = ?",
      )
        .bind(claims.sub)
        .first<AuthUser>();
      if (!user) throw new HttpError(409, "This Google account could not be registered");
    }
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
    "SELECT id, full_name, phone, email, password_hash, password_salt, google_sub, role, must_change_password, auth_version, created_at FROM auth_users WHERE id = ?",
  )
    .bind(user.id)
    .first<AuthUser>();
  if (!updated) throw new Error("Updated account could not be read from D1");
  return sessionResponse(updated, await signSession(updated, env));
}

async function handleAdminAccounts(request: Request, env: Env, user: AuthUser): Promise<Response> {
  if (user.must_change_password) {
    throw new HttpError(403, "Change the temporary password before continuing");
  }
  if (user.role !== "super_admin") throw new HttpError(403, "Super administrator access is required");

  if (request.method === "GET") {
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

  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  const email = normalizeEmail(body.email);
  const target = await env.PARISH_DB.prepare("SELECT id, role FROM auth_users WHERE email = ?")
    .bind(email)
    .first<{ id: string; role: AuthUser["role"] }>();
  if (!target) throw new HttpError(404, "Account not found");
  if (target.role === "admin") throw new HttpError(409, "The ordinary administrator role is already assigned");
  if (target.role === "super_admin") throw new HttpError(409, "This account is already a super administrator");

  const result = await env.PARISH_DB.prepare(
    "UPDATE auth_users SET role = 'admin', auth_version = auth_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND role = 'parishioner' AND NOT EXISTS (SELECT 1 FROM auth_users WHERE role = 'admin')",
  )
    .bind(target.id)
    .run();
  if (!result.success) throw new Error("D1 failed to assign the administrator role");
  if (result.meta.changes !== 1) throw new HttpError(409, "The ordinary administrator role is already assigned");
  return jsonResponse({ message: "Administrator role assigned" });
}

function serializeRecord(row: RecordRow) {
  return {
    id: row.id,
    resource: row.resource,
    data: JSON.parse(row.payload) as JsonObject,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function handleRecords(
  request: Request,
  env: Env,
  resource: string,
  id?: string,
): Promise<Response> {
  const method = request.method;
  const url = new URL(request.url);

  if (!id) {
    if (method === "GET") {
      const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
      const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
      const [rows, count] = await Promise.all([
        env.PARISH_DB.prepare(
          "SELECT resource, id, payload, created_at, updated_at FROM records WHERE resource = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?",
        )
          .bind(resource, limit, offset)
          .all<RecordRow>(),
        env.PARISH_DB.prepare("SELECT COUNT(*) AS total FROM records WHERE resource = ?")
          .bind(resource)
          .first<{ total: number }>(),
      ]);
      return jsonResponse({
        records: rows.results.map(serializeRecord),
        total: count?.total ?? 0,
        limit,
        offset,
      });
    }

    if (method === "POST") {
      const data = await readJsonObject(request);
      const id = crypto.randomUUID();
      const result = await env.PARISH_DB.prepare(
        "INSERT INTO records (resource, id, payload) VALUES (?, ?, ?)",
      )
        .bind(resource, id, JSON.stringify(data))
        .run();
      if (!result.success) throw new Error("D1 failed to create the record");
      const row = await env.PARISH_DB.prepare(
        "SELECT resource, id, payload, created_at, updated_at FROM records WHERE resource = ? AND id = ?",
      )
        .bind(resource, id)
        .first<RecordRow>();
      if (!row) throw new Error("Created record could not be read from D1");
      return jsonResponse({ record: serializeRecord(row) }, 201);
    }

    throw new HttpError(405, "Method not allowed");
  }

  if (method === "GET") {
    const row = await env.PARISH_DB.prepare(
      "SELECT resource, id, payload, created_at, updated_at FROM records WHERE resource = ? AND id = ?",
    )
      .bind(resource, id)
      .first<RecordRow>();
    if (!row) throw new HttpError(404, "Record not found");
    return jsonResponse({ record: serializeRecord(row) });
  }

  if (method === "PUT" || method === "PATCH") {
    const data = await readJsonObject(request);
    const row = await env.PARISH_DB.prepare(
      "SELECT resource, id, payload, created_at, updated_at FROM records WHERE resource = ? AND id = ?",
    )
      .bind(resource, id)
      .first<RecordRow>();
    if (!row) throw new HttpError(404, "Record not found");

    const nextData = method === "PATCH" ? { ...JSON.parse(row.payload), ...data } : data;
    const result = await env.PARISH_DB.prepare(
      "UPDATE records SET payload = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE resource = ? AND id = ?",
    )
      .bind(JSON.stringify(nextData), resource, id)
      .run();
    if (!result.success) throw new Error("D1 failed to update the record");

    const updated = await env.PARISH_DB.prepare(
      "SELECT resource, id, payload, created_at, updated_at FROM records WHERE resource = ? AND id = ?",
    )
      .bind(resource, id)
      .first<RecordRow>();
    if (!updated) throw new Error("Updated record could not be read from D1");
    return jsonResponse({ record: serializeRecord(updated) });
  }

  if (method === "DELETE") {
    const result = await env.PARISH_DB.prepare(
      "DELETE FROM records WHERE resource = ? AND id = ?",
    )
      .bind(resource, id)
      .run();
    if (!result.success) throw new Error("D1 failed to delete the record");
    if (result.meta.changes === 0) throw new HttpError(404, "Record not found");
    return new Response(null, { status: 204 });
  }

  throw new HttpError(405, "Method not allowed");
}

function mediaResponse(row: MediaRow) {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.content_type,
    size: row.size,
    category: row.category,
    createdAt: row.created_at,
    url: `/api/v1/media/${encodeURIComponent(row.id)}/file`,
  };
}

function sanitizeFilename(value: string | null): string {
  const filename = (value || "upload")
    .replace(/[\\/\x00-\x1f\x7f]/g, "_")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["]/g, "_")
    .trim()
    .slice(0, 160);
  return filename || "upload";
}

async function handleMediaCollection(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    const url = new URL(request.url);
    const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
    const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
    const [rows, count] = await Promise.all([
      env.PARISH_DB.prepare(
        "SELECT id, object_key, filename, content_type, size, category, created_at FROM media ORDER BY created_at DESC LIMIT ? OFFSET ?",
      )
        .bind(limit, offset)
        .all<MediaRow>(),
      env.PARISH_DB.prepare("SELECT COUNT(*) AS total FROM media").first<{ total: number }>(),
    ]);
    return jsonResponse({
      media: rows.results.map(mediaResponse),
      total: count?.total ?? 0,
      limit,
      offset,
    });
  }

  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");

  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (!contentType || !MEDIA_TYPES.has(contentType)) {
    throw new HttpError(415, "Unsupported media Content-Type");
  }

  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null && Number(declaredLength) > MAX_MEDIA_BYTES) {
    throw new HttpError(413, "Media files must be 20 MiB or smaller");
  }

  const url = new URL(request.url);
  const filename = sanitizeFilename(url.searchParams.get("filename"));
  const category = (url.searchParams.get("category") || "Parish Life").trim().slice(0, 80);
  const id = crypto.randomUUID();
  const objectKey = id;
  const body = await readBodyWithinLimit(request, MAX_MEDIA_BYTES);
  const size = body.byteLength;

  const dispositionType = contentType.startsWith("application/") ? "attachment" : "inline";
  try {
    await env.MEDIA_BUCKET.put(objectKey, body, {
      httpMetadata: {
        contentType,
        contentDisposition: `${dispositionType}; filename="${filename}"`,
      },
      customMetadata: { originalFilename: filename },
    });

    const result = await env.PARISH_DB.prepare(
      "INSERT INTO media (id, object_key, filename, content_type, size, category) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(id, objectKey, filename, contentType, size, category)
      .run();
    if (!result.success) throw new Error("D1 failed to save media metadata");
  } catch (error) {
    await env.MEDIA_BUCKET.delete(objectKey);
    throw error;
  }

  const row = await env.PARISH_DB.prepare(
    "SELECT id, object_key, filename, content_type, size, category, created_at FROM media WHERE id = ?",
  )
    .bind(id)
    .first<MediaRow>();
  if (!row) throw new Error("Uploaded media metadata could not be read from D1");
  return jsonResponse({ media: mediaResponse(row) }, 201);
}

async function handleMediaItem(
  request: Request,
  env: Env,
  id: string,
  isFile: boolean,
): Promise<Response> {
  if (isFile) {
    if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
    const row = await env.PARISH_DB.prepare(
      "SELECT id, object_key, filename, content_type, size, category, created_at FROM media WHERE id = ?",
    )
      .bind(id)
      .first<MediaRow>();
    if (!row) throw new HttpError(404, "Media not found");

    const object = await env.MEDIA_BUCKET.get(row.object_key);
    if (!object) throw new HttpError(404, "Media file not found");
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("ETag", object.httpEtag);
    headers.set("Cache-Control", "private, max-age=300");
    return new Response(object.body, { headers });
  }

  if (request.method !== "DELETE") throw new HttpError(405, "Method not allowed");
  const row = await env.PARISH_DB.prepare("SELECT object_key FROM media WHERE id = ?")
    .bind(id)
    .first<{ object_key: string }>();
  if (!row) throw new HttpError(404, "Media not found");

  const result = await env.PARISH_DB.prepare("DELETE FROM media WHERE id = ?").bind(id).run();
  if (!result.success) throw new Error("D1 failed to delete media metadata");
  await env.MEDIA_BUCKET.delete(row.object_key);
  return new Response(null, { status: 204 });
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

function allowedOrigins(env: Env): Set<string> {
  return new Set(env.ALLOWED_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean));
}

function withSecurityHeaders(response: Response, origin: string | null, allowed: boolean): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.append("Vary", "Origin");
  if (origin && allowed) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    headers.set("Access-Control-Max-Age", "86400");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      throw new HttpError(400, "Invalid URL path");
    }
  });

  if (url.pathname === "/api/health" && request.method === "GET") {
    await env.PARISH_DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    return jsonResponse({ status: "ok" });
  }

  if (segments[0] !== "api" || segments[1] !== "v1") {
    throw new HttpError(404, "Not found");
  }

  if (segments[2] === "auth" && segments.length === 4) {
    const action = segments[3];
    if (action === "register") return handleCredentialRegistration(request, env);
    if (action === "login") return handleCredentialLogin(request, env);
    if (action === "google") return handleGoogleLogin(request, env);
    if (action === "change-password") {
      const user = await authenticate(request, env);
      return handlePasswordChange(request, env, user);
    }
    if (action === "users" || action === "admins") {
      const user = await authenticate(request, env);
      if (action === "users" && request.method !== "GET") {
        throw new HttpError(405, "Method not allowed");
      }
      if (action === "admins" && request.method !== "POST") {
        throw new HttpError(405, "Method not allowed");
      }
      return handleAdminAccounts(request, env, user);
    }
    throw new HttpError(404, "Not found");
  }

  const user = await authenticate(request, env);
  requireAdmin(user);

  if (segments[2] === "records" && (segments.length === 4 || segments.length === 5)) {
    const resource = parseResource(segments[3]);
    const id = segments.length === 5 ? segments[4] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid record ID");
    }
    return handleRecords(request, env, resource, id);
  }

  if (segments[2] === "media" && segments.length === 3) {
    return handleMediaCollection(request, env);
  }
  if (segments[2] === "media" && segments.length === 4) {
    const id = segments[3];
    if (!id || id.length > 128) throw new HttpError(400, "Invalid media ID");
    return handleMediaItem(request, env, id, false);
  }
  if (segments[2] === "media" && segments.length === 5 && segments[4] === "file") {
    const id = segments[3];
    if (!id || id.length > 128) throw new HttpError(400, "Invalid media ID");
    return handleMediaItem(request, env, id, true);
  }

  throw new HttpError(404, "Not found");
}

export default {
  async fetch(request, env): Promise<Response> {
    const origin = request.headers.get("Origin");
    const origins = allowedOrigins(env);
    const originAllowed = origin === null || origins.has(origin);
    let response: Response;

    try {
      if (!originAllowed) {
        throw new HttpError(403, "Origin is not allowed");
      }
      if (request.method === "OPTIONS") {
        response = new Response(null, { status: 204 });
      } else {
        response = await route(request, env);
      }
    } catch (error) {
      if (error instanceof HttpError) {
        response = errorResponse(error.status, error.message);
      } else {
        console.error(
          JSON.stringify({
            event: "request_error",
            method: request.method,
            path: new URL(request.url).pathname,
            message: error instanceof Error ? error.message : "Unknown error",
          }),
        );
        response = errorResponse(500, "Internal server error");
      }
    }

    response = withSecurityHeaders(response, origin, originAllowed);
    console.log(
      JSON.stringify({
        event: "http_request",
        method: request.method,
        path: new URL(request.url).pathname,
        status: response.status,
      }),
    );
    return response;
  },
} satisfies ExportedHandler<Env>;
