/**
 * Sync-participation dots for the virtual document tree.
 *
 * The tree is a low layer and must not import lan-vault-sync or easy-sync.
 * Both modules publish live instances in the host plugin's `live` map, so the
 * row renderer asks them at paint time. Each module answers scope-only
 * questions (no file reads, no hashes), which keeps the tree's virtualized
 * row painting cheap.
 */
import type { App } from "obsidian";

export type TreeSyncStatus = {
  lan: boolean;
  onedrive: boolean;
};

const HOST_PLUGIN_ID = "obsidian-my-obsidian";

function liveModuleOf(app: App, id: string): unknown {
  const table = (app as unknown as {
    plugins?: { plugins?: Record<string, unknown> };
  } | null | undefined)?.plugins?.plugins;
  const host = table?.[HOST_PLUGIN_ID] as
    | { live?: Map<string, unknown> }
    | undefined;
  return host?.live?.get?.(id);
}

type ScopeAnswer = (path: string, isFolder: boolean, size?: number) => boolean;

function scopeAnswerOf(module: unknown): ScopeAnswer | null {
  const answer = (module as { isPathInSyncScope?: unknown } | undefined)
    ?.isPathInSyncScope;
  // The provider method reads its own settings/caches through `this`; passing
  // it around detached silently makes every scope query false (caught below).
  return typeof answer === "function"
    ? (answer as ScopeAnswer).bind(module)
    : null;
}

/** Which sync systems claim this vault path. Missing modules count as off. */
export function getTreeSyncStatus(
  app: App,
  path: string,
  isDir: boolean,
  size = 0,
): TreeSyncStatus {
  const normalized = path.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) return { lan: false, onedrive: false };
  const lan = scopeAnswerOf(liveModuleOf(app, "lan-vault-sync"));
  const onedrive = scopeAnswerOf(liveModuleOf(app, "easy-sync"));
  let lanOn = false;
  let onedriveOn = false;
  try {
    lanOn = lan?.(normalized, isDir, size) === true;
  } catch {
    /* a module that is still starting up must not break the tree */
  }
  try {
    onedriveOn = onedrive?.(normalized, isDir, size) === true;
  } catch {
    /* same */
  }
  return { lan: lanOn, onedrive: onedriveOn };
}

/** True when the row has a right-side timestamp that already consumes the
 *  free space, so a dot can sit right after it instead of claiming `auto`. */
function hasRightMeta(row: HTMLElement): boolean {
  return !!row.querySelector(".logseq-mount-mtime");
}

/**
 * Append the small right-aligned dots. The tooltip text lives in
 * `data-vt-tip` and is painted by the tree's own tooltip layer; `aria-label`
 * is deliberately not used, or Obsidian adds its black native tooltip on top.
 * `data-sync` makes the state inspectable in tests.
 */
export function appendTreeSyncDots(
  row: HTMLElement,
  app: App,
  path: string,
  isDir: boolean,
  size = 0,
): void {
  const status = getTreeSyncStatus(app, path, isDir, size);
  const badges: Array<{ kind: "lan" | "onedrive"; title: string }> = [];
  if (status.lan) badges.push({ kind: "lan", title: "已在局域网同步" });
  if (status.onedrive) badges.push({ kind: "onedrive", title: "已在onedrive同步" });
  if (badges.length === 0) return;
  // 同步圆点自带自绘提示；行级 title 会和圆点提示叠成两层。
  // 名字的完整提示只留在名字本身上。
  const nameEl = row.querySelector<HTMLElement>(".logseq-mount-name");
  if (nameEl && row.hasAttribute("title")) {
    if (!nameEl.hasAttribute("data-vt-tip")) {
      nameEl.setAttribute("data-vt-tip", row.getAttribute("title") ?? "");
    }
    row.removeAttribute("title");
  }
  // Providers load at different times: a row may already have the OneDrive
  // dot when the LAN module becomes ready. Skip only the dot kind that is
  // already present, not the whole row.
  const existing = new Set(
    Array.from(row.querySelectorAll(".vault-sync-dot")).map(
      (dot) => dot.getAttribute("data-sync"),
    ),
  );
  const rightMeta = hasRightMeta(row);
  const hadAny = existing.size > 0;
  badges.forEach((badge, index) => {
    if (existing.has(badge.kind)) return;
    const dot = row.createSpan({
      cls: `vault-sync-dot is-${badge.kind}`,
      attr: {
        "data-vt-tip": badge.title,
        "data-sync": badge.kind,
        role: "img",
      },
    });
    // 视觉上是 6px 圆点；读屏名称放在视觉隐藏文本里，避免再挂 aria-label。
    dot.createSpan({ cls: "vt-sr-only", text: badge.title });
    dot.style.marginLeft = !rightMeta && !hadAny && index === 0 ? "auto" : "4px";
  });
}
