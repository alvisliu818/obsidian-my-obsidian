import { Platform, Vault, TFile } from "obsidian";
import { sha256 } from "@noble/hashes/sha2.js";
import { ConnectionManager } from "../transport/connection-manager";
import { ConflictBackupService } from "../conflict/conflict-backup-service";
import {
  decodeFileChunk,
  encodeFileChunk,
  encodeFileData,
  encodeFileDelete,
  encodeFileRename,
  encodeFileRequest,
  decodeFileData,
  decodeFileRequest,
  decodeJSON,
} from "../transport/protocol";
import { ApplyGate, BackupKeeper, OpContext } from "../sync/apply-gate";
import { EventLog } from "../diagnostics/event-log";
import {
  FileVersionInfo,
  FileDeletePayload,
  FileRenamePayload,
  FileMeta,
  Tombstone,
  MessageType,
} from "../types";
import { computeFileHash } from "./file-hash";
import { isPlainUtf8 } from "../utils/utf8";
import { logger } from "../logger";
import { olderHashes } from "../sync/tombstones";
import {
  CHUNK_SIZE,
  CHUNKED_FILE_THRESHOLD,
  INCOMING_DIR,
  MAX_SYNC_FILE_SIZE,
} from "../constants";
import { ensureVaultParentFolder, isCaseVariant, isSafeSyncPath } from "../utils/path-utils";
import type { ExternalSyncService } from "../external/external-sync-service";

interface IncomingFile extends FileVersionInfo {
  path: string;
  mtime: number;
  totalSize: number;
  received: number;
  /** Temporary file the chunks are written to (see INCOMING_DIR); null when they are kept in `data`. */
  tempPath: string | null;
  data: Uint8Array | null;
  /** SHA-256 of the chunks written so far, taken as they arrive. */
  hasher: ReturnType<typeof sha256.create> | null;
  /** When the first chunk of this transfer came in (for `pull:done.ms`). */
  startedAt: number;
}

/** The largest peer copy fetched just to compare; larger files show metadata only. */
const PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

/** A one-off copy of a peer's file used only for a comparison, never written to the vault. */
interface PreviewRequest {
  deviceId: string;
  path: string;
  totalSize?: number;
  received: number;
  data: Uint8Array | null;
  resolve: (bytes: Uint8Array | null) => void;
  timer: number;
}

/** The part of Obsidian's DataAdapter that receiving into a temporary file needs. */
interface TempAdapter {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  writeBinary(path: string, data: ArrayBuffer): Promise<void>;
  appendBinary(path: string, data: ArrayBuffer): Promise<void>;
  readBinary(path: string): Promise<ArrayBuffer>;
  /** Native-side copy; used to keep the old bytes of a directly replaced file. */
  copy?(path: string, newPath: string): Promise<void>;
  remove(path: string): Promise<void>;
  list?(path: string): Promise<{ files: string[]; folders: string[] }>;
}

/** What is sent for one version of a file. */
interface OutgoingFile {
  content: Uint8Array;
  mtime: number;
  info: FileVersionInfo;
}

export class BinaryFileSyncService {
  /** Chunked files being received, keyed by `${deviceId}\n${path}`. */
  private incoming = new Map<string, IncomingFile>();
  /** Peer copies requested only for a diff, keyed the same way. */
  private previews = new Map<string, PreviewRequest>();
  /** Temporary files left by an earlier run are removed before new ones are made. */
  private incomingCleaned: Promise<void>;
  private tempSeq = 0;
  /**
   * Files asked of a peer, waiting for a free slot. A file list can name
   * hundreds of files at once; sending every request immediately made the
   * phone hold them all while they arrived (text and bytes in the WebView),
   * which ended in an out-of-memory crash. Only a few go out at a time.
   */
  private requestQueue: Array<{ deviceId: string; path: string }> = [];
  /** Requests sent and not finished yet, by `${deviceId}\n${path}`. */
  private requestTimers = new Map<string, number>();
  private activeRequests = new Map<string, number>();
  // Mobile writes binary files through Capacitor's JSON bridge; more than one
  // large Word/PPT in flight at once blows the native heap. Desktop can keep
  // three.
  private static readonly MAX_CONCURRENT_REQUESTS = Platform.isMobile ? 1 : 3;
  private static readonly REQUEST_TIMEOUT_MS = 2 * 60 * 1000;
  /** Files refused as too large, by path and hash, so each is logged once. */
  private refusedLarge = new Set<string>();
  /**
   * Large files to each peer go one after another, each read when its turn
   * comes, so several are not held in memory at once.
   */
  private outgoing = new Map<string, Promise<void>>();
  /** Large transfers queued or running, by `${deviceId}\n${path}`; see _sendMessage. */
  private outgoingPaths = new Map<string, number>();
  /** Goes up when a peer disconnects, so transfers queued for it are dropped. */
  private outgoingEpoch = new Map<string, number>();
  /** Deletions being applied, by path; see _deleteFile. */
  private deleting = new Map<string, Promise<boolean>>();
  private isDeletedCb: ((path: string, hash: string) => boolean) | null = null;
  private holdsOtherContentCb:
    | ((path: string, hash: string) => Promise<boolean>)
    | null = null;
  private canCreateCb: ((path: string) => Promise<boolean>) | null = null;
  private onRemoteFileStoredCb:
    | ((path: string, hash: string, content: Uint8Array, fromDeviceId?: string, info?: FileVersionInfo, created?: boolean) => void | Promise<void>)
    | null = null;
  private isOwnVersionCb: ((path: string, hash: string) => boolean) | null = null;
  /** Hash of the file here when it can be told without reading it (the scan's cache). */
  private lookupHashCb: ((path: string) => string | null) | null = null;
  private isOlderCopyCb: ((deviceId: string, path: string, hash: string) => boolean) | null = null;
  private onRemoteFileWrittenCb:
    | ((path: string, kind?: "write" | "delete" | "rename", content?: Uint8Array) => void)
    | null = null;
  private onRemoteFileDeletedCb:
    | ((path: string, movedTo?: string, record?: Tombstone, by?: string, deletedHash?: string) => Promise<void> | void)
    | null = null;
  private onRemoteFileRenamedCb:
    | ((oldPath: string, newPath: string) => Promise<void> | void)
    | null = null;
  private onRemoteFolderMadeCb: ((path: string) => void) | null = null;
  private onFileSentCb: ((deviceId: string, path: string, hash: string) => void) | null = null;
  private onBackupCreatedCb:
    | ((path: string, backupId: string, reason: string) => void)
    | null = null;

  /** Steps that replace or remove content go through here (see ApplyGate). */
  private gate: ApplyGate;
  /**
   * Files asked of a peer, by path: the hash the file had here when it was
   * decided to take the peer's version (null: it was not here). The peer's
   * version only replaces that one.
   */
  private expected = new Map<string, { hash: string | null; at: number; from?: string }>();
  private static readonly EXPECT_FOR_MS = 10 * 60 * 1000;
  private admitDeleteCb: ((deviceId: string, del: FileDeletePayload) => boolean) | null = null;
  private notePreconditionCb:
    | ((path: string, del: FileDeletePayload, diskHash: string) => Promise<boolean | undefined>)
    | null = null;
  /** Called when a peer's deletion met a file changed here (delete/edit). */
  private deleteConflictCb: ((path: string, peer?: string) => void) | null = null;
  private peerLabelCb: (deviceId: string) => string | undefined = (id) => id;

  constructor(
    private vault: Vault,
    private connectionManager: ConnectionManager,
    private backupService: ConflictBackupService,
    private isAllowedPath: (path: string) => boolean = isSafeSyncPath,
    /** Whether the path is synced as text (CRDT); `size` is the size to judge by. */
    private isTextPath: (path: string, size?: number) => boolean = () => false,
    private external: ExternalSyncService | null = null,
  ) {
    // Replaced by the coordinator's gate (setGate), which has the trash.
    this.gate = new ApplyGate({
      vault,
      keeper: new BackupKeeper(backupService),
      log: new EventLog(null),
      trash: () => Promise.reject(new Error("No trash to delete into: setGate was not called")),
    });
    this.incomingCleaned = this._cleanIncoming();
  }

  setGate(gate: ApplyGate): void {
    this.gate = gate;
  }

  setPeerLabel(cb: (deviceId: string) => string | undefined): void {
    this.peerLabelCb = cb;
  }

  /**
   * Asked before a peer's deletion is applied; false holds it (the caller
   * keeps it, to apply with applyHeldDelete or drop).
   */
  setDeleteAdmission(cb: (deviceId: string, del: FileDeletePayload) => boolean): void {
    this.admitDeleteCb = cb;
  }

  /**
   * Decides whether a peer's deletion of a note may delete our copy (see
   * SyncCoordinator); undefined falls back to comparing hashes.
   */
  setNoteDeletePrecondition(
    cb: (path: string, del: FileDeletePayload, diskHash: string) => Promise<boolean | undefined>,
  ): void {
    this.notePreconditionCb = cb;
  }

  /** Told when a deletion is refused because the file changed here. */
  setDeleteConflict(cb: (path: string, peer?: string) => void): void {
    this.deleteConflictCb = cb;
  }

  /** Called with the content hash once a peer's file has been written. */
  /** Tells whether this exact file (path and hash) was deleted here. */
  setDeletedCheck(cb: (path: string, hash: string) => boolean): void {
    this.isDeletedCb = cb;
  }

  /**
   * Tells whether the file holds more than the given content beyond what is
   * on disk, e.g. a note's text that was merged but not written yet.
   */
  setHoldsOtherContent(cb: (path: string, hash: string) => Promise<boolean>): void {
    this.holdsOtherContentCb = cb;
  }

  /** Tells whether a peer's new file may be created at this path here. */
  setCanCreate(cb: (path: string) => Promise<boolean>): void {
    this.canCreateCb = cb;
  }

  /**
   * Tells whether this version of a file here is one no peer is known to
   * have (made or changed on this device); see _receiveFileNow.
   */
  setOwnVersionCheck(cb: (path: string, hash: string) => boolean): void {
    this.isOwnVersionCb = cb;
  }

  /**
   * Tells the hash of the file at this path when it is already known (the
   * scan keeps one per unchanged file), so a large file can be checked
   * without reading it whole into the WebView.
   */
  setLookupHash(cb: (path: string) => string | null): void {
    this.lookupHashCb = cb;
  }

  /**
   * Tells whether our copy (this hash) is an older version of a file the
   * peer deleted or moved: one it had before, unchanged here since. Such a
   * copy goes with the file; see applyIncomingDelete.
   */
  setOlderCopyCheck(cb: (deviceId: string, path: string, hash: string) => boolean): void {
    this.isOlderCopyCb = cb;
  }

  /** Called once a peer's file is in place here, with its bytes. */
  onRemoteFileStored(
    cb: (path: string, hash: string, content: Uint8Array, fromDeviceId?: string, info?: FileVersionInfo) => void | Promise<void>,
  ): void {
    this.onRemoteFileStoredCb = cb;
  }

  /** Called before a peer's change is made to a file; `content` for writes. */
  onRemoteFileWritten(
    cb: (path: string, kind?: "write" | "delete" | "rename", content?: Uint8Array) => void,
  ): void {
    this.onRemoteFileWrittenCb = cb;
  }

  /**
   * Called before a folder is made to hold a file a peer sent or moved;
   * see ensureVaultParentFolder.
   */
  onRemoteFolderMade(cb: (path: string) => void): void {
    this.onRemoteFolderMadeCb = cb;
  }

  /**
   * Called as a version of a file goes to a peer (live, or at a file list
   * exchange), whether or not the peer takes it.
   */
  onFileSent(cb: (deviceId: string, path: string, hash: string) => void): void {
    this.onFileSentCb = cb;
  }

  /** `by`: the device that made the deletion, as "deviceId (name)". */
  onRemoteFileDeleted(cb: (path: string, movedTo?: string, record?: Tombstone, by?: string, deletedHash?: string) => Promise<void> | void): void {
    this.onRemoteFileDeletedCb = cb;
  }

  onRemoteFileRenamed(
    cb: (oldPath: string, newPath: string) => Promise<void> | void,
  ): void {
    this.onRemoteFileRenamedCb = cb;
  }

  onBackupCreated(
    cb: (path: string, backupId: string, reason: string) => void,
  ): void {
    this.onBackupCreatedCb = cb;
  }

  /** Handle incoming protocol messages for binary file operations */
  async handleMessage(
    deviceId: string,
    type: MessageType,
    payload: Uint8Array,
  ): Promise<void> {
    switch (type) {
      case MessageType.FILE_REQUEST: {
        const path = decodeFileRequest(payload);
        if (!this.isAllowedPath(path)) break;
        await this._sendFile(deviceId, path);
        break;
      }
      case MessageType.FILE_DATA: {
        const data = decodeFileData(payload);
        if (!this.isAllowedPath(data.path)) break;
        if (this._acceptPreviewData(deviceId, data.path, data.content, data.content.byteLength)) break;
        if (this._refuseTooLarge(deviceId, data.path, data.content.byteLength, data.hash)) break;
        await this._receiveFile(data.path, data.content, data.mtime, deviceId, data);
        break;
      }
      case MessageType.FILE_CHUNK: {
        const chunk = decodeFileChunk(payload);
        if (!this.isAllowedPath(chunk.path)) break;
        if (this._acceptPreviewChunk(deviceId, chunk)) break;
        await this._receiveChunk(deviceId, chunk);
        break;
      }
      case MessageType.FILE_DELETE: {
        const del = decodeJSON<FileDeletePayload>(payload);
        if (!this.isAllowedPath(del.path)) break;
        await this.applyIncomingDelete(deviceId, del);
        break;
      }
      case MessageType.FILE_RENAME: {
        const ren = decodeJSON<FileRenamePayload>(payload);
        if (!this.isAllowedPath(ren.oldPath) || !this.isAllowedPath(ren.newPath))
          break;
        await this._renameFile(ren.oldPath, ren.newPath, { peer: this.peerLabelCb(deviceId), rule: "live-rename" });
        break;
      }
    }
  }

  /**
   * Send a file create/update to all peers. `base` is the version peers are
   * thought to have (the one this change replaces). Returns the new hash.
   */
  async broadcastFileChange(path: string, base?: string, madeAt?: number, unlessBase = false): Promise<string | undefined> {
    const file = this.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return undefined;

    const content = new Uint8Array(await this.vault.readBinary(file));
    const hash = await computeFileHash(toExactArrayBuffer(content));
    // `unlessBase`: the file is still the version peers have (e.g. a peer's
    // version this device just wrote, seen by its modify event); nothing
    // is sent, and undefined returned.
    if (unlessBase && base === hash) return undefined;
    const info: FileVersionInfo = { hash, madeAt: madeAt ?? file.stat.mtime };
    if (base && base !== hash) info.base = base;
    const out: OutgoingFile = { content, mtime: file.stat.mtime, info };
    if (content.byteLength > CHUNKED_FILE_THRESHOLD) {
      // One copy of the content is shared by the transfers to every peer.
      for (const deviceId of this.connectionManager.getConnectedPeerIds()) {
        if (!this._peerTakes(deviceId, path)) continue;
        if (this._overPeerLimit(deviceId, content.byteLength)) continue;
        this._queueTransfer(deviceId, path, async () => out);
      }
      return hash;
    }
    const msg = encodeFileData({ path, content, mtime: file.stat.mtime, ...info });
    const peers = this.connectionManager.getConnectedPeerIds?.() ?? [];
    if (peers.some((id) => this.outgoingPaths.has(`${id}\n${path}`))) {
      for (const deviceId of peers) this._sendMessage(deviceId, path, msg);
    } else {
      this.connectionManager.broadcast(msg);
    }
    for (const deviceId of peers) {
      this.onFileSentCb?.(deviceId, path, hash);
      // Broadcast drops paths outside the connection's folder; only log what went.
      if (this._peerTakes(deviceId, path)) {
        this._logPushDone(deviceId, path, content.byteLength, hash, "live-single", Date.now(), { base });
      }
    }
    return hash;
  }

  /** Send a file deletion to all peers: when it was made and what was deleted. */
  broadcastFileDelete(path: string, deletedAt?: number, info: Partial<FileDeletePayload> = {}): void {
    const payload: FileDeletePayload = { path, ...info };
    if (deletedAt !== undefined) payload.deletedAt = deletedAt;
    const msg = encodeFileDelete(payload);
    this.connectionManager.broadcast(msg);
  }

  /** Send a file rename to all peers */
  broadcastFileRename(oldPath: string, newPath: string): void {
    const msg = encodeFileRename({ oldPath, newPath });
    this.connectionManager.broadcast(msg);
  }

  /** Ask one peer to rename its copy, for "keep both" conflict handling. */
  sendFileRenameTo(deviceId: string, oldPath: string, newPath: string): void {
    this.connectionManager.sendTo(deviceId, encodeFileRename({ oldPath, newPath }));
  }

  /**
   * Request a file from a specific peer. `expectHash` is the hash of our
   * copy when the peer's version was chosen (null: we have none): the peer's
   * version replaces only that (see _receiveFile).
   */
  requestFile(deviceId: string, path: string, expectHash?: string | null, listed?: { size: number; hash: string }): void {
    // A file over the receive limit is not asked for: it would be sent whole
    // and thrown away, at every round.
    if (listed && this._refuseTooLarge(deviceId, path, listed.size, listed.hash)) return;
    if (expectHash !== undefined) this.expected.set(path, { hash: expectHash, at: Date.now(), from: deviceId });
    const key = `${deviceId}\n${path}`;
    if (this.requestTimers.has(key) || this.requestQueue.some((q) => q.deviceId === deviceId && q.path === path)) {
      return;
    }
    this.requestQueue.push({ deviceId, path });
    this._pumpRequests();
  }

  /** Send queued requests while each peer has fewer than the limit in flight. */
  private _pumpRequests(): void {
    for (let i = 0; i < this.requestQueue.length; ) {
      const request = this.requestQueue[i];
      const active = this.activeRequests.get(request.deviceId) ?? 0;
      if (active >= BinaryFileSyncService.MAX_CONCURRENT_REQUESTS || !this.connectionManager.isConnectedTo(request.deviceId)) {
        i++;
        continue;
      }
      this.requestQueue.splice(i, 1);
      const key = `${request.deviceId}\n${request.path}`;
      this.activeRequests.set(request.deviceId, active + 1);
      const timer = window.setTimeout(() => {
        // The peer never answered: free the slot so the rest can go.
        this._finishRequest(request.deviceId, request.path);
      }, BinaryFileSyncService.REQUEST_TIMEOUT_MS);
      this.requestTimers.set(key, timer);
      this.connectionManager.sendTo(request.deviceId, encodeFileRequest(request.path));
    }
  }

  /** A transfer finished (or was dropped): let the next queued one go. */
  private _finishRequest(deviceId: string, path: string): void {
    const key = `${deviceId}\n${path}`;
    const timer = this.requestTimers.get(key);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    this.requestTimers.delete(key);
    const left = (this.activeRequests.get(deviceId) ?? 1) - 1;
    if (left > 0) this.activeRequests.set(deviceId, left);
    else this.activeRequests.delete(deviceId);
    this._pumpRequests();
  }

  /** Drop everything waiting for a peer that went away. */
  private _clearRequests(deviceId: string): void {
    this.requestQueue = this.requestQueue.filter((q) => q.deviceId !== deviceId);
    for (const [key, timer] of this.requestTimers) {
      if (!key.startsWith(`${deviceId}\n`)) continue;
      window.clearTimeout(timer);
      this.requestTimers.delete(key);
    }
    this.activeRequests.delete(deviceId);
    this._pumpRequests();
  }

  /**
   * Ask a peer for its copy of a file without writing it into the vault.
   * Used by the diff view: the bytes are handed back to the caller, and an
   * ordinary incoming transfer of the same path is left alone.
   */
  async requestFilePreview(
    deviceId: string,
    path: string,
    timeoutMs = 15000,
  ): Promise<Uint8Array | null> {
    const key = `${deviceId}\n${path}`;
    if (!this.isAllowedPath(path)) return null;
    this._clearPreview(key);
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this._clearPreview(key, null);
      }, timeoutMs);
      this.previews.set(key, {
        deviceId,
        path,
        received: 0,
        data: null,
        resolve,
        timer,
      });
      this.connectionManager.sendTo(deviceId, encodeFileRequest(path));
    });
  }

  private _clearPreview(key: string, bytes: Uint8Array | null = null): void {
    const preview = this.previews.get(key);
    if (!preview) return;
    this.previews.delete(key);
    window.clearTimeout(preview.timer);
    preview.resolve(bytes);
  }

  /** Take a preview's whole-file answer; false when a real transfer owns it. */
  private _acceptPreviewData(
    deviceId: string,
    path: string,
    content: Uint8Array,
    totalSize: number,
  ): boolean {
    const key = `${deviceId}\n${path}`;
    if (!this.previews.has(key)) return false;
    if (this.expected.has(path)) return false;
    if (totalSize > PREVIEW_MAX_BYTES) {
      this._clearPreview(key);
      return true;
    }
    this._clearPreview(key, content);
    return true;
  }

  /** Take a preview's chunk; false when a real transfer owns it. */
  private _acceptPreviewChunk(
    deviceId: string,
    chunk: { path: string; totalSize: number; offset: number; content: Uint8Array },
  ): boolean {
    const key = `${deviceId}\n${chunk.path}`;
    const preview = this.previews.get(key);
    if (!preview) return false;
    if (this.incoming.has(key)) return false;
    if (
      !Number.isSafeInteger(chunk.totalSize) ||
      chunk.totalSize <= 0 ||
      chunk.totalSize > PREVIEW_MAX_BYTES ||
      !Number.isSafeInteger(chunk.offset) ||
      chunk.offset < 0 ||
      chunk.offset + chunk.content.byteLength > chunk.totalSize
    ) {
      this._clearPreview(key);
      return true;
    }
    if (chunk.offset === 0 || preview.totalSize !== chunk.totalSize) {
      preview.totalSize = chunk.totalSize;
      preview.received = 0;
      preview.data = new Uint8Array(chunk.totalSize);
    }
    if (!preview.data || chunk.offset !== preview.received) {
      this._clearPreview(key);
      return true;
    }
    preview.data.set(chunk.content, chunk.offset);
    preview.received += chunk.content.byteLength;
    if (preview.received >= chunk.totalSize) {
      this._clearPreview(key, preview.data);
    }
    return true;
  }  /** Files asked of this peer that have not arrived yet. */
  waitingFrom(deviceId: string): number {
    const now = Date.now();
    let n = 0;
    for (const e of this.expected.values()) {
      if (e.from === deviceId && now - e.at < BinaryFileSyncService.EXPECT_FOR_MS) n++;
    }
    return n;
  }

  /** Send a file to a specific peer (not broadcast) */
  /**
   * Sends our file to one peer. `base` is the version the peer is thought to
   * have, so it replaces only that; `madeAt` is when this version was made,
   * when known better than the file's modified time.
   */
  async sendFileToPeer(deviceId: string, path: string, opts: { base?: string; madeAt?: number } = {}): Promise<void> {
    const externalStat = this.external?.isExternal(path) ? await this.external.stat(path) : null;
    const file = this.external?.isExternal(path) ? null : this.vault.getAbstractFileByPath(path);
    if (!externalStat && !(file instanceof TFile)) return;

    // Outside the folder the peer (or this device) syncs: not read, not sent.
    if (!this._peerTakes(deviceId, path)) return;
    const size = externalStat?.size ?? (file as TFile).stat.size;
    // The peer said it would refuse a file this large: it is not sent.
    if (this._overPeerLimit(deviceId, size)) return;
    if (size > CHUNKED_FILE_THRESHOLD) {
      // Read when its turn comes (see _queueTransfer); `madeAt` belongs to
      // the version seen now, so it is dropped if the file changes before.
      const seenMtime = externalStat?.mtime ?? (file as TFile).stat.mtime;
      this._queueTransfer(deviceId, path, () => this._readOutgoing(path, opts, seenMtime));
      return;
    }
    const out = await this._readOutgoing(path, opts);
    if (!out) return;
    if (out.content.byteLength > CHUNKED_FILE_THRESHOLD) {
      this._queueTransfer(deviceId, path, async () => out);
      return;
    }
    this._sendMessage(deviceId, path, encodeFileData({ path, content: out.content, mtime: out.mtime, ...out.info }));
    if (out.info.hash) this.onFileSentCb?.(deviceId, path, out.info.hash);
    this._logPushDone(deviceId, path, out.content.byteLength, out.info.hash, "single", Date.now());
  }

  /**
   * Whether a path lies in what the connection with this peer carries (see
   * ConnectionManager.peerAccepts). The connection drops anything else as
   * well; checking here first spares reading a file that would not go.
   */
  private _peerTakes(deviceId: string, path: string): boolean {
    return this.connectionManager.peerAccepts?.(deviceId, path) ?? true;
  }

  /** Whether a peer said it takes no file of this size (see maxReceiveMB). */
  private _overPeerLimit(deviceId: string, size: number): boolean {
    const limit = this.connectionManager.peerReceiveLimit?.(deviceId) ?? 0;
    return limit > 0 && size > limit;
  }

  /** Resolves once every queued large transfer has finished (tests). */
  async outgoingIdle(): Promise<void> {
    while (this.outgoing.size > 0) {
      await Promise.all([...this.outgoing.values()]);
    }
  }

  /** Build metadata list of all non-text files in the vault and external roots */
  async buildBinaryFileList(): Promise<FileMeta[]> {
    const files = this.vault.getFiles();
    const result: FileMeta[] = [];

    for (const file of files) {
      const data = await this.vault.readBinary(file);
      const hash = await computeFileHash(data);
      result.push({
        path: file.path,
        hash,
        mtime: file.stat.mtime,
        size: file.stat.size,
        isTextFile: false,
      });
    }

    if (this.external) {
      for (const meta of await this.external.scan()) {
        result.push({ ...meta, isTextFile: false });
      }
    }

    return result;
  }

  // ─── Private ────────────────────────────────────────────

  private async _sendFile(deviceId: string, path: string): Promise<void> {
    const external = this.external?.isExternal(path) ? await this.external.stat(path) : null;
    const file = external ? null : this.vault.getAbstractFileByPath(path);
    if (!external && !(file instanceof TFile)) {
      logger.warn(`Requested file not found: ${path}`);
      return;
    }
    // A large file is queued, not awaited: this runs in the peer's message
    // queue, which must not wait the minutes a large transfer can take.
    await this.sendFileToPeer(deviceId, path);
  }

  /**
   * Drop partially received files from a peer that went away, with their
   * temporary files, and the large transfers still queued for it.
   */
  dropIncoming(deviceId: string): void {
    for (const [key, entry] of this.incoming) {
      if (!key.startsWith(`${deviceId}\n`)) continue;
      this.incoming.delete(key);
      if (entry.tempPath) void this._removeTemp(entry.tempPath);
    }
    this._clearRequests(deviceId);
    if (this.outgoing.has(deviceId)) {
      this.outgoingEpoch.set(deviceId, (this.outgoingEpoch.get(deviceId) ?? 0) + 1);
    }
  }

  private async _readOutgoing(
    path: string,
    opts: { base?: string; madeAt?: number },
    seenMtime?: number,
  ): Promise<OutgoingFile | null> {
    const externalData = await this.external?.read(path).catch(() => null);
    let content: Uint8Array;
    let mtime: number;
    if (externalData) {
      content = externalData.bytes;
      mtime = externalData.mtime;
    } else {
      const file = this.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return null;
      try {
        content = new Uint8Array(await this.vault.readBinary(file));
      } catch (err) {
        // Renamed or deleted while it was read, e.g. for another peer whose
        // messages are handled alongside: nothing to send under this name.
        // Thrown, it ended the whole file list exchange that sent it.
        if (this.vault.getAbstractFileByPath(path) !== file) return null;
        throw err;
      }
      mtime = file.stat.mtime;
    }
    const hash = await computeFileHash(toExactArrayBuffer(content));
    const madeAt = seenMtime === undefined || seenMtime === mtime ? opts.madeAt : undefined;
    const info: FileVersionInfo = { hash, madeAt: madeAt ?? mtime };
    if (opts.base) info.base = opts.base;
    return { content, mtime, info };
  }

  /**
   * Send one message about a file. While a large transfer of the same file
   * to this peer is queued or running, the message waits behind it, so an
   * older version cannot arrive after a newer one.
   */
  private _sendMessage(deviceId: string, path: string, msg: Uint8Array): void {
    if (this.outgoingPaths.has(`${deviceId}\n${path}`)) {
      void this._enqueue(deviceId, path, async () => this.connectionManager.sendTo(deviceId, msg));
    } else {
      this.connectionManager.sendTo(deviceId, msg);
    }
  }

  /**
   * Send a large file as FILE_CHUNK messages (a single message over ~100 MiB
   * is refused by the ws library and closes the connection). The chunks go
   * out paced by what the connection still has to send (see
   * ConnectionManager.sendToPaced), each built only when it can go.
   */
  private _queueTransfer(deviceId: string, path: string, load: () => Promise<OutgoingFile | null>): void {
    const epoch = this.outgoingEpoch.get(deviceId) ?? 0;
    void this._enqueue(deviceId, path, async () => {
      if ((this.outgoingEpoch.get(deviceId) ?? 0) !== epoch || !this.connectionManager.isConnectedTo(deviceId)) return;
      const out = await load();
      if (!out) return;
      const startedAt = Date.now();
      const total = out.content.byteLength;
      const peer = this.peerLabelCb(deviceId);
      const chunkCount = Math.ceil(total / CHUNK_SIZE);
      this.gate.log.record({
        op: "push:start",
        path,
        peer,
        after: out.info.hash ? { hash: out.info.hash, size: total } : { size: total },
        data: {
          size: total,
          hash: out.info.hash,
          base: out.info.base,
          madeAt: out.info.madeAt,
          chunks: chunkCount,
          mode: "chunked",
        },
        msg: `${(total / (1024 * 1024)).toFixed(1)} MB in ${chunkCount} chunk(s)`,
      });
      if (out.info.hash) this.onFileSentCb?.(deviceId, path, out.info.hash);
      let sentBytes = 0;
      let blocks = 0;
      const frames = this._chunkFrames(path, out, (sent, offset, bytes) => {
        sentBytes = sent;
        blocks++;
        // Per-chunk progress, like the reference's `push:block`.
        this.gate.log.record({
          op: "push:block",
          path,
          peer,
          data: {
            sent,
            total,
            offset,
            bytes,
            block: blocks,
            blocks: chunkCount,
            percent: Math.min(100, Math.round((sent / total) * 100)),
          },
        });
      });
      const sent = await this.connectionManager.sendToPaced(deviceId, frames);
      const elapsed = Date.now() - startedAt;
      if (sent) {
        this.gate.log.record({
          op: "push:done",
          path,
          peer,
          after: out.info.hash ? { hash: out.info.hash, size: total } : { size: total },
          data: {
            mode: "chunked",
            size: total,
            hash: out.info.hash,
            chunks: chunkCount,
            blocks,
            ms: elapsed,
            mbps: elapsed > 0 ? Math.round((total / (1024 * 1024)) / (elapsed / 1000) * 100) / 100 : undefined,
          },
          ms: elapsed,
          msg: `${blocks}/${chunkCount} chunk(s) sent`,
        });
      } else {
        logger.info(`Stopped sending ${path} to ${deviceId}: the peer disconnected`);
        this.gate.log.record({
          op: "push:done",
          level: "warn",
          path,
          peer,
          data: {
            mode: "chunked",
            size: total,
            sent: sentBytes,
            blocks,
            chunks: chunkCount,
            percent: total > 0 ? Math.min(100, Math.round((sentBytes / total) * 100)) : 0,
            ms: elapsed,
          },
          ms: elapsed,
          msg: "stopped: the peer disconnected",
        });
      }
    });
  }

  private _enqueue(deviceId: string, path: string, task: () => Promise<void>): Promise<void> {
    const key = `${deviceId}\n${path}`;
    this.outgoingPaths.set(key, (this.outgoingPaths.get(key) ?? 0) + 1);
    const run = (this.outgoing.get(deviceId) ?? Promise.resolve())
      .then(task)
      .catch((err) => logger.error(`Failed to send ${path} to ${deviceId}:`, err))
      .finally(() => {
        const left = (this.outgoingPaths.get(key) ?? 1) - 1;
        if (left > 0) this.outgoingPaths.set(key, left);
        else this.outgoingPaths.delete(key);
        if (this.outgoing.get(deviceId) === run) this.outgoing.delete(deviceId);
      });
    this.outgoing.set(deviceId, run);
    return run;
  }

  private *_chunkFrames(
    path: string,
    out: OutgoingFile,
    onSent?: (sentBytes: number, offset: number, bytes: number) => void,
  ): Generator<Uint8Array> {
    const { content, mtime, info } = out;
    for (let offset = 0; offset < content.byteLength; offset += CHUNK_SIZE) {
      const end = Math.min(offset + CHUNK_SIZE, content.byteLength);
      yield encodeFileChunk({
        path,
        mtime,
        totalSize: content.byteLength,
        offset,
        content: content.subarray(offset, end),
        ...(offset === 0 ? info : {}),
      });
      // Resumed once the consumer has handed this frame to the socket.
      onSent?.(end, offset, end - offset);
    }
  }

  /** A one-frame push finished; chunked pushes log `push:start` / `push:block` / `push:done` instead. */
  private _logPushDone(
    deviceId: string,
    path: string,
    size: number,
    hash: string | undefined,
    mode: string,
    startedAt: number,
    extra: Record<string, unknown> = {},
  ): void {
    const elapsed = Math.max(0, Date.now() - startedAt);
    this.gate.log.record({
      op: "push:done",
      path,
      peer: this.peerLabelCb(deviceId),
      after: hash ? { hash, size } : { size },
      data: { mode, size, hash, ms: elapsed, ...extra },
      ms: elapsed,
      msg: "sent in one message",
    });
  }

  /** Store-side completion of a received file (single message, chunked on desktop, or external root). */
  private _logPullDone(
    path: string,
    deviceId: string | undefined,
    size: number,
    hash: string,
    mode: string,
    verified: boolean,
    startedAt: number,
    info: FileVersionInfo,
  ): void {
    const elapsed = Math.max(0, Date.now() - startedAt);
    this.gate.log.record({
      op: "pull:done",
      path,
      peer: deviceId ? this.peerLabelCb(deviceId) : undefined,
      after: { hash, size },
      data: {
        mode,
        size,
        hash,
        verified,
        base: info.base,
        madeAt: info.madeAt,
        ms: elapsed,
        mbps: elapsed > 0 ? Math.round((size / (1024 * 1024)) / (elapsed / 1000) * 100) / 100 : undefined,
      },
      ms: elapsed,
      msg: verified ? "stored; hash verified" : "stored",
    });
  }

  /**
   * Refuse a file over this device's receive limit (maxReceiveMB), before
   * any of it is kept. Logged once per version of the file.
   */
  private _refuseTooLarge(deviceId: string, path: string, size: number, hash?: string): boolean {
    const limit = this.connectionManager.receiveLimitBytes?.() ?? 0;
    if (!limit || size <= limit) return false;
    const key = `${path}\n${hash ?? size}`;
    if (!this.refusedLarge.has(key)) {
      this.refusedLarge.add(key);
      const mb = (n: number) => Math.round((n / (1024 * 1024)) * 10) / 10;
      const msg = `${mb(size)} MB is over this device's limit of ${mb(limit)} MB for received files; not taken`;
      logger.warn(`${path}: ${msg}`);
      this.gate.log.record({ op: "skip", level: "warn", path, peer: this.peerLabelCb(deviceId), rule: "too-large", msg });
    }
    // It will not arrive, so it is not waited for.
    if (this.expected.get(path)?.from === deviceId) this.expected.delete(path);
    return true;
  }

  /** The adapter, when it can receive into a temporary file; null keeps chunks in memory. */
  private _tempAdapter(): TempAdapter | null {
    const adapter = (this.vault as unknown as { adapter?: Partial<TempAdapter> }).adapter;
    if (
      adapter &&
      typeof adapter.appendBinary === "function" &&
      typeof adapter.writeBinary === "function" &&
      typeof adapter.readBinary === "function" &&
      typeof adapter.remove === "function" &&
      typeof adapter.exists === "function" &&
      typeof adapter.mkdir === "function"
    ) {
      return adapter as TempAdapter;
    }
    return null;
  }

  /** Remove temporary files left by an earlier run (the app quit mid-transfer). */
  private async _cleanIncoming(): Promise<void> {
    const adapter = (this.vault as unknown as { adapter?: Partial<TempAdapter> }).adapter;
    if (!adapter?.list || !adapter.remove || !adapter.exists) return;
    try {
      if (!(await adapter.exists(INCOMING_DIR))) return;
      const { files } = await adapter.list(INCOMING_DIR);
      for (const file of files) await adapter.remove(file).catch(() => undefined);
    } catch (err) {
      logger.debug("Could not clean up partly received files:", err);
    }
  }

  private async _removeTemp(path: string): Promise<void> {
    try {
      const adapter = this._tempAdapter();
      if (adapter && (await adapter.exists(path))) await adapter.remove(path);
    } catch (err) {
      logger.debug(`Could not remove ${path}:`, err);
    }
  }

  private async _newTempPath(adapter: TempAdapter, deviceId: string): Promise<string> {
    if (!(await adapter.exists(INCOMING_DIR))) await adapter.mkdir(INCOMING_DIR);
    // Named after the peer only for reading; the device ID comes from the network.
    const peer = deviceId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
    return `${INCOMING_DIR}/${peer}-${Date.now().toString(36)}-${++this.tempSeq}.part`;
  }

  private _discardIncoming(key: string, releaseRequest = true): void {
    const entry = this.incoming.get(key);
    if (!entry) return;
    this.incoming.delete(key);
    if (entry.tempPath) void this._removeTemp(entry.tempPath);
    // Chunks never touch the vault file until the transfer is complete, so
    // dropping one leaves nothing behind but the temporary file removed above.
    if (releaseRequest) {
      const at = key.indexOf("\n");
      if (at > 0) this._finishRequest(key.slice(0, at), entry.path);
    }
  }

  /**
   * Take one chunk of a large file. Chunks are written to a temporary file as
   * they come (where the adapter can append), so a large file is not held in
   * memory while it arrives; once all are there, the file is checked against
   * the hash the peer sent and only then goes the way of any received file.
   */
  private async _receiveChunk(
    deviceId: string,
    chunk: { path: string; mtime: number; totalSize: number; offset: number; content: Uint8Array } & FileVersionInfo,
  ): Promise<void> {
    await this.incomingCleaned;
    const key = `${deviceId}\n${chunk.path}`;
    const { totalSize, offset, content } = chunk;
    if (
      !Number.isSafeInteger(totalSize) || totalSize <= 0 || totalSize > MAX_SYNC_FILE_SIZE ||
      !Number.isSafeInteger(offset) || offset < 0 || offset + content.byteLength > totalSize
    ) {
      logger.warn(`Ignoring malformed file chunk for ${chunk.path}`);
      this._discardIncoming(key);
      return;
    }

    let entry = this.incoming.get(key);
    if (offset === 0) {
      // A new transfer of this file starts (a stale partial one is dropped).
      this._discardIncoming(key, false);
      if (this._refuseTooLarge(deviceId, chunk.path, totalSize, chunk.hash)) return;

      // Chunks always go to a temporary file first, on the phone as on the
      // desktop. Writing them straight into the vault file made a
      // half-received Word/PPT/SVG look like a new local version: a crash left
      // it there for good, and while it was being written the file lists saw
      // it change chunk by chunk and pulled it to the other device, which
      // overwrote the complete copy there. The temporary file only becomes
      // the vault file once every chunk is in and the hash matches.
      const adapter = this._tempAdapter();
      let tempPath: string | null = null;
      if (adapter) {
        try {
          tempPath = await this._newTempPath(adapter, deviceId);
        } catch (err) {
          logger.warn(`Could not make a temporary file for ${chunk.path}; receiving it in memory:`, err);
        }
      }
      entry = {
        path: chunk.path,
        mtime: chunk.mtime,
        totalSize,
        received: 0,
        tempPath,
        data: tempPath ? null : new Uint8Array(totalSize),
        hasher: sha256.create(),
        hash: chunk.hash,
        base: chunk.base,
        madeAt: chunk.madeAt,
        startedAt: Date.now(),
      };
      this.incoming.set(key, entry);
      // The counterpart of `push:start`: what this large transfer is about to bring.
      const chunkCount = Math.ceil(totalSize / CHUNK_SIZE);
      this.gate.log.record({
        op: "pull:start",
        path: chunk.path,
        peer: this.peerLabelCb(deviceId),
        after: chunk.hash ? { hash: chunk.hash, size: totalSize } : { size: totalSize },
        data: {
          size: totalSize,
          hash: chunk.hash,
          base: chunk.base,
          madeAt: chunk.madeAt,
          chunks: chunkCount,
          mode: tempPath ? "staged" : "memory",
        },
        msg: `${(totalSize / (1024 * 1024)).toFixed(1)} MB in ${chunkCount} chunk(s)`,
      });
    } else if (!entry || entry.totalSize !== totalSize) {
      // The rest of a transfer that was dropped, refused or never started.
      return;
    }
    if (offset !== entry.received) {
      logger.warn(`Out-of-order chunk for ${chunk.path}; dropping transfer`);
      this._discardIncoming(key);
      return;
    }

    try {
      if (entry.tempPath) {
        const adapter = this._tempAdapter()!;
        const bytes = toExactArrayBuffer(content);
        // The first chunk replaces whatever a file of that name held.
        if (offset === 0) await adapter.writeBinary(entry.tempPath, bytes);
        else await adapter.appendBinary(entry.tempPath, bytes);
      } else {
        entry.data!.set(content, offset);
      }
      entry.hasher?.update(content);
    } catch (err) {
      logger.warn(`Could not write a received part of ${chunk.path}; dropping transfer:`, err);
      if (this.incoming.get(key) === entry) this._discardIncoming(key);
      else if (entry.tempPath) await this._removeTemp(entry.tempPath);
      return;
    }
    if (this.incoming.get(key) !== entry) {
      // Dropped while the chunk was being written (the peer disconnected).
      if (entry.tempPath) await this._removeTemp(entry.tempPath);
      return;
    }
    entry.received += content.byteLength;
    // Per-chunk progress, like the reference's `push:block`: enough to see a
    // stalled or restarted transfer, its pace, and which chunk went wrong.
    this.gate.log.record({
      op: "pull:block",
      path: chunk.path,
      peer: this.peerLabelCb(deviceId),
      data: {
        received: entry.received,
        total: totalSize,
        bytes: content.byteLength,
        offset,
        percent: Math.min(100, Math.round((entry.received / totalSize) * 100)),
        blocks: Math.floor(entry.received / CHUNK_SIZE),
      },
    });
    if (entry.received < totalSize) return;

    this.incoming.delete(key);
    // The phone cannot read a 60 MB temporary file back into the WebView, so
    // there the checked file is put in place with native copies and the
    // callback is handed no bytes. The desktop keeps reading it back whole.
    if (entry.tempPath && Platform.isMobile) {
      try {
        const hash = bytesToHex(entry.hasher!.digest());
        await this._commitStagedFile(entry, deviceId, hash);
      } catch (err) {
        logger.error(`Failed to store the received ${entry.path}:`, err);
        this.gate.failed("write", entry.path, { peer: this.peerLabelCb(deviceId), rule: "live-write" }, err);
        if (entry.tempPath) await this._removeTemp(entry.tempPath);
      } finally {
        this._finishRequest(deviceId, entry.path);
      }
      return;
    }
    let whole: Uint8Array;
    let buffer: ArrayBuffer;
    try {
      if (entry.tempPath) {
        buffer = await this._tempAdapter()!.readBinary(entry.tempPath);
        whole = new Uint8Array(buffer);
      } else {
        whole = entry.data!;
        buffer = whole.buffer as ArrayBuffer;
      }
    } catch (err) {
      logger.warn(`Could not read back the received ${chunk.path}:`, err);
      return;
    } finally {
      if (entry.tempPath) await this._removeTemp(entry.tempPath);
    }
    if (whole.byteLength !== totalSize) {
      logger.warn(`Received ${chunk.path} has ${whole.byteLength} bytes, not ${totalSize}; discarded`);
      return;
    }
    const hash = await computeFileHash(buffer);
    if (entry.hash && entry.hash !== hash) {
      const msg = "the received file does not match the hash the peer sent; discarded";
      logger.warn(`${chunk.path}: ${msg}`);
      this.gate.log.record({ op: "skip", level: "warn", path: chunk.path, peer: this.peerLabelCb(deviceId), rule: "bad-hash", after: { hash, size: totalSize }, msg });
      return;
    }
    await this._receiveFile(entry.path, whole, entry.mtime, deviceId, entry, hash, entry.startedAt);
  }

  /**
   * Put a fully received temporary file in place on the phone without reading
   * its bytes back into the WebView. The hash was taken while the chunks
   * were written; the old copy is kept with a native copy until the new one
   * is in, and the vault file's cached size and time are brought in line
   * with what is on disk.
   */
  private async _commitStagedFile(entry: IncomingFile, deviceId: string, hash: string): Promise<void> {
    const path = entry.path;
    const adapter = this._tempAdapter();
    const temp = entry.tempPath!;
    const ctx: OpContext = { peer: this.peerLabelCb(deviceId), rule: "live-write" };
    const drop = (): Promise<void> => this._removeTemp(temp);

    if (!adapter?.copy || this.external?.isExternal(path)) {
      await drop();
      return;
    }
    if (entry.received !== entry.totalSize) {
      await drop();
      return;
    }
    if (entry.hash && entry.hash !== hash) {
      const msg = "the received file does not match the hash the peer sent; discarded";
      logger.warn(`${path}: ${msg}`);
      await drop();
      this.gate.log.record({ op: "skip", level: "warn", path, peer: this.peerLabelCb(deviceId), rule: "bad-hash", after: { hash, size: entry.totalSize }, msg });
      return;
    }
    if (this.isDeletedCb?.(path, hash)) {
      await drop();
      return;
    }

    let expected = this.expected.get(path);
    if (expected && Date.now() - expected.at >= BinaryFileSyncService.EXPECT_FOR_MS) {
      this.expected.delete(path);
      expected = undefined;
    }
    if (expected) ctx.rule = expected.hash ? "binary-newer" : "remote-only";

    const existing = this.vault.getAbstractFileByPath(path);
    if (existing && !(existing instanceof TFile)) {
      await drop();
      return;
    }
    const file: TFile | null = existing instanceof TFile ? existing : null;
    const currentHash = file ? this.lookupHashCb?.(path) ?? null : null;
    const actual = file ? { hash: currentHash ?? undefined, size: file.stat.size } : null;

    if (expected) {
      if (expected.hash === null) {
        if (file) {
          this.gate.preconditionFailed("overwrite", path, ctx, undefined, actual, "a file appeared here while the peer's version was on its way");
          await drop();
          return;
        }
      } else {
        // The bytes were chosen to replace the version we had when the
        // request went out; changed here since, both sides changed it.
        const unchanged = file
          ? (currentHash !== null ? currentHash === expected.hash : file.stat.mtime <= expected.at)
          : false;
        if (!unchanged) {
          this.gate.preconditionFailed("overwrite", path, ctx, expected.hash, actual, "changed here while the peer's version was on its way");
          await drop();
          return;
        }
      }
    } else if (file) {
      // Sent live, not asked for: replace only a version the sender's change
      // is known to replace. Without a known hash the change is refused; the
      // next file list settles the two versions the usual way.
      if (entry.base) {
        if (currentHash === null || currentHash !== entry.base) {
          this.gate.preconditionFailed("overwrite", path, ctx, entry.base, actual, "the peer changed a version this device had already changed");
          await drop();
          return;
        }
      } else if (currentHash === null || this.isOwnVersionCb?.(path, currentHash)) {
        this.gate.preconditionFailed("overwrite", path, ctx, undefined, actual, "changed here, and the peer did not say which version it replaces");
        await drop();
        return;
      }
    } else if (this.canCreateCb && !(await this.canCreateCb(path))) {
      await drop();
      return;
    }

    // Keep the old bytes with a native copy until the new file is in place.
    let backupPath: string | null = null;
    if (file) {
      try {
        backupPath = await this._newTempPath(adapter, deviceId);
        await adapter.copy(path, backupPath);
      } catch (err) {
        logger.warn(`Could not keep the old ${path} before replacing it; leaving it as it is:`, err);
        if (backupPath) await this._removeTemp(backupPath);
        await drop();
        return;
      }
    }

    let created: TFile | null = null;
    try {
      await ensureVaultParentFolder(this.vault, path, (folder) => this.onRemoteFolderMadeCb?.(folder));
      if (file) {
        // Marked right before the write, so its modify event is not echoed
        // back to the peer as a local edit.
        this.onRemoteFileWrittenCb?.(path, "write");
        await adapter.copy(temp, path);
      } else {
        // Register the file with the vault first (an empty placeholder is a
        // tiny bridge message), then put the received bytes in place natively.
        this.onRemoteFileWrittenCb?.(path, "write");
        created = await this.vault.createBinary(path, new ArrayBuffer(0), mtimeOption(entry.madeAt ?? entry.mtime));
        this.onRemoteFileWrittenCb?.(path, "write");
        try {
          await adapter.copy(temp, path);
        } catch (err) {
          // An adapter that cannot copy over an existing file: move the
          // staged file into place and let the vault pick it up from disk.
          logger.warn(`Could not copy the staged file over the new placeholder ${path}; moving it into place:`, err);
          await this.vault.delete(created).catch(() => undefined);
          created = null;
          this.onRemoteFileWrittenCb?.(path, "write");
          await adapter.rename(temp, path);
          for (let i = 0; i < 40; i++) {
            const found = this.vault.getAbstractFileByPath(path);
            if (found instanceof TFile) {
              created = found;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        }
      }

      const target = created ?? file;
      // The copy changed the bytes behind Obsidian's back; keep the cached
      // stat in step with what is on disk. The file system's own mtime is
      // taken when it can be read: the hash remembered for this file is tied
      // to it, and a hash look-up that misses would read the 50 MB file whole.
      let diskStat: { size: number; mtime: number } | null = null;
      try {
        const st = await adapter.stat?.(path);
        if (st && typeof st.mtime === "number" && typeof st.size === "number") diskStat = st;
      } catch { /* fall back to what the transfer said */ }
      if (target) {
        try {
          target.stat.size = diskStat?.size ?? entry.totalSize;
          target.stat.mtime = diskStat?.mtime ?? entry.madeAt ?? entry.mtime;
        } catch { /* stat is read-only in some hosts; the next scan refreshes it */ }
      }

      if (expected) this.expected.delete(path);
      if (backupPath) await this._removeTemp(backupPath);
      await drop();
      this.gate.applied(
        "overwrite",
        path,
        ctx,
        actual ?? undefined,
        { hash, size: entry.totalSize },
        undefined,
        "received in chunks into a staging file, then moved into place",
      );
      const elapsed = Date.now() - entry.startedAt;
      this.gate.log.record({
        op: "pull:done",
        path,
        peer: this.peerLabelCb(deviceId),
        after: { hash, size: entry.totalSize },
        data: {
          mode: "staged",
          chunks: Math.ceil(entry.totalSize / CHUNK_SIZE),
          size: entry.totalSize,
          verified: !!entry.hash,
          reused: !!file,
          ms: elapsed,
          mbps: elapsed > 0 ? Math.round((entry.totalSize / (1024 * 1024)) / (elapsed / 1000) * 100) / 100 : undefined,
        },
        ms: elapsed,
        msg: entry.hash ? "stored into place; hash verified" : "stored into place",
      });
      await this.onRemoteFileStoredCb?.(path, hash, new Uint8Array(0), deviceId, entry, !file);
      logger.debug(`Received binary file in chunks: ${path}`);
    } catch (err) {
      logger.warn(`Staged write of ${path} failed:`, err);
      if (backupPath) await this._restoreDirectBackup(path, backupPath);
      else if (created && this.vault.getAbstractFileByPath(path) === created) {
        await this.vault.delete(created).catch(() => undefined);
      }
      await drop();
      this.gate.failed("write", path, ctx, err);
    }
  }


  /** Copy the kept old bytes back when putting a received file in place failed, then drop the copy. */
  private async _restoreDirectBackup(path: string, backupPath: string): Promise<void> {
    const adapter = this._tempAdapter();
    try {
      if (!adapter?.copy || !(await adapter.exists(backupPath))) return;
      await adapter.copy(backupPath, path);
    } catch (err) {
      logger.error(`Could not put the old ${path} back from ${backupPath}:`, err);
      try {
        if (adapter) {
          if (await adapter.exists(path)) await adapter.remove(path);
          await adapter.copy(backupPath, path);
        }
      } catch (again) {
        logger.error(`The old ${path} is still in ${backupPath}:`, again);
      }
    } finally {
      await this._removeTemp(backupPath);
    }
  }

  /** Files being written from a peer, so that two peers' copies of one file are taken in turn. */
  private receiving = new Map<string, Promise<void>>();

  /**
   * Two peers can send the same file at once (each answers a file list).
   * Taken together, both saw no file here and the second create failed
   * ("already exists"); taken in turn, the second sees the first's copy.
   */
  private _receiveFile(
    path: string,
    content: Uint8Array,
    mtime: number,
    fromDeviceId?: string,
    info: FileVersionInfo = {},
    knownHash?: string,
    startedAt?: number,
  ): Promise<void> {
    const previous = this.receiving.get(path) ?? Promise.resolve();
    const run = previous.then(() => this._receiveFileNow(path, content, mtime, fromDeviceId, info, knownHash, startedAt));
    if (fromDeviceId) {
      // Whether it was written or refused, this request is over: the next
      // queued file may go now.
      void run.then(
        () => this._finishRequest(fromDeviceId, path),
        () => this._finishRequest(fromDeviceId, path),
      );
    }
    const tail = run.catch(() => undefined);
    this.receiving.set(path, tail);
    void tail.then(() => {
      if (this.receiving.get(path) === tail) this.receiving.delete(path);
    });
    return run;
  }

  private async _receiveExternalFileNow(
    path: string,
    content: Uint8Array,
    _mtime: number,
    fromDeviceId?: string,
    info: FileVersionInfo = {},
    knownHash?: string,
  ): Promise<void> {
    const external = this.external;
    if (!external) return;
    const ctx: OpContext = {
      peer: fromDeviceId ? this.peerLabelCb(fromDeviceId) : undefined,
      rule: "external-binary",
    };
    let expected = this.expected.get(path);
    if (expected && Date.now() - expected.at >= BinaryFileSyncService.EXPECT_FOR_MS) {
      this.expected.delete(path);
      expected = undefined;
    }
    try {
      const existing = await external.stat(path);
      const current = existing ? await external.read(path) : null;
      const currentContent = current?.bytes ?? null;
      if (currentContent && this._isSameBinary(currentContent, content)) {
        if (expected) this.expected.delete(path);
        await this.onRemoteFileStoredCb?.(path, knownHash ?? info.hash ?? "", content, fromDeviceId, info, false);
        return;
      }
      const hash = knownHash ?? await computeFileHash(toExactArrayBuffer(content));
      if (info.hash && info.hash !== hash) {
        this.gate.failed("receive", path, ctx, new Error("content does not match the hash the peer sent"));
        return;
      }
      const currentHash = currentContent ? await computeFileHash(toExactArrayBuffer(currentContent)) : null;
      const actual = currentContent ? { hash: currentHash!, size: currentContent.byteLength } : null;
      if (!existing && this.isDeletedCb?.(path, hash)) return;
      if (expected && currentHash !== expected.hash) {
        this.gate.preconditionFailed("overwrite", path, ctx, expected.hash ?? undefined, actual, "changed here while the peer's version was on its way");
        return;
      }
      if (!expected && info.base && currentHash && currentHash !== info.base) {
        this.gate.preconditionFailed("overwrite", path, ctx, info.base, actual, "the peer changed a version this device had already changed");
        return;
      }
      if (!expected && !info.base && currentHash && this.isOwnVersionCb?.(path, currentHash)) {
        this.gate.preconditionFailed("overwrite", path, ctx, undefined, actual, "changed here, and the peer did not say which version it replaces");
        return;
      }
      if (!existing && this.canCreateCb && !(await this.canCreateCb(path))) return;
      let kept: { id: string; hash?: string } | null = null;
      if (currentContent) {
        kept = await this.gate.keepOld(path, currentContent, "remote-file-overwrite", ctx);
        if (!kept) return;
        this.onBackupCreatedCb?.(path, kept.id, "remote-file-overwrite");
      }
      if (expected) this.expected.delete(path);
      this.onRemoteFileWrittenCb?.(path, "write", content);
      await external.write(path, content);
      this.gate.applied("overwrite", path, ctx, actual ?? undefined, { hash, size: content.byteLength }, kept?.hash ?? kept?.id);
      this._logPullDone(path, fromDeviceId, content.byteLength, hash, "external", !!info.hash, Date.now(), info);
      await this.onRemoteFileStoredCb?.(path, hash, content, fromDeviceId, info, !existing);
      logger.debug(`Received external binary file: ${path}`);
    } catch (err) {
      this.gate.failed("write", path, ctx, err);
      logger.error(`Failed to write external file ${path}:`, err);
    }
  }

  private async _receiveFileNow(
    path: string,
    content: Uint8Array,
    mtime: number,
    fromDeviceId?: string,
    info: FileVersionInfo = {},
    /** The content's hash when the caller has just computed it (a large file). */
    knownHash?: string,
    /** When the transfer began, for `pull:done.ms` (a chunked file starts at its first chunk). */
    startedAt?: number,
  ): Promise<void> {
    if (this.external?.isExternal(path)) {
      return this._receiveExternalFileNow(path, content, mtime, fromDeviceId, info, knownHash);
    }
    const receivedAt = Date.now();
    const ctx: OpContext = {
      peer: fromDeviceId ? this.peerLabelCb(fromDeviceId) : undefined,
      rule: "binary-newer",
    };
    // Kept until the file is written, not taken by the first arrival: a
    // refused answer can be followed by another (the request went out
    // after each file list), which must be refused too.
    let expected = this.expected.get(path);
    if (expected && Date.now() - expected.at >= BinaryFileSyncService.EXPECT_FOR_MS) {
      this.expected.delete(path);
      expected = undefined;
    }
    if (expected) {
      ctx.rule = expected.hash ? "binary-newer" : "remote-only";
    } else {
      ctx.rule = "live-write";
    }
    try {
      const existing = this.vault.getAbstractFileByPath(path);
      const currentContent = existing instanceof TFile
        ? new Uint8Array(await this.vault.readBinary(existing))
        : null;
      // Text files come this way when they are new and empty (an empty note
      // has no CRDT content to send), or when either copy is not plain UTF-8
      // (see isPlainUtf8). Otherwise an existing note's content is synced
      // through its CRDT document, never overwritten here. A text-ext file
      // above TEXT_CRDT_MAX_BYTES on either side is synced as bytes.
      const textSync = this.isTextPath(path, Math.max(content.byteLength, currentContent?.byteLength ?? 0));
      if (currentContent && textSync && isPlainUtf8(content) && isPlainUtf8(currentContent)) return;
      const hash = knownHash ?? await computeFileHash(toExactArrayBuffer(content));
      if (info.hash && info.hash !== hash) {
        this.gate.failed("receive", path, ctx, new Error("content does not match the hash the peer sent"));
        return;
      }
      // Already here as it is: rewriting it would only change its mtime,
      // and a file sent as bytes would be sent back by its modify event.
      if (currentContent && this._isSameBinary(currentContent, content)) {
        if (expected) this.expected.delete(path);
        await this.onRemoteFileStoredCb?.(path, hash, content, fromDeviceId, info, false);
        return;
      }
      // A peer that has not yet seen our deletion may still send the file
      // as it was when we deleted it; that must not bring it back.
      if (!existing && this.isDeletedCb?.(path, hash)) {
        return;
      }
      const currentHash = currentContent ? await computeFileHash(toExactArrayBuffer(currentContent)) : null;
      const actual = currentContent ? { hash: currentHash!, size: currentContent.byteLength } : null;
      // The peer's version was chosen over the one we had then; it changed
      // here since (or was made here): both sides changed it.
      if (expected && currentHash !== expected.hash) {
        this.gate.preconditionFailed("overwrite", path, ctx, expected.hash ?? undefined, actual, "changed here while the peer's version was on its way");
        return;
      }
      // Sent as a change of a version we no longer have: changed here too.
      if (!expected && info.base && currentHash && currentHash !== info.base) {
        this.gate.preconditionFailed("overwrite", path, ctx, info.base, actual, "the peer changed a version this device had already changed");
        return;
      }
      // Sent with no version it replaces, and not asked for, while our copy
      // is a version no peer is known to have: the sender knows no version
      // the two share (one both devices made under the same name, or one it
      // had sent us before we changed it), and ours was made or changed
      // here. Replaced, it was left in the version store only; the file
      // lists settle it, keeping the losing version as a visible conflict
      // copy (see SyncCoordinator._settleBinaryConflict).
      if (!expected && !info.base && currentHash && this.isOwnVersionCb?.(path, currentHash)) {
        this.gate.preconditionFailed("overwrite", path, ctx, undefined, actual, "changed here, and the peer did not say which version it replaces");
        return;
      }
      if (!existing && this.canCreateCb && !(await this.canCreateCb(path))) return;
      if (existing instanceof TFile && currentContent) {
        const kept = await this.gate.keepOld(path, currentContent, "remote-file-overwrite", ctx);
        if (!kept) {
          logger.error(`Aborting remote overwrite for ${path}: conflict backup unavailable`);
          return;
        }
        this.onBackupCreatedCb?.(path, kept.id, "remote-file-overwrite");
        // Keeping the old version takes a while on a phone; a change made
        // here meanwhile is not what was kept, and would be written over
        // with no copy left. Checked again, as a deletion is (see
        // _deleteFileNow): left as it is, it is sent as a change of the
        // version peers have, and the file lists settle the two.
        const now = this.vault.getAbstractFileByPath(path) === existing
          ? new Uint8Array(await this.vault.readBinary(existing))
          : null;
        if (!now || !this._isSameBinary(now, currentContent)) {
          this.gate.preconditionFailed("overwrite", path, ctx, currentHash ?? undefined, actual, "changed here while its old version was kept");
          return;
        }
        if (expected) this.expected.delete(path);
        // Marked only now, so that the change above is not taken for this
        // write's own modify event (and not sent).
        this.onRemoteFileWrittenCb?.(path, "write", content);
        await this.vault.modifyBinary(existing, toExactArrayBuffer(content), mtimeOption(info.madeAt ?? mtime));
        this.gate.applied("overwrite", path, ctx, actual ?? undefined, { hash, size: content.byteLength }, kept.hash ?? kept.id);
      } else {
        if (expected) this.expected.delete(path);
        // Mark remote write BEFORE modifying vault to prevent echo-back
        this.onRemoteFileWrittenCb?.(path, "write", content);
        await ensureVaultParentFolder(this.vault, path, (folder) => this.onRemoteFolderMadeCb?.(folder));
        await this.vault.createBinary(path, toExactArrayBuffer(content), mtimeOption(info.madeAt ?? mtime));
      }
      this._logPullDone(
        path,
        fromDeviceId,
        content.byteLength,
        hash,
        startedAt !== undefined ? "chunked" : "single",
        !!info.hash,
        startedAt ?? receivedAt,
        info,
      );
      await this.onRemoteFileStoredCb?.(path, hash, content, fromDeviceId, info, !existing);
      logger.debug(`Received binary file: ${path}`);
    } catch (err) {
      this.gate.failed("write", path, ctx, err);
      logger.error(`Failed to write binary file ${path}:`, err);
    }
  }

  /**
   * Apply a peer's live deletion. Our copy goes only when it is the one the
   * peer deleted: the same bytes, an older version of an attachment that
   * the peer had too before it changed and deleted it (see
   * setOlderCopyCheck), or for a note, nothing the peer had not seen (see
   * setNoteDeletePrecondition). Otherwise it is kept, and the file lists
   * are compared again, where the peer gets it back.
   */
  async applyIncomingDelete(deviceId: string, del: FileDeletePayload, admit = true): Promise<boolean> {
    const ctx: OpContext = {
      peer: this.peerLabelCb(deviceId),
      rule: del.movedTo ? "live-rename" : "live-delete",
    };
    if (del.movedTo) {
      let expectHash = del.hash;
      if (del.hash) {
        const file = this.vault.getAbstractFileByPath(del.path);
        if (!(file instanceof TFile)) return false;
        const hash = await computeFileHash(await this.vault.readBinary(file));
        if (hash !== del.hash) {
          // An older version of the file the peer moved on goes too: the
          // file is under its new name. Asked like any deletion (the
          // breaker lets moves through: the file lives on).
          if (!this.isOlderCopyCb?.(deviceId, del.path, hash)) return false;
          if (admit && this.admitDeleteCb && !this.admitDeleteCb(deviceId, del)) return false;
          expectHash = hash;
        }
      }
      return this._deleteFile(del.path, { expectHash, checkDoc: !!del.hash, movedTo: del.movedTo, ctx });
    }
    // The same deletion comes from each peer: wait for one already under
    // way, which leaves nothing for this one to do.
    await this.deleting.get(del.path)?.catch(() => false);
    // A file removed while it was read (by the trash, or the user) is gone.
    const snap = await this._snapshotForDelete(del.path);
    if (!snap) return false;
    if (admit && this.admitDeleteCb && !this.admitDeleteCb(deviceId, del)) return false;
    let ok: boolean | undefined;
    let checkDoc = true;
    if (this.isTextPath(del.path, snap.bytes.byteLength) && isPlainUtf8(snap.bytes) && this.notePreconditionCb) {
      ok = await this.notePreconditionCb(del.path, del, snap.hash);
      // Approved from the note's history, not its bytes: what the doc holds
      // beyond the disk is what the peer deleted.
      if (ok) checkDoc = false;
    }
    if (ok === undefined) {
      const older = !this.isTextPath(del.path, snap.bytes.byteLength) && Array.isArray(del.older) && del.older.includes(snap.hash);
      ok = !!del.hash && (del.hash === snap.hash || older || !!this.isOlderCopyCb?.(deviceId, del.path, snap.hash));
    }
    if (!ok) {
      // The peer deleted a version that is not the one here: this device
      // changed the file since. The deletion is refused and the file kept;
      // the two sides of the conflict are recorded as such.
      this.deleteConflictCb?.(del.path, ctx.peer);
      this.gate.preconditionFailed(
        "delete",
        del.path,
        ctx,
        del.hash,
        { hash: snap.hash, size: snap.bytes.byteLength },
        del.hash ? "changed here since the peer deleted it" : "the peer did not say what it deleted",
      );
      return false;
    }
    // The deleting device's time is kept as the deletion's own (see
    // TombstoneStore.revive).
    const record: Tombstone | undefined = typeof del.deletedAt === "number"
      ? { path: del.path, deletedAt: del.deletedAt, hash: del.hash }
      : undefined;
    if (record && Array.isArray(del.older)) record.older = del.older;
    const deleted = await this._deleteFile(del.path, { expectHash: snap.hash, checkDoc, record, ctx });
    // Passed on to the other peers, as edits are (see SyncCoordinator):
    // a device connected only through this one would otherwise get a
    // new note made under the name before it knew the old one was gone,
    // and keep the old one as a conflict copy. Only when this message
    // deleted the file here, so the message does not go round.
    if (deleted && !this.vault.getAbstractFileByPath(del.path)) {
      // An older copy deleted here goes with the message (see
      // Tombstone.older): a peer with the same copy deletes it too.
      const older = !this.isTextPath(del.path, snap.bytes.byteLength) && del.hash && snap.hash !== del.hash
        ? olderHashes([...(Array.isArray(del.older) ? del.older : []), snap.hash], del.hash)
        : undefined;
      const msg = encodeFileDelete(older ? { ...del, older } : del);
      for (const peerId of this.connectionManager.getConnectedPeerIds()) {
        if (peerId !== deviceId) this.connectionManager.sendTo(peerId, msg);
      }
    }
    return deleted;
  }

  /**
   * Delete a file a peer deleted while this device was away. `record` is
   * the peer's deletion record, kept as this device's own in the same step.
   * `expectHash` is the hash the decision saw: a copy changed since is kept.
   */
  async applyRemoteDelete(
    path: string,
    record?: Tombstone,
    expectHash?: string,
    ctx: OpContext = { rule: "tombstone-covers" },
  ): Promise<boolean> {
    if (!this.isAllowedPath(path)) return false;
    return this._deleteFile(path, { expectHash, checkDoc: true, movedTo: record?.movedTo, record, ctx });
  }

  /**
   * Delete a file, its old version kept first. With `expectHash`, only that
   * exact copy is deleted: the file may change while it is kept.
   */
  private _deleteFile(path: string, opts: DeleteOptions): Promise<boolean> {
    // One deletion of a path at a time. The same deletion comes from each
    // peer (one passes on what another sent), and a tree sync may apply it
    // too; each peer's messages are handled apart, so on a slow device all
    // of them found the file still there, and backed it up and deleted it
    // once each. Taken in turn, the later ones find it gone.
    const run = (this.deleting.get(path) ?? Promise.resolve(false))
      .catch(() => false)
      .then(() => this._deleteFileNow(path, opts));
    this.deleting.set(path, run);
    const forget = () => {
      if (this.deleting.get(path) === run) this.deleting.delete(path);
    };
    run.then(forget, forget);
    return run;
  }

  /** Snapshot for a deletion: vault through ApplyGate, external through its router. */
  private async _snapshotForDelete(
    path: string,
  ): Promise<{ file: TFile | null; bytes: Uint8Array; hash: string } | null> {
    if (!this.external?.isExternal(path)) return this.gate.snapshot(path).catch(() => null);
    const data = await this.external.read(path).catch(() => null);
    if (!data) return null;
    return {
      file: null,
      bytes: data.bytes,
      hash: await computeFileHash(toExactArrayBuffer(data.bytes)),
    };
  }

  /** See _deleteFile; returns whether the file was deleted. */
  private async _deleteFileNow(path: string, opts: DeleteOptions): Promise<boolean> {
    if (this.external?.isExternal(path)) {
      const { expectHash, movedTo, record, ctx } = opts;
      const data = await this.external.read(path).catch(() => null);
      if (!data) return false;
      const before = { hash: await computeFileHash(toExactArrayBuffer(data.bytes)), size: data.bytes.byteLength };
      if (expectHash && before.hash !== expectHash) {
        this.gate.preconditionFailed("delete", path, ctx, expectHash, before, "changed here since the deletion was decided");
        return false;
      }
      try {
        const kept = await this.gate.keepOld(path, data.bytes, "remote-file-delete", ctx);
        if (!kept) return false;
        this.onBackupCreatedCb?.(path, kept.id, "remote-file-delete");
        this.onRemoteFileWrittenCb?.(path, "delete");
        await this.external.remove(path);
        this.gate.applied(movedTo ? "rename" : "delete", path, ctx, before, undefined, kept.hash ?? kept.id, movedTo ? `moved to ${movedTo}` : undefined);
        await this.onRemoteFileDeletedCb?.(path, movedTo, record, ctx.peer, before.hash);
        logger.debug(`Deleted external file: ${path}`);
        return true;
      } catch (err) {
        this.gate.failed("delete", path, ctx, err);
        logger.error(`Failed to delete external file ${path}:`, err);
        return false;
      }
    }
    const { expectHash, movedTo, record, ctx } = opts;
    // Renamed to another case of its own name: where the storage does not
    // tell the two apart, deleting the old name would delete the renamed
    // file itself. The rename is followed instead.
    if (movedTo && isCaseVariant(path, movedTo)) {
      if (!this.vault.getAbstractFileByPath(movedTo)) await this._renameFile(path, movedTo, ctx);
      return false;
    }
    const file = this.vault.getAbstractFileByPath(path);
    if (!file) return false;
    let before: { hash: string; size: number } | undefined;
    let version: string | undefined;
    try {
      if (file instanceof TFile) {
        const currentContent = new Uint8Array(await this.vault.readBinary(file));
        before = { hash: await computeFileHash(toExactArrayBuffer(currentContent)), size: currentContent.byteLength };
        if (expectHash && before.hash !== expectHash) {
          this.gate.preconditionFailed("delete", path, ctx, expectHash, before, "changed here since the deletion was decided");
          return false;
        }
        const kept = await this.gate.keepOld(path, currentContent, "remote-file-delete", ctx);
        if (!kept) {
          logger.error(`Aborting remote delete for ${path}: conflict backup unavailable`);
          return false;
        }
        version = kept.hash ?? kept.id;
        // Routine, once per file of a bulk delete; the sync log lists it.
        logger.debug(`Kept ${path} before a remote delete`);
        this.onBackupCreatedCb?.(path, kept.id, "remote-file-delete");
      }
      // Obsidian moves the file object itself on rename: if the file was
      // renamed while it was backed up, it is no longer this path's file.
      if (file.path !== path) {
        logger.warn(`Not deleting ${path}: it was renamed to ${file.path}`);
        return false;
      }
      if (expectHash && file instanceof TFile && !(await this._isCopy(file, path, expectHash, opts.checkDoc))) {
        this.gate.preconditionFailed("delete", path, ctx, expectHash, before ?? null, "changed while its old version was kept");
        return false;
      }
      this.onRemoteFileWrittenCb?.(path, "delete");
      await this.gate.remove(file);
      this.gate.applied(movedTo ? "rename" : "delete", path, ctx, before, undefined, version, movedTo ? `moved to ${movedTo}` : undefined);
      await this.onRemoteFileDeletedCb?.(path, movedTo, record, ctx.peer, before?.hash);
      logger.debug(`Deleted file: ${path}`);
      return true;
    } catch (err) {
      this.gate.failed("delete", path, ctx, err);
      logger.error(`Failed to delete ${path}:`, err);
      return false;
    }
  }

  private async _isCopy(file: TFile, path: string, hash: string, checkDoc = true): Promise<boolean> {
    if ((await computeFileHash(await this.vault.readBinary(file))) !== hash) return false;
    if (checkDoc && (await this.holdsOtherContentCb?.(path, hash))) return false;
    // Checked again: it may have been renamed meanwhile.
    return file.path === path;
  }

  private async _renameFile(oldPath: string, newPath: string, ctx: OpContext = { rule: "live-rename" }): Promise<void> {
    if (oldPath === newPath) return;
    if (this.external?.isExternal(oldPath) && this.external.isExternal(newPath)) {
      const oldData = await this.external.read(oldPath).catch(() => null);
      if (!oldData) {
        await this.onRemoteFileRenamedCb?.(oldPath, newPath);
        return;
      }
      try {
        const target = await this.external.read(newPath).catch(() => null);
        let kept: { id: string; hash?: string } | null = null;
        if (target) {
          kept = await this.gate.keepOld(newPath, target.bytes, "remote-file-rename-overwrite", ctx);
          if (!kept) return;
          this.onBackupCreatedCb?.(newPath, kept.id, "remote-file-rename-overwrite");
        }
        this.onRemoteFileWrittenCb?.(oldPath, "rename");
        this.onRemoteFileWrittenCb?.(newPath, "rename");
        await this.external.rename(oldPath, newPath);
        this.gate.applied("rename", oldPath, ctx, undefined, { hash: await computeFileHash(toExactArrayBuffer(oldData.bytes)), size: oldData.bytes.byteLength }, kept?.hash ?? kept?.id, `renamed to ${newPath}`);
        await this.onRemoteFileRenamedCb?.(oldPath, newPath);
        return;
      } catch (err) {
        this.gate.failed("rename", oldPath, ctx, err);
        return;
      }
    }

    const file = this.vault.getAbstractFileByPath(oldPath);
    if (!file) {
      await this.onRemoteFileRenamedCb?.(oldPath, newPath);
      logger.debug(
        `Recorded rename intent without source file: ${oldPath} → ${newPath}`,
      );
      return;
    }

    const existingTarget = this.vault.getAbstractFileByPath(newPath);
    let version: string | undefined;
    let before: { hash: string; size: number } | undefined;
    if (existingTarget instanceof TFile) {
      const currentTargetContent = new Uint8Array(
        await this.vault.readBinary(existingTarget),
      );
      before = { hash: await computeFileHash(toExactArrayBuffer(currentTargetContent)), size: currentTargetContent.byteLength };
      const kept = await this.gate.keepOld(newPath, currentTargetContent, "remote-file-rename-overwrite", ctx);
      if (!kept) {
        logger.error(
          `Aborting remote rename ${oldPath} -> ${newPath}: target backup unavailable`,
        );
        return;
      }
      version = kept.hash ?? kept.id;
      this.onBackupCreatedCb?.(
        newPath,
        kept.id,
        "remote-file-rename-overwrite",
      );
    }

    try {
      this.onRemoteFileWrittenCb?.(oldPath, "rename");
      this.onRemoteFileWrittenCb?.(newPath, "rename");
      await ensureVaultParentFolder(this.vault, newPath, (folder) => this.onRemoteFolderMadeCb?.(folder));
      if (!(file instanceof TFile)) await this.vault.rename(file, newPath);
      else await this.renameInVault(file, newPath);
    } catch (err) {
      this.gate.failed("rename", newPath, ctx, err);
      throw err;
    }
    this.gate.applied("rename", newPath, ctx, before, undefined, version, `from ${oldPath}`);
    await this.onRemoteFileRenamedCb?.(oldPath, newPath);
    logger.debug(`Renamed file: ${oldPath} → ${newPath}`);
  }

  /**
   * Rename a file for a peer. A rename that only changes the case of the
   * name fails where the storage does not tell such names apart (Android):
   * the new name counts as taken, by the file itself. It is then done in two
   * steps, through a temporary name.
   */
  async renameInVault(file: TFile, newPath: string): Promise<void> {
    const oldPath = file.path;
    if (!isCaseVariant(oldPath, newPath)) {
      await this.vault.rename(file, newPath);
      return;
    }
    try {
      await this.vault.rename(file, newPath);
      return;
    } catch (err) {
      if (file.path !== oldPath) throw err;
      logger.debug(`Renaming ${oldPath} -> ${newPath} through a temporary name:`, err);
    }
    const slash = newPath.lastIndexOf("/");
    const dot = newPath.lastIndexOf(".");
    const extAt = dot > slash ? dot : newPath.length;
    const temp = `${newPath.slice(0, extAt)}.lvs-rename-${Date.now().toString(36)}${newPath.slice(extAt)}`;
    this.onRemoteFileWrittenCb?.(temp, "rename");
    await this.vault.rename(file, temp);
    try {
      await this.vault.rename(file, newPath);
    } catch (err) {
      this.onRemoteFileWrittenCb?.(oldPath, "rename");
      await this.vault.rename(file, oldPath).catch(() => undefined);
      throw err;
    }
  }

  private _isSameBinary(left: Uint8Array, right: Uint8Array): boolean {
    if (left.byteLength !== right.byteLength) return false;
    for (let i = 0; i < left.byteLength; i++) {
      if (left[i] !== right[i]) return false;
    }
    return true;
  }
}

/**
 * Copy exactly the bytes of a view. `view.buffer` alone may be a larger shared
 * buffer (Node's ws hands out Buffers that are slices of one chunk).
 */
interface DeleteOptions {
  /** Delete only a copy with this hash. */
  expectHash?: string;
  /** Also keep the file when its note holds content beyond the disk. */
  checkDoc?: boolean;
  movedTo?: string;
  record?: Tombstone;
  ctx: OpContext;
}


/** SHA-256 digest bytes as the lowercase hex string used everywhere else. */
function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Keeps the version's own time on the written file (Obsidian 1.x DataWriteOptions). */
function mtimeOption(mtime: number | undefined): { mtime: number } | undefined {
  return typeof mtime === "number" && Number.isFinite(mtime) && mtime > 0 ? { mtime } : undefined;
}

function toExactArrayBuffer(view: Uint8Array): ArrayBuffer {
  return view.buffer.slice(
    view.byteOffset,
    view.byteOffset + view.byteLength,
  ) as ArrayBuffer;
}
