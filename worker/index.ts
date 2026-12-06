import { handleChat } from "./routes/chat";
import { handleCompile } from "./routes/compile";
import { handleFiles } from "./routes/files";
import { handleHealth } from "./routes/health";
import { handleProjects } from "./routes/projects";
import { jsonResponse, type WorkerEnv } from "./types";

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      const route = url.pathname.replace(/^\/api\//, "");
      switch (route) {
        case "health":
          return handleHealth(request, env);
        case "projects":
          return handleProjects(request, env);
        case "files":
          return handleFiles(request, env);
        case "compile":
          return handleCompile(request, env);
        case "chat":
          return handleChat(request, env);
        default:
          return jsonResponse({ error: `Unknown API route: ${url.pathname}` }, 404);
      }
    }

    return env.ASSETS.fetch(request);
  },
};
