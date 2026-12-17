import { HttpError, jsonResponse } from "./http.js";

type PastoralTeamRow = {
  id: string;
  payload: string;
};

type PastoralPortraitRow = {
  object_key: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function handlePublicPastoralTeam(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Method not allowed");

  const rows = await env.PARISH_DB.prepare(
    "SELECT id, payload FROM records WHERE resource = 'users' ORDER BY created_at",
  ).all<PastoralTeamRow>();

  const members = rows.results.flatMap((row) => {
    const data = JSON.parse(row.payload) as Record<string, unknown>;
    const name = text(data.name) || text(data.fullName);
    const position = text(data.position) || text(data.role);
    if (!name || !position) return [];

    return [{
      id: row.id,
      name,
      phone: text(data.phone),
      role: text(data.teamRole) || "Pastoral Team",
      position,
      imageUrl: text(data.imageId)
        ? `/api/v1/pastoral-team/${encodeURIComponent(row.id)}/image`
        : null,
    }];
  });

  return jsonResponse({ members });
}

export async function handlePublicPastoralTeamImage(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Method not allowed");

  const record = await env.PARISH_DB.prepare(
    "SELECT payload FROM records WHERE resource = 'users' AND id = ?",
  )
    .bind(id)
    .first<{ payload: string }>();
  if (!record) throw new HttpError(404, "Pastoral team member not found");

  const data = JSON.parse(record.payload) as Record<string, unknown>;
  const imageId = text(data.imageId);
  if (!imageId) throw new HttpError(404, "Pastoral team portrait not found");

  const portrait = await env.PARISH_DB.prepare(
    "SELECT object_key FROM media WHERE id = ? AND category = 'Pastoral Team' AND content_type LIKE 'image/%'",
  )
    .bind(imageId)
    .first<PastoralPortraitRow>();
  if (!portrait) throw new HttpError(404, "Pastoral team portrait not found");

  const object = await env.MEDIA_BUCKET.get(portrait.object_key);
  if (!object) throw new HttpError(404, "Pastoral team portrait file not found");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", "public, max-age=3600");
  return new Response(object.body, { headers });
}
