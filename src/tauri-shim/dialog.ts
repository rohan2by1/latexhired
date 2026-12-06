export async function open(_opts?: Record<string, unknown>): Promise<string | string[] | null> {
  return null;
}

export async function save(opts?: Record<string, unknown>): Promise<string | null> {
  const def = typeof opts?.defaultPath === "string" ? opts.defaultPath : "download";
  return def;
}

export async function ask(message: string, _opts?: Record<string, unknown>): Promise<boolean> {
  return window.confirm(message);
}
