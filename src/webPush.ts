import { authenticate, requireAdmin } from "./auth.js";
import { HttpError, jsonResponse, readJsonObject, requiredText } from "./http.js";

type PushSubscriptionRow = {
  endpoint: string;
};

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function allowedPushEndpoint(value: unknown): string {
  const endpoint = requiredText(value, "Push endpoint", 2048);
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new HttpError(400, "Push endpoint is invalid");
  }
  const host = url.hostname.toLowerCase();
  const supportedHost = host === "fcm.googleapis.com"
    || host === "push.services.mozilla.com"
    || host.endsWith(".push.services.mozilla.com")
    || host === "web.push.apple.com"
    || host === "notify.windows.com"
    || host.endsWith(".notify.windows.com");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !supportedHost
  ) {
    throw new HttpError(400, "Push endpoint is not a supported browser push service");
  }
  return url.toString();
}

function configuredVapidKeys(env: Env): { publicKey: string; privateKey: string } {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    throw new HttpError(503, "Web Push is not configured on the server");
  }
  return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
}

async function createVapidAuthorization(endpoint: string, env: Env): Promise<string> {
  const { publicKey, privateKey } = configuredVapidKeys(env);
  const publicBytes = decodeBase64Url(publicKey);
  if (publicBytes.length !== 65 || publicBytes[0] !== 4) {
    throw new Error("VAPID_PUBLIC_KEY must be an uncompressed P-256 public key");
  }
  if (decodeBase64Url(privateKey).length !== 32) {
    throw new Error("VAPID_PRIVATE_KEY must be a 32-byte P-256 private key");
  }
  const signingKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: encodeBase64Url(publicBytes.slice(1, 33)),
      y: encodeBase64Url(publicBytes.slice(33, 65)),
      d: privateKey,
      ext: true,
      key_ops: ["sign"],
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const base64Header = encodeBase64Url(
    new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "ES256" })),
  );
  const base64Claims = encodeBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: now + 12 * 60 * 60,
        sub: "https://stfrancis.ng",
      }),
    ),
  );
  const signingInput = `${base64Header}.${base64Claims}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signingKey,
      new TextEncoder().encode(signingInput),
    ),
  );
  return `vapid t=${signingInput}.${encodeBase64Url(signature)}, k=${publicKey}`;
}

async function sendPush(endpoint: string, env: Env): Promise<void> {
  const authorization = await createVapidAuthorization(endpoint, env);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: authorization,
      TTL: "86400",
      Urgency: "high",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404 || response.status === 410) {
    await env.PARISH_DB.prepare("DELETE FROM web_push_subscriptions WHERE endpoint = ?")
      .bind(endpoint)
      .run();
    return;
  }
  if (!response.ok) {
    throw new Error(`Push service returned HTTP ${response.status}`);
  }
}

export async function notifyAdminsOfIncomingRequest(env: Env, requestType: "announcement" | "appointment"): Promise<void> {
  try {
    const subscriptions = await env.PARISH_DB.prepare(
      "SELECT endpoint FROM web_push_subscriptions",
    ).all<PushSubscriptionRow>();
    if (subscriptions.results.length === 0) return;

    const results = await Promise.allSettled(
      subscriptions.results.map((subscription) => sendPush(subscription.endpoint, env)),
    );
    results.forEach((result) => {
      if (result.status === "rejected") {
        console.error(JSON.stringify({
          event: "web_push_delivery_failed",
          requestType,
          message: result.reason instanceof Error ? result.reason.message : "Unknown push delivery error",
        }));
      }
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: "web_push_delivery_failed",
      requestType,
      message: error instanceof Error ? error.message : "Unknown push delivery error",
    }));
  }
}

export async function handleAdminPushSubscriptions(
  request: Request,
  env: Env,
  user: Awaited<ReturnType<typeof authenticate>>,
): Promise<Response> {
  requireAdmin(user);

  if (request.method === "GET") {
    const configured = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
    return jsonResponse({
      configured,
      publicKey: configured ? env.VAPID_PUBLIC_KEY : null,
    });
  }

  if (request.method === "POST") {
    const body = await readJsonObject(request);
    const endpoint = allowedPushEndpoint(body.endpoint);
    if (typeof body.keys !== "object" || body.keys === null || Array.isArray(body.keys)) {
      throw new HttpError(400, "Push subscription keys are invalid");
    }
    const keys = body.keys as Record<string, unknown>;
    const p256dh = requiredText(keys.p256dh, "Push public key", 128);
    const auth = requiredText(keys.auth, "Push authentication secret", 64);
    let validKeys = false;
    try {
      validKeys = decodeBase64Url(p256dh).length === 65 && decodeBase64Url(auth).length === 16;
    } catch {
      validKeys = false;
    }
    if (!validKeys) {
      throw new HttpError(400, "Push subscription keys are invalid");
    }
    const result = await env.PARISH_DB.prepare(
      `INSERT INTO web_push_subscriptions (endpoint, admin_id)
       VALUES (?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         admin_id = excluded.admin_id,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    )
      .bind(endpoint, user.id)
      .run();
    if (!result.success) throw new Error("D1 failed to save the Web Push subscription");
    return jsonResponse({ subscribed: true }, 201);
  }

  if (request.method === "DELETE") {
    const body = await readJsonObject(request);
    const endpoint = allowedPushEndpoint(body.endpoint);
    const result = await env.PARISH_DB.prepare(
      "DELETE FROM web_push_subscriptions WHERE endpoint = ? AND admin_id = ?",
    )
      .bind(endpoint, user.id)
      .run();
    if (!result.success) throw new Error("D1 failed to remove the Web Push subscription");
    return jsonResponse({ subscribed: false });
  }

  throw new HttpError(405, "Method not allowed");
}
