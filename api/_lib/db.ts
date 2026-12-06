import dns from "node:dns";
import https from "node:https";
import { neon, neonConfig } from "@neondatabase/serverless";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {}

// Fallback DNS resolver (8.8.8.8 / 1.1.1.1) when the OS/ISP DNS fails to resolve *.neon.tech.
const fallbackResolver = new dns.Resolver();
fallbackResolver.setServers(["8.8.8.8", "1.1.1.1"]);

function fallbackLookup(
  hostname: string,
  options: dns.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void,
) {
  const opts = typeof options === "function" ? {} : options || {};
  const callback = typeof options === "function" ? (options as unknown as typeof cb) : cb;
  dns.lookup(hostname, opts, (err, address, family) => {
    if (!err) return callback(null, address, family);
    fallbackResolver.resolve4(hostname, (rErr, addrs) => {
      if (rErr || !addrs?.length) return callback(err);
      if (opts.all) {
        return callback(null, addrs.map((a) => ({ address: a, family: 4 })));
      }
      return callback(null, addrs[0], 4);
    });
  });
}

const neonAgent = new https.Agent({
  lookup: fallbackLookup as unknown as https.AgentOptions["lookup"],
  keepAlive: true,
});

neonConfig.fetchFunction = (url: string | URL, init?: RequestInit) => {
  return new Promise<Response>((resolve, reject) => {
    const target = new URL(url.toString());
    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => { headers[k] = v; });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) headers[k] = v;
      } else {
        Object.assign(headers, init.headers);
      }
    }

    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname + target.search,
        method: init?.method || "GET",
        headers,
        agent: neonAgent,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") resHeaders.set(k, v);
            else if (Array.isArray(v)) resHeaders.set(k, v.join(", "));
          }
          resolve(new Response(buf, { status: res.statusCode || 200, headers: resHeaders }));
        });
      },
    );
    req.on("error", reject);
    if (init?.body) req.write(init.body);
    req.end();
  });
};

let initialized = false;

function getDatabaseUrl(): string | undefined {
  let url =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.NEON_DATABASE_URL;
  if (!url) return undefined;
  url = url.trim();
  if (url.startsWith("psql ")) url = url.slice(5).trim();
  if ((url.startsWith("'") && url.endsWith("'")) || (url.startsWith('"') && url.endsWith('"'))) {
    url = url.slice(1, -1).trim();
  }
  return url || undefined;
}

export function isDbConfigured(): boolean {
  return Boolean(getDatabaseUrl());
}

export function getSql() {
  const url = getDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL environment variable is not set");
  return neon(url);
}

export async function ensureSchema(): Promise<void> {
  if (initialized) return;
  const sql = getSql();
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
