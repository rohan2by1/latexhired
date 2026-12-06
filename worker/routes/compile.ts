import { Buffer } from "node:buffer";
import { ensureSchema, getSql, isDbConfigured } from "../db";
import { getTexapiKey, jsonResponse, readJson, type WorkerEnv } from "../types";

interface CompileFileInput {
  path: string;
  content?: string;
  binaryBase64?: string;
}

interface CompileRequestBody {
  projectId?: string;
  main?: string;
  engine?: "pdflatex" | "xelatex" | "lualatex";
  files?: CompileFileInput[];
}

export async function handleCompile(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    const body = await readJson<CompileRequestBody>(request);
    const apiKey = getTexapiKey(env);
    if (!apiKey) {
      return jsonResponse(
        {
          ok: false,
          pdfBase64: null,
          engine: body.engine || "pdflatex",
          log: "Missing Texapi API key. Set TEXAPI_KEY in your environment variables.",
        },
        400,
      );
    }

    const compiler = ["pdflatex", "xelatex", "lualatex"].includes(body.engine || "")
      ? body.engine!
      : "pdflatex";
    const main = (body.main || "main.tex").replace(/\\/g, "/").replace(/^\/+/, "");

    let files: CompileFileInput[] = Array.isArray(body.files) ? body.files : [];

    if (files.length === 0 && body.projectId && isDbConfigured(env)) {
      await ensureSchema(env);
      const sql = getSql(env);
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
      return jsonResponse(
        {
          ok: false,
          pdfBase64: null,
          engine: compiler,
          log: "No project files to compile.",
        },
        400,
      );
    }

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
    const buf = Buffer.from(await upstream.arrayBuffer());
    const isPdf = contentType.includes("application/pdf") || buf.subarray(0, 4).toString("ascii") === "%PDF";

    if (upstream.ok && isPdf) {
      return jsonResponse({
        ok: true,
        pdfBase64: buf.toString("base64"),
        engine: compiler,
        log: `Compiled ${main} with Texapi (${compiler}).`,
      });
    }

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
          return jsonResponse({
            ok: true,
            pdfBase64: pdfBuf.toString("base64"),
            engine: compiler,
            log: `Compiled ${main} with Texapi (${compiler}).`,
          });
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

    return jsonResponse({
      ok: false,
      pdfBase64: null,
      engine: compiler,
      log: errorText || `Texapi returned HTTP ${upstream.status}`,
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        pdfBase64: null,
        engine: "pdflatex",
        log: err instanceof Error ? err.message : String(err),
      },
      500,
    );
  }
}
