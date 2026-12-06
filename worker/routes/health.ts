import { getSql, isDbConfigured } from "../db";
import { getTexapiKey, jsonResponse, type WorkerEnv } from "../types";

export async function handleHealth(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const deepTest = url.searchParams.get("test") === "1";

  const texapiKey = getTexapiKey(env);
  const deepseekKey = (env.DEEPSEEK_API_KEY || "").trim();

  const db = isDbConfigured(env);
  const texapiConfigured = Boolean(texapiKey);
  const deepseekConfigured = Boolean(deepseekKey);

  if (!deepTest) {
    return jsonResponse({
      ok: true,
      db,
      texapiConfigured,
      deepseekConfigured,
    });
  }

  let dbConnected = false;
  let dbError: string | null = null;
  if (db) {
    try {
      const sql = getSql(env);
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
        headers: { Authorization: `Bearer ${deepseekKey}` },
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

  return jsonResponse({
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
