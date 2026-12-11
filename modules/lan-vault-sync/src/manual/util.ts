/** Small shared helpers kept out of controller.ts so UI code does not create
 *  a runtime import cycle with the controller. */

export function normalizeBaseUrl(value: string): string {
  let url = String(value ?? "").trim();
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url.replace(/\/+$/, "");
}

export function newLanId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function generateToken(): string {
  try {
    const bytes = new Uint8Array(18);
    globalThis.crypto.getRandomValues(bytes);
    return `lan_${Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return `lan_${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
