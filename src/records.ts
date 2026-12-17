import {
  HttpError,
  type JsonObject,
  MAX_PAGE_SIZE,
  jsonResponse,
  normalizePhone,
  parsePageParameter,
  readJsonObject,
  requiredText,
} from "./http.js";

const RECORD_RESOURCES = new Set([
  "parishioners",
  "users",
  "societies",
  "activities",
  "announcements",
]);

type RecordRow = {
  resource: string;
  id: string;
  payload: string;
  created_at: string;
  updated_at: string;
};

export function parseResource(value: string | undefined): string {
  if (!value || !RECORD_RESOURCES.has(value)) {
    throw new HttpError(404, "Resource not found");
  }
  return value;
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

function validatePastoralTeamData(data: JsonObject): JsonObject {
  const teamRole = requiredText(data.teamRole ?? "Pastoral Team", "Role", 40);
  if (teamRole !== "Pastoral Team" && teamRole !== "Group Leader") {
    throw new HttpError(400, "Role must be Pastoral Team or Group Leader");
  }
  if (data.imageId !== undefined && typeof data.imageId !== "string") {
    throw new HttpError(400, "Portrait image ID must be text");
  }
  const imageId = typeof data.imageId === "string" ? data.imageId.trim() : "";
  if (imageId.length > 128) throw new HttpError(400, "Portrait image ID is too long");

  return {
    name: requiredText(data.name ?? data.fullName, "Name", 160),
    phone: normalizePhone(data.phone),
    position: requiredText(data.position ?? data.role, "Position", 120),
    teamRole,
    ...(imageId ? { imageId } : {}),
  };
}

export async function handleRecords(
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
      const requestData = await readJsonObject(request);
      const data = resource === "users" ? validatePastoralTeamData(requestData) : requestData;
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

    const mergedData = method === "PATCH" ? { ...JSON.parse(row.payload), ...data } : data;
    const nextData = resource === "users" ? validatePastoralTeamData(mergedData) : mergedData;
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
