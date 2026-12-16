/**
 * The mount panel: a sidebar view listing folders that live OUTSIDE the vault.
 *
 * This is a self-contained `ItemView`. It deliberately injects NOTHING into
 * Obsidian's own file explorer — a previous attempt did, and occupying
 * `.nav-files-container`'s firstElementChild displaced the native virtualizer's
 * spacer, breaking the surrounding layout. Owning the whole subtree here means
 * there is no DOM to break. See `notes/mounts.md` for the measurement.
 *
 * Each row's right-click menu offers "link into the vault", which makes the
 * entry a REAL vault path: a junction for folders, a hard link for files
 * (Windows refuses junctions for files, and symlinks need privileges we do not
 * have). Linked entries then open in the native block editor with everything
 * that implies — backlinks, block references, search.
 */

import { ItemView, Menu, Notice, Platform, setIcon, TFile, TFolder, type PaneType, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import type VirtualTreePlugin from '../main';
import { compareNames } from '../nameCompare';
import type { ExternalMount } from '../types';
import {
  isMergedMount,
  isRemoteMount,
  isVaultMount,
  mergedSourcePaths,
  mountDisplayName,
  mountHostOf,
  VAULT_ROOT_MOUNT_ID,
  vaultRelPath,
} from '../types';
import { isBaiduPath } from '../features/baiduPath';
import { isOneDrivePath } from '../features/onedrivePath';
import { isOutlookPath } from '../features/outlookMailPath';
import { mailListDir } from '../features/outlookMailApi';
import { clearOneDriveListCache, odCreateDir, odListDir, odRemove, odRename, odUploadFile } from '../features/onedriveApi';
import {
  isBmarksPath,
  bmarksListDir,
} from '../features/linkMount';
import { DestPickerModal } from '../features/moveCopy';
import { appendTreeSyncDots } from '../features/treeSyncStatus';
import { TreeTooltip } from '../features/treeTooltip';
import { allTags, tagById, fileTagIds, pathMatchesTagFilter, colorForTagName, clearLegacyTags } from '../features/tagStore';
import { normPropKey, propPathKey } from '../features/propTags';
import { formatTagValue, TAGS_PROP_KEY } from '../../../file-props/src/tags';
import { VIEW_TYPE_TAG_FILTER_PANEL } from './tagFilterPanel';
import { nodeVisibleUnderFocus, focusTargetBelow, type FocusTarget } from '../features/focusStore';
import { imapListDir } from '../features/imapMailApi';
import { isImapPath } from '../features/imapPath';
import {
  bdListDir,
  clearBaiduListCache,
  bdCreateDir,
  bdRemove,
  bdRename,
  bdUploadFile,
} from '../features/baiduPanApi';
import {
  clearGitRepoCache,
  gitEntryInfo,
  gitListDir,
  gitCreateDir,
  gitRemove,
  gitRename,
  gitUploadFile,
} from '../features/gitRepoApi';
import { accumulateGitChildRel, gitRepoWebUrl, isGitRepoPath } from '../features/gitRepoPath';
import { remoteChildVPath, remoteRootLabel, remoteShortName, isRemotePath } from '../features/remotePath';
import {
  invalidateVaultParentPlans,
  parentPlanOf,
  vaultAbsOf,
  vaultHasVirtualChildren,
  vaultJoinPath,
  vaultRootOf,
  vaultScanHiddenLayer,
  vaultScanLayer,
} from '../features/vaultFs';
// 文件属性（file-props 模块）：右键「文件属性…」与工具栏「文件属性」共用。
import { filePropsOf } from '../../../file-props/src/main';
import { AutoHideChrome } from '../../../shared/autoHideChrome';
import { applyNewNoteTemplate, openInTineIfRouted, renderNewNoteTemplateText } from '../../../shared/newNoteTemplate';
import {
  compileFilter,
  compileHideRules,
  countTree,
  dirPruned,
  entryMatches,
  EMPTY_FILTER,
  filterOfficeLocks,
  isHiddenByRules,
  isMarkdownFile,
  isTextFileName,
  isTextMount,
  type HideRules,
  type MountNode,
} from '../features/mountFilter';
import { runOpeners, type OpenerCtx } from '../openers';
import { mergeOverlayLayers, mergedAbsForRel, mergedRemoteRel, type MergeLayerGroup } from '../features/mergedMount';
import { extOfName, openWithAppAt, openWithMatches, revealAbs } from '../features/openWith';
import { isBuiltInEditorOpenWith, openInPyCharmAt, openInVSCodeAt } from '../features/ideOpen';
import { syncKey } from '../features/syncToVault';
import {
  MOUNT_FOLDER,
  createEmptyFile,
  createLink,
  deletePermanent,
  dirOf,
  ensureDirX,
  exists,
  extOf,
  isDirectory,
  joinAbs,
  linkKindFor,
  linkTargetFor,
  removeLink,
  renameEntry,
  safeSegment,
  scanExternal,
  validateEntryName,
  linkVaultPath,
  writeExternalText,
} from '../features/extFs';
import { ConfirmModal, NamePromptModal, NewFileModal, withSequence } from './promptModals';
import { TineDocLinkModal, nextTineLinkFileName, sanitizeTineDocName, type TineDocLinkChoice } from './tineDocLinkModal';
import {
  buildBlockLinkContent,
  markBlockLinkPageEditor,
  recordBlockLinkAt,
} from '../../../tine-outline-editor/src/blockLinkFiles';
import { pickAttachmentName } from '../features/attachmentName';
import { MountEditorModal, MountTargetPickerModal, VaultMountPickModal } from './mountModals';
import { GitRepoMountModal } from './gitRepoModal';
import { BaiduPanMountModal } from './baiduPanModal';
import { OneDriveMountModal } from './onedriveModal';
import { CloudHistoryModal } from './cloudHistoryModal';
import { CloudHistoryBrowserModal } from './cloudHistoryBrowserModal';
import { cloudProviderOf } from '../features/cloudVersions';
import { OutlookMailMountModal } from './outlookMailModal';
import { TrashManagerModal } from './trashModal';
import { deleteToTrash, deleteVaultEntryToCustomTrash, isObsidianTrashRoot, resolveTrashRoot } from '../features/trashStore';
import { DirSearchModal } from './searchModal';
import { GitPanelModal } from './gitPanelModal';
import { findRepoRoot } from '../features/gitLocal';
import { isFavorited, removeFavorite, toggleFavorite } from '../features/favorites';
import { iconForEntry } from '../features/iconTheme';
import { isImageFile } from '../views/ImageView';
import { isVideoFile } from '../views/VideoView';
import {
  PANEL_TOOLBAR_FIXED,
  PanelToolbarEditorModal,
  defaultPanelToolbarCfg,
  panelToolbarButtonByKey,
  resolvePanelToolbar,
  type PanelToolbarCfg,
} from '../features/panelToolbar';
import { pickRevealTarget } from '../features/revealTarget';

export const VIEW_TYPE_MOUNT_PANEL = 'vt-mount-panel';

/** Must match the row height in styles.css so the spacer maths stays honest. */
const MOUNT_ROW_HEIGHT = 25;

/** 带 abs 的外部视图类型（activeAbsPath 按它取当前文件；与各视图的 getViewType 对齐）。 */
const EXTERNAL_ABS_VIEW_TYPES = new Set([
	'md-external-block',
	'md-external-code',
	'md-external-file',
	'md-code-doc',
	// 图片/视频查看器（2026-11-24 用户：打开 duck.jpg 点定位没反应）。
	// 它们是带 abs 的 ItemView，但没有 view.file，getActiveFile() 取不到，
	// 必须从 view.abs 拿真实路径。
	'vt-image',
	'vt-video',
]);
/** Rows drawn beyond the viewport on each side, so fast scrolling stays filled. */
const MOUNT_OVERSCAN = 8;

/**
 * 移动端抽屉开合动画期间几何会暂为 0——此时不能把 band 清空，否则子树
 * 展开后下方整片空白且没有后续 scroll 事件来重绘（Android 实报）。
 * 宁可一次性多画一段，几何恢复后正常 paint 会覆盖回去。
 */
const MOUNT_GEOMETRY_FALLBACK_ROWS = 400;

/** Per-mount render state, kept across repaints. */
interface MountState {
  /** Expanded folder paths, relative to the mount root. */
  open: Set<string>;
  tree: MountNode[];
  /**
   * Folders whose children have been read (`''` = the mount root). The tree is
   * built one layer at a time: expanding a folder reads just that folder, so
   * mounting a drive root costs one `readdir` instead of walking all of it.
   */
  loaded: Set<string>;
  truncated: boolean;
  /** 路径状态徽标（new/mod）——与上次该层加载对比的差量（会话级）。 */
  pathStates: Map<string, 'new' | 'mod'>;
  scannedAt: number;
  error?: string;
  /** remote 挂载:有请求在途(根层/子层)。渲染头行时给「加载中…」提示。 */
  loading?: boolean;
}

/**
 * 拍平后的一个树行。嵌套挂载(si-yuan MountItem.children 语义)与宿主的
 * 真实文件行混排在同一条虚拟滚动流里:
 *   - `node`      宿主(或某个嵌套挂载)树里的真实文件/文件夹行;
 *   - `mountHead` 嵌套挂载的头行(点击展开它自己的子树)。
 * 显式嵌套挂载行排在宿主自动子项**之前**(与 si-yuan buildRows 同序)。
 */
type FlattenRow =
  | { kind: 'node'; node: MountNode; mount: ExternalMount; state: MountState; depth: number; ancestors: string[] }
  | { kind: 'mountHead'; mount: ExternalMount; depth: number };

/**
 * 一层（某个父节点之下）的显示条目：真实子项或嵌套挂载头。
 *
 * `key` 是排序/拖拽身份：节点用自己的名字，挂载头用 `mount:<id>` ——挂载 id
 * 稳定（改名、换 label 都不影响），且带 `mount:` 前缀后绝不与真实文件名相撞。
 * 挂载头按容器（isDir: true）参与排序，与文件夹同类。
 */
type MountLevelEntry =
  | { kind: 'node'; node: MountNode; key: string; name: string; isDir: boolean }
  | { kind: 'mount'; m: ExternalMount; key: string; name: string; isDir: true };

export class MountPanelView extends ItemView {
  plugin: VirtualTreePlugin;
  /** file-explorer 叶子复用标记： VaultExplorerView 退役后面板兼做文件浏览器 */
  isEmbeddedFileExplorer = false;
  private states = new Map<string, MountState>();
  /** Per-render viewport painters; the panel's scroll runs them all. */
  private rowPainters: Array<() => void> = [];
  /** The tree row being dragged (mountId + parent dir + name), if any. */
  /** 正在被拖的树行（真实子项或嵌套挂载头）。`key`：节点名或 `mount:<id>`。 */
  private draggedRow: { mountId: string; parentRel: string; key: string } | null = null;
  /** The mount being dragged by its header, if any. */
  private draggedMountId: string | null = null;
  /** 待定位目标行（挂载 + 相对路径），渲染后由 consumePendingReveal 消费。 */
  private pendingReveal: { mountId: string; rel: string } | null = null;
  /** 节点 → 树里祖先 rel 链（flattenHost 填充；聚集关系判定用，虚拟子行 rel 前缀不可靠）。 */
  private nodeAncestorsMap = new Map<MountNode, string[]>();
  /** 定位高亮目标：画笔时点应用——虚拟重绘会反复重建行元素,当场加类随旧
   * 元素一起丢弃;按时间戳在窗口内每次 paint 重上,平滑滚动也不丢。 */
  private revealGlow: { mountId: string; rel: string; until: number } | null = null;
  /** 选中行（左键点击或右键菜单的行）：虚拟重绘时按它重新上高亮。 */
  private selectedRow: { mountId: string; rel: string } | null = null;
  /** 当前打开文档在树里的身份（设置开启时），画笔/重绘据此恢复常驻高亮。 */
  private activeFileRow: { mountId: string; rel: string } | null = null;
  /** The ancestor that actually scrolls the panel (usually `.view-content`). */
  private scrollEl: HTMLElement | null = null;
  /** 工具栏配置(注册表 + 设置,见 features/panelToolbar.ts;渲染时懒读设置) */
  private toolbarCfg: PanelToolbarCfg | null = null;
  /** 顶栏工具栏元素(横向滚动时 JS 反向平移钉住,见 pinToolbarHorizontally) */
  private toolbarBarEl: HTMLElement | null = null;
  /** 顶栏自动收起（Abstract Folder 同款：默认收起，鼠标到顶部再展开） */
  private toolbarAutoHide: AutoHideChrome | null = null;
  /** 面板内统一用插件自绘提示框，避免 Obsidian 黑框与浏览器白框叠层。 */
  private treeTooltip: TreeTooltip | null = null;
  /** 最近点击/定位的目录(工具栏「新建」的目标;null = 第一个挂载的根) */
  private currentDir: { mount: ExternalMount; abs: string; rel: string } | null = null;
  private readonly onScrollRepaint = (): void => {
    this.pinToolbarHorizontally();
    for (const paint of this.rowPainters) paint();
  };

  constructor(leaf: WorkspaceLeaf, plugin: VirtualTreePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_MOUNT_PANEL;
  }

  getDisplayText(): string {
    return '外部挂载';
  }

  getIcon(): string {
    return 'folder-symlink';
  }

  async onOpen(): Promise<void> {
    this.treeTooltip = new TreeTooltip(this.contentEl);
    this.render();
    // 属性标签（tags）是异步查询：先按缓存渲染，拉到之后 refreshPropTags 自己
    // 重绘（树行徽标不闪空，daemon 未就绪时下次打开再补）。
    void this.plugin.refreshPropTags();
  }

  async onClose(): Promise<void> {
    if (this.scrollEl) this.scrollEl.removeEventListener('scroll', this.onScrollRepaint);
    this.scrollEl = null;
    this.toolbarAutoHide?.destroy();
    this.toolbarAutoHide = null;
    this.toolbarBarEl = null;
    this.rowPainters = [];
    this.states.clear();
    this.treeTooltip?.destroy();
    this.treeTooltip = null;
  }

  /**
   * The ancestor that actually scrolls the panel — the first element with a
   * scrollable overflow, which in a sidebar leaf is `.view-content`
   * (measured: overflowY auto). Rows repaint on its scroll, so the whole
   * panel scrolls as one and there is no inner scroll box to fix in place.
   */
  private findScrollEl(): HTMLElement | null {
    // 面板自身（.view-content.logseq-mount-panel）才是设计中的滚动容器。
    // 桌面靠 styles.css 里 `[data-type="file-explorer"] .view-content...`
    // 那条规则放开 overflow；移动端侧栏的 data-type / DOM 不同，规则可能
    // 命中不到，向上找到的祖先不滚动 → 展开后的行不重绘（2026-11-25
    // Android 实报：展开文件夹后下方同级项全消失）。这里直接认自己，
    // inline 强制 overflow-y，彻底摆脱宿主选择器的差异。
    const content = this.contentEl;
    if (content.classList.contains('logseq-mount-panel')) {
      content.style.overflowY = 'auto';
      return content;
    }
    let el: HTMLElement | null = content;
    while (el) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll') return el;
      el = el.parentElement;
    }
    return null;
  }

  /**
   * 工具栏横向钉住（2026-11-17 横向滚动条配套）。
   *
   * 竖向钉住走 CSS sticky（top:0），横向 sticky 钉不住：sticky 只能在其包含
   * 块（contentEl，视口宽）内移动，而工具栏本身也是视口宽——没有移动余地，
   * 横向一滚就跟着内容走了。这里在滚动时反向平移同一像素量，视觉上钉在
   * 视口左缘。竖向 sticky + 横向 transform 互不干扰；无横向溢出时
   * scrollLeft 恒 0，平移是 no-op。
   */
  private pinToolbarHorizontally(): void {
    const bar = this.toolbarBarEl;
    const scroller = this.scrollEl;
    if (!bar || !scroller) return;
    bar.style.transform = `translateX(${scroller.scrollLeft}px)`;
  }

  /** 设置页切换「工具栏自动收起」后，已打开的面板立刻跟随，不必重开。 */
  applyToolbarAutoHide(): void {
    this.toolbarAutoHide?.setEnabled(this.plugin.settings.mountToolbarAutoHide !== false);
  }

  /**
   * Re-read every mount from disk on the next paint.
   *
   * 只丢磁盘扫描缓存,展开状态(open 集合)原样保留——否则卸载/新增/重扫
   * 一次,整棵树全部回落「根展开」,用户折叠好的层级全没了(实测报障)。
   * scan(force) 重建 state 时本就走 `cached?.open` 恢复,这里逐个 force
   * 重扫后 render 命中新缓存即可;已卸载的挂载残留 state 顺手清掉。
   */
  refreshMounts(): void {
    // 工具栏「重新扫描」也要重算 parent 计划：plan 按 gen 缓存，不换代的话
    // parent 属性改了点刷新仍是旧计划（2026-11-23 实报）。换代本身只 +1 计数，
    // 真正的全库重算发生在随后 scan→loadLayer 的 parentPlanOf 调用里。
    invalidateVaultParentPlans();
    // remote 挂载:磁盘重扫之外,远端缓存一并清掉(手动刷新 = 拉到远端最新)
    clearGitRepoCache();
    clearBaiduListCache();
    clearOneDriveListCache();
    const mounts = this.plugin.settings.externalMounts ?? [];
    const alive = new Set(mounts.map((m) => m.id));
    for (const id of [...this.states.keys()]) {
      if (!alive.has(id)) {
        this.states.delete(id);
        // 挂载已卸载:持久化展开态一并剪掉(下次 render 的去抖回写落盘)。
        delete this.plugin.settings.mountOpenState?.[id];
      }
    }
    for (const m of mounts) {
      const st = this.scan(m, true);
      // open 保留只是集合还在:层必须重读,否则展开中的文件夹内容为空。
      this.reloadOpenLayers(m, st);
    }
    this.render();
  }

  /** Add missing sync dots to rows already on screen. Unlike render(), this
   *  never rebuilds the mount tree, so it cannot collapse open folders or
   *  discard a not-yet-restored root open state. */
  async repaintSyncBadges(): Promise<void> {
    const rows = this.contentEl.querySelectorAll<HTMLElement>(
      '.logseq-mount-row[data-mount="__vault_root__"]',
    );
    for (const row of Array.from(rows)) {
      const rel = (row.getAttribute('data-rel') ?? '').trim();
      if (!rel) continue;
      const isDir = row.classList.contains('is-dir');
      let size = 0;
      if (!isDir) {
        try {
          const stat = await this.plugin.app.vault.adapter.stat(rel);
          size = stat?.size ?? 0;
        } catch {
          /* missing row file must not break painting */
        }
      }
      appendTreeSyncDots(row, this.plugin.app, rel, isDir, size);
    }
  }

  // ------------------------------------------------------------------
  // scanning
  // ------------------------------------------------------------------

  /**
   * Scan one mount, caching until a refresh is asked for.
   *
   * A fresh mount starts EXPANDED: someone who just mounted a folder wants to
   * see what is in it. Nested folders stay closed.
   */
  /** 最近打开区：ext 筛选 chips + 条目列表（点击经 openRecentEntry 回跳）。 */
  /** 收藏区（思源 favorites 对齐）：面板顶部一列条目，点击回跳，右键移除。 */
  private renderFavoritesSection(contentEl: HTMLElement): void {
    const list = this.plugin.settings.favorites ?? [];
    if (!list.length) return;
    const sec = contentEl.createDiv({ cls: 'logseq-mount-section' });
    const head = sec.createDiv({ cls: 'logseq-mount-head' });
    head.createSpan({ text: '收藏' });
    const listEl = sec.createDiv();
    for (const fav of list) {
      const mount = (this.plugin.settings.externalMounts ?? []).find((m) => m.id === fav.mountId);
      const row = listEl.createDiv({ cls: 'logseq-mount-row' });
      row.style.paddingInlineStart = '14px';
      row.setAttribute('data-vt-tip', fav.name);
      row.createSpan({ cls: 'logseq-mount-name', text: `${fav.isDir ? '📁 ' : ''}${fav.name}` });
      if (!mount) row.createSpan({ cls: 'logseq-mount-flag', text: '挂载已卸载' });
      row.addEventListener('click', () => {
        if (!mount) {
          new Notice('该条目所在的挂载已卸载,收藏已失效');
          return;
        }
        this.openMountRel(mount, fav.rel, fav.isDir);
      });
      row.addEventListener('contextmenu', (e) => {
        const menu = new Menu();
        menu.addItem((i) =>
          i.setTitle('从收藏中移除').setIcon('x' as never).onClick(() => {
            this.plugin.settings.favorites = removeFavorite(this.plugin.settings.favorites ?? [], fav.mountId, fav.rel);
            void this.plugin.saveSettings();
            this.plugin.refreshNewTabViews();
            this.render();
          }),
        );
        menu.showAtMouseEvent(e);
      });
    }
  }

  /** 树行右键「收藏/取消收藏」（三种挂载形态共用；条目键 = mountId + rel）。
   *
   *  标题带上「虚拟树」是为了与 Obsidian 自己的书签项（原生菜单里也叫「收藏」）
   *  共存——两者语义不同：这里是面板顶部的收藏区，那边是 Obsidian 书签。 */
  private addFavoriteMenuItems(menu: Menu, mount: ExternalMount, node: MountNode): void {
    const list = this.plugin.settings.favorites ?? [];
    const already = isFavorited(list, mount.id, node.rel);
    menu.addItem((item) =>
      item
        .setTitle(already ? '从虚拟树取消收藏' : '收藏到虚拟树')
        .setIcon(already ? 'star-off' : 'star')
        .onClick(async () => {
          const r = toggleFavorite(this.plugin.settings.favorites ?? [], {
            mountId: mount.id,
            rel: node.rel,
            name: node.name,
            isDir: node.isDir,
          });
          this.plugin.settings.favorites = r.list;
          await this.plugin.saveSettings();
          if (r.added) new Notice(`已收藏「${node.name}」(面板顶部可见)`);
          this.plugin.refreshNewTabViews();
          this.render();
        }),
    );
    // 新标签页「固定」区：与收藏同形状、独立成组（思源 start-page pinned 对齐）。
    const pinned = isFavorited(this.plugin.settings.newTabPinned ?? [], mount.id, node.rel);
    menu.addItem((item) =>
      item
        .setTitle(pinned ? '从新标签页取消固定' : '固定到新标签页')
        .setIcon(pinned ? 'pin-off' : 'pin')
        .onClick(async () => {
          const r = toggleFavorite(this.plugin.settings.newTabPinned ?? [], {
            mountId: mount.id,
            rel: node.rel,
            name: node.name,
            isDir: node.isDir,
          });
          this.plugin.settings.newTabPinned = r.list;
          await this.plugin.saveSettings();
          this.plugin.refreshNewTabViews();
          new Notice(r.added ? `已固定「${node.name}」到新标签页` : `已取消固定「${node.name}」`);
        }),
    );
  }

  private scan(mount: ExternalMount, force = false): MountState {
    const cached = this.states.get(mount.id);
    if (cached && !force) return cached;

    // 过滤默认关闭：虚拟文档树挂载不过滤，显示挂载目录下的全部内容。
    // 关闭时用一个恒真的过滤器，include/exclude 正则原样保留，开启后立即生效。
    const filtering = this.plugin.settings.mountFilterEnabled !== false;
    const f = filtering
      ? compileFilter({ include: mount.include, exclude: mount.exclude })
      : compileFilter(EMPTY_FILTER);
    const state: MountState = {
      // 新挂载默认**收起**（用户 2026-11-07 实报「添加挂载项还是会自动展开」
      // 两次）：挂完自动摊开一棵树是噪声,想看内容点一下就行。此前默认
      // 展开（「刚挂载文件夹的人想看看里面有什么」的旧假设被用户推翻）。
      // 无缓存时按持久化的展开态恢复（重启后层级不再全收起）。
      open: cached?.open ?? new Set<string>(this.plugin.settings.mountOpenState?.[mount.id] ?? []),
      pathStates: cached?.pathStates ?? new Map<string, 'new' | 'mod'>(),
      tree: [],
      loaded: new Set<string>(),
      truncated: false,
      scannedAt: Date.now(),
    };

    // 合并挂载：来源是本地文件夹、百度网盘目录或 GitHub/Gitee 仓库目录，
    // 物理上仍独立。根层只扫各来源的第一层，深层在展开时按同一个逻辑 rel
    // 分别扫描再叠加。
    if (isMergedMount(mount)) {
      const sources = mergedSourcePaths(mount);
      if (sources.length < 2) {
        state.error = '合并挂载需要至少两个来源。';
        this.states.set(mount.id, state);
        return state;
      }
      const localSources = sources.filter((p) => !isRemotePath(p));
      const remoteSources = sources.filter((p) => isRemotePath(p));
      const presentLocal = localSources.filter((p) => isDirectory(p));
      if (!presentLocal.length && !remoteSources.length) {
        state.error = '所有来源文件夹都不存在，请检查路径。';
        this.states.set(mount.id, state);
        return state;
      }
      const missingLocal = localSources.filter((p) => !isDirectory(p));
      if (missingLocal.length) {
        state.error = `部分来源不存在：${missingLocal.join('；')}`;
      }
      if (f.errors.include) state.error = `包含正则无效，已忽略：/${f.errors.include}/`;
      else if (f.errors.exclude) state.error = `排除正则无效，已忽略：/${f.errors.exclude}/`;
      this.states.set(mount.id, state);
      this.loadLayer(mount, '', state);
      return state;
    }

    // 库内挂载：根与各层都从 vault 索引读（TFolder.children 在内存里），
    // 不碰 extFs；文件不存在（被删/被移）给错误行，与库外同一套 UI。
    if (isVaultMount(mount)) {
      const root = vaultRootOf(this.app, mount);
      if (root.kind === 'missing') {
        state.error = '文件不存在（可能已被删除或移动）。';
        this.states.set(mount.id, state);
        return state;
      }
      if (root.kind === 'file') {
        // 挂载单个库内文件：文件自己由头行渲染（flattenHost 的 skipRootNode
        // 跳过根层文件行），树里放的是它名下的 parent 虚拟子文档 / 嵌套挂载。
        // 此前这里直接把「文件自己」塞进 tree 且 loaded.add('')，导致
        // loadLayer 永不执行 → parent 挂到该文件的子文档永远列不出来
        // （2026-11-23 用户实报：大模型.md 挂不到 ! 文档下）。
        // 改为与文件夹根同一条路径：loadLayer 里 vaultScanLayer 的 TFile
        // 分支会把 childrenOf.get(root.file.path) 的子文档作为根层返回。
        this.states.set(mount.id, state);
        this.loadLayer(mount, '', state);
        return state;
      }
      this.states.set(mount.id, state);
      this.loadLayer(mount, '', state);
      return state;
    }

    // remote 挂载（github:// / gitee:// / bdpan://）：不碰磁盘，各层逐个从
    // 远端 API 拉取（git 整树缓存 / bdpan 目录缓存），拉取完成后再重绘。
    if (isRemoteMount(mount)) {
      this.states.set(mount.id, state);
      this.loadLayer(mount, '', state);
      return state;
    }

    if (!isDirectory(mount.path)) {
      // A mounted FILE is legal: the tree is that one row (挂载为独立条目
      // offers both folders and files). `loaded` covers '' so loadLayer
      // never readdir's a path that is not a directory.
      if (exists(mount.path)) {
        const base = mount.path.replace(/[\\/]+$/, '').split(/[\\/]+/).pop() ?? mount.path;
        state.tree = [{ name: base, rel: base, abs: mount.path, isDir: false, children: [] }];
        state.loaded.add('');
        this.states.set(mount.id, state);
        return state;
      }
      state.error = '文件夹不存在，请检查路径。';
      this.states.set(mount.id, state);
      return state;
    }

    if (f.errors.include) state.error = `包含正则无效，已忽略：/${f.errors.include}/`;
    else if (f.errors.exclude) state.error = `排除正则无效，已忽略：/${f.errors.exclude}/`;
    this.states.set(mount.id, state);
    // First layer only — deeper folders are read when they are expanded
    // (see `loadLayer`), which is what lets a drive root mount instantly
    // instead of walking the whole disk before anything is shown.
    this.loadLayer(mount, '', state);
    return state;
  }

  /**
   * 无缓存 scan + 展开层补读。scan 契约是「只读根层」(tests/ 固化),但 open
   * 持久化恢复出的非根层 children 全是空数组——面板叶重开/接管重建后命中
   * 此路径,展开中的文件夹就是空的(用户实报「点开文件夹无法展示内容」)。
   * refreshMounts/rescan 各自带 reload,这里补齐第三个冷启动入口。
   */
  private scanWithLayers(mount: ExternalMount): MountState {
    const st = this.scan(mount);
    this.reloadOpenLayers(mount, st);
    return st;
  }

  /**
   * Read ONE folder and attach its children to the tree.
   *
   * `depth: 0` lists the folder's own entries without descending, so the cost
   * of expanding a folder is a single `readdir` no matter how much is under it.
   * Because there is no full walk any more, there is no entry cap either — the
   * tree is always complete, just filled in lazily.
   */
  private loadLayer(mount: ExternalMount, rel: string, state: MountState): void {
    // 合并挂载：同一逻辑目录在各来源分别 readdir，再做一层叠加。
    if (isMergedMount(mount)) {
      this.loadLayerMerged(mount, rel, state);
      return;
    }
    // remote 挂载：读一层是网络请求，走异步分支（数据到达后自行重绘）
    if (isRemoteMount(mount)) {
      this.loadLayerRemote(mount, rel, state);
      return;
    }
    if (state.loaded.has(rel)) return;
    state.loaded.add(rel);

    const filtering = this.plugin.settings.mountFilterEnabled !== false;
    const f = filtering
      ? compileFilter({ include: mount.include, exclude: mount.exclude })
      : compileFilter(EMPTY_FILTER);

    // 库内挂载：一层子项从 vault 索引读，产出同款 MountNode 后走同一套
    // 排序/挂树逻辑（文件夹懒展开、过滤、拖拽序全部复用）。parent 属性
    // 挂载开启时带上计划：目录层摘浮动笔记，md 笔记层列虚拟子文档。
    // 索引外隐藏项（.obsidian/.git，2026-11-27 用户要求）由磁盘 readdir
    // 同步补一层——同步保证补层不会被随后替换的 MountState 丢掉。
    if (isVaultMount(mount)) {
      const plan =
        this.plugin.settings.parentMountEnabled !== false
          ? parentPlanOf(this.app, mount.path)
          : null;
      const base = this.plugin.vaultBasePath();
      const indexed = vaultScanLayer(this.app, mount, rel, base, f, plan);
      const hidden =
        this.plugin.settings.mountShowHidden === false
          ? []
          : vaultScanHiddenLayer(this.app, mount, rel, f);
      const children = this.applyHideRules(hidden.length ? [...indexed, ...hidden] : indexed);
      this.sortChildren(mount.id, rel, children);
      if (!rel) {
        state.tree = children;
        this.diffLayer(mount.id, rel, children, state);
        return;
      }
      // 同一笔记可能两处显示（原位 + 父笔记名下的虚拟子行，2026-11-23），
      // 两行 rel 相同——子层要挂到全部匹配行，否则其中一行展开是空的。
      const parents = this.findNodes(state.tree, rel);
      if (!parents.length) {
        // 父层还没挂进树（open 里残留的深层 rel、父目录刚被删/改名）：
        // 撤掉 loaded，等父层到位后再加载——否则这层被永久跳过，表现为
        // 「展开空白、重启才好」（2026-11-27 用户实报）。
        state.loaded.delete(rel);
        return;
      }
      for (const parent of parents) {
        parent.children = children;
        parent.empty = children.length === 0;
      }
      this.diffLayer(mount.id, rel, children, state);
      return;
    }

    const dirAbs = rel ? joinAbs(mount.path, rel) : mount.path;
    // Guard for mounted-FILE roots and races where the entry vanished:
    // readdir on a non-directory would only produce a confusing error.
    // 不占 loaded：目录可能只是还没出现（刚建/刚同步）或被临时移走，撤掉标记
    // 让下次 render 还能重试——否则这条 rel 永久空白（同库内分支的父缺失）。
    if (!isDirectory(dirAbs)) {
      state.loaded.delete(rel);
      return;
    }
    const { entries } = scanExternal(dirAbs, {
      shouldEnterDir: (childRel) => !dirPruned(rel ? `${rel}/${childRel}` : childRel, f),
      keepFile: (childRel) => entryMatches(rel ? `${rel}/${childRel}` : childRel, f),
      depth: 0,
    });

    const children: MountNode[] = this.applyHideRules(
      entries.map((e) => ({
        name: e.name,
        rel: rel ? `${rel}/${e.rel}` : e.rel,
        abs: e.abs,
        isDir: e.isDir,
        size: e.size,
        mtime: e.mtime,
        children: [],
      })),
    );
    // Folders first, then files; drag-mode display order applies within each class.
    this.sortChildren(mount.id, rel, children);

    if (!rel) {
      state.tree = children;
      this.diffLayer(mount.id, rel, children, state);
      return;
    }
    const parent = this.findNode(state.tree, rel);
    if (!parent) {
      // 与库内分支同因：挂载点还不在树里，撤掉 loaded 留待下次重试。
      state.loaded.delete(rel);
      return;
    }
    parent.children = children;
    parent.empty = children.length === 0;
    this.diffLayer(mount.id, rel, children, state);
  }

  /** 合并挂载读一层：本地来源同步扫描，百度来源异步列目录，再统一叠加。 */
  private loadLayerMerged(mount: ExternalMount, rel: string, state: MountState): void {
    if (state.loaded.has(rel)) return;
    state.loaded.add(rel);
    state.loading = true;

    const filtering = this.plugin.settings.mountFilterEnabled !== false;
    const f = filtering
      ? compileFilter({ include: mount.include, exclude: mount.exclude })
      : compileFilter(EMPTY_FILTER);
    const sources = mergedSourcePaths(mount);
    if (sources.length < 2) {
      state.loading = false;
      state.error = '合并挂载需要至少两个来源。';
      state.loaded.delete(rel);
      this.render();
      return;
    }

    void this.loadLayerMergedAsync(mount, rel, state, f, sources);
  }

  private async loadLayerMergedAsync(
    mount: ExternalMount,
    rel: string,
    state: MountState,
    f: ReturnType<typeof compileFilter>,
    sources: string[],
  ): Promise<void> {
    const groups: MergeLayerGroup[] = [];
    const missing: string[] = [];
    const remoteErrors: string[] = [];

    for (const source of sources) {
      if (isRemotePath(source)) {
        const dirVPath = rel ? remoteChildVPath(source, rel) : source;
        try {
          const remoteEntries = await this.listRemoteDir(dirVPath);
          const normalized = remoteEntries
            .map((entry) => {
              const logicalRel = mergedRemoteRel(source, entry.abs, entry.name, rel);
              return { ...entry, rel: logicalRel, children: [] };
            })
            .filter((entry) =>
              entry.isDir ? !dirPruned(entry.rel, f) : entryMatches(entry.rel, f),
            );
          groups.push({ root: source, entries: normalized, kind: 'remote' });
        } catch (e) {
          const msg = String((e as Error)?.message || e);
          remoteErrors.push(`云端来源 ${remoteShortName(source)} 读取失败：${msg}`);
        }
        continue;
      }

      // 只有「来源根不存在」才算本地来源缺失；某个来源没有这一层子目录、
      // 或这一层在某个来源里是**同名文件**，都是叠加语义本身，不报错。
      if (!isDirectory(source)) {
        missing.push(source);
        continue;
      }
      const dirAbs = rel ? joinAbs(source, rel) : source;
      if (!isDirectory(dirAbs)) continue;
      const { entries } = scanExternal(dirAbs, {
        shouldEnterDir: (childRel) => !dirPruned(rel ? `${rel}/${childRel}` : childRel, f),
        keepFile: (childRel) => entryMatches(rel ? `${rel}/${childRel}` : childRel, f),
        depth: 0,
      });
      // scanExternal 的 rel 是相对「正在读的目录」；合并树要求相对挂载根，
      // 深层展开时把父级 rel 补回去，否则节点的 identity 只剩余文件名。
      groups.push({
        root: source,
        entries: rel ? entries.map((e) => ({ ...e, rel: `${rel}/${e.rel}` })) : entries,
        kind: 'local',
      });
    }

    if (this.states.get(mount.id) !== state) return; // 挂载已卸载/重扫

    const errors: string[] = [];
    if (f.errors.include) errors.push(`包含正则无效，已忽略：/${f.errors.include}/`);
    if (f.errors.exclude) errors.push(`排除正则无效，已忽略：/${f.errors.exclude}/`);
    if (missing.length) errors.push(`部分来源不存在：${missing.join('；')}`);
    errors.push(...remoteErrors);

    const merged = groups.length ? mergeOverlayLayers(groups).nodes : [];
    const children = this.applyHideRules(merged);
    this.sortChildren(mount.id, rel, children);
    state.error = errors.length ? errors.join('；') : undefined;
    state.loading = false;

    if (!rel) {
      state.tree = children;
      this.diffLayer(mount.id, rel, children, state);
    } else {
      const parent = this.findNode(state.tree, rel);
      if (!parent) {
        state.loaded.delete(rel);
        this.render();
        return;
      }
      parent.children = children;
      parent.empty = children.length === 0;
      this.diffLayer(mount.id, rel, children, state);
    }

    // 百度来源是异步的：冷启动/重扫时深层展开请求可能早于父层数据到达。
    // 父层到位后把已展开但还没加载的子层继续推进，形成链式恢复。
    for (const child of children) {
      if (child.isDir && state.open.has(child.rel) && !state.loaded.has(child.rel)) {
        this.loadLayer(mount, child.rel, state);
      }
    }

    this.render();
  }

  /**
   * 远端目录接口的统一分发。普通 remote 挂载与 merged 里的百度来源共用，
   * 避免两处各写一份前缀判断。
   */
  private async listRemoteDir(dirVPath: string): Promise<MountNode[]> {
    if (isImapPath(dirVPath)) return imapListDir(dirVPath, this.app);
    if (isBmarksPath(dirVPath)) return bmarksListDir(dirVPath, this.app);
    if (isGitRepoPath(dirVPath)) return gitListDir(dirVPath);
    if (isOneDrivePath(dirVPath)) return odListDir(dirVPath);
    if (isOutlookPath(dirVPath)) return mailListDir(dirVPath);
    return bdListDir(dirVPath);
  }

  /** 编译后的隐藏/例外名单缓存（设置内容变了才重新编译）。 */
  private hideRuleCache: { key: string; rules: HideRules } | null = null;

  /** 当前生效的隐藏规则（隐藏名单 + 例外名单，见 mountFilter.compileHideRules）。 */
  private currentHideRules(): HideRules {
    const hide = this.plugin.settings.hidePatterns ?? [];
    const show = this.plugin.settings.showPatterns ?? [];
    const key = `${hide.join('\u0001')}\u0000${show.join('\u0001')}`;
    if (this.hideRuleCache?.key === key) return this.hideRuleCache.rules;
    const rules = compileHideRules(hide, show);
    this.hideRuleCache = { key, rules };
    return rules;
  }

  /**
   * 名单过滤：隐藏项**根本不进树**——不渲染、不参与统计/搜索，目录命中时
   * 整棵剪掉（连子层都不会被 readdir）。返回新数组，调用方照常排序/挂树。
   */
  private applyHideRules(children: MountNode[]): MountNode[] {
    const rules = this.currentHideRules();
    // Office/LibreOffice owner files are application noise. Drop them before
    // diffLayer sees them, otherwise opening a Word document creates a green
    // "新增" badge (and closing it looks like a deletion) even though the lock
    // file is not user content. Default on; setting can turn it off.
    let out = filterOfficeLocks(children, this.plugin.settings.ignoreOfficeLocks !== false);
    if (!rules.active) return out;
    return out.filter((n) => !isHiddenByRules(n.rel, n.name, rules));
  }

  /**
   * 与上次该层加载的子项对比 → 路径状态徽标（new = 本会话首次出现的文件，
   * mod = mtime 变了）。首次加载的层静默建档（文件不是「新」——只是第一次
   * 被扫描）；之后每次重载/重扫的差量出徽标。基线随 load 更新。
   */
  private diffLayer(mountId: string, rel: string, children: MountNode[], state: MountState): void {
    const key = mountId + ' ' + rel;
    const prev = this.layerBaselines.get(key);
    const baseline = new Map<string, number>();
    for (const c of children) {
      if (c.isDir) continue;
      const old = prev?.get(c.rel);
      if (old === undefined) {
        if (prev) state.pathStates.set(c.rel, 'new');
      } else if (old !== (c.mtime ?? 0)) {
        state.pathStates.set(c.rel, 'mod');
      }
      baseline.set(c.rel, c.mtime ?? 0);
    }
    this.layerBaselines.set(key, baseline);
  }

  /** 层基线（mountId+rel → 子文件 rel→mtime），会话级。 */
  private layerBaselines = new Map<string, Map<string, number>>();

  /**
   * remote 挂载读一层（github:// / gitee:// 走整树缓存 + gitListDir；
   * bdpan:// 走目录缓存 + bdListDir）。
   *
   * loaded 立即标记 + in-flight 去重：展开点击是同步回调，请求在途时再次
   * 展开/渲染不能重复发请求；数据到达后挂 children 并重绘。挂载被卸载/
   * 重扫（state 已被替换）时旧请求的结果直接丢弃。
   */
  private loadLayerRemote(mount: ExternalMount, rel: string, state: MountState): void {
    if (state.loaded.has(rel)) {
      // 已在加载中：占住 loading 提示即可，无需再发
      return;
    }
    state.loaded.add(rel);
    state.loading = true;
    const dirVPath = remoteChildVPath(mount.path, rel);
    void (async () => {
      try {
        let children = await this.listRemoteDir(dirVPath);
        // 挂载单个远端文件:目录接口对文件路径返回空列表 —— 查树接口里该路径
        // 本身,是文件就按「单文件挂载」渲染成一行(与库外挂单文件同款)
        if (children.length === 0 && !rel && isGitRepoPath(mount.path)) {
          const info = await gitEntryInfo(dirVPath);
          if (info && !info.isDir) {
            children = [{
              name: dirVPath.split('/').pop() || 'file',
              rel: dirVPath.split('/').pop() || 'file',
              abs: dirVPath,
              isDir: false,
              size: info.size,
              children: [],
            }];
          }
        }
        // git 远端每层 API 只返回「直接子名」(gitListDir/toNode 的 rel),
        // 而 MountNode.rel 契约是「相对挂载根的完整路径」。展开深层时必须
        // 累积父级 rel,否则 loadLayerRemote 拼 dirVPath 丢祖先段 → 列错目录
        // → 子目录内容空白(2026-11-25 实报 gitee://.../atguigu/import_process)。
        // gitRepoBrowser / gitRepoModal 用 node.abs 递归,不受这里影响。
        if (rel && isGitRepoPath(mount.path) && children.length) {
          children = children.map((c) => ({ ...c, rel: accumulateGitChildRel(rel, c.rel) }));
        }
        // 隐藏/例外名单：远端挂载同一套规则（rel 是挂载内相对路径）
        children = this.applyHideRules(children);
        if (this.states.get(mount.id) !== state) return; // 挂载已卸载/重扫
        if (!rel) {
          state.tree = children;
        } else {
          const parent = this.findNode(state.tree, rel);
          if (parent) {
            parent.children = children;
            parent.empty = children.length === 0;
          }
        }
        // 远端是异步的:冷启动/重扫时 reloadOpenLayers 按深度从浅到深调
        // loadLayer,但深层的请求会在父层数据到达前就被短路。父层数据到位后
        // 在这里把「已展开但还没加载」的子层接着推进,形成链式恢复。
        for (const c of children) {
          if (c.isDir && state.open.has(c.rel) && !state.loaded.has(c.rel)) {
            this.loadLayer(mount, c.rel, state);
          }
        }
        state.loading = false;
        state.error = undefined;
      } catch (e) {
        if (this.states.get(mount.id) !== state) return;
        state.loading = false;
        state.error = String((e as Error)?.message || e);
      }
      this.render();
    })();
  }

  /**
   * Sort one directory's children: folders first, then files, A→Z — then
   * raise the names the user dragged into their saved order (folders stay
   * before files; custom order only reorders within each class). Names not
   * in the saved list keep the stock sort, so a stale entry (renamed or
   * deleted on disk) is simply ignored — no cleanup pass needed.
   */
  private sortChildren(mountId: string, rel: string, children: MountNode[]): void {
    children.sort((a, b) => (a.isDir === b.isDir ? compareNames(a.name, b.name) : a.isDir ? -1 : 1));
    const order = this.plugin.settings.mountTreeOrder?.[mountId]?.[rel];
    if (!order || order.length === 0) return;
    const rank = new Map(order.map((n, i) => [n, i]));
    const last = order.length;
    children.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      const ra = rank.get(a.name) ?? last;
      const rb = rank.get(b.name) ?? last;
      return ra !== rb ? ra - rb : compareNames(a.name, b.name);
    });
  }

  /**
   * Persist a drag reorder at one LEVEL: put `draggedKey` just above
   * `targetKey` in the DISPLAY order of `parentRel`, save, and re-render.
   * Display order only; the filesystem is never touched.
   *
   * Keys are the merged sibling identities (`orderedLevel`): a real child is
   * its name, a nested mount is `mount:<id>` — so a mount head can be dropped
   * between real siblings and vice versa with one shared key space.
   *
   * The saved order is the FULL sibling list as currently displayed, not a
   * sparse "names the user touched" list: splicing into a sparse list put
   * unsaved targets' positions out of reach (a drop on a name the list did
   * not yet contain pushed the dragged name to the END, so items visibly
   * jumped to wrong slots — the 乱跑 report). Full lists stay small, stale
   * keys are skipped at apply time, and entries created later still append
   * after the saved ones.
   */
  private reorderLevelRow(hostId: string, parentRel: string, draggedKey: string, targetKey: string): void {
    if (draggedKey === targetKey) return;
    const st = this.states.get(hostId);
    const list = parentRel ? this.findNode(st?.tree ?? [], parentRel)?.children ?? null : st?.tree ?? null;
    if (!list) return;

    // Rebuild the display order from what is actually shown right now (real
    // children AND nested mount heads), then splice the dragged key in.
    const display = this.orderedLevel(hostId, parentRel, list);
    if (display.length < 2) return;
    const keys = display.map((e) => e.key).filter((k) => k !== draggedKey);
    const ti = keys.indexOf(targetKey);
    if (ti < 0) return;
    keys.splice(ti, 0, draggedKey);

    const all = this.plugin.settings.mountTreeOrder ?? {};
    this.plugin.settings.mountTreeOrder = {
      ...all,
      [hostId]: { ...(all[hostId] ?? {}), [parentRel]: keys },
    };
    void this.plugin.saveSettings();

    // Mirror the new order onto the live node array so the cached tree stays
    // tidy (mount heads live in settings and need no mirror). flatten re-derives
    // the display order from `mountTreeOrder` anyway; this only keeps the two
    // in sync for anything that still reads the raw array.
    const byKey = new Map(display.filter((e) => e.kind === 'node').map((e) => [e.key, e.node]));
    const ordered = keys.map((k) => byKey.get(k)).filter((n): n is MountNode => !!n);
    for (const c of list) if (!keys.includes(c.name)) ordered.push(c);
    list.length = 0;
    list.push(...ordered);
    this.render();
  }

  /** Find a node by its mount-relative path among the layers loaded so far. */
  /** 当前正在编辑文件的绝对路径：库内文件取库根+路径；挂载树打开的库外文件
   *  没有 TFile，从外部视图的 abs 拿。视图类型用字符串比对而不是 import，
   *  避免 main → mountPanel → ExternalBlockView → main 循环依赖。
   *  名单必须覆盖**所有**带 abs 的外部视图：external-block（md）、
   *  external-code（py 等代码文件）、external-file（库外 md 原生视图）、
   *  code-doc（旧混合视图）。漏一个 = 那类文件点定位提示「当前没有打开的
   *  文件」（2026-10-29 用户报：py 文件定位不了，external-code 不在名单）。 */
  /**
   * 最近活跃的文件类叶子。点侧栏工具栏会把 activeLeaf 抢成面板自身，
   * getActiveFile() 随之变 null（第二次点定位就没反应）——按 Obsidian
   * 内部 activeTime 兜底取回最近的文件标签页。
   */
  private lastFileLeaf(): WorkspaceLeaf | null {
    const ws = this.app.workspace;
    // 普通文件视图（含原生图片/PDF/音频）也列进来：侧栏抢焦点后要靠
    // activeTime 把它们找回来。
    const types = ['markdown', 'image', 'video', 'audio', 'pdf', 'md-editor', ...EXTERNAL_ABS_VIEW_TYPES];
    const leaves = types.flatMap((t) => ws.getLeavesOfType(t));
    return (
      leaves.sort(
        (a, b) =>
          ((b as unknown as { activeTime?: number }).activeTime ?? 0) -
          ((a as unknown as { activeTime?: number }).activeTime ?? 0),
      )[0] ?? null
    );
  }

  /** 从叶子上取 file（TFile 或库外 TExternalFile），侧栏叶子没有。 */
  private fileOfLeaf(leaf: WorkspaceLeaf | null): TAbstractFile | null {
    return ((leaf?.view as unknown as { file?: TAbstractFile } | undefined)?.file ?? null);
  }

  /** 活动叶子是否在侧栏。侧栏抢焦点时 activeLeaf 不是文件、getActiveFile()
   *  为 null，但用户仍希望树里保留当前文档高亮；主区切到 HOME/新标签页时
   *  则不能回退到“最近打开的文件”，否则文件关闭后高亮会残留。 */
  private activeLeafIsSidebar(): boolean {
    const root = (this.app.workspace.activeLeaf as unknown as {
      getRoot?: () => { containerEl?: HTMLElement };
    } | null)?.getRoot?.();
    return !!root?.containerEl?.classList.contains('mod-sidedock');
  }

  /** 当前活跃的外部 abs 视图（图片/视频/库外代码块等），没有则 null。 */
  private activeAbsView(): WorkspaceLeaf | null {
    const leaves: Array<WorkspaceLeaf | null> = [this.app.workspace.getMostRecentLeaf()];
    // 只有侧栏抢焦点时才回退最近文件；主区非文件视图（HOME/新标签页）
    // 代表“当前没有打开文档”，不能把旧文件继续高亮。
    if (this.activeLeafIsSidebar()) leaves.push(this.lastFileLeaf());
    return (
      leaves.find((leaf) => {
        const view = leaf?.view as { getViewType?: () => string; abs?: string } | undefined;
        const vt = view?.getViewType?.();
        return !!vt && EXTERNAL_ABS_VIEW_TYPES.has(vt) && !!view!.abs;
      }) ?? null
    );
  }

  /**
   * 从绝对路径反查库内相对路径（仅当它确实是库内文件时）。
   * 外部视图（vt-image 等）没有 view.file，getActiveFile() 还可能残留
   * 旧 TFile；用 abs 反查才是可靠来源。
   */
  /**
   * 库目录的磁盘绝对路径。桌面 FileSystemAdapter 只有 getBasePath()，Android
   * 移动端适配器只有 basePath 字段（没有 getBasePath 方法）。此前直接调
   * adapter.getBasePath() 在手机端抛 TypeError，且发生在 render() 刚清空
   * contentEl 之后，导致移动端虚拟文档树「有时整片空白」(2026-12-16 实报)。
   */
  private vaultBasePath(): string {
    const adapter = this.app.vault.adapter as unknown as {
      getBasePath?: () => string;
      basePath?: string;
    };
    try {
      if (typeof adapter.getBasePath === 'function') {
        const base = adapter.getBasePath();
        if (base) return base;
      }
    } catch {
      /* fall through to basePath */
    }
    return adapter.basePath ?? '';
  }

  private vaultRelFromAbs(abs: string): string | null {
    try {
      const base = this.vaultBasePath().replace(/\\/g, '/').replace(/\/+$/, '');
      const a = abs.replace(/\\/g, '/');
      if (!base || !a.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null;
      const rel = a.slice(base.length + 1);
      return this.app.vault.getAbstractFileByPath(rel) ? rel : null;
    } catch {
      return null;
    }
  }

  private activeAbsPath(): string | null {
    // 外部块视图优先：getActiveFile 对它返回 null，甚至可能残留上一个
    // 库内文件的 TFile —— 那会让定位静默走“不在任何挂载内”分支。
    const absView = this.activeAbsView();
    if (absView) return (absView.view as unknown as { abs: string }).abs;
    const f =
      this.app.workspace.getActiveFile() ??
      (this.activeLeafIsSidebar() ? this.fileOfLeaf(this.lastFileLeaf()) : null);
    if (f) {
      // 恢复的库外文件标签页（Obsidian 1.14+ TExternalFile）的 path 是
      // `file:E:/...` 伪路径，不能再拼到库根后面（会得到
      // `<vault>/file:E:/...`，任何挂载都匹配不上 → 点定位没反应）。
      // 2026-11-24 用户「直接打开主库、用恢复的标签页点定位无反应」实证。
      const raw = f.path.replace(/\\/g, '/');
      if (raw.startsWith('file:')) {
        try {
          return decodeURIComponent(raw.slice(5)).replace(/^\/+/, '');
        } catch {
          return raw.slice(5);
        }
      }
      if (/^[A-Za-z]:\//.test(raw)) return raw; // 已经是绝对路径
      const base = this.vaultBasePath().replace(/[\\/]+$/, '');
      return base ? `${base}/${raw}` : raw;
    }
    return null;
  }

  /** 活动文件是否是真正的库内文件（相对路径）；库外伪路径返回 null。 */
  private activeVaultRelativePath(): string | null {
    const f =
      this.app.workspace.getActiveFile() ??
      (this.activeLeafIsSidebar() ? this.fileOfLeaf(this.lastFileLeaf()) : null);
    if (!f) return null;
    const raw = f.path.replace(/\\/g, '/');
    if (raw.startsWith('file:') || /^[A-Za-z]:\//.test(raw)) return null;
    return raw;
  }

  /**
   * 当前文件可能落进哪些挂载（库内相对域 + 库外绝对域）。同一文件可能同时
   * 出现在多个挂载里，返回候选供「定位」和常驻高亮共用。
   */
  private activeFileCandidates(
    abs: string,
    vaultRelOverride?: string | null,
  ): Array<{ mount: ExternalMount; mountId: string; rel: string; kind: 'vault' | 'external' }> {
    const all = [
      this.effectiveVaultRootMount(),
      ...(this.plugin.settings.externalMounts ?? []).filter((m) => m.id !== VAULT_ROOT_MOUNT_ID),
    ].filter((m) => m.enabled !== false);
    const candidates: Array<{
      mount: ExternalMount;
      mountId: string;
      rel: string;
      kind: 'vault' | 'external';
    }> = [];
    const vaultRel = vaultRelOverride !== undefined
      ? vaultRelOverride
      : this.activeAbsView() ? this.vaultRelFromAbs(abs) : this.activeVaultRelativePath();
    if (vaultRel) {
      for (const vm of all
        .filter(isVaultMount)
        .slice()
        .sort((a, b) => b.path.length - a.path.length)) {
        if (!(vm.path === '' || vaultRel === vm.path || vaultRel.startsWith(`${vm.path}/`))) continue;
        const rel =
          vm.path === '' ? vaultRel : vaultRel === vm.path ? '' : vaultRel.slice(vm.path.length + 1);
        candidates.push({ mount: vm, mountId: vm.id, rel, kind: 'vault' });
      }
    }
    const norm = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
    const target = norm(abs);
    for (const m of all
      .filter((x) => !isVaultMount(x))
      .slice()
      .sort((a, b) => b.path.length - a.path.length)) {
      const roots = isMergedMount(m) ? mergedSourcePaths(m) : [m.path];
      for (const rootRaw of roots) {
        const root = norm(rootRaw);
        if (!(target === root || target.startsWith(root + '/'))) continue;
        const rootSlash = rootRaw.replace(/[\\/]+$/, '').replace(/\\/g, '/');
        const absSlash = abs.replace(/\\/g, '/');
        const rel = absSlash.toLowerCase().startsWith(rootSlash.toLowerCase())
          ? absSlash.slice(rootSlash.length).replace(/^\/+/, '')
          : '';
        candidates.push({ mount: m, mountId: m.id, rel, kind: 'external' });
        break;
      }
    }
    return candidates;
  }

  /**
   * 当前打开文档在树里的目标身份。设置关闭或文件不在任何挂载内时返回 null。
   * 不触发扫描：只读现有 state 的 loaded/open 给 pickRevealTarget 打分。
   */
  private resolveActiveFileRow(): { mountId: string; rel: string } | null {
    if (this.plugin.settings.mountHighlightActiveFile === false) return null;
    const abs = this.activeAbsPath();
    if (!abs) return null;
    const candidates = this.activeFileCandidates(abs);
    if (!candidates.length) return null;
    const target = pickRevealTarget(
      candidates,
      (mountId) => this.states.get(mountId),
      this.plugin.settings.revealPrefer ?? 'expanded',
    );
    return target ? { mountId: target.mountId, rel: target.rel } : null;
  }

  /** 活动文件切换时只更新高亮类，不重绘整棵树（保留滚动位置/展开态）。 */
  refreshActiveFileHighlight(): void {
    this.activeFileRow = this.resolveActiveFileRow();
    for (const el of Array.from(
      this.contentEl.querySelectorAll<HTMLElement>(
        '.logseq-mount-row.is-current, .logseq-mount-head.is-current',
      ),
    )) {
      el.classList.remove('is-current');
    }
    const active = this.activeFileRow;
    if (!active) return;
    const sel =
      `:is(.logseq-mount-row, .logseq-mount-head)` +
      `[data-mount="${CSS.escape(active.mountId)}"][data-rel="${CSS.escape(active.rel)}"]`;
    for (const el of Array.from(this.contentEl.querySelectorAll<HTMLElement>(sel))) {
      el.classList.add('is-current');
    }
  }

  /**
   * 按绝对路径在树里定位（页面属性里的 `tine-link-paths` 圆点用）。
   * 与「定位当前文件」共用候选与展开逻辑，但目标不依赖当前打开的文档。
   */
  revealAbsolutePath(abs: string): boolean {
    if (!abs) return false;
    const candidates = this.activeFileCandidates(abs, this.vaultRelFromAbs(abs));
    if (!candidates.length) return false;
    const target1 = pickRevealTarget(
      candidates,
      (mountId) => this.states.get(mountId),
      this.plugin.settings.revealPrefer ?? 'expanded',
    );
    if (!target1) return false;
    this.revealInMount(target1.mount, target1.rel);
    return true;
  }

  /**
   * 定位当前文件：把正在编辑的文件在树里展开到可见——逐级 loadLayer + 展开
   * 祖先目录（只改面板显示状态，文件系统不动），渲染后滚动到该行并短暂高亮。
   * 虚拟滚动下行可能不在视口带内：按固定行高直接算出滚动位置。
   */
  private revealActiveFile(): void {
    const abs = this.activeAbsPath();
    if (!abs) {
      new Notice('当前没有打开的文件');
      return;
    }
    // 候选 = 所有能匹配到该文件的挂载（库内相对域 + 库外绝对域）。同一文件
    // 可能同时落在多个挂载里（主库 260817/.../STEP1.md 同时在库根和库外
    // 挂载 260817 下）：不再「先命中库内就 return」，而是交给
    // pickRevealTarget 优先挑**已展开/已加载该文件路径**的那一份（用户
    // 2026-11-24 要求），否则按更具体的挂载根兜底。
    const candidates = this.activeFileCandidates(abs);
    if (!candidates.length) {
      new Notice('当前文件不在任何挂载目录内');
      return;
    }
    // 候选挂载的展开状态取当前面板扫描缓存（scan 只读缓存,不重扫盘）。
    const target1 = pickRevealTarget(candidates, (mountId) => {
      const candidate = candidates.find((c) => c.mountId === mountId);
      return candidate ? this.scan(candidate.mount) : undefined;
    }, this.plugin.settings.revealPrefer ?? 'expanded');
    if (!target1) return;
    this.revealInMount(target1.mount, target1.rel);
  }

  /**
   * 定位到某挂载内 `rel`（相对挂载根，'' = 挂载根）：沿 attachTo 链展开宿主
   * 头行（嵌套挂载行不渲染就无从定位），逐层 loadLayer + 展开祖先，渲染后
   * 滚动定位。库内/库外挂载共用——loadLayer 内部按 kind 分流。
   */
  private revealInMount(mount: ExternalMount, rel: string): void {
    const all = [
      this.effectiveVaultRootMount(),
      ...(this.plugin.settings.externalMounts ?? []).filter((m) => m.id !== VAULT_ROOT_MOUNT_ID),
    ].filter((m) => m.enabled !== false);
    // 宿主链:嵌套挂载 → … → 顶层,顺序展开头行(环被 mountsFrom 清过,但仍设防)。
    // attachTo 可能是 `hostId/rel`,归属看 hostId。
    const byId = new Map(all.map((m) => [m.id, m]));
    const chain: ExternalMount[] = [];
    let cur: ExternalMount | undefined = mount;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.attachTo ? byId.get(mountHostOf(cur.attachTo).hostId) : undefined;
    }
    for (const m of chain) this.scan(m).open.add('');
    const state = this.scanWithLayers(mount);
    // 单文件挂载根：头行即文件本身（不可展开,无子行）,定位目标就是头行
    // （rel=''）——旧实现把 rel 改指文件名找子行,子行已不存在（2026-11-07
    // 用户实报「挂载文件下面多了自身」后一并调整）。
    // 2026-11-23：parent 挂载的笔记原位保留，不再摘出——定位走下面的普通
    // ancestors 路径即可落到原位的那一行，无需再沿显示父链展开。
    let acc = '';
    for (const seg of rel.split('/').filter(Boolean)) {
      if (!state.loaded.has(acc)) this.loadLayer(mount, acc, state);
      state.open.add(acc);
      acc = acc ? `${acc}/${seg}` : seg;
    }
    // 挂载根自身被定位时 rel 为空：consumePendingReveal 找不到行就停在区段。
    this.pendingReveal = { mountId: mount.id, rel: acc };
    this.render();
    this.consumePendingReveal();
  }

  /**
   * vault 结构事件（建/删/改名）回调：只强刷库内挂载的扫描缓存再重绘——
   * 库外磁盘扫描开销大，不动；库内各层读的是内存里的 vault 树，代价极低。
   * 由 main.ts 的 vault 事件（去抖后）调用。
   */
  refreshVaultMounts(): void {
    // 内置库根挂载恒在（面板第一行），必须一起强刷——否则 vault 建/删/改名
    // 后只有显式挂载项刷新，根树停在旧状态。已物化时用真实条目避免同 id
    // 双份扫描。
    invalidateVaultParentPlans();
    const root = this.effectiveVaultRootMount();
    const mounts = [
      root,
      ...(this.plugin.settings.externalMounts ?? []).filter((m) => m.id !== VAULT_ROOT_MOUNT_ID),
    ].filter((m) => m.enabled && isVaultMount(m));
    for (const m of mounts) {
      const st = this.scan(m, true);
      this.reloadOpenLayers(m, st);
    }
    this.render();
  }

  /** 找到定位目标行并高亮；行不在视口带内时按固定行高滚动到它。 */
  private consumePendingReveal(): void {
    const pend = this.pendingReveal;
    if (!pend) return;
    // 目标行可能是文件挂载的头行（单文件挂载不可展开,头行即文件,rel=''）,
    // 选择器一并匹配头行;文件夹挂载的头行无 data-rel,不会误中。
    const sel = `:is(.logseq-mount-row, .logseq-mount-head)[data-mount="${CSS.escape(pend.mountId)}"][data-rel="${CSS.escape(pend.rel)}"]`;
    requestAnimationFrame(() => {
      this.pendingReveal = null;
      // 高亮走画笔时点（revealGlow）：scrollIntoView/scrollTop 触发的虚拟
      // 重绘会反复重建行元素,当场加类随旧元素一起丢弃（实测高亮闪失）。
      // 窗口内每次 paint 重上,平滑滚动/慢机不丢；过期后由兜底 timeout 摘类。
      this.revealGlow = { mountId: pend.mountId, rel: pend.rel, until: Date.now() + 2000 };
      const row = this.contentEl.querySelector(sel) as HTMLElement | null;
      if (row) {
        row.addClass('is-reveal-row');
        row.scrollIntoView({ block: 'center' });
      } else {
      // 目标行在视口带外：用固定行高算出它在滚动容器里的位置。
      // 嵌套挂载的行渲染在其顶层祖先的区段里,section 按宿主链向上找。
      // 清单与 render() 同源（含合成库根）——否则定位到库内挂载时 byId
      // 查不到宿主/自身,兜底滚动直接失效。
      const allMounts = [
        this.effectiveVaultRootMount(),
        ...(this.plugin.settings.externalMounts ?? []).filter((m) => m.id !== VAULT_ROOT_MOUNT_ID),
      ];
      const byId = new Map(allMounts.map((m) => [m.id, m]));
      let sectionId = pend.mountId;
      const seenIds = new Set<string>([sectionId]);
      while (byId.get(sectionId)?.attachTo && byId.has(mountHostOf(byId.get(sectionId)!.attachTo!).hostId) && !seenIds.has(mountHostOf(byId.get(sectionId)!.attachTo!).hostId)) {
        sectionId = mountHostOf(byId.get(sectionId)!.attachTo!).hostId;
        seenIds.add(sectionId);
      }
      const section = this.contentEl.querySelector(`.logseq-mount-section[data-mount-id="${CSS.escape(sectionId)}"]`);
      const sectionState = this.states.get(sectionId);
      const sectionMount = byId.get(sectionId);
      const scroller = this.scrollEl;
      if (!section || !sectionState || !sectionMount || !scroller) return;
      // 用宿主区段自己的 state 拍平;嵌套子树(含目标行)由 emitMountHead 编织进来
      const rows = this.flatten(sectionMount, sectionState);
      const idx = rows.findIndex((r) => r.kind === 'node' && r.mount.id === pend.mountId && r.node.rel === pend.rel);
      if (idx < 0) return;
      const spacer = section.querySelector('.logseq-mount-spacer') as HTMLElement | null;
      if (!spacer) return;
      const targetTop =
        spacer.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop +
        idx * MOUNT_ROW_HEIGHT;
      scroller.scrollTop = Math.max(0, targetTop - scroller.clientHeight / 2 + MOUNT_ROW_HEIGHT / 2);
      // 滚动触发 paint 后行进 DOM,画笔按 revealGlow 自动上高亮。
      }
    });
    // 过期兜底：窗口内无后续重绘时类还挂着,到点手动摘。
    window.setTimeout(() => {
      if (this.revealGlow && this.revealGlow.until <= Date.now()) this.revealGlow = null;
      this.contentEl.querySelector(sel)?.removeClass('is-reveal-row');
    }, 2100);
  }

  private findNode(list: MountNode[], rel: string): MountNode | null {
    return this.findNodes(list, rel)[0] ?? null;
  }

  /** 找出所有 rel 匹配的行——parent 两处显示后同一笔记有多行，都要挂子层。 */
  private findNodes(list: MountNode[], rel: string): MountNode[] {
    const out: MountNode[] = [];
    const walk = (nodes: MountNode[]): void => {
      for (const n of nodes) {
        if (n.rel === rel) out.push(n);
        // parent 属性挂载后文件节点也带（虚拟）子层，一并下潜
        if (n.isDir || n.children.length > 0) walk(n.children);
      }
    };
    walk(list);
    return out;
  }

  // ------------------------------------------------------------------
  // rendering
  // ------------------------------------------------------------------

  /**
   * 内置 vault 根挂载（面板顶部的第一行，label = 库名）。path 为 '' = 库根
   * （vaultFs 的 vaultJoinPath/vaultNodeAt/vaultRootOf 都按此归一）；每次
   * 调用返回新对象，但 id 恒为 '__vault_root__'，scan 缓存因此跨渲染复用。
   */
  private vaultRootMount(): ExternalMount {
    return {
      id: '__vault_root__',
      label: this.plugin.app.vault.getName(),
      path: '',
      kind: 'vault',
      enabled: true,
      pinned: true,
      include: '',
      exclude: '',
      refreshSeconds: 0,
    } as ExternalMount;
  }

  /**
   * 有效库根挂载：已物化（externalMounts 里有 __vault_root__ 条目）用真实
   * 条目——它的 enabled/pinned/数组位置都听用户的；未物化用合成态（恒
   * 可用、恒浮顶）。两者同 id，scan 缓存与展开状态无缝衔接。
   */
  private effectiveVaultRootMount(): ExternalMount {
    const persisted = (this.plugin.settings.externalMounts ?? []).find(
      (m) => m.id === VAULT_ROOT_MOUNT_ID,
    );
    return persisted ?? this.vaultRootMount();
  }

  render(): void {
    const { contentEl } = this;
    // The panel scrolls on contentEl ITSELF (the .view-content), so emptying
    // it empties the scroller — Chromium clamps scrollTop to 0 the moment the
    // last child is removed, and nothing restored it: every toggle / drag
    // reorder / rescan yanked the panel back to the top (展开文件夹页面会
    // 滚动). Capture the position before the wipe and put it back below.
    // 横向同理（2026-11-17 加横向滚动条后 scrollLeft 也会被 wipe 清零）。
    const restoreScrollTop = this.scrollEl ? this.scrollEl.scrollTop : 0;
    const restoreScrollLeft = this.scrollEl ? this.scrollEl.scrollLeft : 0;
    this.toolbarAutoHide?.destroy();
    this.toolbarAutoHide = null;
    contentEl.empty();
    contentEl.addClass('logseq-mount-panel');
    // 横向滚动条标记（styles.css 据此放行 overflow-x 并让行随内容变宽）。
    contentEl.addClass('logseq-mount-leaf');
    // 当前文档高亮身份在每次重绘前重算（文件可能在别处打开/重命名/换挂载）。
    // 这一步只是高亮增强，任何意外（如移动端 adapter 差异）都不能让整个面板
    // 在清空 contentEl 之后中断渲染而变成空白。
    try {
      this.activeFileRow = this.resolveActiveFileRow();
    } catch (error) {
      this.activeFileRow = null;
      console.warn('[virtual-tree] resolveActiveFileRow failed:', error);
    }

    // Viewport painters are rebuilt with the DOM; the scroll listener lives
    // on the panel's scrollable ancestor, which survives re-renders.
    this.rowPainters = [];
    if (this.scrollEl) this.scrollEl.removeEventListener('scroll', this.onScrollRepaint);
    this.scrollEl = this.findScrollEl();
    this.scrollEl?.addEventListener('scroll', this.onScrollRepaint, { passive: true });

    // Pinned mounts float to the top; everything else keeps the order the user
    // dragged it into (see `wireDragReorder`).
    // 嵌套挂载(attachTo 的宿主存在且启用)不在此渲染——它们编进宿主内部的行流;
    // 宿主被卸载/停用时兜底回落顶层,配置不丢。
    // 内置 vault 根挂载（用户 2026-11-05：vault 树也看做一个挂载项）——
    // path 为 ''（库内挂载的"库根"形态，vaultFs.vaultJoinPath 归一处理）；
    // 传磁盘绝对路径会让 getAbstractFileByPath 必然 miss（报"文件不存在"）。
    // 已物化（externalMounts 有同 id 条目）则用真实条目——排序/固定/卸载
    // 都听用户的；未物化用合成态，恒浮顶。
    const all = this.plugin.settings.externalMounts ?? [];
    const vaultRootMount = this.effectiveVaultRootMount();
    // 库根已物化时听**数组序**（与普通挂载同权）——此前无条件强提首位,用户
    // 「挂载项排到库前面」（拖拽 reorderMount 物化 + 挂载位置选「库之前」）
    // 的结果都被这一提作废（2026-11-07 用户实报）。合成态仍恒浮顶。
    const materializedRoot = all.some((m) => m.id === VAULT_ROOT_MOUNT_ID);
    const mounts = (materializedRoot ? all.slice() : [vaultRootMount, ...all])
      .filter((m) => m.enabled)
      .filter((m) => {
        if (!m.attachTo) return true;
        const { hostId } = mountHostOf(m.attachTo);
        const host = all.find((h) => h.id === hostId);
        return !host || !host.enabled;
      })
      .slice()
      .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true));
    this.renderFavoritesSection(contentEl);
    // 标签筛选在工具栏**下面**(用户 2026-11-19: chips 顶在工具栏上方看着突兀)。
    // 最近打开不内嵌本面板(先嫌顶置挡树,后定案拆成独立 dock 面板)——
    // 见 panels/recentOpenPanel.ts,命令面板「最近打开」可开。
    if (mounts.length === 0) {
      const empty = contentEl.createDiv({ cls: 'logseq-mount-panel-empty' });
      empty.createDiv({ text: '还没有挂载。' });
      empty.createDiv({
        cls: 'logseq-mount-panel-hint',
        text: '把库内或库外的文件/文件夹挂到这里；库外 Markdown 会在原地编辑并存回原文件。',
      });
      const add = empty.createEl('button', { cls: 'mod-cta', text: '添加挂载' });
      add.addEventListener('click', (ev) => this.plugin.promptAddMountSplit(ev));
      return;
    }

    // 顶栏工具栏(思源虚拟文档树同款结构):注册表 + 配置渲染,每个按钮可在
    // 「编辑工具栏」里开关归属(顶栏 ⇄ 更多)与排序;「更多」固定在顶栏。
    if (!this.toolbarCfg) {
      this.toolbarCfg = this.plugin.settings.mountToolbar ?? defaultPanelToolbarCfg();
    }
    const bar = contentEl.createDiv({ cls: 'logseq-mount-panel-bar' });
    this.toolbarBarEl = bar;
    const { order, hidden } = resolvePanelToolbar(this.toolbarCfg);
    const dragOn = this.plugin.settings.mountDragMode === true;
    for (const key of order) {
      if (hidden.has(key)) continue;
      const b = panelToolbarButtonByKey(key);
      if (!b) continue;
      const focusCount = this.plugin.focusTargets?.length ?? 0;
      const focusOn = key === 'focus-clear' && focusCount > 0;
      const btn = bar.createEl('button', {
        cls:
          'clickable-icon logseq-mount-panel-btn' +
          (key === 'drag-mode' && dragOn ? ' is-active' : '') +
          (key === 'tag-filter' && this.plugin.activeTagFilterIds.length ? ' is-active' : '') +
          (focusOn ? ' is-active mod-cta' : ''),
        attr: { 'data-tb-action': b.key },
      });
      setIcon(btn, b.icon);
      // 聚集激活时把按钮做成醒目的「取消聚集 (N)」文字态——纯图标在顶栏
      // 太不显眼（2026-11-23 用户实报）。非激活时保持图标 + tooltip。
      if (focusOn) btn.createSpan({ text: ` 取消聚集 (${focusCount})` });
      btn.setAttribute(
        'aria-label',
        key === 'tag-filter' && this.plugin.activeTagFilterIds.length
          ? `${b.label}（${this.plugin.activeTagFilterIds.length} 个激活）`
          : focusOn
            ? `${b.label}（${focusCount} 个目标）`
            : b.label,
      );
    }
    // 「更多」:收进去的按钮(按顶栏同序)+ 固定「编辑工具栏…」入口
    // 窄面板：按钮溢出时垂直滚轮转横向滚动（滚动条隐藏，滚轮是唯一通道）
    bar.addEventListener('wheel', (ev) => {
      if (ev.deltaX !== 0) return; // 触控板横滑走原生
      if (!bar.querySelector('[data-tb-action]')) return;
      const overflow = bar.scrollWidth - bar.clientWidth;
      if (overflow <= 0) return;
      ev.preventDefault();
      bar.scrollLeft += ev.deltaY;
    }, { passive: false });
    const moreBtn = bar.createEl('button', {
      cls: 'clickable-icon logseq-mount-panel-btn',
      attr: { 'data-tb-action': PANEL_TOOLBAR_FIXED },
    });
    setIcon(moreBtn, 'more-horizontal');
    moreBtn.setAttribute('aria-label', '更多');
    bar.addEventListener('click', (ev) => {
      const actionEl = (ev.target as HTMLElement).closest('[data-tb-action]') as HTMLElement | null;
      if (!actionEl) return;
      ev.preventDefault();
      ev.stopPropagation();
      // dataset 键按驼峰规则:data-tb-action → tbAction(用下划线写法取不到值)
      this.runToolbarAction(actionEl.dataset.tbAction || '', ev);
    });
    // 顶栏自动收起：与 Abstract Folder 共用同一套 AutoHideChrome 交互
    // （默认收起，鼠标在面板顶部停留后展开，移出后收起；禁用则常驻）。
    this.toolbarAutoHide = new AutoHideChrome({
      host: contentEl,
      target: bar,
      enabled: this.plugin.settings.mountToolbarAutoHide !== false,
    });

    // 聚集跨挂载生效：只渲染含聚集目标的挂载，其余挂载整体隐藏。
    const focusTargets = this.plugin.focusTargets ?? [];
    const mountsToRender = focusTargets.length
      ? mounts.filter((m) => focusTargets.some((t) => t.mountId === m.id))
      : mounts;
    // 单个挂载渲染失败不得吃掉后面的挂载：此前异常会中断整个循环，
    // 用户看到的是「展开上一个挂载，下面那个挂载整行消失」（2026-12-10
    // Android 实报）。这里就地兜底成一行错误，其余挂载照常绘制。
    for (const m of mountsToRender) {
      try {
        this.renderMount(contentEl, m);
      } catch (error) {
        console.error('[virtual-tree] mount render failed:', m.id, error);
        const section = contentEl.createDiv({ cls: 'logseq-mount-section' });
        const head = section.createDiv({ cls: 'logseq-mount-head' });
        head.createSpan({ text: mountDisplayName(m) });
        section.createDiv({
          cls: 'logseq-mount-error',
          text: `渲染失败：${(error as Error)?.message ?? '未知错误'}`,
        });
      }
    }
    // Restore the scroll position BEFORE the first paint so the viewport band
    // is computed against the real scrollTop, not the post-clamp 0. Clamping
    // to the new scrollable range keeps collapses (shrunk content) honest.
    if (this.scrollEl) {
      this.scrollEl.scrollTop = Math.max(
        0,
        Math.min(restoreScrollTop, this.scrollEl.scrollHeight - this.scrollEl.clientHeight),
      );
      this.scrollEl.scrollLeft = restoreScrollLeft;
    }
    // Repaint with the final DOM in place — geometry measured mid-build can
    // be stale, and the scroll position may have been reset by the rebuild.
    this.pinToolbarHorizontally();
    for (const paint of this.rowPainters) paint();
    this.toolbarAutoHide?.refresh();
    // 同步圆点依赖局域网/OneDrive 模块的就绪状态；它们可能在首屏之后才
    // 完成配置加载。每次重绘后启动一个短轮询，模块就绪后自动补点，
    // 不要求用户手动点一下树。
    this.startSyncBadgePoll();
    // 树里可能有其它模块后补的 title / aria-label（同步圆点、异步标签等）。
    // 每轮重绘后再收口一次，保证不会漏出宿主的黑框或浏览器白框。
    this.treeTooltip?.convert(contentEl);
    // 展开态持久化(去抖):每次渲染(含所有展开/收起切换)后序列化当前
    // states,重启后由 scan() 恢复。
    this.persistOpenStates();
  }

  private syncBadgePollToken = 0;
  private startSyncBadgePoll(): void {
    const token = ++this.syncBadgePollToken;
    let ticks = 0;
    const tick = (): void => {
      if (token !== this.syncBadgePollToken) return;
      void this.repaintSyncBadges();
      ticks += 1;
      if (ticks < 45) window.setTimeout(tick, 2000);
    };
    window.setTimeout(tick, 500);
  }

  /** 展开态去抖回写 settings(800ms);render() 每次都会调,幂等。 */
  private openStateSaveTimer = 0;
  private persistOpenStates(): void {
    if (this.openStateSaveTimer) window.clearTimeout(this.openStateSaveTimer);
    this.openStateSaveTimer = window.setTimeout(() => {
      this.openStateSaveTimer = 0;
      const rec: Record<string, string[]> = {};
      for (const [id, st] of this.states) rec[id] = [...st.open].sort();
      this.plugin.settings.mountOpenState = rec;
      void this.plugin.saveSettings();
    }, 800);
  }

  // ------------------------------------------------------------------
  // 工具栏动作(顶栏按钮与「更多」菜单共用,思源同款统一入口)
  // ------------------------------------------------------------------

  /** 工具栏动作分发;action === 'more' 时弹出「更多」菜单 */
  private runToolbarAction(action: string, ev?: MouseEvent): void {
    if (action === PANEL_TOOLBAR_FIXED) {
      this.showToolbarMoreMenu(ev);
      return;
    }
    if (action === 'locate') {
      void this.revealActiveFile();
    } else if (action === 'mount') {
      // 思源同款：挂载入口分库内（选择器搜库内文件/文件夹）与库外（路径弹窗）。
      // 实现在宿主 promptAddMountSplit——面板空状态与设置页共用同一分流。
      this.plugin.promptAddMountSplit(ev);
    } else if (action === 'git-mount') {
      // 远端挂载入口:仓库地址/我的仓库 → 分支 → 浏览 → 挂载(思源 git-repo-dialog 同款)
      new GitRepoMountModal(this.plugin, {
        onPick: (p) =>
          this.plugin.promptMountEntry({
            kind: 'remote',
            path: p.vPath,
            label: p.label,
            include: '',
            exclude: '',
            refreshSeconds: 0,
            pinned: false,
          }),
      }).open();
    } else if (action === 'baidu-mount') {
      // 百度网盘挂载入口:接入方式配置 → 快捷同步空间/浏览网盘 → 挂载
      new BaiduPanMountModal(this.plugin, {
        onPick: (p) =>
          this.plugin.promptMountEntry({
            kind: 'remote',
            path: p.vPath,
            label: p.label,
            include: '',
            exclude: '',
            refreshSeconds: 0,
            pinned: false,
          }),
      }).open();
    } else if (action === 'onedrive-mount') {
      // OneDrive 挂载入口:接入配置 → 设备码授权 → 浏览驱动器 → 挂载
      new OneDriveMountModal(this.app, {
        onPick: (p) =>
          this.plugin.promptMountEntry({
            kind: 'remote',
            path: p.vPath,
            label: p.label,
            include: '',
            exclude: '',
            refreshSeconds: 0,
            pinned: false,
          }),
      }).open();
    } else if (action === 'outlook-mount') {
      // Outlook 邮箱挂载入口(只读):接入配置 → 设备码授权 → 选文件夹 → 挂载
      new OutlookMailMountModal(this.app, {
        onPick: (p) =>
          this.plugin.promptMountEntry({
            kind: 'remote',
            path: p.vPath,
            label: p.label,
            include: '',
            exclude: '',
            refreshSeconds: 0,
            pinned: false,
          }),
      }).open();
    } else if (action === 'refresh') {
      this.refreshMounts();
    } else if (action === 'trash') {
      // 插件回收站管理器(思源回收站按钮对齐):恢复/彻底删除/清空
      const base = this.plugin.vaultBasePath();
      if (!base) {
        new Notice('无法确定库根路径');
        return;
      }
      new TrashManagerModal(this.app, base, () => this.refreshMounts(), this.plugin.settings.trashPath).open();
    } else if (action === 'drag-mode') {
      // 拖拽模式:开时树行可拖拽排序(仅显示顺序,存 mountTreeOrder)
      this.plugin.settings.mountDragMode = this.plugin.settings.mountDragMode !== true;
      void this.plugin.saveSettings();
      this.render();
    } else if (action === 'collapse-all') {
      // 全部收起:清空各挂载的展开集合(挂载根一并收起,思源「全部收起」同义)
      for (const st of this.states.values()) st.open.clear();
      this.render();
    } else if (action === 'tag-filter') {
      // 标签筛选:工具栏按钮 → 独立面板(用户 2026-11-19 终版:做成一个面板)。
      // 激活集在 plugin.activeTagFilterIds,树行过滤在 flattenHost。
      void this.plugin.activatePanel(VIEW_TYPE_TAG_FILTER_PANEL);
    } else if (action === 'file-props') {
      // 文件属性浏览器（file-props 模块）；筛属性名/属性值/文件夹/扩展名/路径。
      const fp = filePropsOf(this.app);
      if (fp) void fp.openView();
      else new Notice('文件属性模块未启用（设置 → 模块开关）');
    } else if (action === 'focus-clear') {
      // 取消全部聚集（右键「聚集到此」设置；这里一键清除运行态目标）。
      if (this.plugin.focusTargets.length) {
        this.plugin.focusTargets = [];
        this.render();
        new Notice('已取消聚集');
      } else {
        new Notice('当前没有聚集目标');
      }
    } else if (action === 'new-file' || action === 'new-folder') {
      // 新建目标 = 最近点击的目录;没点过就退回第一个挂载的根
      const dir = this.currentDir ?? this.defaultNewDir();
      if (!dir) {
        new Notice('请先挂载一个文件夹,再使用新建');
        return;
      }
      if (action === 'new-file') this.promptNewFile(dir.mount, dir.abs, dir.rel);
      else this.promptNewFolder(dir.mount, dir.abs, dir.rel);
    }
  }

  /** 新建目标回退:第一个启用的挂载的根目录（库内挂载同样可用——
   *  promptNewFile/promptNewFolder 按 kind 分流）。 */
  private defaultNewDir(): { mount: ExternalMount; abs: string; rel: string } | null {
    const m = (this.plugin.settings.externalMounts ?? []).find((x) => x.enabled);
    return m ? { mount: m, abs: m.path, rel: '' } : null;
  }

  /**
   * 打开挂载内某个相对路径(搜索结果/收藏区共用):树上真实节点优先
   * (remote 的 abs 是虚拟路径,必须复用树里的),找不到按形态构造最小节点。
   */
  private openMountRel(mount: ExternalMount, rel: string, isDir: boolean): void {
    const st = this.states.get(mount.id);
    const found = st ? this.findNode(st.tree, rel) : null;
    const node: MountNode = found ?? {
      name: rel.split('/').pop() || rel,
      rel,
      abs: isRemoteMount(mount)
        ? (rel ? `${mount.path}/${rel}` : mount.path)
        : isVaultMount(mount)
          ? ''
          : isMergedMount(mount)
            ? mergedAbsForRel(mount, rel, isDir ? 'dir' : 'file') ?? joinAbs(mount.path, rel)
            : joinAbs(mount.path, rel),
      isDir,
      children: [],
    };
    if (isVaultMount(mount)) void this.openVaultNode(mount, node);
    else void this.plugin.openExternalEntry(mount, node);
  }

  /**
   * 在此目录搜索(思源文件树「搜索」对齐):目录行/挂载头行的右键入口。
   * 打开行为按挂载形态分流——vault 走 openVaultNode,其余走 openExternalEntry;
   * 结果条目优先取树上真实节点(remote 的 abs 是虚拟路径,必须复用树里的)。
   */
  private openSearchInDir(mount: ExternalMount, rel: string): void {
    const label = rel
      ? rel.split('/').pop() || rel
      : mountDisplayName(mount);
    new DirSearchModal(this.app, { mount, rel }, {
      dirLabel: label,
      listLoaded: (m, r) => {
        const st = this.states.get(m.id);
        if (!st || !st.loaded.has(r)) return null;
        if (r === '') return st.tree;
        const node = this.findNode(st.tree, r);
        return node ? node.children : null;
      },
      openRel: (m, r, isDir) => this.openMountRel(m, r, isDir),
    }).open();
  }

  /**
   * 打开库内文件夹的「未引用文件」标签页面板（2026-11-30 用户需求）。
   *
   * 扫描与忽略规则归 find-unlinked-files 模块（它拥有 resolvedLinks /
   * Canvas 解析与设置页），虚拟树只贡献入口——跨模块经 hostModule 取实例，
   * 不静态 import；模块被关掉时整项给出提示，不静默失败。
   * 库外/remote 挂载不在库内链接索引里；但「库外挂载、磁盘位置在库根内」的
   * 重叠挂载（如主库 260817）会先折算成库内相对路径，再走同一入口。
   */
  private openUnreferencedPanel(vaultPath: string): void {
    const module = this.hostModule('find-unlinked-files') as
      | { openUnreferencedFilesPanel?: (folder: string) => Promise<void> }
      | undefined;
    if (typeof module?.openUnreferencedFilesPanel !== 'function') {
      new Notice('「查找未引用文件」需要启用 Find Orphaned Files 模块');
      return;
    }
    void module.openUnreferencedFilesPanel(vaultPath).catch((error: unknown) => {
      new Notice(
        `打开未引用文件面板失败：${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /**
   * 打开库外文件夹的「未引用文件」面板（2026-11-30）。库外不在 Obsidian
   * 链接索引里，入口把「引用来源范围」一并向 find-unlinked-files 说明：
   * 当前 / 父 / 祖父（不越过挂载根）/ 整个虚拟文档树（设置 externalUnrefScope）。
   */
  private openExternalUnreferencedPanel(
    mount: ExternalMount,
    folderAbs: string,
    label: string,
  ): void {
    const module = this.hostModule('find-unlinked-files') as
      | {
          openExternalUnreferencedFilesPanel?: (state: {
            folderAbs: string;
            scopeAbs: string | null;
            scopeLabel: string;
            mode: 'folder' | 'parent' | 'grandparent' | 'all';
            rootAbs: string;
            label: string;
          }) => Promise<void>;
        }
      | undefined;
    if (typeof module?.openExternalUnreferencedFilesPanel !== 'function') {
      new Notice('「查找未引用文件」需要启用 Find Orphaned Files 模块');
      return;
    }
    const scope = this.externalUnrefScopeFor(mount, folderAbs);
    void module
      .openExternalUnreferencedFilesPanel({
        folderAbs,
        ...scope,
        // 合并挂载没有唯一物理根：用当前文件夹自己的 abs（第二来源也正确），
        // 而不是 mount.path（= 第一来源）。
        rootAbs: isMergedMount(mount) ? folderAbs : mount.path,
        label: label || mountDisplayName(mount),
      })
      .catch((error: unknown) => {
        new Notice(
          `打开未引用文件面板失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  /**
   * 设置里的范围 → 实际引用来源根。'all' 不设根（索引覆盖所有启用挂载）；
   * 父/祖父向上走时遇到挂载根就停：整盘或挂载外路径不参与扫描。
   */
  private externalUnrefScopeFor(
    mount: ExternalMount,
    folderAbs: string,
  ): {
    mode: 'folder' | 'parent' | 'grandparent' | 'all';
    scopeAbs: string | null;
    scopeLabel: string;
  } {
    const mode = this.plugin.settings.externalUnrefScope ?? 'all';
    // 合并挂载没有单一物理根：向上走“父/祖父”会跨出来源边界，直接按
    // 整个虚拟文档树的范围扫描，避免把另一个来源误排除。
    if (isMergedMount(mount)) {
      return { mode: 'all', scopeAbs: null, scopeLabel: '整个虚拟文档树' };
    }
    if (mode === 'all') {
      return { mode, scopeAbs: null, scopeLabel: '整个虚拟文档树' };
    }
    if (mode === 'folder') {
      return { mode, scopeAbs: folderAbs, scopeLabel: '当前文件夹' };
    }
    const rootNorm = mount.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const steps = mode === 'grandparent' ? 2 : 1;
    let scope = folderAbs;
    let moved = 0;
    for (let i = 0; i < steps; i += 1) {
      const parent = dirOf(scope);
      if (!parent) break;
      const parentNorm = parent.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      if (parentNorm !== rootNorm && !parentNorm.startsWith(`${rootNorm}/`)) break;
      scope = parent;
      moved += 1;
    }
    const label =
      moved === 0
        ? '当前文件夹（已到挂载根）'
        : mode === 'grandparent'
          ? '祖父文件夹'
          : '父文件夹';
    return { mode, scopeAbs: scope, scopeLabel: label };
  }

  /** 「更多」菜单:收进去的按钮(按顶栏同序)+ 固定的「编辑工具栏…」入口 */
  private showToolbarMoreMenu(ev?: MouseEvent): void {
    const menu = new Menu();
    const { order, hidden } = resolvePanelToolbar(this.toolbarCfg ?? undefined);
    for (const key of order) {
      if (!hidden.has(key)) continue;
      const b = panelToolbarButtonByKey(key);
      if (!b) continue;
      menu.addItem((item) =>
        item.setTitle(b.label).setIcon(b.icon as never).onClick(() => this.runToolbarAction(b.key)),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle('编辑工具栏…').setIcon('settings' as never).onClick(() => {
        new PanelToolbarEditorModal(
          this.app,
          this.toolbarCfg ?? defaultPanelToolbarCfg(),
          (cfg) => {
            this.toolbarCfg = cfg;
            this.plugin.settings.mountToolbar = cfg;
            void this.plugin.saveSettings();
            this.render();
          },
        ).open();
      }),
    );
    if (ev) menu.showAtMouseEvent(ev);
    else menu.showAtPosition({ x: window.innerWidth / 2, y: 80 });
  }

  /**
   * 挂载根本身是「文件」时返回它的节点（`rel` 恒为 `''`，即挂载根本身），
   * 否则 null。
   *
   * 不能用 `state.tree` 推：库内单文件挂载的树里只放**它名下的虚拟子文档**
   * （文件自己由头行代表，见 scan 的 `root.kind === 'file'` 分支），树长度
   * 天然不是 1；库外单文件挂载的树才是 `[文件自己]`。头行的图标、点击语义、
   * caret 都按这里判定，否则库内文件挂载会被当成文件夹——2026-11-24 用户
   * 实报：点顶部挂载的 !.md 名字只展开、不打开文件。
   */
  private rootFileOf(mount: ExternalMount): MountNode | null {
    if (isVaultMount(mount)) {
      const root = vaultRootOf(this.app, mount);
      if (root.kind !== 'file') return null;
      return { name: root.file.name, rel: '', abs: root.file.path, isDir: false, children: [] };
    }
    if (isRemoteMount(mount) || !exists(mount.path) || isDirectory(mount.path)) return null;
    const base = mount.path.replace(/[\\/]+$/, '').split(/[\\/]+/).pop() ?? mount.path;
    return { name: base, rel: '', abs: mount.path, isDir: false, children: [] };
  }

  private renderMount(root: HTMLElement, mount: ExternalMount): void {    const section = root.createDiv({ cls: 'logseq-mount-section' });
    // 定位当前文件时按挂载找到区段、再按固定行高算偏移。
    section.dataset.mountId = mount.id;
    const state = this.scanWithLayers(mount);
    // 聚集时顶层挂载行也不展示（2026-11-23 用户要求）：不画挂载头与统计行，
    // 过滤后的目标子树直接铺在面板顶层（baseDepth 0）。此时也不受挂载折叠态
    // 拦截——头都不可见，没有可点开的入口。
    const focusHidden = (this.plugin.focusTargets ?? []).some((t) => t.mountId === mount.id);

    if (!focusHidden) {
    const head = section.createDiv({ cls: 'logseq-mount-head' });
    // The mount root is a folder too, so it gets the same treatment.
    const headLabel = mountDisplayName(mount);
    // A mounted FILE's head carries the file's own icon, not a folder's.
    // 判定走 rootFileOf（不看 state.tree：库内文件挂载的树里只有虚拟子文档）。
    const rootFile = this.rootFileOf(mount);
    const isFileRoot = rootFile !== null;
    // 头行点击要打开的那一行：库内直接用合成节点；库外文件挂载优先用树里的
    // 文件自己（它的 rel 是文件名，只读名单/最近打开按挂载相对路径匹配）。
    const openNode =
      isFileRoot && !isVaultMount(mount) && state.tree.length === 1 && !state.tree[0].isDir
        ? state.tree[0]
        : rootFile;
    // 单文件挂载：头行**就是**文件本身——展开只会渲染出"自己在自己下面"
    // （挂 ROOT.md 后多出一行 /ROOT.md，用户实报）。强制收起，**但**名下有
    // 嵌套挂载/虚拟子笔记时例外：它们是真子项，收起就永远看不见（用户实报
    // 「无法在文件下挂载」）——与文件行同设计：caret 独立点击负责展开，
    // 头行点击仍 = 打开文件。
    const fileRootHasKids =
      isFileRoot &&
      (this.nestedMountsOf(mount.id, '').length > 0 ||
        (isVaultMount(mount) &&
          this.plugin.settings.parentMountEnabled !== false &&
          vaultHasVirtualChildren(mount, '', parentPlanOf(this.app, mount.path))));
    if (isFileRoot && !fileRootHasKids) state.open.delete('');
    // 无 caret 的文件头**不创建** caret span:.logseq-mount-caret 有固定宽度,
    // 空 span 也占 11px,再加 29px 预留就成了双重补偿(图标被顶到 44 列,
    // 用户实报「同级挂载没对齐」)。29 = 14 gutter + 11 caret + 4 间距,
    // 图标与同层文件夹头的图标同列。
    const showCaret = !(isFileRoot && !fileRootHasKids);
    const caret = showCaret ? head.createSpan({ cls: 'logseq-mount-caret' }) : null;
    if (caret) caret.textContent = state.open.has('') ? '▾' : '▸';
    head.style.paddingInlineStart = `${showCaret ? 14 : 29}px`;
    // 头行也带行级身份：定位（consumePendingReveal）高亮的目标行——库内文件
    // 的定位按挂载匹配后 rel 为 ''，正落在头行上。
    head.dataset.mount = mount.id;
    head.dataset.rel = '';
    this.applySelected(head, mount.id, '');
    this.applyActiveFile(head, mount.id, '');
    const glow = this.revealGlow;
    if (glow && mount.id === glow.mountId && glow.rel === '' && Date.now() < glow.until) {
      head.addClass('is-reveal-row');
    }
    // 图标按挂载**真实路径**解析:label 可自定义(不含扩展名),按 label 匹配
    // 主题规则会落空成通用文件图标。文件挂载传路径,文件夹挂载照旧按名匹配。
    head.appendChild(
      iconForEntry(this.plugin.app, {
        name: headLabel,
        isDir: !isFileRoot,
        mountPath: mount.path,
        rel: isFileRoot ? mount.path : '',
        collapsed: !state.open.has(''),
        fallback: isFileRoot ? '📄' : '📁',
      }),
    );
    head.createSpan({ cls: 'logseq-mount-name', text: headLabel });
    if (isMergedMount(mount)) {
      const srcCount = mergedSourcePaths(mount).length;
      const badge = head.createSpan({ cls: 'logseq-mount-flag is-merged', text: `合并 ${srcCount} 源` });
      badge.setAttribute('data-vt-tip', mergedSourcePaths(mount).join('\n'));
    }
    // 「已固定」徽标默认不展示（设置 → 外部挂载 → 显示「已固定」徽标）：
    // pinned 的语义已由"浮到顶部"的位置表达，徽标纯装饰。
    if (mount.pinned && this.plugin.settings.mountShowPinnedBadge) {
      head.createSpan({ cls: 'logseq-mount-flag is-pinned', text: '已固定' });
    }
    head.addEventListener('click', (ev) => {
      // 选中反馈先于动作：文件头点击会直接打开文件，不重绘面板。
      this.markSelected(head);
      // 挂载文件的名字 = **打开文件**，与名下有没有子项无关（2026-11-24 用户
      // 实报：点顶部挂载的 !.md 名字只展开了）。文件根的展开/收起只走 caret
      // （有真子项时才给 caret）；文件夹挂载照旧点头行展开/收起。
      if (isFileRoot && openNode) {
        const mode = this.modOpenMode(ev);
        // rel 传 ''：vaultJoinPath(mount, '') = mount.path（文件自身路径）。
        if (isVaultMount(mount)) void this.openVaultNode(mount, openNode, mode);
        else void this.plugin.openExternalEntry(mount, openNode, { paneMode: mode });
        return;
      }
      if (state.open.has('')) state.open.delete('');
      else state.open.add('');
      // 挂载根也是目录:点过就记为「当前目录」,工具栏的新建落在这里
      this.currentDir = { mount, abs: mount.path, rel: '' };
      this.render();
    });
    if (fileRootHasKids) {
      // 文件根的 caret 是独立展开目标(与文件行同款):点头行=打开文件,
      // 点 caret 才展开/收起名下的嵌套挂载与虚拟子笔记。
      caret?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (state.open.has('')) state.open.delete('');
        else state.open.add('');
        this.render();
      });
    }
    // The mount's own menu: edit, unmount, rescan, pin.
    this.wireMenu(head, mount, null);
    this.wireDragReorder(section, head, mount);

    if (!state.open.has('')) return;
    }

    if (state.error) section.createDiv({ cls: 'logseq-mount-error', text: state.error });
    // remote 挂载:请求在途且根层还没有数据时给加载提示(数据到达后自动重绘)
    if ((isRemoteMount(mount) || isMergedMount(mount)) && state.loading && state.tree.length === 0) {
      section.createDiv({ cls: 'logseq-mount-flag', text: '加载中…' });
    }
    if (!focusHidden) {
    const filtering = this.plugin.settings.mountFilterEnabled !== false;
    const counts = countTree(state.tree);
    const meta: string[] = [];
    // The tree fills in layer by layer, so a total would be a lie: only what
    // has actually been read is counted — and the whole line is optional
    // (Settings → 外部挂载 → 显示「已加载」统计).
    if (this.plugin.settings.mountShowLoadedCount !== false && (counts.files || counts.folders)) {
      meta.push(`已加载 ${counts.files} 文件 · ${counts.folders} 文件夹`);
    }
    // Filter hints only while filtering is ON: with the toggle off the
    // regexes are inert, and showing 排除 /…/ suggests they still bite.
    if (filtering) {
      if (mount.include.trim()) meta.push(`包含 /${mount.include}/`);
      if (mount.exclude.trim()) meta.push(`排除 /${mount.exclude}/`);
    }
    if (state.truncated) meta.push('已截断');
    // meta 行的路径兜底受两个开关管：mountShowPath 总开关（默认开）+
    // 库根挂载单独关（默认关——库根的「/」纯占位）。meta 有统计内容时
    // 本来就不落路径；两者都不展示且无统计时整行省略。
    const isRootMount = isVaultMount(mount) && vaultRelPath(mount.path) === '';
    const showPath =
      this.plugin.settings.mountShowPath !== false &&
      (!isRootMount || this.plugin.settings.mountShowRootPath === true);
    const metaText = meta.join(' · ') || (showPath ? mountDisplayPath(mount) : '');
    if (metaText) section.createDiv({ cls: 'logseq-mount-meta', text: metaText });

    // 空树 ≠ 没内容：嵌套挂载是画在宿主行流里的（orderedLevel 织入）。库内
    // 单文件挂载没有虚拟子文档时树是空的，但名下可能挂着别的挂载——那时还
    // 要画行，否则「文件下挂载」展开恒空（2026-11-24 探针实证）。
    if (state.tree.length === 0 && !state.truncated && this.nestedMountsOf(mount.id, '').length === 0) {
      section.createDiv({ cls: 'logseq-mount-empty', text: '没有符合过滤条件的条目。' });
      return;
    }
    }
    this.renderRows(section, mount, state, focusHidden ? 0 : 1);
  }

  /**
   * Draw the rows of one mount through a viewport band.
   *
   * The tree is flattened to a list first (only folders in `open` contribute
   * their children); a spacer of the full height keeps the panel's own scroll
   * honest, and an absolutely positioned band holds only the rows near the
   * viewport. There is deliberately NO inner scroll box: the whole panel
   * scrolls as one — the mount header scrolls away with its tree — and the
   * band is repainted by the panel scroll listener (`onScrollRepaint`).
   */
  private renderRows(section: HTMLElement, mount: ExternalMount, state: MountState, baseDepth = 1): void {
    const rows = this.flatten(mount, state, baseDepth);
    const spacer = section.createDiv({ cls: 'logseq-mount-spacer' });
    spacer.style.position = 'relative';
    spacer.style.height = `${rows.length * MOUNT_ROW_HEIGHT}px`;
    const band = spacer.createDiv({ cls: 'logseq-mount-band' });
    band.style.position = 'absolute';
    band.style.left = '0';
    band.style.right = '0';

    // 保留已绘制的行元素：滚动时只增删离开/进入窗口的少量行。此前每次
    // scroll 事件都 band.empty() 后整屏重建（滚动到底时连续刷新整屏 DOM，
    // 肉眼看到的就是行闪烁/抖动，2026-12-16 用户实报）。行按全局索引绝对
    // 定位，复用行不需要在每帧重写 top，滚动过程中 DOM 保持稳定。
    const painted = new Map<number, HTMLElement>();
    const rowIdentity = (r: FlattenRow): { mountId: string; rel: string } =>
      r.kind === 'mountHead'
        ? { mountId: r.mount.id, rel: '' }
        : { mountId: r.mount.id, rel: r.node.rel };
    const refreshRowState = (wrap: HTMLElement, r: FlattenRow): void => {
      const row = wrap.firstElementChild as HTMLElement | null;
      if (!row) return;
      const { mountId, rel } = rowIdentity(r);
      const sel = this.selectedRow;
      row.classList.toggle('is-selected', !!sel && sel.mountId === mountId && sel.rel === rel);
      const active = this.activeFileRow;
      row.classList.toggle('is-current', !!active && active.mountId === mountId && active.rel === rel);
      const glow = this.revealGlow;
      row.classList.toggle(
        'is-reveal-row',
        !!glow && glow.mountId === mountId && glow.rel === rel && Date.now() < glow.until,
      );
    };

    const paint = (): void => {
      // Rects are viewport-based, so whichever ancestor scrolls, the visible
      // window math stays honest. With no scrollable ancestor the content
      // fits, and every row is painted.
      let first = 0;
      let last = rows.length;
      const scroller = this.scrollEl;
      if (scroller) {
        const outer = scroller.getBoundingClientRect();
        const inner = spacer.getBoundingClientRect();
        if (outer.height <= 0 || inner.height <= 0) {
          // 几何未就绪（移动端抽屉动画 / 后台标签）：降级多画一段，
          // 绝不清空 band——清空后没有滚动事件就永远不会重画。
          first = 0;
          last = Math.min(rows.length, MOUNT_GEOMETRY_FALLBACK_ROWS);
        } else if (inner.bottom < outer.top || inner.top > outer.bottom) {
          first = 0;
          last = 0;
        } else {
          const above = inner.top < outer.top ? Math.floor((outer.top - inner.top) / MOUNT_ROW_HEIGHT) : 0;
          first = Math.max(0, Math.min(rows.length, above - MOUNT_OVERSCAN));
          const visible = Math.ceil(outer.height / MOUNT_ROW_HEIGHT) + MOUNT_OVERSCAN * 2;
          last = Math.min(rows.length, first + visible);
        }
      }
      for (const [index, wrap] of painted) {
        if (index < first || index >= last) {
          wrap.remove();
          painted.delete(index);
        }
      }
      for (let i = first; i < last; i++) {
        const r = rows[i];
        if (!r) continue;
        let wrap = painted.get(i);
        if (!wrap) {
          wrap = band.createDiv({ cls: 'logseq-mount-row-wrap' });
          wrap.style.position = 'absolute';
          wrap.style.left = '0';
          wrap.style.right = '0';
          wrap.style.top = `${i * MOUNT_ROW_HEIGHT}px`;
          wrap.style.height = `${MOUNT_ROW_HEIGHT}px`;
          if (r.kind === 'mountHead') this.renderMountHeadRow(wrap, r.mount, r.depth);
          else this.renderNode(wrap, r.mount, r.node, r.state, r.depth);
          painted.set(i, wrap);
        }
        refreshRowState(wrap, r);
      }
    };
    this.rowPainters.push(paint);
    paint();
  }

  /**
   * 嵌套挂载的头行:树行形态的挂载入口(点击展开它自己的子树),右键复用
   * 挂载头菜单(编辑/卸载/在此挂载…)。拖拽排序与真实子项同一套(wireLevelRowDrag)。
   */
  private renderMountHeadRow(parent: HTMLElement, mount: ExternalMount, depth: number): void {
    const st = this.states.get(mount.id) ?? this.scanWithLayers(mount);
    const isOpen = st.open.has('');
    // 嵌套挂载头行 = 顶层挂载头行的行内版:**文件挂载头行就是文件本身**——
    // 文件图标、点头行打开(含修饰键),有子项时 caret 独立点击展开;文件夹
    // 挂载照旧(文件夹图标,点头行展开/收起)。此前一律 is-dir+📁,文件挂载
    // 被画成文件夹(用户实报「挂载的文件变成文件夹了」)。
    // 判定与顶层头行同源（rootFileOf）:库内文件挂载的 tree 里只有虚拟子文档。
    const rootFile = this.rootFileOf(mount);
    const isFileRoot = rootFile !== null;
    const openNode =
      isFileRoot && !isVaultMount(mount) && st.tree.length === 1 && !st.tree[0].isDir
        ? st.tree[0]
        : rootFile;
    const hasKids =
      this.nestedMountsOf(mount.id, '').length > 0 ||
      (isVaultMount(mount) &&
        this.plugin.settings.parentMountEnabled !== false &&
        vaultHasVirtualChildren(mount, '', parentPlanOf(this.app, mount.path)));
    if (isFileRoot && !hasKids) st.open.delete('');
    const showCaret = !isFileRoot || hasKids;
    const row = parent.createDiv({
      cls: 'logseq-mount-row ' + (isFileRoot ? 'is-file' : 'is-dir') + ' is-nested-mount',
    });
    // 行身份 = 嵌套挂载自己的 id + 空 rel(头行);定位选择器靠它唯一。
    row.dataset.mount = mount.id;
    row.dataset.rel = '';
    this.applySelected(row, mount.id, '');
    this.applyActiveFile(row, mount.id, '');
    // 定位高亮（画笔时点,同 renderNode）：定位到挂载根时头行也要带光。
    const glow = this.revealGlow;
    if (glow && mount.id === glow.mountId && glow.rel === '' && Date.now() < glow.until) {
      row.addClass('is-reveal-row');
    }
    // 缩进节奏与 renderNode 同款:文件夹头 14px caret gutter(caret 11px+间距
    // 4px),文件头 29px 预留 caret 位——两者图标才落在同一列(用户实报
    // 「同一级的文件和文件夹没有对齐」:文件头少算 15px caret 位)。
    row.style.paddingInlineStart = `${(isFileRoot ? 29 : 14) + depth * 17}px`;
    if (showCaret) {
      const caret = row.createSpan({ cls: 'logseq-mount-caret' + (isFileRoot ? ' logseq-mount-caret-file' : '') });
      caret.textContent = isOpen ? '▾' : '▸';
      if (isFileRoot) {
        caret.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (st.open.has('')) st.open.delete('');
          else st.open.add('');
          this.render();
        });
      }
    }
    // 图标按挂载真实路径解析(同顶层头行;label 不含扩展名时主题匹配落空)。
    row.appendChild(
      iconForEntry(this.plugin.app, {
        name: mountDisplayName(mount),
        isDir: !isFileRoot,
        mountPath: mount.path,
        rel: isFileRoot ? mount.path : '',
        collapsed: !isOpen,
        fallback: isFileRoot ? '📄' : '📁',
      }),
    );
    const headNameEl = row.createSpan({ cls: 'logseq-mount-name', text: mountDisplayName(mount) });
    headNameEl.setAttribute('data-vt-tip', mountDisplayName(mount));
    row.addEventListener('click', (ev) => {
      this.markSelected(row);
      // 同顶层头行：文件挂载的名字一律 = 打开文件（有无子项都一样），
      // 展开/收起只由 caret 负责（文件挂载有真子项时才画 caret）。
      if (isFileRoot && openNode) {
        // 头行即文件:点头行 = 打开(与文件行同款,含 Ctrl/中键新标签)。
        const mode = this.modOpenMode(ev);
        if (isVaultMount(mount)) void this.openVaultNode(mount, openNode, mode);
        else void this.plugin.openExternalEntry(mount, openNode, { paneMode: mode });
        return;
      }
      if (st.open.has('')) st.open.delete('');
      else st.open.add('');
      this.render();
    });
    this.wireMenu(row, mount, null);
    // 嵌套头行也参与所在层的拖拽排序(⇅ 开时):以 `mount:<id>` 记入宿主那一层
    // 的显示序,与真实子项同一套键空间;身份键取 mountHostOf 切出的 hostId/
    // hostRel(挂载 id 不含 `/`,首个斜杠即无歧义分隔)。
    if (mount.attachTo) {
      const { hostId, hostRel } = mountHostOf(mount.attachTo);
      this.wireLevelRowDrag(row, hostId, hostRel, `mount:${mount.id}`, mountDisplayName(mount));
    }
  }

  /**
   * 挂到 `hostId` 内 `hostRel` 这个节点之下的嵌套挂载(enabled 才渲染)。
   * `hostRel` 为 '' = 挂载项根部,可以是子文件夹或文件的 rel。
   */
  private nestedMountsOf(hostId: string, hostRel = ''): ExternalMount[] {
    return (this.plugin.settings.externalMounts ?? []).filter((m) => {
      if (!m.enabled || !m.attachTo) return false;
      const h = mountHostOf(m.attachTo);
      return h.hostId === hostId && h.hostRel === hostRel;
    });
  }

  /**
   * 一个嵌套挂载的头行,展开时再追加它自己的子树(与顶层 flatten 共用
   * flattenHost,同一套混排)。`chain` 是从顶层下来的宿主 id 链,防手改
   * data.json 造出的 A→B→A 环把渲染打死循环。
   */
  private emitMountHead(m: ExternalMount, depth: number, out: FlattenRow[], chain: Set<string>): void {
    out.push({ kind: 'mountHead', mount: m, depth });
    if (chain.has(m.id)) return;
    const st = this.scan(m);
    if (!st.open.has('')) return;
    this.flattenHost(m, st, new Set(chain).add(m.id), out, depth + 1);
  }

  /**
   * 把宿主 `host` 已加载的树摊平进 `out`:每一层由 orderedLevel **混排**(真实
   * 子项 + 嵌套挂载头),挂载头排在同层什么位置不再写死。只下潜 open 的节点;
   * 文件没有真实子项,但挂了下游挂载后就是可展开容器,walkLevel 照常进——
   * orderedLevel 对空 children 也能返回它名下的挂载头。
   */
  private flattenHost(host: ExternalMount, st: MountState, chain: Set<string>, out: FlattenRow[], baseDepth: number): void {
    // 单文件挂载：树=[文件自己]，头行就是文件——根层再把文件节点渲染成
    // 子行 = 头行下又出现一个"自己"（用户实报「子Root又出现」；点它路径
    // 拼成 ROOT.md/ROOT.md 报「文件不存在」）。根层的文件节点跳过，只渲染
    // orderedLevel 织入的嵌套挂载头/虚拟子笔记。
    // 仅当根层唯一节点就是挂载根文件自己（rel === mount.path 归一值）时才
    // 跳过。文件型挂载根下有 parent 虚拟子文档时 tree 也可能只有一个文件
    // 节点（子文档），但它的 rel 是 `/` 前缀的库内路径、不等于根路径——
    // 这种不能跳过，否则子文档被吞、展开空白（2026-11-23 实报）。
    const skipRootNode =
      st.tree.length === 1 && !st.tree[0].isDir && !st.tree[0].rel.startsWith('/');
    // 标签筛选(思源标签筛选对齐):激活时文件按命中保留,目录一律保留——
    // 打了标签的文件靠目录层级展开到达(父目录剪掉就够不到子命中了)。
    const activeTagIds = this.plugin.activeTagFilterIds ?? [];
    const tagFiltering = activeTagIds.length > 0;
    // 聚集：只留目标 / 子树 / 兄弟 / 兄弟子树 / 祖先链，跨挂载隐藏其余。
    // ancestors 是节点在树里从根到直接父的 rel 链（不走 rel 路径前缀——
    // 虚拟子行 rel 是库内路径，父子两行前缀相同，路径判定会把父子当兄弟）。
    // focusMode = 'subtree' 时只留目标与子树；目标的祖先行虽不上屏，仍要
    // 下潜穿过（underHidden），否则目标被整棵剪掉。
    const focusTargets = this.plugin.focusTargets ?? [];
    const focusMode = this.plugin.settings.focusMode ?? 'context';
    const walkLevel = (
      parentRel: string,
      children: MountNode[],
      depth: number,
      ancestors: string[],
      underHidden = false,
    ): void => {
      for (const e of this.orderedLevel(host.id, parentRel, children)) {
        if (e.kind === 'mount') {
          if (!underHidden) this.emitMountHead(e.m, depth, out, chain);
          continue;
        }
        const n = e.node;
        if (skipRootNode && parentRel === '' && n === st.tree[0]) continue;
        if (tagFiltering && !n.isDir && !this.nodeMatchesTagFilter(host, n, activeTagIds)) continue;
        if (!nodeVisibleUnderFocus(focusTargets, host.id, n.rel, ancestors, focusMode)) {
          // 仅目标与子树：目标祖先自身不展示，但下潜才能画出目标（深度不增）。
          // 不查 open：祖先行不可见，无法再展开，聚集必须保证目标直接可见。
          if (focusMode === 'subtree' && focusTargetBelow(focusTargets, host.id, n.rel)) {
            walkLevel(n.rel, n.children, depth, [...ancestors, n.rel], true);
          }
          continue;
        }
        this.nodeAncestorsMap.set(n, ancestors);
        out.push({ kind: 'node', node: n, mount: host, state: st, depth, ancestors });
        if (st.open.has(n.rel)) walkLevel(n.rel, n.children, depth + 1, [...ancestors, n.rel]);
      }
    };
    walkLevel('', st.tree, baseDepth, []);
  }

  /**
   * Flatten the loaded tree into draw order, honouring which folders are open.
   *
   * 嵌套挂载可以挂在**任意节点**下——挂载项根部、子文件夹、乃至单个文件
   * (attachTo = `hostId/rel`)。文件原本没有 children,但挂了下游挂载后它就是
   * 一个可展开的容器:flatten 照常织入子行,由 renderNode 补出 caret。
   * 嵌套挂载头与同层真实子项的先后由 orderedLevel 决定(按名称或拖拽序),
   * 不再像早期版本那样硬钉在最前。
   */
  private flatten(mount: ExternalMount, state: MountState, baseDepth = 1): FlattenRow[] {
    const out: FlattenRow[] = [];
    // 宿主自身不查 open(''):renderMount 在折叠时根本不会走到这里;不设防才能
    // 让 consumePendingReveal 折叠态也量出行偏移(见 mountNestedFlatten 测试)。
    // 根层从 depth 1 起排:挂载根是区块头(不在行流里),子项整体缩进一级,
    // 与根形成父子缩进关系(此前 depth 0 与头完全平齐,被报告为 bug)。
    // 聚集时挂载头不画(baseDepth 0),目标子树直接作为顶层行。
    this.flattenHost(mount, state, new Set([mount.id]), out, baseDepth);
    return out;
  }

  /**
   * 一层的显示序:真实子项 + 嵌套挂载头按名称混排(容器类在前、A→Z,挂载头按
   * 容器参与),拖拽序(mountTreeOrder,`mountId -> dir rel -> keys`)在同类内
   * 生效——与 sortChildren 对真实子项的规则完全一致,只是键空间扩到挂载头。
   *
   * 挂载条目的 key 是 `mount:<id>`:改名/换 label 不影响已保存的拖拽序,也绝不
   * 与真实文件名相撞。未列入保存序的条目保持名称序、排在已列之后;陈旧条目
   * (已删除/卸载)在 rank 表里查不到,自动失效,无需清理。
   */
  private orderedLevel(mountId: string, rel: string, children: MountNode[]): MountLevelEntry[] {
    const entries: MountLevelEntry[] = children.map((n) => ({
      kind: 'node',
      node: n,
      key: n.name,
      name: n.name,
      isDir: n.isDir,
    }));
    for (const m of this.nestedMountsOf(mountId, rel)) {
      entries.push({ kind: 'mount', m, key: `mount:${m.id}`, name: mountDisplayName(m), isDir: true });
    }
    entries.sort((a, b) => (a.isDir === b.isDir ? compareNames(a.name, b.name) : a.isDir ? -1 : 1));
    const order = this.plugin.settings.mountTreeOrder?.[mountId]?.[rel];
    if (order && order.length > 0) {
      const rank = new Map(order.map((k, i) => [k, i]));
      const last = order.length;
      entries.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        const ra = rank.get(a.key) ?? last;
        const rb = rank.get(b.key) ?? last;
        return ra !== rb ? ra - rb : compareNames(a.name, b.name);
      });
    }
    return entries;
  }

  /**
   * 标签徽标（colored chips，思源树行 tag 对齐）：命中标签的行在行尾画 chips。
   * 目录行与文件行共用（此前只挂在目录分支，文件行打了标签也不显示——实测发现）。
   *
   * 2026-11-24「标签就是一种属性」：徽标读两处并集——`tags` 属性（权威，见
   * features/propTags.ts 的缓存）与旧的 settings.fileTags 映射（历史数据，
   * 读侧兼容不迁移）。同名标签只画一枚（属性优先取色）。
   */
  private renderTagBadges(row: HTMLElement, mount: ExternalMount, node: MountNode): void {
    const names = this.nodeTagNames(mount, node);
    const MAX = 3;
    for (const name of names.slice(0, MAX)) {
      const chip = row.createSpan({ cls: 'logseq-mount-flag', text: '#' + name });
      chip.style.background = colorForTagName(this.plugin.settings, name);
      chip.style.color = '#fff';
    }
    if (names.length > MAX) {
      const rest = row.createSpan({ cls: 'logseq-mount-flag', text: `+${names.length - MAX}` });
      rest.title = names.slice(MAX).map((n) => '#' + n).join(' ');
    }
  }

  /**
   * 节点当前的标签名（属性 `tags` ∪ 旧的 fileTags 映射），按名去重、属性优先。
   * 旧映射是历史数据（tagStore 时代按 abs 存 id），读侧兼容、写侧不产生。
   */
  private nodeTagNames(mount: ExternalMount, node: MountNode): string[] {
    const out: string[] = [];
    const push = (raw: string): void => {
      const name = String(raw ?? '').trim().replace(/^#+/, '');
      if (name && !out.includes(name)) out.push(name);
    };
    for (const n of this.plugin.propTags.get(normPropKey(propPathKey(mount, node))) ?? []) push(n);
    for (const tid of fileTagIds(this.plugin.settings, node.abs)) {
      const td = tagById(this.plugin.settings, tid);
      if (td) push(td.name);
    }
    return out;
  }

  /** 标签筛选命中：旧映射按 abs 命中，或属性标签按名字命中任一激活标签。 */
  private nodeMatchesTagFilter(mount: ExternalMount, node: MountNode, activeTagIds: string[]): boolean {
    if (!activeTagIds.length) return true;
    if (pathMatchesTagFilter(this.plugin.settings, node.abs, activeTagIds)) return true;
    const names = this.plugin.propTags.get(normPropKey(propPathKey(mount, node)));
    if (!names?.length) return false;
    for (const id of activeTagIds) {
      const td = tagById(this.plugin.settings, id);
      if (td && names.includes(td.name)) return true;
    }
    return false;
  }

  /**
   * 把节点标签整体写回 `tags` 属性（标签就是一种属性,2026-11-24 用户定调）。
   *
   * 写成功即清掉该路径旧的 fileTags 映射——属性成为唯一权威,否则「取消勾选」
   * 会被残留的旧映射立刻顶回来。空列表 = 删除该行。
   */
  private async writeNodeTags(mount: ExternalMount, node: MountNode, names: string[]): Promise<boolean> {
    const fp = filePropsOf(this.app);
    if (!fp) {
      new Notice('文件属性模块未启用（设置 → 模块开关）');
      return false;
    }
    let daemon: import('../../../file-props/src/kernel').FilePropsDaemon | null;
    try {
      daemon = await fp.ensureDaemon();
    } catch (e) {
      new Notice(`索引内核启动失败：${String((e as { message?: string })?.message ?? e).slice(0, 160)}`);
      return false;
    }
    if (!daemon) {
      new Notice('索引内核不可用（仅桌面端支持）——标签存在文件属性里，暂不可用');
      return false;
    }
    const key = propPathKey(mount, node);
    try {
      if (names.length) await daemon.propsSet(key, TAGS_PROP_KEY, formatTagValue(names), !!node.isDir);
      else await daemon.propsDelete(key, TAGS_PROP_KEY);
    } catch (e) {
      new Notice(`保存标签失败：${String(e).slice(0, 120)}`);
      return false;
    }
    clearLegacyTags(this.plugin.settings, node.abs);
    await this.plugin.saveSettings();
    await this.plugin.refreshPropTags();
    this.render();
    return true;
  }

  /** 右键「添加标签…」：交给 file-props 的标签弹窗（编辑整行 tags 属性）。 */
  private promptAddTags(mount: ExternalMount, node: MountNode): void {
    const fp = filePropsOf(this.app);
    if (!fp) {
      new Notice('文件属性模块未启用（设置 → 模块开关）');
      return;
    }
    const seed = async (): Promise<void> => {
      // 旧映射先落成属性：首次编辑顺手迁移，弹窗里的「已选」才是树上看到的全集
      const legacy = fileTagIds(this.plugin.settings, node.abs);
      if (legacy.length) await this.writeNodeTags(mount, node, this.nodeTagNames(mount, node));
      void fp.openTagEditor(
        propPathKey(mount, node),
        !!node.isDir,
        () => {
          void this.plugin.refreshPropTags();
        },
        // 旧 TagDef 里的标签名也进建议列表（可能没有任何文件在用，属性表查不到）
        allTags(this.plugin.settings).map((t) => t.name),
      );
    };
    void seed();
  }

  private renderNode(parent: HTMLElement, mount: ExternalMount, node: MountNode, state: MountState, depth: number): void {    const isOpen = state.open.has(node.rel);
    const row = parent.createDiv({
      cls: 'logseq-mount-row ' + (node.isDir ? 'is-dir' : 'is-file'),
    });
    // 定位与测试用：行级身份（挂载 + 相对路径）。
    row.dataset.mount = mount.id;
    row.dataset.rel = node.rel;
    this.applySelected(row, mount.id, node.rel);
    this.applyActiveFile(row, mount.id, node.rel);
    // 定位高亮（画笔时点）：定位目标行被虚拟画笔反复重建,当场加的类随旧
    // 元素丢弃——paint 时按 revealGlow 时间戳重上,窗口内每次重建都带高亮。
    const glow = this.revealGlow;
    if (glow && mount.id === glow.mountId && node.rel === glow.rel && Date.now() < glow.until) {
      row.addClass('is-reveal-row');
    }
    // Native-explorer rhythm, pulled 10px left as a whole (user preference):
    // folder rows carry a 14px caret gutter, FILE rows the same gutter plus
    // the caret's width (11px + 4px gap). Each level shifts the row 17px; the
    // mount head counts as the depth-0 folder and flatten starts at depth 1,
    // so `depth * 17` puts first-level rows exactly ONE step in from the head
    // (31px vs the head's 14px caret) — the same parent-child step as every
    // deeper level. The old `(depth + 1) * 17` doubled that step (48px) and
    // the root looked detached from its children.
    // 例外:有子项的文件行(嵌套挂载/parent 虚拟子笔记)走文件夹的 14px
    // gutter——caret 落进 29px 预留位本身,图标仍落 29 列,与目录行/顶层
    // 文件挂载头(renderMount 的 showCaret ? 14 : 29)同一套;无子项的文件
    // 行维持 29px 预留位,不画空 caret。判定必须提前到 padding 之前,
    // paddingInlineStart 依赖它(用户 2026-11-21 实报:parent 父笔记行的
    // caret 掉在行末右侧)。
    const nested = this.nestedMountsOf(mount.id, node.rel);
    const hasKids =
      nested.length > 0 ||
      (isVaultMount(mount) &&
        this.plugin.settings.parentMountEnabled !== false &&
        vaultHasVirtualChildren(mount, node.rel, parentPlanOf(this.app, mount.path)));
    row.style.paddingInlineStart = `${(node.isDir || hasKids ? 14 : 29) + depth * 17}px`;

    if (node.isDir) {
      const caret = row.createSpan({ cls: 'logseq-mount-caret' });
      caret.textContent = isOpen ? '▾' : '▸';
      row.appendChild(
        iconForEntry(this.plugin.app, {
          name: node.name,
          isDir: true,
          mountPath: mount.path,
          rel: node.rel,
          collapsed: !isOpen,
          fallback: '📁',
        }),
      );
      // 悬浮显示完整名称放在名字上，不放整行：右侧同步圆点自带提示，
      // 整行 title 会和圆点提示叠成两层。
      const nameEl = row.createSpan({ cls: 'logseq-mount-name', text: node.name });
      nameEl.setAttribute('data-vt-tip', node.name);
      if (node.mergeRoots && node.mergeRoots.length > 1) {
        const badge = row.createSpan({ cls: 'logseq-mount-flag is-merged', text: `合并 ${node.mergeRoots.length}` });
        badge.setAttribute('data-vt-tip', node.mergeRoots.join('\n'));
      }
      if (node.sourceKind === 'remote') {
        const sourceBadge = remoteSourceBadge(node);
        const badge = row.createSpan({ cls: 'logseq-mount-flag is-cloud', text: sourceBadge.text });
        badge.setAttribute('data-vt-tip', sourceBadge.title);
      }
      if (node.shadowed?.length) {
        const badge = row.createSpan({ cls: 'logseq-mount-flag is-shadowed', text: '同名' });
        badge.setAttribute('data-vt-tip', `被遮盖的同名条目：\n${node.shadowed.join('\n')}`);
      }
      if (node.empty) row.createSpan({ cls: 'logseq-mount-flag', text: '空' });
      this.renderTagBadges(row, mount, node);
      if (isVaultMount(mount)) {
        appendTreeSyncDots(row, this.plugin.app, node.rel, true);
      }
      row.addEventListener('click', () => {
        this.markSelected(row);
        if (isOpen) {
          state.open.delete(node.rel);
        } else {
          state.open.add(node.rel);
          // Lazily read this folder's children the first time it is opened.
          this.loadLayer(mount, node.rel, state);
        }
        // 最近点击的目录:工具栏「新建文件/文件夹」落在这里(思源 currentDir 同款)
        this.currentDir = { mount, abs: node.abs, rel: node.rel };
        this.render();
      });
      this.wireMenu(row, mount, node);
      this.wireRowDrag(row, mount, node);
      // Children are drawn by `flatten`/`renderRows`, not recursively here —
      // that is what keeps the row count (and the DOM) bounded.
      return;
    }

    const text = isTextMount(extOf(node.name));
    // 有子项的文件行先画 caret 再画图标:caret 落在行首 gutter,与目录行/
    // 嵌套头行同位同视觉;点行其他区域仍是打开文件。无子项的文件行不补
    // 空 caret 占位:.logseq-mount-caret 固定 11px 宽,空 span 也占位,叠加
    // 29px 预留就是双重补偿,文件比同级文件夹右移 15px(实测报告:同级
    // 文件/文件夹不对齐);不占位时文件图标起点 = 29 + depth*17,正好落
    // 在文件夹图标的列上。
    if (hasKids) {
      // 文件行名下有挂载/虚拟子笔记时也是容器,需要 caret 来展开。caret
      // 是独立点击目标:行本身照旧打开文件(文件行一贯的行为)。
      const caret = row.createSpan({ cls: 'logseq-mount-caret logseq-mount-caret-file' });
      caret.textContent = isOpen ? '▾' : '▸';
      caret.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (isOpen) {
          state.open.delete(node.rel);
        } else {
          state.open.add(node.rel);
          // 虚拟子笔记懒加载:第一次展开才读(与文件夹同节奏)
          if (isVaultMount(mount) && !state.loaded.has(node.rel)) {
            this.loadLayer(mount, node.rel, state);
          }
        }
        this.render();
      });
    }
    // Files get the icon theme's own artwork when it is installed, so a mounted
    // tree shows the same icons the vault's files do. Folders keep a generic
    // marker: the theme resolves folder icons by vault path, which an
    // out-of-vault folder does not have.
    row.appendChild(
      iconForEntry(this.plugin.app, {
        name: node.name,
        isDir: false,
        mountPath: mount.path,
        rel: node.rel,
        fallback: text ? '📄' : '🔒',
      }),
    );
    const nameEl = row.createSpan({ cls: 'logseq-mount-name', text: node.name });
    nameEl.setAttribute('data-vt-tip', node.name);
    if (node.sourceKind === 'remote') {
      const sourceBadge = remoteSourceBadge(node);
      const badge = row.createSpan({ cls: 'logseq-mount-flag is-cloud', text: sourceBadge.text });
      badge.setAttribute('data-vt-tip', sourceBadge.title);
    }
    if (node.shadowed?.length) {
      const badge = row.createSpan({ cls: 'logseq-mount-flag is-shadowed', text: '同名' });
      badge.setAttribute('data-vt-tip', `被遮盖的同名条目：\n${node.shadowed.join('\n')}`);
    }
    // 修改时间（用户 2026-11-20：树显示状态和对应的时间——时间部分落地;
    // 状态(新增/修改)需要基线概念,下轮做）。muted 小字靠右,挤压时隐藏。
    // 状态徽标（new/mod，与会话基线对比的差量,见 diffLayer）
    const pstate = state.pathStates.get(node.rel);
    if (pstate) {
      const chip = row.createSpan({
        cls: 'logseq-mount-flag is-' + pstate,
        text: pstate === 'new' ? '新增' : '修改',
      });
      chip.style.cssText =
        'flex:none;font-size:10px;border-radius:6px;padding:0 5px;margin-right:3px;' +
        (pstate === 'new'
          ? 'background:var(--text-success,#3bb273);color:#fff;'
          : 'background:var(--text-warning,#d4a017);color:#fff;');
    }
    // Linked state is the only flair a file row carries: type pills (png /
    // 二进制 / …) read as noise repeated on half the rows, so they are gone.
    // remote 行不查链接(isLinked 按文件名查 Mounts/,同名库内文件会误报)
    if (!isRemoteMount(mount) && !isRemotePath(node.abs) && this.isLinked(node)) {
      row.createSpan({ cls: 'logseq-mount-flag is-linked', text: '已链接' });
    }
    // 文件行同样画标签徽标（此前徽标只挂在目录分支,打了标签的文件行不显示——实测发现）
    // 标签在时间前面(2026-11-22 用户):mtime 保持 margin-left:auto 恒右侧对齐,
    // 标签徽标插在它之前,不再把时间挤离行尾。
    this.renderTagBadges(row, mount, node);
    // 修改时间标注(2026-11-21 用户加显示开关):设置关掉后文件行不再画
    // 「MM-DD HH:mm」小字。
    if (node.mtime && this.plugin.settings.mountShowMtime !== false) {
      const d = new Date(node.mtime);
      const stamp = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const t = row.createSpan({ cls: 'logseq-mount-mtime', text: stamp });
      t.style.cssText = 'margin-left:auto;flex:none;font-size:10px;color:var(--text-faint);font-variant-numeric:tabular-nums';
    }
    if (isVaultMount(mount)) {
      appendTreeSyncDots(row, this.plugin.app, node.rel, false, node.size ?? 0);
    }
    row.addEventListener('click', (ev) => {
      this.markSelected(row);
      const mode = this.modOpenMode(ev);
      // 库内挂载行：走 vault 原生 openFile（反链/引用/扩展名路由全是原生
      // 行为），不进 openExternalEntry 的库外路由。
      if (isVaultMount(mount)) void this.openVaultNode(mount, node, mode);
      else void this.plugin.openExternalEntry(mount, node, { paneMode: mode });
    });
    // 中键 = 新标签（原生 explorer 同款）：click 事件不含中键，走 auxclick。
    row.addEventListener('auxclick', (ev) => {
      if (ev.button !== 1) return;
      ev.preventDefault();
      this.markSelected(row);
      const mode = this.modOpenMode(ev);
      if (isVaultMount(mount)) void this.openVaultNode(mount, node, mode);
      else void this.plugin.openExternalEntry(mount, node, { paneMode: mode });
    });
    this.wireMenu(row, mount, node);
    this.wireRowDrag(row, mount, node);
  }

  // ------------------------------------------------------------------
  // vault mounts（kind: 'vault'）— 打开与右键菜单
  // ------------------------------------------------------------------

  /**
   * 打开库内挂载里的一个文件（面板的 split 设置与库外共用 externalSplitView
   * 语义）。md 默认编辑器按设置 vaultMarkdownEditor（默认原生，用户
   * 2026-11-03）：logseq 模块的 setViewState 接管补丁会把库内 markdown 一律
   * 转块编辑器，选原生时经 logseq 入口绕开——页面 `editor::` 属性仍可逐页
   * 覆盖（判断在 logseq 模块入口内部）。模块未启用或旧版无该入口时落回普通
   * openFile，行为与从前一致（选 logseq 时本来就照旧）。
   */
  /**
   * 修饰键点击（Ctrl/Cmd/中键）的打开语义。必须走 Keymap.isModEvent——
   * open-tab-settings 模块把 modClickBehavior 的改写挂在它上面（Ctrl/Cmd/
   * 中键 = 新标签页等，返回值可能是不透明装饰串），原生 explorer 的
   * Ctrl+点击也是这条路；拿不到 keymap 时按 Ctrl/Cmd = 新标签兜底。
   * 返回 false = 普通点击。
   */
  private modOpenMode(ev: MouseEvent): PaneType | boolean {
    const km = (this.app as unknown as { keymap?: { isModEvent?: (e: MouseEvent) => PaneType | boolean } }).keymap;
    if (typeof km?.isModEvent === 'function') {
      const mode = km.isModEvent(ev);
      // 中键事件 isModEvent 可能不认（只看修饰键）：中键本身就是新标签语义。
      if (!mode && ev.type === 'auxclick' && ev.button === 1) return 'tab';
      return mode;
    }
    return (ev.ctrlKey || ev.metaKey || (ev.type === 'auxclick' && ev.button === 1)) && 'tab';
  }

  /**
   * Open a Markdown file in Tine when its page property or the Tine folder
   * rule claims it. The virtual tree's own "native" default bypasses
   * `setViewState`, so routing has to be honoured here first — otherwise a
   * note just created with `editor: tine` opens in the native editor.
   */
  private async openVaultMarkdownInTine(leaf: WorkspaceLeaf, file: TFile): Promise<boolean> {
    return openInTineIfRouted(this.app, leaf, file);
  }

  private async openVaultNode(
    mount: ExternalMount,
    node: MountNode,
    paneMode: PaneType | boolean = false,
    focus = false,
  ): Promise<void> {
    const vaultPath = vaultJoinPath(mount, node.rel);
    const af = this.app.vault.getAbstractFileByPath(vaultPath);
    if (!(af instanceof TFile)) {
      // 索引外的隐藏文件（.obsidian / .git 等点开头路径）：Obsidian 永远不会
      // 把它变成 TFile，vault.openFile 无从谈起。磁盘上存在就交给库外文件
      // 路由——原生编辑器 / 代码编辑器 / 查看器全部按绝对路径工作。
      const onDisk = await this.app.vault.adapter.exists(vaultPath).catch(() => false);
      if (onDisk) {
        const abs = vaultAbsOf(this.app, vaultPath);
        const cut = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'));
        const pseudo: ExternalMount = {
          ...mount,
          kind: 'external',
          path: cut > 0 ? abs.slice(0, cut) : mount.path,
        };
        await this.plugin.openExternalEntry(
          pseudo,
          { ...node, abs },
          {
            paneMode: typeof paneMode === 'boolean' ? (paneMode ? 'tab' : undefined) : paneMode,
            skipRecent: true,
          },
        );
        return;
      }
      new Notice('文件不存在（可能已被删除或移动）。');
      this.rescan(mount);
      return;
    }
    // 修饰键点击 = 显式新标签语义：跳过 focusIfOpen（重复与否交给
    // open-tab-settings 的 openFile 补丁按去重设置处理），getLeaf(paneMode)
    // 经它的 createNewLeaf（位置/标签组/立即切换全归它管），不强行
    // setActiveLeaf（后台开是它的「立即切换」设置项）。
    if (paneMode) {
      const logseq = this.hostModule('md-editor') as
        | {
            openVaultMarkdownDefault?: (
              leaf: WorkspaceLeaf,
              file: TFile,
              defaultChoice: 'native' | 'logseq',
            ) => Promise<void>;
          }
        | undefined;
      const leaf = this.app.workspace.getLeaf(paneMode as PaneType);
      if (isMarkdownFile(af.name) && (await this.openVaultMarkdownInTine(leaf, af))) {
        if (focus) this.app.workspace.setActiveLeaf(leaf, { focus: true });
        return;
      }
      if (isMarkdownFile(af.name) && typeof logseq?.openVaultMarkdownDefault === 'function') {
        await logseq.openVaultMarkdownDefault(
          leaf,
          af,
          this.plugin.settings.vaultMarkdownEditor === 'logseq' ? 'logseq' : 'native',
        );
      } else {
        await leaf.openFile(af);
      }
      if (focus) this.app.workspace.setActiveLeaf(leaf, { focus: true });
      return;
    }
    // vault 文件走原生 explorer 语义（2026-11-07 用户报:点同一个文件会开
    // 新标签）：getLeaf(false) 复用最近叶子——同文件重复点击 = 聚焦既有
    // 标签,不堆叠。externalSplitView 的 split/tab 语义只属于库外文件
    // （openExternalEntry 路径）。
    // 同文件已开 → 聚焦既有标签（2026-11-07 用户报:重复点击堆叠新标签）
    if (this.plugin.focusIfOpen(af)) return;
    const targetLeaf = this.app.workspace.getLeaf(false);
    if (isMarkdownFile(af.name) && (await this.openVaultMarkdownInTine(targetLeaf, af))) {
      this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
      return;
    }
    const logseq = this.hostModule('md-editor') as
      | {
          openVaultMarkdownDefault?: (
            leaf: WorkspaceLeaf,
            file: TFile,
            defaultChoice: 'native' | 'logseq',
          ) => Promise<void>;
        }
      | undefined;
    if (isMarkdownFile(af.name) && typeof logseq?.openVaultMarkdownDefault === 'function') {
      await logseq.openVaultMarkdownDefault(
        targetLeaf,
        af,
        this.plugin.settings.vaultMarkdownEditor === 'logseq' ? 'logseq' : 'native',
      );
      // 打开后聚焦（2026-11-07 用户报,同 openRow）
      this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
      return;
    }
    // 代码/文本文件(非 md):走 md-editor 的代码编辑器路由(与库外代码文件
    // 同款 runOpeners('code')——2026-11-19 用户报「库内代码文件点不开」:
    // 旧路径 targetLeaf.openFile(af) 落原生编辑器,.py/.ts 这类文件等于没开)。
    // 开不了(模块禁用等)回落原生 openFile(原生至少能看文本)。
    if (isTextFileName(af.name)) {
      const ctx: OpenerCtx = { virtualTree: this.plugin };
      const opened = await runOpeners('code', ctx, mount, { ...node, abs: vaultPath });
      if (opened) {
        this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
        return;
      }
    }
    await targetLeaf.openFile(af);
    this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
  }

  /** 宿主插件实例上的兄弟模块（iconTheme 同款防御式取法，不静态依赖）。 */
  private hostModule(id: string): unknown {
    const plugins = (this.app as unknown as { plugins?: { plugins?: Record<string, unknown> } })
      .plugins?.plugins;
    const host = plugins?.['obsidian-my-obsidian'] as
      | { moduleInstance?: (mid: string) => unknown }
      | undefined;
    return host?.moduleInstance?.(id);
  }

  /** 库外挂载根：直接把绝对路径注册成 Easy Sync 同步根，不走 mklink。
   *  宿主模块缺席时整项不出现；移除只停止同步，OneDrive 上的副本保留。 */
  private addExternalEasySyncMenuItems(menu: Menu, absPath: string, label?: string): void {
    if (!absPath) return;
    const easySync = this.hostModule('easy-sync') as
      | {
          isExternalRootSynced?: (absPath: string) => boolean;
          addExternalRootToSync?: (absPath: string, label?: string) => Promise<void>;
          removeExternalRootFromSync?: (absPath: string) => Promise<void>;
        }
      | undefined;
    if (
      typeof easySync?.isExternalRootSynced !== 'function'
      || typeof easySync.addExternalRootToSync !== 'function'
      || typeof easySync.removeExternalRootFromSync !== 'function'
    ) return;
    const synced = easySync.isExternalRootSynced(absPath);
    menu.addItem((item) =>
      item
        .setTitle(synced ? '已加入 Easy Sync 同步' : '加入 Easy Sync 同步（库外）')
        .setIcon((synced ? 'check' : 'cloud-upload') as never)
        .setDisabled(synced)
        .onClick(async () => {
          if (synced) return;
          try {
            await easySync.addExternalRootToSync!(absPath, label);
            new Notice(`已加入 Easy Sync 同步：${absPath}`);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            new Notice(`加入 Easy Sync 同步失败：${reason}`);
          }
        }),
    );
    if (synced) {
      menu.addItem((item) =>
        item
          .setTitle('停止 Easy Sync 同步（云端保留）')
          .setIcon('cloud-off' as never)
          .onClick(async () => {
            try {
              await easySync.removeExternalRootFromSync!(absPath);
              new Notice(`已停止 Easy Sync 同步，云端副本保留：${absPath}`);
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              new Notice(`停止 Easy Sync 同步失败：${reason}`);
            }
          }),
      );
    }
  }

  /**
   * 文件/文件夹右键的「同步到局域网设备」项：只列当前已连接的 LAN 设备，
   * 发送时复用 LAN Vault Sync 的实时连接、同步范围和大小上限，不另建一套
   * 传输。模块未启用、同步未启动或没有设备时都保留一个禁用入口，避免用户
   * 以为功能不存在。
   */
  private addLanSyncMenuItems(menu: Menu, vaultPath: string): void {
    if (!vaultPath) return;
    const lanSync = this.hostModule('lan-vault-sync') as
      | {
          getLanSendState?: (path: string) => {
            running: boolean;
            targets: Array<{
              deviceId: string;
              deviceName: string;
              available: boolean;
              reason?: 'internal' | 'outside-scope' | 'local-limit' | 'peer-limit' | 'nothing-to-send';
              scope?: string;
            }>;
          };
          sendPathToDevice?: (
            deviceId: string,
            path: string,
          ) => Promise<{
            sentFiles: number;
            sentFolders: number;
            skipped: number;
            skippedTooLarge: number;
            error?: 'not-running' | 'not-connected' | 'missing' | 'internal' | 'outside-scope';
          }>;
        }
      | undefined;
    if (
      typeof lanSync?.getLanSendState !== 'function'
      || typeof lanSync?.sendPathToDevice !== 'function'
    ) return;

    let state: ReturnType<NonNullable<typeof lanSync.getLanSendState>>;
    try {
      state = lanSync.getLanSendState(vaultPath);
    } catch {
      return;
    }

    menu.addItem((item) => {
      if (!state.running) {
        item
          .setTitle('同步到局域网设备（实时同步未启动）')
          .setIcon('wifi-off' as never)
          .setDisabled(true);
        return;
      }
      if (state.targets.length === 0) {
        item
          .setTitle('同步到局域网设备（无已连接设备）')
          .setIcon('wifi' as never)
          .setDisabled(true);
        return;
      }

      item.setTitle('同步到局域网设备').setIcon('wifi' as never);
      const sub = item.setSubmenu();
      for (const target of state.targets) {
        const reason = target.available
          ? ''
          : this.lanSendReasonText(target.reason, target.scope);
        sub.addItem((child) => {
          child
            .setTitle(reason ? `${target.deviceName}（${reason}）` : target.deviceName)
            .setIcon((target.available ? 'send' : 'ban') as never)
            .setDisabled(!target.available)
            .onClick(async () => {
              if (!target.available) return;
              const pending = new Notice(
                `正在发送「${vaultPath}」到「${target.deviceName}」…`,
                0,
              );
              try {
                const result = await lanSync.sendPathToDevice!(target.deviceId, vaultPath);
                pending.hide();
                new Notice(this.formatLanSendResult(target.deviceName, result));
              } catch (error) {
                pending.hide();
                const message = error instanceof Error ? error.message : String(error);
                new Notice(`发送到「${target.deviceName}」失败：${message}`);
              }
            });
        });
      }
    });
  }

  private lanSendReasonText(
    reason: 'internal' | 'outside-scope' | 'local-limit' | 'peer-limit' | 'nothing-to-send' | undefined,
    scope?: string,
  ): string {
    switch (reason) {
      case 'internal':
        return '内部路径不参与同步';
      case 'outside-scope':
        return scope ? `只同步 ${scope}` : '同步范围不重叠';
      case 'local-limit':
        return '超出本机发送上限';
      case 'peer-limit':
        return '超出对方接收上限';
      case 'nothing-to-send':
        return '没有可发送的文件';
      default:
        return '当前不可发送';
    }
  }

  private formatLanSendResult(
    deviceName: string,
    result: {
      sentFiles: number;
      sentFolders: number;
      skipped: number;
      skippedTooLarge: number;
      error?: 'not-running' | 'not-connected' | 'missing' | 'internal' | 'outside-scope';
    },
  ): string {
    if (result.error) {
      const reason = result.error === 'not-running'
        ? '局域网实时同步未启动'
        : result.error === 'not-connected'
          ? '设备已断开'
          : result.error === 'missing'
            ? '文件或文件夹已不存在'
            : result.error === 'internal'
              ? '内部路径不参与同步'
              : '不在该设备的同步范围内';
      return `未发送到「${deviceName}」：${reason}。`;
    }
    const parts: string[] = [];
    if (result.sentFiles > 0) parts.push(`${result.sentFiles} 个文件`);
    if (result.sentFolders > 0) parts.push(`${result.sentFolders} 个文件夹`);
    let text = parts.length > 0
      ? `已发送${parts.join('、')}到「${deviceName}」`
      : `没有可发送的内容到「${deviceName}」`;
    if (result.skippedTooLarge > 0) {
      text += `；跳过 ${result.skippedTooLarge} 个超限文件`;
    } else if (result.skipped > 0) {
      text += `；跳过 ${result.skipped} 项`;
    }
    return `${text}。`;
  }

  /**
   * 文件/文件夹右键的「Save Control 历史…」：把保存历史面板固定到该路径，
   * 不要求该路径当前是活动文件。库内与库外（真实磁盘）分别传 kind/path。
   * 模块未启用时整项不出现。
   */
  private addSaveControlHistoryMenuItem(
    menu: Menu,
    request: { kind: 'vault' | 'external'; path: string; isDir: boolean; name: string },
  ): void {
    const saveControl = this.hostModule('save-control') as
      | {
          openHistoryForPath?: (req: {
            kind: 'vault' | 'external';
            path: string;
            isDir: boolean;
            name?: string;
          }) => Promise<void>;
        }
      | undefined;
    if (typeof saveControl?.openHistoryForPath !== 'function') return;
    if (!request.path && !request.isDir) return;
    menu.addItem((item) =>
      item
        .setTitle(request.isDir ? 'Save Control 文件夹历史…' : 'Save Control 文件历史…')
        .setIcon('history' as never)
        .onClick(async () => {
          try {
            await saveControl.openHistoryForPath!(request);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            new Notice(`打开 Save Control 历史失败：${message}`, 8000);
          }
        }),
    );
  }

  /** 文件/文件夹右键的「同步到 OneDrive」项：读写 EasySync 的设备本地
   *  同步范围配置（排除文件夹 / 黑名单 / 白名单 / 大文件例外），不依赖
   *  静态模块引用——兄弟模块缺席时整项不出现。 */
  private addEasySyncMenuItems(menu: Menu, vaultPath: string): void {
    if (!vaultPath) return;
    const easySync = this.hostModule('easy-sync') as
      | {
          isVaultPathSynced?: (path: string) => boolean;
          includeVaultPathInSync?: (path: string) => Promise<void>;
        }
      | undefined;
    if (
      typeof easySync?.isVaultPathSynced !== 'function'
      || typeof easySync.includeVaultPathInSync !== 'function'
    ) return;
    const synced = easySync.isVaultPathSynced(vaultPath);
    menu.addItem((item) =>
      item
        .setTitle(synced ? '已同步 OneDrive' : '同步到 OneDrive')
        .setIcon((synced ? 'check' : 'cloud-upload') as never)
        .setDisabled(synced)
        .onClick(async () => {
          if (synced) return;
          try {
            await easySync.includeVaultPathInSync!(vaultPath);
            new Notice(`已将「${vaultPath}」加入 OneDrive 同步范围。`);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            new Notice(`同步到 OneDrive 失败：${reason}`);
          }
        }),
    );
  }

  /**
   * 库内挂载行的右键菜单。与库外分支分开写而不是塞进同一个 if：两边语义
   * 差异太大（链接/系统编辑器/TExternalFile 转发 vs vault API），硬塞一个
   * 函数里全是分支。共用的挂载系列入口（挂载为独立条目/在此挂载/挂载到）
   * 形态一致，各自带 kind。
   */
  private wireVaultMenuItems(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    if (node) {
      menu.addItem((item) =>
        item
          .setTitle(node.isDir ? '展开 / 折叠' : '打开')
          .setIcon(node.isDir ? 'folder' : 'file-text')
          .onClick(() => {
            if (node.isDir) this.toggleNode(mount, node.rel);
            else void this.openVaultNode(mount, node);
          }),
      );
      // 「打开方式」子菜单（siyuan-virtual-tree 同范式，可配置见设置页）。
      this.addOpenWithSubmenu(menu, {
        abs: this.vaultAbsPath(vaultJoinPath(mount, node.rel)),
        name: node.name,
        isDir: node.isDir,
        route: 'vault',
        mount,
        node,
      });
      // Git 版本历史(2026-12-12 用户):库内文件/文件夹右键看该路径的提交与
      // patch。git 探测放在点击后,菜单构建不等 git;不在仓库里则 Notice。
      this.addGitHistoryMenuItem(
        menu,
        this.vaultAbsPath(vaultJoinPath(mount, node.rel)),
        node.name,
        node.isDir,
      );
      // Save Control：右键直接看这个库内文件/文件夹的保存历史。
      this.addSaveControlHistoryMenuItem(menu, {
        kind: 'vault',
        path: vaultJoinPath(mount, node.rel),
        isDir: node.isDir,
        name: node.name,
      });
      // 惰性索引（2026-12-13）：就地把这个库内文件/文件夹补进本地索引。
      const indexer = this.hostModule('md-editor') as
        | {
            settings?: { sqliteIndexEnabled?: boolean };
            indexTargetsNow?: (paths: string[], recursive?: boolean, silent?: boolean) => Promise<{ files: number; ms: number }>;
          }
        | undefined;
      if (node && indexer?.settings?.sqliteIndexEnabled !== false && typeof indexer?.indexTargetsNow === 'function') {
        const targetPath = vaultJoinPath(mount, node.rel);
        const indexTargets = indexer.indexTargetsNow;
        menu.addItem((item) =>
          item
            .setTitle(node.isDir ? '索引当前文件夹（含子目录）' : '索引当前文件')
            .setIcon('database' as never)
            .onClick(async () => {
              try {
                const r = await indexTargets([targetPath], node.isDir);
                new Notice(`索引完成：${r.files} 个文件 · ${r.ms}ms`);
              } catch (error) {
                new Notice(`索引失败：${error instanceof Error ? error.message : String(error)}`);
              }
            }),
        );
      }
      menu.addSeparator();
      this.addVaultFileMenuItems(menu, mount, node);
      // EasySync：把该库内路径纳入 OneDrive 同步范围（已在范围内则显示只读态）。
      this.addEasySyncMenuItems(menu, vaultJoinPath(mount, node.rel));
      // 局域网：把该库内文件/文件夹一次性发给当前已连接的设备。
      this.addLanSyncMenuItems(menu, vaultJoinPath(mount, node.rel));
      // 收藏(思源 favorites 对齐)
      this.addFavoriteMenuItems(menu, mount, node);
      if (node.isDir) {
        menu.addItem((item) =>
          item.setTitle('在此目录搜索').setIcon('search' as never).onClick(() => this.openSearchInDir(mount, node.rel)),
        );
        menu.addItem((item) =>
          item
            .setTitle('查找未引用文件（面板）')
            .setIcon('unlink' as never)
            .onClick(() => this.openUnreferencedPanel(vaultJoinPath(mount, node.rel))),
        );
      }
      menu.addSeparator();
      // 挂载为独立条目：把这个库内子树提升成面板上自己的挂载。
      const vaultPath = vaultJoinPath(mount, node.rel);
      menu.addItem((item) =>
        item
          .setTitle('挂载为独立条目…')
          .setIcon('folder-symlink' as never)
          .onClick(() => {
            void this.plugin.promptMountEntry({
              kind: 'vault',
              path: vaultPath,
              label: safeSegment(node.name) || node.name,
              include: '',
              exclude: '',
              refreshSeconds: 0,
              pinned: false,
            });
          }),
      );
    } else {
      // 挂载根：新建落在挂载根目录（重命名/删除归「编辑这个挂载…/卸载」管）。
      this.addVaultFileMenuItems(menu, mount, null);
      this.addSaveControlHistoryMenuItem(menu, {
        kind: 'vault',
        path: mount.path,
        isDir: true,
        name: mountDisplayName(mount),
      });
      this.addEasySyncMenuItems(menu, mount.path);
      this.addLanSyncMenuItems(menu, mount.path);
      // 挂载根 = 目录：打开方式里给文件管理器 + forDirs 自定义项。
      this.addOpenWithSubmenu(menu, {
        abs: this.vaultAbsPath(mount.path),
        name: mountDisplayName(mount),
        isDir: true,
        route: 'vault',
        mount,
        node: null,
      });
      menu.addItem((item) =>
        item.setTitle('在此目录搜索').setIcon('search' as never).onClick(() => this.openSearchInDir(mount, '')),
      );
      menu.addItem((item) =>
        item
          .setTitle('查找未引用文件（面板）')
          .setIcon('unlink' as never)
          .onClick(() => this.openUnreferencedPanel(mount.path)),
      );
      menu.addSeparator();
    }
    // 接入 Obsidian 原生文件列表菜单（2026-11-24 用户需求）：放在本插件自己的
    // 文件操作之后、挂载管理之前——先给「打开/新建/重命名/删除/收藏」，再是原生
    // 与各插件的项，最后才是虚拟树独有的挂载管理。挂载头（node=null）代表的就是
    // 那个库内文件夹，同样接入；库根挂载 path 为空，函数内直接放弃。
    this.addVaultNativeFileMenuItems(menu, node ? vaultJoinPath(mount, node.rel) : mount.path);
    // 在此挂载库内条目：库内选择器挑一个，挂到本节点之下（跨 kind 嵌套：
    // 宿主是库内，子挂载可以是库内也可以是库外）。
    const hostAt = node ? `${mount.id}/${node.rel}` : mount.id;
    menu.addItem((item) =>
      item
        .setTitle('在此挂载库内文件/文件夹…')
        .setIcon('folder-tree' as never)
        .onClick(() =>
          new VaultMountPickModal(this.plugin, {
            title: node ? `挂载到「${node.name}」下` : `挂载到「${mountDisplayName(mount)}」下`,
            onPick: (p) => {
              void this.plugin
                .addMount({
                  kind: 'vault',
                  path: p.path,
                  label: p.name,
                  include: '',
                  exclude: '',
                  refreshSeconds: 0,
                  pinned: false,
                  attachTo: hostAt,
                })
                .then(() => {
                  this.states.get(mount.id)?.open.add(node?.rel ?? '');
                  this.render();
                });
            },
          }).open(),
        ),
    );
    // 在此挂载库外条目：走库外编辑弹窗（attachTo 同三形态）。
    menu.addItem((item) =>
      item
        .setTitle('在此挂载库外文件/文件夹…')
        .setIcon('folder-symlink' as never)
        .onClick(() => new MountEditorModal(this.plugin, undefined, hostAt).open()),
    );
    // 挂载到…：以本节点为源，在树形选择器里挑虚拟文档树的另一个位置。
    // sourceAbs 用库内相对路径（与库内挂载的 path 同一空间，禁区判定才准）。
    if (node) {
      const vaultPath2 = vaultJoinPath(mount, node.rel);
      menu.addItem((item) =>
        item
          .setTitle('挂载到…')
          .setIcon('corner-down-right' as never)
          .onClick(() =>
            new MountTargetPickerModal(this.plugin, {
              sourceName: node.name,
              sourceAbs: vaultPath2,
              onPick: (t) => {
                void this.plugin
                  .addMount({
                    kind: 'vault',
                    path: vaultPath2,
                    label: safeSegment(node.name) || node.name,
                    include: '',
                    exclude: '',
                    refreshSeconds: 0,
                    pinned: false,
                    attachTo: t.attachTo,
                  })
                  .then((m) => {
                    new Notice(`已把「${mountDisplayName(m)}」挂到 ${t.label}`);
                    this.revealMountLocation(t.attachTo);
                  });
              },
            }).open(),
          ),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle('在资源管理器中显示')
        .setIcon('folder-open' as never)
        .onClick(() => this.plugin.revealInSystem(node ? node.abs : vaultAbsOf(this.app, mount.path))),
    );
    menu.addItem((item) =>
      item
        .setTitle('复制库内路径')
        .setIcon('copy' as never)
        .onClick(() => {
          void navigator.clipboard?.writeText(vaultJoinPath(mount, node?.rel ?? '') || '/');
          new Notice('已复制路径');
        }),
    );
    if (!node) {
      menu.addSeparator();
      // 库根挂载没有可编辑的路径/过滤域（path 恒为空 = 库根，编辑弹窗的
      // 校验也不收空路径），只给重扫/固定/卸载。
      if (mount.id !== VAULT_ROOT_MOUNT_ID) {
        menu.addItem((item) =>
          item.setTitle('编辑这个挂载…').setIcon('settings' as never).onClick(() => this.plugin.editMount(mount)),
        );
      }
      menu.addItem((item) =>
        item.setTitle('重新扫描').setIcon('refresh-cw' as never).onClick(() => this.refreshMounts()),
      );
      menu.addItem((item) =>
        item
          .setTitle(mount.pinned ? '取消固定' : '固定到顶部')
          .setIcon('pin' as never)
          .onClick(async () => {
            // 合成态的库根挂载先物化成真实条目再改 pinned，否则写入无处落盘
            // （重启后恢复浮顶）。物化返回已存在条目时 no-op 创建，统一在
            // 条目上翻转。
            if (mount.id === VAULT_ROOT_MOUNT_ID) {
              const entry = this.plugin.materializeVaultRootMount();
              entry.pinned = !mount.pinned;
              mount.pinned = entry.pinned;
            } else {
              mount.pinned = !mount.pinned;
            }
            await this.plugin.saveSettings();
            this.render();
          }),
      );
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle('卸载')
          .setIcon('trash' as never)
          .onClick(async () => {
            await this.plugin.removeMount(mount);
            this.render();
          }),
      );
    }
  }

  /** vault 版文件操作入口（新建/新建笔记/重命名/删除），走 vault API。 */
  /**
   * 「打开方式」子菜单（siyuan-virtual-tree file-tree 同范式，2026-11-23 用户
   * 需求：挂载项的各种打开方式收进右键菜单、自定义项可配置）。
   *
   * route='vault'：应用内备选路由（默认路由 / md 的块编辑器与原生显式项）
   *   + 系统默认 + 文件管理器 + 自定义项；route='external'：库外文件的应用内
   *   主路由已是顶层菜单项，子菜单只补系统默认/文件管理器/自定义项。
   * 自定义项来自 settings.openWithApps（启用 + 扩展名/目录过滤，见
   * openWithMatches）。remote 挂载不接（无磁盘路径，系统/自定义必败，
   * siyuan 对虚拟路径同款跳过）。
   */
  private addOpenWithSubmenu(
    menu: Menu,
    opts: { abs: string; name: string; isDir: boolean; route: 'vault' | 'external'; mount: ExternalMount; node: MountNode | null },
  ): void {
    const { abs, name, isDir, route, mount, node } = opts;
    if (!abs) return;
    const ext = extOfName(name);
    menu.addItem((item) => {
      item.setTitle('打开方式').setIcon('external-link' as never);
      const sub = item.setSubmenu();
      // —— 应用内备选路由（vault：md 的双编辑器决策 + 默认路由）——
      if (route === 'vault' && !isDir && node) {
        const vaultPath = vaultJoinPath(mount, node.rel);
        const af = this.app.vault.getAbstractFileByPath(vaultPath);
        if (af instanceof TFile) {
          sub.addItem((si) =>
            si.setTitle('在 Obsidian 中打开（默认路由）').setIcon('file-text' as never).onClick(() => {
              void this.openVaultNode(mount, node);
            }),
          );
          if (isMarkdownFile(name)) {
            const logseq = this.hostModule('md-editor') as
              | {
                  openVaultMarkdownDefault?: (
                    leaf: WorkspaceLeaf,
                    file: TFile,
                    defaultChoice: 'native' | 'logseq',
                  ) => Promise<void>;
                }
              | undefined;
            if (typeof logseq?.openVaultMarkdownDefault === 'function') {
              sub.addItem((si) =>
                si.setTitle('在块编辑器中打开').setIcon('file-text' as never).onClick(() => {
                  const leaf = this.app.workspace.getLeaf('tab');
                  void logseq.openVaultMarkdownDefault!(leaf, af, 'logseq');
                }),
              );
              sub.addItem((si) =>
                si.setTitle('用原生编辑器打开').setIcon('app-window' as never).onClick(() => {
                  const leaf = this.app.workspace.getLeaf('tab');
                  void leaf.openFile(af);
                }),
              );
            }
          }
          // Obsidian 内 Monaco（md-editor 的 ExternalCodeView）：文本/代码
          // 文件（含 INI 风格的 .tinelink 链接文件）可从「打开方式」直接进
          // 纯代码编辑器；二进制/媒体不给这个入口。
          const codeEditor = this.hostModule('md-editor') as
            | { openVaultFileInCodeEditor?: (file: TFile) => Promise<void> }
            | undefined;
          const canMonaco = isMarkdownFile(name) || isTextFileName(name) || ext === 'tinelink';
          if (canMonaco && typeof codeEditor?.openVaultFileInCodeEditor === 'function') {
            sub.addItem((si) =>
              si.setTitle('用 Monaco 打开（纯代码）').setIcon('code' as never).onClick(() => {
                void codeEditor.openVaultFileInCodeEditor!(af);
              }),
            );
          }
        }
      }
      // —— 常用 IDE（内置项：不依赖自定义打开方式配置，文件与目录都可打开）——
      const launchIde = (task: Promise<{ ok: true } | { ok: false; error: string }>) => {
        void task.then((result) => {
          if (!result.ok) new Notice(result.error, 8000);
        });
      };
      sub.addItem((si) =>
        si.setTitle('用 VSCode 打开').setIcon('code' as never).onClick(() => {
          launchIde(openInVSCodeAt(abs));
        }),
      );
      sub.addItem((si) =>
        si.setTitle('用 PyCharm 打开').setIcon('code' as never).onClick(() => {
          launchIde(openInPyCharmAt(abs));
        }),
      );
      // —— 系统与文件管理器 ——
      if (!isDir) {
        sub.addItem((si) =>
          si.setTitle('用系统默认应用打开').setIcon('arrow-up-right' as never).onClick(() => {
            this.plugin.openWithSystem(abs);
          }),
        );
      }
      sub.addItem((si) =>
        si.setTitle('在文件管理器中显示').setIcon('folder-open' as never).onClick(() => {
          revealAbs(abs);
        }),
      );
      // —— 自定义打开方式（可配置；扩展名/目录过滤）——
      const customs = (this.plugin.settings.openWithApps ?? []).filter(
        (a) => a.enabled && openWithMatches(a, isDir, ext) && !isBuiltInEditorOpenWith(a),
      );
      if (customs.length > 0) {
        sub.addSeparator();
        for (const a of customs) {
          sub.addItem((si) =>
            si.setTitle(`用 ${a.name} 打开`).setIcon('external-link' as never).onClick(() => {
              void openWithAppAt(abs, a);
            }),
          );
        }
      }
    });
  }

  /** 库内相对路径 → 磁盘绝对路径（vault.adapter basePath + 分隔符归一）。 */
  private vaultAbsPath(vaultPath: string): string {
    const adapter = this.app.vault.adapter as unknown as {
      getBasePath?: () => string;
      basePath?: string;
    };
    let base = '';
    try {
      base = typeof adapter?.getBasePath === 'function' ? adapter.getBasePath() : adapter?.basePath || '';
    } catch {
      base = '';
    }
    if (!base) return '';
    const sep = base.includes('\\') ? '\\' : '/';
    return `${base.replace(/[\\/]+$/, '')}${sep}${vaultPath.split('/').join(sep)}`;
  }

  /** 任意真实磁盘路径 → 只读 Git 版本历史；非桌面端不出现入口。 */
  private addGitHistoryMenuItem(menu: Menu, abs: string, title: string, isDir: boolean): void {
    if (!Platform.isDesktopApp || !abs) return;
    menu.addItem((item) =>
      item
        .setTitle('Git 版本历史…')
        .setIcon('history' as never)
        .onClick(() => void this.openGitHistory(abs, title, isDir)),
    );
  }

  /** 目标路径 → 只读 Git 版本历史；仓库探测失败给明确提示，不弹空窗。 */
  private async openGitHistory(abs: string, title: string, isDir: boolean): Promise<void> {
    try {
      const root = await findRepoRoot(abs);
      if (!root) {
        new Notice('该路径不在 Git 仓库里');
        return;
      }
      new GitPanelModal(this.app, abs, title, 'history', isDir).open();
    } catch (e) {
      new Notice(`打开 Git 版本历史失败:${(e as Error)?.message ?? '未知错误'}`, 8000);
    }
  }

  private addVaultFileMenuItems(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    const dirRel = node?.isDir ? node.rel : node ? parentRelOf(node.rel) : '';
    menu.addItem((item) =>
      item.setTitle('新建文件').setIcon('file-plus' as never).onClick(() => this.promptNewFile(mount, '', dirRel)),
    );
    menu.addItem((item) =>
      item.setTitle('新建文件夹').setIcon('folder-plus' as never).onClick(() => this.promptNewFolder(mount, '', dirRel)),
    );
    menu.addItem((item) =>
      item.setTitle('新建笔记…').setIcon('pencil' as never).onClick(() => this.promptNewNote(mount, node)),
    );
    this.addTineDocLinkMenuItem(menu, mount, node);
    this.addAttachmentFileMenuItem(menu, mount, node);
    this.addFocusMenuItem(menu, mount, node);
    this.addFilePropsMenuItem(menu, mount, node);
    // 添加标签…（2026-11-24 用户需求）：标签**就是**一条属性——键固定 `tags`、
    // 值由用户填（点选已有或新输入），三类挂载通用（远端按虚拟路径存，属性表
    // 本来就是字符串主键）。树行徽标 / 标签筛选都读同一条属性。
    this.addTagMenuItem(menu, mount, node);
    if (node) this.addTagSubmenu(menu, mount, node);
    if (node) {
      menu.addItem((item) =>
        item.setTitle('重命名').setIcon('text-cursor-input' as never).onClick(() => this.promptRename(mount, node)),
      );
      menu.addItem((item) =>
        item.setTitle('删除…').setIcon('trash-2' as never).onClick(() => this.promptDelete(mount, node)),
      );
    }
  }

  /**
   * 「添加附加文件」（2026-12-04 用户需求）：在源文件同级建一个 Markdown。
   * 源文件名里的 `.` 换成 `_`，再追加 `_附加`：`报告.pdf` →
   * `报告_pdf_附加.md`；已存在则 `报告_pdf_附加_1.md`、
   * `报告_pdf_附加_2.md`……只对库内与本地库外文件显示；远端/只读源没有稳定
   * 的本地目录，直接隐藏，避免给出一个点了就失败的入口。
   */
  private addAttachmentFileMenuItem(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    if (!node || node.isDir) return;
    if (!isVaultMount(mount) && (isRemoteMount(mount) || isRemotePath(node.abs))) return;
    menu.addItem((item) =>
      item
        .setTitle('添加附加文件')
        .setIcon('paperclip' as never)
        .onClick(() => void this.createAttachmentFile(mount, node)),
    );
  }

  private async createAttachmentFile(mount: ExternalMount, node: MountNode): Promise<void> {
    try {
      if (isVaultMount(mount)) {
        const dirRel = parentRelOf(node.rel);
        const name = pickAttachmentName(node.name, (candidate) => {
          const rel = dirRel ? `${dirRel}/${candidate}` : candidate;
          return !!this.app.vault.getAbstractFileByPath(vaultJoinPath(mount, rel));
        });
        const rel = dirRel ? `${dirRel}/${name}` : name;
        const target = vaultJoinPath(mount, rel);
        await this.app.vault.create(target, '');
        new Notice(`已创建附加文件 ${name}`);
        this.rescan(mount, dirRel);
        this.openCreatedFile(mount, name, rel, vaultAbsOf(this.app, target));
        return;
      }

      const dirAbs = dirOf(node.abs);
      const dirRel = parentRelOf(node.rel);
      const name = pickAttachmentName(node.name, (candidate) => exists(joinAbs(dirAbs, candidate)));
      const target = joinAbs(dirAbs, name);
      const result = createEmptyFile(target);
      if (!result.ok) {
        new Notice(`创建附加文件失败：${result.error ?? '未知错误'}`);
        return;
      }
      new Notice(`已创建附加文件 ${name}`);
      this.rescan(mount, dirRel);
      this.openCreatedFile(mount, name, dirRel ? `${dirRel}/${name}` : name, target);
    } catch (err) {
      new Notice(`创建附加文件失败：${(err as Error)?.message ?? '未知错误'}`);
    }
  }

  /**
   * remote 挂载（github:// / gitee:// / bdpan://）的右键菜单支。
   *
   * 文件行:打开(工作副本路由)/Monaco/只读 + 新建笔记;目录与挂载头:新建。
   * 重命名/删除直接提交到远端(git 一次 commit,bdpan 走 filemanager),没有
   * 回收站语义 —— 删除走 dangerous 确认。git 独有:在 GitHub/Gitee 中打开
   * (bdpan 没有等价的单条目网页地址,不设占位项)。
   */
  private wireRemoteMenuItems(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    if (node && !node.isDir) {
      const text = isTextMount(extOf(node.name));
      const md = node.name.toLowerCase().endsWith('.md');
      menu.addItem((item) =>
        item
          .setTitle(md || text ? '在块编辑器中打开' : '用系统程序打开')
          .setIcon('file-text')
          .onClick(() => void this.plugin.openExternalEntry(mount, node)),
      );
      menu.addItem((item) =>
        item
          .setTitle('用 Monaco 打开（纯代码）')
          .setIcon('code' as never)
          .onClick(() => void this.plugin.openExternalEntry(mount, node, { forceCodeEditor: true })),
      );
      menu.addItem((item) =>
        item
          .setTitle('只读打开')
          .setIcon('eye' as never)
          .onClick(() => void this.plugin.openExternalEntry(mount, node, { readOnly: true })),
      );
      // 云端历史版本(2026-11-22 用户):OneDrive 走 Graph,百度同步空间走
      // 客户端同款网页接口(cookie 模式);其他 remote 挂载(仓库/邮箱)不显示。
      if (cloudProviderOf(node.abs)) {
        menu.addItem((item) =>
          item
            .setTitle('云端历史版本…')
            .setIcon('history' as never)
            .onClick(() => new CloudHistoryModal(this.app, node.abs).open()),
        );
      }
      menu.addSeparator();
    }
    // OneDrive 文件夹/根：没有文件夹级版本接口，进入文件列表后再点单文件版本。
    const cloudHistoryRoot = node?.abs ?? mount.path;
    if ((!node || node.isDir) && cloudProviderOf(cloudHistoryRoot) === 'onedrive') {
      // 只有挂载根恰好是驱动器根时才是「总历史」；挂在子目录上的
      // OneDrive 挂载根仍然是文件夹历史，避免把局部范围说成全局。
      const isDriveRoot = cloudHistoryRoot.replace(/\/+$/, '') === 'onedrive:';
      menu.addItem((item) =>
        item
          .setTitle(isDriveRoot ? 'OneDrive 总历史…' : 'OneDrive 文件夹历史…')
          .setIcon('history' as never)
          .onClick(() => new CloudHistoryBrowserModal(this.app, cloudHistoryRoot, isDriveRoot).open()),
      );
    }
    // 新建文件/文件夹/笔记、重命名、删除:共用 external 的菜单构建,各 prompt
    // 内部按 isRemoteMount 分流到远端提交。邮箱挂载是只读源:写操作整组隐藏。
    if (isOutlookPath(mount.path)) {
      menu.addItem((item) =>
        item.setTitle('只读挂载(邮箱)').setIcon('eye-off' as never).setDisabled(true).onClick(() => undefined),
      );
    } else {
      this.addTreeFileMenuItems(menu, mount, node);
    }
    // 收藏(思源 favorites 对齐;remote 行也收——rel+mountId 语义一致)
    if (node) this.addFavoriteMenuItems(menu, mount, node);
    // 在此搜索:远端逐个下载代价过高,只搜「已加载层」的文件名(标题如实)
    menu.addItem((item) =>
      item
        .setTitle('在已加载层搜索')
        .setIcon('search' as never)
        .onClick(() => this.openSearchInDir(mount, node && node.isDir ? node.rel : parentRelOf(node ? node.rel : ''))),
    );
    const gitPath = node && isGitRepoPath(node.abs) ? node.abs : isGitRepoPath(mount.path) ? mount.path : '';
    if (gitPath) {
      if (isRemoteMount(mount) && isGitRepoPath(mount.path)) {
        // 独立仓库浏览器：主区标签页，移动端全屏可用（不依赖统一挂载面板）。
        menu.addItem((item) =>
          item
            .setTitle('在仓库浏览器中打开')
            .setIcon('git-branch' as never)
            .onClick(() => void this.plugin.openGitRepoBrowser(mount.id)),
        );
      }
      const url = gitRepoWebUrl(gitPath, !node || node.isDir);
      if (url) {
        menu.addItem((item) =>
          item
            .setTitle(`在 ${gitPath.startsWith('gitee://') ? 'Gitee' : 'GitHub'} 中打开`)
            .setIcon('arrow-up-right' as never)
            .onClick(() => window.open(url, '_blank')),
        );
      }
    }
    menu.addSeparator();
    // 重新拉取:清掉该挂载的远端缓存,已展开层重读(git 树缓存 5 分钟 TTL /
    // bdpan 目录缓存 30 秒,写回后各自失效,这里管「远端被别人改了」的场景)
    menu.addItem((item) =>
      item.setTitle('重新拉取').setIcon('refresh-cw' as never).onClick(() => {
        const remotePaths = node
          ? [node.abs]
          : isMergedMount(mount)
            ? mergedSourcePaths(mount).filter((p) => isRemotePath(p))
            : [mount.path];
        if (remotePaths.some((p) => isGitRepoPath(p))) clearGitRepoCache();
        if (remotePaths.some((p) => isBaiduPath(p))) clearBaiduListCache();
        if (remotePaths.some((p) => isOneDrivePath(p))) clearOneDriveListCache();
        this.rescan(mount);
      }),
    );
    menu.addItem((item) =>
      item.setTitle('复制路径').setIcon('copy' as never).onClick(() => {
        void navigator.clipboard?.writeText(node ? node.abs : mount.path);
        new Notice('已复制路径');
      }),
    );
    // 复制数据结构（用户 2026-11-20）：JSON 含真实文件绝对路径——文件夹行
    // 递归收集挂载树里已加载的文件；文件行单条。供外部工具/脚本消费。
    menu.addItem((item) =>
      item.setTitle('复制数据结构').setIcon('braces' as never).onClick(() => {
        const payload = node
          ? this.buildEntryDataStructure(mount, node)
          : this.buildMountDataStructure(mount);
        void navigator.clipboard?.writeText(JSON.stringify(payload, null, 2));
        new Notice('已复制数据结构');
      }),
    );
    if (!node) {
      // 挂载头:固定/卸载与 external 头行同款;不提供「编辑这个挂载」——
      // 改分支需要移除重挂(siyuan 同款刻意不做)
      menu.addItem((item) =>
        item
          .setTitle(mount.pinned ? '取消固定' : '固定到顶部')
          .setIcon('pin' as never)
          .onClick(async () => {
            mount.pinned = !mount.pinned;
            await this.plugin.saveSettings();
            this.render();
          }),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle('卸载')
        .setIcon('trash' as never)
        .onClick(async () => {
          await this.plugin.removeMount(mount);
          this.render();
        }),
    );
  }

  /**
   * 选中一行（视觉 + 会话状态）：左键点击与右键菜单都走这里。
   *
   * 行元素由虚拟滚动反复重建，所以状态另存 selectedRow，画笔时点用
   * applySelected() 恢复；当场再直接改 DOM，点击后无需等重绘就有反馈。
   */
  private markSelected(row: HTMLElement): void {
    const mountId = row.dataset.mount ?? '';
    const rel = row.dataset.rel ?? '';
    for (const el of Array.from(
      this.contentEl.querySelectorAll<HTMLElement>('.logseq-mount-row.is-selected, .logseq-mount-head.is-selected'),
    )) {
      el.classList.remove('is-selected');
    }
    row.classList.add('is-selected');
    this.selectedRow = mountId ? { mountId, rel } : null;
  }

  /** 画笔时点：与 selectedRow 同一身份的行带上选中高亮（虚拟重绘不丢）。 */
  private applySelected(row: HTMLElement, mountId: string, rel: string): void {
    const sel = this.selectedRow;
    if (sel && sel.mountId === mountId && sel.rel === rel) row.classList.add('is-selected');
  }

  /** 画笔时点：当前打开文档所在行带常驻高亮（设置关闭时 activeFileRow 为 null）。 */
  private applyActiveFile(row: HTMLElement, mountId: string, rel: string): void {
    const active = this.activeFileRow;
    if (active && active.mountId === mountId && active.rel === rel) row.classList.add('is-current');
  }

  /**
   * Right-click menu.
   *
   * `preventDefault` is essential: without it Obsidian opens ITS menu for the
   * row underneath, offering vault-only actions (rename, delete) that would
   * fail confusingly on a path the vault has never heard of.
   */
  private wireMenu(row: HTMLElement, mount: ExternalMount, node: MountNode | null): void {
    row.addEventListener('contextmenu', (ev) => {
      const e = ev as MouseEvent;
      e.preventDefault();
      e.stopPropagation();
      // 右键先选中该行再弹菜单：菜单针对的行一眼可辨（用户 2026-11-25）。
      this.markSelected(row);
      const menu = new Menu();

      // 库内挂载：独立菜单支（已在库内，无链接/系统编辑器语义，文件操作走
      // vault API），菜单项见 wireVaultMenuItems。
      if (isVaultMount(mount)) {
        this.wireVaultMenuItems(menu, mount, node);
        menu.showAtMouseEvent(e);
        return;
      }

      // remote 挂载（github:// / gitee:// / bdpan://）：独立菜单支。没有磁盘
      // 路径,链接到库/同步到库/系统编辑器/资源管理器一概不适用;文件操作经
      // promptXxx 的 remote 分支直接提交到远端。合并挂载里的百度节点 abs 也
      // 是虚拟路径，按节点实际路径同样走这支。
      if (isRemoteMount(mount) || (!!node && isRemotePath(node.abs))) {
        this.wireRemoteMenuItems(menu, mount, node);
        menu.showAtMouseEvent(e);
        return;
      }

      if (node) {
        // 重叠挂载：挂载形态是「库外」，但磁盘位置其实落在库根内（主库的
        // 260817 就是这种）。这类文件 Obsidian 照常索引，折算成库内相对
        // 路径后与库内文件夹同一套「未引用」口径。
        const insideVaultRel = node.isDir ? this.vaultRelFromAbs(node.abs) : null;
        const text = !node.isDir && isTextMount(extOf(node.name));
        const linked = this.isLinked(node);
        const md = !node.isDir && node.name.toLowerCase().endsWith('.md');
        // 媒体文件(图片/视频)走应用内增强查看器(库外 abs 模式),不再丢给系统。
        // .ts 与 openExternalEntry 同款让位:TypeScript 优先于传输流视频。
        const image = !node.isDir && isImageFile(node.name);
        const video = !node.isDir && isVideoFile(node.name) && extOf(node.name) !== 'ts';
        // 未链接 md 的主项标题跟上实际路由（externalMarkdownChoice = 文件自身
        // editor 属性 ?? 设置，见 main.ts）：默认原生就如实写「用原生编辑器
        // 打开」，并把块编辑器保留为下面的显式入口。只对未链接生效——已链接
        // 的文件走 openLinkText，由库内接管规则决定编辑器。
        const nativeDefault =
          md && !linked && this.plugin.externalMarkdownChoice(node) === 'native' && this.plugin.canOpenNativeExternal();
        // Name the destination honestly, and never promise a vault link the user
        // did not ask for: opening a file writes nothing to the vault.
        const primaryTitle = node.isDir
          ? '展开 / 折叠'
          : linked
            ? md
              ? '在 Logseq 块编辑器中打开（已链接）'
              : image
                ? '在图片查看器中打开（已链接）'
                : video
                  ? '在视频播放器中打开（已链接）'
                  : '用已安装的编辑器打开（已链接）'
            : md
              ? nativeDefault
                ? '用原生编辑器打开'
                : '在块编辑器中打开'
              : image
                ? '在图片查看器中打开'
                : video
                  ? '在视频播放器中打开'
                  : text
                    ? '在块编辑器中打开'
                    : '用系统程序打开';
        menu.addItem((item) =>
          item
            .setTitle(primaryTitle)
            .setIcon(image ? 'image' : video ? 'play' : 'file-text')
            .onClick(() => {
              if (node.isDir) this.toggleNode(mount, node.rel);
              else void this.plugin.openExternalEntry(mount, node);
            }),
        );
        // 媒体文件的主项已是应用内查看器,系统程序降为次级入口。
        if (image || video) {
          menu.addItem((item) =>
            item
              .setTitle('用系统程序打开')
              .setIcon('arrow-up-right' as never)
              .onClick(() => this.plugin.openWithSystem(node.abs)),
          );
        }
        if (!node.isDir) {
          // 默认编辑器是原生时，块编辑器保留一个显式入口（forceBlockEditor
          // 跳过默认决策直进块编辑器壳）。
          if (nativeDefault) {
            menu.addItem((item) =>
              item
                .setTitle('在块编辑器中打开')
                .setIcon('file-text' as never)
                .onClick(() => void this.plugin.openExternalEntry(mount, node, { forceBlockEditor: true })),
            );
          }
          menu.addItem((item) =>
            item
              .setTitle('用 Monaco 打开（纯代码）')
              .setIcon('code' as never)
              .onClick(() => void this.plugin.openExternalEntry(mount, node, { forceCodeEditor: true })),
          );
          menu.addItem((item) =>
            item
              .setTitle('只读打开')
              .setIcon('eye' as never)
              .onClick(() => void this.plugin.openExternalEntry(mount, node, { readOnly: true })),
          );
        }
        // Obsidian 1.14.4+ opens out-of-vault files with its NATIVE editor
        // (TExternalFile) — offer that alongside our own editors when the
        // running app supports it.
        if (!node.isDir && this.plugin.canOpenNativeExternal()) {
          menu.addItem((item) =>
            item
              .setTitle('用原生编辑器打开')
              .setIcon('app-window' as never)
              .onClick(() => void this.plugin.openExternalInNativeEditor(node)),
          );
        }
        // 「打开方式」子菜单：系统默认/文件管理器/自定义项（应用内主路由已在
        // 上面的顶层项里，不重复堆叠）。
        this.addOpenWithSubmenu(menu, {
          abs: node.abs,
          name: node.name,
          isDir: node.isDir,
          route: 'external',
          mount,
          node,
        });
        menu.addSeparator();

        // ---- the link-into-vault action (hideable via 设置 → 外部挂载) ----
        // Windows refuses a junction for a file and refuses symlinks without
        // privileges, so the kind is derived from the target rather than chosen.
        // With the setting off the whole group disappears: no link, no unlink,
        // no parent-folder link — already-established links keep working.
        if (this.plugin.settings.mountLinkEnabled !== false) {
          const kind = linkKindFor(node.abs);
          const linkName = safeSegment(node.name);
          // 「链接到库」与「同步到库」两套链接都算已链接，取消时统一处理。
          const already = this.isLinked(node) || this.plugin.syncStateFor(node.abs);
          const kindLabel = kind === 'junction' ? '目录联接' : '硬链接';
          menu.addItem((item) =>
            item
              .setTitle(
                already
                  ? '取消链接到库内'
                  : `链接到库（${kindLabel} → ${MOUNT_FOLDER}/）`,
              )
              .setIcon((already ? 'unlink' : 'link') as never)
              .onClick(async () => {
                if (already) this.unlinkNode(node);
                else await this.linkNode(node, linkName);
              }),
          );
          if (!node.isDir && !already) {
            menu.addItem((item) =>
              item.setTitle('链接整个上级文件夹').setIcon('folder-plus' as never).onClick(async () => {
                // Linking the containing folder brings the whole subtree across at
                // once — often what people actually want, and a hard link cannot
                // do it per-file without linking hundreds of entries.
                const st = this.states.get(mount.id);
                if (!st) return;
                const parent = parentNodeOf(st, node.rel);
                if (!parent) {
                  new Notice('找不到上级文件夹。');
                  return;
                }
                await this.linkNode(parent, safeSegment(parent.name));
              }),
            );
          }
        }
        // 「同步到库」：独立入口（可配置库内目标目录、跨盘文件降级符号链接、
        // 按记录取消），与上面的「链接到库」并存、互不影响。
        this.addSyncMenuItems(menu, node.abs, node.name, node.isDir);
        // 已经链接进库内的库外条目同样可以纳入 OneDrive 同步：优先用「同步到库」
        // 记录的库内相对路径，旧「链接到库」则固定落在 Mounts/<name>。
        const syncRel = this.plugin.settings.syncLinks?.[syncKey(node.abs)];
        if (syncRel) {
          this.addEasySyncMenuItems(menu, syncRel);
          this.addLanSyncMenuItems(menu, syncRel);
        } else if (this.isLinked(node)) {
          const linkedRel = `${MOUNT_FOLDER}/${safeSegment(node.name)}`;
          this.addEasySyncMenuItems(menu, linkedRel);
          this.addLanSyncMenuItems(menu, linkedRel);
        }
        menu.addSeparator();
        // ---- file management on the external tree (思源文件树对齐) ----
        this.addTreeFileMenuItems(menu, mount, node);
        // 收藏(思源 favorites 对齐)
        this.addFavoriteMenuItems(menu, mount, node);
        // Git 管理(思源 git 面板对齐):仓库探测在点击时做,菜单构建不等 git
        if (node.isDir) {
          menu.addItem((item) =>
            item
              .setTitle('Git 管理…')
              .setIcon('git-branch' as never)
              .onClick(() => new GitPanelModal(this.app, node.abs, node.name).open()),
          );
        }
        // 库外真实磁盘条目同样支持按路径看只读版本历史。
        this.addGitHistoryMenuItem(menu, node.abs, node.name, node.isDir);
        // Save Control：库外文件/文件夹的保存历史（真实磁盘路径）。
        this.addSaveControlHistoryMenuItem(menu, {
          kind: 'external',
          path: node.abs,
          isDir: node.isDir,
          name: node.name,
        });
        // 在此目录搜索(思源文件树「搜索」对齐):目录行直接搜,文件行搜其所在目录
        menu.addItem((item) =>
          item
            .setTitle(node.isDir ? '在此目录搜索' : '在此目录搜索…')
            .setIcon('search' as never)
            .onClick(() => this.openSearchInDir(mount, node.isDir ? node.rel : parentRelOf(node.rel))),
        );
        if (insideVaultRel) {
          menu.addItem((item) =>
            item
              .setTitle('查找未引用文件（面板）')
              .setIcon('unlink' as never)
              .onClick(() => this.openUnreferencedPanel(insideVaultRel)),
          );
        } else if (node.isDir) {
          // 真库外目录：走库外链接索引（范围见设置）。
          menu.addItem((item) =>
            item
              .setTitle('查找未引用文件（面板）')
              .setIcon('unlink' as never)
              .onClick(() => this.openExternalUnreferencedPanel(mount, node.abs, node.name)),
          );
        }
        // 挂载为独立条目：把这个深层目录/文件提升成面板上自己的挂载，
        // 位置由用户在弹窗里选（面板顺序，不动磁盘）。
        menu.addItem((item) =>
          item
            .setTitle('挂载为独立条目…')
            .setIcon('folder-symlink' as never)
            .onClick(() => {
              void this.plugin.promptMountEntry({
                path: node.abs,
                label: safeSegment(node.name) || node.name,
                include: '',
                exclude: 'node_modules|[\\\\/]\\.git[\\\\/]',
                refreshSeconds: 0,
                pinned: false,
              });
            }),
        );
        // 挂到这个节点之下（si-yuan「挂载文件/文件夹…「xxx」下」）：attachTo 写成
        // `hostId/rel`，于是挂载项内部的任意子文件夹、乃至单个文件，都能再挂载。
        menu.addItem((item) =>
          item
            .setTitle('在此挂载文件夹/文件…')
            .setIcon('folder-symlink' as never)
            .onClick(() => new MountEditorModal(this.plugin, undefined, `${mount.id}/${node.rel}`).open()),
        );
        // 挂载到…（si-yuan「挂载到」）：方向反过来——以**这个**节点为源，在树形
        // 选择器里挑虚拟文档树的另一个位置，把它以嵌套挂载引用过去。
        menu.addItem((item) =>
          item
            .setTitle('挂载到…')
            .setIcon('corner-down-right' as never)
            .onClick(() =>
              new MountTargetPickerModal(this.plugin, {
                sourceName: node.name,
                sourceAbs: node.abs,
                onPick: (t) => {
                  void this.plugin
                    .addMount({
                      path: node.abs,
                      label: safeSegment(node.name) || node.name,
                      include: '',
                      exclude: 'node_modules|[\\\\/]\\.git[\\\\/]',
                      refreshSeconds: 0,
                      pinned: false,
                      attachTo: t.attachTo,
                    })
                    .then((m) => {
                      new Notice(`已把「${mountDisplayName(m)}」挂到 ${t.label}`);
                      this.revealMountLocation(t.attachTo);
                    });
                },
              }).open()),
        );
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle('在资源管理器中显示')
            .setIcon('folder-open' as never)
            .onClick(() => this.plugin.revealInSystem(node.abs)),
        );
        // When the forward ran, its handlers already provide 复制绝对路径 —
        // adding ours too would show the entry twice.
        const forwarded = this.addFileMenuEventItems(menu, node.abs, node.isDir);
        if (!forwarded) {
          menu.addItem((item) =>
            item
              .setTitle('复制绝对路径')
              .setIcon('copy' as never)
              .onClick(() => {
                void navigator.clipboard?.writeText(node.abs);
                new Notice('已复制路径');
              }),
          );
        }
      } else {
        // Mount header: directory-level ops land on the mount ROOT, matching
        // how the SiYuan file tree exposes 新建 on the tree root.
        // 「打开方式」子菜单（目录）：文件管理器 + forDirs 自定义项。
        // 合并挂载没有唯一物理根，头部不提供「在文件管理器显示」——
        // 需要时在具体来源目录行上用右键入口。
        if (!isMergedMount(mount)) {
          this.addOpenWithSubmenu(menu, {
            abs: mount.path,
            name: mountDisplayName(mount),
            isDir: true,
            route: 'external',
            mount,
            node: null,
          });
        }
        this.addTreeFileMenuItems(menu, mount, null);
        // Save Control：挂载根目录的保存历史聚合。
        if (!isMergedMount(mount)) {
          this.addSaveControlHistoryMenuItem(menu, {
            kind: 'external',
            path: mount.path,
            isDir: true,
            name: mountDisplayName(mount),
          });
        }
        menu.addItem((item) =>
          item.setTitle('在此目录搜索').setIcon('search' as never).onClick(() => this.openSearchInDir(mount, '')),
        );
        // 重叠挂载头：挂载根本身是库内文件夹时同样给「未引用」入口。
        const insideVaultFolder = isDirectory(mount.path)
          ? this.vaultRelFromAbs(mount.path)
          : null;
        if (insideVaultFolder && !isMergedMount(mount)) {
          menu.addItem((item) =>
            item
              .setTitle('查找未引用文件（面板）')
              .setIcon('unlink' as never)
              .onClick(() => this.openUnreferencedPanel(insideVaultFolder)),
          );
        } else if (isDirectory(mount.path) && !isRemoteMount(mount)) {
          // 真库外挂载头（目录）：同样给库外未引用入口。
          menu.addItem((item) =>
            item
              .setTitle('查找未引用文件（面板）')
              .setIcon('unlink' as never)
              .onClick(() =>
                this.openExternalUnreferencedPanel(mount, mount.path, mountDisplayName(mount)),
              ),
          );
        }
        // Git 管理(思源 git 面板对齐):挂载头行 = 挂载根目录。合并挂载没有
        // 唯一物理根，整棵头的 Git/同步入口会只作用到第一来源，故改为提示；
        // 需要操作某个来源时，右键该来源的目录/文件行走实际 node.abs。
        if (!isMergedMount(mount)) {
          menu.addItem((item) =>
            item
              .setTitle('Git 管理…')
              .setIcon('git-branch' as never)
              .onClick(() => new GitPanelModal(this.app, mount.path, mountDisplayName(mount)).open()),
          );
          // 整个挂载（头行）也能同步到库：文件夹走 /J 一次带过整棵子树。
          this.addSyncMenuItems(menu, mount.path, mountDisplayName(mount), isDirectory(mount.path));
          // 库外目录直接纳入 Easy Sync 同步（无需 mklink）；移除只停同步，云端保留。
          this.addExternalEasySyncMenuItems(menu, mount.path, mountDisplayName(mount));
          // 已链接/已同步的挂载头行补「取消链接到库内」（子行由上面的
          // 「链接到库 / 取消链接到库内」两态项承担，头行没有那个两态项）。
          this.addUnlinkMenuItems(menu, mount.path, mountDisplayName(mount));
        } else {
          menu.addItem((item) =>
            item
              .setTitle('合并挂载：Git/同步请在单个来源文件夹上操作')
              .setIcon('info' as never)
              .setDisabled(true)
              .onClick(() => undefined),
          );
        }
        // 在此挂载(si-yuan「挂载文件/文件夹…「xxx」下」):把库外路径嵌套挂到
        // 本挂载项之下;嵌套挂载行渲染在本挂载的真实内容之前。
        menu.addItem((item) =>
          item
            .setTitle('在此挂载文件夹/文件…')
            .setIcon('folder-symlink' as never)
            .onClick(() => new MountEditorModal(this.plugin, undefined, mount.id).open()),
        );
        menu.addSeparator();
        // 合并挂载根不是一个真实目录，原生 file-menu 的路径动作会只落到
        // 第一来源；转发原生菜单项对聚合根没有意义，跳过。
        if (!isMergedMount(mount)) this.addFileMenuEventItems(menu, mount.path, true);
        menu.addItem((item) =>
          item.setTitle('编辑这个挂载…').setIcon('settings' as never).onClick(() => this.plugin.editMount(mount)),
        );
        menu.addItem((item) =>
          item.setTitle('重新扫描').setIcon('refresh-cw' as never).onClick(() => this.refreshMounts()),
        );
        menu.addItem((item) =>
          item
            .setTitle(mount.pinned ? '取消固定' : '固定到顶部')
            .setIcon('pin' as never)
            .onClick(async () => {
              mount.pinned = !mount.pinned;
              await this.plugin.saveSettings();
              this.render();
            }),
        );
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle('卸载')
            .setIcon('trash' as never)
            .onClick(async () => {
              await this.plugin.removeMount(mount);
              this.render();
            }),
        );
      }

      menu.showAtMouseEvent(e);
    });
  }

  /**
   * Drag the mount's header to reorder the list.
   *
   * HTML5 drag-and-drop, not a pointer handler: the rows already own click
   * (expand/collapse) and contextmenu, and a drag gesture never fires click, so
   * the two do not fight. The order is written straight into
   * `settings.externalMounts`, which is what `render()` reads.
   */
  /**
   * Reorder MOUNTS by dragging a section onto another. The dragged mount is
   * tracked in `draggedMountId` — the same protected-mode reasoning as
   * `wireRowDrag`: getData during dragover returns '' in Chromium, which made
   * every real-mouse dragover bail out and the drop never fire (mount drag
   * silently never worked). The MIME payload is still set for compat, but it
   * is never read back.
   */
  private wireDragReorder(section: HTMLElement, head: HTMLElement, mount: ExternalMount): void {
    head.draggable = true;
    head.addEventListener('dragstart', (e) => {
      this.draggedMountId = mount.id;
      e.dataTransfer?.setData('text/plain', mount.id);
      // Firefox refuses to start a drag without some payload being set.
      e.dataTransfer?.setData('application/x-logseq-mount', mount.id);
      e.dataTransfer!.effectAllowed = 'move';
      section.addClass('is-dragging');
    });
    head.addEventListener('dragend', () => {
      this.draggedMountId = null;
      section.removeClass('is-dragging');
      section.removeClass('is-drop-target');
    });
    section.addEventListener('dragover', (e) => {
      if (!this.draggedMountId || this.draggedMountId === mount.id) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'move';
      section.addClass('is-drop-target');
    });
    section.addEventListener('dragleave', () => section.removeClass('is-drop-target'));
    section.addEventListener('drop', (e) => {
      const from = this.draggedMountId;
      section.removeClass('is-drop-target');
      if (!from || from === mount.id) return;
      this.draggedMountId = null;
      e.preventDefault();
      void this.plugin.reorderMount(from, mount.id);
      this.render();
    });
  }

  /**
   * Drag a tree ROW to reorder it among its siblings — only while the panel's
   * drag mode is on, and only within the same parent directory.
   *
   * The dragged row is tracked in `draggedRow` rather than read back from
   * dataTransfer during dragover: the store is in protected mode there and
   * getData may return '' depending on the browser, while the drop handler
   * needs the source to decide whether to accept. Mount headers listen for a
   * different MIME (and rows never read it), so the two drag systems stay
   * out of each other's way.
   */
  private wireRowDrag(row: HTMLElement, mount: ExternalMount, node: MountNode): void {
    // 父级取**树里的实际父 rel**（flattenHost 记录的祖先链末位）：parent 属性
    // 挂载的虚拟子行 rel 是库内路径，parentRelOf 会推出 `notes/` 这种路径前缀，
    // 和渲染层的父级（`/notes/大模型.md`）对不上——拖拽永远匹配不到同一层，
    // 排序存进去也查不到兄弟列表。
    const ancestors = this.nodeAncestorsMap.get(node);
    const parentRel = ancestors ? (ancestors[ancestors.length - 1] ?? '') : parentRelOf(node.rel);
    this.wireLevelRowDrag(row, mount.id, parentRel, node.name, node.name);
  }

  /**
   * 行拖拽排序的共用接线,真实子项行与嵌套挂载头行都走这里:身份 =
   * `(mountId, parentRel, key)`,key 是节点名或 `mount:<id>`。dragover 只认
   * mountId + parentRel 一致,不看 key 是哪类——所以挂载头可以落到真实子项
   * 之间,真实子项也可以落到挂载头之间,同一层一把尺子。
   */
  private wireLevelRowDrag(row: HTMLElement, mountId: string, parentRel: string, key: string, payload: string): void {
    if (this.plugin.settings.mountDragMode !== true) return;
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      this.draggedRow = { mountId, parentRel, key };
      // Firefox refuses to start a drag without a payload being set.
      e.dataTransfer?.setData('text/plain', payload);
      e.dataTransfer!.effectAllowed = 'move';
      row.addClass('is-dragging-row');
    });
    row.addEventListener('dragover', (e) => {
      const d = this.draggedRow;
      if (!d || d.mountId !== mountId || d.parentRel !== parentRel || d.key === key) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'move';
      row.addClass('is-drop-row');
    });
    row.addEventListener('dragleave', () => row.removeClass('is-drop-row'));
    row.addEventListener('drop', (e) => {
      row.removeClass('is-drop-row');
      const d = this.draggedRow;
      if (!d || d.mountId !== mountId || d.parentRel !== parentRel) return; // cross-directory: ignored
      e.preventDefault();
      this.reorderLevelRow(mountId, parentRel, d.key, key);
    });
    row.addEventListener('dragend', () => {
      this.draggedRow = null;
      row.removeClass('is-dragging-row');
      // A cancelled drag can leave highlights behind (dragleave never fired).
      this.contentEl.querySelectorAll('.is-drop-row').forEach((n) => n.classList.remove('is-drop-row'));
    });
  }

  /**
   * 「挂载到…」落地后，把目标分支展开到可见：逐级 loadLayer + open，直达
   * attachTo 的宿主位置，新挂载头一渲染就在眼前。嵌套宿主链（A 里挂 B、B 里
   * 又挂到 C）只展开到直接宿主，更上层用户自己点开——罕见路径，不做递归。
   */
  private revealMountLocation(attachTo: string): void {
    const { hostId, hostRel } = mountHostOf(attachTo);
    const host = (this.plugin.settings.externalMounts ?? []).find((m) => m.id === hostId);
    if (!host) return;
    const st = this.scan(host);
    st.open.add('');
    let acc = '';
    for (const seg of hostRel ? hostRel.split('/') : []) {
      acc = acc ? `${acc}/${seg}` : seg;
      this.loadLayer(host, acc, st);
      st.open.add(acc);
    }
    this.render();
  }

  private toggleNode(mount: ExternalMount, rel: string): void {
    const st = this.states.get(mount.id);
    if (!st) return;
    if (st.open.has(rel)) st.open.delete(rel);
    else {
      st.open.add(rel);
      // 库内层「展开即重读」：索引外路径（.obsidian 等）根本不发 vault 事件，
      // 外部程序刚写进去的文件也在索引里滞后；一层 readdir 很便宜，换来的是
      // 展开永远对得上磁盘（2026-11-27「有时展开看不到内容」的另一半原因）。
      if (isVaultMount(mount)) st.loaded.delete(rel);
    }
    this.render();
  }

  /**
   * Forward the native `file-menu` event so THIS menu carries everything the
   * file explorer's would — most importantly the items OTHER PLUGINS add.
   *
   * The file is resolved to its `TExternalFile` (`file:`-prefixed lookup,
   * Obsidian 1.14.4+); handlers receive a real TAbstractFile, so items that
   * act through the vault API work unchanged. A neutral source string keeps
   * most core-explorer entries out — 新建 / 重命名 / 删除 already exist above
   * via the SiYuan-parity block — but handlers otherwise append freely
   * (Obsidian sorts the menu by section at show time, so placement is the
   * menu's business, not ours). One broken handler must not take the whole
   * menu down, hence the try/catch. Returns whether the forward actually
   * happened, so callers can skip items the handlers already provide —
   * 「复制绝对路径」 in particular is added by the open-with group.
   */
  /**
   * 库内节点接入 Obsidian 原生文件列表菜单（2026-11-24 用户需求）。
   *
   * `file-menu` 事件带的是**核心插件与其它插件**贡献的项（书签、笔记合并、移动
   * 文件、Git、标签、文件属性、加密、保存历史、终端、外部编辑器……）——与在文件
   * 列表里右键看到的一致。文件列表自身的 打开/重命名/删除 不在事件里（那是资源
   * 管理器视图直接加的），本菜单已有同款自有入口，不重复造。
   *
   * 源串用 `'file-explorer'`（文件列表同款）；库外分支用中性串正是为了**屏蔽**
   * 这类核心项——两边语义不同，别把源串抄错。
   *
   * 返回是否真的转发成功：mount 路径在库里找不到（还没进索引、或挂载了已删除的
   * 目录）时返回 false，菜单保持自有项。
   */
  private addVaultNativeFileMenuItems(menu: Menu, vaultPath: string): boolean {
    if (this.plugin.settings.nativeFileMenu === false) return false;
    // 库根挂载的 path 是空串（合成态 = 整个库）：没有对应实体，直接放弃。
    if (!vaultPath) return false;
    let af: TAbstractFile | null = null;
    try {
      af = this.app.vault.getAbstractFileByPath(vaultPath);
    } catch {
      return false;
    }
    if (!af) return false;
    menu.addSeparator();
    try {
      this.app.workspace.trigger('file-menu', menu, af, 'file-explorer');
    } catch (e) {
      console.error('[virtual-tree] file-menu handler failed for', vaultPath, e);
      return false;
    }
    // 转发进来的项与本菜单既有项可能同名（文件属性 / 添加标签… 由 file-props
    // 自己往原生菜单里加，本菜单也各有一份）——保留**先出现的**（我们自己的），
    // 顺带清掉多个插件重复注册的同名项。
    this.dedupeMenuTitlesKeepFirst(menu);
    return true;
  }

  /**
   * 同名菜单项只留第一个（标题为空的分隔符原样保留，它们承担分组）。
   *
   * 比较用**归一化标题**：去掉尾部的省略号——本菜单的「文件属性…」与
   * file-props 往原生菜单里加的「文件属性」是同一件事，字面不同也得去重。
   *
   * MenuItem 没有 `.title` 字段（setTitle 只写 titleEl），故读 textContent；
   * `items` 未文档化，按运行时形状取值——同 addFileMenuEventItems 的先例。
   */
  private dedupeMenuTitlesKeepFirst(menu: Menu): void {
    const items = (menu as unknown as {
      items: Array<{ titleEl?: { textContent?: string | null }; title?: unknown } | null>;
    }).items;
    const seen = new Set<string>();
    for (let i = 0; i < items.length; ) {
      const it = items[i];
      const raw = (it?.titleEl?.textContent ?? (typeof it?.title === 'string' ? it.title : '') ?? '').trim();
      if (!raw) {
        i++;
        continue;
      }
      const key = raw.replace(/(…|\.\.\.)\s*$/, '').trim() || raw;
      if (seen.has(key)) {
        items.splice(i, 1);
        continue;
      }
      seen.add(key);
      i++;
    }
  }

  private addFileMenuEventItems(menu: Menu, abs: string, isDir: boolean): boolean {
    if (!this.plugin.canOpenNativeExternal()) return false;
    // First hop: the TExternalFile lookup only resolves FILES, so folder rows
    // get af == null here — the adapter hops below still run for them.
    const af = this.app.vault.getAbstractFileByPath(`file:${abs.replace(/\\/g, '/')}`);
    if (af) {
      menu.addSeparator();
      try {
        this.app.workspace.trigger('file-menu', menu, af, 'logseq-mount-panel');
      } catch (e) {
        console.error('file-menu handler failed for', abs, e);
        return false;
      }
    }
    // Second hop: handlers that gate on `file instanceof TFile` / `TFolder`
    // (Shell Commands among them) skip TExternalFile entirely, so re-fire the
    // event with a matching T-shaped adapter. The adapter path is a
    // vault-root-escaping `../` chain, NOT the absolute path: plugins like
    // Shell Commands build variable values as
    // `getVaultAbsolutePath() + '/' + file.path`, so an absolute path would
    // produce `<vault>/E:/...` garbage while the `../` chain resolves to the
    // real external file (absolute mode via the OS, relative mode via the
    // vault-dir cwd that Shell Commands spawns with).
    // Handlers re-fire on both hops; the title dedupe below keeps LAST wins
    // so the adapter-path item (correct variables) survives, not the hop-1
    // TExternalFile one (`file:`-prefixed path, garbage for variables).
    try {
      const adapter = isDir ? makeExternalTFolderAdapter(abs, this.app.vault) : makeExternalTFileAdapter(abs, this.app.vault);
      if (adapter) {
        this.app.workspace.trigger('file-menu', menu, adapter, isDir ? 'logseq-mount-panel-tfolder' : 'logseq-mount-panel-tfile');
      }
    } catch (e) {
      console.error('file-menu (adapter) handler failed for', abs, e);
    }
    // Some handlers re-offer entries this menu already added earlier (the
    // known case is 重命名). First occurrence wins; separators carry no title
    // and stay. `items` is undocumented — hence the cast — and the dedupe
    // splices IN PLACE, so the live array is the one being mutated.
    const items = (menu as unknown as { items: Array<{ titleEl?: { textContent?: string | null }; title?: unknown } | null> }).items;
    // Some handlers re-offer entries this menu already added earlier (each
    // forward hop re-fires the whole handler set, so most entries land twice).
    // MenuItems have NO `.title` field — setTitle only writes titleEl — hence
    // the textContent read. LAST occurrence wins: the hop-1 TExternalFile pass
    // leaves items whose captured file has a `file:`-prefixed path (Shell
    // Commands would build garbage absolute paths from it), while the hop-2
    // adapter carries the vault-escaping path that resolves correctly.
    // Separators carry no title and stay.
    const seen = new Set<string>();
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      const t = (it?.titleEl?.textContent ?? (typeof it?.title === 'string' ? it.title : '') ?? '').trim();
      if (!t) continue;
      if (seen.has(t)) items.splice(i, 1);
      else seen.add(t);
    }
    // Report whether the TExternalFile hop actually ran (folder rows have no
    // TExternalFile lookup): callers use it to decide whether to add their own
    // 复制绝对路径 fallback, so it must not count adapter-only forwards.
    return af != null;
  }

  // ------------------------------------------------------------------
  // file management on the external tree (思源文件树对齐)
  // ------------------------------------------------------------------

  /**
   * 新建文件 / 新建文件夹 / 重命名 / 删除,对齐思源文件树
   * (siyuan-editor components/file-tree.ts) 的四个入口。
   *
   * node == null 表示挂载根:只给两个新建(重命名/删除属于挂载本身,
   * 归「编辑这个挂载…/卸载」管,不在这里给)。
   */
  /**
   * 「文件属性…」菜单项（库内 / 库外 / remote 三类挂载共用）。
   *
   * 属性权威数据在索引守护进程的 file_props 表（file-props 模块），浏览/筛选
   * 走该模块的「文件属性浏览器」。路径主键按挂载类型取：库内用**库内相对
   * 路径**（与文件管理器右键、属性浏览器同一键），库外用磁盘绝对路径，remote
   * 用虚拟路径——三者都是字符串键，互不冲突。模块未启用时不显示入口。
   */
  private addFilePropsMenuItem(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    if (!node) return;
    const fp = filePropsOf(this.app);
    if (!fp) return;
    const path = isVaultMount(mount) ? vaultJoinPath(mount, node.rel) : node.abs;
    if (!path) return;
    menu.addItem((item) =>
      item
        .setTitle('文件属性…')
        .setIcon('list-plus' as never)
        .onClick(() => fp.openPropsEditor(path, !!node.isDir)),
    );
  }

  /**
   * 「标签…」子菜单（属性驱动，库内/库外/远端三类挂载共用）。
   *
   * 列表 = 已登记标签名 ∪ 该节点当前标签名（属性里出现过但还没登记的名字也要
   * 能点——refresh 未跑完时的防御）；勾选态取「tags 属性 ∪ 旧 fileTags 映射」；
   * 任何一次切换都把整行属性重写（见 writeNodeTags）。
   * 库内挂载原先没有这个子菜单，2026-11-24 补齐——三类挂载同一套交互。
   */
  private addTagSubmenu(menu: Menu, mount: ExternalMount, node: MountNode): void {
    menu.addItem((item) => {
      item.setTitle('标签…').setIcon('tag' as never);
      const sub = item.setSubmenu();
      const current = this.nodeTagNames(mount, node);
      const names: string[] = [];
      for (const td of allTags(this.plugin.settings)) {
        if (!names.includes(td.name)) names.push(td.name);
      }
      for (const n of current) if (!names.includes(n)) names.push(n);
      for (const name of names) {
        const on = current.includes(name);
        sub.addItem((si: any) => {
          si.setTitle((on ? '✓ ' : '') + name).setIcon('tag' as never).onClick(() => {
            const next = on ? current.filter((x) => x !== name) : [...current, name];
            void this.writeNodeTags(mount, node, next);
          });
        });
      }
      sub.addSeparator();
      sub.addItem((si: any) => {
        si.setTitle('添加标签…').setIcon('plus' as never).onClick(() => this.promptAddTags(mount, node));
      });
    });
  }

  /**
   * 「添加标签…」菜单项：打开 file-props 的标签弹窗（键固定 `tags`）。
   * 与「文件属性…」同一套路径主键——库内用库内相对路径，库外/远端用节点 abs，
   * 因此原生文件管理器右键加的标签与树上看到的完全是同一行数据。
   */
  private addTagMenuItem(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    if (!node) return;
    if (!filePropsOf(this.app)) return;
    menu.addItem((item) =>
      item
        .setTitle('添加标签…')
        .setIcon('tags' as never)
        .onClick(() => this.promptAddTags(mount, node)),
    );
  }

  /**
   * 聚集菜单项（库内 / 库外 / remote 三类挂载共用）：按设置「聚焦方式」只显示
   * 目标的上下文（默认）或仅目标与子树。可叠加多个目标；再次点同一目标 =
   * 取消该目标。运行态，重启清空。
   */
  private addFocusMenuItem(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    if (!node) return;
    const targets = this.plugin.focusTargets ?? (this.plugin.focusTargets = []);
    const isFocused = targets.some((t) => t.mountId === mount.id && t.rel === node.rel);
    menu.addItem((item) =>
      item
        .setTitle(isFocused ? '取消聚集此节点' : '聚集到此')
        .setIcon(isFocused ? 'focus-off' : 'focus' as never)
        .onClick(() => {
          const cur: FocusTarget = {
            mountId: mount.id,
            rel: node.rel,
            ancestors: this.nodeAncestorsMap.get(node) ?? [],
            isDir: !!node.isDir,
          };
          const hit = targets.findIndex((t) => t.mountId === cur.mountId && t.rel === cur.rel);
          if (hit >= 0) targets.splice(hit, 1);
          else targets.push(cur);
          this.render();
        }),
    );
  }

  private addTreeFileMenuItems(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    const dirNode = node?.isDir ? node : null;
    // 合并挂载的节点 abs 已经是实际来源路径；文件节点必须回到文件自己的
    // 物理父目录，不能拿 mount.path（= 第一来源根）去拼，否则第二来源的
    // 文件会在错误的位置新建。
    const newDirAbs = dirNode ? dirNode.abs : node ? dirOf(node.abs) : mount.path;
    // 新建目标:文件夹节点/挂载根进它自己;文件节点进它的上级目录。
    const canNew = node === null || node.isDir || true; // 文件也能在其上级新建,始终给
    void canNew;

    menu.addItem((item) =>
      item
        .setTitle('新建文件')
        .setIcon('file-plus' as never)
        .onClick(() => this.promptNewFile(mount, newDirAbs, dirNode?.rel ?? (node ? parentRelOf(node.rel) : ''))),
    );
    menu.addItem((item) =>
      item
        .setTitle('新建文件夹')
        .setIcon('folder-plus' as never)
        .onClick(() => this.promptNewFolder(mount, newDirAbs, dirNode?.rel ?? (node ? parentRelOf(node.rel) : ''))),
    );
    this.addFocusMenuItem(menu, mount, node);
    this.addFilePropsMenuItem(menu, mount, node);
    // 添加标签…（2026-11-24 用户需求）：标签**就是**一条属性——键固定 `tags`、
    // 值由用户填（点选已有或新输入），三类挂载通用（远端按虚拟路径存，属性表
    // 本来就是字符串主键）。树行徽标 / 标签筛选都读同一条属性。
    this.addTagMenuItem(menu, mount, node);
    // 新建笔记:文件落在一个**另外配置**的目录里(设置 → 外部挂载 → 新建笔记
    // 的位置),再挂成这里右键条目的子文档 —— 磁盘位置与树上的位置解耦,
    // 与思源「新建笔记」一致(普通"新建文件"才是就地建在挂载目录里)。
    if (node && !isRemoteMount(mount) && !isRemotePath(node.abs)) {
    // 标签… 子菜单：给文件/文件夹打/摘标签。**读写的是 `tags` 属性**（标签就是
    // 一种属性，2026-11-24）：勾选态取「属性 ∪ 旧映射」，任何一次勾选/取消都把
    // 整行属性重写并清掉旧映射——两套存储不会各说各话。
    this.addTagSubmenu(menu, mount, node);
      menu.addItem((item) =>
        item
          .setTitle('移动到…')
          .setIcon('arrow-right-left' as never)
          .onClick(() =>
            DestPickerModal.openFor(this.app, this.plugin.settings.externalMounts ?? [], {
              title: '移动到…',
              srcAbs: node.abs,
              srcName: node.name,
              srcIsDir: !!node.isDir,
              move: true,
              onDone: () => this.rescan(mount),
            }),
          ),
      );
      menu.addItem((item) =>
        item
          .setTitle('复制到…')
          .setIcon('copy' as never)
          .onClick(() =>
            DestPickerModal.openFor(this.app, this.plugin.settings.externalMounts ?? [], {
              title: '复制到…',
              srcAbs: node.abs,
              srcName: node.name,
              srcIsDir: !!node.isDir,
              move: false,
              onDone: () => this.render(),
            }),
          ),
      );
    }
    menu.addItem((item) =>
      item
        .setTitle('新建笔记…')
        .setIcon('pencil' as never)
        .onClick(() => this.promptNewNote(mount, node)),
    );
    this.addTineDocLinkMenuItem(menu, mount, node);
    this.addAttachmentFileMenuItem(menu, mount, node);
    if (node) {
      menu.addItem((item) =>
        item
          .setTitle('重命名')
          .setIcon('text-cursor-input' as never)
          .onClick(() => this.promptRename(mount, node)),
      );
      menu.addItem((item) =>
        item
          .setTitle('删除…')
          .setIcon('trash-2' as never)
          .onClick(() => this.promptDelete(mount, node)),
      );
    }
  }

  /**
   * 强制重扫后，把已展开的层逐一重读。
   *
   * scan(force) 保留了 open 集合，但 tree/loaded 清空后只重读根层——展开中
   * 的文件夹 children 全是空数组，caret 还朝下、内容却没了，看起来就像整棵
   * 被折叠（新建文件/文件夹、重命名、删除、⟳ 重扫全都中招）。按路径深度从
   * 浅到深 loadLayer：祖先层先就位，findNode 才找得到深层父节点；失效 rel
   * （目录已删/改名）由 findNode 返回 null 自然跳过，open 里的陈项无需清理。
   */
  private reloadOpenLayers(mount: ExternalMount, st: MountState): void {
    // open 里会残留「父层已折叠」的深层 rel——折叠只删自己、保留子项记忆
    // （toggleNode）。只按 open 逐层加载会先撞深层：此时父层 children 还是空的，
    // findNodes 找不到挂载点，结果被丢且 loaded 已置位 → 那层永久空白，重启
    // 才好（2026-11-27 用户实报「有时展开文件夹显示不了内容」）。这里把每个
    // open rel 的祖先链补齐去重，浅层先加载，保证每一层都有挂载点。
    const rels = new Set<string>();
    for (const rel of st.open) {
      if (!rel) continue;
      const parts = rel.split('/');
      for (let i = 1; i <= parts.length; i++) rels.add(parts.slice(0, i).join('/'));
    }
    const ordered = [...rels].sort(
      (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
    );
    for (const rel of ordered) this.loadLayer(mount, rel, st);
  }

  /** 刷新扫描缓存并重绘;openRel 非空时确保该目录处于展开态。 */
  private rescan(mount: ExternalMount, openRel = ''): void {
    const st = this.states.get(mount.id);
    if (openRel) st?.open.add(openRel);
    const fresh = this.scan(mount, true);
    this.reloadOpenLayers(mount, fresh);
    this.render();
  }

  /**
   * 新建文件/笔记成功后立刻打开并聚焦。
   *
   * 新建走的磁盘/vault API 只负责落盘，不会像 Obsidian 原生 explorer 那样
   * 自动打开；用户看到的是文件已经在树上、但标签还停在 Home（2026-12-01
   * 用户实报）。这里按挂载类型复用正常打开路由，统一落到新标签并聚焦。
   */
  private openCreatedFile(mount: ExternalMount, name: string, rel: string, abs: string): void {
    const node: MountNode = { name, rel, abs, isDir: false, children: [] };
    if (isVaultMount(mount)) {
      void this.openVaultNode(mount, node, 'tab', true).catch((err) => {
        new Notice(`打开新建文件失败：${(err as Error)?.message ?? '未知错误'}`);
      });
      return;
    }
    void this.plugin.openExternalEntry(mount, node).catch((err) => {
      new Notice(`打开新建文件失败：${(err as Error)?.message ?? '未知错误'}`);
    });
  }

  private async newFilePayload(fullName: string): Promise<Uint8Array> {
    if (!/\.(md|markdown)$/i.test(fullName)) return new Uint8Array(0);
    const text = await renderNewNoteTemplateText(this.app, {
      baseName: fullName.replace(/\.(md|markdown)$/i, ''),
      templatePath: this.plugin.settings.mountNewNoteTemplate,
    });
    return new TextEncoder().encode(text ?? '');
  }

  private promptNewFile(mount: ExternalMount, dirAbs: string, dirRel: string): void {
    // 双输入框（文件名/扩展名,用户 2026-11-20）：文件名默认 untitled,扩展名
    // 记忆上一次成功创建的值（缺省 md）;名字空 = untitled;默认名重名 →
    // untitled_0/1/2 序号防撞（显式名字重名仍报错,保留原语义）。
    const lastExt = this.plugin.settings.newFileLastExt ?? 'md';
    const rememberExt = (full: string): void => {
      const ext = full.includes('.') ? full.slice(full.lastIndexOf('.') + 1) : '';
      if (ext && ext !== this.plugin.settings.newFileLastExt) {
        this.plugin.settings.newFileLastExt = ext;
        void this.plugin.saveSettings();
      }
    };
    // remote 挂载:新建 = 直接提交一个空文件到远端(git = Contents/批量提交,
    // bdpan = 上传;官方 API 不支持 0 字节文件时会给出可读错误)。合并挂载里
    // 来自百度的目录，dirAbs 已是 bdpan:// 虚拟目录，直接拿它当基底。
    if (isRemoteMount(mount) || isRemotePath(dirAbs)) {
      new NewFileModal(
        this.app,
        { defaultExt: lastExt, validateName: validateEntryName },
        (fullName) => {
          const dir = isRemotePath(dirAbs)
            ? dirAbs
            : dirRel
              ? remoteChildVPath(mount.path, dirRel)
              : mount.path;
          const target = remoteChildVPath(dir, fullName);
          void (async () => {
            const payload = await this.newFilePayload(fullName);
            const push = isGitRepoPath(target)
              ? gitUploadFile(target, payload)
              : isOneDrivePath(target)
                ? odUploadFile(target, payload)
                : bdUploadFile(target, payload);
            await push;
            new Notice(`已提交 ${fullName}`);
            rememberExt(fullName);
            this.rescan(mount, dirRel);
            this.openCreatedFile(mount, fullName, dirRel ? `${dirRel}/${fullName}` : fullName, target);
          })().catch(
            (err) => new Notice(`创建失败:${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    // 库内挂载：走 vault.create（动索引；磁盘上的库根路径与 vault 相同，
    // 但直接写盘不会进索引，面板会看到一个幽灵文件）。dirAbs 在此不用，
    // 新建目标由 mount.path + dirRel 决定。
    if (isVaultMount(mount)) {
      new NewFileModal(
        this.app,
        { defaultExt: lastExt, validateName: validateEntryName },
        (fullName) => {
          const dir = vaultJoinPath(mount, dirRel);
          // 默认名重名 → untitled_0/1/2 序号防撞（需求 2026-11-20）;
          // 显式名字重名仍报错（保留原语义,避免静默换名）。
          const target =
            fullName === 'untitled'
              ? withSequence(`${dir}/${fullName}`, (c) => !!this.app.vault.getAbstractFileByPath(c))
              : `${dir}/${fullName}`;
          if (this.app.vault.getAbstractFileByPath(target)) {
            new Notice(`已存在同名条目：${target.slice(target.lastIndexOf('/') + 1)}`);
            return;
          }
          void (async () => {
            const file = await this.app.vault.create(target, '');
            if (/\.(md|markdown)$/i.test(fullName)) {
              await applyNewNoteTemplate(
                this.app,
                file,
                this.plugin.settings.mountNewNoteTemplate,
              );
            }
            new Notice(`已创建 ${target.slice(target.lastIndexOf('/') + 1)}`);
            rememberExt(fullName);
            this.rescan(mount, dirRel);
            this.openCreatedFile(mount, fullName, dirRel ? `${dirRel}/${fullName}` : fullName, target);
          })().catch(
            (err) => new Notice(`创建失败：${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    new NewFileModal(
      this.app,
      { defaultExt: lastExt, validateName: validateEntryName },
      (fullName) => {
        const abs0 = joinAbs(dirAbs, fullName);
        // 默认名重名 → 序号防撞;显式名字保留原语义（创建失败报错）
        const target =
          fullName === 'untitled'
            ? withSequence(abs0, (c) => exists(c))
            : abs0;
        void (async () => {
          if (/\.(md|markdown)$/i.test(fullName)) {
            const created = await this.createNewNoteFile(
              target,
              fullName,
              this.plugin.settings.mountNewNoteTemplate,
            );
            if (!created.ok) {
              new Notice(`创建失败：${created.error ?? '未知错误'}`);
              return;
            }
          } else {
            const r = createEmptyFile(target);
            if (!r.ok) {
              new Notice(`创建失败：${r.error ?? '未知错误'}`);
              return;
            }
          }
          new Notice(`已创建 ${target.slice(target.lastIndexOf('/') + 1)}`);
          rememberExt(fullName);
          this.rescan(mount, dirRel);
          this.openCreatedFile(mount, fullName, dirRel ? `${dirRel}/${fullName}` : fullName, target);
        })().catch(
          (err) => new Notice(`创建失败：${(err as Error)?.message ?? '未知错误'}`),
        );
      },
    ).open();
  }

  /**
   * 右键「复制数据结构」（用户 2026-11-20）：行对应的 JSON（含真实文件的
   * 绝对路径），供外部工具/脚本消费。
   *
   * 文件夹行递归收集**挂载树里已加载**的文件（懒加载层没拉的 depth 不进
   * file_list——诚实反映当前可见数据）；文件行单条。属性名按通用约定：
   * folder_absolute_path / file_absolute_path / file_list。
   */
  private buildEntryDataStructure(mount: ExternalMount, node: MountNode): Record<string, unknown> {
    const st = this.states.get(mount.id);
    const collectFiles = (rel: string): Array<Record<string, unknown>> => {
      const found = st ? this.findNode(st.tree, rel) : null;
      const out: Array<Record<string, unknown>> = [];
      const walk = (children: MountNode[]): void => {
        for (const c of children) {
          if (c.isDir) walk(c.children);
          else
            out.push({
              file_absolute_path: c.abs,
              name: c.name,
              size: c.size ?? null,
            });
        }
      };
      if (found) walk(found.children);
      return out;
    };
    if (node.isDir) {
      return {
        type: 'folder',
        name: node.name,
        folder_absolute_path: node.abs,
        ...(node.mergeRoots?.length ? { folder_absolute_paths: node.mergeRoots } : {}),
        file_list: collectFiles(node.rel),
      };
    }
    return {
      type: 'file',
      name: node.name,
      file_absolute_path: node.abs,
      size: node.size ?? null,
    };
  }

  /** 挂载头（mount=null）的数据结构：挂载根 + 全部已加载文件。 */
  private buildMountDataStructure(mount: ExternalMount): Record<string, unknown> {
    const st = this.states.get(mount.id);
    const files: Array<Record<string, unknown>> = [];
    const walk = (children: MountNode[]): void => {
      for (const c of children) {
        if (c.isDir) walk(c.children);
        else
          files.push({
            file_absolute_path: c.abs,
            name: c.name,
            size: c.size ?? null,
          });
      }
    };
    walk(st?.tree ?? []);
    return {
      type: 'mount',
      name: mountDisplayName(mount),
      folder_absolute_path: mount.path,
      ...(isMergedMount(mount) ? { folder_absolute_paths: mergedSourcePaths(mount) } : {}),
      file_list: files,
    };
  }

  private promptNewFolder(mount: ExternalMount, dirAbs: string, dirRel: string): void {
    // remote 挂载:git 提交 .gitkeep 占位(git 不存空目录);bdpan 走 mkdir。
    // merged 里的百度目录同样按 dirAbs 的虚拟路径提交。
    if (isRemoteMount(mount) || isRemotePath(dirAbs)) {
      new NamePromptModal(
        this.app,
        { title: '新建文件夹', placeholder: 'new-folder', validate: validateEntryName },
        (name) => {
          if (!name) return;
          const dir = isRemotePath(dirAbs)
            ? dirAbs
            : dirRel
              ? remoteChildVPath(mount.path, dirRel)
              : mount.path;
          const target = remoteChildVPath(dir, name);
          const push = isGitRepoPath(target)
            ? gitCreateDir(target)
            : isOneDrivePath(target)
              ? odCreateDir(target)
              : bdCreateDir(target);
          void push.then(
            () => {
              new Notice(`已提交 ${name}`);
              this.rescan(mount, dirRel);
            },
            (err) => new Notice(`创建失败:${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    if (isVaultMount(mount)) {
      new NamePromptModal(
        this.app,
        { title: '新建文件夹', placeholder: 'new-folder', validate: validateEntryName },
        (name) => {
          if (!name) return;
          const dir = vaultJoinPath(mount, dirRel);
          const target = `${dir}/${name}`;
          if (this.app.vault.getAbstractFileByPath(target)) {
            new Notice(`已存在同名条目：${name}`);
            return;
          }
          void this.app.vault.createFolder(target).then(
            () => {
              new Notice(`已创建 ${name}`);
              this.rescan(mount, dirRel);
            },
            (err) => new Notice(`创建失败：${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    new NamePromptModal(
      this.app,
      { title: '新建文件夹', placeholder: 'new-folder', validate: validateEntryName },
      (name) => {
        if (!name) return;
        const r = ensureDirX(joinAbs(dirAbs, name));
        if (!r.ok) {
          new Notice(`创建失败：${r.error ?? '未知错误'}`);
          return;
        }
        new Notice(`已创建 ${name}`);
        this.rescan(mount, dirRel);
      },
    ).open();
  }

  /** Write an external note after rendering its template in a vault staging file. */
  private async writeExternalNoteFile(
    abs: string,
    fileName: string,
    templatePath: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const text = await renderNewNoteTemplateText(this.app, {
      baseName: fileName.replace(/\.(md|markdown)$/i, ''),
      templatePath,
    });
    const r = createEmptyFile(abs);
    if (!r.ok) return { ok: false, error: r.error };
    if (text !== null) {
      try {
        writeExternalText(abs, text);
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return { ok: true };
  }

  /**
   * Create the note before it is mounted.  Paths inside the vault go through
   * `vault.create`, so the template can be applied to a real `TFile` before
   * the first open. Paths outside the vault have no `TFile`; the template is
   * rendered in a short-lived vault staging note and then written to disk.
   */
  private async createNewNoteFile(
    abs: string,
    fileName: string,
    templatePath: string,
  ): Promise<{ ok: boolean; file?: TFile; error?: string }> {
    const base = this.plugin.vaultBasePath().replace(/\\/g, '/').replace(/\/+$/, '');
    const normalized = abs.replace(/\\/g, '/');
    if (!base) return this.writeExternalNoteFile(abs, fileName, templatePath);
    const prefix = `${base.toLowerCase()}/`;
    if (!normalized.toLowerCase().startsWith(prefix)) {
      return this.writeExternalNoteFile(abs, fileName, templatePath);
    }
    const rel = vaultRelPath(normalized.slice(base.length + 1));
    try {
      const file = await this.app.vault.create(rel, '');
      await applyNewNoteTemplate(this.app, file, templatePath);
      return { ok: true, file };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * 虚拟文档树右键「新建 Tine 文档链接…」入口（参考 siyuan-virtual-tree 的
   * 「新建思源文档链接…」）：
   *   - 新建文档：在设置好的「新建笔记的位置」建一篇套用新建笔记模板的
   *     Markdown，并确保 `editor: tine`；
   *   - 选择已有文档：搜索并选中一篇库内 Markdown；
   *   - 两种模式都在右键所在目录写一个 `.tinelink` 指向目标文档。
   * 库内/本地库外/远端挂载共用同一入口；远端无法同步查重名，交给远端 API。
   */
  private addTineDocLinkMenuItem(menu: Menu, mount: ExternalMount, node: MountNode | null): void {
    menu.addItem((item) =>
      item
        .setTitle('新建 Tine 文档链接…')
        .setIcon('link' as never)
        .onClick(() => this.promptTineDocLink(mount, node)),
    );
  }

  private tineVaultRelForAbs(basePath: string, abs: string): string | null {
    if (!basePath) return null;
    const base = basePath.replace(/\\/g, '/').replace(/\/+$/, '');
    const a = String(abs ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
    const lower = a.toLowerCase();
    const lowerBase = base.toLowerCase();
    if (lower === lowerBase) return '';
    if (!lower.startsWith(`${lowerBase}/`)) return null;
    return a.slice(base.length + 1);
  }

  private promptTineDocLink(mount: ExternalMount, node: MountNode | null): void {
    if (!this.hostModule('tine-outline-editor')) {
      new Notice('需要先启用 Tine 编辑器模块，才能创建 Tine 文档链接。');
      return;
    }
    const basePath = this.plugin.vaultBasePath().replace(/\\/g, '/').replace(/\/+$/, '');
    const dirRel = node?.isDir ? node.rel : node ? parentRelOf(node.rel) : '';
    const dirAbs = node?.isDir ? node.abs : node ? dirOf(node.abs) : mount.path;
    const remote = isRemoteMount(mount) || isRemotePath(dirAbs);
    const dirVPath = remote
      ? isRemotePath(dirAbs)
        ? dirAbs
        : dirRel
          ? remoteChildVPath(mount.path, dirRel)
          : mount.path
      : '';
    const vaultDirRel = isVaultMount(mount)
      ? vaultJoinPath(mount, dirRel)
      : remote
        ? null
        : this.tineVaultRelForAbs(basePath, dirAbs);
    const localDirAbs = remote
      ? ''
      : vaultDirRel !== null
        ? vaultDirRel
          ? `${basePath}/${vaultDirRel}`
          : basePath
        : String(dirAbs ?? '').replace(/\\/g, '/');

    const rawNoteDir = (this.plugin.settings.mountNewNotePath?.trim() || basePath)
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');
    let noteDirRel: string | null = null;
    if (basePath) {
      if (rawNoteDir.toLowerCase() === basePath.toLowerCase()) noteDirRel = '';
      else if (rawNoteDir.toLowerCase().startsWith(`${basePath.toLowerCase()}/`)) {
        noteDirRel = rawNoteDir.slice(basePath.length + 1);
      }
    }
    const createLocationLabel = noteDirRel === null ? rawNoteDir : noteDirRel || '/';

    const ctx = {
      basePath,
      dirRel,
      dirVPath,
      vaultDirRel,
      localDirAbs,
      remote,
      noteDirRel,
    };
    const isLinkTaken = (fileName: string): boolean => {
      if (ctx.remote) return false;
      return exists(joinAbs(ctx.localDirAbs, fileName));
    };

    new TineDocLinkModal(this.app, {
      createLocationLabel,
      previewLinkName: (title) => nextTineLinkFileName(title, isLinkTaken),
      onChoose: (choice: TineDocLinkChoice) => {
        void this.createTineDocLink(mount, ctx, choice).catch((err) => {
          new Notice(`创建 Tine 文档链接失败：${(err as Error)?.message ?? '未知错误'}`, 8000);
        });
      },
    }).open();
  }

  private async createTineDocLink(
    mount: ExternalMount,
    ctx: {
      basePath: string;
      dirRel: string;
      dirVPath: string;
      vaultDirRel: string | null;
      localDirAbs: string;
      remote: boolean;
      noteDirRel: string | null;
    },
    choice: TineDocLinkChoice,
  ): Promise<void> {
    let file: TFile | null = null;
    let title = '';
    if (choice.kind === 'new') {
      if (ctx.noteDirRel === null) {
        new Notice('新建笔记的位置不在库内，Tine 文档链接只能指向库内笔记。请在 设置 → 外部挂载 → 新建笔记的位置 里改到库内。', 8000);
        return;
      }
      const baseName = sanitizeTineDocName(choice.name);
      const noteDirAbs = ctx.noteDirRel ? `${ctx.basePath}/${ctx.noteDirRel}` : ctx.basePath;
      let fileName = `${baseName}.md`;
      let seq = 2;
      while (exists(joinAbs(noteDirAbs, fileName)) && seq <= 1000) {
        fileName = `${baseName} (${seq++}).md`;
      }
      const abs = joinAbs(noteDirAbs, fileName);
      const created = await this.createNewNoteFile(
        abs,
        fileName,
        this.plugin.settings.mountNewNoteTemplate,
      );
      if (!created.ok || !created.file) {
        new Notice(`创建 Tine 文档失败：${created.error ?? '未知错误'}`, 8000);
        return;
      }
      file = created.file;
      title = choice.name.trim();
    } else {
      const current = this.app.vault.getAbstractFileByPath(choice.file.path);
      file = current instanceof TFile ? current : choice.file;
      title = choice.title || file.basename;
    }
    if (!file) return;

    const isTaken = (name: string): boolean => {
      if (ctx.remote) return false;
      return exists(joinAbs(ctx.localDirAbs, name));
    };
    const linkFileName = nextTineLinkFileName(title, isTaken);
    const content = buildBlockLinkContent({ page: file.path, title });
    let linkLocator = '';
    try {
      if (ctx.remote) {
        const target = remoteChildVPath(ctx.dirVPath, linkFileName);
        const payload = new TextEncoder().encode(content);
        if (isGitRepoPath(target)) await gitUploadFile(target, payload);
        else if (isOneDrivePath(target)) await odUploadFile(target, payload);
        else await bdUploadFile(target, payload);
        linkLocator = target;
      } else if (ctx.vaultDirRel !== null) {
        const rel = ctx.vaultDirRel ? `${ctx.vaultDirRel}/${linkFileName}` : linkFileName;
        await this.app.vault.create(rel, content);
        linkLocator = `${ctx.basePath}/${rel}`;
      } else {
        const abs = joinAbs(ctx.localDirAbs, linkFileName);
        const r = createEmptyFile(abs);
        if (!r.ok) throw new Error(r.error ?? '创建链接文件失败');
        writeExternalText(abs, content);
        linkLocator = abs.replace(/\\/g, '/');
      }
    } catch (err) {
      const where =
        choice.kind === 'new'
          ? `Tine 文档已创建（${file.path}）`
          : `目标 Tine 文档：${title}`;
      new Notice(
        `${where}，但链接文件写入失败：${(err as Error)?.message ?? '未知错误'}`,
        8000,
      );
      return;
    }

    try {
      if (ctx.remote) await markBlockLinkPageEditor(this.app, file.path);
      else await recordBlockLinkAt(this.app, file.path, linkLocator);
    } catch {
      // 登记链接位置失败不影响 .tinelink 文件本身，打开时仍可登记。
    }
    this.rescan(mount, ctx.dirRel);
    const verb = choice.kind === 'existing' ? '已链接' : '已创建';
    new Notice(`${verb} Tine 文档「${title}」并生成 ${linkFileName}`, 4000);
    this.openVaultFileInTine(file);
  }

  /** 在 Tine 编辑器里打开库内目标文档（链接创建/选中文档后直接打开）。 */
  private openVaultFileInTine(file: TFile): void {
    if (this.plugin.focusIfOpen(file)) return;
    const leaf = this.app.workspace.getLeaf(false);
    const tine = this.hostModule('tine-outline-editor') as
      | { openFileIn?: (leaf: WorkspaceLeaf, file: TFile) => Promise<void> }
      | undefined;
    void (async () => {
      try {
        if (typeof tine?.openFileIn === 'function') {
          await tine.openFileIn(leaf, file);
        } else if (!(await openInTineIfRouted(this.app, leaf, file))) {
          await leaf.openFile(file);
        }
        this.app.workspace.setActiveLeaf(leaf, { focus: true });
      } catch (err) {
        new Notice(`打开 Tine 文档失败：${(err as Error)?.message ?? '未知错误'}`, 8000);
      }
    })();
  }

  /**
   * 新建笔记：文件建在「新建笔记的位置」那个目录下，再挂成当前条目的子文档。
   *
   * 为什么不是就地新建（那是「新建文件」的活）：笔记要归一个固定的笔记目录
   * 管（备份/同步/全库搜索都指着它），而它在树上出现的位置由右键那一刻决定
   * —— 两边是独立的，所以一边是 path，一边是 attachTo。
   *
   * `attachTo` 写 `hostId/子路径`：文件夹节点挂进它里面，文件节点挂在它下面
   * （挂载项内部的任意节点都能再挂载），挂载头则挂到挂载根。
   */
  private promptNewNote(mount: ExternalMount, node: MountNode | null): void {
    const attachTo = node ? `${mount.id}/${node.rel}` : mount.id;
    new NamePromptModal(
      this.app,
      { title: '新建笔记', placeholder: 'untitled', validate: validateEntryName },
      (name) => {
        if (!name) return;
        const fileName = /\.(md|markdown)$/i.test(name) ? name : `${name}.md`;
        const dir = this.plugin.settings.mountNewNotePath?.trim() || this.plugin.vaultBasePath();
        if (!dir) {
          new Notice('没有可写入的笔记目录：请在设置 → 外部挂载 → 新建笔记的位置 里指定。');
          return;
        }
        const abs = joinAbs(dir, fileName);
        if (exists(abs)) {
          new Notice(`已存在同名笔记：${fileName}`);
          return;
        }
        void (async () => {
          const created = await this.createNewNoteFile(
            abs,
            fileName,
            this.plugin.settings.mountNewNoteTemplate,
          );
          if (!created.ok) {
            new Notice(`创建失败：${created.error ?? '未知错误'}`);
            return;
          }
          return this.plugin.addMount({
            path: abs,
            label: name.replace(/\.(md|markdown)$/i, ''),
            include: '',
            exclude: '',
            refreshSeconds: 0,
            pinned: false,
            attachTo,
          });
        })().then((m) => {
          if (!m) return;
          // 挂上去之后把宿主那一层展开，否则新笔记藏在折叠的父节点里。
          this.states.get(mount.id)?.open.add(node?.rel ?? '');
          this.render();
          new Notice(`已新建笔记「${mountDisplayName(m)}」`);
          this.openCreatedFile(m, fileName, '', abs);
        }, (error) => {
          new Notice(`新建笔记失败：${(error as Error)?.message ?? '未知错误'}`);
        });
      },
    ).open();
  }

  private promptRename(mount: ExternalMount, node: MountNode): void {
    // remote 挂载:同目录改名直接提交远端(git = 一次 Rename commit;bdpan =
    // filemanager rename,不支持跨目录)。合并挂载里的百度节点按 node.abs
    // 反推父目录，不能用 merged 的 mount.path（它指向第一个来源）。
    if (isRemoteMount(mount) || isRemotePath(node.abs)) {
      new NamePromptModal(
        this.app,
        { title: '重命名', initial: node.name, validate: validateEntryName },
        (name) => {
          if (!name || name === node.name) return;
          const parent = parentRelOf(node.rel);
          const sourcePath = isRemotePath(node.abs) ? node.abs : mount.path;
          const targetBase = isRemotePath(node.abs)
            ? remoteParentVPath(node.abs)
            : parent
              ? remoteChildVPath(mount.path, parent)
              : mount.path;
          const target = remoteChildVPath(targetBase, name);
          const push = isGitRepoPath(sourcePath)
            ? gitRename(node.abs, target)
            : isOneDrivePath(sourcePath)
              ? odRename(node.abs, target)
              : bdRename(node.abs, target);
          void push.then(
            () => {
              new Notice(`已重命名为 ${name}`);
              this.rescan(mount, parent);
            },
            (err) => new Notice(`重命名失败:${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    // 库内挂载：fileManager.renameFile 会同步更新全库引用与反链，
    // 直接磁盘改名做不到这一点。
    if (isVaultMount(mount)) {
      const vaultPath = vaultJoinPath(mount, node.rel);
      const af = this.app.vault.getAbstractFileByPath(vaultPath);
      if (!af) {
        new Notice('文件不存在。');
        this.rescan(mount);
        return;
      }
      new NamePromptModal(
        this.app,
        { title: '重命名', initial: node.name, validate: validateEntryName },
        (name) => {
          if (!name || name === node.name) return;
          const slash = vaultPath.lastIndexOf('/');
          const parent = slash > 0 ? vaultPath.slice(0, slash) : '';
          const target = parent ? `${parent}/${name}` : name;
          void this.app.fileManager.renameFile(af, target).then(
            () => {
              new Notice(`已重命名为 ${name}`);
              this.rescan(mount, parentRelOf(node.rel));
            },
            (err) => new Notice(`重命名失败：${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    new NamePromptModal(
      this.app,
      { title: '重命名', initial: node.name, validate: validateEntryName },
      (name) => {
        if (!name || name === node.name) return;
        const r = renameEntry(node.abs, name);
        if (!r.ok) {
          new Notice(`重命名失败：${r.error ?? '未知错误'}`);
          return;
        }
        // 已链接节点跟着改名:链接名就是旧文件名,不拆链的话
        // isLinked 会继续「看见」旧名并误报已链接。
        // renameEntry(abs, newName) 在 abs 自己的父目录下改名,
        // 所以这里传裸名 name 而不是完整目标路径 —— 传完整路径会被
        // validateEntryName 的非法字符检查拒掉(实测踩过)。
        const base = this.plugin.vaultBasePath();
        const oldLink = base ? linkTargetFor(base, node.name, safeSegment(node.name)) : '';
        if (base && exists(oldLink)) {
          const rr = renameEntry(oldLink, name);
          if (!rr.ok) new Notice(`链接未同步改名：${rr.error ?? '未知错误'}`);
        }
        new Notice(`已重命名为 ${name}`);
        this.rescan(mount, parentRelOf(node.rel));
      },
    ).open();
  }

  private promptDelete(mount: ExternalMount, node: MountNode): void {
    const typeStr = node.isDir ? '文件夹' : '文件';
    // remote 挂载:直接提交删除到远端,没有回收站(git 可从历史恢复;bdpan 删
    // 即删)—— ConfirmModal dangerous,把后果说清楚再动手。merged 里的百度
    // 节点按 node.abs 判断来源，不能用第一个来源的 mount.path 误判成 Git。
    if (isRemoteMount(mount) || isRemotePath(node.abs)) {
      const sourcePath = isRemotePath(node.abs) ? node.abs : mount.path;
      const where = isGitRepoPath(sourcePath)
        ? `将直接提交一个删除 commit 到 ${remoteRootLabel(sourcePath)}`
        : isOneDrivePath(sourcePath)
          ? '将从 OneDrive 删除(可在 OneDrive 回收站找回)'
          : '将从百度网盘删除';
      new ConfirmModal(
        this.app,
        {
          title: `删除${typeStr}`,
          body: `确定删除${typeStr}「${node.name}」${node.isDir ? '及其全部内容' : ''}吗?${where},本地不会经过回收站。`,
          confirmText: '删除',
          dangerous: true,
        },
        (ok) => {
          if (!ok) return;
          const push = isGitRepoPath(sourcePath)
            ? gitRemove(node.abs)
            : isOneDrivePath(sourcePath)
              ? odRemove(node.abs)
              : bdRemove(node.abs);
          void push.then(
            () => {
              new Notice('已删除并提交到远端');
              this.rescan(mount, parentRelOf(node.rel));
            },
            (err) => new Notice(`删除失败:${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    // 库内挂载：回收站位置留空/等于库的 .trash 时走 fileManager.trashFile
    // （尊重用户设置的回收站形态）；配了自定义位置（通常是库外目录）时，
    // 库内删除也收编到那里，用插件自己的镜像命名（不经过 .trash 扁平命名），
    // 移走后显式让 Obsidian 重新索引（2026-11-27 用户反馈与要求）。
    if (isVaultMount(mount)) {
      const vaultPath = vaultJoinPath(mount, node.rel);
      const af = this.app.vault.getAbstractFileByPath(vaultPath);
      if (!af) {
        new Notice('文件不存在。');
        this.rescan(mount);
        return;
      }
      const base = this.plugin.vaultBasePath();
      const customTrash =
        !!base &&
        this.plugin.settings.deleteMode !== 'system' &&
        !isObsidianTrashRoot(base, this.plugin.settings.trashPath);
      new ConfirmModal(
        this.app,
        {
          title: `删除${typeStr}`,
          body: `确定删除${typeStr}「${node.name}」${node.isDir ? '及其全部内容' : ''}吗？${
            customTrash
              ? `将移入回收站（${resolveTrashRoot(base ?? '', this.plugin.settings.trashPath)}）。`
              : '将按库设置移入回收站。'
          }`,
          confirmText: '删除',
          dangerous: true,
        },
        (ok) => {
          if (!ok) return;
          if (customTrash && base) {
            void deleteVaultEntryToCustomTrash({
              vaultBase: base,
              vaultRel: af.path,
              isDir: node.isDir,
              trashPath: this.plugin.settings.trashPath,
              reconcileRemoved: (rel) => {
                // adapter.update 是 Obsidian 未公开的索引重扫入口（桌面/移动端适配器都有）；
                // 缺失时跳过，重载后 Obsidian 自行校正。
                const adapter = this.app.vault.adapter as unknown as {
                  update?: (p: string) => Promise<void>;
                };
                return adapter.update?.(rel) ?? Promise.resolve();
              },
            }).then(
              (r) => {
                new Notice(r.note ?? '已移入回收站');
                this.rescan(mount, parentRelOf(node.rel));
              },
              (err) => new Notice(`删除失败：${(err as Error)?.message ?? '未知错误'}`),
            );
            return;
          }
          void this.app.fileManager.trashFile(af).then(
            () => {
              new Notice('已移入回收站');
              this.rescan(mount, parentRelOf(node.rel));
            },
            (err) => new Notice(`删除失败：${(err as Error)?.message ?? '未知错误'}`),
          );
        },
      ).open();
      return;
    }
    new ConfirmModal(
      this.app,
      {
        title: `删除${typeStr}`,
        // 删除方式按设置分流(思源同款语义,两种模式都可恢复);说明文案如实。
        body: `确定删除${typeStr}「${node.name}」${node.isDir ? '及其全部内容' : ''}吗？将移入${
          this.plugin.settings.deleteMode === 'system' ? '系统回收站' : '回收站（可在回收站中恢复）'
        }。`,
        confirmText: '删除',
        dangerous: true,
      },
      (ok) => {
        if (!ok) return;
        // 先拆链接:硬链接删掉只是去掉目录项,但留着会指向一个不再存在的名字。
        const base = this.plugin.vaultBasePath();
        const oldLink = base ? linkTargetFor(base, node.name, safeSegment(node.name)) : '';
        if (base && exists(oldLink)) removeLink(oldLink);
        void deleteToTrash(node.abs, node.isDir, {
          mode: this.plugin.settings.deleteMode === 'system' ? 'system' : 'plugin',
          vaultBase: base,
          trashPath: this.plugin.settings.trashPath,
        })
          .then((r) => {
            new Notice(r.note ?? '已移入回收站');
            this.rescan(mount, parentRelOf(node.rel));
          })
          .catch(() => {
            // 回收站不可用(插件模式移动失败/系统拒绝):二次确认后永久删除,绝不静默。
            new ConfirmModal(
              this.app,
              {
                title: '无法移入回收站',
                body: `回收站暂不可用。要永久删除「${node.name}」吗？此操作不可恢复。`,
                confirmText: '永久删除',
                dangerous: true,
              },
              (ok2) => {
                if (!ok2) return;
                const rr = deletePermanent(node.abs, node.isDir);
                if (!rr.ok) new Notice(`删除失败：${rr.error ?? '未知错误'}`);
                else new Notice('已永久删除');
                this.rescan(mount, parentRelOf(node.rel));
              },
            ).open();
          });
      },
    ).open();
  }

  // ------------------------------------------------------------------
  // linking
  // ------------------------------------------------------------------

  /** 挂载头行的「取消链接到库内」：只在确实存在链接时出现。 */
  private addUnlinkMenuItems(menu: Menu, abs: string, name: string): void {
    if (this.plugin.settings.mountLinkEnabled === false) return;
    if (!this.plugin.linkedStateFor(abs, name) && !this.plugin.syncStateFor(abs)) return;
    menu.addItem((item) =>
      item
        .setTitle('取消链接到库内')
        .setIcon('unlink' as never)
        .onClick(() => this.plugin.unlinkToVault(abs, name)),
    );
  }

  /**
   * 「同步到库」菜单项（挂载头行与子行共用）。
   *
   * 与上面「链接到库」是两套：这套的目标目录可配置、跨盘文件降级符号链接、
   * 用 settings.syncLinks 里的记录精确定位链接；旧的固定落 Mounts/ 不变。
   * 受同一个「显示链接到库」开关管辖，关掉时两个入口一起消失。
   */
  private addSyncMenuItems(menu: Menu, abs: string, name: string, isDir: boolean): void {
    if (this.plugin.settings.mountLinkEnabled === false) return;
    const synced = this.plugin.syncStateFor(abs);
    menu.addItem((item) =>
      item
        .setTitle(synced ? '取消同步到库' : '同步到库…')
        .setIcon((synced ? 'unlink' : 'folder-symlink') as never)
        .onClick(() => void this.plugin.syncToVault(abs, name, isDir)),
    );
  }

  /**
   * Expose one node inside the vault as a real path.
   *
   * Folder → junction, file → hard link, chosen automatically because Windows
   * refuses a junction for a file and refuses symlinks without privileges. The
   * link lands in `Mounts/`, which must be a VISIBLE folder: links under a
   * dot-prefixed parent are readable through `vault.adapter` but never indexed,
   * which makes them look fine on disk and dead in the app.
   */
  private async linkNode(node: MountNode, linkName: string): Promise<void> {
    const base = this.plugin.vaultBasePath();
    if (!base) {
      new Notice('无法获取库根路径。');
      return;
    }
    const target = linkTargetFor(base, node.name, linkName);
    const r = createLink(node.abs, target);
    if (!r.ok) {
      new Notice(`链接失败：${r.error ?? '未知错误'}`);
      return;
    }
    this.render();
    new Notice(
      r.kind === 'junction'
        ? `已链接文件夹到 ${MOUNT_FOLDER}/${linkName}`
        : `已链接文件到 ${MOUNT_FOLDER}/${linkName}（硬链接：直接编辑原文件）`,
    );
    // Open it straight away so the user sees the result, not just a toast.
    // A link made just now is not in the index yet, so wait for it before
    // opening by name — otherwise this lands on the "empty" placeholder.
    const rel = linkVaultPath(linkName);
    if (await this.plugin.waitForIndex(rel)) {
      await this.plugin.app.workspace.openLinkText(rel, '', false);
    } else {
      new Notice('链接已建立，稍后即可在库中打开。');
    }
  }

  /**
   * Is this entry already linked into the vault?
   *
   * Read from the filesystem rather than kept in a Set: a link can also be
   * created by a plain click (which links before opening) or by another tool,
   * and an in-memory flag would then be stale — the menu would offer to create a
   * link that already exists.
   */
  private isLinked(node: MountNode): boolean {
    const base = this.plugin.vaultBasePath();
    if (!base) return false;
    return exists(linkTargetFor(base, node.name, safeSegment(node.name)));
  }

  private unlinkNode(node: MountNode): void {
    // 统一入口：既清「同步到库」记录，也拆旧的 Mounts/ 链接；只删库内
    // 链接，外部源文件始终不动。菜单标题也统一成「取消链接到库内」。
    this.plugin.unlinkToVault(node.abs, node.name);
    this.render();
  }

  /**
   * Unlink by absolute path, for the e2e probe to exercise the real path
   * rather than a filesystem call of its own.
   */
  unlinkByAbs(abs: string): { ok: boolean; error?: string } {
    const base = this.plugin.vaultBasePath();
    if (!base) return { ok: false, error: '无法获取库根路径' };
    const name = abs.split(/[\\/]+/).pop() ?? 'mount';
    const r = removeLink(linkTargetFor(base, name, safeSegment(name)));
    if (r.ok) this.render();
    return r;
  }
}

// Small helper kept out of the class for readability.
/** 合并挂载里远端条目的来源徽标：百度显示“网盘”，GitHub/Gitee 显示“Git”。 */
function remoteSourceBadge(node: MountNode): { text: string; title: string } {
  const root = node.sourceRoot ?? node.abs;
  if (isBaiduPath(root)) return { text: '网盘', title: root };
  if (isGitRepoPath(root)) return { text: 'Git', title: root };
  return { text: '远端', title: root };
}

/** 区块 meta 行的路径展示：库内挂载按库内习惯以 / 开头；remote 挂载显示
 *  带标签的根名（[GitHub] o/r@ref）；库外保持绝对路径。 */
function mountDisplayPath(mount: ExternalMount): string {
  if (isMergedMount(mount)) {
    return mergedSourcePaths(mount)
      .map((p) => (isRemotePath(p) ? remoteShortName(p) : p))
      .join('  ⇄  ');
  }
  if (isVaultMount(mount)) return `/${mount.path.replace(/^\/+/, '')}`;
  if (isRemoteMount(mount)) return remoteRootLabel(mount.path);
  return mount.path;
}

/** The directory containing `rel`, if the cached scan has it. */
function parentNodeOf(st: MountState, rel: string): MountNode | null {
  const idx = rel.lastIndexOf('/');
  if (idx < 0) return null;
  return findNode(st.tree, rel.slice(0, idx));
}

function findNode(nodes: MountNode[], rel: string): MountNode | null {
  for (const n of nodes) {
    if (n.rel === rel) return n;
    const hit = findNode(n.children, rel);
    if (hit) return hit;
  }
  return null;
}

/** rel 的父目录相对路径；顶层返回 ''（挂载根）。 */
function parentRelOf(rel: string): string {
  const idx = rel.lastIndexOf('/');
  return idx < 0 ? '' : rel.slice(0, idx);
}

/** 远端虚拟路径的父目录；只用于重命名子条目（不会传挂载根本身）。 */
function remoteParentVPath(vPath: string): string {
  const norm = vPath.replace(/\/+$/, '');
  const slash = norm.lastIndexOf('/');
  return slash > 0 ? norm.slice(0, slash) : norm;
}

/**
 * Build a TFile-shaped adapter for an OUTSIDE-the-vault file so that
 * `file-menu` handlers gating on `file instanceof TFile` (Shell Commands is the
 * motivating case) accept it. `Object.create(TFile.prototype)` passes the
 * instanceof test without registering anything in the vault; the `path` is the
 * absolute on-disk path, so string-based variables ({{file_path:absolute}} &
Co.) resolve to the real file. A synthetic parent TFolder backs {{folder_name}}.
 * Nothing here touches the vault API — handlers that do will misbehave, but
 * those handlers already cannot serve external files anyway.
 */
/**
 * Path used by the T-shaped adapters: a `../` chain that walks out of the
 * vault root and then down to the external target. Plugins that build
 * absolute paths as `vaultBase + '/' + file.path` (Shell Commands'
 * {{file_path:absolute}} family) end up with `E:\vault\..\Local\target`,
 * which the OS resolves to the real file; relative mode works too because
 * Shell Commands spawns shells with the vault dir as cwd. Cross-drive
 * targets cannot be expressed this way — fall back to the absolute path.
 */
function vaultEscapePath(abs: string, vault: unknown): string {
  try {
    const adapter = (vault as { adapter?: unknown }).adapter as
      | { getBasePath?: () => string }
      | undefined;
    const base = adapter?.getBasePath?.();
    if (!base) return abs;
    const a = abs.replace(/\\/g, '/').replace(/\/+$/, '');
    const b = base.replace(/\\/g, '/').replace(/\/+$/, '');
    const as = a.split('/');
    const bs = b.split('/');
    if (as[0].toLowerCase() !== bs[0].toLowerCase()) return abs; // different drive
    let i = 0;
    while (i < as.length && i < bs.length && as[i].toLowerCase() === bs[i].toLowerCase()) i++;
    const ups = bs.length - i;
    if (ups <= 0) return as.slice(i).join('/') || '/'; // inside the vault
    return '../'.repeat(ups) + as.slice(i).join('/');
  } catch (e) {
    console.error('vaultEscapePath failed for', abs, e);
    return abs;
  }
}

function makeExternalTFileAdapter(abs: string, vault: unknown): TFile | null {
  try {
    const norm = abs.replace(/\\/g, '/');
    const slash = norm.lastIndexOf('/');
    const name = slash >= 0 ? norm.slice(slash + 1) : norm;
    const dot = name.lastIndexOf('.');
    const fake = Object.create(TFile.prototype) as TFile;
    const f = fake as unknown as Record<string, unknown>;
    f.vault = vault;
    f.path = vaultEscapePath(abs, vault);
    f.name = name;
    f.basename = dot > 0 ? name.slice(0, dot) : name;
    f.extension = dot > 0 ? name.slice(dot + 1) : '';
    f.stat = { ctime: 0, mtime: 0, size: 0 };
    const parent = Object.create(TFolder.prototype) as TFolder;
    const p = parent as unknown as Record<string, unknown>;
    p.path = slash > 0 ? norm.slice(0, slash) : '/';
    p.name = slash > 0 ? (norm.slice(0, slash).split('/').pop() || '') : '/';
    p.children = [];
    f.parent = parent;
    return fake;
  } catch (e) {
    console.error('makeExternalTFileAdapter failed for', abs, e);
    return null;
  }
}

function makeExternalTFolderAdapter(abs: string, vault: unknown): TFolder | null {
  try {
    const norm = abs.replace(/\\/g, '/').replace(/\/+$/, '');
    const slash = norm.lastIndexOf('/');
    const name = slash >= 0 ? norm.slice(slash + 1) : norm;
    const fake = Object.create(TFolder.prototype) as TFolder;
    const f = fake as unknown as Record<string, unknown>;
    f.vault = vault;
    f.path = vaultEscapePath(abs, vault);
    f.name = name || '/';
    f.children = [];
    f.isRoot = () => f.path === '/';
    const parent = Object.create(TFolder.prototype) as TFolder;
    const p = parent as unknown as Record<string, unknown>;
    p.path = slash > 0 ? norm.slice(0, slash) : '/';
    p.name = slash > 0 ? (norm.slice(0, slash).split('/').pop() || '') : '/';
    p.children = [];
    p.isRoot = () => p.path === '/';
    f.parent = parent;
    return fake;
  } catch (e) {
    console.error('makeExternalTFolderAdapter failed for', abs, e);
    return null;
  }
}
