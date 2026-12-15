/**
 * 局域网同步详细日志：逐文件/逐阶段环形缓冲 + 去重。
 *
 * 对齐思源版的 lan-detail-log：面板的「详细日志」弹窗实时订阅这里的事件，
 * 可按任务/级别/关键词过滤；同步主流程里的日志异常都不能影响同步。
 */

export type LanDetailLevel = "info" | "warn" | "error" | "block" | "net";

export interface LanDetailEntry {
  seq: number;
  at: number;
  taskId: string;
  level: LanDetailLevel;
  event: string;
  rel?: string;
  message: string;
  data?: Record<string, unknown>;
}

const MAX_ENTRIES = 20_000;
const SKIP_LOG_TTL_MS = 30 * 60 * 1000;

const ring: LanDetailEntry[] = [];
let seqCounter = 0;
let droppedEntries = 0;
const listeners = new Set<() => void>();
const skipSeen = new Map<string, number>();

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* 单个订阅者异常不影响别人 */
    }
  }
}

export function detailLog(
  taskId: string,
  level: LanDetailLevel,
  event: string,
  message: string,
  extra?: { rel?: string; data?: Record<string, unknown> },
): void {
  try {
    const entry: LanDetailEntry = {
      seq: ++seqCounter,
      at: Date.now(),
      taskId: String(taskId || ""),
      level,
      event,
      ...(extra?.rel ? { rel: extra.rel } : {}),
      message: String(message ?? ""),
      ...(extra?.data ? { data: { ...extra.data } } : {}),
    };
    ring.push(entry);
    if (ring.length > MAX_ENTRIES) {
      const cut = ring.length - MAX_ENTRIES;
      ring.splice(0, cut);
      droppedEntries += cut;
    }
    notify();
  } catch {
    /* 日志失败不影响同步 */
  }
}

/**
 * 同一批「超限/写入失败」会在计划与执行、连续多轮里重复出现：按
 * 任务+路径+原因 30 分钟内只详细记一次（每轮另有 summary 汇总）。
 */
export function logSkipOnce(
  taskId: string,
  rel: string,
  reason: string,
  event = "skip",
  data?: Record<string, unknown>,
): boolean {
  const now = Date.now();
  const key = `${taskId}\u0000${rel}\u0000${reason}`;
  const last = skipSeen.get(key) || 0;
  if (last && now - last < SKIP_LOG_TTL_MS) return false;
  skipSeen.set(key, now);
  if (skipSeen.size > 5000) {
    for (const [k, at] of skipSeen) {
      if (now - at >= SKIP_LOG_TTL_MS) skipSeen.delete(k);
      if (skipSeen.size <= 3000) break;
    }
  }
  detailLog(taskId, "warn", event, reason || "跳过", { rel, ...(data ? { data } : {}) });
  return true;
}

export interface DetailQuery {
  taskId?: string;
  since?: number;
  limit?: number;
  levels?: LanDetailLevel[];
  keyword?: string;
}

export function detailEntries(query: DetailQuery = {}): {
  entries: LanDetailEntry[];
  lastSeq: number;
  total: number;
  dropped: number;
} {
  const since = Number(query.since) || 0;
  const limit = Math.max(1, Math.min(Number(query.limit) || 1000, 20_000));
  const keyword = String(query.keyword || "").trim().toLowerCase();
  const levels = query.levels?.length ? new Set(query.levels) : null;
  const out: LanDetailEntry[] = [];
  for (let i = ring.length - 1; i >= 0; i--) {
    const entry = ring[i]!;
    if (since && entry.seq <= since) break;
    if (query.taskId && entry.taskId !== query.taskId) continue;
    if (levels && !levels.has(entry.level)) continue;
    if (keyword) {
      const haystack = `${entry.rel ?? ""} ${entry.event} ${entry.message} ${
        entry.data ? JSON.stringify(entry.data) : ""
      }`.toLowerCase();
      if (!haystack.includes(keyword)) continue;
    }
    out.push(entry);
    if (out.length >= limit) break;
  }
  return {
    entries: out,
    lastSeq: seqCounter,
    total: ring.length,
    dropped: droppedEntries,
  };
}

export function clearDetailLog(): void {
  ring.length = 0;
  droppedEntries = 0;
  seqCounter = 0;
  skipSeen.clear();
  notify();
}

export function subscribeDetailLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function detailAsText(entries: LanDetailEntry[]): string {
  return entries
    .map((entry) => {
      const time = new Date(entry.at).toISOString();
      const rel = entry.rel ? ` ${entry.rel}` : "";
      const data = entry.data ? ` ${JSON.stringify(entry.data)}` : "";
      return `${time} [${entry.level}] ${entry.taskId} ${entry.event}${rel} ${entry.message}${data}`;
    })
    .join("\n");
}
