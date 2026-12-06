// Full-workspace DeepSeek AI Chatbot view (layout matches Sheet, spanning main + right panels).
import { marked } from "marked";
import { $, root, setStatus } from "./core";

interface ChatMsg {
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
}

const TEMP_STORAGE = "latexhired.deepseekTemp";
const MODEL_STORAGE = "latexhired.deepseekModel";
const historyKey = () => `latexhired.chat:${root || "__default__"}`;

let messages: ChatMsg[] = [];
let busy = false;
let initialized = false;

function loadHistory() {
  try {
    const raw = localStorage.getItem(historyKey());
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        messages = parsed.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
        return;
      }
    }
  } catch { }
  messages = [];
}

function saveHistory() {
  try {
    localStorage.setItem(historyKey(), JSON.stringify(messages.slice(-40)));
  } catch { }
}

function getTemperature(): number {
  const n = Number(localStorage.getItem(TEMP_STORAGE));
  return Number.isFinite(n) && n >= 0 && n <= 2 ? n : 1.0;
}

function setTemperature(t: number) {
  localStorage.setItem(TEMP_STORAGE, String(t));
}

function getModel(): string {
  return localStorage.getItem(MODEL_STORAGE) || "deepseek-chat";
}

function setModel(m: string) {
  localStorage.setItem(MODEL_STORAGE, m);
}

function attachCopyButtons(container: HTMLElement) {
  for (const pre of container.querySelectorAll("pre")) {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "chat-copy-btn";
    copyBtn.textContent = "Copy";
    copyBtn.onclick = () => {
      const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
      void navigator.clipboard?.writeText(code);
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
    };
    pre.appendChild(copyBtn);
  }
}

function renderAssistantBody(bodyEl: HTMLElement, msg: ChatMsg, streaming = false) {
  bodyEl.replaceChildren();
  if (msg.reasoning) {
    const details = document.createElement("details");
    details.className = "chat-reasoning";
    if (streaming && !msg.content) details.open = true;
    const summary = document.createElement("summary");
    summary.textContent = streaming && !msg.content ? "Thinking…" : "Thought process";
    const pre = document.createElement("div");
    pre.className = "chat-reasoning-text";
    pre.textContent = msg.reasoning;
    details.append(summary, pre);
    bodyEl.appendChild(details);
  }

  if (msg.content) {
    const md = document.createElement("div");
    md.innerHTML = marked.parse(msg.content, { async: false }) as string;
    if (!streaming) attachCopyButtons(md);
    bodyEl.appendChild(md);
  } else if (streaming && !msg.reasoning) {
    const skel = document.createElement("div");
    skel.className = "chat-loading";
    skel.innerHTML = '<span class="chat-dot"></span><span class="chat-dot"></span><span class="chat-dot"></span><span class="chat-loading-label">Thinking…</span>';
    bodyEl.appendChild(skel);
  }
}

function createBubble(msg: ChatMsg, streaming = false): { bubble: HTMLElement; bodyEl: HTMLElement } {
  const bubble = document.createElement("div");
  bubble.className = `chat-msg chat-msg-${msg.role}`;

  const roleEl = document.createElement("div");
  roleEl.className = "chat-role";
  roleEl.textContent = msg.role === "user" ? "You" : "DeepSeek";

  const bodyEl = document.createElement("div");
  bodyEl.className = "chat-body";
  if (msg.role === "assistant") {
    renderAssistantBody(bodyEl, msg, streaming);
  } else {
    bodyEl.textContent = msg.content;
  }

  bubble.append(roleEl, bodyEl);
  return { bubble, bodyEl };
}

function renderMessages() {
  const list = document.getElementById("chat-messages");
  if (!list) return;
  list.replaceChildren();

  if (messages.length === 0) {
    const empty = document.createElement("div");
    empty.className = "chat-empty";
    empty.textContent = "Start a conversation with DeepSeek.";
    list.appendChild(empty);
    return;
  }

  for (const msg of messages) {
    list.appendChild(createBubble(msg).bubble);
  }
  list.scrollTop = list.scrollHeight;
}

export function renderChat() {
  const panel = $("chat-view");
  if (!initialized) {
    initialized = true;
    panel.innerHTML = `
      <div class="sheet-toolbar">
        <span class="sheet-title">AI Chat</span>
        <span class="tb-spacer"></span>
        <select id="chat-model" class="chat-select" aria-label="DeepSeek model">
          <option value="deepseek-chat">deepseek-chat</option>
          <option value="deepseek-reasoner">deepseek-reasoner</option>
        </select>
        <label class="chat-temp-label" title="Sampling temperature (0 = focused, 1.5 = creative)">
          <span>Temp</span>
          <select id="chat-temp" class="chat-select" aria-label="Temperature">
            <option value="0">0.0</option>
            <option value="0.3">0.3</option>
            <option value="0.7">0.7</option>
            <option value="1">1.0</option>
            <option value="1.3">1.3</option>
            <option value="1.5">1.5</option>
          </select>
        </label>
        <button id="chat-clear-btn" type="button" class="btn" title="Clear chat history">Clear</button>
        <button id="chat-close-btn" type="button" class="btn" title="Back to editor">Close</button>
      </div>
      <div id="chat-messages" class="chat-messages"></div>
      <form id="chat-form" class="chat-form">
        <div class="chat-input-row">
          <textarea id="chat-input" rows="6" placeholder="Ask DeepSeek… (Enter to send, Shift+Enter for new line)" spellcheck="true"></textarea>
          <button id="chat-send" type="submit" class="btn btn-primary">Send</button>
        </div>
      </form>
    `;

    const modelSel = $<HTMLSelectElement>("chat-model");
    modelSel.value = getModel();
    modelSel.onchange = () => setModel(modelSel.value);

    const tempSel = $<HTMLSelectElement>("chat-temp");
    tempSel.value = String(getTemperature());
    tempSel.onchange = () => setTemperature(Number(tempSel.value));

    $("chat-clear-btn").onclick = () => {
      messages = [];
      saveHistory();
      renderMessages();
    };

    $("chat-close-btn").onclick = closeChat;

    const input = $<HTMLTextAreaElement>("chat-input");
    const sendBtn = $<HTMLButtonElement>("chat-send");

    const submit = async () => {
      const text = input.value.trim();
      if (!text || busy) return;
      input.value = "";
      const apiMessages = messages.map((m) => ({ role: m.role, content: m.content }));
      apiMessages.push({ role: "user", content: text });
      messages.push({ role: "user", content: text });
      saveHistory();
      renderMessages();

      busy = true;
      sendBtn.disabled = true;
      sendBtn.textContent = "…";

      const assistantMsg: ChatMsg = { role: "assistant", content: "", reasoning: "" };
      messages.push(assistantMsg);
      const list = $("chat-messages");
      const { bubble, bodyEl } = createBubble(assistantMsg, true);
      list.appendChild(bubble);
      list.scrollTop = list.scrollHeight;

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: apiMessages,
            model: getModel(),
            temperature: getTemperature(),
          }),
        });

        const contentType = res.headers.get("content-type") || "";
        if (!res.ok || !contentType.includes("text/event-stream") || !res.body) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          const errMsg = data.error || `HTTP ${res.status}`;
          assistantMsg.content = `**Error:** ${errMsg}`;
          setStatus(errMsg, "err");
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let sseBuffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            sseBuffer += decoder.decode(value, { stream: true });
            const lines = sseBuffer.split("\n");
            sseBuffer = lines.pop() ?? "";

            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (payload === "[DONE]") continue;
              try {
                const chunk = JSON.parse(payload) as { content?: string; reasoning?: string; error?: string };
                if (chunk.error) {
                  assistantMsg.content += `\n\n**Error:** ${chunk.error}`;
                } else {
                  if (chunk.reasoning) assistantMsg.reasoning = (assistantMsg.reasoning || "") + chunk.reasoning;
                  if (chunk.content) assistantMsg.content += chunk.content;
                }
                renderAssistantBody(bodyEl, assistantMsg, true);
                list.scrollTop = list.scrollHeight;
              } catch { }
            }
          }

          if (!assistantMsg.content && !assistantMsg.reasoning) {
            assistantMsg.content = "(empty response)";
          }
        }
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : String(e);
        assistantMsg.content = `**Error:** ${errMsg}`;
        setStatus(errMsg, "err");
      } finally {
        busy = false;
        sendBtn.disabled = false;
        sendBtn.textContent = "Send";
        renderAssistantBody(bodyEl, assistantMsg, false);
        saveHistory();
        list.scrollTop = list.scrollHeight;
      }
    };

    $("chat-form").addEventListener("submit", (e) => {
      e.preventDefault();
      void submit();
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void submit();
      }
    });
  }

  loadHistory();
  renderMessages();
}

export const isChatOpen = () => !$("chat-view").hidden;

export function closeChat() {
  $("chat-view").hidden = true;
  $("layout").classList.remove("chat-open");
  const tab = document.getElementById("tab-chat");
  if (tab) tab.setAttribute("aria-selected", "false");
}

export function openChat() {
  renderChat();
  $("chat-view").hidden = false;
  $("layout").classList.add("chat-open");
  const tab = document.getElementById("tab-chat");
  if (tab) tab.setAttribute("aria-selected", "true");
  document.getElementById("chat-input")?.focus();
}

export function toggleChat() {
  if (isChatOpen()) closeChat();
  else openChat();
}
