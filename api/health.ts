import type { IncomingMessage, ServerResponse } from "node:http";
import { getSql, isDbConfigured } from "./_lib/db.js";
import { getQuery, sendJson } from "./_lib/http.js";

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const q = getQuery(req);
  const deepTest = q.get("test") === "1";

  const envKey =
    process.env.TEXAPI_KEY ||
    process.env.TEXAPI_API_KEY ||
    process.env.VITE_TEXAPI_KEY ||
    "";
  const headerKey = typeof req.headers["x-texapi-key"] === "string" ? req.headers["x-texapi-key"] : "";
  const texapiKey = (envKey || headerKey).trim();
  const deepseekKey = (process.env.DEEPSEEK_API_KEY || "").trim();

  const db = isDbConfigured();
  const texapiConfigured = Boolean(envKey.trim());
  const deepseekConfigured = Boolean(deepseekKey);

  if (!deepTest) {
    sendJson(res, 200, {
      ok: true,
      db,
      texapiConfigured,
      deepseekConfigured,
    });
    return;
  }

  let dbConnected = false;
  let dbError: string | null = null;
  if (db) {
    try {
      const sql = getSql();
      await sql`SELECT 1 AS ok`;
      dbConnected = true;
    } catch (err) {
      const cause = (err as { cause?: unknown })?.cause;
      const causeMsg = cause instanceof Error ? cause.message : cause ? String(cause) : "";
      dbError = err instanceof Error ? err.message : String(err);
      if (causeMsg && !dbError.includes(causeMsg)) dbError += ` (${causeMsg})`;
    }
  } else {
    dbError = "DATABASE_URL is not set.";
  }

  let texapiOk = false;
  let texapiError: string | null = null;
  if (texapiKey) {
    try {
      const upstream = await fetch("https://texapi.ovh/api/latex/compile", {
        method: "POST",
        headers: {
          "X-API-KEY": texapiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          content: "\\documentclass{article}\\begin{document}ok\\end{document}",
        }),
      });
      if (upstream.ok) {
        texapiOk = true;
      } else {
        const text = await upstream.text().catch(() => "");
        texapiError = `HTTP ${upstream.status}${text ? `: ${text.slice(0, 140)}` : ""}`;
      }
    } catch (err) {
      texapiError = err instanceof Error ? err.message : String(err);
    }
  } else {
    texapiError = "TEXAPI_KEY is not set.";
  }

  let deepseekOk = false;
  let deepseekError: string | null = null;
  if (deepseekKey) {
    try {
      const upstream = await fetch("https://api.deepseek.com/models", {
        headers: { "Authorization": `Bearer ${deepseekKey}` },
      });
      if (upstream.ok) {
        deepseekOk = true;
      } else {
        const text = await upstream.text().catch(() => "");
        deepseekError = `HTTP ${upstream.status}${text ? `: ${text.slice(0, 140)}` : ""}`;
      }
    } catch (err) {
      deepseekError = err instanceof Error ? err.message : String(err);
    }
  } else {
    deepseekError = "DEEPSEEK_API_KEY is not set.";
  }

  sendJson(res, 200, {
    ok: dbConnected && texapiOk && deepseekOk,
    db,
    texapiConfigured,
    deepseekConfigured,
    dbConnected,
    dbError,
    texapiOk,
    texapiError,
    deepseekOk,
    deepseekError,
  });
}
