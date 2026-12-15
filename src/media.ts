import {
  HttpError,
  MAX_PAGE_SIZE,
  jsonResponse,
  parsePageParameter,
  readBodyWithinLimit,
} from "./http.js";

const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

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

type MediaRow = {
  id: string;
  object_key: string;
  filename: string;
  content_type: string;
  size: number;
  category: string;
  url: string;
  created_at: string;
};

function mediaResponse(row: MediaRow) {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.content_type,
    size: row.size,
    category: row.category,
    createdAt: row.created_at,
    url: row.url,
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

export async function handleMediaCollection(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    const url = new URL(request.url);
    const limit = parsePageParameter(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE);
    const offset = parsePageParameter(url.searchParams.get("offset"), 0, 1_000_000);
    const [rows, count] = await Promise.all([
      env.PARISH_DB.prepare(
        "SELECT id, object_key, filename, content_type, size, category, url, created_at FROM media ORDER BY created_at DESC LIMIT ? OFFSET ?",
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
      "INSERT INTO media (id, object_key, filename, content_type, size, category, url) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(id, objectKey, filename, contentType, size, category, `/api/v1/media/${encodeURIComponent(id)}/file`)
      .run();
    if (!result.success) throw new Error("D1 failed to save media metadata");
  } catch (error) {
    await env.MEDIA_BUCKET.delete(objectKey);
    throw error;
  }

  const row = await env.PARISH_DB.prepare(
    "SELECT id, object_key, filename, content_type, size, category, url, created_at FROM media WHERE id = ?",
  )
    .bind(id)
    .first<MediaRow>();
  if (!row) throw new Error("Uploaded media metadata could not be read from D1");
  return jsonResponse({ media: mediaResponse(row) }, 201);
}

export async function handlePublicParishionerUpload(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const url = new URL(request.url);
  const category = url.searchParams.get("category");
  const contentType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  const profileTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  const certificateTypes = new Set([...profileTypes, "application/pdf"]);
  const isProfile = category === "Parishioner Profile";
  const isCertificate = category === "Sacrament Certificate";
  if ((!isProfile && !isCertificate) || !contentType || !(isProfile ? profileTypes : certificateTypes).has(contentType)) {
    throw new HttpError(415, "Unsupported parishioner upload type");
  }
  const maxBytes = isProfile ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null && Number(declaredLength) > maxBytes) {
    throw new HttpError(413, `File must be ${isProfile ? "5" : "10"} MiB or smaller`);
  }
  const body = await readBodyWithinLimit(request, maxBytes);
  if (!body.byteLength) throw new HttpError(400, "File is empty");
  const filename = sanitizeFilename(url.searchParams.get("filename"));
  const id = crypto.randomUUID();
  try {
    await env.MEDIA_BUCKET.put(id, body, {
      httpMetadata: { contentType, contentDisposition: `attachment; filename="${filename}"` },
      customMetadata: { originalFilename: filename },
    });
    const result = await env.PARISH_DB.prepare(
      "INSERT INTO media (id, object_key, filename, content_type, size, category, url) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, id, filename, contentType, body.byteLength, category, `/api/v1/media/${encodeURIComponent(id)}/file`).run();
    if (!result.success) throw new Error("D1 failed to save media metadata");
  } catch (error) {
    await env.MEDIA_BUCKET.delete(id);
    throw error;
  }
  return jsonResponse({
    media: {
      id,
      filename,
      contentType,
      size: body.byteLength,
      category,
      url: `/api/v1/media/${encodeURIComponent(id)}/file`,
    },
  }, 201);
}

export async function handleMediaItem(
  request: Request,
  env: Env,
  id: string,
  isFile: boolean,
): Promise<Response> {
  if (isFile) {
    if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
    const row = await env.PARISH_DB.prepare(
      "SELECT id, object_key, filename, content_type, size, category, url, created_at FROM media WHERE id = ?",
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
