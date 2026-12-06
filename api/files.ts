import type { IncomingMessage, ServerResponse } from "node:http";
import { ensureSchema, getSql, isDbConfigured } from "./_lib/db.js";
import { readJsonBody, sendJson } from "./_lib/http.js";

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

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }
  if (!isDbConfigured()) {
    sendJson(res, 503, { error: "Database not configured (DATABASE_URL missing)" });
    return;
  }

  try {
    await ensureSchema();
    const sql = getSql();
    const body = await readJsonBody<FileActionBody>(req);
    const { action, projectId } = body;

    if (!projectId) {
      sendJson(res, 400, { error: "Missing projectId" });
      return;
    }

    // Ensure project row exists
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
        sendJson(res, 200, rows.map((r) => r.path));
        return;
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
        sendJson(res, 200, Array.from(dirs).sort());
        return;
      }

      case "read_file": {
        const rel = normRel(body.rel || "");
        const rows = await sql`
          SELECT content, binary_base64 FROM project_files
          WHERE project_id = ${projectId} AND path = ${rel} AND is_dir = FALSE
          LIMIT 1
        `;
        if (rows.length === 0) {
          sendJson(res, 404, { error: `File not found: ${rel}` });
          return;
        }
        const row = rows[0];
        const text =
          row.content !== null
            ? String(row.content)
            : Buffer.from(String(row.binary_base64 || ""), "base64").toString("utf8");
        sendJson(res, 200, text);
        return;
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
        sendJson(res, 200, { ok: true });
        return;
      }

      case "read_binary": {
        const rel = normRel(body.rel || "");
        const rows = await sql`
          SELECT content, binary_base64 FROM project_files
          WHERE project_id = ${projectId} AND path = ${rel} AND is_dir = FALSE
          LIMIT 1
        `;
        if (rows.length === 0) {
          sendJson(res, 404, { error: `File not found: ${rel}` });
          return;
        }
        const row = rows[0];
        const buf =
          row.binary_base64 !== null
            ? Buffer.from(String(row.binary_base64), "base64")
            : Buffer.from(String(row.content ?? ""), "utf8");
        sendJson(res, 200, Array.from(buf));
        return;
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
        sendJson(res, 200, { ok: true });
        return;
      }

      case "create_dir": {
        const rel = normRel(body.rel || "");
        await sql`
          INSERT INTO project_files (project_id, path, content, binary_base64, is_dir, updated_at)
          VALUES (${projectId}, ${rel}, NULL, NULL, TRUE, NOW())
          ON CONFLICT (project_id, path) DO NOTHING
        `;
        sendJson(res, 200, { ok: true });
        return;
      }

      case "rename_path": {
        const from = normRel(body.from || "");
        const to = normRel(body.to || "");
        // Rename exact path
        await sql`
          UPDATE project_files SET path = ${to}, updated_at = NOW()
          WHERE project_id = ${projectId} AND path = ${from}
        `;
        // Rename children if it was a directory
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
        sendJson(res, 200, { ok: true });
        return;
      }

      case "delete_path": {
        const rel = normRel(body.rel || "");
        const prefix = `${rel}/`;
        await sql`
          DELETE FROM project_files
          WHERE project_id = ${projectId} AND (path = ${rel} OR path LIKE ${prefix + "%"})
        `;
        await sql`UPDATE projects SET updated_at = NOW() WHERE id = ${projectId}`;
        sendJson(res, 200, { ok: true });
        return;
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
        sendJson(res, 200, out);
        return;
      }

      case "search_project": {
        const q = (body.query || "").toLowerCase();
        if (!q) {
          sendJson(res, 200, []);
          return;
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
                sendJson(res, 200, results);
                return;
              }
            }
          }
        }
        sendJson(res, 200, results);
        return;
      }

      case "read_settings": {
        const rows = await sql`
          SELECT settings_json FROM project_settings
          WHERE project_id = ${projectId}
          LIMIT 1
        `;
        sendJson(res, 200, rows.length > 0 ? String(rows[0].settings_json) : "");
        return;
      }

      case "write_settings": {
        const json = body.content ?? "{}";
        await sql`
          INSERT INTO project_settings (project_id, settings_json, updated_at)
          VALUES (${projectId}, ${json}, NOW())
          ON CONFLICT (project_id) DO UPDATE
          SET settings_json = EXCLUDED.settings_json, updated_at = NOW()
        `;
        sendJson(res, 200, { ok: true });
        return;
      }

      case "read_sheet": {
        const rows = await sql`
          SELECT sheet_json FROM project_settings
          WHERE project_id = ${projectId}
          LIMIT 1
        `;
        sendJson(res, 200, rows.length > 0 && rows[0].sheet_json ? String(rows[0].sheet_json) : "");
        return;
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
        sendJson(res, 200, { ok: true });
        return;
      }

      default:
        sendJson(res, 400, { error: `Unknown action: ${action}` });
    }
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}
