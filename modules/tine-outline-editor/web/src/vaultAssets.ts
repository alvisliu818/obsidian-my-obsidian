/**
 * Vault asset bridge for the embedded Tine runtime.
 *
 * Tine's browser mock has no filesystem, so its `readAsset` always answers an
 * empty byte array. Obsidian notes routinely embed images and PDFs, so replace
 * just those asset methods on the already-created browser backend; the rest of
 * the mock backend (session, settings, page host, graph reads) stays untouched.
 */
import { backend } from "@tine/backend";
import { rpc } from "./rpc";

interface AssetAnswer {
  path: string;
  base64: string;
}

function decode(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encode(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function mimeFor(name: string): string {
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (extension === ".wav") return "audio/wav";
  if (extension === ".mp3") return "audio/mpeg";
  if (extension === ".mp4") return "video/mp4";
  if (extension === ".webm") return "video/webm";
  if (extension === ".pdf") return "application/pdf";
  if (extension === ".svg") return "image/svg+xml";
  if (extension === ".png") return "image/png";
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".gif") return "image/gif";
  if (extension === ".webp") return "image/webp";
  return "application/octet-stream";
}

export function installVaultAssets(): void {
  const api = backend();
  const fallbackRead = api.readAsset.bind(api);
  const fallbackStream = api.streamAsset.bind(api);

  const read = async (name: string, maxBytes: number): Promise<Uint8Array> => {
    try {
      const answer = await rpc<AssetAnswer>("asset.read", { path: name });
      const bytes = decode(answer.base64);
      if (bytes.byteLength > maxBytes) throw "asset-too-large";
      return bytes;
    } catch (error) {
      if (error === "asset-too-large") throw error;
      // Mock fixtures (sample.pdf, the silent wav) still resolve.
      return fallbackRead(name, maxBytes);
    }
  };

  api.readAsset = read;
  api.readLocalImage = (path: string) => read(path, 64 * 1024 * 1024);
  api.streamAsset = async (name: string): Promise<string> => {
    try {
      const bytes = await read(name, 64 * 1024 * 1024);
      if (!bytes.length) return fallbackStream(name);
      return URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mimeFor(name) }));
    } catch {
      return fallbackStream(name);
    }
  };
  api.saveAsset = async (name: string, bytes: Uint8Array): Promise<string> => {
    const answer = await rpc<{ path: string }>("asset.write", {
      path: name,
      base64: encode(bytes),
    });
    return answer.path;
  };
  // Resource links resolved by the renderer: a leading `/` is vault-root
  // relative; a bare asset name lives under `assets/`. Opening hands the file
  // to Obsidian (native viewer / default app) instead of the mock no-op.
  api.openGraphFile = async (path: string): Promise<void> => {
    await rpc("open.vaultFile", { path: path.startsWith("/") ? path : `/${path}` });
  };
  api.openAsset = async (name: string): Promise<void> => {
    await rpc("open.vaultFile", { path: name ? (name.startsWith("/") ? name : `assets/${name}`) : "assets" });
  };
}
