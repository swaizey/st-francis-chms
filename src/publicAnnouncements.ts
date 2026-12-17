import {
  HttpError,
  MAX_PAGE_SIZE,
  type JsonObject,
  jsonResponse,
  parsePageParameter,
} from "./http.js";

type AnnouncementRow = {
  id: string;
  payload: string;
  created_at: string;
};

function text(data: JsonObject, key: string, fallback: string): string {
  const value = data[key];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function serializeAnnouncement(row: AnnouncementRow) {
  const data = JSON.parse(row.payload) as JsonObject;
  return {
    id: row.id,
    title: text(data, "title", "Untitled announcement"),
    type: text(data, "type", "General"),
    date: text(data, "date", row.created_at),
    audience: text(data, "audience", "All Parishioners"),
    priority: text(data, "priority", "General"),
    description: text(data, "description", ""),
    author: text(data, "author", "Parish Office"),
  };
}

export async function handlePublicAnnouncements(
  request: Request,
  env: Env,
  id?: string,
): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Method not allowed");

  if (id !== undefined) {
    const row = await env.PARISH_DB.prepare(
      "SELECT id, payload, created_at FROM records WHERE resource = 'announcements' AND id = ? AND json_extract(payload, '$.status') = 'Published'",
    )
      .bind(id)
      .first<AnnouncementRow>();
    if (!row) throw new HttpError(404, "Announcement not found");
    return jsonResponse({ announcement: serializeAnnouncement(row) });
  }

  const url = new URL(request.url);
  const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
  const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
  const [rows, count] = await Promise.all([
    env.PARISH_DB.prepare(
      "SELECT id, payload, created_at FROM records WHERE resource = 'announcements' AND json_extract(payload, '$.status') = 'Published' ORDER BY updated_at DESC LIMIT ? OFFSET ?",
    )
      .bind(limit, offset)
      .all<AnnouncementRow>(),
    env.PARISH_DB.prepare(
      "SELECT COUNT(*) AS total FROM records WHERE resource = 'announcements' AND json_extract(payload, '$.status') = 'Published'",
    )
      .first<{ total: number }>(),
  ]);
  return jsonResponse({
    announcements: rows.results.map(serializeAnnouncement),
    total: count?.total ?? 0,
    limit,
    offset,
  });
}
