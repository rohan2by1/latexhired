import { webInvoke } from "../web-backend";

export type InvokeArgs = Record<string, unknown> | Uint8Array | ArrayBuffer;

export async function invoke<T = unknown>(
  cmd: string,
  args?: InvokeArgs,
  options?: { headers?: Record<string, string> },
): Promise<T> {
  return webInvoke<T>(cmd, args, options);
}

export class Channel<T = unknown> {
  onmessage: (msg: T) => void = () => {};
}
