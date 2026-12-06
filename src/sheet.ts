// Google Sheets-like spreadsheet view: resizable columns, cell dropdowns, formulas, and CSV export.
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { $, baseName, root, setStatus } from "./core";
import { openContextMenu } from "./menubar";
import { promptInput } from "./palette";

const DEFAULT_ROWS = 25;
const DEFAULT_COLS = 12;
const DEFAULT_COL_W = 110;
const MIN_COL_W = 56;
const MAX_COL_W = 600;
const storageKey = () => `latexhired.sheet:${root || "__default__"}`;

interface SheetData {
  rows: string[][];
  colWidths?: number[];
  dropdowns?: Record<string, string[]>;
}

let data: SheetData = { rows: emptyGrid(DEFAULT_ROWS, DEFAULT_COLS), colWidths: [], dropdowns: {} };
let selRow = 0;
let selCol = 0;

function emptyGrid(r: number, c: number): string[][] {
  return Array.from({ length: r }, () => Array.from({ length: c }, () => ""));
}

function colName(idx: number): string {
  let n = idx;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function parseRef(ref: string): [number, number] | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = parseInt(m[2], 10) - 1;
  if (row < 0 || col - 1 < 0) return null;
  return [row, col - 1];
}

function rangeValues(a: string, b: string, seen: Set<string>): number[] {
  const start = parseRef(a);
  const end = parseRef(b);
  if (!start || !end) return [];
  const r1 = Math.min(start[0], end[0]);
  const r2 = Math.max(start[0], end[0]);
  const c1 = Math.min(start[1], end[1]);
  const c2 = Math.max(start[1], end[1]);
  const vals: number[] = [];
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const v = Number(evalCell(r, c, seen));
      if (Number.isFinite(v) && String(data.rows[r]?.[c] ?? "").trim() !== "") vals.push(v);
    }
  }
  return vals;
}

function evalCell(r: number, c: number, seen = new Set<string>()): string {
  const raw = data.rows[r]?.[c] ?? "";
  if (!raw.startsWith("=")) return raw;
  const key = `${r},${c}`;
  if (seen.has(key)) return "#CYCLE!";
  seen.add(key);
  let expr = raw.slice(1).trim();
  try {
    expr = expr.replace(/\b(SUM|AVERAGE|AVG|MIN|MAX|COUNT)\s*\(\s*([A-Z]+\d+)\s*:\s*([A-Z]+\d+)\s*\)/gi, (_m, fn, a, b) => {
      const vals = rangeValues(a, b, seen);
      const name = String(fn).toUpperCase();
      if (name === "COUNT") return String(vals.length);
      if (!vals.length) return "0";
      if (name === "SUM") return String(vals.reduce((s, v) => s + v, 0));
      if (name === "AVERAGE" || name === "AVG") return String(vals.reduce((s, v) => s + v, 0) / vals.length);
      if (name === "MIN") return String(Math.min(...vals));
      if (name === "MAX") return String(Math.max(...vals));
      return "0";
    });
    expr = expr.replace(/\b([A-Z]+\d+)\b/gi, (m) => {
      const p = parseRef(m);
      if (!p) return "0";
      const val = evalCell(p[0], p[1], seen);
      const num = Number(val);
      return val.trim() !== "" && Number.isFinite(num) ? String(num) : "0";
    });
    if (!/^[\d+\-*/().\s]+$/.test(expr)) return "#ERR";
    const result = Function(`"use strict"; return (${expr});`)();
    if (typeof result === "number" && Number.isFinite(result)) {
      return Number.isInteger(result) ? String(result) : String(Number(result.toFixed(4)));
    }
    return "#ERR";
  } catch {
    return "#ERR";
  }
}

let sheetSaveTimer: number | null = null;
let loadedRoom: string | null = null;

function parseSheetJson(raw: string): SheetData | null {
  try {
    const parsed = JSON.parse(raw) as SheetData;
    if (Array.isArray(parsed?.rows) && parsed.rows.length > 0) {
      return {
        rows: parsed.rows,
        colWidths: Array.isArray(parsed.colWidths) ? parsed.colWidths : [],
        dropdowns: parsed.dropdowns && typeof parsed.dropdowns === "object" ? parsed.dropdowns : {},
      };
    }
  } catch {}
  return null;
}

function loadSheet() {
  try {
    const raw = localStorage.getItem(storageKey());
    if (raw) {
      const parsed = parseSheetJson(raw);
      if (parsed) {
        data = parsed;
        return;
      }
    }
  } catch {}
  data = { rows: emptyGrid(DEFAULT_ROWS, DEFAULT_COLS), colWidths: [], dropdowns: {} };
}

export async function syncSheetFromServer() {
  const room = root;
  if (!room) return;
  loadedRoom = room;
  try {
    const raw = await invoke<string>("read_sheet", { root: room });
    if (root !== room) return;
    if (raw) {
      const parsed = parseSheetJson(raw);
      if (parsed) {
        data = parsed;
        try { localStorage.setItem(storageKey(), raw); } catch {}
        if (isSheetOpen()) renderSheet(false);
        return;
      }
    }
  } catch {}
  loadSheet();
  if (isSheetOpen()) renderSheet(false);
}

export async function flushSheetSave() {
  if (sheetSaveTimer !== null) {
    clearTimeout(sheetSaveTimer);
    sheetSaveTimer = null;
  }
  if (!root) return;
  try {
    await invoke("write_sheet", { root, content: JSON.stringify(data) });
  } catch {}
}

function saveSheet() {
  const json = JSON.stringify(data);
  try {
    localStorage.setItem(storageKey(), json);
  } catch {}
  const room = root;
  if (!room) return;
  if (sheetSaveTimer !== null) clearTimeout(sheetSaveTimer);
  sheetSaveTimer = window.setTimeout(() => {
    sheetSaveTimer = null;
    void invoke("write_sheet", { root: room, content: json }).catch((e) => {
      setStatus(`Failed to save sheet: ${e}`, "err");
    });
  }, 150);
}

window.addEventListener("beforeunload", () => {
  if (sheetSaveTimer !== null && root) {
    clearTimeout(sheetSaveTimer);
    sheetSaveTimer = null;
    void fetch("/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "write_sheet", projectId: root, content: JSON.stringify(data) }),
      keepalive: true,
    });
  }
});

function colWidth(c: number): number {
  const w = data.colWidths?.[c];
  return typeof w === "number" && w >= MIN_COL_W ? w : DEFAULT_COL_W;
}

function cellOptions(r: number, c: number): string[] | null {
  const map = data.dropdowns ?? {};
  return map[`${r},${c}`] ?? map[`col:${c}`] ?? null;
}

function configureDropdown(key: string, label: string) {
  const existing = (data.dropdowns?.[key] ?? []).join(", ");
  promptInput({
    placeholder: `Dropdown options for ${label}`,
    hint: "Comma-separated options (e.g. Todo, In Progress, Done). Leave empty to remove.",
    value: existing,
    validate: () => null,
    submit: (val) => {
      data.dropdowns ??= {};
      const opts = val.split(",").map((s) => s.trim()).filter(Boolean);
      if (opts.length) data.dropdowns[key] = opts;
      else delete data.dropdowns[key];
      saveSheet();
      renderSheet();
    },
  });
}

function nonEmptyBounds() {
  let maxR = 0;
  let maxC = 0;
  let any = false;
  for (let r = 0; r < data.rows.length; r++) {
    for (let c = 0; c < data.rows[r].length; c++) {
      if ((data.rows[r][c] ?? "").trim() !== "") {
        any = true;
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      }
    }
  }
  return any ? { rows: maxR + 1, cols: maxC + 1 } : null;
}

async function exportCsv() {
  const bounds = nonEmptyBounds();
  if (!bounds) {
    setStatus("Sheet is empty", "err");
    return;
  }
  const csv = Array.from({ length: bounds.rows }, (_v, r) =>
    Array.from({ length: bounds.cols }, (_w, c) => {
      const val = evalCell(r, c);
      return /[",\n]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;
    }).join(","),
  ).join("\n");

  const dest = await save({
    title: "Export Sheet as CSV",
    defaultPath: `${baseName(root || "sheet")}.csv`,
    filters: [{ name: "CSV", extensions: ["csv"] }],
  });
  if (!dest) return;
  try {
    await invoke("save_text", { path: dest, content: csv });
    setStatus(`Saved ${baseName(dest)}`, "ok");
  } catch (e) {
    setStatus(String(e), "err");
  }
}

function confirmClear(titleText: string, messageText: string, okText = "Clear"): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "app-confirm";

    const head = document.createElement("h3");
    head.className = "app-confirm-title";
    head.textContent = titleText;

    const msg = document.createElement("p");
    msg.className = "app-confirm-msg";
    msg.textContent = messageText;

    const actions = document.createElement("div");
    actions.className = "app-confirm-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn";
    cancelBtn.textContent = "Cancel";

    const okBtn = document.createElement("button");
    okBtn.className = "btn btn-danger";
    okBtn.textContent = okText;

    let done = false;
    const finish = (result: boolean) => {
      if (done) return;
      done = true;
      dlg.close();
      dlg.remove();
      resolve(result);
    };

    cancelBtn.onclick = () => finish(false);
    okBtn.onclick = () => finish(true);
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(false);
    });
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) finish(false);
    });

    actions.append(okBtn, cancelBtn);
    dlg.append(head, msg, actions);
    document.body.appendChild(dlg);
    dlg.showModal();
    cancelBtn.focus();
  });
}

export const isSheetOpen = () => !$("sheet-view").hidden;

export function closeSheet() {
  $("sheet-view").hidden = true;
  $("layout").classList.remove("sheet-open");
  const tab = document.getElementById("tab-sheet");
  if (tab) tab.setAttribute("aria-selected", "false");
}

export function openSheet() {
  renderSheet();
  $("sheet-view").hidden = false;
  $("layout").classList.add("sheet-open");
  const tab = document.getElementById("tab-sheet");
  if (tab) tab.setAttribute("aria-selected", "true");
}

export function toggleSheet() {
  if (isSheetOpen()) closeSheet();
  else openSheet();
}

export function renderSheet(shouldSync = true) {
  loadSheet();
  if (shouldSync && root && loadedRoom !== root) {
    void syncSheetFromServer();
  }
  const panel = $("sheet-view");
  const cols = data.rows[0]?.length ?? DEFAULT_COLS;

  const toolbar = document.createElement("div");
  toolbar.className = "sheet-toolbar";
  const title = document.createElement("span");
  title.className = "sheet-title";
  title.textContent = "Sheet";
  const spacer = document.createElement("span");
  spacer.className = "tb-spacer";
  const btn = (label: string, titleText: string, onClick: () => void, primary = false) => {
    const b = document.createElement("button");
    b.className = primary ? "btn btn-primary" : "btn";
    b.textContent = label;
    b.title = titleText;
    b.onclick = onClick;
    return b;
  };
  toolbar.append(
    title,
    btn("+ Row", "Add row", () => {
      data.rows.push(Array.from({ length: data.rows[0].length }, () => ""));
      saveSheet();
      renderSheet();
    }),
    btn("+ Col", "Add column", () => {
      for (const r of data.rows) r.push("");
      saveSheet();
      renderSheet();
    }),
    btn("Dropdown", "Set dropdown menu options for the selected cell", () => {
      configureDropdown(`${selRow},${selCol}`, `${colName(selCol)}${selRow + 1}`);
    }),
    btn("Export CSV", "Export as CSV", () => { void exportCsv(); }),
    btn("Clear", "Clear sheet", async () => {
      const ok = await confirmClear(
        "Clear Sheet?",
        "This will erase all cells, column widths, and dropdown options in this sheet.",
        "Clear Sheet",
      );
      if (!ok) return;
      data = { rows: emptyGrid(DEFAULT_ROWS, DEFAULT_COLS), colWidths: [], dropdowns: {} };
      selRow = 0;
      selCol = 0;
      saveSheet();
      renderSheet();
    }),
    spacer,
    btn("Close", "Close sheet", () => closeSheet()),
  );

  const formulaBar = document.createElement("div");
  formulaBar.className = "sheet-formula";
  const cellBadge = document.createElement("span");
  cellBadge.className = "sheet-cell-ref";
  const fx = document.createElement("input");
  fx.type = "text";
  fx.className = "sheet-fx";
  fx.placeholder = "Value or formula (=SUM(A1:A5))";
  fx.spellcheck = false;
  fx.autocomplete = "off";
  formulaBar.append(cellBadge, fx);

  const wrap = document.createElement("div");
  wrap.className = "sheet-wrap";
  const table = document.createElement("table");
  table.className = "sheet-grid";

  const colgroup = document.createElement("colgroup");
  const cornerCol = document.createElement("col");
  cornerCol.style.width = "36px";
  colgroup.appendChild(cornerCol);
  const colEls: HTMLTableColElement[] = [];
  for (let c = 0; c < cols; c++) {
    const colEl = document.createElement("col");
    colEl.style.width = `${colWidth(c)}px`;
    colgroup.appendChild(colEl);
    colEls.push(colEl);
  }
  table.appendChild(colgroup);

  const thead = document.createElement("thead");
  const hrow = document.createElement("tr");
  const corner = document.createElement("th");
  corner.className = "sheet-corner";
  hrow.appendChild(corner);

  for (let c = 0; c < cols; c++) {
    const th = document.createElement("th");
    const label = document.createElement("span");
    label.textContent = colName(c);
    const handle = document.createElement("span");
    handle.className = "sheet-col-resize";
    handle.title = "Drag to resize column";
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = colWidth(c);
      handle.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        const w = Math.max(MIN_COL_W, Math.min(MAX_COL_W, startW + (ev.clientX - startX)));
        colEls[c].style.width = `${w}px`;
        data.colWidths ??= [];
        data.colWidths[c] = w;
      };
      const onUp = () => {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        saveSheet();
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
    });
    th.oncontextmenu = (e) => {
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY, [
        { title: `Set Column ${colName(c)} Dropdown…`, run: () => configureDropdown(`col:${c}`, `Column ${colName(c)}`) },
        ...(data.dropdowns?.[`col:${c}`]
          ? [{
              title: `Clear Column ${colName(c)} Dropdown`,
              run: () => {
                delete data.dropdowns![`col:${c}`];
                saveSheet();
                renderSheet();
              },
            }]
          : []),
      ]);
    };
    th.append(label, handle);
    hrow.appendChild(th);
  }
  thead.appendChild(hrow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  const controls: (HTMLInputElement | HTMLSelectElement)[][] = [];

  const updateFormulaBar = () => {
    cellBadge.textContent = `${colName(selCol)}${selRow + 1}`;
    fx.value = data.rows[selRow]?.[selCol] ?? "";
  };

  const refreshComputed = () => {
    for (let r = 0; r < data.rows.length; r++) {
      for (let c = 0; c < cols; c++) {
        const el = controls[r]?.[c];
        if (!el || document.activeElement === el) continue;
        if (el instanceof HTMLInputElement) el.value = evalCell(r, c);
      }
    }
  };

  fx.addEventListener("input", () => {
    data.rows[selRow][selCol] = fx.value;
    saveSheet();
    const el = controls[selRow]?.[selCol];
    if (el instanceof HTMLInputElement) el.value = evalCell(selRow, selCol);
    else if (el instanceof HTMLSelectElement) el.value = fx.value;
    refreshComputed();
  });

  fx.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      controls[selRow]?.[selCol]?.focus();
    }
  });

  for (let r = 0; r < data.rows.length; r++) {
    const tr = document.createElement("tr");
    const rhead = document.createElement("th");
    rhead.className = "sheet-rhead";
    rhead.textContent = String(r + 1);
    tr.appendChild(rhead);
    controls[r] = [];

    for (let c = 0; c < cols; c++) {
      const td = document.createElement("td");
      const opts = cellOptions(r, c);
      let el: HTMLInputElement | HTMLSelectElement;

      if (opts) {
        const sel = document.createElement("select");
        sel.className = "sheet-cell sheet-select";
        const blank = document.createElement("option");
        blank.value = "";
        blank.textContent = "";
        sel.appendChild(blank);
        const cur = data.rows[r][c] ?? "";
        const list = cur && !opts.includes(cur) ? [cur, ...opts] : opts;
        for (const o of list) {
          const opt = document.createElement("option");
          opt.value = o;
          opt.textContent = o;
          sel.appendChild(opt);
        }
        sel.value = cur;
        sel.addEventListener("change", () => {
          data.rows[r][c] = sel.value;
          fx.value = sel.value;
          saveSheet();
          refreshComputed();
        });
        el = sel;
      } else {
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "sheet-cell";
        inp.value = evalCell(r, c);
        inp.spellcheck = false;
        inp.autocomplete = "off";
        inp.addEventListener("input", () => {
          data.rows[r][c] = inp.value;
          fx.value = inp.value;
          saveSheet();
        });
        inp.addEventListener("blur", () => {
          inp.value = evalCell(r, c);
          refreshComputed();
        });
        el = inp;
      }

      el.addEventListener("focus", () => {
        selRow = r;
        selCol = c;
        if (el instanceof HTMLInputElement) el.value = data.rows[r][c] ?? "";
        updateFormulaBar();
      });

      el.addEventListener("keydown", (ev) => {
        const e = ev as KeyboardEvent;
        let nr = r;
        let nc = c;
        if (e.key === "Enter" || (el instanceof HTMLInputElement && e.key === "ArrowDown")) {
          e.preventDefault();
          nr = Math.min(data.rows.length - 1, r + 1);
        } else if (el instanceof HTMLInputElement && e.key === "ArrowUp") {
          e.preventDefault();
          nr = Math.max(0, r - 1);
        } else if (e.key === "Tab") {
          e.preventDefault();
          if (e.shiftKey) nc = Math.max(0, c - 1);
          else nc = Math.min(cols - 1, c + 1);
        } else {
          return;
        }
        const next = controls[nr]?.[nc];
        next?.focus();
        if (next instanceof HTMLInputElement) next.select();
      });

      el.addEventListener("contextmenu", (ev) => {
        const e = ev as MouseEvent;
        e.preventDefault();
        selRow = r;
        selCol = c;
        updateFormulaBar();
        openContextMenu(e.clientX, e.clientY, [
          { title: `Set Cell Dropdown…`, run: () => configureDropdown(`${r},${c}`, `${colName(c)}${r + 1}`) },
          { title: `Set Column ${colName(c)} Dropdown…`, run: () => configureDropdown(`col:${c}`, `Column ${colName(c)}`) },
          ...(cellOptions(r, c)
            ? [{
                title: "Remove Dropdown",
                run: () => {
                  if (data.dropdowns?.[`${r},${c}`]) delete data.dropdowns[`${r},${c}`];
                  else if (data.dropdowns?.[`col:${c}`]) delete data.dropdowns[`col:${c}`];
                  saveSheet();
                  renderSheet();
                },
              }]
            : []),
          "-",
          {
            title: "Clear Cell",
            run: () => {
              data.rows[r][c] = "";
              saveSheet();
              renderSheet();
            },
          },
        ]);
      });

      controls[r][c] = el;
      td.appendChild(el);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);

  updateFormulaBar();
  panel.replaceChildren(toolbar, formulaBar, wrap);
}
