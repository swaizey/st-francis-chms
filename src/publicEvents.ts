import {
  HttpError,
  MAX_PAGE_SIZE,
  jsonResponse,
  parsePageParameter,
} from "./http.js";

type EventRow = {
  id: string;
  payload: string;
};

function parishDate(): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function serializeEvent(row: EventRow) {
  const data = JSON.parse(row.payload) as Record<string, unknown>;
  const eventDate = text(data.date || data.eventDate);
  return {
    id: row.id,
    title: text(data.title || data.name) || "Untitled event",
    date: eventDate.slice(0, 10),
    time: text(data.time),
    location: text(data.location || data.venue),
    description: text(data.description),
  };
}

export async function handlePublicEvents(request: Request, env: Env, id?: string): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Method not allowed");

  const url = new URL(request.url);
  const dateExpression = "substr(COALESCE(json_extract(payload, '$.date'), json_extract(payload, '$.eventDate'), ''), 1, 10)";
  const statusExpression = "lower(COALESCE(json_extract(payload, '$.status'), 'upcoming'))";
  const date = parishDate();
  if (id !== undefined) {
    const row = await env.PARISH_DB.prepare(
      `SELECT id, payload FROM records
       WHERE resource = 'activities' AND id = ?
         AND ${dateExpression} >= ?
         AND ${statusExpression} NOT IN ('completed', 'draft')`,
    )
      .bind(id, date)
      .first<EventRow>();
    if (!row) throw new HttpError(404, "Event not found");
    return jsonResponse({ event: serializeEvent(row) });
  }

  const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
  const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
  const [rows, count] = await Promise.all([
    env.PARISH_DB.prepare(
      `SELECT id, payload FROM records WHERE resource = 'activities' AND ${dateExpression} >= ? AND ${statusExpression} NOT IN ('completed', 'draft') ORDER BY ${dateExpression} ASC, updated_at DESC LIMIT ? OFFSET ?`,
    )
      .bind(date, limit, offset)
      .all<EventRow>(),
    env.PARISH_DB.prepare(
      `SELECT COUNT(*) AS total FROM records WHERE resource = 'activities' AND ${dateExpression} >= ? AND ${statusExpression} NOT IN ('completed', 'draft')`,
    )
      .bind(date)
      .first<{ total: number }>(),
  ]);

  const events = rows.results.map(serializeEvent);

  return jsonResponse({ events, total: count?.total ?? 0, limit, offset });
}
