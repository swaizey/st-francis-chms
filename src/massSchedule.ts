import {
  HttpError,
  jsonResponse,
  readJsonObject,
  requiredText,
} from "./http.js";

const MASS_ICONS = new Set([
  "sun",
  "calendar",
  "cross",
  "star",
  "marriage",
  "baptism",
  "chalice",
  "confession",
  "dove",
]);

type MassScheduleRow = {
  id: string;
  title: string;
  schedule: string;
  icon: string;
  display_order: number;
  created_at: string;
  updated_at: string;
};

function serializeSchedule(row: MassScheduleRow) {
  return {
    id: row.id,
    title: row.title,
    schedule: row.schedule,
    icon: row.icon,
    displayOrder: row.display_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getSchedule(env: Env, id: string): Promise<MassScheduleRow> {
  const row = await env.PARISH_DB.prepare(
    "SELECT id, title, schedule, icon, display_order, created_at, updated_at FROM mass_schedules WHERE id = ?",
  )
    .bind(id)
    .first<MassScheduleRow>();
  if (!row) throw new HttpError(404, "Mass schedule entry not found");
  return row;
}

async function listSchedules(env: Env): Promise<Response> {
  const rows = await env.PARISH_DB.prepare(
    "SELECT id, title, schedule, icon, display_order, created_at, updated_at FROM mass_schedules ORDER BY display_order ASC, created_at ASC",
  ).all<MassScheduleRow>();
  return jsonResponse({ schedules: rows.results.map(serializeSchedule) });
}

function readIcon(value: unknown): string {
  if (typeof value !== "string" || !MASS_ICONS.has(value)) {
    throw new HttpError(400, "Icon must be one of the supported Mass schedule icons");
  }
  return value;
}

function readOrder(value: unknown): number {
  const order = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(order) || order < 0 || order > 1000) {
    throw new HttpError(400, "Display order must be a whole number from 0 to 1000");
  }
  return order;
}

export async function handleMassSchedule(request: Request, env: Env, id?: string): Promise<Response> {
  if (request.method === "GET") {
    if (id !== undefined) return jsonResponse({ schedule: serializeSchedule(await getSchedule(env, id)) });
    return listSchedules(env);
  }

  if (!id && request.method === "POST") {
    const data = await readJsonObject(request);
    const title = requiredText(data.title, "Title", 120);
    const schedule = requiredText(data.schedule, "Schedule", 1000);
    const icon = readIcon(data.icon ?? "calendar");
    const displayOrder = readOrder(data.displayOrder ?? 0);
    const newId = crypto.randomUUID();
    const result = await env.PARISH_DB.prepare(
      "INSERT INTO mass_schedules (id, title, schedule, icon, display_order) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(newId, title, schedule, icon, displayOrder)
      .run();
    if (!result.success) throw new Error("D1 failed to create the mass schedule entry");
    return jsonResponse({ schedule: serializeSchedule(await getSchedule(env, newId)) }, 201);
  }

  if (!id) throw new HttpError(405, "Method not allowed");

  if (request.method === "PATCH") {
    const data = await readJsonObject(request);
    const current = await getSchedule(env, id);
    const title = requiredText(data.title ?? current.title, "Title", 120);
    const schedule = requiredText(data.schedule ?? current.schedule, "Schedule", 1000);
    const icon = readIcon(data.icon ?? current.icon);
    const displayOrder = readOrder(data.displayOrder ?? current.display_order);
    const result = await env.PARISH_DB.prepare(
      "UPDATE mass_schedules SET title = ?, schedule = ?, icon = ?, display_order = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    )
      .bind(title, schedule, icon, displayOrder, id)
      .run();
    if (!result.success) throw new Error("D1 failed to update the mass schedule entry");
    return jsonResponse({ schedule: serializeSchedule(await getSchedule(env, id)) });
  }

  if (request.method === "DELETE") {
    const result = await env.PARISH_DB.prepare("DELETE FROM mass_schedules WHERE id = ?").bind(id).run();
    if (!result.success) throw new Error("D1 failed to delete the mass schedule entry");
    if (result.meta.changes === 0) throw new HttpError(404, "Mass schedule entry not found");
    return new Response(null, { status: 204 });
  }

  throw new HttpError(405, "Method not allowed");
}
