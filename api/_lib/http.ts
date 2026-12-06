import type { IncomingMessage, ServerResponse } from "node:http";

export async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  // Support frameworks that pre-parse req.body (like some Vercel runtimes)
  const maybeParsed = (req as unknown as { body?: unknown }).body;
  if (maybeParsed && typeof maybeParsed === "object" && !Buffer.isBuffer(maybeParsed)) {
    return maybeParsed as T;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

export function getQuery(req: IncomingMessage): URLSearchParams {
  const url = req.url || "/";
  const idx = url.indexOf("?");
  return new URLSearchParams(idx >= 0 ? url.slice(idx + 1) : "");
}
