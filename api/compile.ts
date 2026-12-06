import type { IncomingMessage, ServerResponse } from "node:http";
import { ensureSchema, getSql, isDbConfigured } from "./_lib/db.js";
import { readJsonBody, sendJson } from "./_lib/http.js";

interface CompileFileInput {
  path: string;
  content?: string;
  binaryBase64?: string;
}

interface CompileRequestBody {
  projectId?: string;
  main?: string;
  engine?: "pdflatex" | "xelatex" | "lualatex";
  apiKey?: string;
  files?: CompileFileInput[];
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  try {
    const body = await readJsonBody<CompileRequestBody>(req);
    const envKey =
      process.env.TEXAPI_KEY ||
      process.env.TEXAPI_API_KEY ||
      process.env.VITE_TEXAPI_KEY ||
      "";
    const apiKey = (envKey || body.apiKey || "").trim();
    if (!apiKey) {
      sendJson(res, 400, {
        ok: false,
        pdfBase64: null,
        engine: body.engine || "pdflatex",
        log: "Missing Texapi API key. Set TEXAPI_KEY in your environment variables or add your Texapi key in Settings.",
      });
      return;
    }

    const compiler = ["pdflatex", "xelatex", "lualatex"].includes(body.engine || "")
      ? body.engine!
      : "pdflatex";
    const main = (body.main || "main.tex").replace(/\\/g, "/").replace(/^\/+/, "");

    let files: CompileFileInput[] = Array.isArray(body.files) ? body.files : [];

    // If files were not sent by the client and Neon DB is configured, load from DB.
    if (files.length === 0 && body.projectId && isDbConfigured()) {
      await ensureSchema();
      const sql = getSql();
      const rows = await sql`
        SELECT path, content, binary_base64
        FROM project_files
        WHERE project_id = ${body.projectId} AND is_dir = FALSE
      `;
      files = rows
        .filter((r) => !String(r.path).startsWith("__preview__/"))
        .map((r) => ({
          path: String(r.path),
          content: r.content !== null ? String(r.content) : undefined,
          binaryBase64: r.binary_base64 !== null ? String(r.binary_base64) : undefined,
        }));
    }

    if (files.length === 0) {
      sendJson(res, 400, {
        ok: false,
        pdfBase64: null,
        engine: compiler,
        log: "No project files to compile.",
      });
      return;
    }

    // Put the main .tex file first so Texapi treats it as the root document.
    const sorted = [...files].sort((a, b) => {
      if (a.path === main) return -1;
      if (b.path === main) return 1;
      return a.path.localeCompare(b.path);
    });

    const texapiUrl = `https://texapi.ovh/api/latex/compile/file?compiler=${encodeURIComponent(compiler)}`;
    const form = new FormData();
    for (const f of sorted) {
      if (f.path.startsWith("__preview__/")) continue;
      const bytes = f.binaryBase64
        ? Buffer.from(f.binaryBase64, "base64")
        : Buffer.from(f.content ?? "", "utf8");
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      form.append("files", blob, f.path);
    }

    const upstream = await fetch(texapiUrl, {
      method: "POST",
      headers: {
        "X-API-KEY": apiKey,
      },
      body: form,
    });

    const contentType = upstream.headers.get("content-type") || "";
    const arrayBuf = await upstream.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    const isPdf = contentType.includes("application/pdf") || buf.subarray(0, 4).toString("ascii") === "%PDF";

    if (upstream.ok && isPdf) {
      sendJson(res, 200, {
        ok: true,
        pdfBase64: buf.toString("base64"),
        engine: compiler,
        log: `Compiled ${main} with Texapi (${compiler}).`,
      });
      return;
    }

    // Parse JSON response from Texapi (e.g. { status: "success", resultPath: "/api/latex/files/...", errors: [...] })
    let errorText = buf.toString("utf8");
    try {
      const parsed = JSON.parse(errorText) as {
        status?: string;
        resultPath?: string;
        errors?: unknown[];
        message?: string;
        error?: string;
        log?: string;
        details?: string;
      };

      if (upstream.ok && parsed.status === "success" && parsed.resultPath) {
        const pdfUrl = new URL(parsed.resultPath, "https://texapi.ovh").toString();
        const pdfRes = await fetch(pdfUrl, {
          headers: { "X-API-KEY": apiKey },
        });
        if (pdfRes.ok) {
          const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
          sendJson(res, 200, {
            ok: true,
            pdfBase64: pdfBuf.toString("base64"),
            engine: compiler,
            log: `Compiled ${main} with Texapi (${compiler}).`,
          });
          return;
        }
        errorText = `Compiled, but failed to download PDF from ${parsed.resultPath} (HTTP ${pdfRes.status})`;
      } else if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        errorText = parsed.errors
          .map((e) => (typeof e === "string" ? e : JSON.stringify(e)))
          .join("\n");
      } else {
        errorText = parsed.log || parsed.details || parsed.message || parsed.error || errorText;
      }
    } catch {
      // Plain text error
    }

    sendJson(res, 200, {
      ok: false,
      pdfBase64: null,
      engine: compiler,
      log: errorText || `Texapi returned HTTP ${upstream.status}`,
    });
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      pdfBase64: null,
      engine: "pdflatex",
      log: err instanceof Error ? err.message : String(err),
    });
  }
}
