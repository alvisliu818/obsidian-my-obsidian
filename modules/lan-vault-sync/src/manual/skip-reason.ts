/**
 * 跳过原因归类（对齐思源版 lan-skip-reason）。
 *
 * 详细日志、计划面板和同步历史里会同时出现「超过单文件上限」「写入失败」
 * 「用户跳过」等完全不同性质的原因；统一归类后，状态行/历史/日志汇总用
 * 同一套口径展示，避免「跳过 25」看不出重点。
 */

export type LanSkipCategory =
  | "limit"
  | "write"
  | "tombstone"
  | "user"
  | "conflict"
  | "delete"
  | "read"
  | "baseline"
  | "other";

export interface LanSkipDetail {
  rel: string;
  reason: string;
}

export function lanSkipCategory(reason: string): LanSkipCategory {
  const s = String(reason || "");
  if (/超过(单文件)?上限|文件过大|too large/i.test(s)) return "limit";
  if (/墓碑|tombstone/i.test(s)) return "tombstone";
  if (/用户跳过|手动跳过/i.test(s)) return "user";
  // 「先判失败」：冲突副本的文件名里常带 (conflict xxx)，那是路径不是原因。
  if (/失败|错误|invalid file path|超时|timeout|中断|写入|上传|下载/i.test(s)) return "write";
  if (/冲突|conflict/i.test(s)) return "conflict";
  if (/仅补基线|补基线|两侧内容一致/.test(s)) return "baseline";
  if (/删除.*失败|remove.*fail|delete.*fail/i.test(s)) return "delete";
  if (/读取|read.*fail|ENOENT|EACCES/i.test(s)) return "read";
  return "other";
}

const LABELS: Record<LanSkipCategory, { zh: string; en: string }> = {
  limit: { zh: "超过单文件上限", en: "Size limit" },
  write: { zh: "写入/传输失败", en: "Write/transfer failed" },
  tombstone: { zh: "删除墓碑", en: "Delete tombstone" },
  user: { zh: "用户跳过", en: "Skipped by user" },
  conflict: { zh: "冲突", en: "Conflict" },
  delete: { zh: "删除失败", en: "Delete failed" },
  read: { zh: "读取失败", en: "Read failed" },
  baseline: { zh: "仅补基线", en: "Baseline only" },
  other: { zh: "其他", en: "Other" },
};

const SHORT_LABELS: Record<LanSkipCategory, { zh: string; en: string }> = {
  limit: { zh: "超限", en: "limit" },
  write: { zh: "失败", en: "failed" },
  tombstone: { zh: "墓碑", en: "tombstone" },
  user: { zh: "用户跳过", en: "user" },
  conflict: { zh: "冲突", en: "conflict" },
  delete: { zh: "删除失败", en: "delete" },
  read: { zh: "读取失败", en: "read" },
  baseline: { zh: "补基线", en: "baseline" },
  other: { zh: "其他", en: "other" },
};

const CATEGORY_ORDER: LanSkipCategory[] = [
  "write",
  "limit",
  "tombstone",
  "conflict",
  "delete",
  "read",
  "baseline",
  "user",
  "other",
];

function pickLang(language?: string): "zh" | "en" {
  return String(language ?? "zh").toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function lanSkipCategoryLabel(cat: LanSkipCategory, language = "zh"): string {
  return LABELS[cat]?.[pickLang(language)] ?? LABELS.other.zh;
}

export function lanSkipShortLabel(cat: LanSkipCategory, language = "zh"): string {
  return SHORT_LABELS[cat]?.[pickLang(language)] ?? SHORT_LABELS.other.zh;
}

/** 一组原因按类别计数：超过单文件上限 4 · 写入/传输失败 21 */
export function lanSkipCategorySummary(reasons: string[], language = "zh"): string {
  const counts = new Map<LanSkipCategory, number>();
  for (const reason of reasons) {
    const cat = lanSkipCategory(reason);
    counts.set(cat, (counts.get(cat) || 0) + 1);
  }
  return CATEGORY_ORDER
    .filter((cat) => counts.has(cat))
    .map((cat) => `${lanSkipCategoryLabel(cat, language)} ${counts.get(cat)}`)
    .join(" · ");
}

/** 状态行短摘要：失败 21 · 超限 4 */
export function lanSkipCompactSummary(reasons: string[], language = "zh"): string {
  const counts = new Map<LanSkipCategory, number>();
  for (const reason of reasons) {
    const cat = lanSkipCategory(reason);
    counts.set(cat, (counts.get(cat) || 0) + 1);
  }
  return CATEGORY_ORDER
    .filter((cat) => counts.has(cat))
    .map((cat) => `${lanSkipShortLabel(cat, language)} ${counts.get(cat)}`)
    .join(" · ");
}

const REASON_PREFIX =
  /^(推送失败|拉取失败|写入|读取|删除|超过|墓碑|用户跳过|当前文件后端|本地已删除|保留|仅拉取|仅推送|自动合并|冲突|校验|路径非法|重新上传|拉取未完成|未知|同步)/;

/** 把旧的 `路径(原因)` 整串拆开；路径本身可能带括号/中文括号。 */
export function splitSkipEntry(text: string): LanSkipDetail {
  const s = String(text || "");
  if (!s) return { rel: "", reason: "" };
  const closes = s.endsWith(")") || s.endsWith("）");
  if (closes) {
    for (let i = s.length - 2; i >= 0; i--) {
      const ch = s[i];
      if (ch !== "(" && ch !== "（") continue;
      const reason = s.slice(i + 1, -1).trim();
      if (!reason) continue;
      if (!REASON_PREFIX.test(reason)) continue;
      return { rel: s.slice(0, i), reason };
    }
    const m = /^(.*)\(([^()]*)\)$/.exec(s);
    if (m) return { rel: m[1], reason: m[2] };
  }
  const colon = /^(.*?):\s+(.+)$/.exec(s);
  if (colon && REASON_PREFIX.test(colon[2])) return { rel: colon[1], reason: colon[2] };
  return { rel: s, reason: "" };
}

/**
 * 合并一份报告/历史记录的跳过明细：
 * - 优先结构化 `skippedDetail`；
 * - 老记录只有 `skipped` 字符串时反解；
 * - 同一路径只保留一条（后出现的原因覆盖空原因）。
 */
export function normalizeSkipDetails(
  input: { skipped?: unknown; skippedDetail?: unknown; plan?: unknown } | null | undefined,
): LanSkipDetail[] {
  const out: LanSkipDetail[] = [];
  const index = new Map<string, number>();
  const put = (rel: string, reason: string): void => {
    const path = String(rel || "");
    if (!path) return;
    const why = String(reason || "");
    const at = index.get(path);
    if (at === undefined) {
      index.set(path, out.length);
      out.push({ rel: path, reason: why });
      return;
    }
    if (why && !out[at]!.reason) out[at]!.reason = why;
    else if (why && out[at]!.reason !== why) out[at]!.reason = why;
  };
  const detail = Array.isArray(input?.skippedDetail) ? input!.skippedDetail : [];
  for (const item of detail) {
    if (!item || typeof item !== "object") continue;
    const record = item as { rel?: unknown; reason?: unknown };
    put(String(record.rel || ""), String(record.reason || ""));
  }
  const list = Array.isArray(input?.skipped) ? input!.skipped : [];
  for (const raw of list) {
    const hit = splitSkipEntry(String(raw));
    put(hit.rel, hit.reason);
  }
  // 计划里的 skip 项没有进入 skipped 时也补上（预览计划/旧报告兼容）。
  const plan = Array.isArray(input?.plan) ? input!.plan : [];
  for (const raw of plan) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as { kind?: unknown; path?: unknown; reason?: unknown };
    if (item.kind !== "skip") continue;
    put(String(item.path || ""), String(item.reason || ""));
  }
  return out;
}
