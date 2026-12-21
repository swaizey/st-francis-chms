import { authenticate, requireAdmin } from "./auth.js";
import {
  HttpError,
  jsonResponse,
  normalizeEmail,
  normalizePhone,
  readJsonObject,
  requiredText,
} from "./http.js";
import { verifyTurnstile } from "./turnstile.js";
import { notifyAdminsOfIncomingRequest } from "./webPush.js";

const appointmentServices: Record<string, string> = {
  baptism: "Sacrament of Baptism",
  marriage: "Sacrament of Marriage",
  reconciliation: "Sacrament of Reconciliation",
  "anointing-of-the-sick": "Anointing of the Sick",
  "mass-intention": "Mass Intention",
};

type AppointmentRequestRow = {
  id: string;
  service: string;
  full_name: string;
  phone: string;
  email: string | null;
  requested_date: string;
  notes: string;
  status: string;
  created_at: string;
};

type PendingAnnouncementRow = {
  id: string;
  payload: string;
  created_at: string;
};

type PendingNotificationRow = {
  id: string;
  type: "announcement" | "appointment";
  title: string;
  detail: string;
  createdAt: string;
};

function validDate(value: unknown): string {
  const date = requiredText(value, "Preferred date", 10);
  const parsedDate = new Date(`${date}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date ||
    date < new Date().toISOString().slice(0, 10)
  ) {
    throw new HttpError(400, "Preferred date must be today or a valid future date");
  }
  return date;
}

function optionalText(value: unknown, label: string, maximumLength: number): string {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return "";
  }
  return requiredText(value, label, maximumLength);
}

function serializeRequest(row: AppointmentRequestRow) {
  return {
    id: row.id,
    service: row.service,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    requestedDate: row.requested_date,
    notes: row.notes,
    status: row.status,
    createdAt: row.created_at,
  };
}

export async function handlePublicAppointmentRequest(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  await verifyTurnstile(request, env, body["cf-turnstile-response"], "appointment");
  if (typeof body.service !== "string" || !Object.values(appointmentServices).includes(body.service)) {
    throw new HttpError(400, "Choose a valid sacrament or Mass service");
  }
  const fullName = requiredText(body.name, "Full name", 120);
  const phone = normalizePhone(body.phone);
  const emailValue = optionalText(body.email, "Email address", 254);
  const email = emailValue ? normalizeEmail(emailValue) : null;
  const requestedDate = validDate(body.date);
  const notes = optionalText(body.message, "Notes", 2000);

  const parishioner = await env.PARISH_DB.prepare(
    "SELECT id FROM parishioner_registrations WHERE phone = ? LIMIT 1",
  )
    .bind(phone)
    .first<{ id: string }>();
  if (!parishioner) {
    throw new HttpError(
      403,
      "Use the phone number registered with the parish, or register as a parishioner before requesting an appointment.",
    );
  }

  const id = crypto.randomUUID();
  const result = await env.PARISH_DB.prepare(
    `INSERT INTO appointment_requests
       (id, service, full_name, phone, email, requested_date, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, body.service, fullName, phone, email, requestedDate, notes)
    .run();
  if (!result.success) throw new Error("D1 failed to save the appointment request");
  await notifyAdminsOfIncomingRequest(env, "appointment");
  return jsonResponse({ id, status: "Pending" }, 201);
}

export async function handleAdminAppointmentRequests(
  request: Request,
  env: Env,
  user: Awaited<ReturnType<typeof authenticate>>,
  id?: string,
): Promise<Response> {
  requireAdmin(user);
  if (id === undefined) {
    if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
    const rows = await env.PARISH_DB.prepare(
      "SELECT id, service, full_name, phone, email, requested_date, notes, status, created_at FROM appointment_requests WHERE status = 'Pending' ORDER BY created_at ASC LIMIT 100",
    ).all<AppointmentRequestRow>();
    return jsonResponse({ requests: rows.results.map(serializeRequest) });
  }

  if (request.method !== "PATCH") throw new HttpError(405, "Method not allowed");
  const body = await readJsonObject(request);
  if (body.decision !== "approve" && body.decision !== "decline") {
    throw new HttpError(400, "Decision must be approve or decline");
  }
  const status = body.decision === "approve" ? "Approved" : "Declined";
  const result = await env.PARISH_DB.prepare(
    `UPDATE appointment_requests
     SET status = ?, reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), reviewed_by = ?
     WHERE id = ? AND status = 'Pending'`,
  )
    .bind(status, user.full_name, id)
    .run();
  if (!result.success) throw new Error("D1 failed to update the appointment request");
  if (result.meta.changes !== 1) {
    throw new HttpError(409, "This appointment request is no longer awaiting review");
  }
  return jsonResponse({ id, status });
}

export async function handleAdminNotifications(
  request: Request,
  env: Env,
  user: Awaited<ReturnType<typeof authenticate>>,
): Promise<Response> {
  requireAdmin(user);
  if (request.method === "GET") {
    const [announcements, appointments] = await Promise.all([
      env.PARISH_DB.prepare(
        `SELECT records.id, records.payload, records.created_at
         FROM records
         WHERE records.resource = 'announcements'
           AND json_extract(records.payload, '$.status') = 'Pending'
           AND NOT EXISTS (
             SELECT 1 FROM admin_notification_reads
             WHERE admin_id = ? AND notification_type = 'announcement'
               AND notification_id = records.id
           )
         ORDER BY records.created_at DESC LIMIT 100`,
      )
        .bind(user.id)
        .all<PendingAnnouncementRow>(),
      env.PARISH_DB.prepare(
        `SELECT appointment_requests.id, appointment_requests.service,
                appointment_requests.full_name, appointment_requests.requested_date,
                appointment_requests.created_at
         FROM appointment_requests
         WHERE appointment_requests.status = 'Pending'
           AND NOT EXISTS (
             SELECT 1 FROM admin_notification_reads
             WHERE admin_id = ? AND notification_type = 'appointment'
               AND notification_id = appointment_requests.id
           )
         ORDER BY appointment_requests.created_at DESC LIMIT 100`,
      )
        .bind(user.id)
        .all<Pick<AppointmentRequestRow, "id" | "service" | "full_name" | "requested_date" | "created_at">>(),
    ]);

    const announcementNotifications: PendingNotificationRow[] = announcements.results.map((row) => {
      const payload: unknown = JSON.parse(row.payload);
      const data = typeof payload === "object" && payload !== null
        ? payload as { title?: unknown; sender?: { fullName?: unknown } }
        : {};
      return {
        id: row.id,
        type: "announcement",
        title: typeof data.title === "string" ? data.title : "Announcement submission",
        detail: typeof data.sender?.fullName === "string"
          ? `Submitted by ${data.sender.fullName}`
          : "New announcement awaiting approval",
        createdAt: row.created_at,
      };
    });
    const appointmentNotifications: PendingNotificationRow[] = appointments.results.map((row) => ({
      id: row.id,
      type: "appointment",
      title: row.service,
      detail: `${row.full_name} - requested ${row.requested_date}`,
      createdAt: row.created_at,
    }));

    return jsonResponse({
      notifications: [...announcementNotifications, ...appointmentNotifications]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    });
  }

  if (request.method === "PATCH") {
    const body = await readJsonObject(request);
    if (body.status !== "read") throw new HttpError(400, "Status must be read");
    if (body.type !== "announcement" && body.type !== "appointment") {
      throw new HttpError(400, "Notification type is invalid");
    }
    const id = requiredText(body.id, "Notification ID", 128);
    const notification = body.type === "announcement"
      ? await env.PARISH_DB.prepare(
        "SELECT id FROM records WHERE resource = 'announcements' AND id = ? AND json_extract(payload, '$.status') = 'Pending'",
      ).bind(id).first<{ id: string }>()
      : await env.PARISH_DB.prepare(
        "SELECT id FROM appointment_requests WHERE id = ? AND status = 'Pending'",
      ).bind(id).first<{ id: string }>();
    if (!notification) throw new HttpError(404, "Pending notification not found");

    const result = await env.PARISH_DB.prepare(
      `INSERT OR IGNORE INTO admin_notification_reads
         (admin_id, notification_type, notification_id)
       VALUES (?, ?, ?)`,
    )
      .bind(user.id, body.type, id)
      .run();
    if (!result.success) throw new Error("D1 failed to mark the notification as read");
    return jsonResponse({ id, type: body.type, status: "read" });
  }

  throw new HttpError(405, "Method not allowed");
}
