export interface WorkerEnv {
  ASSETS: Fetcher;
  DATABASE_URL?: string;
  POSTGRES_URL?: string;
  NEON_DATABASE_URL?: string;
  TEXAPI_KEY?: string;
  TEXAPI_API_KEY?: string;
  VITE_TEXAPI_KEY?: string;
  DEEPSEEK_API_KEY?: string;
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function readJson<T>(request: Request): Promise<T> {
  const text = await request.text();
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

export function getTexapiKey(env: WorkerEnv): string {
  return (env.TEXAPI_KEY || env.TEXAPI_API_KEY || env.VITE_TEXAPI_KEY || "").trim();
}
