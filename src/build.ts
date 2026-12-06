// Compiling the paper.
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { $, current, mainFile, root, setStatus, showLog, VIEWABLE } from "./core";
import { explain, parseLog, Problem } from "./diagnostics";
import { view } from "./editor";
import { renderPdf } from "./preview";
import { installLatex } from "./welcome";
import { problemSummary, setProblems } from "./problems";
import { save } from "./project";
import { settings } from "./settings";
import { saveSide, sideFocused } from "./split";
import { refreshIndexSoon } from "./texindex";
import { refreshFiles } from "./sidebar";
import { CompileResult } from "./types";

// ---------- compile + preview ----------
export let compiling = false;

/** Problems from a log, with plain-words hints; brace errors also say where the open { is. */
async function problemsFrom(log: string): Promise<Problem[]> {
  const found = parseLog(log, mainFile);
  const texts = new Map<string, string>();
  for (const file of new Set(found.map((p) => p.file))) {
    const text = file === current && !$("editor").hidden ? view.state.doc.toString() : await invoke<string>("read_file", { root, rel: file }).catch(() => "");
    texts.set(file, text);
  }
  return explain(found, (file) => texts.get(file) ?? null);
}

let typingTimer: number | null = null;

/** Compile as you type: after a pause in typing in a .tex file, save and compile quietly. */
export function compileSoon() {
  if (!settings.compileOnType || !root || !current?.endsWith(".tex")) return;
  if (typingTimer) clearTimeout(typingTimer);
  typingTimer = window.setTimeout(function again() {
    if (compiling) {
      typingTimer = window.setTimeout(again, 800); // wait for the compile in progress
      return;
    }
    typingTimer = null;
    compile({ quiet: true });
  }, 1500);
}

/** `quiet`: a compile nobody asked for (while typing) doesn't open the log on failure. */
export async function compile({ quiet = false } = {}) {
  if (!root || compiling) return;
  compiling = true;
  $<HTMLButtonElement>("btn-compile").disabled = true;
  $("pdf-pane").classList.add("busy"); // the preview shows that it is about to be replaced
  try {
    await save();
    await saveSide(); // the side pane may hold part of the paper

    setStatus(`Compiling ${mainFile}…`, "busy");
    const res = await invoke<CompileResult>("compile", { root, main: mainFile });
    // The parsed problems lead; the raw log stays one tab away.
    setProblems(await problemsFrom(res.log), res.log, !res.ok && !quiet);
    const summary = problemSummary();
    if (res.ok && res.pdf) {
      await renderPdf(res.pdf);
      setStatus(`Compiled with ${res.engine}${summary ? ` · ${summary}` : ""}`, "ok");
      refreshFiles();
    } else {
      setStatus(summary ? `Compile failed: ${summary}` : `Compile failed (${res.engine})`, "err");
      if (res.log.includes("Missing Texapi API key")) {
        const yes = await ask("No Texapi API key is configured.\n\nWould you like to enter your Texapi.ovh API key now?", {
          title: "Texapi API Key",
          okLabel: "Set API Key",
        });
        if (yes) await installLatex();
      }
    }
  } catch (e) {
    showLog("Compile log", String(e));
    setStatus("Couldn't compile", "err");
  } finally {
    refreshIndexSoon(); // notebooks may have produced new figures or values
    $("pdf-pane").classList.remove("busy");
    compiling = false;
    $<HTMLButtonElement>("btn-compile").disabled = false;
  }
}

/** What ⌘S does: save, then compile if the project is set to compile on save. */
export async function saveFile() {
  if (sideFocused()) await saveSide();
  else await save();
  if (settings.compileOnSave && root && current && !VIEWABLE.test(current)) await compile();
}
