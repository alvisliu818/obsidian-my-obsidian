/**
 * HTTP client for a peer's Obsidian LAN sync server.
 *
 * Obsidian's `requestUrl` is used on every platform: it bypasses the mobile
 * WebView's CORS/mixed-content rules and works with plain LAN HTTP without a
 * local Node server on the phone.
 */

import { requestUrl } from "obsidian";
import { bytesToBase64, base64ToBytes } from "./bytes";
import {
  decryptLanJsonText,
  encryptLanJsonText,
  isLanEncryptedPayloadText,
  LAN_SYNC_ENC_HEADER,
} from "./crypto";
import type { LanPingResult } from "./types";

export interface LanRemoteClientOptions {
  baseUrl: string;
  token: string;
  rootId: string;
  timeoutMs?: number;
  /** Encrypt request/response bodies with the token-derived AES-GCM key. */
  encrypt?: boolean;
}

export interface RemoteReadResult {
  dataBase64: string;
  size: number;
  total: number;
  mtimeMs: number;
  eof: boolean;
}

export interface RemoteWriteResult {
  size: number;
  mtimeMs: number;
}

export interface RemoteWriteRangeResult extends RemoteWriteResult {
  offset: number;
  done: boolean;
  resync?: boolean;
}

export class LanHttpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "LanHttpError";
    this.status = status;
  }
}

export class LanRemoteClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly encrypt: boolean;
  rootId: string;

  constructor(options: LanRemoteClientOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    this.token = options.token;
    this.rootId = options.rootId;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.encrypt = options.encrypt === true;
  }

  async ping(): Promise<LanPingResult> {
    return (await this.request("/api/lan-sync/ping", "GET")) as LanPingResult;
  }

  /**
   * Lightweight remote change detector for live sync. The fingerprint is
   * computed by the peer without transferring the file list; a short cache
   * there keeps several local tasks from rescanning the same root.
   */
  async revision(): Promise<{ revision: string; updatedAt: number; files: number }> {
    const data = (await this.request(
      `/api/lan-sync/revision?rootId=${encodeURIComponent(this.rootId)}`,
      "GET",
    )) as { revision?: unknown; updatedAt?: unknown; files?: unknown };
    return {
      revision: String(data.revision ?? ""),
      updatedAt: Number(data.updatedAt) || 0,
      files: Number(data.files) || 0,
    };
  }

  async list(): Promise<Record<string, { size: number; mtimeMs: number }>> {
    const data = (await this.request(
      `/api/lan-sync/list?rootId=${encodeURIComponent(this.rootId)}`,
      "GET",
    )) as { files?: Record<string, { size: number; mtimeMs: number }>; truncated?: boolean };
    if (data.truncated) {
      throw new Error("对端共享根文件超过 50000 个，暂不支持同步；请缩小共享范围");
    }
    return data.files ?? {};
  }

  async read(rel: string): Promise<RemoteReadResult> {
    return this.readRange(rel, 0, Number.MAX_SAFE_INTEGER, true);
  }

  async readRange(
    rel: string,
    offset: number,
    length: number,
    whole = false,
  ): Promise<RemoteReadResult> {
    const query = new URLSearchParams({
      rootId: this.rootId,
      path: rel,
    });
    if (!whole) {
      query.set("offset", String(offset));
      query.set("length", String(length));
    }
    const data = (await this.request(`/api/lan-sync/read?${query.toString()}`, "GET")) as {
      data?: string;
      size?: number;
      total?: number;
      mtimeMs?: number;
      eof?: boolean;
    };
    return {
      dataBase64: String(data.data ?? ""),
      size: Number(data.size) || 0,
      total: Number(data.total) || 0,
      mtimeMs: Number(data.mtimeMs) || 0,
      eof: data.eof !== false,
    };
  }

  async uploadOffset(rel: string, total: number, mtimeMs: number): Promise<number> {
    const query = new URLSearchParams({
      rootId: this.rootId,
      path: rel,
      total: String(total),
      mtimeMs: String(Math.round(mtimeMs || 0)),
    });
    const data = (await this.request(
      `/api/lan-sync/upload-status?${query.toString()}`,
      "GET",
    )) as { offset?: number };
    return Number(data.offset) || 0;
  }

  async write(rel: string, dataBase64: string, mtimeMs: number): Promise<RemoteWriteResult> {
    const bytes = base64ToBytes(dataBase64);
    if (bytes.byteLength <= 6 * 1024 * 1024) {
      return this.writeWhole(rel, dataBase64, mtimeMs);
    }
    return this.writeChunked(rel, bytes, mtimeMs);
  }

  private async writeWhole(
    rel: string,
    dataBase64: string,
    mtimeMs: number,
  ): Promise<RemoteWriteResult> {
    const data = (await this.request("/api/lan-sync/write", "POST", {
      rootId: this.rootId,
      path: rel,
      data: dataBase64,
      mtimeMs,
    })) as { size?: number; mtimeMs?: number };
    return {
      size: Number(data.size) || 0,
      mtimeMs: Number(data.mtimeMs) || 0,
    };
  }

  private async writeChunked(
    rel: string,
    bytes: Uint8Array,
    mtimeMs: number,
  ): Promise<RemoteWriteResult> {
    const total = bytes.byteLength;
    let offset = await this.uploadOffset(rel, total, mtimeMs);
    if (offset > total) offset = 0;
    while (offset < total) {
      const end = Math.min(total, offset + 4 * 1024 * 1024);
      const chunk = bytesToBase64(bytes.subarray(offset, end));
      const result = await this.writeRange(rel, chunk, offset, total, mtimeMs);
      if (result.resync) {
        offset = Math.max(0, Math.min(result.offset, total));
        continue;
      }
      if (result.done) {
        return { size: result.size || total, mtimeMs: result.mtimeMs || mtimeMs };
      }
      const next = result.offset || result.size;
      if (!next || next <= offset) throw new Error("分片上传没有前进");
      offset = next;
    }
    const stat = await this.readRange(rel, 0, 0);
    return { size: stat.total, mtimeMs: stat.mtimeMs };
  }

  async writeRange(
    rel: string,
    dataBase64: string,
    offset: number,
    total: number,
    mtimeMs: number,
  ): Promise<RemoteWriteRangeResult> {
    const data = (await this.request("/api/lan-sync/write", "POST", {
      rootId: this.rootId,
      path: rel,
      data: dataBase64,
      mtimeMs,
      offset,
      total,
    })) as {
      offset?: number;
      size?: number;
      mtimeMs?: number;
      done?: boolean;
      resync?: boolean;
    };
    return {
      offset: Number(data.offset) || 0,
      size: Number(data.size) || 0,
      mtimeMs: Number(data.mtimeMs) || 0,
      done: data.done === true,
      ...(data.resync === true ? { resync: true } : {}),
    };
  }

  async remove(rel: string): Promise<void> {
    await this.request("/api/lan-sync/delete", "POST", {
      rootId: this.rootId,
      path: rel,
    });
  }

  /** Read a local ArrayBuffer and send it as one request. */
  async writeBuffer(rel: string, buffer: ArrayBuffer, mtimeMs: number): Promise<RemoteWriteResult> {
    return this.write(rel, bytesToBase64(new Uint8Array(buffer)), mtimeMs);
  }

  static bufferFromBase64(dataBase64: string): Uint8Array {
    return base64ToBytes(dataBase64);
  }

  private async request(
    path: string,
    method: "GET" | "POST",
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      "x-lansync-token": this.token,
    };
    if (this.encrypt) headers[LAN_SYNC_ENC_HEADER] = "1";
    let bodyText: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      const json = JSON.stringify(body);
      bodyText = this.encrypt ? await encryptLanJsonText(json, this.token) : json;
    }
    const response = await withTimeout(
      requestUrl({
        url,
        method,
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
        throw: false,
      }),
      this.timeoutMs,
      `请求超时: ${url}`,
    );
    let text = response.text ?? "";
    if (this.encrypt && text) {
      if (isLanEncryptedPayloadText(text)) {
        try {
          text = await decryptLanJsonText(text, this.token);
        } catch {
          throw new LanHttpError("解密对端响应失败，请确认两端令牌一致", response.status);
        }
      } else if (response.status >= 200 && response.status < 300) {
        throw new LanHttpError(
          "对端未启用传输加密（请升级对端或关闭该任务的传输加密）",
          response.status,
        );
      }
    }
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = null;
      }
    }
    if (response.status < 200 || response.status >= 300) {
      const message =
        parsed && typeof parsed === "object" && typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : `HTTP ${response.status}`;
      throw new LanHttpError(message, response.status);
    }
    return parsed;
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
