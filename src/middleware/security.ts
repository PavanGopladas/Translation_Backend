import type { IncomingMessage } from "node:http";

export class SlidingWindowRateLimiter {
  private readonly maxPerMinute: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(maxPerMinute: number) {
    this.maxPerMinute = maxPerMinute;
  }

  allow(clientKey: string, nowMs: number = Date.now()): boolean {
    const windowStart = nowMs - 60_000;
    const recent = (this.buckets.get(clientKey) ?? []).filter((ts) => ts > windowStart);
    if (recent.length >= this.maxPerMinute) {
      this.buckets.set(clientKey, recent);
      return false;
    }
    recent.push(nowMs);
    this.buckets.set(clientKey, recent);
    return true;
  }
}

export function isAuthorizedRequest(req: IncomingMessage, expectedToken: string): boolean {
  if (!expectedToken) return true;
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) return false;
  return auth.slice("Bearer ".length).trim() === expectedToken;
}

export function getClientKey(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}
