import { neon } from "@neondatabase/serverless";
import type { WorkerEnv } from "./types";

let initialized = false;

function getDatabaseUrl(env: WorkerEnv): string | undefined {
  let url = env.DATABASE_URL || env.POSTGRES_URL || env.NEON_DATABASE_URL;
  if (!url) return undefined;
  url = url.trim();
  if (url.startsWith("psql ")) url = url.slice(5).trim();
  if ((url.startsWith("'") && url.endsWith("'")) || (url.startsWith('"') && url.endsWith('"'))) {
    url = url.slice(1, -1).trim();
  }
  return url || undefined;
}

export function isDbConfigured(env: WorkerEnv): boolean {
  return Boolean(getDatabaseUrl(env));
}

export function getSql(env: WorkerEnv) {
  const url = getDatabaseUrl(env);
  if (!url) throw new Error("DATABASE_URL environment variable is not set");
  return neon(url);
}

export async function ensureSchema(env: WorkerEnv): Promise<void> {
  if (initialized) return;
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      passcode_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE projects ADD COLUMN IF NOT EXISTS passcode_hash TEXT`;
  await sql`
    CREATE TABLE IF NOT EXISTS project_files (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      content TEXT,
      binary_base64 TEXT,
      is_dir BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (project_id, path)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS project_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      settings_json TEXT NOT NULL,
      sheet_json TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE project_settings ADD COLUMN IF NOT EXISTS sheet_json TEXT`;
  initialized = true;
}
