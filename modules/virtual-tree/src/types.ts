/**
 * Core data types for the virtual document tree (虚拟文档树): mounts outside
 * the vault, the system "open with" list, and the media-viewer take-over
 * switches. Dependency-free (no obsidian / DOM) — unit-tested under plain
 * Node via vitest.
 *
 * 2026-10-27 模块拆分:这些类型原先住在 logseq 模块的 types.ts;挂载面板 /
 * 库外文件系统 / 查看器整体划给 virtual-tree 模块后随之搬家。与块编辑器相关的
 * 设置(externalBanner、externalCodeHybrid 等)仍归 logseq。
 */

import { PRESET_OPEN_WITH } from './features/openWith';
import { recentOpenFrom } from './panels/recentOpen';
import { favoritesFrom, type FavoriteEntry } from './features/favorites';
import { validRemotePath, remoteShortName, isRemotePath } from './features/remotePath';

/** Editor for out-of-vault markdown: Obsidian's native editor or the block editor. */
export type EditorChoice = 'logseq' | 'native';

/** How in-vault video files open: our enhanced player or Obsidian's bare preview. */
export type VideoOpenMode = 'player' | 'native';

/**
 * 聚集（树行右键「聚集到此」）的展示方式：
 *   - 'context'：保留目标的祖先链与兄弟组（默认，目标在树里的原位可见）；
 *   - 'subtree'：只显示聚集的那个条目与它的子树，目标的父级/兄弟都不展示。
 */
export type FocusMode = 'context' | 'subtree';

/** 库外未引用扫描的引用来源范围。 */
export type ExternalUnrefScope = 'folder' | 'parent' | 'grandparent' | 'all';

/**
 * One mount: a folder (or single file) shown as a tree in the mount panel.
 *
 * Nothing is copied anywhere — a mounted file is read from and written
 * back to where it actually lives. `include` / `exclude` are regular
 * expressions matched against the path relative to `path`.
 *
 * 三种形态：
 *   - kind 'external'（缺省，向后兼容）：库外条目，`path` 是绝对路径；
 *   - kind 'vault'（2026-11-03 库内挂载）：`path` 是库内相对路径（Obsidian 的
 *     TFile / TFolder path 形态，`/` 分隔）。库内条目直接走 vault API（打开走
 *     openFile、建删走 vault 事件与索引），不需要 rescan 定时器；
 *   - kind 'remote'（2026-11-14 远端挂载）：`path` 是虚拟路径 —— github:// /
 *     gitee://（Git 仓库某分支）或 bdpan://（百度网盘目录）。条目按前缀分发到
 *     各自的 API 后端；文件打开先落到本地工作副本（remoteWorkspace.ts），保存
 *     经 extFs 写钩子异步推回远端。
 *   - kind 'merged'（2026-12-02 合并挂载）：`sources` 是两个或多个**来源根**；
 *     可以是本地物理文件夹的绝对路径、`bdpan://` 百度网盘目录，或 `github://` /
 *     `gitee://` 远程 Git 仓库目录。树按相对路径把各来源的条目叠加成一个挂载
 *     项，物理文件不搬家、不复制。
 */
export type MountKind = 'external' | 'vault' | 'remote' | 'merged';

/**
 * 内置库根挂载的 id。面板默认渲染一个合成态的库根挂载（不在配置里）；
 * 用户对它做排序/固定/卸载时物化成 externalMounts 里的真实条目（同 id），
 * 之后与普通挂载走同一套机制。合成态与物化态共用 id，scan 缓存/展开
 * 状态因此无缝衔接。
 */
export const VAULT_ROOT_MOUNT_ID = '__vault_root__';

export interface ExternalMount {
  /** Stable id; also used as the link folder name, so it must be path-safe. */
  id: string;
  /** 'external'（缺省）= 库外绝对路径；'vault' = 库内相对路径。 */
  kind?: MountKind;
  /** Absolute Windows path (`D:\\notes`) or vault-relative path (`notes/inbox`). */
  path: string;
  /**
   * 合并挂载的来源根（至少两个）。本地来源是绝对路径；云端来源目前支持
   * `bdpan://` 百度网盘目录，以及 `github://` / `gitee://` 远程 Git 仓库目录。
   * `path` 等于第一个来源，供挂载 id、链接目录名等沿用单路径字段的旧逻辑
   * 使用；树读取/打开文件时必须按节点实际 abs 路由，不能拿 `path` 拼相对路径。
   */
  sources?: string[];
  /** Label shown in the panel; '' = use the folder's own name. */
  label: string;
  /** Only entries matching this survive. '' = keep everything. */
  include: string;
  /** Entries matching this are dropped even when they match `include`. '' = none. */
  exclude: string;
  /** Re-scan this mount every N seconds. 0 = manual only. */
  refreshSeconds: number;
  /** Hide the mount without deleting it. */
  enabled: boolean;
  /** Keep the mount at the top of the panel regardless of drag order. */
  pinned: boolean;
  /**
   * 嵌套挂载:宿主位置。设置后本挂载渲染在该位置之下(si-yuan 虚拟文档树
   * 的 MountItem.children 语义:显式嵌套挂载在前,宿主的真实内容在后),
   * 而不是面板顶层。宿主被卸载/停用时兜底渲染为顶层。
   *
   * 两种形态(以第一个 `/` 分隔,挂载 id 由 safeSegment 生成、不含 `/`):
   *   - `hostId`            挂到宿主挂载项的**根部**
   *   - `hostId/sub/dir`    挂到宿主内部某个**子文件夹**下
   *   - `hostId/file.md`    挂到宿主内部某个**文件**下
   * 于是挂载的文件或文件夹、以及它们下面的子文件或子文件夹,都可以再挂载。
   */
  attachTo?: string;
}

/**
 * Split an `attachTo` into the host mount id and the path inside that host.
 *
 * Mount ids are produced by `safeSegment` and so never contain a slash, which
 * makes the FIRST slash an unambiguous separator. An empty or malformed value
 * degrades to `hostRel: ''` (the host's own root) rather than throwing —
 * `data.json` is user-editable.
 */
export function mountHostOf(attachTo: string): { hostId: string; hostRel: string } {
  const slash = attachTo.indexOf('/');
  if (slash < 0) return { hostId: attachTo, hostRel: '' };
  return {
    hostId: attachTo.slice(0, slash),
    hostRel: attachTo.slice(slash + 1).replace(/^\/+/, '').replace(/\/+$/, ''),
  };
}

/** 库内挂载判定：kind 缺省 = 'external'（旧 data.json 无 kind 字段）。 */
export function isVaultMount(m: ExternalMount): boolean {
  return m.kind === 'vault';
}

/** 远端挂载判定（github:// / gitee:// / bdpan://）。 */
export function isRemoteMount(m: ExternalMount): boolean {
  return m.kind === 'remote';
}

/** 合并挂载判定：两个以上物理文件夹叠加成一个虚拟挂载项。 */
export function isMergedMount(m: ExternalMount): boolean {
  return m.kind === 'merged';
}

/**
 * 合并挂载的去重来源列表。`data.json` 可手改，因此这里也做一次防御：
 * 去空、去尾部斜杠、去重；非 merged 挂载返回空数组。
 */
export function mergedSourcePaths(m: ExternalMount): string[] {
  if (!isMergedMount(m)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of Array.isArray(m.sources) ? m.sources : []) {
    if (typeof raw !== 'string') continue;
    const p = normalizeSourcePath(raw);
    if (!p) continue;
    const key = p.replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** 库内相对路径归一：反斜杠转 `/`、去首尾斜杠。 */
export function vaultRelPath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

/** Human-readable host label for the mount lists: `Folder / sub / dir`. */
export function mountHostLabel(m: ExternalMount, mounts: readonly ExternalMount[]): string {
  if (!m.attachTo) return '';
  const { hostId, hostRel } = mountHostOf(m.attachTo);
  const host = mounts.find((h) => h.id === hostId);
  const name = host ? mountDisplayName(host) : hostId;
  return hostRel ? `${name} / ${hostRel}` : name;
}

/** data.json 里的来源路径归一：本地路径去尾部斜杠；远端路径保留 scheme 的
 *  `//`，只去掉路径主体末尾的斜杠（否则 `bdpan://` 会被剥成 `bdpan:`）。 */
function normalizeSourcePath(raw: string): string {
  const s = raw.trim();
  if (isRemotePath(s)) {
    const m = s.match(/^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i);
    if (m) return m[1] + m[2].replace(/\/+$/, '');
  }
  return s.replace(/[\\/]+$/, '');
}

/** Drop anything malformed — `data.json` is user-editable. */
export function mountFrom(raw: unknown): ExternalMount | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<ExternalMount>;
  if (typeof m.id !== 'string' || !m.id.trim()) return null;
  // 物化态库根挂载的 path 就是 ''(库根形态)——必须放行,否则每次启动解析
  // 都把它丢掉:物化还原为合成态、恒浮顶,用户排到库前面的挂载全部回落
  // (2026-11-07 用户实报「重新打开又变后面了」)。
  const isVaultRoot = m.id.trim() === VAULT_ROOT_MOUNT_ID;
  const isMergedRaw = m.kind === 'merged';
  // 合并挂载至少两个物理来源；来源去空、去尾分隔符、按大小写不敏感去重。
  const rawSources = Array.isArray(m.sources) ? m.sources : [];
  const sources: string[] = [];
  const sourceKeys = new Set<string>();
  for (const raw of rawSources) {
    if (typeof raw !== 'string') continue;
    const p = normalizeSourcePath(raw);
    if (!p) continue;
    const key = p.replace(/\\/g, '/').toLowerCase();
    if (sourceKeys.has(key)) continue;
    sourceKeys.add(key);
    sources.push(p);
  }
  if (isMergedRaw && sources.length < 2) return null;
  for (const p of sources) {
    if (isRemotePath(p) && !validRemotePath(p)) return null;
  }
  if (typeof m.path !== 'string' && !isMergedRaw) return null;
  if (typeof m.path === 'string' && !m.path.trim() && !isVaultRoot && !isMergedRaw) return null;
  const secs = Number(m.refreshSeconds);
  // attachTo 保留三种形态:裸 hostId、hostId/子路径。自引用(宿主是自己)丢弃,
  // 其余按顶层渲染;data.json 用户可编辑,故一律容错。
  const at = typeof m.attachTo === 'string' && m.attachTo.trim() ? m.attachTo.trim().replace(/\/+$/, '') : undefined;
  const selfHost = at ? mountHostOf(at).hostId === m.id.trim() : false;
  const attachTo = at && !selfHost ? at : undefined;
  const kind: MountKind = isMergedRaw
    ? 'merged'
    : m.kind === 'vault'
      ? 'vault'
      : m.kind === 'remote'
        ? 'remote'
        : 'external';
  // vault 挂载的 path 是库内相对路径：归一分隔符与首尾斜杠；remote 挂载的 path
  // 是虚拟路径（github:// / gitee:// / bdpan://），必须是合法虚拟路径才放行；
  // external 照旧是绝对路径。空 path 无意义。
  const rawPath = typeof m.path === 'string' ? m.path.trim() : '';
  const path = isMergedRaw ? sources[0] : kind === 'vault' ? vaultRelPath(rawPath) : rawPath;
  if (kind === 'remote' && !validRemotePath(path)) return null;
  if (!path && !isVaultRoot && !isMergedRaw) return null;
  return {
    id: m.id.trim(),
    kind,
    path,
    ...(isMergedRaw ? { sources } : {}),
    label: typeof m.label === 'string' ? m.label : '',
    include: typeof m.include === 'string' ? m.include : '',
    exclude: typeof m.exclude === 'string' ? m.exclude : '',
    refreshSeconds: Number.isFinite(secs) && secs >= 0 ? Math.min(secs, 3600) : 0,
    // absent = enabled, so a config written before this field existed still works
    enabled: m.enabled !== false,
    pinned: m.pinned === true,
    ...(attachTo ? { attachTo } : {}),
  };
}

/** Sanitize the stored mount list (see `mountFrom` for the per-entry rules). */
export function mountsFrom(raw: unknown): ExternalMount[] {
  if (!Array.isArray(raw)) return [];
  const out: ExternalMount[] = [];
  for (const item of raw) {
    const m = mountFrom(item);
    if (m) out.push(m);
  }
  // 环检测:attachTo 的宿主链走回自己(A→B→A,手改 data.json 才可能)整环降为顶层,
  // 否则渲染会双显/死循环。按 hostId 追(子路径只是宿主内的位置,不影响归属)。
  const byId = new Map(out.map((m) => [m.id, m]));
  for (const m of out) {
    if (!m.attachTo) continue;
    const seen = new Set<string>([m.id]);
    let cur = byId.get(mountHostOf(m.attachTo).hostId);
    let cyclic = false;
    while (cur) {
      if (seen.has(cur.id)) {
        cyclic = true;
        break;
      }
      seen.add(cur.id);
      cur = cur.attachTo ? byId.get(mountHostOf(cur.attachTo).hostId) : undefined;
    }
    if (cyclic) delete m.attachTo;
  }
  return out;
}

/**
 * 可挂载位置列表（si-yuan mount-menu 的 listMountTargets 同款）：「顶层」+
 * 每个启用的挂载头（带面包屑标签），供文件管理器右键子菜单等入口共用，
 * 实现嵌套挂载。挂到某个挂载头下 = attachTo 写它的 id（挂载项根部）；
 * 挂到挂载内部的子文件夹/文件下 = `hostId/子路径`，那个入口在面板与
 * 选择器里（树形上下文才有子路径可指）。
 *
 * 面包屑 = 宿主显示链 + 宿主内子路径：attachTo 为 `ext/tools` 的挂载，
 * 自己作为挂载点时显示为 `tree / tools / 它的名字` —— 与它在面板里的
 * 实际渲染位置一致。
 */
export interface MountTargetOption {
  /** undefined = 顶层；否则 `hostId` 或 `hostId/子路径`。 */
  attachTo?: string;
  /** 面包屑标签：`宿主名 / 子路径 / 嵌套挂载名`。 */
  label: string;
}

export function listMountTargets(mounts: readonly ExternalMount[]): MountTargetOption[] {
  const out: MountTargetOption[] = [{ label: '顶层' }];
  const enabled = mounts.filter((m) => m.enabled);
  // 名字解析用全量表：宿主停用时嵌套挂载回落顶层渲染，但面包屑仍应显示
 // 它挂在谁下面的完整链（宿主名可考）。
  const byId = new Map(mounts.map((m) => [m.id, m] as const));
  for (const m of enabled) {
    const trail: string[] = [];
    let cur: ExternalMount | undefined = m;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      trail.unshift(mountDisplayName(cur));
      if (!cur.attachTo) break;
      const { hostId, hostRel } = mountHostOf(cur.attachTo);
      if (hostRel) trail.unshift(...hostRel.split('/'));
      cur = byId.get(hostId);
    }
    out.push({ attachTo: m.id, label: trail.join(' / ') });
  }
  return out;
}

/**
 * Sanitize the tree display-order overrides read from user-editable data.json:
 * keep only well-shaped `mountId -> dirRel -> string[]` records, dropping
 * anything malformed so a hand-edited config cannot poison rendering.
 */
export function mountTreeOrderFrom(raw: unknown): Record<string, Record<string, string[]>> {
  const out: Record<string, Record<string, string[]>> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [mountId, dirs] of Object.entries(raw as Record<string, unknown>)) {
    if (!dirs || typeof dirs === 'string') continue;
    if (typeof dirs !== 'object') continue;
    const clean: Record<string, string[]> = {};
    for (const [rel, names] of Object.entries(dirs as Record<string, unknown>)) {
      if (!Array.isArray(names)) continue;
      const list = names.filter((n): n is string => typeof n === 'string' && n.length > 0);
      if (list.length) clean[rel] = list;
    }
    if (Object.keys(clean).length) out[mountId] = clean;
  }
  return out;
}

/** Display name for a mount: its label, else the folder's own name. */
export function mountDisplayName(m: ExternalMount): string {
  if (m.label.trim()) return m.label.trim();
  if (isMergedMount(m)) {
    const names = mergedSourcePaths(m)
      .map((p) => {
        if (!isRemotePath(p)) return p.replace(/[\\/]+$/, '').split(/[\\/]+/).pop() || p;
        const short = remoteShortName(p).replace(/^\/+/, '').trim();
        return short || '百度网盘';
      })
      .filter(Boolean);
    return names.length ? names.join(' + ') : '合并挂载';
  }
  // remote 挂载的 path 是虚拟路径，按前缀取短名（owner/repo@ref、同步空间…）
  if (m.kind === 'remote') return remoteShortName(m.path);
  const parts = m.path.replace(/[\\/]+$/, '').split(/[\\/]+/);
  return parts[parts.length - 1] || m.path;
}

/**
 * One "open with" entry: an external application that can be handed a file.
 * `%1` in `args` is the file's absolute path, `%d` its containing folder.
 */
export interface OpenWithApp {
  id: string;
  /** Label shown in the menu. */
  name: string;
  /** Executable path, or a bare command resolvable on PATH. */
  command: string;
  args: string;
  /** Hide without deleting. */
  enabled: boolean;
  /** 适用扩展名（小写、无点，如 ['md','txt']）；空/缺省 = 所有文件。 */
  extensions?: string[];
  /** 目录行也显示（配合资源管理器/终端类命令）。 */
  forDirs?: boolean;
}

/** Drop malformed entries — `data.json` is user-editable. */
export function openWithAppFrom(raw: unknown): OpenWithApp | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Partial<OpenWithApp>;
  if (typeof a.id !== 'string' || !a.id.trim()) return null;
  if (typeof a.command !== 'string' || !a.command.trim()) return null;
  const extensions =
    Array.isArray(a.extensions)
      ? a.extensions
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.trim().toLowerCase().replace(/^\./, ''))
          .filter(Boolean)
      : undefined;
  return {
    id: a.id.trim(),
    name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : a.id.trim(),
    command: a.command.trim(),
    args: typeof a.args === 'string' ? a.args : '%1',
    enabled: a.enabled !== false,
    ...(extensions && extensions.length ? { extensions } : {}),
    ...(a.forDirs === true ? { forDirs: true } : {}),
  };
}

export function openWithAppsFrom(raw: unknown): OpenWithApp[] {
  if (!Array.isArray(raw)) return [];
  const out: OpenWithApp[] = [];
  for (const item of raw) {
    const a = openWithAppFrom(item);
    if (a) out.push(a);
  }
  return out;
}

/**
 * One entry in the mount panel's「最近打开」区.
 *
 * `kind` decides how the row is opened: a vault path goes through
 * `openLinkText` like any note; an absolute path is resolved back to its
 * mount and opened through the external-file routes. Keeping the two apart
 * in the data (rather than sniffing the path at render time) means a vault
 * file whose name happens to look absolute still opens correctly.
 */
export interface RecentOpenEntry {
  /** Vault-relative path when kind is 'vault'; absolute path when 'ext'. */
  path: string;
  kind: 'vault' | 'ext';
  /** Epoch ms of the last open; ordering only. */
  at: number;
}

/**
 * remote 挂载的凭据配置（本模块 data.json 内，不出本机）：
 *  - git：GitHub / Gitee 各一个可选访问令牌（公开仓库可匿名浏览，写回提交必须令牌）；
 *  - baiduPan：两种接入方式（official 官方 API 设备码授权 / cookie 网页 BDUSS），
 *    字段与 siyuan-virtual-tree 的 BaiduPanConfig 一致，令牌轮换（refreshToken /
 *    tokenExpiresAt）必须持久化。
 */
export interface BaiduPanSettings {
  mode: 'official' | 'cookie';
  bduss: string;
  stoken: string;
  appKey: string;
  secretKey: string;
  accessToken: string;
  refreshToken: string;
  tokenExpiresAt: number;
  /** cookie 模式下「同步空间」对应的云端目录（官方 API 无同步空间）。 */
  syncDir: string;
}

export const DEFAULT_BD_SYNC_DIR = '/apps/sync';

export const DEFAULT_BAIDU_PAN_SETTINGS: BaiduPanSettings = {
  mode: 'official',
  bduss: '',
  stoken: '',
  appKey: '',
  secretKey: '',
  accessToken: '',
  refreshToken: '',
  tokenExpiresAt: 0,
  syncDir: DEFAULT_BD_SYNC_DIR,
};

/** OneDrive（onedrive://）接入配置：Graph 设备码流凭据。 */
export interface OneDriveSettings {
  /** 用户自己的 Azure 应用 client id（插件无法替用户注册应用）。 */
  clientId: string;
  /** 登录端点租户段：common | consumers | organizations（默认 common）。 */
  authority: string;
  accessToken: string;
  refreshToken: string;
  /** access token 过期时间(ms)；过期前 60s 自动刷新。 */
  tokenExpiresAt: number;
  /** 登录账号（授权成功后回填，仅展示用）。 */
  account?: string;
}

export const DEFAULT_ONEDRIVE_SETTINGS: OneDriveSettings = {
  clientId: '',
  authority: 'common',
  accessToken: '',
  refreshToken: '',
  tokenExpiresAt: 0,
  account: '',
};

/** data.json 里手改过的 OneDrive 配置只保留形状合法的字段。 */
function oneDriveFrom(raw: unknown): OneDriveSettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  return {
    clientId: s(o.clientId),
    authority: s(o.authority) || DEFAULT_ONEDRIVE_SETTINGS.authority,
    accessToken: s(o.accessToken),
    refreshToken: s(o.refreshToken),
    tokenExpiresAt: Number(o.tokenExpiresAt) || 0,
    account: s(o.account),
  };
}

/** data.json 里手改过的百度网盘配置只保留形状合法的条目；mode 缺省时按凭据
 *  推断(有 accessToken → official),完全没有凭据保持默认 official(推荐接入)。 */
function baiduPanFrom(raw: unknown): BaiduPanSettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  const mode: BaiduPanSettings['mode'] =
    o.mode === 'official'
      ? 'official'
      : o.mode === 'cookie'
        ? 'cookie'
        : o.accessToken || o.refreshToken || o.appKey
          ? 'official'
          : DEFAULT_BAIDU_PAN_SETTINGS.mode;
  const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  return {
    mode,
    bduss: s(o.bduss),
    stoken: s(o.stoken),
    appKey: s(o.appKey),
    secretKey: s(o.secretKey),
    accessToken: s(o.accessToken),
    refreshToken: s(o.refreshToken),
    tokenExpiresAt: Number(o.tokenExpiresAt) || 0,
    syncDir: s(o.syncDir) || DEFAULT_BD_SYNC_DIR,
  };
}

/** virtual-tree 模块自己的设置片(data.json 的 modules['virtual-tree'].data)。 */
/** 标签定义（树行徽标 + 面板筛选；思源 tag-store 对齐）。 */
export interface TagDef {
  id: string;
  name: string;
  color?: string;
  icon?: string;
}

/** 标签变更事件（面板重渲染）。 */
export const TAGS_CHANGED_EVENT = 'vt-tags-changed';

export interface ImapMailConfig {
  provider: string;
  user: string;
  pass: string;
  host?: string;
  port?: number;
}

/** 「定位当前文件」多挂载命中时的优先策略。 */
export type RevealPreference = 'expanded' | 'vault' | 'external';

export interface VirtualTreeSettings {
  /**
   * Apply each mount's include/exclude regexes to the virtual document tree.
   *
   * Off by default: the tree then shows everything under a mounted folder —
   * "挂载不过滤". The regexes stay configured per mount and take effect again
   * the moment this is switched on, so nothing has to be re-entered.
   */
  /** IMAP 邮箱挂载凭据（imapMailApi）。 */
  imapMail?: ImapMailConfig;
  /** 代码编辑器：字号（ExternalCodeView 的 Monaco fontSize，缺省 13）。 */
  codeFontSize?: number;
  /** 代码编辑器：自动换行。 */
  codeWordWrap?: boolean;
  /** 代码编辑器：显示行号（缺省 true）。 */
  codeLineNumbers?: boolean;
  mountFilterEnabled: boolean;
  /**
   * 文件名点击重命名（2026-11-04 用户需求）：原生编辑器的 .view-header-title
   * 是 contenteditable，点一下就聚焦进重命名。默认开（原生行为）；
   * 关掉后标题不可编辑，点击只弹同级文件面板。
   */
  titleRenameEnabled: boolean;
  /**
   * 右键菜单接入原生文件列表菜单（2026-11-24 用户需求）：库内节点右键时把
   * Obsidian 的 `file-menu` 事件转发进来——核心插件（书签、笔记合并、移动文件）
   * 与其它插件（Git、文件属性/标签、加密、保存历史、终端、外部编辑器…）贡献的
   * 项一并出现，与在文件列表里右键看到的一致。默认开；关掉只留本插件自己的项。
   */
  nativeFileMenu: boolean;
  /**
   * parent 属性挂载（2026-11-03 用户需求）：笔记 frontmatter 写 `parent:`
   * 指到另一篇笔记时，虚拟树把笔记挂到那篇笔记名下作为子文档显示。
   * 真实位置不动，纯树形展示；`[[..]]` / 纯名称 / 库内路径都认，
   * 链成环的笔记保持原位。默认开，设置里可关。
   */
  parentMountEnabled: boolean;
  /**
   * Offer 「链接到库」 in the mount panel's right-click menu.
   *
   * On by default. Off hides the whole group — 链接到库 / 从库中取消链接 /
   * 链接整个上级文件夹 — for people who never link into the vault. Links
   * already on disk keep working either way: an existing link still opens
   * through its vault path.
   */
  mountLinkEnabled: boolean;
  /**
   * 「查找未引用文件」的库外扫描范围（2026-11-30 用户需求）：
   * 'folder' = 只看被点文件夹；'parent' / 'grandparent' = 向上多算一层/两层
   * （不越过挂载根）；'all' = 整个虚拟文档树（所有启用挂载）。
   * 范围只决定「引用来源」；候选文件始终是被点文件夹里的文件。
   */
  externalUnrefScope: ExternalUnrefScope;
  /**
   * 「同步到库」的目标位置策略（2026-11-10 用户需求）：
   * 'fixed' = 每次都用 syncTargetFolder，'prompt' = 每次弹窗选库内文件夹。
   * 与「链接到库」互不干扰：后者始终固定落在 Mounts/。
   */
  syncTargetMode: 'fixed' | 'prompt';
  /** 'fixed' 模式下的库内相对文件夹；空串 = 库根。默认 'Mounts'。 */
  syncTargetFolder: string;
  /**
   * 「同步到库」建立的链接：源绝对路径（归一化为小写反斜杠）→ 库内相对
   * 路径。只为精确「取消同步」服务——固定目录可配置，不能靠名字反推。
   */
  syncLinks?: Record<string, string>;
  /**
   * Show the 「已加载 N 文件 · M 文件夹」 line under a mount's header.
   *
   * On by default; the tree is filled in lazily, so the numbers only ever
   * describe the layers read so far — users who find the line noisy can turn
   * it off without losing anything.
   */
  mountShowLoadedCount: boolean;
  /**
   * 挂载树展开态持久化（mountId -> 展开的 rel 列表）。面板每次渲染去抖
   * 回写,scan() 无缓存时按它恢复——重启后层级不再全部收起（用户 2026-11-07
   * 实报「挂载文件,其他文件夹自动收起了」:展开态原是内存态,重启即失）。
   */
  mountOpenState?: Record<string, string[]>;
  /**
   * 顶部挂载头行上的「已固定」徽标（pinned 挂载已按位置浮到顶部，徽标纯
   * 装饰）。默认关——固定的语义靠位置表达，徽标默认是冗余信息。
   */
  mountShowPinnedBadge: boolean;
  /**
   * 挂载头 meta 行的路径展示（库内挂载以 / 开头，库外为磁盘绝对路径）。
   * 统计/过滤/截断信息优先占位，meta 没内容时才落路径。默认开。
   */
  mountShowPath: boolean;
  /**
   * 文件行的修改时间标注（2026-11-21 用户加显示开关:文件行右侧的
   * 「MM-DD HH:mm」小字）。默认开。
   */
  mountShowMtime: boolean;
  /**
   * 始终高亮当前文档（用户 2026-12-04 需求）：虚拟文档树里当前打开的
   * 文件/文件挂载头保持 `is-current` 高亮，切换文档时跟随；关闭后只有
   * 点击/定位的短暂高亮。默认开。
   */
  mountHighlightActiveFile: boolean;
  /**
   * 库内挂载是否列出 Obsidian 索引外的隐藏项（`.obsidian` / `.git` / `.trash`
   * 等以 `.` 开头的路径段）。Obsidian 的文件索引会剔除这些路径，`TFolder`
   * 的 children 里根本看不到它们；开启后库内层额外做一次磁盘 readdir 把
   * 索引缺失项补进树里（打开走库外文件路由）。默认开（2026-11-27 用户要求：
   * 虚拟文档树要能看到 `Obsidian/ObsidianNotes` 里的内容）。
   */
  mountShowHidden: boolean;
  /**
   * 聚集（右键「聚集到此」）的展示方式（2026-11-23 用户需求）：
   * 'context' = 保留目标的祖先链与兄弟组，目标在树里的原位可见；
   * 'subtree' = 只显示聚集的那个条目与它的子树，目标的父级/兄弟不展示。
   */
  focusMode: FocusMode;
  /**
   * 库根挂载（面板第一行的库名）meta 行的「/」。纯占位信息，默认不展示；
   * 打开后仍受 mountShowPath 总开关约束。
   */
  mountShowRootPath: boolean;
  /**
   * Drag mode for the virtual document tree: when on, tree rows can be
   * dragged to a custom DISPLAY order (persisted in `mountTreeOrder`).
   * The filesystem is never touched - this is purely how the panel draws.
   * Off by default so rows keep the stock folders-first A-to-Z order.
   */
  mountDragMode: boolean;
  /**
   * Display-order overrides for the tree, `mountId -> dir rel -> keys`.
   * A key is a real child's NAME, or `mount:<id>` for a nested mount head
   * hanging at that level — both share one key space so drags can interleave
   * mounts among real siblings. Only keys the user actually dragged are
   * recorded; anything unlisted keeps the default sort after them. Stale
   * keys (renamed/deleted/unmounted) are skipped at apply time, so no
   * cleanup pass is needed.
   */
  mountTreeOrder: Record<string, Record<string, string[]>>;
  /**
   * 面板顶栏工具栏配置(思源虚拟文档树同款结构):按钮顺序 + 收进「更多」的归属。
   * order 空 = 按注册表默认顺序;hidden = 收进「更多」菜单的按钮 key。
   * 未配置(undefined)时按注册表默认渲染。
   */
  mountToolbar?: { order: string[]; hidden: string[] };
  /**
   * 面板顶栏工具栏自动收起（与 Abstract Folder 同款交互）：默认收起，
   * 鼠标停在面板顶部后展开，移出后重新收起。显式 false 才常驻显示。
   */
  mountToolbarAutoHide: boolean;
  /**
   * 「最近使用」面板顶栏自动收起，与挂载面板分开控制。
   */
  recentToolbarAutoHide: boolean;
  /**
   * 虚拟文档树「新建笔记」的落盘目录。
   *
   * 笔记不一定和它挂载到的位置在同一棵磁盘树里：文件写在**这个**目录下，
   * 再以 attachTo 挂成右键那个条目的子文档（思源「新建笔记」就是这个语义
   * ——文档归库管，位置归树管）。留空 = 落到库根目录。
   */
  mountNewNotePath: string;
  /**
   * 所有「新建笔记」入口在打开前统一应用的 Templater 模板（库内相对路径）。
   * 留空 = 跟随 Templater 的文件夹模板。
   * 留空 = 跟随 Templater 的文件夹模板；没有匹配则保持空笔记。
   * 模板在文件创建后、打开前应用，避免首次打开被路由到普通编辑器。
   */
  mountNewNoteTemplate: string;
  /**
   * 系统文件对话框（挂载编辑里的「浏览文件夹 / 选择文件」）上次停留的目录。
   *
   * 只在用户真的用系统对话框选过东西之后才写入，空串 = 用系统默认位置。
   * 下一次打开对话框就从这里起步：同一片目录里连续挂几个东西时不用每次都
   * 从「此电脑」重新点进去。手动输入路径不受影响（那是用户自己指的地方）。
   */
  mountPickDir: string;
  /**
   * Folders OUTSIDE the vault listed in the mount panel. Each is shown as a
   * virtual tree; any entry can also be linked into the vault as a real path
   * (junction for folders, hard link for files), which makes it open in the
   * native block editor. See `notes/mounts.md`.
   */
  externalMounts: ExternalMount[];
  /**
   * Open a mounted file in a split pane rather than replacing the current tab.
   *
   * Obsidian refuses to mount a text view without a file, so opening one seeds
   * the leaf with a real note first (measured: every other route yields the
   * "empty" placeholder). A split keeps that seeding out of the way of whatever
   * the user is working in; a tab keeps the window uncluttered. Tab is the
   * default because it is what a click on a file usually means.
   */
  /** 最近打开（面板顶部区，openExternalEntry 成功后记录）。 */
  recentOpen?: RecentOpenEntry[];
  /** 标签定义。 */
  tags?: TagDef[];
  /** 路径（vault 相对或库外绝对）→ 标签 id 列表。 */
  fileTags?: Record<string, string[]>;
  /** 面板标签筛选激活的标签 id（空 = 不筛选）。 */
  activeTagFilter?: string[];
  /** 文件级收藏（面板顶部「收藏」区 + 树行右键「收藏」，思源 favorites 对齐）。 */
  /**
   * 新标签页（启动台）设置。数据与思源版本同款：固定独立成组，收藏/最近打开
   * 直接复用 favorites / recentOpen。replacePlus 关掉后「+」恢复 Obsidian 原生。
   */
  newTabReplacePlus?: boolean;
  newTabShowPinned?: boolean;
  newTabShowRecent?: boolean;
  newTabShowFavorites?: boolean;
  newTabSectionOrder?: string;
  /** 分区内条目排序：time=按加入/打开时间倒序，name=名称，type=扩展名。 */
  newTabItemSort?: 'time' | 'name' | 'type';
  /** 搜索建议末尾的网页搜索 URL 模板，{q} 为关键词；空串关闭。 */
  newTabWebSearchUrl?: string;
  newTabOpenOnStartup?: boolean;
  newTabPinned?: FavoriteEntry[];
  /** 新建文件对话框记忆的上次扩展名（不含点；缺省 md）。 */
  newFileLastExt?: string;
  /**
   * 侧栏「定位当前文件」命中多个挂载时优先哪一个（2026-11-24）：
   * expanded = 已展开/已加载该文件路径的那一份（默认）；
   * vault = 库内挂载（含内置库根）；external = 库外挂载。
   */
  revealPrefer?: RevealPreference;
  /** 只读路径模式（逐行：纯文本前缀或 /正则/，命中即只读——虚拟文档树）。 */
  readOnlyPatterns?: string[];
  /**
   * 隐藏名单（2026-11-27 用户需求）：命中即从虚拟文档树里隐藏，目录命中则
   * 整棵不显示。逐行一条，纯文本按名字/路径段匹配，也接受裸正则或 /正则/flags。
   * 作用于所有挂载（库内/库外/远端），rel 用挂载内相对路径。
   */
  hidePatterns?: string[];
  /** 例外名单：命中即始终显示，优先于隐藏名单（黑名单的例外通道）。 */
  showPatterns?: string[];
  /**
   * 忽略 Office / LibreOffice 临时锁文件（`~$...`、`.~lock....#`）：
   * 不显示在树里，不参与「新增/修改」徽标，也不触发结构刷新。
   * 缺省开；关闭后按普通文件处理。
   */
  ignoreOfficeLocks?: boolean;
  favorites?: FavoriteEntry[];
  externalSplitView: boolean;
  /**
   * 库外 markdown 文件的默认编辑器（挂载面板点击、搜索结果等一切走
   * openExternalEntry 的入口）。'native' = Obsidian 原生编辑器（1.14.4+ 的
   * TExternalFile 路线，反链/大纲/链接解析都是原生行为）；'logseq' = logseq
   * 模块的 ExternalBlockView 壳（折叠/缩放/块引用，但没有反链）。
   *
   * 单个文件可以用自己的属性覆盖这里：frontmatter `editor: logseq|native` 或
   * 文件顶部 `editor:: logseq|native`（见 editorChoiceFromExternalText）——
   * 与库内页面的 `editor` 属性同一套语义。本机不支持库外原生打开
   * （canOpenNativeExternal 为 false）时，选了 'native' 也会落回块编辑器。
   */
  externalMarkdownEditor: EditorChoice;
  /**
   * 虚拟文档树里库内（vault 挂载）markdown 的默认编辑器（用户 2026-11-03
   * 决策：默认 'native' 原生编辑器）。logseq 模块的 setViewState 接管补丁
   * 会把库内 markdown 一律转块编辑器；虚拟树点击按本设置绕开或照常——
   * 页面自己的 `editor: logseq|native` 属性仍然最优先（logseq 模块的
   * editorDefaultFor 解析，与库外 md 的逐文件覆盖同一套语义）。
   */
  vaultMarkdownEditor: EditorChoice;
  /**
   * 用虚拟滚动版文件浏览器接管侧栏 'file-explorer' 视图（2026-11-05）。
   *
   * 动机（堆快照实测，55k 文件主库）：原生 explorer 在 load 时对每个库内文件
   * 建一整行 DOM（55,153 行 ≈ 16.5 万 detached 节点 + 5.8 万 fileItems 注册表，
   * 永久驻留）。虚拟版只画视口带 ~130 行，行数 = 已展开子树，从未展开的文件
   * 零 DOM 零记录。接管走 viewRegistry 换构造器：社区插件先于布局恢复加载，
   * 正常启动核心视图根本不实例化。卸载/关闭还原核心构造器并把活视图换回。
   * 默认开（用户拍板的内存优化主项）。
   */
  vaultVirtualExplorer: boolean;
  /**
   * Take over Office files (.docx/.xlsx/.pptx/…) with the built-in previewer.
   * On by default: Obsidian has no viewer for these at all, so there is nothing
   * to displace — and "open with the system app" stays one click away in the
   * view's toolbar.
   */
  officeViewerEnabled: boolean;
  /**
   * Take over image files with the enhanced viewer (zoom / rotate / pan /
   * prev-next). Off by default, unlike Office: Obsidian already previews
   * images, so replacing that for every image in the vault is a real change.
   * The command and the file-menu entry work either way.
   */
  imageViewerTakeOver: boolean;
  /**
   * 视频打开方式（用户 2026-10-30 决策：默认本插件的视频播放器）。
   *
   * 'player' = 接管视频扩展名（mp4/webm/…，ts 除外——它是代码文件扩展名），
   * 库内视频点击进增强播放器；核心已占用的扩展名也一并抢过来（引导时
   * takeOverExtensions 备份原属主、unload 还原）。
   * 'native' = 不注册任何视频扩展名，Obsidian 自带的裸 <video> 预览照旧。
   * 库外视频（挂载树、系统选择器、ext: 时间戳链接）不受此设置影响，
   * 始终走播放器。
   */
  videoOpenMode: VideoOpenMode;
  /**
   * 视频时间戳标记(2026-10-30):播放器里打标记写进 markdown,点击回跳;
   * 伴随笔记即「视频 → 笔记」方向的标记列表。默认开——入口只有播放器工具栏
   * 与命令,不改变任何既有行为。
   */
  videoTimestampsEnabled: boolean;
  /** 标记伴随笔记的落盘目录(vault 相对路径)。 */
  videoMarksFolder: string;
  /** Configured external applications for the "open with" menu. */
  openWithApps: OpenWithApp[];
  /** remote 挂载（github:// / gitee://）的访问令牌；空 = 匿名浏览（60 次/小时）。 */
  gitGithubToken: string;
  gitGiteeToken: string;
  /** 百度网盘（bdpan://）接入配置，见 BaiduPanSettings。 */
  baiduPan: BaiduPanSettings;
  /** OneDrive（onedrive://）接入配置，见 OneDriveSettings。 */
  oneDrive: OneDriveSettings;
  /** Outlook 邮箱（outlook://，只读）接入配置，同 OneDriveSettings 形状。 */
  outlookMail: OneDriveSettings;
  /**
   * 删除方式（思源虚拟文档树同款，无"直接删除"选项——删除必须可恢复）：
   * 'plugin' = 移入插件回收站（位置见 trashPath；镜像原路径 + index.json，
   *   面板工具栏「回收站」里可恢复/彻底删除/清空）；
   * 'system' = 移入操作系统回收站（electron shell.trashItem，既有行为）。
   * vault 挂载：trashPath 留空（共用 .trash）时始终走 fileManager.trashFile
   * （Obsidian 自己的回收站）；trashPath 配了自定义位置且本项为 'plugin' 时，
   * 库内删除也收编到该位置；
   * remote 挂载删除仍提交到远端（历史可回溯），不受本设置影响。
   */
  deleteMode: 'plugin' | 'system';
  /**
   * 回收站位置（2026-11-27 用户需求：使用 Obsidian 的 .trash，且允许放到库外）：
   * 留空 = `<库根>/.trash`（与 Obsidian 共用）；也可填任意绝对路径（库外亦可）。
   * 旧共享 Runtime/.vt 与旧按库 Runtime 默认路径会跟随插件总设置「库外存储
   * 根目录」自动落到 <根目录>/<库名>/.vt。插件索引（index.json）与文件镜像
   * 直接放在该目录下（不再建 .vt/），库外与库内挂载的删除都进这里。
   */
  trashPath: string;
}

export const DEFAULT_VIRTUAL_TREE_SETTINGS: VirtualTreeSettings = {
  mountFilterEnabled: false,
  // parent 属性挂载默认开（用户 2026-11-03 需求本体就是它，开关用于关）
  parentMountEnabled: true,
  // 文件名点击重命名默认开（原生行为本体，开关用于关）
  titleRenameEnabled: true,
  // 右键菜单接入原生文件列表菜单（用户 2026-11-24 需求本体，开关用于关）
  nativeFileMenu: true,
  mountLinkEnabled: true,
  // 库外未引用默认查整个虚拟文档树（用户 2026-11-30 明确要求）；大挂载
  // 首次建索引慢时可改成父/祖父文件夹收窄来源。
  externalUnrefScope: 'all',
  // 同步到库默认固定落在 Mounts/：与旧链接同一处，索引与「已链接」呈现一致。
  syncTargetMode: 'fixed',
  syncTargetFolder: 'Mounts',
  syncLinks: {},
  mountShowLoadedCount: true,
  mountShowPinnedBadge: false,
  mountShowPath: true,
  mountShowMtime: true,
  // 当前文档高亮默认常驻（2026-12-04 用户需求）；关掉后只保留点击/定位高亮。
  mountHighlightActiveFile: true,
  // 隐藏项默认列出（2026-11-27 用户要求）：Obsidian 索引剔除 .obsidian 等
  // 点开头路径，库内层不补磁盘 readdir 就永远看不到它们。
  mountShowHidden: true,
  // Office/LibreOffice 临时锁文件属于应用打开文档时的噪音，默认忽略。
  ignoreOfficeLocks: true,
  // 聚集默认保留上下文（祖先链 + 兄弟组），"仅目标与子树"在设置里选。
  focusMode: 'context',
  mountShowRootPath: false,
  mountDragMode: false,
  mountTreeOrder: {},
  mountToolbarAutoHide: true,
  recentToolbarAutoHide: true,
  mountPickDir: '',
  mountNewNotePath: '',
  mountNewNoteTemplate: '',
  externalMounts: [],
  externalSplitView: false,
  codeFontSize: 13,
  imapMail: { provider: 'qq', user: '', pass: '' },
  codeWordWrap: false,
  codeLineNumbers: true,
  recentOpen: [],
  // 新标签页：默认接管主区「+」，三个分区全开，不抢启动时的首页。
  newTabReplacePlus: true,
  newTabShowPinned: true,
  newTabShowRecent: true,
  newTabShowFavorites: true,
  newTabSectionOrder: 'pinned,recent,favorites',
  newTabItemSort: 'time',
  newTabWebSearchUrl: 'https://www.bing.com/search?q={q}',
  newTabOpenOnStartup: false,
  newTabPinned: [],
  // 库外 md 默认 Obsidian 原生编辑器(用户 2026-10-25 决策);块编辑器保留在
  // 右键菜单,文件自己的 editor 属性可逐文件覆盖。
  externalMarkdownEditor: 'native',
  // 虚拟树库内 md 默认原生编辑器(用户 2026-11-03 决策);页面 editor 属性可
  // 逐页覆盖(logseq 模块 editorDefaultFor 解析)。
  vaultMarkdownEditor: 'native',
  vaultVirtualExplorer: true,
  officeViewerEnabled: true,
  imageViewerTakeOver: false,
  // 视频默认本插件播放器(用户 2026-10-30 决策);原生预览可在设置里选回。
  videoOpenMode: 'player',
  videoTimestampsEnabled: true,
  videoMarksFolder: 'Video Marks',
  openWithApps: [],
  // 定位当前文件：默认优先落到用户已展开的那一份（2026-11-24）。
  revealPrefer: 'expanded',
  gitGithubToken: '',
  gitGiteeToken: '',
  baiduPan: { ...DEFAULT_BAIDU_PAN_SETTINGS },
  oneDrive: { ...DEFAULT_ONEDRIVE_SETTINGS },
  outlookMail: { ...DEFAULT_ONEDRIVE_SETTINGS },
  // 插件回收站默认开(思源同款语义:删除必须可恢复+统一管理器;系统回收站
  // 不可枚举恢复)。既有用户想保留系统回收站行为可在设置里改回。
  deleteMode: 'plugin',
  // 留空 = 与 Obsidian 共用 <库根>/.trash；可配置到库外目录。
  trashPath: '',
};

/** Normalize one raw property value to an editor choice (unknown → null). */
function editorChoiceValue(raw: unknown): EditorChoice | null {
  const v = String(raw).trim().toLowerCase();
  if (v === 'logseq') return 'logseq';
  if (v === 'native') return 'native';
  return null;
}

/**
 * The per-FILE default-editor property of an OUT-OF-VAULT markdown file, read
 * from the file's own text — it has no metadataCache entry and no page
 * registry, so the file itself is the only source. Same two channels and the
 * same value rules as the per-page property: frontmatter `editor: logseq|native`
 * and top-of-file Logseq page properties `editor:: logseq|native`. No property
 * (or an unknown value) yields null.
 *
 * This mirrors the parser's two channels without running the full parser:
 * frontmatter is a leading `---` fence that actually closes, page properties
 * are the run of UNindented `key:: value` lines before any block content.
 * CRLF is normalized first for the same reason the parser does it —
 * `$`-anchored matches never see `\r`. When frontmatter exists, `editor:`
 * inside it decides and the post-fence `editor::` run is not consulted.
 */
export function editorChoiceFromExternalText(text: string): EditorChoice | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  // --- frontmatter (`editor:`): leading fence, only when it closes ---
  if ((lines[0] ?? '').trim() === '---') {
    let close = -1;
    for (let j = 1; j < lines.length; j++) {
      if (lines[j].trim() === '---') {
        close = j;
        break;
      }
    }
    for (let j = 1; close > 0 && j < close; j++) {
      const m = /^editor[ \t]*:[ \t]*(.*)$/i.exec(lines[j]);
      if (m) return editorChoiceValue(m[1]);
    }
  }
  // --- Logseq page properties (`editor::`): unindented run before content ---
  for (const line of lines) {
    if (line.trim() === '') continue;
    if (/^[\t ]/.test(line)) break; // indented = inside a block, not a page prop
    const m = /^editor[ \t]*::[ \t]*(.*)$/i.exec(line);
    if (m) return editorChoiceValue(m[1]);
    if (!/^[A-Za-z][A-Za-z0-9_-]*::/.test(line)) break; // real content ends the run
  }
  return null;
}

/**
 * 规范化「同步到库」的目标文件夹（库内相对路径）。
 *
 * 返回 '' 表示库根，返回 null 表示非法：绝对路径 / UNC / `..` / Windows
 * 非法字符 / 隐藏目录（点开头，Obsidian 不索引点目录，链接放进去等于白建）。
 */
export function normalizeVaultFolder(raw: string): string | null {
  const v = String(raw ?? '').trim().replace(/\\/g, '/');
  if (!v || v === '/' || v === '.') return '';
  if (/^[A-Za-z]:/.test(v) || v.startsWith('//')) return null;
  const parts = v.split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p === '.' || /[<>:"|?*]/.test(p) || p.startsWith('.'))) return null;
  return parts.join('/');
}

/** data.json 里手改过的同步记录只保留形状合法、键已归一化的条目。 */
function syncLinksFrom(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string' || !v.trim()) continue;
    const rel = v.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!rel || rel.split('/').some((p) => p === '..' || p === '.' || p.startsWith('.'))) continue;
    out[k.replace(/\//g, '\\').toLowerCase()] = rel;
  }
  return out;
}

/**
 * Sanitize the whole virtual-tree settings slice read from user-editable data.json.
 * Mirrors what logseq's loadSettings used to do for these fields before the
 * 2026-10-27 module split: absent keys fall to defaults, malformed records are
 * dropped, and every per-entry rule lives in its own `*From` helper.
 */
export function virtualTreeSettingsFrom(raw: unknown): VirtualTreeSettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  const s: VirtualTreeSettings = { ...DEFAULT_VIRTUAL_TREE_SETTINGS };
  s.mountFilterEnabled = o.mountFilterEnabled === true;
  s.parentMountEnabled = o.parentMountEnabled !== false;
  s.titleRenameEnabled = o.titleRenameEnabled !== false;
  s.nativeFileMenu = o.nativeFileMenu !== false;
  s.mountLinkEnabled = o.mountLinkEnabled !== false;
  // 库外未引用范围：只认四个合法值，其它/缺席落默认 'all'（整个虚拟树）。
  s.externalUnrefScope =
    o.externalUnrefScope === 'folder' ||
    o.externalUnrefScope === 'parent' ||
    o.externalUnrefScope === 'grandparent'
      ? o.externalUnrefScope
      : 'all';
  // 「同步到库」：目标模式/目录/记录都从用户可编辑的 data.json 归一化。
  s.syncTargetMode = o.syncTargetMode === 'prompt' ? 'prompt' : 'fixed';
  s.syncTargetFolder =
    typeof o.syncTargetFolder === 'string' ? (normalizeVaultFolder(o.syncTargetFolder) ?? 'Mounts') : 'Mounts';
  s.syncLinks = syncLinksFrom(o.syncLinks);
  s.mountShowLoadedCount = o.mountShowLoadedCount !== false;
  s.mountShowPinnedBadge = o.mountShowPinnedBadge === true;
  s.mountShowPath = o.mountShowPath !== false;
  s.mountShowMtime = o.mountShowMtime !== false;
  s.mountHighlightActiveFile = o.mountHighlightActiveFile !== false;
  // 隐藏项：缺席按开（默认值即用户 2026-11-27 的要求），显式 false 才关。
  s.mountShowHidden = o.mountShowHidden !== false;
  // 聚焦方式：显式 'subtree' 才隐藏父级/兄弟；缺席或其他值落默认 'context'。
  s.focusMode = o.focusMode === 'subtree' ? 'subtree' : 'context';
  s.mountShowRootPath = o.mountShowRootPath === true;
  s.mountDragMode = o.mountDragMode === true;
  s.mountTreeOrder = mountTreeOrderFrom(o.mountTreeOrder);
  s.mountOpenState =
    o.mountOpenState && typeof o.mountOpenState === 'object'
      ? (o.mountOpenState as Record<string, string[]>)
      : undefined;
  // 工具栏配置:结构非法/未配置时保持 undefined(= 注册表默认渲染)
  s.mountToolbarAutoHide = o.mountToolbarAutoHide !== false;
  s.recentToolbarAutoHide = o.recentToolbarAutoHide !== false;
  if (o.mountToolbar && typeof o.mountToolbar === 'object') {
    const tb = o.mountToolbar as { order?: unknown; hidden?: unknown };
    s.mountToolbar = {
      order: Array.isArray(tb.order) ? tb.order.filter((k): k is string => typeof k === 'string') : [],
      hidden: Array.isArray(tb.hidden) ? tb.hidden.filter((k): k is string => typeof k === 'string') : [],
    };
  }
  if (typeof o.mountPickDir === 'string') s.mountPickDir = o.mountPickDir;
  if (typeof o.mountNewNotePath === 'string') s.mountNewNotePath = o.mountNewNotePath;
  if (typeof o.mountNewNoteTemplate === 'string') s.mountNewNoteTemplate = o.mountNewNoteTemplate;
  s.externalMounts = mountsFrom(o.externalMounts);
  s.externalSplitView = o.externalSplitView === true;
  s.codeFontSize = typeof o.codeFontSize === 'number' && o.codeFontSize > 0 ? o.codeFontSize : 13;
  s.codeWordWrap = o.codeWordWrap === true;
  s.codeLineNumbers = o.codeLineNumbers !== false;
  s.recentOpen = recentOpenFrom(o.recentOpen);
  s.externalMarkdownEditor =
    editorChoiceValue(o.externalMarkdownEditor) ?? DEFAULT_VIRTUAL_TREE_SETTINGS.externalMarkdownEditor;
  s.vaultMarkdownEditor =
    editorChoiceValue(o.vaultMarkdownEditor) ?? DEFAULT_VIRTUAL_TREE_SETTINGS.vaultMarkdownEditor;
  s.officeViewerEnabled = o.officeViewerEnabled !== false;
  // 虚拟文件浏览器接管：缺省开（默认值即决策），显式 false 才回核心 explorer。
  s.vaultVirtualExplorer = o.vaultVirtualExplorer !== false;
  s.imageViewerTakeOver = o.imageViewerTakeOver === true;
  // 视频打开方式:显式 'native' 才走原生;旧键 videoPlayerTakeOver 一并废弃
  //(缺席或任何其他值都落回默认 'player'——那是新决策的默认,不迁移旧布尔)。
  s.videoOpenMode = o.videoOpenMode === 'native' ? 'native' : DEFAULT_VIRTUAL_TREE_SETTINGS.videoOpenMode;
  // 时间戳标记:缺省开;空目录名回落默认(设置 UI 承诺「留空用默认」)。
  s.videoTimestampsEnabled = o.videoTimestampsEnabled !== false;
  const marksFolder = typeof o.videoMarksFolder === 'string' ? o.videoMarksFolder.trim() : '';
  s.videoMarksFolder = marksFolder || DEFAULT_VIRTUAL_TREE_SETTINGS.videoMarksFolder;
  // "Open with": a config that never had the key gets the presets, so a fresh
  // install has something in the menu; once the key exists (even as []) the
  // user's own list — including an empty one — is respected.
  s.openWithApps =
    o.openWithApps === undefined
      ? PRESET_OPEN_WITH.map((a) => ({ ...a }))
      : openWithAppsFrom(o.openWithApps);
  // remote 挂载凭据：git 两家令牌 + 百度网盘接入配置（见 baiduPanFrom 的容错规则）
  s.gitGithubToken = typeof o.gitGithubToken === 'string' ? o.gitGithubToken.trim() : '';
  s.gitGiteeToken = typeof o.gitGiteeToken === 'string' ? o.gitGiteeToken.trim() : '';
  s.baiduPan = baiduPanFrom(o.baiduPan);
  s.oneDrive = oneDriveFrom(o.oneDrive);
  s.outlookMail = oneDriveFrom(o.outlookMail);
  // 删除方式:显式 'system' 才走系统回收站;缺席/其他值落插件回收站(默认)。
  s.deleteMode = o.deleteMode === 'system' ? 'system' : 'plugin';
  // 回收站位置:留空 = Obsidian 的 .trash;其余按原样(相对路径在解析时落到库根下)。
  s.trashPath = typeof o.trashPath === 'string' ? o.trashPath.trim() : '';
  // 文件级收藏:非法记录丢弃,超限截断(favoritesFrom)。
  s.favorites = favoritesFrom(o.favorites);
  // 新标签页：缺席按默认（接管「+」、分区全开、启动不自动开）。
  s.newTabReplacePlus = o.newTabReplacePlus !== false;
  s.newTabShowPinned = o.newTabShowPinned !== false;
  s.newTabShowRecent = o.newTabShowRecent !== false;
  s.newTabShowFavorites = o.newTabShowFavorites !== false;
  s.newTabOpenOnStartup = o.newTabOpenOnStartup === true;
  s.newTabSectionOrder =
    typeof o.newTabSectionOrder === 'string' && o.newTabSectionOrder.trim()
      ? o.newTabSectionOrder.trim()
      : DEFAULT_VIRTUAL_TREE_SETTINGS.newTabSectionOrder;
  s.newTabItemSort =
    o.newTabItemSort === 'name' || o.newTabItemSort === 'type'
      ? o.newTabItemSort
      : DEFAULT_VIRTUAL_TREE_SETTINGS.newTabItemSort;
  s.newTabWebSearchUrl =
    typeof o.newTabWebSearchUrl === 'string'
      ? o.newTabWebSearchUrl.trim()
      : DEFAULT_VIRTUAL_TREE_SETTINGS.newTabWebSearchUrl;
  s.newTabPinned = favoritesFrom(o.newTabPinned);
  // 新建文件记忆扩展名（非字符串回落 undefined→默认 md）
  s.newFileLastExt = typeof o.newFileLastExt === 'string' && o.newFileLastExt.trim() ? o.newFileLastExt.trim() : undefined;
  // 定位优先策略：非法值回落 'expanded'（默认已展开路径优先）
  s.revealPrefer =
    o.revealPrefer === 'vault' || o.revealPrefer === 'external' ? o.revealPrefer : 'expanded';
  // 只读模式：逐行收集,空行丢弃
  s.readOnlyPatterns = Array.isArray(o.readOnlyPatterns)
    ? o.readOnlyPatterns.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
    : [];
  // 隐藏/例外名单：逐行收集，空行丢弃（同只读名单的收口方式）
  s.hidePatterns = Array.isArray(o.hidePatterns)
    ? o.hidePatterns.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
    : [];
  s.showPatterns = Array.isArray(o.showPatterns)
    ? o.showPatterns.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
    : [];
  // 缺字段 = 默认开；只有显式 false 才关闭。
  s.ignoreOfficeLocks = o.ignoreOfficeLocks !== false;
  // 标签:定义 + 文件↔标签映射(思源 tag-store 对齐)。必须进归一化,否则
  // loadSettings 丢字段、下次 saveSettings 把盘上的数据抹掉(实测复现)。
  s.tags = tagsFrom(o.tags);
  s.fileTags = fileTagsFrom(o.fileTags);
  // IMAP 挂载凭据:字符串字段按类型收口,非法记录整段丢弃。
  s.imapMail = imapMailFrom(o.imapMail);
  return s;
}

/** 标签定义清洗:非整组丢弃,单条缺 id/name 丢弃。 */
function tagsFrom(v: unknown): TagDef[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TagDef[] = [];
  for (const it of v as Record<string, unknown>[]) {
    if (!it || typeof it !== 'object') continue;
    const id = typeof it.id === 'string' ? it.id : '';
    const name = typeof it.name === 'string' ? it.name.trim() : '';
    if (!id || !name) continue;
    out.push({
      id,
      name,
      color: typeof it.color === 'string' ? it.color : undefined,
      icon: typeof it.icon === 'string' ? it.icon : undefined,
    });
  }
  return out;
}

/** 文件↔标签映射清洗:键=路径,值=非空 id 数组。 */
function fileTagsFrom(v: unknown): Record<string, string[]> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const out: Record<string, string[]> = {};
  for (const [path, ids] of Object.entries(v as Record<string, unknown>)) {
    if (!path || !Array.isArray(ids)) continue;
    const clean = ids.filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (clean.length) out[path] = clean;
  }
  return Object.keys(out).length ? out : undefined;
}

/** IMAP 凭据清洗:user+pass 齐全才算一段有效配置。 */
function imapMailFrom(v: unknown): ImapMailConfig | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const user = typeof o.user === 'string' ? o.user.trim() : '';
  const pass = typeof o.pass === 'string' ? o.pass : '';
  if (!user || !pass) return undefined;
  const cfg: ImapMailConfig = {
    provider: typeof o.provider === 'string' && o.provider ? o.provider : 'qq',
    user,
    pass,
  };
  if (typeof o.host === 'string' && o.host.trim()) cfg.host = o.host.trim();
  if (typeof o.port === 'number' && o.port > 0) cfg.port = o.port;
  return cfg;
}
