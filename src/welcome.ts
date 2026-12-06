// Welcome screen: the typed-LaTeX demo, recent projects, setup check and New Project.
import { invoke } from "@tauri-apps/api/core";
import { unzipSync } from "fflate";
import { formatKeys, getCommand } from "./commands";
import { ICONS } from "./icons";
import { $, appEl, setStatus, welcomeEl } from "./core";
import { promptInput } from "./palette";
import { openProject } from "./project";
import { createWebProject, deleteWebProject, getServerHealth, getTexapiEngine, getTexapiKey, listWebProjects, setTexapiKey, testServerHealth, unlockWebProject, type WebProject } from "./web-backend";

export function showWelcome(show: boolean) {
  welcomeEl.classList.toggle("hidden", !show);
  appEl.classList.toggle("hidden", show);
  if (show) startTypewriter();
  else stopTypewriter();
}

// ---------- welcome: typed LaTeX becomes a page ----------
// Source and page are written together: as each block is typed, its rendered text fills in at the same pace.
// 24 spokes for the Ashoka Chakra centered at (90, 60) with radius 15.
const CHAKRA_SPOKES = Array.from({ length: 24 }, (_, i) => {
  const a = (i * Math.PI) / 12;
  const x2 = (90 + 15 * Math.cos(a)).toFixed(2);
  const y2 = (60 + 15 * Math.sin(a)).toFixed(2);
  return `<line class="flag-draw" pathLength="1" x1="90" y1="60" x2="${x2}" y2="${y2}" stroke="#000080" stroke-width="0.9"/>`;
}).join("");

export const INDIA_FLAG = `<svg viewBox="0 0 180 120" fill="none">
  <defs>
    <clipPath id="flag-reveal">
      <rect class="flag-clip" x="0" y="0" width="0" height="120"/>
    </clipPath>
  </defs>
  <g clip-path="url(#flag-reveal)">
    <rect x="0.5" y="0.5" width="179" height="119" rx="2" fill="#FFFFFF" stroke="#d0ccc4"/>
    <rect x="1" y="1" width="178" height="39.3" fill="#FF9933"/>
    <rect x="1" y="79.7" width="178" height="39.3" fill="#138808"/>
  </g>
  <circle class="flag-draw" pathLength="1" cx="90" cy="60" r="15.5" stroke="#000080" stroke-width="1.6"/>
  <circle class="flag-hub" cx="90" cy="60" r="2.2" fill="#000080"/>
  ${CHAKRA_SPOKES}
</svg>`;

export const WELCOME_DOC: { src: string; html?: string }[] = [
  {
    src: `\\documentclass{article}
\\usepackage{amsmath}`,
  },
  {
    src: `\\title{LatexHired: Serverless LaTeX\\\\
  in the Browser}
\\author{You}

\\begin{document}
\\maketitle`,
    html: `<figure>${INDIA_FLAG}</figure><h1>LatexHired: Serverless LaTeX<br>in the Browser</h1><p class="paper-author">You</p>`,
  },
  {
    src: `\\begin{abstract}
LatexHired is a serverless web workspace
for LaTeX. Create PIN-protected rooms
backed by Neon Postgres, write with live
syntax checks, and compile via Texapi.
\\end{abstract}`,
    html: `<div class="paper-abstract"><strong>Abstract</strong><p>LatexHired is a serverless web workspace for LaTeX. Create PIN-protected rooms backed by Neon Postgres, write with live syntax checks, and compile via Texapi.</p></div>`,
  },
  {
    src: `\\section{Write \\& Check}
Live LaTeX syntax highlighting and error
checks, inline math preview, and a
per-room Sheet saved to your database.`,
    html: `<h2><span>1</span>Write &amp; Check</h2><p>Live LaTeX syntax highlighting and error checks, inline math preview, and a per-room Sheet saved to your database.</p>`,
  },
  {
    src: `\\section{Stream with DeepSeek}
Switch between \\texttt{deepseek-chat} and
\\texttt{deepseek-reasoner} with live
streaming and temperature control.`,
    html: `<h2><span>2</span>Stream with DeepSeek</h2><p>Switch between <code>deepseek-chat</code> and <code>deepseek-reasoner</code> with live streaming and temperature control.</p>`,
  },
  {
    src: `\\section{Compile}
Press \\texttt{Cmd+Enter}. Texapi builds
your PDF in the cloud and renders it
right beside your source.

\\end{document}`,
    html: `<h2><span>3</span>Compile</h2><p>Press <code>Cmd+Enter</code>. Texapi builds your PDF in the cloud and renders it right beside your source.</p>`,
  },
];

export const TEX_TOKEN = /(%[^\n]*)|(\\[a-zA-Z]+)|(\$[^$\n]*\$?)|(\d+(?:\.\d+)?)/g;
export const TEX_CLASS = ["tw-cmt", "tw-cmd", "tw-math", "tw-num"];

export function escHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function highlightTex(text: string): string {
  let html = "";
  let last = 0;
  for (const m of text.matchAll(TEX_TOKEN)) {
    const cls = TEX_CLASS[m.slice(1).findIndex((g) => g !== undefined)];
    html += escHtml(text.slice(last, m.index)) + `<span class="${cls}">${escHtml(m[0])}</span>`;
    last = m.index! + m[0].length;
  }
  return html + escHtml(text.slice(last));
}

export let twTimer: number | null = null;

// Puts a block's rendered nodes on the page with their text reserved but hidden, and returns
// a setter that shows the first `progress` (0–1) of it. Layout never shifts as words arrive.
export function mountPaperBlock(paper: HTMLElement, html: string | undefined): (progress: number) => void {
  if (!html) return () => {};
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const nodes = [...tpl.content.children];
  const parts: { shown: HTMLElement; pending: HTMLElement; text: string }[] = [];
  for (const node of nodes) {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    for (const textNode of texts) {
      if (!textNode.data.trim()) continue;
      const shown = document.createElement("span");
      const pending = document.createElement("span");
      pending.className = "pending";
      pending.textContent = textNode.data;
      parts.push({ shown, pending, text: textNode.data });
      textNode.replaceWith(shown, pending);
    }
  }
  const curve = nodes.map((n) => n.querySelector<SVGPathElement>(".curve")).find(Boolean);
  const flagClip = nodes.map((n) => n.querySelector<SVGRectElement>(".flag-clip")).find(Boolean);
  const flagDraws = nodes.flatMap((n) => [...n.querySelectorAll<SVGGeometryElement>(".flag-draw")]);
  const flagHub = nodes.map((n) => n.querySelector<SVGCircleElement>(".flag-hub")).find(Boolean);
  const total = parts.reduce((sum, part) => sum + part.text.length, 0);
  paper.append(...nodes);

  return (progress) => {
    let left = Math.round(progress * total);
    for (const part of parts) {
      const take = Math.min(left, part.text.length);
      left -= take;
      part.shown.textContent = part.text.slice(0, take);
      part.pending.textContent = part.text.slice(take);
    }
    if (curve) curve.style.strokeDashoffset = String(1 - progress);
    if (flagClip) {
      const bandP = Math.min(1, progress / 0.65);
      flagClip.setAttribute("width", (180 * bandP).toFixed(1));
    }
    if (flagDraws.length) {
      const drawP = Math.max(0, Math.min(1, (progress - 0.5) / 0.5));
      for (const el of flagDraws) el.style.strokeDashoffset = String(1 - drawP);
    }
    if (flagHub) {
      flagHub.style.opacity = progress >= 0.55 ? "1" : "0";
    }
    if (progress > 0) nodes.forEach((n) => n.classList.add("in"));
  };
}

export function startTypewriter() {
  const el = $("typewriter");
  const paper = $("paper");
  const cursor = '<span class="tw-cursor"></span>';
  stopTypewriter();
  paper.replaceChildren();

  // Plays even under the system's Reduce Motion setting: text appearing in place is not the
  // kind of movement that setting guards against, and this demo is the point of the screen.
  let block = 0;
  let char = 0;
  let typed = "";
  let setProgress = mountPaperBlock(paper, WELCOME_DOC[0].html);

  function tick() {
    const src = WELCOME_DOC[block].src;
    if (char <= src.length) {
      el.innerHTML = highlightTex(typed + src.slice(0, char)) + cursor;
      el.scrollTop = el.scrollHeight;
      setProgress(char / src.length);
      const pause = src[char - 1] === "\n" ? 110 : 14 + Math.random() * 22;
      char++;
      twTimer = window.setTimeout(tick, pause);
      return;
    }
    typed += src + "\n\n";
    block++;
    char = 0;
    if (block < WELCOME_DOC.length) {
      setProgress = mountPaperBlock(paper, WELCOME_DOC[block].html);
      twTimer = window.setTimeout(tick, 320);
    } else {
      el.innerHTML = highlightTex(typed.trimEnd()) + cursor;
      twTimer = null;
    }
  }

  el.innerHTML = "";
  twTimer = window.setTimeout(tick, 400);
}

export function stopTypewriter() {
  if (twTimer !== null) {
    clearTimeout(twTimer);
    twTimer = null;
  }
}

// ---------- recent projects ----------
export const RECENT_KEY = "latexhired.recent";

export function getRecent(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
  } catch { return []; }
}

export function setRecent(list: string[]) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 5))); } catch {}
}

// ---------- room modal (unlock or create with 4-digit numeric password) ----------
let modalCleanup: (() => void) | null = null;

function openRoomModal(opts: {
  mode: "unlock" | "create";
  title: string;
  subtitle: string;
  initialName?: string;
  submitLabel: string;
  onSubmit: (name: string, passcode: string) => Promise<void>;
}) {
  modalCleanup?.();
  const dialog = $<HTMLDialogElement>("room-modal");
  const form = $<HTMLFormElement>("room-modal-form");
  const titleEl = $("room-modal-title");
  const subEl = $("room-modal-sub");
  const nameField = $("room-name-field");
  const nameInput = $<HTMLInputElement>("room-name-input");
  const passInput = $<HTMLInputElement>("room-pass-input");
  const errEl = $("room-modal-error");
  const cancelBtn = $<HTMLButtonElement>("room-modal-cancel");
  const submitBtn = $<HTMLButtonElement>("room-modal-submit");

  titleEl.textContent = opts.title;
  subEl.textContent = opts.subtitle;
  nameField.hidden = opts.mode !== "create";
  nameInput.value = opts.initialName || "";
  passInput.value = "";
  errEl.textContent = "";
  errEl.hidden = true;
  submitBtn.textContent = opts.submitLabel;
  submitBtn.disabled = false;

  const onPassInput = () => {
    passInput.value = passInput.value.replace(/\D/g, "").slice(0, 4);
  };
  const onCancel = () => dialog.close();
  const onFormSubmit = async (e: Event) => {
    e.preventDefault();
    const name = nameInput.value.trim();
    const passcode = passInput.value.trim();
    if (opts.mode === "create" && !name) {
      errEl.textContent = "Please enter a unique room name.";
      errEl.hidden = false;
      nameInput.focus();
      return;
    }
    if (!/^\d{4}$/.test(passcode)) {
      errEl.textContent = "Password must be exactly 4 digits (0–9).";
      errEl.hidden = false;
      passInput.focus();
      return;
    }
    errEl.hidden = true;
    submitBtn.disabled = true;
    try {
      await opts.onSubmit(name, passcode);
      dialog.close();
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      passInput.select();
    } finally {
      submitBtn.disabled = false;
    }
  };

  passInput.addEventListener("input", onPassInput);
  cancelBtn.addEventListener("click", onCancel);
  form.addEventListener("submit", onFormSubmit);
  modalCleanup = () => {
    passInput.removeEventListener("input", onPassInput);
    cancelBtn.removeEventListener("click", onCancel);
    form.removeEventListener("submit", onFormSubmit);
  };

  dialog.showModal();
  if (opts.mode === "create" && !nameInput.value) nameInput.focus();
  else passInput.focus();
}

export async function promptUnlockRoom(id: string, name: string, hasPasscode = true) {
  if (!hasPasscode) {
    await openProject(id, name);
    return;
  }
  openRoomModal({
    mode: "unlock",
    title: `Open "${name}"`,
    subtitle: "Enter the room's 4-digit numeric password.",
    submitLabel: "Open room",
    onSubmit: async (_n, passcode) => {
      const unlocked = await unlockWebProject(id, passcode);
      await openProject(unlocked.id, unlocked.name);
    },
  });
}

export async function promptDeleteRoom(id: string, name: string, hasPasscode = true, query = "") {
  if (!hasPasscode) {
    if (!window.confirm(`Delete room "${name}"?`)) return;
    await deleteWebProject(id);
    setRecent(getRecent().filter((p) => p !== id));
    void renderRecent(query);
    setStatus(`Deleted "${name}"`, "ok");
    return;
  }
  openRoomModal({
    mode: "unlock",
    title: `Delete "${name}"`,
    subtitle: "Enter the room's 4-digit numeric password to permanently delete it.",
    submitLabel: "Delete room",
    onSubmit: async (_n, passcode) => {
      await deleteWebProject(id, passcode);
      setRecent(getRecent().filter((p) => p !== id));
      void renderRecent(query);
      setStatus(`Deleted "${name}"`, "ok");
    },
  });
}

export function promptCreateRoom(initialName = "", onCreated?: (proj: WebProject) => Promise<void>) {
  openRoomModal({
    mode: "create",
    title: "Create a new room",
    subtitle: "Choose a unique room name and a 4-digit numeric password.",
    initialName,
    submitLabel: "Create room",
    onSubmit: async (name, passcode) => {
      const proj = await createWebProject(name, passcode);
      if (onCreated) {
        await onCreated(proj);
      } else {
        await openProject(proj.id, proj.name);
      }
    },
  });
}

export async function renderRecent(query = "") {
  const q = query.trim();
  const projects = await listWebProjects(q).catch(() => []);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const recentIds = getRecent();
  const ordered = q
    ? projects.slice(0, 5)
    : [
        ...recentIds.map((id) => byId.get(id)).filter((p): p is WebProject => Boolean(p)),
        ...projects.filter((p) => !recentIds.includes(p.id)),
      ].slice(0, 5);

  const list = $("recent-list");
  list.replaceChildren();

  for (const proj of ordered) {
    const openBtn = document.createElement("button");
    openBtn.className = "recent-open";
    openBtn.title = proj.id;
    openBtn.innerHTML = ICONS.folder;
    const nameEl = document.createElement("span");
    nameEl.className = "recent-name";
    nameEl.textContent = proj.name;
    const pathEl = document.createElement("span");
    pathEl.className = "recent-path";
    pathEl.textContent = proj.has_passcode === false ? proj.id : "4-digit PIN";
    openBtn.append(nameEl, pathEl);
    openBtn.onclick = () => void promptUnlockRoom(proj.id, proj.name, proj.has_passcode !== false);

    const remove = document.createElement("button");
    remove.className = "icon-btn";
    remove.innerHTML = ICONS.close;
    remove.title = "Delete room";
    remove.setAttribute("aria-label", `Delete ${proj.name}`);
    remove.onclick = () => {
      void promptDeleteRoom(proj.id, proj.name, proj.has_passcode !== false, q);
    };

    const li = document.createElement("li");
    li.append(openBtn, remove);
    list.appendChild(li);
  }

  const exactMatch = q && projects.some((p) => p.name.toLowerCase() === q.toLowerCase());
  if (q && !exactMatch) {
    const createBtn = document.createElement("button");
    createBtn.className = "recent-open";
    createBtn.innerHTML = ICONS.folder;
    const nameEl = document.createElement("span");
    nameEl.className = "recent-name";
    nameEl.textContent = `Create room "${q}"`;
    const pathEl = document.createElement("span");
    pathEl.className = "recent-path";
    pathEl.textContent = "New room with 4-digit password";
    createBtn.append(nameEl, pathEl);
    createBtn.onclick = () => promptCreateRoom(q);
    const li = document.createElement("li");
    li.append(createBtn);
    list.appendChild(li);
  }
}

let roomSearchTimer: number | null = null;
document.getElementById("room-search")?.addEventListener("input", (e) => {
  const val = (e.target as HTMLInputElement).value;
  if (roomSearchTimer) clearTimeout(roomSearchTimer);
  roomSearchTimer = window.setTimeout(() => {
    void renderRecent(val);
  }, 180);
});

// ---------- welcome: setup check, shortcuts, new project ----------
export interface Tools { tex: string | null; python: string | null; }

export function setupRow(ok: boolean, name: string, detail: string): HTMLElement {
  const li = document.createElement("li");
  li.className = ok ? "ok" : "missing";
  const icon = document.createElement("span");
  icon.className = "row-icon";
  icon.innerHTML = ok ? ICONS.check : ICONS.warn;
  const title = document.createElement("span");
  title.className = "setup-name";
  title.textContent = name;
  const sub = document.createElement("span");
  sub.className = "setup-detail";
  sub.textContent = detail;
  li.append(icon, title, sub);
  return li;
}

// No Texapi key configured: prompt to enter one in the browser.
function texapiSetupRow(): HTMLElement {
  const li = setupRow(false, "Texapi API key", "Set TEXAPI_KEY on the server or enter your Texapi.ovh key to compile PDFs.");
  const button = document.createElement("button");
  button.className = "btn btn-outline setup-install";
  button.textContent = "Set API Key";
  button.onclick = () => installLatex();
  li.appendChild(button);
  return li;
}

/** Prompt for a Texapi API key and store it in localStorage. */
export async function installLatex() {
  promptInput({
    placeholder: "Texapi API key (from texapi.ovh)",
    hint: "Stored locally in your browser and sent to /api/compile",
    submit: async (key) => {
      setTexapiKey(key);
      setStatus(key.trim() ? "Texapi API key saved." : "Texapi API key cleared.", "ok");
      await renderSetup();
    },
  });
}

// Says up front whether Texapi compilation, DeepSeek AI, and Neon DB are active.
export async function renderSetup() {
  const list = $("setup-list");
  const health = await getServerHealth();
  const hasKey = health.texapiConfigured || Boolean(getTexapiKey());
  const texRow = hasKey
    ? setupRow(true, "Texapi Compiler", `Ready (${getTexapiEngine()})`)
    : texapiSetupRow();
  const dsRow = health.deepseekConfigured
    ? setupRow(true, "DeepSeek AI", "Ready (API key configured)")
    : setupRow(false, "DeepSeek AI", "Set DEEPSEEK_API_KEY in .env (or Vercel env vars).");
  const dbRow = health.db
    ? setupRow(true, "Database", "Neon Postgres connected")
    : setupRow(false, "Database not configured", "Set DATABASE_URL in .env (or Vercel env vars) to connect Neon Postgres.");
  list.replaceChildren(texRow, dsRow, dbRow);
}

let testingEnv = false;

async function runEnvironmentTest() {
  if (testingEnv) return;
  testingEnv = true;
  const btn = document.getElementById("welcome-test-env") as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Testing…";
  }
  setStatus("Testing Neon database, Texapi API, and DeepSeek AI…", "busy");
  try {
    const res = await testServerHealth();
    const list = $("setup-list");
    const texRow = res.texapiOk
      ? setupRow(true, "Texapi Compiler", `Working (${getTexapiEngine()})`)
      : setupRow(false, "Texapi Compiler", res.texapiError || "Connection failed");
    const dsRow = res.deepseekOk
      ? setupRow(true, "DeepSeek AI", "Working")
      : setupRow(false, "DeepSeek AI", res.deepseekError || "Connection failed");
    const dbRow = res.dbConnected
      ? setupRow(true, "Database", "Neon Postgres working")
      : setupRow(false, "Database", res.dbError || "Connection failed");
    list.replaceChildren(texRow, dsRow, dbRow);

    if (res.ok) {
      setStatus("Everything is working: Neon Postgres, Texapi API & DeepSeek AI connected!", "ok");
    } else {
      setStatus("Environment test found an issue — check the details under Environment.", "err");
    }
  } catch (e) {
    setStatus(`Environment test failed: ${e}`, "err");
  } finally {
    testingEnv = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Test";
    }
  }
}

document.getElementById("welcome-test-env")?.addEventListener("click", () => {
  void runEnvironmentTest();
});

/** Bring in a project from an Overleaf/LaTeX .zip archive. */
export function importProject() {
  importZip();
}

// Shown on the welcome screen when that's where the import started, and in the status line.
function importFailed(e: unknown) {
  const errEl = $("welcome-error");
  errEl.textContent = `Couldn't import the project: ${e}`;
  errEl.hidden = false;
  setStatus(String(e), "err");
}

async function importZip() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zip,application/zip";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    setStatus("Unpacking the project…", "busy");
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const entries = unzipSync(buf);
      const projName = file.name.replace(/\.zip$/i, "") || "Imported Room";
      setStatus("");
      promptCreateRoom(projName, async (proj) => {
        setStatus("Uploading project files…", "busy");
        // Strip common single top-level directory if present
        const keys = Object.keys(entries).filter((k) => !k.endsWith("/") && !k.startsWith("__MACOSX/"));
        const firstSegs = new Set(keys.map((k) => k.split("/")[0]));
        const stripPrefix = firstSegs.size === 1 && keys.every((k) => k.includes("/")) ? `${Array.from(firstSegs)[0]}/` : "";

        for (const key of keys) {
          const rel = stripPrefix && key.startsWith(stripPrefix) ? key.slice(stripPrefix.length) : key;
          if (!rel) continue;
          const data = entries[key];
          const isText = /\.(tex|bib|sty|cls|md|txt|csv|tsv|json|yml|yaml|py|r|svg|xml|html|css|js|ts)$/i.test(rel);
          if (isText) {
            await invoke("write_file", { root: proj.id, rel, content: new TextDecoder().decode(data) });
          } else {
            await invoke("write_binary", { root: proj.id, rel, bytes: Array.from(data) });
          }
        }
        setStatus("");
        await openProject(proj.id, proj.name);
      });
    } catch (e) {
      importFailed(e);
    }
  };
  input.click();
}

export function renderShortcuts() {
  const list = $("shortcut-list");
  for (const id of ["build.compile", "view.palette", "view.quickOpen", "edit.findInProject"]) {
    const command = getCommand(id);
    if (!command?.keys) continue;
    const li = document.createElement("li");
    const icon = document.createElement("span");
    icon.className = "row-icon";
    icon.innerHTML = command.icon ?? "";
    const keys = document.createElement("span");
    keys.className = "shortcut-keys";
    keys.textContent = formatKeys(command.keys);
    li.append(icon, command.title.replace("…", ""), keys);
    list.appendChild(li);
  }
}

export async function newProject() {
  promptCreateRoom();
}
