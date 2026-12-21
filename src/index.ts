import { authenticate, handleAuthRoute, requireAdmin } from "./auth.js";
import {
  handleAdminAnnouncementSubmissions,
  handleAnnouncementPosterCredentials,
  handlePublicAnnouncementSubmission,
} from "./announcementSubmissions.js";
import {
  handleAdminAppointmentRequests,
  handleAdminNotifications,
  handlePublicAppointmentRequest,
} from "./appointmentRequests.js";
import { handleAdminContactMessages, handlePublicContactMessage } from "./contactMessages.js";
import { HttpError, errorResponse, jsonResponse } from "./http.js";
import { handleMediaCollection, handleMediaItem, handlePublicGallery, handlePublicParishionerUpload } from "./media.js";
import { handleMassSchedule } from "./massSchedule.js";
import {
  handleAdminFamilies,
  handleAdminFamilyCount,
  handlePublicFamilySearch,
  handlePublicParishionerRegistration,
} from "./parishioners.js";
import { handlePublicAnnouncements } from "./publicAnnouncements.js";
import { handlePublicEvents } from "./publicEvents.js";
import { handlePublicPastoralTeam, handlePublicPastoralTeamImage } from "./publicPastoralTeam.js";
import { handlePublicSocieties } from "./publicSocieties.js";
import { handleRecords, parseResource } from "./records.js";
import { enforceRateLimit } from "./rateLimit.js";
import { handleAdminPushSubscriptions } from "./webPush.js";

function allowedOrigins(env: Env): Set<string> {
  return new Set(env.ALLOWED_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean));
}

function withSecurityHeaders(response: Response, origin: string | null, allowed: boolean): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.append("Vary", "Origin");
  if (origin && allowed) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, cf-turnstile-response");
    headers.set("Access-Control-Max-Age", "86400");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      throw new HttpError(400, "Invalid URL path");
    }
  });

  if (url.pathname === "/api/health" && request.method === "GET") {
    await env.PARISH_DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    return jsonResponse({ status: "ok" });
  }

  if (segments[0] !== "api" || segments[1] !== "v1") {
    throw new HttpError(404, "Not found");
  }

  if (segments[2] === "auth" && (segments.length === 4 || segments.length === 5)) {
    if (segments.length === 5 && segments[3] !== "users") throw new HttpError(404, "Not found");
    const targetId = segments.length === 5 ? segments[4] : undefined;
    if (targetId !== undefined && (!targetId || targetId.length > 128)) {
      throw new HttpError(400, "Invalid account ID");
    }
    if (segments[3] === "login" && request.method === "POST") {
      await enforceRateLimit(request, env, "auth-login", 10, 15 * 60);
    }
    return handleAuthRoute(request, env, segments[3], targetId);
  }

  if (segments[2] === "announcements" && (segments.length === 3 || segments.length === 4)) {
    const id = segments.length === 4 ? segments[3] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid announcement ID");
    }
    return handlePublicAnnouncements(request, env, id);
  }

  if (segments[2] === "announcement-submissions" && segments.length === 3 && request.method === "POST") {
    await enforceRateLimit(request, env, "announcement-submission", 5, 15 * 60);
    return handlePublicAnnouncementSubmission(request, env);
  }

  if (segments[2] === "appointment-requests" && segments.length === 3 && request.method === "POST") {
    await enforceRateLimit(request, env, "appointment-request", 5, 15 * 60);
    return handlePublicAppointmentRequest(request, env);
  }

  if (segments[2] === "events" && (segments.length === 3 || segments.length === 4)) {
    const id = segments.length === 4 ? segments[3] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid event ID");
    }
    return handlePublicEvents(request, env, id);
  }

  if (segments[2] === "societies" && (segments.length === 3 || segments.length === 4)) {
    const id = segments.length === 4 ? segments[3] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid society ID");
    }
    return handlePublicSocieties(request, env, id);
  }

  if (segments[2] === "pastoral-team" && segments.length === 3) {
    return handlePublicPastoralTeam(request, env);
  }
  if (
    segments[2] === "pastoral-team" &&
    segments.length === 5 &&
    segments[4] === "image"
  ) {
    const id = segments[3];
    if (!id || id.length > 128) throw new HttpError(400, "Invalid pastoral team member ID");
    return handlePublicPastoralTeamImage(request, env, id);
  }

  if (segments[2] === "gallery" && segments.length === 4 && segments[3] === "categories") {
    return handlePublicGallery(request, env, undefined, false, true);
  }
  if (segments[2] === "gallery" && segments.length === 3) {
    return handlePublicGallery(request, env);
  }
  if (segments[2] === "gallery" && segments.length === 4) {
    const id = segments[3];
    if (!id || id.length > 128) throw new HttpError(400, "Invalid gallery image ID");
    return handlePublicGallery(request, env, id);
  }
  if (segments[2] === "gallery" && segments.length === 5 && segments[4] === "file") {
    const id = segments[3];
    if (!id || id.length > 128) throw new HttpError(400, "Invalid gallery image ID");
    return handlePublicGallery(request, env, id, true);
  }

  if (segments[2] === "mass-schedule" && segments.length === 3 && request.method === "GET") {
    return handleMassSchedule(request, env);
  }

  if (segments[2] === "contact-messages" && segments.length === 3 && request.method === "POST") {
    await enforceRateLimit(request, env, "contact-message", 5, 10 * 60);
    return handlePublicContactMessage(request, env);
  }

  if (
    segments[2] === "parishioners" &&
    segments[3] === "families" &&
    segments[4] === "search" &&
    segments.length === 5
  ) {
    await enforceRateLimit(request, env, "family-search", 30, 60);
    return handlePublicFamilySearch(request, env);
  }
  if (
    segments[2] === "parishioners" &&
    segments[3] === "register" &&
    segments.length === 4
  ) {
    if (request.method === "POST") {
      await enforceRateLimit(request, env, "parishioner-registration", 5, 60 * 60);
    }
    return handlePublicParishionerRegistration(request, env);
  }
  if (segments[2] === "parishioners" && segments[3] === "upload" && segments.length === 4) {
    await enforceRateLimit(request, env, "parishioner-upload", 20, 60 * 60);
    return handlePublicParishionerUpload(request, env);
  }

  const user = await authenticate(request, env);
  requireAdmin(user);

  if (segments[2] === "admin-notifications" && segments.length === 3) {
    return handleAdminNotifications(request, env, user);
  }

  if (segments[2] === "push-subscriptions" && segments.length === 3) {
    return handleAdminPushSubscriptions(request, env, user);
  }

  if (segments[2] === "announcement-submissions" && (segments.length === 3 || segments.length === 4)) {
    const id = segments.length === 4 ? segments[3] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid announcement submission ID");
    }
    return handleAdminAnnouncementSubmissions(request, env, user, id);
  }

  if (segments[2] === "appointment-requests" && (segments.length === 3 || segments.length === 4)) {
    const id = segments.length === 4 ? segments[3] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid appointment request ID");
    }
    return handleAdminAppointmentRequests(request, env, user, id);
  }

  if (segments[2] === "announcement-poster-credentials" && segments.length === 3) {
    return handleAnnouncementPosterCredentials(request, env, user);
  }

  if (
    segments[2] === "parishioners" &&
    segments[3] === "families" &&
    segments.length === 4
  ) {
    return handleAdminFamilies(request, env);
  }

  if (
    segments[2] === "parishioners" &&
    segments[3] === "families" &&
    segments[4] === "count" &&
    segments.length === 5
  ) {
    return handleAdminFamilyCount(request, env);
  }

  if (segments[2] === "records" && (segments.length === 4 || segments.length === 5)) {
    const resource = parseResource(segments[3]);
    const id = segments.length === 5 ? segments[4] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid record ID");
    }
    if (
      resource === "users" &&
      request.method !== "GET" &&
      user.role !== "super_admin"
    ) {
      throw new HttpError(403, "Only a super administrator can manage the pastoral team");
    }
    return handleRecords(request, env, resource, id);
  }

  if (segments[2] === "mass-schedule" && (segments.length === 3 || segments.length === 4)) {
    const id = segments.length === 4 ? segments[3] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid mass schedule ID");
    }
    return handleMassSchedule(request, env, id);
  }

  if (segments[2] === "contact-messages" && (segments.length === 3 || segments.length === 4)) {
    const id = segments.length === 4 ? segments[3] : undefined;
    if (id !== undefined && (!id || id.length > 128)) {
      throw new HttpError(400, "Invalid contact message ID");
    }
    return handleAdminContactMessages(request, env, id);
  }

  if (segments[2] === "media" && segments.length === 3) {
    return handleMediaCollection(request, env);
  }
  if (segments[2] === "media" && segments.length === 4) {
    const id = segments[3];
    if (!id || id.length > 128) throw new HttpError(400, "Invalid media ID");
    return handleMediaItem(request, env, id, false);
  }
  if (segments[2] === "media" && segments.length === 5 && segments[4] === "file") {
    const id = segments[3];
    if (!id || id.length > 128) throw new HttpError(400, "Invalid media ID");
    return handleMediaItem(request, env, id, true);
  }

  throw new HttpError(404, "Not found");
}

export default {
  async fetch(request, env): Promise<Response> {
    const origin = request.headers.get("Origin");
    const origins = allowedOrigins(env);
    const originAllowed = origin === null || origins.has(origin);
    let response: Response;

    try {
      if (!originAllowed) {
        throw new HttpError(403, "Origin is not allowed");
      }
      if (request.method === "OPTIONS") {
        response = new Response(null, { status: 204 });
      } else {
        response = await route(request, env);
      }
    } catch (error) {
      if (error instanceof HttpError) {
        response = errorResponse(error.status, error.message);
        if (error.retryAfter !== undefined) {
          const headers = new Headers(response.headers);
          headers.set("Retry-After", String(error.retryAfter));
          response = new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        }
      } else {
        console.error(
          JSON.stringify({
            event: "request_error",
            method: request.method,
            path: new URL(request.url).pathname,
            message: error instanceof Error ? error.message : "Unknown error",
          }),
        );
        response = errorResponse(500, "Internal server error");
      }
    }

    response = withSecurityHeaders(response, origin, originAllowed);
    console.log(
      JSON.stringify({
        event: "http_request",
        method: request.method,
        path: new URL(request.url).pathname,
        status: response.status,
      }),
    );
    return response;
  },
} satisfies ExportedHandler<Env>;
