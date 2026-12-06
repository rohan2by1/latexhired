import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ensureSchema, getSql, isDbConfigured } from "./_lib/db.js";
import { getQuery, readJsonBody, sendJson } from "./_lib/http.js";

function hashPasscode(id: string, passcode: string): string {
  return crypto.createHash("sha256").update(`${id}:${passcode}`).digest("hex");
}

function isValidPasscode(code: string): boolean {
  return /^\d{4}$/.test(code);
}

function slugifyRoom(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "room";
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isDbConfigured()) {
    sendJson(res, 503, { error: "Database not configured (DATABASE_URL missing)" });
    return;
  }

  try {
    await ensureSchema();
    const sql = getSql();

    if (req.method === "GET") {
      const q = (getQuery(req).get("q") || "").trim();
      const rows = q
        ? await sql`
            SELECT id, name, (passcode_hash IS NOT NULL) AS has_passcode, created_at, updated_at
            FROM projects
            WHERE name ILIKE ${"%" + q + "%"} OR id ILIKE ${"%" + q + "%"}
            ORDER BY updated_at DESC
            LIMIT 25
          `
        : await sql`
            SELECT id, name, (passcode_hash IS NOT NULL) AS has_passcode, created_at, updated_at
            FROM projects
            ORDER BY updated_at DESC
            LIMIT 25
          `;
      sendJson(res, 200, { projects: rows });
      return;
    }

    if (req.method === "POST") {
      const body = await readJsonBody<{
        action?: "create" | "unlock";
        id?: string;
        name?: string;
        passcode?: string;
      }>(req);

      if (body.action === "unlock") {
        const id = (body.id || "").trim();
        const passcode = (body.passcode || "").trim();
        if (!id) {
          sendJson(res, 400, { ok: false, error: "Missing room id" });
          return;
        }
        const rows = await sql`
          SELECT id, name, passcode_hash FROM projects WHERE id = ${id} LIMIT 1
        `;
        if (rows.length === 0) {
          sendJson(res, 404, { ok: false, error: "Room not found." });
          return;
        }
        const room = rows[0];
        if (room.passcode_hash) {
          if (!isValidPasscode(passcode)) {
            sendJson(res, 401, { ok: false, error: "Enter a 4-digit numeric password." });
            return;
          }
          const expected = String(room.passcode_hash);
          const actual = hashPasscode(id, passcode);
          if (actual !== expected) {
            sendJson(res, 401, { ok: false, error: "Incorrect 4-digit password." });
            return;
          }
        }
        sendJson(res, 200, { ok: true, id: String(room.id), name: String(room.name) });
        return;
      }

      // Create a new unique room with a 4-digit numeric password
      const name = (body.name || "").trim();
      const passcode = (body.passcode || "").trim();
      if (!name) {
        sendJson(res, 400, { error: "Room name is required." });
        return;
      }
      if (!isValidPasscode(passcode)) {
        sendJson(res, 400, { error: "Password must be a 4-digit number (0000–9999)." });
        return;
      }

      const existing = await sql`
        SELECT id FROM projects WHERE LOWER(name) = LOWER(${name}) LIMIT 1
      `;
      if (existing.length > 0) {
        sendJson(res, 409, { error: `Room "${name}" already exists. Search for it and enter its 4-digit password.` });
        return;
      }

      const slug = slugifyRoom(name);
      const id = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
      const passcodeHash = hashPasscode(id, passcode);

      await sql`
        INSERT INTO projects (id, name, passcode_hash)
        VALUES (${id}, ${name}, ${passcodeHash})
      `;
      sendJson(res, 200, { id, name, has_passcode: true });
      return;
    }

    if (req.method === "DELETE") {
      const q = getQuery(req);
      const body = await readJsonBody<{ id?: string; passcode?: string }>(req).catch(() => ({} as { id?: string; passcode?: string }));
      const id = (q.get("id") || body.id || "").trim();
      const passcode = (q.get("passcode") || body.passcode || "").trim();
      if (!id) {
        sendJson(res, 400, { error: "Missing id" });
        return;
      }
      const rows = await sql`
        SELECT id, passcode_hash FROM projects WHERE id = ${id} LIMIT 1
      `;
      if (rows.length === 0) {
        sendJson(res, 404, { error: "Room not found." });
        return;
      }
      const room = rows[0];
      if (room.passcode_hash) {
        if (!isValidPasscode(passcode)) {
          sendJson(res, 401, { error: "Enter the room's 4-digit numeric password to delete it." });
          return;
        }
        if (hashPasscode(id, passcode) !== String(room.passcode_hash)) {
          sendJson(res, 401, { error: "Incorrect 4-digit password." });
          return;
        }
      }
      await sql`DELETE FROM projects WHERE id = ${id}`;
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}
