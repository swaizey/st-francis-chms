import {
  HttpError,
  MAX_PAGE_SIZE,
  jsonResponse,
  parsePageParameter,
} from "./http.js";

type SocietyRow = {
  id: string;
  payload: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function serializeSociety(row: SocietyRow) {
  const data = JSON.parse(row.payload) as Record<string, unknown>;
  return {
    id: row.id,
    name: text(data.name || data.title),
    category: text(data.category) || "Uncategorized",
    description: text(data.description),
    logo: text(data.logo),
    tagline: text(data.tagline),
    meeting: text(data.meeting),
  };
}

export async function handlePublicSocieties(
  request: Request,
  env: Env,
  id?: string,
): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Method not allowed");

  const activeExpression = "lower(COALESCE(json_extract(payload, '$.status'), 'active')) NOT IN ('inactive', 'draft')";
  if (id !== undefined) {
    const row = await env.PARISH_DB.prepare(
      `SELECT id, payload FROM records
       WHERE resource = 'societies' AND id = ? AND ${activeExpression}`,
    )
      .bind(id)
      .first<SocietyRow>();
    if (!row) throw new HttpError(404, "Society not found");
    const society = serializeSociety(row);
    if (!society.name) throw new HttpError(404, "Society not found");
    return jsonResponse({ society });
  }

  const url = new URL(request.url);
  const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
  const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
  const [rows, count] = await Promise.all([
    env.PARISH_DB.prepare(
      `SELECT id, payload FROM records
       WHERE resource = 'societies' AND ${activeExpression}
       ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
    )
      .bind(limit, offset)
      .all<SocietyRow>(),
    env.PARISH_DB.prepare(
      `SELECT COUNT(*) AS total FROM records
       WHERE resource = 'societies' AND ${activeExpression}`,
    ).first<{ total: number }>(),
  ]);
  if (!count) throw new Error("D1 did not return the society count");

  return jsonResponse({
    societies: rows.results.map(serializeSociety).filter((society) => society.name),
    total: count.total,
    limit,
    offset,
  });
}
