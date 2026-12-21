import { authenticate, requireAdmin } from "./auth.js";
import {
  HttpError,
  jsonResponse,
  normalizePhone,
  readJsonObject,
  requiredPassword,
  requiredText,
} from "./http.js";
import { verifyTurnstile } from "./turnstile.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { notifyAdminsOfIncomingRequest } from "./webPush.js";

type CredentialRow = {
  username: string;
  password_hash: string;
  password_salt: string;
};

type AnnouncementRow = {
  id: string;
  payload: string;
  created_at: string;
  updated_at: string;
};

function normalizeUsername(value: unknown): string {
  const username = requiredText(value, "Username", 64);
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
    throw new HttpError(400, "Username must be 3–64 characters and use only letters, numbers, dots, underscores, or hyphens");
  }
  return username.toLowerCase();
}

function validDate(value: unknown): string {
  const date = requiredText(value, "Date", 10);
  const parsedDate = new Date(`${date}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date
  ) {
    throw new HttpError(400, "Date must be a valid calendar date");
  }
  return date;
}

async function submitAnnouncement(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  await verifyTurnstile(request, env, body["cf-turnstile-response"], "announcement");
  const username = normalizeUsername(body.username);
  const password = requiredPassword(body.password);
  const title = requiredText(body.title, "Title", 160);
  const description = requiredText(body.description, "Description", 2000);
  const type = requiredText(body.type, "Category", 32);
  const phone = normalizePhone(body.phone);
  if (!["Parish Notices", "Events", "Society News"].includes(type)) {
    throw new HttpError(400, "Choose a valid announcement category");
  }
  const date = validDate(body.date);

  const credentials = await env.PARISH_DB.prepare(
    "SELECT username, password_hash, password_salt FROM announcement_poster_credentials WHERE id = 1",
  ).first<CredentialRow>();
  if (!credentials) {
    throw new HttpError(503, "Announcement posting credentials have not been configured");
  }
  if (
    username !== credentials.username.toLowerCase() ||
    !(await verifyPassword(password, credentials.password_hash, credentials.password_salt))
  ) {
    throw new HttpError(401, "Announcement username or password is incorrect");
  }

  const parishioner = await env.PARISH_DB.prepare(
    `SELECT parishioner_registrations.full_name,
            parishioner_registrations.phone,
            GROUP_CONCAT(parishioner_societies.society_name, ', ') AS society
     FROM parishioner_registrations
     LEFT JOIN parishioner_societies
       ON parishioner_societies.parishioner_id = parishioner_registrations.id
     WHERE parishioner_registrations.phone = ?
     GROUP BY parishioner_registrations.id
     LIMIT 1`,
  )
    .bind(phone)
    .first<{ full_name: string; phone: string; society: string | null }>();
  if (!parishioner) {
    throw new HttpError(
      403,
      "Please use your registered parishioner number or register as a parishioner and try again.",
    );
  }

  const id = crypto.randomUUID();
  const payload = {
    title,
    type,
    date,
    audience: "All Parishioners",
    priority: "General",
    description,
    author: credentials.username,
    sender: {
      fullName: parishioner.full_name,
      phone: parishioner.phone,
      society: parishioner.society || "No society registered",
    },
    status: "Pending",
  };
  const result = await env.PARISH_DB.prepare(
    "INSERT INTO records (resource, id, payload) VALUES ('announcements', ?, ?)",
  )
    .bind(id, JSON.stringify(payload))
    .run();
  if (!result.success) throw new Error("D1 failed to save the announcement submission");
  await notifyAdminsOfIncomingRequest(env, "announcement");
  return jsonResponse({ id, status: "Pending" }, 201);
}

async function adminSubmissions(
  request: Request,
  env: Env,
  user: Awaited<ReturnType<typeof authenticate>>,
  id?: string,
): Promise<Response> {
  requireAdmin(user);
  if (id === undefined) {
    if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
    const rows = await env.PARISH_DB.prepare(
      "SELECT id, payload, created_at, updated_at FROM records WHERE resource = 'announcements' AND json_extract(payload, '$.status') = 'Pending' ORDER BY created_at ASC LIMIT 100",
    ).all<AnnouncementRow>();
    return jsonResponse({
      submissions: rows.results.map((row) => ({
        id: row.id,
        data: JSON.parse(row.payload),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  }

  if (request.method !== "PATCH") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  if (body.decision !== "approve" && body.decision !== "decline") {
    throw new HttpError(400, "Decision must be approve or decline");
  }
  const status = body.decision === "approve" ? "Published" : "Declined";
  const result = await env.PARISH_DB.prepare(
    `UPDATE records
     SET payload = json_set(payload, '$.status', ?, '$.reviewedAt', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '$.reviewedBy', ?),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE resource = 'announcements' AND id = ? AND json_extract(payload, '$.status') = 'Pending'`,
  )
    .bind(status, user.full_name, id)
    .run();
  if (!result.success) throw new Error("D1 failed to update the announcement submission");
  if (result.meta.changes !== 1) {
    throw new HttpError(409, "This announcement is no longer awaiting review");
  }
  return jsonResponse({ id, status });
}

async function managePosterCredentials(request: Request, env: Env, user: Awaited<ReturnType<typeof authenticate>>): Promise<Response> {
  if (user.role !== "super_admin" || user.must_change_password) {
    throw new HttpError(403, "Super administrator access is required");
  }

  if (request.method === "GET") {
    const credentials = await env.PARISH_DB.prepare(
      "SELECT username FROM announcement_poster_credentials WHERE id = 1",
    ).first<{ username: string }>();
    return jsonResponse({ configured: Boolean(credentials), username: credentials?.username ?? "" });
  }

  if (request.method !== "PUT") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  const username = normalizeUsername(body.username);
  const existing = await env.PARISH_DB.prepare(
    "SELECT username, password_hash, password_salt FROM announcement_poster_credentials WHERE id = 1",
  ).first<CredentialRow>();
  const password = typeof body.password === "string" && body.password.length > 0
    ? requiredPassword(body.password)
    : null;
  if (!existing && !password) throw new HttpError(400, "A password is required when creating posting credentials");

  const hashed = password ? await hashPassword(password) : null;
  const result = await env.PARISH_DB.prepare(
    `INSERT INTO announcement_poster_credentials (id, username, password_hash, password_salt)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       username = excluded.username,
       password_hash = CASE WHEN ? = 1 THEN excluded.password_hash ELSE announcement_poster_credentials.password_hash END,
       password_salt = CASE WHEN ? = 1 THEN excluded.password_salt ELSE announcement_poster_credentials.password_salt END,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  )
    .bind(
      username,
      hashed?.passwordHash ?? existing?.password_hash ?? "",
      hashed?.passwordSalt ?? existing?.password_salt ?? "",
      hashed ? 1 : 0,
      hashed ? 1 : 0,
    )
    .run();
  if (!result.success) throw new Error("D1 failed to save announcement posting credentials");
  return jsonResponse({ configured: true, username });
}

export async function handlePublicAnnouncementSubmission(request: Request, env: Env): Promise<Response> {
  return submitAnnouncement(request, env);
}

export async function handleAdminAnnouncementSubmissions(
  request: Request,
  env: Env,
  user: Awaited<ReturnType<typeof authenticate>>,
  id?: string,
): Promise<Response> {
  return adminSubmissions(request, env, user, id);
}

export async function handleAnnouncementPosterCredentials(
  request: Request,
  env: Env,
  user: Awaited<ReturnType<typeof authenticate>>,
): Promise<Response> {
  return managePosterCredentials(request, env, user);
}
