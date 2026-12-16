/**
 * 虚拟文档树 (virtual document tree) — mounts outside the vault.
 *
 * Owns: the mount panel tree, the extFs layer for out-of-vault files, the
 * image / video / office viewers, the "open with" system menu, and the
 * ROUTING of an out-of-vault file click to the right editor (openExternalEntry).
 *
 * 2026-10-27 module split: this surface used to live in the logseq module's
 * main.ts. The editors themselves stay in higher layers and register here as
 * openers (see openers.ts) — logseq owns the markdown/block-editor routes,
 * the code-editor module owns the code route. virtual-tree is the bottom layer
 * and imports neither of them; cross-module contact runs through the app's
 * plugin table (legacy alias ids), never through static imports.
 */

import { Menu, Notice, Platform, Plugin, TFile, WorkspaceLeaf, type PaneType, type TAbstractFile, type WorkspaceTabs } from 'obsidian';
import { startTitleRenameObserver } from './titleRename';
import { around } from 'monkey-around';
import { VirtualTreeSettingTab } from './settings/tab';
import { MountPanelView, VIEW_TYPE_MOUNT_PANEL } from './panels/mountPanel';
import { CloudHistoryBrowserModal } from './panels/cloudHistoryBrowserModal';
import { GitRepoBrowserView, VIEW_TYPE_GIT_REPO_BROWSER, openGitRepoBrowserFor } from './panels/gitRepoBrowser';
import { RecentOpenPanelView, VIEW_TYPE_RECENT_OPEN_PANEL } from './panels/recentOpenPanel';
import {
  NewTabView,
  VIEW_TYPE_NEW_TAB,
  installNewTabHijack,
  openNewTab,
  closeStrayEmptySidebarTabs,
} from './panels/newTab';
import { TagFilterPanelView, VIEW_TYPE_TAG_FILTER_PANEL } from './panels/tagFilterPanel';
import { MountEditorModal, MountListModal, MountPositionModal, VaultMountPickModal } from './panels/mountModals';
import { MergedMountModal } from './panels/mergedMountModal';
import { ImageView, VIEW_TYPE_IMAGE, IMAGE_EXTENSIONS, isImageFile } from './views/ImageView';
import { VideoView, VIEW_TYPE_VIDEO, VIDEO_EXTENSIONS, isVideoFile } from './views/VideoView';
import { OfficeView, VIEW_TYPE_OFFICE } from './views/OfficeView';
import { OFFICE_EXTENSIONS } from './office/types';
import { registerFreeExtensions, takeOverExtensions } from '../../../src/extensionRegistry';
import { isOfficeLockFileName } from '../../shared/officeLock';
import { pickExternalPath } from './features/systemDialog';
import { openWithSystemDefault, revealInSystemExplorer } from './features/openWith';
import {
  exists,
  joinAbs,
  linkTargetFor,
  linkVaultPath,
  readExternalText,
  safeSegment,
  sameVolume,
  scanExternal,
  scanExternalAsync,
} from './features/extFs';
import {
  compileFilter,
  extOfName,
  isMarkdownFile,
  isTextFileName,
  type MountNode,
  type ScanEntry,
  isReadOnlyEntry,
} from './features/mountFilter';
import { pickMergedEntries, type MergeLayerGroup } from './features/mergedMount';
import { applyMarkedTabIcons, autoMarkFileTabIcons, markLeafTabIcon } from './features/tabIcon';
import { parseExtVideoTarget } from './features/videoTimestamps';
import { parseExtCodeTarget } from './features/codeFileLinks';
import { ICON_THEME_CHANGED_EVENT } from './extensions/iconThemeLoader';
import { installVaultExplorer, type VaultExplorerHandle } from './vaultExplorer/install';
import {
  DEFAULT_VIRTUAL_TREE_SETTINGS,
  virtualTreeSettingsFrom,
  editorChoiceFromExternalText,
  mountDisplayName,
  mountHostOf,
  mergedSourcePaths,
  listMountTargets,
  VAULT_ROOT_MOUNT_ID,
  vaultRelPath,
  type VirtualTreeSettings,
  type EditorChoice,
  type ExternalMount,
} from './types';
import { migrateTrashPathSetting } from './features/trashStore';
import { runOpeners, type OpenerCtx } from './openers';
import {
  isVaultLink,
  linkedState,
  pickVaultFolder,
  syncMenuAction,
  syncState,
  unlinkBySource,
  unlinkVaultEntry,
} from './features/syncToVault';
import { isMergedMount, isRemoteMount } from './types';
import { isRemotePath } from './features/remotePath';
import { invalidateVaultParentPlans } from './features/vaultFs';
import type { RecentOpenEntry } from './types';
import {
  isWeblinkPath,
  weblinkUrlOf,
  isBmarksPath,
  bmarksUrlOf,
  openExternalUrl,
} from './features/linkMount';
import { executeActionMount } from './features/actionMount';
import { openActionMountDialog, openWeblinkMountDialog } from './panels/actionMountModal';
import { isActionPath as isActionMountPath } from './features/actionMount';
import { pushRecentOpen, filterRecentOpen, resolveMountForAbs, baseNameOf, RECENT_FILTER_ALL } from './panels/recentOpen';
import { initGitRepoApi } from './features/gitRepoApi';
import { initBaiduPanApi, initBaiduPanConfigFromSettings } from './features/baiduPanApi';
import { initOneDriveApi, initOneDriveConfigFromSettings } from './features/onedriveApi';
import { initImapMailConfig } from './features/imapMailApi';
import { ImapMailMountModal } from './panels/imapMailModal';
import { initOutlookMailApi, initOutlookMailConfigFromSettings } from './features/outlookMailApi';
import { loadPropTags } from './features/propTags';
import { addTag, emitTagsChanged, tagByName } from './features/tagStore';
import { FILE_PROPS_CHANGED_EVENT } from '../../file-props/src/main';
import { ensureRemoteWorkFile, initRemoteWorkspace, stopRemoteWorkspace } from './features/remoteWorkspace';
import { GitRepoMountModal } from './panels/gitRepoModal';
import { BaiduPanMountModal } from './panels/baiduPanModal';

/** The id this instance is re-published under in the app's plugin table. */
export const VIRTUAL_TREE_ALIAS_ID = 'obsidian-virtual-tree';

/** 2026-11-03 改名之前注册的旧别名；老库的插件表可能还留着它，查找时兜底。 */
const LEGACY_ALIAS_ID = 'obsidian-doc-tree';

/**
 * Look up the live virtual-tree module (or null when it is disabled).
 *
 * Runtime lookup on purpose: higher layers (logseq, code-editor) use this to
 * reach the routing surface and the mount settings without a static import —
 * the layering rule (virtual-tree imports nothing above it) survives because this
 * is an app-registry read, resolved at runtime.
 */
export function virtualTreeOf(app: unknown): VirtualTreePlugin | null {
  const table = (app as { plugins?: { plugins?: Record<string, unknown> } } | null | undefined)?.plugins
    ?.plugins;
  const hit = table?.[VIRTUAL_TREE_ALIAS_ID] ?? table?.[LEGACY_ALIAS_ID];
  if (hit) return hit as VirtualTreePlugin;
  // 聚合宿主不把内嵌模块注册进 app.plugins.plugins：实例放在宿主插件的
  // live: Map<id, instance> 里（virtual-tree 的 id 就是 'virtual-tree'）。
  // 实测 e2e 库里别名表只有宿主自己，只查别名会让 virtualTreeOf 恒为 null，
  // 库外标签页的 paneMenuHost 因而整个缺失。补一次 Map 查找，并用方法形状
  // 确认取到的确实是 virtual-tree 实例。
  const host = table?.['obsidian-my-obsidian'] as { live?: Map<string, unknown> } | undefined;
  const live = host?.live?.get?.('virtual-tree') as VirtualTreePlugin | undefined;
  return live && typeof live.vaultBasePath === 'function' ? live : null;
}

export default class VirtualTreePlugin extends Plugin {
  settings: VirtualTreeSettings = DEFAULT_VIRTUAL_TREE_SETTINGS;

  /**
   * 标签筛选激活的标签 id（标签筛选面板 ↔ 挂载树 flattenHost 过滤共享）。
   * 会话内运行态：命中任一激活标签的文件行保留、目录一律保留；重启清空。
   */
  activeTagFilterIds: string[] = [];

  /**
   * 「聚集」目标（会话内运行态，重启清空、不落盘）：在树行右键设置后，面板
   * 只显示目标所在兄弟组及子树。见 features/focusStore.ts。
   */
  focusTargets: import('./features/focusStore').FocusTarget[] = [];

  /**
   * 属性标签缓存（归一化路径 → 标签名）。标签就是一种属性（2026-11-24 用户
   * 定调）：权威数据是 file_props 表的 `tags` 行，树行渲染是同步的、查询是
   * 异步的——面板打开 / 标签改动后 refreshPropTags() 预取，渲染只读本缓存。
   */
  propTags = new Map<string, string[]>();
  private propTagsRefreshing: Promise<void> | null = null;

  /** Timer id for the mount panel's optional auto-refresh; 0 = not scheduled. */
  private mountRefreshTimer = 0;

  private stopTitleRenameObserver: (() => void) | null = null;

  /**
   * 虚拟文件浏览器接管句柄（viewRegistry 'file-explorer' 换构造器）。
   * null = 未接管（设置关了，或引导时注册表不可用）。
   */
  private vaultExplorer: VaultExplorerHandle | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new VirtualTreeSettingTab(this.app, this));

    // ---------- remote 挂载（github:// / gitee:// / bdpan://）----------
    // API 令牌永远实时读 settings（设置里改完立即生效）;百度配置在内存镜像
    // (bdConfig)中维护、写操作经 hooks 回写 settings(令牌轮换必须持久化)。
    initGitRepoApi({
      tokenOf: (p) => (p === 'github' ? this.settings.gitGithubToken : this.settings.gitGiteeToken),
    });
    initBaiduPanApi({
      get: () => this.settings.baiduPan,
      save: async (next) => {
        this.settings.baiduPan = next;
        await this.saveSettings();
      },
    });
    initBaiduPanConfigFromSettings();
    initOneDriveApi({
      get: () => this.settings.oneDrive,
      save: async (next) => {
        this.settings.oneDrive = next;
        await this.saveSettings();
      },
    });
    initOneDriveConfigFromSettings();
    initOutlookMailApi({
      get: () => this.settings.outlookMail,
      save: async (next) => {
        this.settings.outlookMail = next;
        await this.saveSettings();
      },
    });
    initOutlookMailConfigFromSettings();
    // IMAP 凭据:settings.imapMail(types.imapMailFrom 清洗后)进 API 内存镜像——
    // 重启后 imapListDir 等才能直接用;挂载弹窗路径之外的第二条供给线。
    if (this.settings.imapMail) initImapMailConfig(this.settings.imapMail);
    // 标签筛选共享状态(标签筛选面板 ↔ 挂载树 flattenHost 过滤)。运行态不落盘:
    // 筛选是会话内的视图状态,重启还原全部显示与思源一致。
    this.activeTagFilterIds = [];
    // 工作副本根:<库根>/<configDir>/plugins/obsidian-my-obsidian/remote-workspace。
    // 放插件目录(而非库内普通目录)的原因:缓存文件不该被 Obsidian 索引、
    // 不该进用户笔记列表;放 configDir 的原因:与插件数据同进退,清插件数据
    // 即清缓存。
    {
      const configDir = (this.app.vault as unknown as { configDir?: string }).configDir || '.obsidian';
      const base = this.vaultBasePath();
      const root = base ? joinAbs(joinAbs(base, configDir), 'plugins/obsidian-my-obsidian/remote-workspace') : '';
      initRemoteWorkspace({
        root,
        notify: (msg) => new Notice(msg),
      });
    }

    this.registerView(VIEW_TYPE_MOUNT_PANEL, (leaf) => new MountPanelView(leaf, this));
    this.registerView(VIEW_TYPE_GIT_REPO_BROWSER, (leaf) => new GitRepoBrowserView(leaf, this));
    this.registerView(VIEW_TYPE_RECENT_OPEN_PANEL, (leaf) => new RecentOpenPanelView(leaf, this));
    this.registerView(VIEW_TYPE_NEW_TAB, (leaf) => new NewTabView(leaf, this));
    this.registerView(VIEW_TYPE_TAG_FILTER_PANEL, (leaf) => new TagFilterPanelView(leaf, this));
    // 接管主区标签条「+」(设置可关)。返回注销函数交给 Plugin.register，避免
    // disable/enable 后 document 上残留旧监听，点一次开出两个新标签页。
    this.register(installNewTabHijack(this, () => this.settings.newTabReplacePlus !== false));
    this.addCommand({
      id: 'open-new-tab',
      name: '打开新标签页',
      callback: () => void this.openNewTab(),
    });

    this.registerView(VIEW_TYPE_IMAGE, (leaf) => new ImageView(leaf, this));
    this.registerView(VIEW_TYPE_OFFICE, (leaf) => new OfficeView(leaf, this));
    this.registerView(VIEW_TYPE_VIDEO, (leaf) => new VideoView(leaf, this));
    // 旧 workspace 兼容：2026-12-03 前这些视图以 logseq-* 落盘。只注册旧名
    // 恢复历史标签，新代码一律用 vt-*；视图自身 getViewType() 返回新类型，
    // 下次保存布局即迁移。迁移期结束后可整段删除。
    for (const [legacyType, factory] of [
      ["logseq-mount-panel", (leaf: WorkspaceLeaf) => new MountPanelView(leaf, this)],
      ["logseq-git-repo-browser", (leaf: WorkspaceLeaf) => new GitRepoBrowserView(leaf, this)],
      ["logseq-image", (leaf: WorkspaceLeaf) => new ImageView(leaf, this)],
      ["logseq-office", (leaf: WorkspaceLeaf) => new OfficeView(leaf, this)],
      ["logseq-video", (leaf: WorkspaceLeaf) => new VideoView(leaf, this)],
    ] as const) {
      this.registerView(legacyType, factory);
    }

    // 挂载面板是单例面板，但 workspace.json 里可能残留多个叶子（守卫存在前
    // 落盘的，主库实测左侧标签组里存了 2 个；启动布局还原不经过 activatePanel
    // 的既有叶子守卫）——每次启动原样还原，就出现多个面板。
    // 统一面板纪律（2026-11-07）：虚拟 explorer 叶子（「文件」）已含库树+全部
    // 挂载——独立「外部挂载」面板与之完全重复。执法升级（用户复现「又同时
    // 出现了」）：清理原来只在启动期跑两遍,设置开关现场开启/后续任何路径
    // 建出的独立面板永远没人收——升为 enforceUnifiedPanel()（见其注释），
    // 启动期 + 布局变化（去抖）持续执法。
    // 必须挂 onLayoutReady：onload 阶段布局尚未还原，getLeavesOfType 看不到
    // 存量叶子。另挂一遍 3s 延迟兜底：Obsidian 自动补建 explorer 叶子的时机
    // 可能晚于 layoutReady。
    const dedupeMountPanels = (): void => {
      void this.enforceUnifiedPanel();
    };
    // 布局还原后：把非虚拟的核心 explorer 叶子现场换成虚拟视图。app 启动期
    // 核心 file-explorer 叶子已用核心工厂实例化,布局还原时类型未变被原样
    // 保留——install 期的 live-swap（还原前跑,当时无叶子）扑空,必须在这里
    // 补一次有效换血,否则接管永远不上身（用户实报「文件和外部挂载面板一起
    // 出现了」的根因）。
    const unifyExplorerLeaves = async (): Promise<void> => {
      for (const leaf of this.app.workspace.getLeavesOfType("file-explorer")) {
        if (leaf.view instanceof MountPanelView) continue;
        try {
          const state =
            (leaf.view as { getState?: () => Record<string, unknown> }).getState?.() ?? {};
          await leaf.setViewState({ type: "file-explorer", state });
        } catch (e) {
          console.warn("[virtual-tree] explorer leaf swap failed", e);
        }
      }
    };
    this.app.workspace.onLayoutReady(() => {
      void unifyExplorerLeaves().then(() => dedupeMountPanels());
      window.setTimeout(() => void unifyExplorerLeaves().then(() => dedupeMountPanels()), 3000);
      // 侧栏残留的空「新标签页」是历史布局/原生「+」留下的，启动后清掉。
      closeStrayEmptySidebarTabs(this.app);
      window.setTimeout(() => closeStrayEmptySidebarTabs(this.app), 1500);
      // 属性标签（tags）：首屏后预取一次（daemon 可能比宿主晚起，面板 onOpen
      // 还会再拉一次兜底），树行徽标才有数据。
      void this.refreshPropTags();
      // 新标签页可选启动自动打开（默认关）：已有启动台叶则复用，不重复开。
      if (this.settings.newTabOpenOnStartup === true) {
        window.setTimeout(() => {
          if (!this.app.workspace.getLeavesOfType(VIEW_TYPE_NEW_TAB).length) void this.openNewTab();
        }, 600);
      }
    });
    // 文件属性（含 tags）在别处改了——属性浏览器/编辑弹窗/原生右键——树行徽标
    // 与标签筛选缓存跟着刷新（同一个 file_props 表，两处内存快照）。
    const onPropsChanged = (): void => {
      void this.refreshPropTags();
    };
    window.addEventListener(FILE_PROPS_CHANGED_EVENT, onPropsChanged);
    this.register(() => window.removeEventListener(FILE_PROPS_CHANGED_EVENT, onPropsChanged));
    // 布局变化持续执法（去抖 400ms）：独立面板被任何路径（设置开关现场
    // 开启、activatePanel 兜底、残留 workspace 还原时序）建出来都能被收掉。
    let layoutEnforceTimer = 0;
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        if (layoutEnforceTimer) window.clearTimeout(layoutEnforceTimer);
        layoutEnforceTimer = window.setTimeout(() => {
          layoutEnforceTimer = 0;
          closeStrayEmptySidebarTabs(this.app);
          if (!this.settings.vaultVirtualExplorer) return;
          void this.enforceUnifiedPanel();
        }, 400);
      }),
    );
    // 当前文档切换：树里的常驻高亮跟随。只改行类，不重绘（保滚动与展开态）。
    const onActiveFileChanged = (): void => this.refreshMountActiveHighlight();
    this.registerEvent(this.app.workspace.on("file-open", onActiveFileChanged));
    this.registerEvent(this.app.workspace.on("active-leaf-change", onActiveFileChanged));
    // 关闭标签页/拆分合并通常只发 layout-change，不一定有 file-open 或
    // active-leaf-change；布局落定后补一次高亮重算，避免文件关掉后 is-current 残留。
    let activeHighlightTimer = 0;
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        if (activeHighlightTimer) window.clearTimeout(activeHighlightTimer);
        activeHighlightTimer = window.setTimeout(() => {
          activeHighlightTimer = 0;
          this.refreshMountActiveHighlight();
        }, 80);
      }),
    );
    this.register(() => {
      if (activeHighlightTimer) window.clearTimeout(activeHighlightTimer);
    });
    // 标签页主题图标执法(2026-11-21 用户:标签页文件图标应显示 material
    // 图标):tabHeader 会被 Obsidian 重建/setIcon 重设,layout-change 后
    // 全量自动标记+重应用(幂等,400ms 去抖)。
    let tabIconTimer = 0;
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        if (tabIconTimer) window.clearTimeout(tabIconTimer);
        tabIconTimer = window.setTimeout(() => this.refreshTabIcons(), 400);
      }),
    );
    // 启动期补拍:恢复的标签页第一次应用时,社区/市场图标主题的数据可能
    // 还没就绪(getFileIconFor/getFileIconSvg 恒 null → 原生图标留下),而
    // 之后未必再有 layout-change。按主题模块自己的启动重试节奏补几拍,
    // 主题一就绪标签页即换装(幂等,已主题化的跳过)。
    for (const delay of [0, 200, 600, 1500, 3000, 6000]) {
      const t = window.setTimeout(() => this.refreshTabIcons(), delay);
      this.register(() => window.clearTimeout(t));
    }

    // 虚拟文件浏览器接管（2026-11-05）：必须在布局恢复之前注册好——社区
    // 插件先于 workspace 布局还原加载，所以侧栏叶子会直接实例化虚拟视图，
    // 原生 explorer 的「每文件一整行 DOM」（55k 文件库 ≈ 16.5 万 detached
    // 节点 + 5.8 万条目注册表，堆快照实测）一行都不会建。
    if (this.settings.vaultVirtualExplorer) {
      this.vaultExplorer = installVaultExplorer(this);
    }

    // Hand Office files to the previewer. Obsidian has no viewer for these at
    // all (it offers "open in default app" and nothing else), so taking the
    // extension costs nothing and gains an in-app read path.
    // 走 registerFreeExtensions:registerExtensions 整批原子,一个已占用扩展名
    // (核心的、别的插件的、或本插件宿主随后要注册的)就会整体抛异常打死
    // onload。跳过已占用项 + 兜底,详见 extensionRegistry.ts。
    if (this.settings.officeViewerEnabled) {
      registerFreeExtensions(this, OFFICE_EXTENSIONS, VIEW_TYPE_OFFICE, 'office viewer');
    }
    // Images are different: Obsidian already previews them, so this is opt-in.
    // svg 之类核心已占用,同样靠 registerFreeExtensions 跳过。
    if (this.settings.imageViewerTakeOver) {
      registerFreeExtensions(this, IMAGE_EXTENSIONS, VIEW_TYPE_IMAGE, 'image viewer');
    }
    // Videos: 默认接管(用户 2026-10-30 决策,videoOpenMode,设置里可切回
    // Obsidian 原生预览)。核心已占用的 mp4/webm/ogv/m4v/mov 也一并抢过来
    // ——takeOverExtensions 备份原属主,unload 时还原;这正是
    // registerFreeExtensions(先占者赢)做不到的。ts 在 VIDEO_EXTENSIONS 里
    // 是 MPEG-TS 传输流,但它同时是代码文件扩展名(TEXT_EXTENSIONS)且
    // virtual-tree 先于宿主的代码文件注册引导——不剔除会把库内 .ts 抢给播放器。
    // 播放器自身仍认 ts(库外挂载树/命令入口不受影响)。
    if (this.settings.videoOpenMode === 'player') {
      takeOverExtensions(
        this,
        VIDEO_EXTENSIONS.filter((e) => e !== 'ts'),
        VIEW_TYPE_VIDEO,
        'video player',
      );
    }

    // ---------- 视频时间戳链接路由(2026-10-30) ----------
    // `[[ext:<绝对路径>#t=83|00:01]]` 的点击(阅读视图 / Live Preview / 块编辑器
    // 的 openLink)统一汇到 Workspace.openLinkText,在这一个 patch 里拦截:
    // ext: + 视频扩展名 → 打开播放器并跳到该时刻;其余走原函数。
    // virtual-tree 先于 media-extended 引导,此 patch 在内层——mx 对它不认识的
    // ext: 目标回落 fallback 时正好落到这里。
    this.patchOpenLinkTextForExtVideos();

    // ---------- 库内挂载（kind: 'vault'）----------
    // vault 结构变化（建/删/改名）→ 去抖后强刷库内挂载的扫描缓存。库内各层
    // 读的是内存里的 vault 树，代价极低；库外磁盘扫描不受影响。去抖是必须
    // 的：Obsidian 启动索引时会对每个现存文件发一次 create 事件。
    let vaultRefreshTimer = 0;
    const refreshVaultMountsSoon = (file?: TAbstractFile): void => {
      // Office/LibreOffice lock files are created/deleted by the document
      // application while opening/closing a file. They never become tree rows
      // (applyHideRules drops them), so a full mount refresh here only makes
      // the sidebar flicker. Ignore those events when the setting is on.
      if (
        file &&
        this.settings.ignoreOfficeLocks !== false &&
        file instanceof TFile &&
        isOfficeLockFileName(file.name)
      ) {
        return;
      }
      // 面板恒有内置库根挂载（__vault_root__，mountPanel.vaultRootMount），
      // 不再按"有无显式库内挂载"设门槛——根树同样吃 vault 结构事件。
      if (vaultRefreshTimer) window.clearTimeout(vaultRefreshTimer);
      vaultRefreshTimer = window.setTimeout(() => {
        vaultRefreshTimer = 0;
        for (const leaf of this.mountPanelLeaves()) {
          (leaf.view as MountPanelView | null)?.refreshVaultMounts();
        }
      }, 300);
    };
    // 文件名点击重命名开关（2026-11-04）：关时锁 .view-header-title 不可编辑
    this.stopTitleRenameObserver = startTitleRenameObserver(
      this.app,
      () => this.settings.titleRenameEnabled !== false,
    );
    this.registerEvent(this.app.vault.on('create', refreshVaultMountsSoon));
    this.registerEvent(this.app.vault.on('delete', refreshVaultMountsSoon));
    this.registerEvent(this.app.vault.on('rename', refreshVaultMountsSoon));
    // parent 属性挂载（parentMountEnabled）：frontmatter 变了 → 计划换代 +
    // 库内挂载强刷（同一去抖）。只在功能开着时听，不给不用它的人添常驻开销；
    // 'resolved' 覆盖启动索引完成的那一刻（此前 getFirstLinkpathDest 拿不到目标）。
    this.registerEvent(
      this.app.metadataCache.on('changed', (file) => {
        if (this.settings.parentMountEnabled === false) return;
        // 换代独立于面板是否存在：面板没打开时 refreshVaultMounts 没人调，
        // 若把换代只放在那里，之后打开面板会用到旧 gen 的空计划缓存——parent
        // 改了不展示（2026-11-23 实报）。changed/resolved 直接换代，重绘仍走去抖。
        // 只关心 frontmatter 含 parent 键的变化才换代，避免正文编辑也反复作废全库计划。
        if (
          file instanceof TFile &&
          this.app.metadataCache.getFileCache(file)?.frontmatter?.['parent'] !== undefined
        ) {
          invalidateVaultParentPlans();
        }
        refreshVaultMountsSoon();
      }),
    );
    this.registerEvent(
      this.app.metadataCache.on('resolved', () => {
        if (this.settings.parentMountEnabled === false) return;
        invalidateVaultParentPlans();
        refreshVaultMountsSoon();
      }),
    );
    this.register(() => {
      if (vaultRefreshTimer) window.clearTimeout(vaultRefreshTimer);
    });

    // ---------- 文件管理器右键「挂载到虚拟文档树」（思源 mount-menu 同款） ----------
    // 子菜单 = 顶层 + 现有全部挂载节点（面包屑标签）；同一位置已挂过同一条目
    // 时打 ✓（同 kind+path+attachTo）。隐藏目录与库根本体不可挂。
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (!file || file.path === '/' || file.path.startsWith('.')) return;
        // 库内条目本身就是 mklink 链接（外部文件/文件夹链接进库）时，
        // 右键补一个「取消链接到库内」，不必回到挂载面板去找源条目。
        this.addUnlinkMenuItem(menu, file);
        const targets = listMountTargets(this.settings.externalMounts ?? []);
        if (targets.length === 0) return;
        const alreadyAt = (attachTo: string | undefined): boolean =>
          (this.settings.externalMounts ?? []).some(
            (m) => m.kind === 'vault' && m.path === file.path && (m.attachTo ?? undefined) === attachTo,
          );
        const mountTo = (attachTo?: string): void => {
          void this.addMount({
            kind: 'vault',
            path: file.path,
            label: file.name,
            include: '',
            exclude: '',
            refreshSeconds: 0,
            pinned: false,
            ...(attachTo ? { attachTo } : {}),
          }).then(() => {
            new Notice(attachTo ? `已嵌套挂载「${file.name}」` : `已挂载到虚拟文档树：${file.name}`);
          });
        };
        for (const t of targets) {
          menu.addItem((item) =>
            item
              .setTitle(`${t.label}${alreadyAt(t.attachTo) ? ' ✓' : ''}`)
              .setIcon(t.attachTo ? 'corner-down-right' : 'folder-tree')
              .onClick(() => mountTo(t.attachTo)),
          );
        }
      }),
    );

    // 图标主题就绪/切换 → 挂载面板行内图标重绘（iconForEntry 每次渲染时查询）
    // 自定义事件不走 registerDomEvent（其重载只收已知事件名），register 兜底注销。
    // 同一事件也是标签页主题图标的补齐信号：启动恢复的标签页在主题异步加载
    // 完成前跑过一次应用（getFileIconFor() 恒为 null → 原生图标留下），事件是
    // 唯一能补上的信号（2026-11-21 用户实报「标签页图标显示不对」）。
    const onIconThemeChanged = () => {
      this.refreshTabIconsSoon();
      for (const leaf of this.mountPanelLeaves()) {
        (leaf.view as MountPanelView).render();
      }
    };
    window.addEventListener(ICON_THEME_CHANGED_EVENT, onIconThemeChanged);
    this.register(() => window.removeEventListener(ICON_THEME_CHANGED_EVENT, onIconThemeChanged));

    // ---------- Commands ----------
    // A visible entry point on mobile, where a lost sidebar layout otherwise
    // leaves no way back to the virtual explorer.
    this.addRibbonIcon('folder-tree', '虚拟文档树', () => void this.activatePanel(VIEW_TYPE_MOUNT_PANEL));
    this.addCommand({
      id: 'open-mount-panel',
      name: 'Open the mount panel (folders outside the vault)',
      callback: () => void this.activatePanel(VIEW_TYPE_MOUNT_PANEL),
    });
    this.addCommand({
      id: 'open-onedrive-history',
      name: '打开 OneDrive 总历史（浏览文件版本）',
      callback: () => new CloudHistoryBrowserModal(this.app, 'onedrive:///', true).open(),
    });
    this.addCommand({
      id: 'open-git-repo-browser',
      name: '打开 Git 仓库浏览器（GitHub / Gitee 挂载）',
      callback: () => void this.openGitRepoBrowser(),
    });
    this.addCommand({
      id: 'open-recent-open-panel',
      name: 'Open the recent-open panel (最近打开)',
      callback: () => void this.activatePanel(VIEW_TYPE_RECENT_OPEN_PANEL),
    });
    this.addCommand({
      id: 'open-tag-filter-panel',
      name: 'Open the tag filter panel (标签筛选)',
      callback: () => void this.activatePanel(VIEW_TYPE_TAG_FILTER_PANEL),
    });
    this.addCommand({
      id: 'add-external-mount',
      name: 'Mount an external folder',
      callback: () => this.promptAddMount(),
    });
    this.addCommand({
      id: 'add-vault-mount',
      name: '挂载库内文件/文件夹到虚拟文档树…',
      callback: () =>
        new VaultMountPickModal(this, {
          onPick: (p) =>
            this.promptMountEntry({
              kind: 'vault',
              path: p.path,
              label: p.name,
              include: '',
              exclude: '',
              refreshSeconds: 0,
              pinned: false,
            }),
        }).open(),
    });
    this.addCommand({
      id: 'manage-external-mounts',
      name: 'Manage external mounts',
      callback: () => new MountListModal(this).open(),
    });
    this.addCommand({
      id: 'refresh-external-mounts',
      name: 'Rescan external mounts',
      callback: () => this.refreshMounts(),
    });

    // ---------- 视频时间戳 ----------
    this.addCommand({
      id: 'video-add-timestamp',
      name: '视频：在当前时间打时间戳标记',
      // 用户要求支持快捷键;默认 Mod+Shift+M,热键设置里可改。
      hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'M' }],
      checkCallback: (checking) => {
        const view = this.activeOrRecentVideoView();
        if (!view) return false;
        if (!checking) void view.addTimestampMark();
        return true;
      },
    });
    this.addCommand({
      id: 'video-open-marks-note',
      name: '视频：打开当前视频的标记笔记',
      checkCallback: (checking) => {
        const view = this.activeOrRecentVideoView();
        if (!view) return false;
        if (!checking) void view.openMarksNote();
        return true;
      },
    });

    // ---------- 库外媒体:任意磁盘路径的图片/视频,系统文件选择器 ----------
    // 不限于挂载目录:picker 直达盘上任何位置,选中即开增强查看器。
    const openExternalMedia = async (kind: 'image' | 'video'): Promise<void> => {
      const exts = kind === 'image' ? IMAGE_EXTENSIONS : VIDEO_EXTENSIONS;
      const picked = await pickExternalPath({
        kind: 'file',
        title: kind === 'image' ? '选择要打开的图片' : '选择要打开的视频',
        filters: [{ name: kind === 'image' ? '图片' : '视频', extensions: exts }],
      });
      if (!picked) return;
      if (kind === 'image' && !isImageFile(picked)) {
        new Notice('所选文件不是可显示的图片格式。');
        return;
      }
      if (kind === 'video' && !isVideoFile(picked)) {
        new Notice('所选文件不是支持的视频格式。');
        return;
      }
      await this.openExternalInView(kind === 'image' ? VIEW_TYPE_IMAGE : VIEW_TYPE_VIDEO, {
        abs: picked,
        name: picked.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? picked,
      });
    };
    this.addCommand({
      id: 'open-external-image',
      name: '打开库外图片…（任意磁盘路径）',
      callback: () => void openExternalMedia('image'),
    });
    this.addCommand({
      id: 'open-external-video',
      name: '打开库外视频…（任意磁盘路径）',
      callback: () => void openExternalMedia('video'),
    });

    // ---------- External applications ----------
    // 系统打开/资源管理器定位是**文件域**能力（virtual-tree 的 openWith 层），
    // 命令对当前活动文件生效——库内文件同样可用，所以命令留在模块内，
    // 而 logseq 的库内右键菜单直接复用这里的函数。
    this.addCommand({
      id: 'open-with-system-default',
      name: 'Open the current file with its system default app',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (checking) return true;
        void openWithSystemDefault(this.app, file);
        return true;
      },
    });
    this.addCommand({
      id: 'reveal-in-explorer',
      name: 'Reveal the current file in the system file manager',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (checking) return true;
        revealInSystemExplorer(this.app, file);
        return true;
      },
    });
  }

  onunload(): void {
    this.stopTitleRenameObserver?.();
    stopRemoteWorkspace();
    if (this.vaultExplorer) {
      void this.vaultExplorer.uninstall();
      this.vaultExplorer = null;
    }
    if (this.mountRefreshTimer) {
      window.clearInterval(this.mountRefreshTimer);
      this.mountRefreshTimer = 0;
    }
  }

  /**
   * 统一面板纪律执法（接管开启时）。三种态势：
   *  - 统一叶子在位 → 独立「外部挂载」面板全数摘除（内容完全重复）。
   *  - 统一叶子不在位但有独立面板 → 第一只**就地转正**（setViewState 换成
   *    file-explorer，注册表工厂实例化虚拟视图，侧栏位置/弹出窗口全保留），
   *    其余摘除。此前只在启动期清两遍,设置开关现场开启（用户 2026-11-07
   *    实测复现「文件和外部挂载面板又同时出现了」：e2e 库开关 None→true,
   *    applyVaultExplorerSetting 只换血 explorer、从不清场存量独立面板）
   *    或后期任何路径建出的独立面板永远没人收。
   *  - 什么都没有 → 不动（Obsidian 按需自建 explorer）。
   * 接管安装失败（vaultExplorer 为空）时不动独立面板:转正会落回核心
   * explorer 工厂,用户反而把仅剩的面板丢掉。
   * 自身幂等,收敛后重复执行是空转；detach/转正触发的 layout-change 由
   * 调用侧去抖,不会形成风暴。
   */
  enforceUnifiedPanel(): void {
    const standalone = this.app.workspace.getLeavesOfType(VIEW_TYPE_MOUNT_PANEL);
    if (standalone.length === 0) return;
    // 接管关闭：统一面板不存在,独立面板就是正主——只做遗留重复清理
    // （workspace.json 守卫存在前落盘的多只,保留第一只）。
    if (!this.settings.vaultVirtualExplorer) {
      for (const leaf of standalone.slice(1)) leaf.detach();
      return;
    }
    const unified = this.app.workspace
      .getLeavesOfType("file-explorer")
      .filter((l) => l.view instanceof MountPanelView);
    if (unified.length > 0) {
      for (const leaf of standalone) leaf.detach();
      return;
    }
    if (!this.vaultExplorer) return;
    for (const leaf of standalone.slice(1)) leaf.detach();
    void standalone[0]
      .setViewState({ type: "file-explorer" })
      .catch((err: unknown) => console.warn("[virtual-tree] standalone panel convert failed", err));
  }

  /**
   * 设置页开关实时生效：开 = 现场接管（已存在的核心叶子换成虚拟视图），
   * 关 = 还原核心构造器并把活叶子换回核心视图。
   */
  applyVaultExplorerSetting(): void {
    if (this.settings.vaultVirtualExplorer && !this.vaultExplorer) {
      this.vaultExplorer = installVaultExplorer(this);
      // 接管后把现存叶子换到新视图（原本是核心视图实例）。
      for (const leaf of this.app.workspace.getLeavesOfType('file-explorer')) {
        void leaf
          .setViewState({ type: 'file-explorer', state: (leaf.view as unknown as { getState?: () => Record<string, unknown> }).getState?.() ?? {} })
          .catch((err: unknown) => console.warn('[virtual-tree] explorer leaf swap failed', err));
      }
      // 现场开启时清场存量独立面板（用户实测复现的并存场景）。
      this.enforceUnifiedPanel();
    } else if (!this.settings.vaultVirtualExplorer && this.vaultExplorer) {
      const handle = this.vaultExplorer;
      this.vaultExplorer = null;
      void handle.uninstall();
    }
  }

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Record<string, unknown> | null;
    this.settings = virtualTreeSettingsFrom(raw);
    // 旧共享/旧按库默认回收站路径自动跟随总设置库外根：<根>/<库名>/.vt。
    const migratedTrashPath = migrateTrashPathSetting(
      this.vaultBasePath(),
      this.settings.trashPath,
      this.app.vault?.getName?.(),
    );
    if (migratedTrashPath !== null) {
      this.settings.trashPath = migratedTrashPath;
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  // ------------------------------------------------------------------
  // Operation log forwarding (runtime, no static import of logseq)
  // ------------------------------------------------------------------

  /**
   * Forward an operation record to the logseq module's operation log, where
   * the JSONL trail and the viewer modal live. Runtime lookup through the
   * plugin table: virtual-tree boots before logseq and must not import it; when
   * logseq is disabled the record is dropped (logging never breaks the caller).
   */
  logOp(op: string, file: string, status: 'ok' | 'error' | 'skip', detail = ''): void {
    try {
      const lg = (
        this.app as unknown as { plugins?: { plugins?: Record<string, unknown> } }
      ).plugins?.plugins?.['md-editor'] as
        | { logOpPublic?: (op: string, file: string, status: 'ok' | 'error' | 'skip', detail?: string) => void }
        | undefined;
      lg?.logOpPublic?.(op, file, status, detail);
    } catch {
      /* logging must never break the caller */
    }
  }

  // ------------------------------------------------------------------
  // Mount CRUD (the panel and the modals drive these)
  // ------------------------------------------------------------------

  /** The vault's own root path — where links get created. */
  vaultBasePath(): string {
    const adapter = this.app.vault.adapter as unknown as {
      basePath?: string;
      getBasePath?: () => string;
    };
    return adapter.basePath ?? adapter.getBasePath?.() ?? '';
  }

  /** externalPaneMenu 等结构化宿主的设置访问器（删除方式等按此分流）。 */
  virtualTreeSettings(): VirtualTreeSettings {
    return this.settings;
  }

  /** Open the add-mount dialog. */
  promptAddMount(): void {
    new MountEditorModal(this).open();
  }

  /**
   * 挂载来源分流菜单：库内（搜索选择器，文件/文件夹都可挑）/ 库外（路径弹窗）。
   * 工具栏「添加挂载」、面板空状态按钮与设置页共用，保证库内选择入口全链路
   * 一致——思源同款：挂载入口先分来源再进各自弹窗。
   */
  promptAddMountSplit(ev?: MouseEvent): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle('挂载库内文件/文件夹…')
        .setIcon('folder-tree' as never)
        .onClick(() =>
          new VaultMountPickModal(this, {
            onPick: (p) =>
              this.promptMountEntry({
                kind: 'vault',
                path: p.path,
                label: p.name,
                include: '',
                exclude: '',
                refreshSeconds: 0,
                pinned: false,
              }),
          }).open(),
        ),
    );
    menu.addItem((item) =>
      item
        .setTitle('挂载库外文件/文件夹…')
        .setIcon('hard-drive' as never)
        .onClick(() => this.promptAddMount()),
    );
    menu.addItem((item) =>
      item
        .setTitle('合并挂载两个文件夹…')
        .setIcon('folder-plus' as never)
        .onClick(() => new MergedMountModal(this).open()),
    );
    menu.addItem((item) =>
      item
        .setTitle('挂载 Git 仓库…')
        .setIcon('git-branch' as never)
        .onClick(() =>
          new GitRepoMountModal(this, {
            onPick: (p) =>
              this.promptMountEntry({
                kind: 'remote',
                path: p.vPath,
                label: p.label,
                include: '',
                exclude: '',
                refreshSeconds: 0,
                pinned: false,
              }),
          }).open(),
        ),
    );
    menu.addItem((item) =>
      item
        .setTitle('挂载链接/网址…')
        .setIcon('link' as never)
        .onClick(() => {
          openWeblinkMountDialog(this.app, this);
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle('挂载脚本/命令…')
        .setIcon('terminal-square' as never)
        .onClick(() => {
          openActionMountDialog(this.app, {
            onPicked: (vPath, name) =>
              this.promptMountEntry({
                kind: 'remote',
                path: vPath,
                label: name,
                include: '',
                exclude: '',
                refreshSeconds: 0,
                pinned: false,
              }),
          });
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle('挂载浏览器书签')
        .setIcon('bookmark' as never)
        .onClick(() =>
          this.promptMountEntry({
            kind: 'remote',
            path: 'bmarks://',
            label: '浏览器书签',
            include: '',
            exclude: '',
            refreshSeconds: 0,
            pinned: false,
          }),
        ),
    );
        menu.addItem((item) =>
      item
        .setTitle('挂载 IMAP 邮箱…')
        .setIcon('mail-open' as never)
        .onClick(() =>
          new ImapMailMountModal(this.app, {
            onConfig: (cfg) => {
              this.settings.imapMail = cfg;
              this.saveSettings();
              initImapMailConfig(cfg);
            },
            onPick: (p) =>
              this.promptMountEntry({
                kind: 'remote',
                path: p.vPath,
                label: p.label,
                include: '',
                exclude: '',
                refreshSeconds: 0,
                pinned: false,
              }),
          }).open(),
        ),
    );
menu.addItem((item) =>
      item
        .setTitle('挂载百度网盘…')
        .setIcon('cloud' as never)
        .onClick(() =>
          new BaiduPanMountModal(this, {
            onPick: (p) =>
              this.promptMountEntry({
                kind: 'remote',
                path: p.vPath,
                label: p.label,
                include: '',
                exclude: '',
                refreshSeconds: 0,
                pinned: false,
              }),
          }).open(),
        ),
    );
    if (ev) menu.showAtMouseEvent(ev);
    else menu.showAtPosition({ x: window.innerWidth / 2, y: 80 });
  }

  /** Edit an existing mount. */
  editMount(mount: ExternalMount): void {
    if (isMergedMount(mount)) {
      new MergedMountModal(this, mount).open();
      return;
    }
    new MountEditorModal(this, mount).open();
  }

  /**
   * Mount a tree row (folder OR file) as its own panel entry. Path and label
   * come from the row; the user only picks where in the mount list it lands.
   * With no existing mounts there is no position to choose — add directly.
   */
  promptMountEntry(draft: Omit<ExternalMount, 'id' | 'enabled'>): void {
    if ((this.settings.externalMounts ?? []).length === 0) {
      void this.addMount(draft).then((m) => new Notice(`已挂载 ${mountDisplayName(m)}`));
      return;
    }
    new MountPositionModal(this, draft).open();
  }

  /** Persist a new mount and show the panel; `atIndex` places it in the panel list. */
  async addMount(draft: Omit<ExternalMount, 'id' | 'enabled'>, atIndex?: number): Promise<ExternalMount> {
    // 库内挂载的 path 是相对路径：分隔符/首尾斜杠归一；remote 挂载的 path 是
    // 虚拟路径(仅去空白 —— 结尾的 bdpan:/// 里的斜杠是路径语义的一部分);
    // 库外照旧是绝对路径。合并挂载以 sources 为准，path 固定落到第一个来源。
    const mergedSources =
      draft.kind === 'merged'
        ? (draft.sources ?? [])
            .map((p) => p.trim().replace(/[\\/]+$/, ''))
            .filter(Boolean)
            .filter((p, i, all) => all.findIndex((x) => x.replace(/\\/g, '/').toLowerCase() === p.replace(/\\/g, '/').toLowerCase()) === i)
        : undefined;
    if (draft.kind === 'merged' && (!mergedSources || mergedSources.length < 2)) {
      throw new Error('合并挂载至少需要两个来源文件夹。');
    }
    const trimmed =
      draft.kind === 'merged'
        ? mergedSources![0]
        : draft.kind === 'vault'
          ? vaultRelPath(draft.path)
          : draft.kind === 'remote'
            ? draft.path.trim()
            : draft.path.trim().replace(/[\\/]+$/, '');
    const base = this.vaultBasePath() || 'mount';
    let id = safeSegment(draft.label.trim() || trimmed.split(/[\\/]+/).pop() || base);
    // Ids become folder names under Mounts/, so they must stay unique there.
    let n = 2;
    while (this.settings.externalMounts.some((m) => m.id === id)) id = `${safeSegment(draft.label || base)}_${n++}`;
    const mount: ExternalMount = {
      ...draft,
      path: trimmed,
      ...(mergedSources ? { sources: mergedSources } : {}),
      id,
      enabled: true,
    };
    if (atIndex === undefined || atIndex >= this.settings.externalMounts.length) {
      this.settings.externalMounts.push(mount);
    } else {
      // Clamp negatives to 0 rather than wrapping from the end: callers mean
      // "before the i-th mount", and -1 would silently hide the entry.
      this.settings.externalMounts.splice(Math.max(0, atIndex), 0, mount);
    }
    await this.saveSettings();
    this.startMountRefresh();
    this.refreshMounts();
    await this.activatePanel(VIEW_TYPE_MOUNT_PANEL);
    this.logOp('mount.add', mount.path, 'ok');
    return mount;
  }

  /** Remove a mount. Never touches the target folder.
   *  嵌套在其下的挂载提升为顶层(各自有独立真实路径,不连带删除)。 */
  async removeMount(mount: ExternalMount): Promise<void> {
    const list = this.settings.externalMounts;
    if (mount.id === VAULT_ROOT_MOUNT_ID) {
      // 库根挂载卸载 = 物化成 disabled 条目（不 splice）：卸载意图要跨会话
      // 持久，重新挂载走设置页「库根挂载」开关。
      this.materializeVaultRootMount({ enabled: false, pinned: false });
      let promoted = 0;
      for (const m of this.settings.externalMounts ?? []) {
        if (m.attachTo && mountHostOf(m.attachTo).hostId === mount.id) {
          delete m.attachTo;
          promoted++;
        }
      }
      await this.saveSettings();
      this.startMountRefresh();
      this.refreshMounts();
      this.logOp('mount.remove', mount.path, 'ok');
      new Notice(
        promoted > 0
          ? `已卸载 ${mountDisplayName(mount)}（${promoted} 个嵌套挂载已移到顶层）`
          : `已卸载 ${mountDisplayName(mount)}`,
      );
      return;
    }
    const i = list.findIndex((m) => m.id === mount.id);
    if (i < 0) return;
    list.splice(i, 1);
    let promoted = 0;
    for (const m of list) {
      // 卸一个宿主，它上面（含内部任意子节点上）的嵌套挂载一并回落顶层：
      // attachTo 现在可能是 `hostId/rel`，所以按 hostId 判。
      if (m.attachTo && mountHostOf(m.attachTo).hostId === mount.id) {
        delete m.attachTo;
        promoted++;
      }
    }
    await this.saveSettings();
    this.startMountRefresh();
    this.refreshMounts();
    this.logOp('mount.remove', mount.path, 'ok');
    new Notice(
      promoted > 0
        ? `已卸载 ${mountDisplayName(mount)}（${promoted} 个嵌套挂载已移到顶层）`
        : `已卸载 ${mountDisplayName(mount)}`,
    );
  }

  /** Move a mount so that `fromId` sits immediately before `toId`. */
  async reorderMount(fromId: string, toId: string): Promise<void> {
    const list = this.settings.externalMounts ?? [];
    // 合成态的库根挂载第一次参与排序时物化成真实条目（pinned 关掉，位置
    // 从此由数组序决定），之后与普通挂载走同一套 splice。
    if (
      (fromId === VAULT_ROOT_MOUNT_ID || toId === VAULT_ROOT_MOUNT_ID) &&
      !list.some((m) => m.id === VAULT_ROOT_MOUNT_ID)
    ) {
      this.materializeVaultRootMount({ enabled: true, pinned: false });
    }
    const from = list.findIndex((m) => m.id === fromId);
    const to = list.findIndex((m) => m.id === toId);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    await this.saveSettings();
  }

  /**
   * 把内置库根挂载物化进 externalMounts（对合成态做排序/固定/卸载前调用）。
   * 已物化则原样返回；否则按合成挂载的样子落到列表头部，可带覆盖项。
   * 物化后 pinned 默认关——排序语义从此由数组序表达。
   */
  materializeVaultRootMount(patch: Partial<ExternalMount> = {}): ExternalMount {
    const list = this.settings.externalMounts ?? [];
    const existing = list.find((m) => m.id === VAULT_ROOT_MOUNT_ID);
    if (existing) return existing;
    const entry = {
      id: VAULT_ROOT_MOUNT_ID,
      kind: 'vault' as const,
      path: '',
      label: this.app.vault.getName(),
      enabled: true,
      pinned: false,
      include: '',
      exclude: '',
      refreshSeconds: 0,
      ...patch,
    } as ExternalMount;
    list.unshift(entry);
    this.settings.externalMounts = list;
    void this.saveSettings();
    return entry;
  }

  /** 设置页「库根挂载」开关：开 = 可用（无条目则走合成态）；关 = 物化 disabled 条目。 */
  async setVaultRootMountEnabled(v: boolean): Promise<void> {
    const list = this.settings.externalMounts ?? [];
    const entry = list.find((m) => m.id === VAULT_ROOT_MOUNT_ID);
    if (v) {
      if (entry) {
        entry.enabled = true;
        await this.saveSettings();
      }
      // 无条目（合成态本来就可用）：无需落配置。
    } else {
      this.materializeVaultRootMount({ enabled: false, pinned: false });
      await this.saveSettings();
    }
    this.refreshMounts();
  }

  /** 设置页任一「工具栏自动隐藏」开关变更后，通知所有已打开的面板。 */
  applyMountToolbarAutoHide(): void {
    for (const leaf of this.mountPanelLeaves()) {
      (leaf.view as MountPanelView | null)?.applyToolbarAutoHide();
    }
    // 最近使用面板有独立开关；md-editor 与 virtual-tree 分层互不导入，
    // 这里按视图类型找叶子、按方法名调用（没有该方法就跳过）。
    for (const leaf of this.app.workspace.getLeavesOfType('md-recent-panel')) {
      (leaf.view as unknown as { applyToolbarAutoHide?: () => void })?.applyToolbarAutoHide?.();
    }
  }

  /** Re-scan every open mount panel. */
  refreshMounts(): void {
    for (const leaf of this.mountPanelLeaves()) {
      (leaf.view as MountPanelView | null)?.refreshMounts();
    }
    // 独立仓库浏览器也读远端缓存：手动重扫时一并重读（移动端不打开挂载面板
    // 也能刷新）。
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GIT_REPO_BROWSER)) {
      (leaf.view as unknown as GitRepoBrowserView | null)?.refresh?.();
    }
    // 广播「挂载已刷新」：omnisearch / unified-search 据此重索引库外文件。
    // 事件名沿用拆分前的 logseq: 前缀——两个消费方都按这个名字监听，不能改。
    this.app.workspace.trigger('logseq:external-mounts-refreshed');
    this.notifyEasySyncExternalRefresh();
  }

  /** 库外目录刷新后提示 Easy Sync 排一轮同步（Easy Sync 侧 60 秒限流）。 */
  private notifyEasySyncExternalRefresh(): void {
    try {
      const plugins = (this.app as unknown as {
        plugins?: { plugins?: Record<string, unknown> };
      }).plugins?.plugins;
      const host = plugins?.['obsidian-my-obsidian'] as
        | { moduleInstance?: (mid: string) => unknown }
        | undefined;
      const easySync = host?.moduleInstance?.('easy-sync') as
        | { notifyExternalRootChange?: () => void }
        | undefined;
      easySync?.notifyExternalRootChange?.();
    } catch {
      // 兄弟模块缺席（独立安装/精简构建）时静默跳过。
    }
  }

  /** 打开 Git 仓库浏览器（GitHub / Gitee 挂载的独立面板，移动端可用）。 */
  openGitRepoBrowser(mountId?: string): Promise<void> {
    return openGitRepoBrowserFor(this, mountId);
  }

  /** 渲染统一面板的叶子：独立挂载面板叶子 + 托管虚拟 explorer 的 file-explorer
   *  叶子。两者渲染同一份内容（库树就是内置挂载），刷新/重绘必须同时覆盖，
   *  否则「文件」页签里的挂载树会陈旧。 */
  mountPanelLeaves(): WorkspaceLeaf[] {
    const explorer = this.app.workspace.getLeavesOfType('file-explorer').filter((l) => l.view instanceof MountPanelView);
    return [...this.app.workspace.getLeavesOfType(VIEW_TYPE_MOUNT_PANEL), ...explorer];
  }

  /**
   * Poll the panel for mounts that asked for a timed refresh.
   *
   * A single shared timer rather than one per mount: the panel is the only
   * consumer, and several timers would each re-render the same view.
   */
  private startMountRefresh(): void {
    if (this.mountRefreshTimer) {
      window.clearInterval(this.mountRefreshTimer);
      this.mountRefreshTimer = 0;
    }
    const interval = (this.settings.externalMounts ?? []).reduce(
      (min, m) => (m.enabled && m.refreshSeconds > 0 ? Math.min(min, m.refreshSeconds) : min),
      Infinity,
    );
    if (!Number.isFinite(interval)) return;
    this.mountRefreshTimer = window.setInterval(() => {
      if ((this.settings.externalMounts ?? []).some((m) => m.enabled && m.refreshSeconds > 0)) {
        this.refreshMounts();
      }
    }, Math.max(5, interval) * 1000);
  }

  /**
   * 同文件已打开的叶子 → 聚焦它并返回 true（原生 explorer 语义:重复点击
   * 聚焦既有标签,不堆叠）。2026-11-07 用户报:点同一个文件会开新标签页。
   */
  focusIfOpen(file: TFile): boolean {
    // 只认**展示文件内容**的叶子（markdown + 自研文件视图）。弱匹配
    // state.file 会命中反链/出链面板——它们的 state.file 恒等于当前笔记,
    // setActiveLeaf 落在侧栏上,文件永远不开（用户实报:点击挂载的 ROOT.md
    // 毫无反应,当时 ROOT.md 恰是最近活动笔记,反链面板正指着它）。
    const fileViews: ReadonlySet<string> = new Set([
      'markdown',
      'external-block',
      'external-code',
      'external-file',
      'code-doc',
    ]);
    let target: WorkspaceLeaf | null = null;
    this.app.workspace.iterateAllLeaves((l) => {
      if (target) return;
      const vs = l.getViewState();
      if (vs.state?.file !== file.path) return;
      if (!fileViews.has(vs.type)) return;
      target = l;
    });
    if (!target) return false;
    this.app.workspace.setActiveLeaf(target, { focus: true });
    return true;
  }

  /**
   * 预取全库 `tags` 属性并重绘挂载树（标签就是一种属性）。
   *
   * 幂等 + 单飞：面板 onOpen、标签编辑完、筛选面板打开都会调，重叠调用共用
   * 同一次查询。属性里冒出的新标签名顺手登记成 TagDef——筛选面板的 chips
   * 与树行配色都查这张表，不登记就会出现「行上有 #x、筛选面板里没有 x」。
   */
  refreshPropTags(): Promise<void> {
    if (this.propTagsRefreshing) return this.propTagsRefreshing;
    this.propTagsRefreshing = (async () => {
      try {
        const map = await loadPropTags(this.app);
        this.propTags = map;
        let added = 0;
        for (const names of map.values()) {
          for (const n of names) {
            if (!tagByName(this.settings, n)) {
              addTag(this.settings, n);
              added++;
            }
          }
        }
        if (added) await this.saveSettings();
        emitTagsChanged();
        this.redrawMountPanels();
      } catch (e) {
        console.warn('[virtual-tree] refreshPropTags failed', e);
      } finally {
        this.propTagsRefreshing = null;
      }
    })();
    return this.propTagsRefreshing;
  }

  /** 重绘所有挂载树（独立面板 + 接管后的 file-explorer）。 */
  redrawMountPanels(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_MOUNT_PANEL)) {
      (leaf.view as unknown as { render?: () => void }).render?.();
    }
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view?.getViewType?.() === 'file-explorer') {
        (leaf.view as unknown as { renderMountPanel?: () => void }).renderMountPanel?.();
        (leaf.view as unknown as { render?: () => void }).render?.();
      }
    });
  }

  /** 当前文档切换：只刷新树里的常驻高亮，不重绘整棵树。 */
  refreshMountActiveHighlight(): void {
    for (const leaf of this.mountPanelLeaves()) {
      (leaf.view as MountPanelView | null)?.refreshActiveFileHighlight();
    }
  }

  /** Reveal a sidebar panel, creating its leaf on first use. */
  async activatePanel(viewType: string): Promise<void> {
    const { workspace } = this.app;
    // 统一面板设计：「打开挂载面板」优先唤起虚拟 explorer（「文件」，内含
    // 全部挂载），不再另开独立面板造成双份
    if (viewType === VIEW_TYPE_MOUNT_PANEL && this.settings.vaultVirtualExplorer) {
      const unified = workspace.getLeavesOfType("file-explorer").find((l) => l.view instanceof MountPanelView);
      if (unified) {
        workspace.revealLeaf(unified);
        return;
      }
    }
    const existing = workspace.getLeavesOfType(viewType)[0];
    if (existing) {
      workspace.revealLeaf(existing);
      return;
    }
    // The mount tree opens in the LEFT sidebar, to the LEFT of the native
    // file explorer: a tree browsing folders OUTSIDE the vault belongs next
    // to the tree that browses the vault. First open only — after that the
    // user's own arrangement wins and reveal is all that happens.
    if (viewType === VIEW_TYPE_MOUNT_PANEL) {
      const explorer = workspace.getLeavesOfType('file-explorer')[0];
      const leaf = workspace.getLeftLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: viewType, active: true });
      if (explorer && leaf.parent === explorer.parent) {
        // Same tab group as the explorer: move this tab to sit before it.
        // insertChild/removeChild are Obsidian-internal but stable, and the
        // probe measured getLeftLeaf landing in this exact container.
        const tabs = explorer.parent as unknown as {
          children: WorkspaceLeaf[];
          insertChild: (index: number, child: WorkspaceLeaf) => void;
          removeChild: (child: WorkspaceLeaf) => void;
        };
        const at = tabs.children.indexOf(explorer);
        if (at > -1) {
          tabs.removeChild(leaf);
          tabs.insertChild(at, leaf);
        }
      }
      workspace.revealLeaf(leaf);
      return;
    }
    const leaf = workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: viewType, active: true });
    workspace.revealLeaf(leaf);
  }

  // ------------------------------------------------------------------
  // External-file routing (openExternalEntry) + native route
  // ------------------------------------------------------------------

  /** Can THIS Obsidian open out-of-vault files natively? (desktop, 1.14.4+ installer) */
  canOpenNativeExternal(): boolean {
    return (Platform as unknown as { canOpenExternalFiles?: boolean }).canOpenExternalFiles === true;
  }

  /**
   * Open an external mount file with Obsidian's NATIVE editor.
   *
   * The route is the one Obsidian's own "Open file from outside the vault…"
   * uses underneath: resolve the absolute path to a `TExternalFile` (the
   * `file:`-prefixed form is what `getAbstractFileByPath` hands to the external
   * file manager — measured), then `leaf.openFile` it like any vault file. The
   * logseq module's setViewState take-over patch explicitly leaves these alone,
   * so this really lands in the native markdown editor, not in the block editor.
   */
  async openExternalInNativeEditor(node: MountNode, paneMode?: string | boolean): Promise<boolean> {
    if (!this.canOpenNativeExternal()) {
      new Notice('用原生编辑器打开库外文件需要 Obsidian 1.14.4+，并通过最新安装器安装。');
      return false;
    }
    const key = `file:${node.abs.replace(/\\/g, '/')}`;
    const af = this.app.vault.getAbstractFileByPath(key) as TFile | null;
    if (!af || typeof (af as unknown as { getRealPath?: unknown }).getRealPath !== 'function') {
      new Notice('无法打开：文件不存在，或此版本不支持库外文件。');
      return false;
    }
    // paneMode（修饰键点击）优先于 split 设置；走 getLeaf 顺带经过
    // open-tab-settings 的补丁（位置/分组/去重按它的设置）。
    const leaf = this.app.workspace.getLeaf(
      (paneMode ?? (this.settings.externalSplitView === true ? 'split' : 'tab')) as PaneType,
    );
    await leaf.openFile(af);
    if (!paneMode) this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.logOp('external.open', node.abs, 'ok', 'native-editor');
    return true;
  }

  /**
   * 库外 markdown 文件的默认编辑器决策（openExternalEntry 与挂载面板菜单共用）。
   *
   * 文件自己的 `editor` 属性最优先 —— 库外文件没有 metadataCache 条目也没有
   * 页面属性注册表，唯一的来源是文件本身（frontmatter `editor:` 或顶部
   * `editor::`，见 editorChoiceFromExternalText）；读不出来按无属性处理。
   * 没有属性时用设置 externalMarkdownEditor，未设置 = 'native'
   * （用户 2026-10-25 决策：库外 md 默认 Obsidian 原生编辑器）。
   *
   * 同步读整个文件：菜单构建（contextmenu）也会调它来让主项标题跟上实际
   * 行为，挂载面板已有的 isLinked 等菜单期检查本来就是同步 fs，量级相同。
   */
  externalMarkdownChoice(node: Pick<MountNode, 'abs' | 'name'>): EditorChoice {
    if (isMarkdownFile(node.name)) {
      try {
        const fromFile = editorChoiceFromExternalText(readExternalText(node.abs));
        if (fromFile) return fromFile;
      } catch {
        /* 读不了按无属性处理，走设置 */
      }
    }
    return this.settings.externalMarkdownEditor === 'logseq' ? 'logseq' : 'native';
  }

  /**
   * Open one entry of a mount.
   *
   * Text-like files go to a REGISTERED opener (logseq owns the markdown/block
   * route and the code route until the code-editor module exists; see
   * openers.ts). Media is routed to virtual-tree's own viewers, binaries to the
   * system. A synthetic `TFile` would be the shortcut here, but it does not
   * work: measured, `leaf.openFile(fake)` resolves and then mounts the "empty"
   * placeholder, so the content never appears.
   */
  async openExternalEntry(
    mount: ExternalMount,
    node: MountNode,
    opts?: {
      readOnly?: boolean;
      forceCodeEditor?: boolean;
      forceBlockEditor?: boolean;
      paneMode?: string | boolean;
      /** 不写「最近打开」——库内隐藏项（.obsidian 等）用伪 external 挂载
       *  路由打开，记成 ext 路径后最近面板点击会找不到所属挂载。 */
      skipRecent?: boolean;
    },
  ): Promise<void> {
    if (node.isDir) return;
    // 只读名单命中（用户 2026-11-20：文件夹/文件只读,正则黑白名单）→
    // 强制只读路由（read-only shim）。名单 = settings.readOnlyPatterns,
    // 语法与挂载 include/exclude 一致（纯文本前缀/段 + /正则/ 整条路径）。
    // node.rel 即过滤语义的相对路径（vault 挂载 = 库内相对路径,external =
    // 挂载相对路径）。
    if (!opts?.readOnly && isReadOnlyEntry(node.rel, this.settings.readOnlyPatterns)) {
      opts = { ...opts, readOnly: true };
      new Notice(`只读（命中只读名单）：${node.name}`);
    }
    // 链接挂载家族（weblink/action/bmarks 叶子）：不走文件路由——网页类
    // 经 Browser 模块打开，动作类直接执行（思源 editor-tab 同款分流）。
    if (isWeblinkPath(node.abs)) {
      openExternalUrl(this.app, weblinkUrlOf(node.abs));
      return;
    }
    if (isActionMountPath(node.abs)) {
      new Notice('执行脚本/命令…');
      void executeActionMount(this.app, node.abs);
      return;
    }
    if (isBmarksPath(node.abs)) {
      const u = bmarksUrlOf(node.abs);
      if (u) openExternalUrl(this.app, u);
      return; // 书签根/标签目录：无文件语义
    }
    // 最近打开记录（链接/动作叶子不记——它们不是文件打开）。
    if (!opts?.skipRecent) this.recordRecentOpen(mount, node);
    // 链接挂载家族（weblink/action/bmarks 叶子）：不走文件路由——网页类
    // 经 Browser 模块打开，动作类直接执行（思源 editor-tab 同款分流）。
    if (isWeblinkPath(node.abs)) {
      openExternalUrl(this.app, weblinkUrlOf(node.abs));
      return;
    }
    if (isActionMountPath(node.abs)) {
      void executeActionMount(this.app, node.abs);
      return;
    }
    if (isBmarksPath(node.abs)) {
      const u = bmarksUrlOf(node.abs);
      if (u) {
        openExternalUrl(this.app, u);
        return;
      }
      return; // 书签根/标签目录：无文件语义
    }
    // remote 挂载(github:// / gitee:// / bdpan://)按文件形态分流:
    //  - 文本类(md/text/code)→ **异步 API 直连**:node.abs 保持虚拟路径,
    //    md-editor 视图经 remoteIO.readTextAny/writeTextAny 与远端直读直写
    //    (打开即读、保存即提交);原生编辑器(TExternalFile)需要真实文件,
    //    remote md 不走(下方路由条件里排除)。
    //  - 媒体/二进制 → 查看器与「系统打开」需要真实文件:下载到工作副本,
    //    用本地路径路由(打开时下载一次,查看器只读)。
    //
    // 合并挂载的 kind 是 merged，但其中来自百度网盘的节点 abs 仍是
    // `bdpan://…`；因此这里按**节点实际路径**判断，而不是只看挂载 kind。
    const remoteNode = isRemotePath(node.abs);
    if (isRemoteMount(mount) || remoteNode) {
      // ipynb 交给 jupyter 插件(下游 fs 直读),需要真实文件 → 走工作副本
      const textLike =
        (isMarkdownFile(node.name) || isTextFileName(node.name)) && extOfName(node.name) !== 'ipynb';
      if (!textLike) {
        try {
          const local = await ensureRemoteWorkFile(node.abs);
          node = { ...node, abs: local };
        } catch (e) {
          new Notice(`下载远端文件失败:${(e as Error)?.message || e}`);
          return;
        }
      }
    }
    // 媒体文件最先路由(先于 readOnly):查看器/播放器本身就是只读的,
    // 「只读打开」对二进制塞文本 shim 只会得到乱码。
    if (isImageFile(node.name)) {
      await this.openExternalInView(VIEW_TYPE_IMAGE, { abs: node.abs, name: node.name }, opts?.paneMode);
      return;
    }
    // .ts 双重身份:TypeScript(文本清单里)与 MPEG 传输流(视频清单里)。
    // 树里点开的 .ts 几乎总是源码——视频路由让位给代码路由(用户实报
    // 「代码文件无法用代码编辑器打开」的根因);真传输流走右键「用系统默认应用打开」。
    if (isVideoFile(node.name) && extOfName(node.name) !== 'ts') {
      await this.openExternalInView(VIEW_TYPE_VIDEO, { abs: node.abs, name: node.name }, opts?.paneMode);
      return;
    }
    // Read-only means "show me, change nothing", and it is also the fallback
    // whenever a real editor cannot be given the file. Creating a link is a
    // genuine change to the user's library, so it happens only when they ask
    // for it from the row's context menu — never because they clicked a file.
    const ctx: OpenerCtx = { virtualTree: this };
    if (opts?.readOnly) {
      if (await runOpeners('shim', ctx, mount, node, opts)) return;
      new Notice('块编辑器模块未启用，无法只读打开。');
      return;
    }
    // An already-linked file has a real vault path, so open that and let
    // Obsidian dispatch on the extension as it would for any vault note.
    // remote 工作副本跳过:isLinkedInto 按文件名查 Mounts/,远端文件与库内
    // 同名链接撞名会打开错误的文件。
    if (!isRemoteMount(mount) && !remoteNode && this.isLinkedInto(node)) {
      await this.app.workspace.openLinkText(linkVaultPath(safeSegment(node.name)), '', !!opts?.paneMode);
      return;
    }
    // .ipynb 优先交给 jupyter notebook 插件（库外绝对路径 fs 直读直写）。
    // 未装/未启用时走原路由（通常被二进制门控交给系统）。
    if (extOfName(node.name) === 'ipynb') {
      // App 类型不暴露 plugins（iconTheme 同款防御式访问）
      const host = (this.app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins;
      const jupyter = host?.plugins?.['jupyter'] as
        | { openExternalNotebook?: (p: string) => Promise<void> }
        | undefined;
      if (typeof jupyter?.openExternalNotebook === 'function') {
        await jupyter.openExternalNotebook(node.abs);
        return;
      }
    }
    // Routing is by CONTENT, not by file type: markdown is prose. Its default
    // editor is externalMarkdownChoice — the file's own `editor` property
    // first, then the setting (default 'native', the TExternalFile route that
    // Obsidian itself uses). Everything else — code, config, `.gitignore`,
    // `.env`, plain text — is something you read line by line and belongs in
    // the code editor route. An allowlist of "code extensions" was the wrong
    // shape: it sends every file the list forgot to the wrong editor, which is
    // how a `.gitignore` ended up rendered as a document with headings.
    if (isMarkdownFile(node.name)) {
      // 默认原生时先试原生编辑器；打开失败（文件刚被移走等）落回块编辑器。
      // 本机不支持库外原生打开（pre-1.14.4）时直接走块编辑器——shim 是只读兜底,
      // 不该成为可编辑 md 的默认目的地。
      // remote 挂载不走原生(虚拟路径没有真实文件,原生编辑器无法打开):
      // 一律落块编辑器路线(remoteIO 直连远端读写)。
      if (
        !opts?.forceBlockEditor &&
        !isRemoteMount(mount) &&
        !remoteNode &&
        this.externalMarkdownChoice(node) === 'native' &&
        this.canOpenNativeExternal()
      ) {
        if (await this.openExternalInNativeEditor(node, opts?.paneMode)) return;
      }
      if (await runOpeners('markdown', ctx, mount, node, opts)) return;
    } else {
      // (媒体文件已在函数开头路由进应用内查看器。)
      // Real binaries have nothing to edit, so hand them to the system. Judged
      // by whole name as well as extension: `Dockerfile` and friends have no
      // extension and were being treated as binary, which sent them off to some
      // unrelated program instead of opening.
      if (!isTextFileName(node.name)) {
        this.openWithSystem(node.abs);
        return;
      }
      // 默认:代码文件路由(混合视图/纯 Monaco,由上层的 code opener 决定)。
      if (await runOpeners('code', ctx, mount, node, opts)) return;
    }
    // Everything declined: the shim (read-only fallback) is the last resort.
    if (await runOpeners('shim', ctx, mount, node, opts)) return;
    new Notice(`无法打开 ${node.name}：块编辑器模块未启用。`);
  }

  /** True when a link for this entry is already present in the vault. */
  /** 最近打开：成功路由前记录（独立面板展示，可筛选/清空）。 */
  recordRecentOpen(mount: ExternalMount, node: MountNode): void {
    if (!node.name) return;
    const kind: 'vault' | 'ext' = mount.kind === 'vault' ? 'vault' : 'ext';
    const path = mount.kind === 'vault' ? String(node.abs).replace(/\\/g, '/') : node.abs;
    this.settings.recentOpen = pushRecentOpen(this.settings.recentOpen ?? [], path, kind, Date.now());
    this.saveSettings();
    this.refreshRecentOpenPanel();
  }

  recentEntries(filter?: string): RecentOpenEntry[] {
    return filterRecentOpen(this.settings.recentOpen ?? [], filter ?? RECENT_FILTER_ALL);
  }

  clearRecentOpen(): void {
    this.settings.recentOpen = [];
    this.saveSettings();
    this.refreshRecentOpenPanel();
  }

  async openRecentEntry(entry: RecentOpenEntry): Promise<void> {
    if (entry.kind === 'vault') {
      await this.app.workspace.openLinkText(entry.path, '');
      return;
    }
    const hit = resolveMountForAbs(
      (this.settings.externalMounts ?? []).filter((m) => m.enabled),
      entry.path,
    );
    if (!hit) {
      new Notice('该文件不在任何已启用挂载内');
      return;
    }
    const rel = hit.rel || baseNameOf(entry.path);
    const node: MountNode = {
      name: baseNameOf(entry.path),
      rel,
      abs: entry.path,
      isDir: false,
      children: [],
    };
    await this.openExternalEntry(hit.mount, node);
  }

  /** 刷新最近打开面板（记录/清空/移除后实时重绘）。 */
  refreshRecentOpenPanel(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_RECENT_OPEN_PANEL)) {
      (leaf.view as { render?: () => void }).render?.();
    }
    this.refreshNewTabViews();
  }

  /** 固定/收藏/最近打开变化后重画所有新标签页（搜索框输入不在此列）。 */
  refreshNewTabViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_NEW_TAB)) {
      (leaf.view as { render?: () => void }).render?.();
    }
  }

  /** 命令 / 启动 / 探针入口；newTab=true 时总在所点标签组里建新叶。 */
  async openNewTab(opts?: { newTab?: boolean; group?: WorkspaceTabs | null }): Promise<void> {
    await openNewTab(this, opts);
  }

  /** True when a link for this entry is already present in the vault. */
  isLinkedInto(node: MountNode): boolean {
    const base = this.vaultBasePath();
    if (!base) return false;
    return exists(linkTargetFor(base, node.name, safeSegment(node.name)));
  }

  // ---- 「同步到库」：三类右键菜单（面板子行 / 挂载头行 / 库外标签页）共用 ----
  // 逻辑全在 features/syncToVault.ts，这里只把 VirtualTreePlugin 本身作为宿主
  // 传进去：settings / saveSettings / refreshMounts / vaultBasePath /
  // waitForIndex 都已在插件上，不必再包一层适配对象。

  /** 当前是否已经用「同步到库」建立了链接（决定菜单标题）。 */
  syncStateFor(abs: string): boolean {
    return syncState(this, abs);
  }

  /** 建立 / 取消同步；目标目录按设置决定固定还是每次弹窗选。 */
  syncToVault(abs: string, name: string, isDir: boolean): void {
    syncMenuAction(this, abs, name, isDir);
  }

  /** 设置页选「固定目标文件夹」时打开库内文件夹选择器。 */
  pickSyncFolder(onPick: (folder: string, name: string) => void): void {
    pickVaultFolder(this.app, onPick);
  }

  /** 旧的「链接到库」是否还在（已同步的交给「取消同步到库」，避免重复项）。 */
  linkedStateFor(abs: string, name: string): boolean {
    return linkedState(this, abs, name);
  }

  /**
   * 「取消链接到库内」：从库外一侧取消——优先查同步记录，再退回旧的
   * Mounts/ 链接。只删库内链接，外部源文件始终不动。
   */
  unlinkToVault(abs: string, name: string): void {
    void unlinkBySource(this, abs, name).then((r) => {
      if (!r.ok) new Notice(`取消链接失败：${r.error ?? '未知错误'}`);
      else new Notice(`已取消链接：${r.rel}（外部文件未受影响）`);
    });
  }

  /**
   * 库内右键菜单的「取消链接到库内」。只在目标确实是 mklink 链接
   * （junction / symlink / 硬链接）时显示，绝不把库内真笔记当成链接。
   * 原生 file-explorer 的 `file-menu` 与虚拟树的 `files-menu` 共用这里。
   */
  addUnlinkMenuItem(menu: Menu, fileOrFiles: unknown): void {
    const f = (Array.isArray(fileOrFiles) ? fileOrFiles[0] : fileOrFiles) as { path?: string } | null;
    const rel = f?.path ?? '';
    if (!rel || rel === '/' || rel.startsWith('.')) return;
    const base = this.vaultBasePath();
    if (!base || !isVaultLink(joinAbs(base, rel))) return;
    menu.addItem((item) =>
      item
        .setTitle('取消链接到库内')
        .setIcon('unlink' as never)
        .setSection('danger')
        .onClick(() => {
          void unlinkVaultEntry(this, rel).then((r) => {
            if (!r.ok) new Notice(`取消链接失败：${r.error ?? '未知错误'}`);
            else new Notice(`已取消链接：${r.rel}（外部文件未受影响）`);
          });
        }),
    );
  }

  /**
   * True when a file at `abs` can be given a real path in this vault.
   *
   * A hard link needs both paths on the same volume (measured: cross-volume
   * fails with "系统无法将文件复制到不同的磁盘驱动器"), while a directory
   * junction crosses volumes fine. So the check is about the volume, not the
   * file type — and it is why the shim view still exists as a fallback.
   */
  canOpenNatively(abs: string): boolean {
    const base = this.vaultBasePath();
    if (!base) return false;
    return sameVolume(base, abs);
  }

  /**
   * Wait until the vault has indexed `path`, so a link created a moment ago can
   * be opened by name.
   *
   * A link made while Obsidian is running is on disk immediately but reaches the
   * indexer on its own schedule; opening it in that window resolves to nothing
   * and leaves the "empty" placeholder view. Measured: with the link present at
   * startup, `openLinkText` works on the first try, so this only has to cover
   * the just-created case.
   */
  async waitForIndex(path: string, timeoutMs = 3000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    // The indexer reacts to a vault event, so yield to it between checks rather
    // than spinning on a tight loop.
    while (Date.now() < deadline) {
      if (this.app.vault.getAbstractFileByPath(path)) return true;
      await new Promise((r) => setTimeout(r, 120));
    }
    return this.app.vault.getAbstractFileByPath(path) !== null;
  }

  /** Open an entry that has been linked into the vault, natively. */
  async openLinked(linkName: string, rel = ''): Promise<void> {
    await this.app.workspace.openLinkText(linkVaultPath(linkName, rel), '', false);
  }

  /** Hand a path to the OS default program. */
  openWithSystem(abs: string): void {
    try {
      const electron = (window as unknown as { require?: (id: string) => unknown }).require?.('electron') as
        | { shell?: { openPath?: (p: string) => Promise<string> } }
        | undefined;
      if (electron?.shell?.openPath) {
        void electron.shell.openPath(abs);
        return;
      }
    } catch {
      /* fall through to the notice below */
    }
    new Notice(`没有可用的系统打开方式：${abs}`);
  }

  /** Reveal a path in Explorer. */
  revealInSystem(abs: string): void {
    try {
      const electron = (window as unknown as { require?: (id: string) => unknown }).require?.('electron') as
        | { shell?: { showItemInFolder?: (p: string) => void } }
        | undefined;
      if (electron?.shell?.showItemInFolder) {
        electron.shell.showItemInFolder(abs);
        return;
      }
    } catch {
      /* fall through */
    }
    new Notice(abs);
  }

  /**
   * 绝对路径定位到虚拟文档树（跨模块 API，`tine-link-paths` 的属性圆点调用）。
   * 面板没开就先开；返回 false 表示该路径不在任何挂载里。
   */
  async locatePathInVirtualTree(abs: string): Promise<boolean> {
    if (!abs) return false;
    await this.activatePanel(VIEW_TYPE_MOUNT_PANEL);
    const leaves = this.mountPanelLeaves();
    // 统一面板模式下真正显示的是 file-explorer 里的那份；独立面板可能只是
    // 之前留下的隐藏叶子，优先定位用户看得见的那棵树。
    const leaf = (this.settings.vaultVirtualExplorer
      ? leaves.find((candidate) => candidate.view?.getViewType?.() === 'file-explorer')
      : undefined) ?? leaves[0];
    const view = leaf?.view;
    if (!(view instanceof MountPanelView)) return false;
    const ok = view.revealAbsolutePath(abs);
    if (!ok) new Notice(`虚拟文档树里没有这个位置：${abs}`, 6000);
    return ok;
  }

  // ------------------------------------------------------------------
  // Media viewers (out-of-vault mode) + omniscience helpers
  // ------------------------------------------------------------------

  /**
   * 库外媒体（图片/视频）→ ImageView / VideoView 的库外模式。
   *
   * 叶策略与库外代码/块编辑器一致（externalSplitView ? 'split' : 'tab'），
   * 同一文件已开着时复用叶而不是叠标签；媒体文件没有「接管」包袱，也不进
   * setViewState 补丁的路径（ItemView 自有 state）。
   */
  async openExternalInView(
    viewType: string,
    spec: { abs: string; name?: string; t?: number; line?: number },
    paneMode?: string | boolean,
  ): Promise<void> {
    // t = 时间戳(秒):时间戳链接点击路由进来的,VideoView 用它 seek。
    // line = 行号:`ext:<abs>#L42` 行锚链接点击路由进来的,ExternalCodeView 用它跳转。
    const state: Record<string, unknown> = { abs: spec.abs, name: spec.name ?? '' };
    if (typeof spec.t === 'number' && Number.isFinite(spec.t)) state.t = spec.t;
    if (typeof spec.line === 'number' && Number.isFinite(spec.line)) state.line = Math.floor(spec.line);
    // 复用同一文件的同型视图叶。修饰键点击 = 显式新标签,跳过复用。
    if (!paneMode) {
      for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
        const vs = leaf.getViewState().state as { abs?: string } | undefined;
        if (vs?.abs && vs.abs.toLowerCase() === spec.abs.toLowerCase()) {
          await leaf.setViewState({ type: viewType, state, active: true });
          this.app.workspace.setActiveLeaf(leaf, { focus: true });
          return;
        }
      }
    }
    const leaf = this.app.workspace.getLeaf(
      (paneMode ?? (this.settings.externalSplitView === true ? 'split' : 'tab')) as PaneType,
    );
    const name = spec.name ?? spec.abs.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? spec.abs;
    markLeafTabIcon(leaf, { name, rel: name });
    await leaf.setViewState({ type: viewType, state, active: true });
    if (!paneMode) this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.refreshTabIcons();
    this.refreshTabIconsSoon();
    this.logOp('external.open', spec.abs, 'ok', viewType === VIEW_TYPE_IMAGE ? 'image-viewer' : 'video-player');
  }

  /**
   * 时间戳命令的目标播放器:优先活动视图;没在前台时取**最近活动的**
   * VideoView 叶(用户的工作流是笔记在前、视频在旁边,快捷键按下时光标
   * 在笔记里——按 active 门控会让热键永远够不着)。
   */
  private activeOrRecentVideoView(): VideoView | null {
    const active = this.app.workspace.getActiveViewOfType(VideoView);
    if (active) return active;
    let found: VideoView | null = null;
    let best = -1;
    this.app.workspace.iterateAllLeaves((l) => {
      const v = l.view;
      if (v instanceof VideoView) {
        const at = (l as unknown as { activeTime?: number }).activeTime ?? 0;
        if (at >= best) {
          best = at;
          found = v;
        }
      }
    });
    return found;
  }

  /**
   * Patch `Workspace.openLinkText`:`ext:<绝对路径>#t=秒` 的内部链接点击
   * (阅读视图/Live Preview 的 wikilink、块编辑器的 openLink 都汇到这里)
   * 直接路由到视频播放器并跳到该时刻。其余目标一律走原函数。
   *
   * 与 media-extended 的同名 patch 叠加顺序:virtual-tree 先引导、先 patch,在
   * 调用链的内层;mx 对它不认识的 `ext:` 目标回落 fallback 时落到这里。
   */
  private patchOpenLinkTextForExtVideos(): void {
    const self = this;
    this.register(
      around(self.app.workspace.constructor.prototype as object, {
        openLinkText(old: unknown) {
          return function openLinkTextRouted(this: unknown, linktext: string, sourcePath: string, newLeaf?: unknown, data?: unknown) {
            if (typeof linktext === 'string' && linktext.startsWith('ext:')) {
              const parsed = parseExtVideoTarget(linktext);
              const name = parsed?.abs.split(/[\\/]/).pop() ?? '';
              if (parsed && name && isVideoFile(name)) {
                void self.openExternalInView(VIEW_TYPE_VIDEO, {
                  abs: parsed.abs,
                  name,
                  t: parsed.seconds ?? undefined,
                });
                return Promise.resolve();
              }
              // 代码/文本文件:`[[ext:<abs>#L42]]` 行锚与裸文件链接(codeFileLinks
              // 生成的同款)→ ExternalCodeView('md-external-code',视图类型
              // 由 logseq 注册,字符串单源在那边;不反向 import 免成环)。
              // 视频分支没接住的 ext: 目标落到这里,再按文本代码扩展名门控。
              const codeParsed = parseExtCodeTarget(linktext);
              const codeName = codeParsed?.abs.split(/[\\/]/).pop() ?? '';
              if (
                codeParsed &&
                codeName &&
                isTextFileName(codeName) &&
                !isMarkdownFile(codeName) &&
                codeName.toLowerCase() !== 'canvas'
              ) {
                void self.openExternalInView('md-external-code', {
                  abs: codeParsed.abs,
                  name: codeName,
                  line: codeParsed.line ?? undefined,
                });
                return Promise.resolve();
              }
            }
            return (old as (...a: unknown[]) => unknown).call(this, linktext, sourcePath, newLeaf, data);
          };
        },
      }),
    );
  }

  /** Keep every open image viewer's tab title in sync after prev/next. */
  refreshImageViewTitles(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_IMAGE)) {
      const view = leaf.view as ImageView | null;
      if (!view) continue;
      // Obsidian caches the tab label; assigning the display text again is not
      // enough, so the leaf's own title element is refreshed through the
      // workspace's update path.
      (leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    }
  }

  /** Keep every open video player's tab title in sync after prev/next. */
  refreshVideoViewTitles(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_VIDEO)) {
      const view = leaf.view as VideoView | null;
      if (!view) continue;
      (leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    }
  }

  /**
   * 给 virtual-tree 自己打开的标签页补主题文件图标。
   * 标签页头重建/setIcon 重设后 marker 元素丢失,layout-change 时重应用。
   */
  private refreshTabIcons(): void {
    // 全量自动标记(2026-11-21 用户:标签页文件图标应显示 material 图标):
    // 凡视图带文件的 leaf 都交给主题,不再限于库外打开时手动标记的两个视图。
    const leaves: WorkspaceLeaf[] = [];
    this.app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
    autoMarkFileTabIcons(leaves);
    applyMarkedTabIcons(this.app, leaves);
  }

  /**
   * setIcon(view.getIcon()) 会在 setViewState 之后的某个时点覆盖标签页图标
   * (实测:立即应用的主题图标被清掉),延迟补一次;applyMarkedTabIcons 幂等。
   */
  private refreshTabIconsSoon(): void {
    window.setTimeout(() => this.refreshTabIcons(), 120);
  }

  /**
   * 库根的绝对路径（小写、正斜杠、无尾斜杠）。挂载指向库内（例如直接挂了
   * vault 根）时，扫出来的「库外文件」其实是库内文件——它们已由 vault 路径
   * 进过索引，再以 ext: 伪路径进第二遍纯属翻倍内存与索引时间。
   */
  private vaultRootNorm(): string {
    try {
      const base = (this.app.vault.adapter as unknown as { basePath?: string }).basePath ?? '';
      return base.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    } catch {
      return '';
    }
  }

  /**
   * 供其它模块（omnisearch / unified-search）列举库外可搜索文件——「库外搜索」
   * 的数据源。logseq 模块保留了同名门面方法，历史消费方不断。
   *
   * 返回扁平的 `{abs, name, mtime}`（绝对路径）。纯只读：不打开、不建链接、
   * 不写盘；调用方自己转成 `ext:` 伪路径并判断是否可索引。
   *
   * 走与面板同源的 `scanExternal` + mount 的 include/exclude 过滤，保证
   * 「能搜到的」与「面板里看得见的」是同一批文件。单个挂载扫描失败只跳过
   * 它，不影响其余挂载，也绝不抛给调用方。
   */
  public listExternalSearchFiles(): Array<{ abs: string; name: string; mtime: number }> {
    const out: Array<{ abs: string; name: string; mtime: number }> = [];
    const mounts = this.settings.externalMounts ?? [];
    const vaultRoot = this.vaultRootNorm();
    for (const mount of mounts) {
      if (!mount?.enabled || !mount.path) continue;
      const filter = compileFilter({
        include: mount.include ?? '',
        exclude: mount.exclude ?? '',
      });
      // exclude 优先、其次 include —— 与 buildTree 的判定保持一致。
      const keep = (rel: string): boolean => {
        if (filter.exclude?.test(rel)) return false;
        if (filter.include && !filter.include.test(rel)) return false;
        return true;
      };
      const roots = isMergedMount(mount) ? mergedSourcePaths(mount) : [mount.path];
      const groups: MergeLayerGroup[] = [];
      for (const root of roots) {
        let entries: ScanEntry[];
        try {
          entries = scanExternal(root, {
            shouldEnterDir: this.dirPruner(filter, vaultRoot, root),
            keepFile: keep,
          }).entries;
        } catch (e) {
          console.warn('[virtual-tree] listExternalSearchFiles: scan failed for', root, e);
          continue;
        }
        groups.push({ root, entries });
        if (!isMergedMount(mount)) {
          for (const entry of entries) {
            if (entry.isDir) continue;
            if (vaultRoot && entry.abs.replace(/\\/g, '/').toLowerCase().startsWith(`${vaultRoot}/`)) {
              continue;
            }
            out.push({ abs: entry.abs, name: entry.name, mtime: entry.mtime ?? 0 });
          }
        }
      }
      if (!isMergedMount(mount)) continue;
      // 目录优先 / 同名文件先到先得必须与树同口径；先收集全部来源再拍平，
      // 避免「A 是文件、B 是目录」时把真正可见的 B 目录及其内容漏掉。
      for (const entry of pickMergedEntries(groups)) {
        if (entry.isDir) continue;
        if (vaultRoot && entry.abs.replace(/\\/g, '/').toLowerCase().startsWith(`${vaultRoot}/`)) {
          continue;
        }
        out.push({ abs: entry.abs, name: entry.name, mtime: entry.mtime ?? 0 });
      }
    }
    return out;
  }

  /**
   * listExternalSearchFiles 的协作式异步版:行走期间周期让出主线程,大挂载
   * 不冻结 UI(统一搜索的周期推送走这条)。过滤/剪枝语义与同步版一致。
   */
  public async listExternalSearchFilesAsync(): Promise<Array<{ abs: string; name: string; mtime: number }>> {
    const out: Array<{ abs: string; name: string; mtime: number }> = [];
    const mounts = this.settings.externalMounts ?? [];
    const vaultRoot = this.vaultRootNorm();
    for (const mount of mounts) {
      if (!mount?.enabled || !mount.path) continue;
      const filter = compileFilter({
        include: mount.include ?? '',
        exclude: mount.exclude ?? '',
      });
      const keep = (rel: string): boolean => {
        if (filter.exclude?.test(rel)) return false;
        if (filter.include && !filter.include.test(rel)) return false;
        return true;
      };
      const roots = isMergedMount(mount) ? mergedSourcePaths(mount) : [mount.path];
      const groups: MergeLayerGroup[] = [];
      for (const root of roots) {
        let scanned: { entries: ScanEntry[] };
        try {
          scanned = await scanExternalAsync(root, {
            shouldEnterDir: this.dirPruner(filter, vaultRoot, root),
            keepFile: keep,
          });
        } catch (e) {
          console.warn('[virtual-tree] listExternalSearchFilesAsync: scan failed for', root, e);
          continue;
        }
        groups.push({ root, entries: scanned.entries });
        if (!isMergedMount(mount)) {
          for (const entry of scanned.entries) {
            if (entry.isDir) continue;
            if (vaultRoot && entry.abs.replace(/\\/g, '/').toLowerCase().startsWith(`${vaultRoot}/`)) {
              continue;
            }
            out.push({ abs: entry.abs, name: entry.name, mtime: entry.mtime ?? 0 });
          }
        }
      }
      if (!isMergedMount(mount)) continue;
      for (const entry of pickMergedEntries(groups)) {
        if (entry.isDir) continue;
        if (vaultRoot && entry.abs.replace(/\\/g, '/').toLowerCase().startsWith(`${vaultRoot}/`)) {
          continue;
        }
        out.push({ abs: entry.abs, name: entry.name, mtime: entry.mtime ?? 0 });
      }
    }
    return out;
  }

  /**
   * 行走期目录剪枝(2026-10-29):返回 false 的子树整棵不进。
   *  - rel 命中 exclude 的目录跳过 —— 其下文件本来也会被文件级 exclude 丢掉,
   *    node_modules/.git 这类巨树不再白走(带尾部斜杠再测一次,让
   *    `[\\/]\.git[\\/]` 这类要求两侧边界的模式也能命中裸目录名);
   *  - 库根内子树跳过 —— vaultRoot 过滤最终会把它们全部丢掉;
   *  - 完全在库根内的挂载由调用方前置跳过(整棵挂载白扫)。
   *  include 不参与目录剪枝(include 通常锚定扩展名,目录名不匹配是正常的)。
   */
  private dirPruner(
    filter: { exclude?: RegExp | null; include?: RegExp | null },
    vaultRoot: string,
    mountPath: string,
  ): (rel: string) => boolean {
    const mountNorm = mountPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const mountInsideVault = vaultRoot
      ? mountNorm === vaultRoot || mountNorm.startsWith(`${vaultRoot}/`)
      : false;
    return (rel: string): boolean => {
      if (mountInsideVault) return false;
      if (vaultRoot) {
        const absNorm = `${mountNorm}/${rel.toLowerCase()}`;
        if (absNorm.startsWith(`${vaultRoot}/`)) return false;
      }
      const ex = filter.exclude;
      if (ex) {
        if (ex.test(rel) || ex.test(`${rel}/`)) return false;
      }
      return true;
    };
  }

  /**
   * 反查一个绝对路径属于哪个挂载，返回 `{mount, rel}`（rel 用 `/` 分隔）。
   * omnisearch 打开库外搜索结果时用它拼 `openExternalEntry` 需要的
   * mount + node。不在任何启用挂载下（或就是挂载根本身）返回 null。
   *
   * 嵌套挂载取**最长匹配**（最具体的那个），比较按 Windows 习惯忽略大小写。
   */
  public resolveExternalMount(abs: string): { mount: ExternalMount; rel: string } | null {
    const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '');
    const target = norm(abs);
    const targetLower = target.toLowerCase();
    let best: { mount: ExternalMount; rel: string; rootLen: number } | null = null;
    for (const mount of this.settings.externalMounts ?? []) {
      if (!mount?.enabled || !mount.path) continue;
      const roots = isMergedMount(mount) ? mergedSourcePaths(mount) : [mount.path];
      for (const rootRaw of roots) {
        const root = norm(rootRaw);
        const rootLower = root.toLowerCase();
        // 必须按路径段匹配：E:/foo 不能命中 E:/foobar/x.md。
        if (targetLower !== rootLower && !targetLower.startsWith(`${rootLower}/`)) continue;
        const rel = target.slice(root.length).replace(/^\//, '');
        if (!rel) continue; // 挂载根本身不是文件
        if (!best || root.length > best.rootLen) {
          best = { mount, rel, rootLen: root.length };
        }
      }
    }
    return best ? { mount: best.mount, rel: best.rel } : null;
  }
}
