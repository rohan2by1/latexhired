import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody, sendJson } from "./_lib/http.js";

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ChatRequestBody {
  messages?: ChatMessage[];
  model?: string;
  temperature?: number;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  try {
    const body = await readJsonBody<ChatRequestBody>(req);
    const apiKey = (process.env.DEEPSEEK_API_KEY || "").trim();
    if (!apiKey) {
      sendJson(res, 400, {
        error: "Missing DEEPSEEK_API_KEY in server environment variables.",
      });
      return;
    }

    const userMessages = Array.isArray(body.messages) ? body.messages : [];
    if (userMessages.length === 0) {
      sendJson(res, 400, { error: "No messages provided." });
      return;
    }

    const model = body.model === "deepseek-reasoner" ? "deepseek-reasoner" : "deepseek-chat";
    const temp =
      typeof body.temperature === "number" && Number.isFinite(body.temperature)
        ? Math.min(2, Math.max(0, body.temperature))
        : undefined;

    const upstream = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: userMessages.slice(-20),
        ...(model !== "deepseek-reasoner" && temp !== undefined ? { temperature: temp } : {}),
        stream: true,
      }),
    });

    if (!upstream.ok || !upstream.body) {
      const data = (await upstream.json().catch(() => ({}))) as {
        error?: { message?: string };
        message?: string;
      };
      const msg = data.error?.message || data.message || `DeepSeek returned HTTP ${upstream.status}`;
      sendJson(res, upstream.status || 502, { error: msg });
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") {
          res.write("data: [DONE]\n\n");
          continue;
        }
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
          };
          const delta = parsed.choices?.[0]?.delta;
          const content = delta?.content ?? "";
          const reasoning = delta?.reasoning_content ?? "";
          if (content || reasoning) {
            res.write(`data: ${JSON.stringify({ content, reasoning })}\n\n`);
          }
        } catch {
          // Ignore malformed partial SSE line
        }
      }
    }

    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    } else {
      res.write(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n\n`);
      res.end();
    }
  }
}
