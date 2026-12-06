export interface Update {
  version: string;
  body?: string;
  downloadAndInstall: (cb: (e: { event: string; data: { contentLength?: number; chunkLength: number } }) => void) => Promise<void>;
}

export async function check(): Promise<Update | null> {
  return null;
}
