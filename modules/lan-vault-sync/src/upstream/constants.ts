export const PLUGIN_ID = "lan-vault-sync";
export const PLUGIN_NAME = "LAN Vault Sync";

/** Range for randomly assigned WebSocket port on first install (IANA dynamic/private range). */
export const WS_PORT_MIN = 49200;
export const WS_PORT_MAX = 65000;
export const DISCOVERY_PORT = 53713;
export const DISCOVERY_INTERVAL_MS = 5000;
export const DEVICE_TIMEOUT_MS = 15000;

export const SYNC_VIEW_TYPE = "lan-vault-sync-view";
export const SYNC_UNSYNCED_VIEW_TYPE = "lan-vault-sync-unsynced-view";

export const TEXT_EXTENSIONS = new Set([
  "md",
  "txt",
  "css",
  "js",
  "ts",
  "json",
  "yaml",
  "yml",
  "xml",
  "html",
  "htm",
  "csv",
  "svg",
  "tex",
  "bib",
  "py",
  "rb",
  "sh",
  "bash",
  "zsh",
  "fish",
  "c",
  "cpp",
  "h",
  "hpp",
  "java",
  "kt",
  "rs",
  "go",
  "toml",
  "ini",
  "cfg",
  "conf",
  "properties",
  "markdown",
  "mdown",
  "mkdn",
  "mdwn",
]);

/*
 * Where sync keeps its state: the plugin's folder in the vault's config
 * folder, which the user can rename (Vault.configDir). They are set by
 * setConfigDir when the plugin loads, before anything reads them.
 */
/** The plugin's folder, e.g. .obsidian/plugins/lan-vault-sync. */
export let PLUGIN_STATE_DIR = "";
export let CRDT_STATE_DIR = "";
export let CONFLICT_BACKUP_DIR = "";
export let TOMBSTONE_FILE = "";
/** Files put back after they were deleted; see TombstoneStore.revive. */
export let REVIVED_FILE = "";
/** Files and their hashes as of the last time sync ran. */
export let FILE_INDEX_FILE = "";
/** Cached per-file hashes, so a large vault's first file list is cheap after a restart. */
export let HASH_CACHE_FILE = "";
/**
 * Per peer and note, the content this device last had in common with that
 * peer (see FileMeta.agreed), and times learned for notes' versions (see
 * FileMeta.madeAt).
 */
export let AGREED_HASHES_FILE = "";
export let SYNC_LOG_FILE_PATH = "";
export let SYNC_HISTORY_FILE_PATH = "";
export let SYNC_HISTORY_ARCHIVE_DIR = "";
/** Set once old sync-log entries were folded into the history. */
export let SYNC_HISTORY_BACKFILL_FILE = "";

/** Points the paths above at the vault's config folder. */
export function setConfigDir(configDir: string): void {
  PLUGIN_STATE_DIR = `${configDir}/plugins/${PLUGIN_ID}`;
  CRDT_STATE_DIR = `${PLUGIN_STATE_DIR}/crdt-state`;
  CONFLICT_BACKUP_DIR = `${PLUGIN_STATE_DIR}/conflicts`;
  TOMBSTONE_FILE = `${PLUGIN_STATE_DIR}/deleted-files.json`;
  REVIVED_FILE = `${PLUGIN_STATE_DIR}/revived-files.json`;
  FILE_INDEX_FILE = `${PLUGIN_STATE_DIR}/synced-files.json`;
  HASH_CACHE_FILE = `${PLUGIN_STATE_DIR}/hash-cache.json`;
  AGREED_HASHES_FILE = `${PLUGIN_STATE_DIR}/agreed-files.json`;
  SYNC_LOG_FILE_PATH = `${PLUGIN_STATE_DIR}/sync-log.json`;
  SYNC_HISTORY_FILE_PATH = `${PLUGIN_STATE_DIR}/sync-history.json`;
  SYNC_HISTORY_ARCHIVE_DIR = `${PLUGIN_STATE_DIR}/history/archive`;
  SYNC_HISTORY_BACKFILL_FILE = `${PLUGIN_STATE_DIR}/sync-history.backfilled`;
}
/** How long a deletion is remembered for peers that were offline. */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const MAX_ACTIVE_DOCS = 50;
export const DEBOUNCE_MS = 200;
export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 30000;
/** Binary files larger than this are sent in FILE_CHUNK messages. A single
 *  message must stay well below the ws library's 100 MiB payload limit, and
 *  well below what a phone's JSON bridge can take in one piece (a whole-file
 *  message is base64, about 1.34× the file, decoded into a Java string). */
export const CHUNKED_FILE_THRESHOLD = 4 * 1024 * 1024; // 4 MB
export const CHUNK_SIZE = 1024 * 1024; // 1 MB per FILE_CHUNK message
/**
 * Text files larger than this are synced as bytes, in chunks, like an
 * attachment, instead of through the CRDT text channel. A note's text goes
 * to a peer as one message and is written through the app's JSON bridge in
 * one piece: a 30–70 MB SVG or CSV crashed a phone's WebView with an
 * OutOfMemoryError. Real notes stay far below this (the largest here is
 * ~1.5 MB); anything bigger is data, not something edited as text.
 */
export const TEXT_CRDT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
/** Largest binary file accepted from a peer. */
export const MAX_SYNC_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB
/**
 * A large file's chunks are handed to the socket only while less than this
 * waits to be sent to that peer. Queueing them all at once kept the whole
 * file in memory twice (plain and encrypted) until a slow phone took it.
 */
export const SEND_BUFFER_LIMIT = 4 * 1024 * 1024; // 4 MB
/** How often a paced send looks again at what the socket still has to send. */
export const SEND_PACE_POLL_MS = 20;
/**
 * Where a large file's chunks are written as they arrive, until the whole
 * file is there and matches its hash. Starts with a dot, so it is not synced.
 */
export const INCOMING_DIR = ".lan-vault-sync/incoming";
/** Default limit for files received on a phone, in MB (desktops have none). */
export const PHONE_MAX_RECEIVE_MB = 200;

/**
 * Ping cadence, and how many pings a peer may miss before it is dropped.
 * A large vault's first file-list build can occupy the main thread for
 * minutes; 30s × 10 keeps the connection alive through that scan instead of
 * tearing it down halfway and starting over.
 */
export const WS_PING_INTERVAL_MS = 30000;

/**
 * Version of the sync protocol. Devices only connect when theirs match.
 * 1: plain messages (plugin 0.3 and older, which send no version).
 * 2: encrypted messages, CRDT digests in the file list.
 * 3: deletions say what was deleted; files say which version they replace;
 *    pings carry the clock (plugin 0.5).
 */
export const PROTOCOL_VERSION = 3;

export const SYNC_LOG_VIEW_TYPE = "lan-vault-sync-log-view";
export const SYNC_HISTORY_VIEW_TYPE = "lan-vault-sync-history-view";
export const SYNC_SCOPE_VIEW_TYPE = "lan-vault-sync-scope-view";
export const MAX_SYNC_LOG_ENTRIES = 500;
/** History sessions kept for the panel. */
export const MAX_SYNC_HISTORY_SESSIONS = 200;
/** Changes closer together than this belong to one sync session. */
export const SYNC_HISTORY_SESSION_GAP_MS = 2 * 60 * 1000;
