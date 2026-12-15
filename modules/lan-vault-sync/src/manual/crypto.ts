/**
 * Optional AES-256-GCM transport encryption for LAN sync.
 *
 * The HTTP routes and token auth stay unchanged: a client that wants an
 * encrypted link sends `x-lansync-enc: 1`; both sides derive the key from the
 * shared access token (SHA-256) and wrap JSON bodies in
 * `{ v, iv, tag, data }`. Old clients that do not send the header keep using
 * plaintext, so the two ends can be upgraded independently.
 *
 * Only the wire is encrypted; files still live on both devices' disks.
 */

import { base64ToBytes, bytesToBase64 } from "./bytes";

export const LAN_SYNC_ENC_HEADER = "x-lansync-enc";
const ENC_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface LanEncryptedPayload {
  v: number;
  iv: string;
  tag: string;
  data: string;
}

function subtle(): SubtleCrypto | null {
  try {
    return (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle ?? null;
  } catch {
    return null;
  }
}

function webCrypto(): Crypto | null {
  try {
    return (globalThis as { crypto?: Crypto }).crypto ?? null;
  } catch {
    return null;
  }
}

interface NodeCryptoLike {
  createHash(algorithm: string): { update(data: Uint8Array): { digest(): Uint8Array } };
  createCipheriv(
    algorithm: string,
    key: Uint8Array,
    iv: Uint8Array,
  ): {
    update(data: Uint8Array): Uint8Array;
    final(): Uint8Array;
    getAuthTag(): Uint8Array;
  };
  createDecipheriv(
    algorithm: string,
    key: Uint8Array,
    iv: Uint8Array,
  ): {
    update(data: Uint8Array): Uint8Array;
    final(): Uint8Array;
    setAuthTag(tag: Uint8Array): void;
  };
}

/** Node's crypto module is only used when WebCrypto is unavailable (old
 *  Electron); the dynamic import keeps the mobile bundle loadable. */
async function nodeCrypto(): Promise<NodeCryptoLike | null> {
  try {
    const mod = (await import("node:crypto")) as unknown as {
      default?: NodeCryptoLike;
    } & NodeCryptoLike;
    const ns = mod.default ?? mod;
    return typeof ns.createHash === "function" ? ns : null;
  } catch {
    return null;
  }
}

export function lanEncryptionSupported(): boolean {
  return !!subtle() || !!webCrypto()?.getRandomValues;
}

async function keyBytes(secret: string): Promise<Uint8Array> {
  const text = new TextEncoder().encode(String(secret ?? ""));
  const s = subtle();
  if (s) {
    const digest = await s.digest("SHA-256", text as unknown as BufferSource);
    return new Uint8Array(digest);
  }
  const node = await nodeCrypto();
  if (node) {
    const digest = node.createHash("sha256").update(text).digest();
    return new Uint8Array(digest);
  }
  throw new Error("当前环境不支持传输加密（需要 WebCrypto）");
}

function randomIv(): Uint8Array {
  const c = webCrypto();
  if (c?.getRandomValues) {
    return new Uint8Array(c.getRandomValues(new Uint8Array(IV_BYTES)));
  }
  throw new Error("当前环境没有安全随机数，无法加密");
}

export async function encryptLanPayload(
  value: unknown,
  secret: string,
): Promise<LanEncryptedPayload> {
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const key = await keyBytes(secret);
  const iv = randomIv();
  const s = subtle();
  if (s) {
    const cryptoKey = await s.importKey("raw", key as unknown as BufferSource, { name: "AES-GCM" }, false, [
      "encrypt",
    ]);
    const cipher = new Uint8Array(
      await s.encrypt({ name: "AES-GCM", iv: iv as unknown as BufferSource, tagLength: 128 }, cryptoKey, plain as unknown as BufferSource),
    );
    const data = cipher.slice(0, cipher.length - TAG_BYTES);
    const tag = cipher.slice(cipher.length - TAG_BYTES);
    return {
      v: ENC_VERSION,
      iv: bytesToBase64(iv),
      tag: bytesToBase64(tag),
      data: bytesToBase64(data),
    };
  }
  const node = await nodeCrypto();
  if (!node) throw new Error("当前环境不支持传输加密");
  const cipher = node.createCipheriv("aes-256-gcm", key, iv);
  const enc = cipher.update(plain);
  const tail = cipher.final();
  const out = new Uint8Array(enc.length + tail.length);
  out.set(enc, 0);
  out.set(tail, enc.length);
  return {
    v: ENC_VERSION,
    iv: bytesToBase64(iv),
    tag: bytesToBase64(new Uint8Array(cipher.getAuthTag())),
    data: bytesToBase64(out),
  };
}

export async function decryptLanPayload(
  payload: unknown,
  secret: string,
): Promise<unknown> {
  const record = payload as Partial<LanEncryptedPayload> | null;
  if (
    !record
    || typeof record !== "object"
    || Number(record.v) !== ENC_VERSION
    || typeof record.iv !== "string"
    || typeof record.tag !== "string"
    || typeof record.data !== "string"
  ) {
    throw new Error("加密载荷格式无效");
  }
  const key = await keyBytes(secret);
  const iv = base64ToBytes(record.iv);
  const tag = base64ToBytes(record.tag);
  const data = base64ToBytes(record.data);
  const s = subtle();
  if (s) {
    const cryptoKey = await s.importKey("raw", key as unknown as BufferSource, { name: "AES-GCM" }, false, [
      "decrypt",
    ]);
    const all = new Uint8Array(data.length + tag.length);
    all.set(data, 0);
    all.set(tag, data.length);
    const plain = await s.decrypt(
      { name: "AES-GCM", iv: iv as unknown as BufferSource, tagLength: 128 },
      cryptoKey,
      all as unknown as BufferSource,
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }
  const node = await nodeCrypto();
  if (!node) throw new Error("当前环境不支持传输解密");
  const decipher = node.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const first = decipher.update(data);
  const second = decipher.final();
  const plain = new Uint8Array(first.length + second.length);
  plain.set(first, 0);
  plain.set(second, first.length);
  return JSON.parse(new TextDecoder().decode(plain));
}

/** True when the text is a JSON object shaped like an encrypted envelope. */
export function isLanEncryptedPayloadText(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as Partial<LanEncryptedPayload> | null;
    return !!parsed
      && typeof parsed === "object"
      && Number(parsed.v) === ENC_VERSION
      && typeof parsed.iv === "string"
      && typeof parsed.tag === "string"
      && typeof parsed.data === "string";
  } catch {
    return false;
  }
}

export async function encryptLanJsonText(text: string, secret: string): Promise<string> {
  const inner = text ? (JSON.parse(text) as unknown) : {};
  return JSON.stringify(await encryptLanPayload(inner, secret));
}

/** Plaintext passes through unchanged; only envelope-shaped payloads are
 *  decrypted, matching the server's tolerant old-client path. */
export async function decryptLanJsonText(text: string, secret: string): Promise<string> {
  if (!text) return text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  const record = parsed as Partial<LanEncryptedPayload> | null;
  if (
    !record
    || typeof record !== "object"
    || Number(record.v) !== ENC_VERSION
    || typeof record.iv !== "string"
  ) {
    return text;
  }
  return JSON.stringify(await decryptLanPayload(record, secret));
}
