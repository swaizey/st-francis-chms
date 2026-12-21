import {
  HttpError,
  MAX_PAGE_SIZE,
  jsonResponse,
  normalizeEmail,
  normalizePhone,
  parsePageParameter,
  readJsonObject,
  requiredText,
} from "./http.js";
import { verifyTurnstile } from "./turnstile.js";

type ContactMessageRow = {
  id: string;
  name: string;
  email: string;
  phone: string;
  message: string;
  status: "unread" | "read";
  created_at: string;
  read_at: string | null;
};

function serializeMessage(row: ContactMessageRow) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    message: row.message,
    status: row.status,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

export async function handlePublicContactMessage(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const data = await readJsonObject(request);
  await verifyTurnstile(request, env, data["cf-turnstile-response"], "contact");
  const name = requiredText(data.name, "Name", 120);
  const email = normalizeEmail(data.email);
  const phone = normalizePhone(data.phone);
  const message = requiredText(data.message, "Message", 5000);
  const id = crypto.randomUUID();
  const result = await env.PARISH_DB.prepare(
    "INSERT INTO contact_messages (id, name, email, phone, message) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, name, email, phone, message)
    .run();
  if (!result.success) throw new Error("D1 failed to save the contact message");
  return jsonResponse({ message: "Your message has been received." }, 201);
}

export async function handleAdminContactMessages(
  request: Request,
  env: Env,
  id?: string,
): Promise<Response> {
  if (!id && request.method === "GET") {
    const url = new URL(request.url);
    const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
    const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
    const [rows, summary] = await Promise.all([
      env.PARISH_DB.prepare(
        "SELECT id, name, email, phone, message, status, created_at, read_at FROM contact_messages ORDER BY CASE status WHEN 'unread' THEN 0 ELSE 1 END, created_at DESC LIMIT ? OFFSET ?",
      )
        .bind(limit, offset)
        .all<ContactMessageRow>(),
      env.PARISH_DB.prepare(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'unread' THEN 1 ELSE 0 END) AS unread FROM contact_messages",
      ).first<{ total: number; unread: number | null }>(),
    ]);
    return jsonResponse({
      messages: rows.results.map(serializeMessage),
      total: summary?.total ?? 0,
      unread: summary?.unread ?? 0,
      limit,
      offset,
    });
  }

  if (id && request.method === "PATCH") {
    const data = await readJsonObject(request);
    if (data.status !== "read" && data.status !== "unread") {
      throw new HttpError(400, "Status must be read or unread");
    }
    const existing = await env.PARISH_DB.prepare("SELECT id FROM contact_messages WHERE id = ?")
      .bind(id)
      .first<{ id: string }>();
    if (!existing) throw new HttpError(404, "Contact message not found");
    const result = await env.PARISH_DB.prepare(
      "UPDATE contact_messages SET status = ?, read_at = CASE WHEN ? = 'read' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE NULL END WHERE id = ?",
    )
      .bind(data.status, data.status, id)
      .run();
    if (!result.success) throw new Error("D1 failed to update the contact message");
    const row = await env.PARISH_DB.prepare(
      "SELECT id, name, email, phone, message, status, created_at, read_at FROM contact_messages WHERE id = ?",
    )
      .bind(id)
      .first<ContactMessageRow>();
    if (!row) throw new Error("Updated contact message could not be read from D1");
    return jsonResponse({ message: serializeMessage(row) });
  }

  throw new HttpError(405, "Method not allowed");
}
