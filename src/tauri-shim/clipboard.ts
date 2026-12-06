export async function readText(): Promise<string> {
  return navigator.clipboard?.readText ? navigator.clipboard.readText() : "";
}
