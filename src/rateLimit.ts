import { HttpError } from "./http.js";

type CountRow = {
  count: number;
  window_start: number;
};

function clientKey(request: Request): string {
  const cloudflareAddress = request.headers.get("CF-Connecting-IP")?.trim();
  if (cloudflareAddress) return cloudflareAddress.slice(0, 128);

  const forwarded = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 128);

  return "unknown";
}

export async function enforceRateLimit(
  request: Request,
  env: Env,
  route: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(now / windowSeconds) * windowSeconds;
  const key = `${route}:${clientKey(request)}`;

  await env.PARISH_DB.prepare(
    `INSERT INTO request_rate_limits (key, route, window_start, request_count)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       window_start = excluded.window_start,
       request_count = CASE
         WHEN request_rate_limits.window_start < excluded.window_start
         THEN 1
         ELSE request_rate_limits.request_count + 1
       END`,
  ).bind(key, route, windowStart).run();

  const row = await env.PARISH_DB.prepare(
    "SELECT window_start, request_count AS count FROM request_rate_limits WHERE key = ?",
  ).bind(key).first<CountRow>();

  if (!row) throw new Error("D1 did not return the rate-limit state");
  if (row.count > limit) {
    const retryAfter = Math.max(1, row.window_start + windowSeconds - now);
    throw new HttpError(429, "Too many requests. Please try again later.", retryAfter);
  }

  if (now % 100 === 0) {
    await env.PARISH_DB.prepare(
      "DELETE FROM request_rate_limits WHERE window_start < ?",
    ).bind(now - windowSeconds * 2).run();
  }
}
