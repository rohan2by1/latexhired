import { defineConfig, loadEnv, type Plugin } from "vite";
import path from "node:path";

function apiDevPlugin(): Plugin {
  return {
    name: "latexhired-api-dev",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || "";
        if (!url.startsWith("/api/")) return next();

        const route = url.split("?")[0].replace(/^\/api\//, "");
        const routeFiles: Record<string, string> = {
          health: "./api/health.ts",
          projects: "./api/projects.ts",
          files: "./api/files.ts",
          compile: "./api/compile.ts",
          chat: "./api/chat.ts",
        };

        const file = routeFiles[route];
        if (!file) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: `Unknown API route: /api/${route}` }));
          return;
        }

        try {
          const mod = await server.ssrLoadModule(file);
          await mod.default(req, res);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Load all .env / .env.local variables (including DATABASE_URL & TEXAPI_KEY) into process.env for /api/* dev middleware
  const env = loadEnv(mode, process.cwd(), "");
  for (const [k, v] of Object.entries(env)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }

  return {
    base: "/",
    clearScreen: false,
    server: { port: 1420, strictPort: true },
    envPrefix: ["VITE_"],
    plugins: [apiDevPlugin()],
    build: { target: "es2021", outDir: "dist" },
    resolve: {
      alias: {
        "@tauri-apps/api/core": path.resolve(import.meta.dirname, "src/tauri-shim/core.ts"),
        "@tauri-apps/api/event": path.resolve(import.meta.dirname, "src/tauri-shim/event.ts"),
        "@tauri-apps/api/app": path.resolve(import.meta.dirname, "src/tauri-shim/app.ts"),
        "@tauri-apps/api/window": path.resolve(import.meta.dirname, "src/tauri-shim/window.ts"),
        "@tauri-apps/plugin-dialog": path.resolve(import.meta.dirname, "src/tauri-shim/dialog.ts"),
        "@tauri-apps/plugin-clipboard-manager": path.resolve(import.meta.dirname, "src/tauri-shim/clipboard.ts"),
        "@tauri-apps/plugin-opener": path.resolve(import.meta.dirname, "src/tauri-shim/opener.ts"),
        "@tauri-apps/plugin-process": path.resolve(import.meta.dirname, "src/tauri-shim/process.ts"),
        "@tauri-apps/plugin-updater": path.resolve(import.meta.dirname, "src/tauri-shim/updater.ts"),
      },
    },
  };
});
