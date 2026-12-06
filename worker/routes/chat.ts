import { jsonResponse, readJson, type WorkerEnv } from "../types";

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ChatRequestBody {
  messages?: ChatMessage[];
  model?: string;
  temperature?: number;
}

export async function handleChat(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    const body = await readJson<ChatRequestBody>(request);
    const apiKey = (env.DEEPSEEK_API_KEY || "").trim();
    if (!apiKey) {
      return jsonResponse({ error: "Missing DEEPSEEK_API_KEY in server environment variables." }, 400);
    }

    const userMessages = Array.isArray(body.messages) ? body.messages : [];
    if (userMessages.length === 0) {
      return jsonResponse({ error: "No messages provided." }, 400);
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
        Authorization: `Bearer ${apiKey}`,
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
      return jsonResponse({ error: msg }, upstream.status || 502);
    }

    const upstreamBody = upstream.body;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const stream = new ReadableStream({
      async start(controller) {
        const reader = upstreamBody.getReader();
        let buffer = "";
        try {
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
                controller.enqueue(encoder.encode("data: [DONE]\n\n"));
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
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify({ content, reasoning })}\n\n`));
                }
              } catch {
                // Ignore malformed partial SSE line
              }
            }
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch (err) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n\n`),
          );
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}
