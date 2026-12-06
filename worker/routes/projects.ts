import { ensureSchema, getSql, isDbConfigured } from "../db";
import { jsonResponse, readJson, type WorkerEnv } from "../types";

async function hashPasscode(id: string, passcode: string): Promise<string> {
  const data = new TextEncoder().encode(`${id}:${passcode}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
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

export async function handleProjects(request: Request, env: WorkerEnv): Promise<Response> {
  if (!isDbConfigured(env)) {
    return jsonResponse({ error: "Database not configured (DATABASE_URL missing)" }, 503);
  }

  try {
    await ensureSchema(env);
    const sql = getSql(env);

    if (request.method === "GET") {
      const q = (new URL(request.url).searchParams.get("q") || "").trim();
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
      return jsonResponse({ projects: rows });
    }

    if (request.method === "POST") {
      const body = await readJson<{
        action?: "create" | "unlock";
        id?: string;
        name?: string;
        passcode?: string;
      }>(request);

      if (body.action === "unlock") {
        const id = (body.id || "").trim();
        const passcode = (body.passcode || "").trim();
        if (!id) {
          return jsonResponse({ ok: false, error: "Missing room id" }, 400);
        }
        const rows = await sql`
          SELECT id, name, passcode_hash FROM projects WHERE id = ${id} LIMIT 1
        `;
        if (rows.length === 0) {
          return jsonResponse({ ok: false, error: "Room not found." }, 404);
        }
        const room = rows[0];
        if (room.passcode_hash) {
          if (!isValidPasscode(passcode)) {
            return jsonResponse({ ok: false, error: "Enter a 4-digit numeric password." }, 401);
          }
          const expected = String(room.passcode_hash);
          const actual = await hashPasscode(id, passcode);
          if (!constantTimeEqual(actual, expected)) {
            return jsonResponse({ ok: false, error: "Incorrect 4-digit password." }, 401);
          }
        }
        return jsonResponse({ ok: true, id: String(room.id), name: String(room.name) });
      }

      const name = (body.name || "").trim();
      const passcode = (body.passcode || "").trim();
      if (!name) {
        return jsonResponse({ error: "Room name is required." }, 400);
      }
      if (!isValidPasscode(passcode)) {
        return jsonResponse({ error: "Password must be a 4-digit number (0000–9999)." }, 400);
      }

      const existing = await sql`
        SELECT id FROM projects WHERE LOWER(name) = LOWER(${name}) LIMIT 1
      `;
      if (existing.length > 0) {
        return jsonResponse(
          { error: `Room "${name}" already exists. Search for it and enter its 4-digit password.` },
          409,
        );
      }

      const slug = slugifyRoom(name);
      const id = `${slug}-${randomHex(2)}`;
      const passcodeHash = await hashPasscode(id, passcode);

      await sql`
        INSERT INTO projects (id, name, passcode_hash)
        VALUES (${id}, ${name}, ${passcodeHash})
      `;
      return jsonResponse({ id, name, has_passcode: true });
    }

    if (request.method === "DELETE") {
      const url = new URL(request.url);
      const body = await readJson<{ id?: string; passcode?: string }>(request).catch(
        () => ({}) as { id?: string; passcode?: string },
      );
      const id = (url.searchParams.get("id") || body.id || "").trim();
      const passcode = (url.searchParams.get("passcode") || body.passcode || "").trim();
      if (!id) {
        return jsonResponse({ error: "Missing id" }, 400);
      }
      const rows = await sql`
        SELECT id, passcode_hash FROM projects WHERE id = ${id} LIMIT 1
      `;
      if (rows.length === 0) {
        return jsonResponse({ error: "Room not found." }, 404);
      }
      const room = rows[0];
      if (room.passcode_hash) {
        if (!isValidPasscode(passcode)) {
          return jsonResponse({ error: "Enter the room's 4-digit numeric password to delete it." }, 401);
        }
        const actual = await hashPasscode(id, passcode);
        if (!constantTimeEqual(actual, String(room.passcode_hash))) {
          return jsonResponse({ error: "Incorrect 4-digit password." }, 401);
        }
      }
      await sql`DELETE FROM projects WHERE id = ${id}`;
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: "Method not allowed" }, 405);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}
