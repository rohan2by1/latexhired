import { Buffer } from "node:buffer";
import { ensureSchema, getSql, isDbConfigured } from "../db";
import { jsonResponse, readJson, type WorkerEnv } from "../types";

interface FileActionBody {
  action:
    | "list_files"
    | "list_dirs"
    | "read_file"
    | "write_file"
    | "read_binary"
    | "write_binary"
    | "create_dir"
    | "rename_path"
    | "delete_path"
    | "file_sizes"
    | "search_project"
    | "read_settings"
    | "write_settings"
    | "read_sheet"
    | "write_sheet";
  projectId: string;
  rel?: string;
  from?: string;
  to?: string;
  content?: string;
  bytes?: number[];
  query?: string;
}

function normRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

export async function handleFiles(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  if (!isDbConfigured(env)) {
    return jsonResponse({ error: "Database not configured (DATABASE_URL missing)" }, 503);
  }

  try {
    await ensureSchema(env);
    const sql = getSql(env);
    const body = await readJson<FileActionBody>(request);
    const { action, projectId } = body;

    if (!projectId) {
      return jsonResponse({ error: "Missing projectId" }, 400);
    }

    await sql`
      INSERT INTO projects (id, name)
      VALUES (${projectId}, ${projectId})
      ON CONFLICT (id) DO NOTHING
    `;

    switch (action) {
      case "list_files": {
        const rows = await sql`
          SELECT path FROM project_files
          WHERE project_id = ${projectId} AND is_dir = FALSE
          ORDER BY path ASC
        `;
        return jsonResponse(rows.map((r) => r.path));
      }

      case "list_dirs": {
        const rows = await sql`
          SELECT path, is_dir FROM project_files
          WHERE project_id = ${projectId}
        `;
        const dirs = new Set<string>();
        for (const r of rows) {
          const p = String(r.path);
          if (r.is_dir) dirs.add(p);
          const parts = p.split("/");
          for (let i = 1; i < parts.length; i++) {
            dirs.add(parts.slice(0, i).join("/"));
          }
        }
        return jsonResponse(Array.from(dirs).sort());
      }

      case "read_file": {
        const rel = normRel(body.rel || "");
        const rows = await sql`
          SELECT content, binary_base64 FROM project_files
          WHERE project_id = ${projectId} AND path = ${rel} AND is_dir = FALSE
          LIMIT 1
        `;
        if (rows.length === 0) {
          return jsonResponse({ error: `File not found: ${rel}` }, 404);
        }
        const row = rows[0];
        const text =
          row.content !== null
            ? String(row.content)
            : Buffer.from(String(row.binary_base64 || ""), "base64").toString("utf8");
        return jsonResponse(text);
      }

      case "write_file": {
        const rel = normRel(body.rel || "");
        const content = body.content ?? "";
        await sql`
          INSERT INTO project_files (project_id, path, content, binary_base64, is_dir, updated_at)
          VALUES (${projectId}, ${rel}, ${content}, NULL, FALSE, NOW())
          ON CONFLICT (project_id, path) DO UPDATE
          SET content = EXCLUDED.content, binary_base64 = NULL, is_dir = FALSE, updated_at = NOW()
        `;
        await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
        return jsonResponse({ ok: true });
      }

      case "read_binary": {
        const rel = normRel(body.rel || "");
        const rows = await sql`
          SELECT content, binary_base64 FROM project_files
          WHERE project_id = ${projectId} AND path = ${rel} AND is_dir = FALSE
          LIMIT 1
        `;
        if (rows.length === 0) {
          return jsonResponse({ error: `File not found: ${rel}` }, 404);
        }
        const row = rows[0];
        const buf =
          row.binary_base64 !== null
            ? Buffer.from(String(row.binary_base64), "base64")
            : Buffer.from(String(row.content ?? ""), "utf8");
        return jsonResponse(Array.from(buf));
      }

      case "write_binary": {
        const rel = normRel(body.rel || "");
        const b64 = Buffer.from(body.bytes || []).toString("base64");
        await sql`
          INSERT INTO project_files (project_id, path, content, binary_base64, is_dir, updated_at)
          VALUES (${projectId}, ${rel}, NULL, ${b64}, FALSE, NOW())
          ON CONFLICT (project_id, path) DO UPDATE
          SET content = NULL, binary_base64 = EXCLUDED.binary_base64, is_dir = FALSE, updated_at = NOW()
        `;
        await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
        return jsonResponse({ ok: true });
      }

      case "create_dir": {
        const rel = normRel(body.rel || "");
        await sql`
          INSERT INTO project_files (project_id, path, content, binary_base64, is_dir, updated_at)
          VALUES (${projectId}, ${rel}, NULL, NULL, TRUE, NOW())
          ON CONFLICT (project_id, path) DO NOTHING
        `;
        return jsonResponse({ ok: true });
      }

      case "rename_path": {
        const from = normRel(body.from || "");
        const to = normRel(body.to || "");
        await sql`
          UPDATE project_files SET path = ${to}, updated_at = NOW()
          WHERE project_id = ${projectId} AND path = ${from}
        `;
        const prefix = `${from}/`;
        const children = await sql`
          SELECT path FROM project_files
          WHERE project_id = ${projectId} AND path LIKE ${prefix + "%"}
        `;
        for (const ch of children) {
          const oldPath = String(ch.path);
          const newPath = `${to}/${oldPath.slice(prefix.length)}`;
          await sql`
            UPDATE project_files SET path = ${newPath}, updated_at = NOW()
            WHERE project_id = ${projectId} AND path = ${oldPath}
          `;
        }
        await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
        return jsonResponse({ ok: true });
      }

      case "delete_path": {
        const rel = normRel(body.rel || "");
        const prefix = `${rel}/`;
        await sql`
          DELETE FROM project_files
          WHERE project_id = ${projectId} AND (path = ${rel} OR path LIKE ${prefix + "%"})
        `;
        await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
        return jsonResponse({ ok: true });
      }

      case "file_sizes": {
        const rows = await sql`
          SELECT path, content, binary_base64 FROM project_files
          WHERE project_id = ${projectId} AND is_dir = FALSE
        `;
        const out: Record<string, number> = {};
        for (const r of rows) {
          const p = String(r.path);
          if (r.content !== null) {
            out[p] = Buffer.byteLength(String(r.content), "utf8");
          } else if (r.binary_base64 !== null) {
            out[p] = Buffer.from(String(r.binary_base64), "base64").length;
          } else {
            out[p] = 0;
          }
        }
        return jsonResponse(out);
      }

      case "search_project": {
        const q = (body.query || "").toLowerCase();
        if (!q) {
          return jsonResponse([]);
        }
        const rows = await sql`
          SELECT path, content FROM project_files
          WHERE project_id = ${projectId} AND is_dir = FALSE AND content IS NOT NULL
          ORDER BY path ASC
        `;
        const results: Array<{ file: string; line: number; text: string }> = [];
        for (const r of rows) {
          const rel = String(r.path);
          const lines = String(r.content).split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(q)) {
              results.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 200) });
              if (results.length >= 200) {
                return jsonResponse(results);
              }
            }
          }
        }
        return jsonResponse(results);
      }

      case "read_settings": {
        const rows = await sql`
          SELECT settings_json FROM project_settings
          WHERE project_id = ${projectId}
          LIMIT 1
        `;
        return jsonResponse(rows.length > 0 ? String(rows[0].settings_json) : "");
      }

      case "write_settings": {
        const json = body.content ?? "{}";
        await sql`
          INSERT INTO project_settings (project_id, settings_json, updated_at)
          VALUES (${projectId}, ${json}, NOW())
          ON CONFLICT (project_id) DO UPDATE
          SET settings_json = EXCLUDED.settings_json, updated_at = NOW()
        `;
        return jsonResponse({ ok: true });
      }

      case "read_sheet": {
        const rows = await sql`
          SELECT sheet_json FROM project_settings
          WHERE project_id = ${projectId}
          LIMIT 1
        `;
        return jsonResponse(rows.length > 0 && rows[0].sheet_json ? String(rows[0].sheet_json) : "");
      }

      case "write_sheet": {
        const json = body.content ?? "";
        await sql`
          INSERT INTO project_settings (project_id, settings_json, sheet_json, updated_at)
          VALUES (${projectId}, '{}', ${json}, NOW())
          ON CONFLICT (project_id) DO UPDATE
          SET sheet_json = EXCLUDED.sheet_json, updated_at = NOW()
        `;
        await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
        return jsonResponse({ ok: true });
      }

      default:
        return jsonResponse({ error: `Unknown action: ${action}` }, 400);
    }
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}
