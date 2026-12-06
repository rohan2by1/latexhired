// Web backend adapter: routes all file/project operations to Neon Postgres (/api/*)
// and LaTeX compilation to Texapi (/api/compile).

export interface ServerHealth {
  ok: boolean;
  db: boolean;
  texapiConfigured: boolean;
  deepseekConfigured: boolean;
}

export interface ServerHealthTestResult extends ServerHealth {
  dbConnected: boolean;
  dbError: string | null;
  texapiOk: boolean;
  texapiError: string | null;
  deepseekOk: boolean;
  deepseekError: string | null;
}

export async function testServerHealth(): Promise<ServerHealthTestResult> {
  const key = getTexapiKey();
  const r = await fetch("/api/health?test=1", {
    cache: "no-store",
    headers: key ? { "x-texapi-key": key } : undefined,
  });
  if (!r.ok) {
    throw new Error(`Health check failed (HTTP ${r.status})`);
  }
  return (await r.json()) as ServerHealthTestResult;
}

export interface WebProject {
  id: string;
  name: string;
  has_passcode?: boolean;
  updated_at?: string;
}

const TEXAPI_KEY_STORAGE = "latexhired.texapiKey";
const TEXAPI_ENGINE_STORAGE = "latexhired.texapiEngine";

// In-memory preview PDF store: `${projectId}::${rel}` -> Uint8Array
const previewCache = new Map<string, Uint8Array>();

export async function getServerHealth(): Promise<ServerHealth> {
  try {
    const r = await fetch("/api/health", { cache: "no-store" });
    if (!r.ok) return { ok: false, db: false, texapiConfigured: false, deepseekConfigured: false };
    return (await r.json()) as ServerHealth;
  } catch {
    return { ok: false, db: false, texapiConfigured: false, deepseekConfigured: false };
  }
}

export function getTexapiKey(): string {
  return localStorage.getItem(TEXAPI_KEY_STORAGE) || "";
}

export function setTexapiKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) localStorage.setItem(TEXAPI_KEY_STORAGE, trimmed);
  else localStorage.removeItem(TEXAPI_KEY_STORAGE);
}

export function getTexapiEngine(): "pdflatex" | "xelatex" | "lualatex" {
  const val = localStorage.getItem(TEXAPI_ENGINE_STORAGE);
  if (val === "xelatex" || val === "lualatex") return val;
  return "pdflatex";
}

export function setTexapiEngine(engine: "pdflatex" | "xelatex" | "lualatex"): void {
  localStorage.setItem(TEXAPI_ENGINE_STORAGE, engine);
}

export function triggerBrowserDownload(filename: string, data: Uint8Array | string, mime = "application/octet-stream"): void {
  const blobPart: BlobPart = typeof data === "string" ? data : new Uint8Array(data);
  const blob = new Blob([blobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function normRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------- Neon Postgres Project Management ----------

export async function listWebProjects(query = ""): Promise<WebProject[]> {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  const res = await fetch(`/api/projects${qs}`, { cache: "no-store" });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {}
    throw new Error(msg);
  }
  const data = (await res.json()) as { projects: WebProject[] };
  return data.projects || [];
}

export async function createWebProject(name: string, passcode: string): Promise<WebProject> {
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "create", name: name.trim(), passcode: passcode.trim() }),
  });
  const data = (await res.json().catch(() => ({}))) as WebProject & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function unlockWebProject(id: string, passcode: string): Promise<{ ok: boolean; id: string; name: string }> {
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "unlock", id, passcode: passcode.trim() }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; name?: string; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Incorrect 4-digit password.");
  }
  return { ok: true, id: data.id || id, name: data.name || id };
}

export async function deleteWebProject(id: string, passcode = ""): Promise<void> {
  const res = await fetch(`/api/projects?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, passcode: passcode.trim() }),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {}
    throw new Error(msg);
  }
}

// ---------- Remote /api/files helper ----------

async function callApiFiles<T>(payload: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {}
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

// ---------- Command Dispatcher ----------

export async function webInvoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown> | Uint8Array | ArrayBuffer,
  options?: { headers?: Record<string, string> },
): Promise<T> {
  if (cmd === "write_binary" && (args instanceof Uint8Array || args instanceof ArrayBuffer)) {
    const headers = options?.headers || {};
    const root = decodeURIComponent(headers["x-root"] || "");
    const rel = decodeURIComponent(headers["x-rel"] || "");
    const bytes = args instanceof Uint8Array ? Array.from(args) : Array.from(new Uint8Array(args));
    return webInvoke<T>("write_binary", { root, rel, bytes });
  }

  const a = (args && !(args instanceof Uint8Array) && !(args instanceof ArrayBuffer) ? args : {}) as Record<string, unknown>;
  const root = String(a.root || "");

  switch (cmd) {
    case "list_files":
      return callApiFiles<T>({ action: "list_files", projectId: root });

    case "list_dirs":
      return callApiFiles<T>({ action: "list_dirs", projectId: root });

    case "read_file":
      return callApiFiles<T>({ action: "read_file", projectId: root, rel: normRel(String(a.rel || "")) });

    case "write_file":
      return callApiFiles<T>({ action: "write_file", projectId: root, rel: normRel(String(a.rel || "")), content: String(a.content ?? "") });

    case "read_binary": {
      const rel = normRel(String(a.rel || ""));
      if (rel.startsWith("__preview__/")) {
        const cached = previewCache.get(`${root}::${rel}`);
        if (!cached) throw new Error(`Preview PDF not found: ${rel}`);
        return Array.from(cached) as unknown as T;
      }
      return callApiFiles<T>({ action: "read_binary", projectId: root, rel });
    }

    case "write_binary": {
      const rel = normRel(String(a.rel || ""));
      const rawBytes = a.bytes as number[] | Uint8Array;
      const bytes = rawBytes instanceof Uint8Array ? Array.from(rawBytes) : Array.from(rawBytes || []);
      return callApiFiles<T>({ action: "write_binary", projectId: root, rel, bytes });
    }

    case "create_dir":
      return callApiFiles<T>({ action: "create_dir", projectId: root, rel: normRel(String(a.rel || "")) });

    case "rename_path":
      return callApiFiles<T>({
        action: "rename_path",
        projectId: root,
        from: normRel(String(a.from || "")),
        to: normRel(String(a.to || "")),
      });

    case "delete_path":
      return callApiFiles<T>({ action: "delete_path", projectId: root, rel: normRel(String(a.rel || "")) });

    case "file_sizes":
      return callApiFiles<T>({ action: "file_sizes", projectId: root });

    case "search_project":
      return callApiFiles<T>({ action: "search_project", projectId: root, query: String(a.query || "") });

    case "read_settings":
      return callApiFiles<T>({ action: "read_settings", projectId: root });

    case "write_settings":
      return callApiFiles<T>({ action: "write_settings", projectId: root, content: String(a.content ?? a.json ?? "{}") });

    case "read_sheet":
      return callApiFiles<T>({ action: "read_sheet", projectId: root });

    case "write_sheet":
      return callApiFiles<T>({ action: "write_sheet", projectId: root, content: String(a.content ?? "") });

    case "check_tools": {
      const h = await getServerHealth();
      const hasKey = h.texapiConfigured || Boolean(getTexapiKey());
      return {
        tex: hasKey ? `Texapi (${getTexapiEngine()})` : null,
        python: null,
      } as unknown as T;
    }

    case "compile": {
      const main = normRel(String(a.main || "main.tex"));
      const engine = (a.engine as "pdflatex" | "xelatex" | "lualatex") || getTexapiEngine();
      const apiKey = getTexapiKey();

      const resp = await fetch("/api/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: root,
          main,
          engine,
          apiKey: apiKey || undefined,
        }),
      });

      const data = (await resp.json()) as {
        ok: boolean;
        pdfBase64: string | null;
        engine: string;
        log: string;
      };

      if (data.ok && data.pdfBase64) {
        const pdfName = (main.split("/").pop() || "paper").replace(/\.[^.]+$/, "") + ".pdf";
        const pdfRel = `__preview__/${pdfName}`;
        previewCache.set(`${root}::${pdfRel}`, base64ToBytes(data.pdfBase64));
        return {
          ok: true,
          pdf: pdfRel,
          engine: data.engine,
          log: data.log,
        } as unknown as T;
      }

      return {
        ok: false,
        pdf: null,
        engine: data.engine || engine,
        log: data.log || "Compilation failed.",
      } as unknown as T;
    }

    case "copy_out": {
      const rel = normRel(String(a.rel || ""));
      const dest = String(a.dest || rel.split("/").pop() || "paper.pdf");
      const bytes = await webInvoke<number[]>("read_binary", { root, rel });
      triggerBrowserDownload(dest.split("/").pop() || "paper.pdf", new Uint8Array(bytes), "application/pdf");
      return undefined as unknown as T;
    }

    case "save_text": {
      const name = String(a.dest || a.path || "export.txt").split("/").pop() || "export.txt";
      const content = String(a.content ?? "");
      triggerBrowserDownload(name, content, "text/plain;charset=utf-8");
      return undefined as unknown as T;
    }

    case "unwatch_project":
    case "spell_learn":
    case "pty_write":
    case "pty_resize":
    case "pty_kill":
    case "kernel_start":
    case "kernel_stop":
    case "generate_style":
      return undefined as unknown as T;

    case "git_overview":
      return { isRepo: false, branch: "", dirty: 0 } as unknown as T;
    case "git_branch":
      return "" as unknown as T;
    case "git_status":
      return [] as unknown as T;
    case "git_identity":
      return { name: "", email: "" } as unknown as T;
    case "spell_available":
      return false as unknown as T;
    case "spell_check":
    case "spell_suggest":
    case "history_list":
      return [] as unknown as T;
    case "synctex_view":
    case "synctex_edit":
      return null as unknown as T;
    case "pty_start":
      throw new Error("Integrated terminal is not available in the serverless web app.");

    default:
      throw new Error(`Command "${cmd}" is not supported in the web app.`);
  }
}
