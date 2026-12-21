import { HttpError } from "./http.js";

type SiteverifyResponse = {
  success?: unknown;
  action?: unknown;
  hostname?: unknown;
};

function isSiteverifyResponse(value: unknown): value is SiteverifyResponse {
  return typeof value === "object" && value !== null;
}

export async function verifyTurnstile(
  request: Request,
  env: Env,
  token: unknown,
  expectedAction: string,
): Promise<void> {
  const expectedHostnames = new Set(
    (env.TURNSTILE_HOSTNAMES ?? "")
      .split(",")
      .map((hostname) => hostname.trim())
      .filter(Boolean),
  );
  if (!env.TURNSTILE_SECRET || expectedHostnames.size === 0) {
    console.error(JSON.stringify({ event: "turnstile_configuration_error", action: expectedAction }));
    throw new HttpError(403, "Security verification failed");
  }
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    throw new HttpError(403, "Security verification failed");
  }

  const body = new URLSearchParams({
    secret: env.TURNSTILE_SECRET,
    response: token,
  });
  const clientIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (clientIp) body.set("remoteip", clientIp);

  let result: unknown;
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body,
    });
    if (!response.ok) throw new Error(`Turnstile Siteverify returned HTTP ${response.status}`);
    result = await response.json();
  } catch (error) {
    console.error(JSON.stringify({
      event: "turnstile_siteverify_error",
      action: expectedAction,
      message: error instanceof Error ? error.message : "Unknown error",
    }));
    throw new HttpError(403, "Security verification failed");
  }

  if (
    !isSiteverifyResponse(result) ||
    result.success !== true ||
    result.action !== expectedAction ||
    typeof result.hostname !== "string" ||
    !expectedHostnames.has(result.hostname)
  ) {
    throw new HttpError(403, "Security verification failed");
  }
}
