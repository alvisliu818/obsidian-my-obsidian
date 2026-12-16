/**
 * Plugin entry: view registration, setViewState take-over patch, commands,
 * vault-wide block-id index, and clean uninstall (restore native views).
 */

import { Menu, MarkdownView, Notice, Platform, Plugin, TAbstractFile, TFile, TFolder, WorkspaceLeaf, type CachedMetadata, type EventRef, type PaneType, type ViewState } from 'obsidian';
import { clipboard as electronClipboard } from 'electron';
import { BlockEditorView, VIEW_TYPE_BLOCK_EDITOR } from './view/BlockEditorView';
import { FragmentHost, type FragmentOptions } from './blocks/fragmentEditor';
import { CMD_COLLAPSE_ALL, CMD_FIND, CMD_REPLACE } from './interactions/hotkeys';
import {
  DEFAULT_SETTINGS,
  editorChoiceFromProps,
  parseFolderList,
  pathInFolders,
  shortcutOverridesFrom,
  takeOverForFile,
  contentSearchFrom,
  type BlockEditorSettings,
  type EditorChoice,
} from './types';
import { isMarkdownFile } from './features/codeFileKind';
import { isTextFileName } from '../../virtual-tree/src/features/mountFilter';
import {
  compileIndexIgnore,
  isIndexIgnored,
  isIndexIgnoredPath,
  legacyFolderListToPatterns,
  normalizeIgnoreConfig,
  type IndexIgnoreConfig,
} from '../../shared/indexIgnore';
import { FileExplorerLocateButton } from './features/fileExplorerLocate';
import { LogseqEditorSettingTab } from './settings/tab';
import { initEditorSettingsStore, loadEditorSettings, saveEditorSettings } from '../../code-editor/src/settings/editorSettingsStore';
import { BlockIndex } from './index/blockIndex';
import { kernelDbPath } from '../../shared/kernelPaths';
import { BlockIndexDaemonClient, forwardVaultEvents } from '../../unified-search/src/daemon/daemonClient';
import type { IndexJobResult, IndexRuntimeSnapshot } from '../../shared/indexRuntime';
import { discoveryPath } from '../../unified-search/src/daemon/kernelApi';
import { PrologQueryBuilderModal } from './features/prologBuilder';
import { prologTemplate } from './features/prologQuery';
import { TodoPanelView, VIEW_TYPE_TODO_PANEL } from './panels/todoPanel';
import { BacklinkPanelView, VIEW_TYPE_BACKLINK_PANEL, VIEW_TYPE_UNLINKED_PANEL } from './panels/backlinkPanel';
import { TagPanelView, VIEW_TYPE_TAG_PANEL } from './panels/tagPanel';
import { BlockSearchModal } from './panels/blockSearch';
import { FlashcardPanelView, VIEW_TYPE_FLASHCARD_PANEL } from './panels/flashcardPanel';
import { BlockGraphModal } from './panels/blockGraph';
import { ExternalFileView, VIEW_TYPE_EXTERNAL_FILE } from './views/ExternalFileView';
import { ExternalCodeView, VIEW_TYPE_EXTERNAL_CODE } from './views/ExternalCodeView';
import { CodeDocView, VIEW_TYPE_CODE_DOC } from './views/CodeDocView';
import { ExternalBlockView, VIEW_TYPE_EXTERNAL_BLOCK } from './views/ExternalBlockView';
import { VIEW_TYPE_IMAGE, isImageFile } from '../../virtual-tree/src/views/ImageView';
import { VIEW_TYPE_VIDEO, isVideoFile } from '../../virtual-tree/src/views/VideoView';
import { OFFICE_EXTENSIONS } from '../../virtual-tree/src/office/types';
import { ContentSearchPanelView, VIEW_TYPE_CONTENT_SEARCH } from './panels/contentSearchPanel';
import { RecentPanelView, VIEW_TYPE_RECENT_PANEL, pushRecent } from './panels/recentPanel';
import { addOpenWithMenuItems, openWithSystemDefaultAt } from '../../virtual-tree/src/features/openWith';
import { mountDisplayName, type ExternalMount } from '../../virtual-tree/src/types';
import type { MountNode } from '../../virtual-tree/src/features/mountFilter';
import { virtualTreeOf } from '../../virtual-tree/src/main';
import { registerOpener, removeOpeners } from '../../virtual-tree/src/openers';
import { readTextAny } from '../../virtual-tree/src/features/remoteIO';
import { VIEW_TYPE_OFFICE } from '../../virtual-tree/src/views/OfficeView';
import { activateIconThemeByPreference } from '../../virtual-tree/src/extensions/iconThemeLoader';
import type { HeaderMenuHost } from './views/headerPath';
import { applyNativeMarkdownHeaderPath } from './views/headerPath';
import { openJournal } from './features/dailyNote';
import { BackupManager } from './core/backup';
import { registerNativeImgFix } from './features/nativeImgFix';
import { registerEmojiShortcodes } from './features/emojiShortcodes';
import { quoteListEditorExtension, quoteListFoldService } from './features/quoteListRender';
import {
	quoteBlockFoldService,
	quoteCodeBlockExtension,
	quoteTableExtension,
} from './features/quoteBlockRender';
import { quoteHeadingEditorExtension } from './features/quoteHeadingRender';
import { applyMarkedTabIcons, markLeafTabIcon } from '../../virtual-tree/src/features/tabIcon';
import { ExtensionMarketModal } from './extensions/marketModal';
import { restoreAllExtensions, registerExtensionConsumer, search as extSearch, installExtension, uninstallExtension, toggleExtension, reinstallExtension, getInstalledExtensions } from './extensions/extensionManager';
import { isExtensionInstalled } from './extensions/extensionStore';
import { hasGrammarForFence } from '../../code-editor/src/extensions/tmEngine';
import { applyCodeThemePreference, warmUpSharedBlockEditor } from '../../code-editor/src/editor/monaco';
import { TerminalView, VIEW_TYPE_TERMINAL } from './terminal/terminalView';
import { shutdownPtyHelper, findNodeExe, listShells, detectShell, type ShellInfo } from '../../code-editor/src/terminal/ptyClient';
import type { ExtensionSource } from './extensions/types';
import { registerGrammarFromExtension, unregisterGrammarFromExtension, ensureTmEngineReady } from '../../code-editor/src/extensions/tmEngine';
import { registerTmGrammarForMonaco, disposeTmGrammarForMonaco } from '../../code-editor/src/extensions/monacoGrammarBridge';
import { loadOpLog, logOp, flushOpLog } from './features/logger';
import { OpLogModal } from './features/opLogModal';
import { discoverPythonEnvs, probeVersions, spawnEnvFor, type PythonEnv } from '../../code-editor/src/exec/pythonEnvs';
import { setActivePythonEnv, getActivePythonEnv } from '../../code-editor/src/exec/activeEnv';
import { BackupRestoreModal } from './features/backupModal';
import { builtinSlashItems, registerSlashEditorCommands } from './features/commandMenu';
import { insertLinkCommand } from './features/linkPaste';
import { VirtualLinkIndex } from './features/virtualLinkIndex';
import { registerVirtualLinks } from './features/virtualLinks';
import { getLogseqPageProps } from './pagePropsRegistry';
import { NativeSlashSuggest, setBuiltinSlashProvider } from './features/nativeSlashSuggest';
import { isRefFilterActive, refFilterFrom } from './features/backlinkFilter';
import type { OperationRecord } from './core/operationLog';

export default class LogseqEditorPlugin extends Plugin {
  settings: BlockEditorSettings = DEFAULT_SETTINGS;
  /** 核心文件浏览器工具栏上的「定位当前文件」按钮（注入式 UI，需自行装卸）。 */
  fileExplorerLocate: FileExplorerLocateButton | null = null;

  /**
   * 块索引消费面（37 处消费方：{{query}}/TODO/标签/闪卡/反链面板/补全…）。
   *
   * 历史：内存 BlockIndex 与渲染内 SQLite 两层都已随 daemon-only 转型退役，
   * 这个字段曾恒 null——37 个消费方全部空转（面板 unavailable、补全恒空）。
   * 现改为 getter 直通 syncIndex 门面：daemon 在跑时消费方全部复活，未运行
   * 时返回 null（与旧运行态一致，无回归）。
   *
   * 门面补齐了消费方用到的全部方法：buildAll → 内核 rebuild RPC；
   * allBlocks/backlinksTo/refsToBlock/unlinkedMentions 返回空（内核侧查询
   * 未实现——与退役前这些消费方在 daemon 模式的表现一致，不新增伤害）。
   */
  get blockIndex(): BlockIndex | null {
    // 稳定门面(prologFacts 的 WeakMap 缓存按对象身份键控——getter 每次新建
    // 对象会让 fact 基缓存全 miss,每次渲染重爬全库)。daemon 客户端换身份
    // (重启)时重建。
    const d = this.daemonIndex;
    if (!d) return null;
    if (this.blockIndexFacadeFor !== d) {
      this.blockIndexFacade = this.syncIndex as unknown as BlockIndex | null;
      this.blockIndexFacadeFor = d;
    }
    return this.blockIndexFacade;
  }
  private blockIndexFacade: BlockIndex | null = null;
  private blockIndexFacadeFor: BlockIndexDaemonClient | null = null;
  /** 守护进程索引客户端(档位 2):桌面 + sqliteIndexEnabled 时取代内存 blockIndex。 */
  daemonIndex: BlockIndexDaemonClient | null = null;
  /**
   * 惰性索引队列（2026-12-13）。
   *
   * 启动不再全库 sync：把 Markdown 全放进 queue，每批 lazyIndexBatchSize 个
   * upsert 到内核，批间留 250ms 给 UI/磁盘。打开文件与右键「索引当前文件/
   * 文件夹」走 `indexTargetsNow`，不进队列也不等前面排队。
   */
  private lazyIndex = {
    queue: [] as string[],
    processed: 0,
    total: 0,
    active: false,
    paused: false,
    timer: null as number | null,
    currentLabel: '',
    lastFinishedAt: null as number | null,
    lastError: '',
  };
  private lazyOpenTimer: number | null = null;
  private readonly lazyOpenPending = new Set<string>();
  private lazyIndexStarting = false;
  /** daemon 模式下的索引变更监听器(等价 blockIndex.onRebuild 的 listener 集)。 */
  private readonly daemonIndexListeners = new Set<() => void>();
  slashSuggest: NativeSlashSuggest | null = null;
  /** Automatic pre-write backups for user-visible .md files. */
  backups: BackupManager = new BackupManager(this);
  /** In-memory operation log ring (newest last) + pending disk appends. */
  opLog: OperationRecord[] = [];
  opLogPending: OperationRecord[] = [];
  /** Set when a block reference should be revealed after opening a file. */
  pendingReveal: { path: string; blockId: string } | null = null;
  /** 虚拟链接词库索引(fakelink 并入;metadataCache 驱动,防抖重建)。 */
  virtualLinkIndex: VirtualLinkIndex | null = null;
  /** Constructor of Obsidian's native properties editor (grabbed off a live instance). */
  nativePropsCtor: unknown = null;
  private nativePropsCtorPromise: Promise<unknown> | null = null;
  /** 打开（或聚焦）终端标签页：无叶时先让用户选 shell（探测本机可选项） */
  async activateTerminalView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_TERMINAL);
    if (existing.length) {
      workspace.revealLeaf(existing[0]);
      return;
    }
    // shell 选择菜单:Git Bash / pwsh / PowerShell / cmd,只列真实存在的;
    // 探测到的默认项标注(默认)。已有标签页时直接聚焦不重选(换 shell =
    // 关掉标签页重开)。
    const shells = await listShells();
    const fallback = await detectShell();
    const menu = new Menu();
    for (const s of shells) {
      menu.addItem((item) =>
        item
          .setTitle(s.file === fallback.file ? `${s.name}（默认）` : s.name)
          .setIcon(s.name === 'Git Bash' ? 'git-branch' : 'terminal-square')
          .onClick(() => void this.openTerminalWithShell(s)),
      );
    }
    // 命令面板/ribbon 触发时没有鼠标锚点,挂视口上方居中
    menu.showAtPosition({ x: Math.max(16, window.innerWidth / 2 - 140), y: 120 });
  }

  private async openTerminalWithShell(shell: ShellInfo): Promise<void> {
    const { workspace } = this.app;
    const leaf = workspace.getLeaf('split');
    await leaf.setViewState({
      type: VIEW_TYPE_TERMINAL,
      active: true,
      state: { shellFile: shell.file, shellName: shell.name },
    });
    workspace.revealLeaf(leaf);
  }

  /** 扩展市场 API（设置/命令/E2E 与其他插件消费的正式入口） */
  extMarket = {
    open: () => new ExtensionMarketModal(this).open(),
    search: (q: string, size?: number, source?: ExtensionSource) => extSearch(q, size, source),
    install: (ns: string, name: string, source?: ExtensionSource, version?: string) => installExtension(this, ns, name, source, version),
    uninstall: (id: string) => uninstallExtension(this, id),
    toggle: (id: string) => toggleExtension(this, id),
    reinstall: (id: string) => reinstallExtension(this, id),
    list: () => getInstalledExtensions(this),
    isInstalled: (id: string) => isExtensionInstalled(this, id),
    /** fence 语言是否命中已安装的 TextMate 语法（消费端分流状态） */
    hasGrammarForFence: (lang: string) => hasGrammarForFence(lang),
  };

  private origSetViewState: ((this: WorkspaceLeaf, state: ViewState, eState?: unknown) => Promise<void>) | null = null;
  private statusModeEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    // 启动分段观测（2026-11-06「界面出现慢」定位）:window.__bootPhases
    const bootT0 = performance.now();
    const bootPhases: Record<string, number> = {};
    (window as unknown as { __bootPhases?: Record<string, number> }).__bootPhases = bootPhases;
    const phase = (n: string): void => {
      bootPhases[n] = Math.round(performance.now() - bootT0);
    };
    phase('onload-enter');
    await this.loadSettings();
    phase('settings');
    // 供 obsidian-jupyter-notebook 复用同一份环境发现(与它取
    // renderMarkdownFragment 的软依赖方式一致;插件必须能独立运行,所以那边
    // 也有自己的降级实现)。
    (this as unknown as Record<string, unknown>).pythonEnvs = {
      discover: (roots?: string[]) => discoverPythonEnvs(roots ?? []),
      resolve: (id: string) => discoverPythonEnvs().find((e) => e.id === id) ?? null,
      spawnEnvFor,
    };

    this.addSettingTab(new LogseqEditorSettingTab(this.app, this));

    // 扩展市场：注册消费端（语法 → TextMate 引擎），预热引擎后恢复已安装扩展
    registerExtensionConsumer((ext, action) => {
      if (action === 'install' || action === 'enable' || action === 'restore') {
        registerGrammarFromExtension(ext);
        // 语法注册完成后**立即**挂 Monaco provider：编辑器创建可能早于扩展恢复
        // （重载插件时 workspace 布局恢复先重建代码 tab，createEditor 时的首次
        // registerTmGrammarForMonaco 因 fence 未命中空手而归，之后没人再补——
        // 2026-10-29 主库实测：MagicPython 已启用但高亮仍是内置 Monarch）。
        // setTokensProvider fire change → 已打开的 model 自动重分词，无需重开文件。
        for (const g of ext.contributes?.grammars ?? []) {
          if (g.language)
            void registerTmGrammarForMonaco(g.language, { force: true }).catch((e) => {
              console.error(`[lgp-tm] re-register Monaco provider for ${g.language} failed:`, e);
            });
        }
      } else {
        unregisterGrammarFromExtension(ext);
        // 同步摘掉 Monaco provider，避免 fenceAlias 已删但陈旧 provider 永远生效
        for (const g of ext.contributes?.grammars ?? []) {
          if (g.language) disposeTmGrammarForMonaco(g.language);
        }
      }
      // 贡献点变化后按偏好重应用代码主题与图标主题（manager 已先加载好本扩展的
      // 贡献点再通知到这里）：装/启/恢复 → 可能切到扩展主题；禁用/卸载 → 回退内置。
      applyCodeThemePreference(this.settings.codeThemePref);
      activateIconThemeByPreference(this.settings.iconThemePref);
    });
    void ensureTmEngineReady().catch((e) => {
      // onig wasm 加载失败会让全部 TM 语法静默失效(回落 Prism/Monarch)——
      // 必须可见:CSP 挡 wasm-eval 时就是这里炸
      console.error('[lgp-tm] tm engine (onig wasm) init failed:', e);
    }).then(() => restoreAllExtensions(this));
    void loadOpLog(this);
    logOp(this, 'plugin.load', '', 'ok', `v${this.manifest.version}`);

    this.registerView(VIEW_TYPE_BLOCK_EDITOR, (leaf) => new BlockEditorView(leaf, this));
    this.registerView(VIEW_TYPE_TODO_PANEL, (leaf) => new TodoPanelView(leaf, this));
    this.registerView(VIEW_TYPE_BACKLINK_PANEL, (leaf) => new BacklinkPanelView(leaf, this, 'linked'));
    this.registerView(VIEW_TYPE_UNLINKED_PANEL, (leaf) => new BacklinkPanelView(leaf, this, 'unlinked'));
    this.registerView(VIEW_TYPE_TAG_PANEL, (leaf) => new TagPanelView(leaf, this));
    this.registerView(VIEW_TYPE_FLASHCARD_PANEL, (leaf) => new FlashcardPanelView(leaf, this));
    this.registerView(VIEW_TYPE_EXTERNAL_FILE, (leaf) => new ExternalFileView(leaf, this));
    this.registerView(VIEW_TYPE_EXTERNAL_CODE, (leaf) => new ExternalCodeView(leaf, this));
    // CodeDocView 是旧混合视图(已被 ExternalCodeView 的新混合引擎取代,不再是
    // 打开入口);保留注册只为恢复旧 workspace 布局里已存在的 leaf。
    this.registerView(VIEW_TYPE_CODE_DOC, (leaf) => new CodeDocView(leaf, this));
    this.registerView(VIEW_TYPE_EXTERNAL_BLOCK, (leaf) => new ExternalBlockView(leaf, this));
    this.registerView(VIEW_TYPE_CONTENT_SEARCH, (leaf) => new ContentSearchPanelView(leaf, this));
    this.registerView(VIEW_TYPE_RECENT_PANEL, (leaf) => new RecentPanelView(leaf, this));
    // 旧 workspace 兼容：2026-12-03 前这些视图以 logseq-* 落盘。只保留旧名的
    // 工厂用于恢复历史标签；新代码一律用 md-*，视图自身 getViewType() 也返回
    // 新类型，下一次保存布局即完成迁移。迁移期结束后可整段删除。
    for (const [legacyType, factory] of [
      ["logseq-todo-panel", (leaf: WorkspaceLeaf) => new TodoPanelView(leaf, this)],
      ["logseq-backlink-panel", (leaf: WorkspaceLeaf) => new BacklinkPanelView(leaf, this, 'linked')],
      ["logseq-unlinked-mentions-panel", (leaf: WorkspaceLeaf) => new BacklinkPanelView(leaf, this, 'unlinked')],
      ["logseq-tag-panel", (leaf: WorkspaceLeaf) => new TagPanelView(leaf, this)],
      ["logseq-flashcard-panel", (leaf: WorkspaceLeaf) => new FlashcardPanelView(leaf, this)],
      ["logseq-external-file", (leaf: WorkspaceLeaf) => new ExternalFileView(leaf, this)],
      ["logseq-external-code", (leaf: WorkspaceLeaf) => new ExternalCodeView(leaf, this)],
      ["logseq-code-doc", (leaf: WorkspaceLeaf) => new CodeDocView(leaf, this)],
      ["logseq-external-block", (leaf: WorkspaceLeaf) => new ExternalBlockView(leaf, this)],
      ["logseq-content-search", (leaf: WorkspaceLeaf) => new ContentSearchPanelView(leaf, this)],
      ["logseq-recent-panel", (leaf: WorkspaceLeaf) => new RecentPanelView(leaf, this)],
    ] as const) {
      this.registerView(legacyType, factory);
    }
    phase('views');

    // 库内 .code-workspace 等代码扩展名的注册**不在这里**做:宿主 onload 的
    // registerCodeFiles() 会按 TEXT_MOUNT_EXTENSIONS 派生的 DEFAULT_CODE_EXTENSIONS
    // 统一注册到本模块的 ExternalCodeView(用户指令 2026-10-25:库内库外同一
    // 编辑器)。这里再注册一遍是冗余,还抢在宿主前面占坑。

    // ---- 库外文件 opener 登记(2026-10-27 模块拆分)----
    // 库外文件的打开路由归 virtual-tree 模块(openExternalEntry);md/文本的编辑
    // 路线在本模块,按 virtual-tree openers.ts 的契约登记进去。virtual-tree 先于本
    // 模块引导(descriptor 顺序),它被禁用时 virtualTreeOf 为 null——库外 md/text
    // 没有编辑路线,原生路线(virtual-tree 自己的)不受影响。
    registerOpener({
      owner: 'logseq',
      route: 'markdown',
      open: async (_ctx, mount, node, opts) => {
        if (!isMarkdownFile(node.name)) return false;
        return this.openInBlockEditor(mount, node, opts);
      },
    });
    registerOpener({
      owner: 'logseq',
      route: 'code',
      open: async (_ctx, mount, node, opts) => {
        if (isMarkdownFile(node.name) || !isTextFileName(node.name)) return false;
        if (!opts?.forceCodeEditor && (await this.openInCodeDocView(mount, node, opts))) return true;
        return this.openInCodeEditor(mount, node, opts);
      },
    });
    registerOpener({
      owner: 'logseq',
      route: 'shim',
      open: async (_ctx, mount, node, opts) => {
        await this.openExternalInShimView(mount, node, opts);
        return true;
      },
    });
    this.register(() => removeOpeners('logseq'));

    // Recent-files tracking. `file-open` fires for every file the user lands
    // on, which is exactly the notion of "recent" the panel wants.
    this.registerEvent(
      this.app.workspace.on('file-open', (file) => {
        if (!file) return;
        this.settings.recentFiles = pushRecent(this.settings.recentFiles ?? [], file.path);
        void this.saveSettings();
        // daemon 模式：预取该文件块的引用反链（块引用徽章只读
        // daemonPrefetchedRefs 缓存，打开即预热，徽标不用等逐块 RPC）
        if (this.daemonIndex && !this.isIndexExcluded(file.path)) {
          void this.prefetchBlockRefs(file.path);
        }
      }),
    );

    // Native-view HTML img 相对 src 锚定（防库内同名劫持，见 features/nativeImgFix）
    registerNativeImgFix(this);
    // GitHub 风格 emoji shortcode 渲染（`:star2:` → 🌟）：渲染态后处理器 +
    // 编辑态 live-preview 装饰，见 features/emojiShortcodes。
    registerEmojiShortcodes(this);
    // 原生编辑器实时预览里补渲染引述块内的列表（`> - 项`）。阅读视图与块编辑器
    // 静态渲染本就正常，只有 Live Preview 缺这一层，见 features/quoteListRender。
    // 同文件另给引述列表项提供 foldService，直接复用 Obsidian 的折叠指示器/
    // 折叠态/`…` 占位，点击折叠行为与普通列表一致。
    // 引述块本身也提供折叠（首行指示器），并在光标离开时把引述内 pipe table
    // 渲染成阅读视图同款表格，见 features/quoteBlockRender。引述内的 `> # 标题`
    // 同样在 Live Preview 缺标题语义，这里补行/字符装饰（features/quoteHeadingRender）。
    this.registerEditorExtension([
      quoteListEditorExtension,
      quoteListFoldService,
      quoteTableExtension(this),
      quoteCodeBlockExtension(this),
      quoteBlockFoldService,
      quoteHeadingEditorExtension,
    ]);
    // `\(…\)` / `\[…\]` 公式渲染**不在这里注册**：正主是 latex-delimiter-renderer
    // 模块（宿主里单独一个开关），它自己注册实时预览与阅读模式两条路。本模块
    // 只负责那些「自己掌握源但没有 section 信息」的渲染面 —— 静态块、内嵌、
    // 闪卡、代码块前缀、库外文件 —— 通过 features/latexSource 转发。

    // Vault-wide ((block-id)) index。indexIgnoreBlacklist 命中的文件不进索引:
    // 备份/参考资料不吃索引内存(~99 万块 ≈ 250-300MB),反链面板也没有副本噪音。
    // 谓词直读设置(每次调用现取),设置热改后即时推送守护进程。
    //
    // 档位 2(2026-10-25):桌面 + sqliteIndexEnabled 时改走常驻内核——
    // tine-kernel.exe 独占 SQLite(FTS5),渲染进程只留小常驻缓存
    // (byId 池 ~90 块/标签/卡片),JS 堆 -160~190MB。
    const daemonMode = Platform.isDesktopApp && this.settings.sqliteIndexEnabled;
    if (daemonMode) {
      phase('pre-daemon');
      // 启动提速（2026-11-06）：daemon 客户端启动 ~1s（findNode 探测+ping）
      // 不阻塞界面——layout-ready 后台拉起，索引晚 ~1s 到位。消费方全走 ?.
      // 调用，空窗期语义 = 「无索引」，与 daemon-only 纪律一致。
      this.app.workspace.onLayoutReady(() => {
        void this.startDaemonIndex()
          .then((client) => {
            this.daemonIndex = client; // 赋值不能丢——丢了消费方全断(2026-11-07 实测)
            phase('daemon');
            if (client) {
              this.onIndexClientReady();
              void client.upsertFiles([]); // 触发一次 changed→缓存预热
            }
          })
          .catch(() => {});
      });
    }
    // 惰性索引（2026-12-13）：打开 Markdown 就把该文件插队索引；虚拟文档树 /
    // 原生文件管理器的 files-menu 右键补「索引当前文件/文件夹」。
    this.registerEvent(
      this.app.workspace.on('file-open', (file) => {
        if (file instanceof TFile) this.queueOpenFileIndex(file);
      }),
    );
    this.registerEvent(
      (this.app.workspace as unknown as {
        on(name: string, cb: (menu: Menu, files: TAbstractFile[]) => void): EventRef;
      }).on('files-menu', (menu, files) => {
        if (!Platform.isDesktopApp || this.settings.sqliteIndexEnabled === false) return;
        if (!Array.isArray(files) || files.length === 0) return;
        const first = files[0];
        const isFolder = first instanceof TFolder;
        const title =
          files.length > 1
            ? `索引所选 ${files.length} 项`
            : isFolder
              ? '索引当前文件夹（含子目录）'
              : '索引当前文件';
        menu.addItem((item) =>
          item
            .setTitle(title)
            .setIcon('database')
            .onClick(() => {
              void this.indexTargetsNow(files.map((f) => f.path), isFolder)
                .then((r) => new Notice(`索引完成：${r.files} 个文件 · ${r.ms}ms`))
                .catch((error) => new Notice(`索引失败：${error instanceof Error ? error.message : String(error)}`));
            }),
        );
      }),
    );
    // daemon-only(2026-10-25 用户指定「daemon 起不来时就不要索引」):内存
    // blockIndex 与渲染内 sqliteIndex 两层回落全部退役——索引要么在独立
    // 守护进程里,要么没有(旧兜底正是双启动 OOM 白屏的半个根源)。
    // daemon 起不来时 syncIndex=null,消费方(全是 ?. 调用)渲染空。
    this.app.workspace.onLayoutReady(() => {
      if (this.settings.pagePropsEditor === 'native') void this.resolveNativePropsCtor();
      this.convertOpenMarkdownLeaves();
      // 预热块内代码块的 Monaco 单例:延后一拍再建,不与启动期的布局/索引
      // 抢主线程(建实例是一次性的,晚 1.5s 不影响「第一次点进代码块」的体验)。
      if (this.settings.codeBlockPrewarm) {
        window.setTimeout(() => warmUpSharedBlockEditor(this), 1500);
      }
    });

    this.patchSetViewState();
    phase('patches');

    // Logseq-format page properties (file-top `key:: value` lines) are not
    // frontmatter, so Obsidian's metadata cache never sees them. Expose them
    // to other plugins by merging them into getFileCache's frontmatter —
    // the file format itself stays Logseq (no conversion).
    const mc = this.app.metadataCache as unknown as {
      getFileCache: (f: TAbstractFile) => CachedMetadata | null;
      getCache: (p: string) => CachedMetadata | null;
    };
    const origGetFileCache = mc.getFileCache.bind(mc);
    const origGetCache = mc.getCache.bind(mc);
    const mergeProps = (cache: CachedMetadata | null, path: string): CachedMetadata | null => {
      const props = getLogseqPageProps(path);
      if (!props) return cache;
      // Logseq-format page props surface as native frontmatter for other
      // plugins; the file itself stays Logseq (no conversion). Property values
      // that resolve to existing files also get synthetic frontmatterLinks —
      // plugins like abstract-folder build parent-child trees from those
      // (Obsidian's own parser only extracts links from real frontmatter).
      const fmLinks: NonNullable<CachedMetadata['frontmatterLinks']> = [];
      // Obsidian's list-type properties (tags/aliases/cssclasses) render as
      // multi-value editors expecting an ARRAY — a comma-separated Logseq
      // value merged as one string renders as a single broken chip. Split
      // them (full-width commas too); other keys keep their literal value.
      const LIST_KEYS = new Set(['tags', 'aliases', 'cssclasses', 'cssclass']);
      const fmValues: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) {
        if (LIST_KEYS.has(k) && typeof v === 'string' && /[，,]/.test(v)) {
          fmValues[k] = v.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        } else {
          fmValues[k] = v;
        }
        const dest = v ? this.app.metadataCache.getFirstLinkpathDest(v, path) : null;
        if (dest) {
          fmLinks.push({
            key: k,
            link: v,
            original: v,
          });
        }
      }
      return {
        ...cache,
        frontmatter: { ...(cache?.frontmatter ?? {}), ...fmValues, position: cache?.frontmatter?.position },
        ...(fmLinks.length > 0 ? { frontmatterLinks: [...(cache?.frontmatterLinks ?? []), ...fmLinks] } : {}),
      } as CachedMetadata;
    };
    mc.getFileCache = (file: TAbstractFile) => mergeProps(origGetFileCache(file), file.path);
    mc.getCache = (path: string) => mergeProps(origGetCache(path), path);
    this.register(() => {
      mc.getFileCache = origGetFileCache;
      mc.getCache = origGetCache;
    });
    // Debug handle for e2e verification (harmless).
    (window as unknown as { __lgDebug?: Record<string, unknown> }).__lgDebug = {
      pageProps: (path: string) => getLogseqPageProps(path),
      metadata: (path: string) => this.app.metadataCache.getCache(path)?.frontmatter ?? null,
    };


    // NATIVE slash menu (Logseq parity): an EditorSuggest that lists every
    // editor command (core + plugins + our built-ins) and triggers on `/`.
    this.slashSuggest = new NativeSlashSuggest(this);
    (this.app.workspace as unknown as { editorSuggest: { addSuggest(s: unknown): void; removeSuggest(s: unknown): void } }).editorSuggest.addSuggest(this.slashSuggest);
    this.register(() => (this.app.workspace as unknown as { editorSuggest: { removeSuggest(s: unknown): void } }).editorSuggest.removeSuggest(this.slashSuggest));
    // Take priority over the core slash-command suggest (when the user has it
    // enabled) inside the block editor: the trigger walks the registered
    // suggests in order, so ours must come first. It declines for non-block
    // editors, leaving the native editor's own menu untouched.
    const suggests = (this.app.workspace as unknown as { editorSuggest: { suggests?: unknown[] } }).editorSuggest.suggests;
    if (Array.isArray(suggests)) {
      const i = suggests.indexOf(this.slashSuggest);
      if (i > 0) {
        suggests.splice(i, 1);
        suggests.unshift(this.slashSuggest);
      }
    }
    registerSlashEditorCommands(this);
    // Wire the built-in slash items into the native suggest — without this
    // the suggest's built-in list is empty and the menu shows only registry
    // commands (whose order varies, so the cap could hide them entirely).
    setBuiltinSlashProvider(builtinSlashItems);

    // ---- 虚拟链接(fakelink/Virtual Linker 并入,2026-11-19) ----
    // 词库索引:metadataCache resolved(初始/全库解析完成)+ changed(单文件
    // 元数据变更)防抖重建;渲染态 postProcessor 在此注册,编辑态装饰在
    // createEditorExtensions 里挂 virtualLinkExtension。
    this.virtualLinkIndex = new VirtualLinkIndex(this);
    this.registerEvent(this.app.metadataCache.on('resolved', () => this.scheduleVirtualLinkRebuild()));
    this.registerEvent(this.app.metadataCache.on('changed', () => this.scheduleVirtualLinkRebuild()));
    // 词库索引只在功能开启时构建。默认关闭时原先仍会全库扫 5.5 万词条并建
    // Trie（数十万个节点）——空耗内存与启动时间；开启后由设置页/事件触发构建。
    if (this.settings.virtualLinksEnabled === true) void this.virtualLinkIndex.rebuild();
    registerVirtualLinks(this);

    // ---- Commands ----
    // In-page find / replace.
    //
    // These DO declare `hotkeys`, and that is the whole point — see the long
    // note in hotkeys.ts. An earlier version tried to catch Ctrl+F with a
    // CAPTURE-phase DOM listener on the view container. Probing a real
    // Obsidian showed that never works: Obsidian's own keymap listens on
    // `window` in the capture phase and calls `preventDefault()` first, so
    // the event is already `defaultPrevented` before it ever reaches us, and
    // it never even arrives at the container. Measured: a listener registered
    // LAST on window-capture still observed `defaultPrevented === true`.
    //
    // Declaring `hotkeys` hands the decision to Obsidian's keymap, which runs
    // first and dispatches our command directly. The DOM handler then must NOT
    // also claim these keys, or it would double-fire.
    this.registerView(VIEW_TYPE_TERMINAL, (leaf) => new TerminalView(leaf, this));

    this.addCommand({
      id: 'open-terminal',
      name: '打开终端',
      callback: () => this.activateTerminalView(),
    });

    this.addRibbonIcon(
      'terminal-square',
      '打开终端',
      () => this.activateTerminalView(),
    );

    this.addCommand({
      id: 'open-ext-market',
      name: '打开扩展市场',
      callback: () => this.extMarket.open(),
    });
    // 功能区图标入口（lucide package：与源侧市场卡片的默认扩展图标同源）
    this.addRibbonIcon('package', '打开扩展市场', () => this.extMarket.open());
    this.addCommand({
      id: CMD_FIND,
      name: 'Find in current file (outline)',
      hotkeys: [{ modifiers: ['Mod'], key: 'f' }],
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
        if (!view) return false;
        if (!checking) view.openSearch(false);
        return true;
      },
    });
    this.addCommand({
      id: CMD_REPLACE,
      name: 'Replace in current file (outline)',
      hotkeys: [{ modifiers: ['Mod'], key: 'h' }],
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
        if (!view) return false;
        if (!checking) view.openSearch(true);
        return true;
      },
    });
    this.addCommand({
      id: CMD_COLLAPSE_ALL,
      name: 'Toggle collapse all (outline)',
      // Ctrl+\ — routed through the keymap for the same reason as Ctrl+F: the
      // keymap wins the capture race, a DOM listener never sees the event.
      hotkeys: [{ modifiers: ['Mod'], key: '\\' }],
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
        if (!view) return false;
        if (!checking) view.toggleCollapseAll();
        return true;
      },
    });

    this.addCommand({
      id: 'open-with-native-editor',
      name: 'Open current file with the native editor',
      checkCallback: (checking) => {
        const leaf = this.app.workspace.getActiveViewOfType(BlockEditorView)?.leaf;
        if (!leaf) return false;
        if (!checking) this.switchToNative(leaf);
        return true;
      },
    });

    this.addCommand({
      id: 'open-with-block-editor',
      name: 'Open current file with the block editor',
      checkCallback: (checking) => {
        const leaf = this.app.workspace.activeLeaf;
        if (!leaf || leaf.view.getViewType() !== 'markdown') return false;
        if (!checking) void this.switchToBlockEditor(leaf);
        return true;
      },
    });

    // 桌面端没有移动端工具栏（CSS 只在 body.is-mobile 显示），默认只读开启时
    // 必须另给解锁入口，否则电脑打开的文件永远键不进字。命令同时覆盖块编辑器
    // 与代码编辑器两个视图；⋮ 菜单项也复用这个方法。
    this.addCommand({
      id: 'toggle-readonly',
      name: '切换只读/编辑',
      checkCallback: (checking) => {
        const active = this.app.workspace.activeLeaf?.view;
        const target =
          active instanceof BlockEditorView || active instanceof ExternalCodeView ? active : null;
        if (!target) return false;
        if (!checking) target.toggleReadOnlyFromCommand();
        return true;
      },
    });

    this.addCommand({
      id: 'rebuild-block-index',
      name: 'Rebuild block reference index',
      callback: () => {
        if (this.daemonIndex) {
          void this.daemonIndex.rebuild().then(() => new Notice('Block index rebuilt (daemon).'));
        } else {
          new Notice('索引内核未运行(daemon-only,无索引可重建)。');
        }
      },
    });

    this.addCommand({
      id: 'turbo-rebuild-block-index',
      name: 'Turbo rebuild the block index (max resources)',
      callback: () => void this.runTurbo('rebuild'),
    });

    this.addCommand({
      id: 'turbo-sync-block-index',
      name: 'Turbo sync the block index (incremental, max resources)',
      callback: () => void this.runTurbo('sync'),
    });

    this.addCommand({
      id: 'sync-sqlite-index',
      name: 'Sync the SQLite index with the vault files',
      checkCallback: (checking) => {
        if (!this.daemonIndex) return false;
        if (!checking) void this.daemonIndex.sync();
        return true;
      },
    });

    this.addCommand({
      id: 'index-active-file',
      name: '索引当前文件（补本地索引）',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!this.daemonIndex || !file || file.extension !== 'md') return false;
        if (!checking) {
          void this.indexTargetsNow([file.path], false)
            .then((r) => new Notice(`索引完成：${r.files} 个文件 · ${r.ms}ms`))
            .catch((error) => new Notice(`索引失败：${error instanceof Error ? error.message : String(error)}`));
        }
        return true;
      },
    });

    this.addCommand({
      id: 'index-all-markdown',
      name: '索引全部 Markdown（补本地索引）',
      checkCallback: (checking) => {
        if (!this.daemonIndex) return false;
        if (!checking) {
          void this.indexAllMarkdownNow()
            .then((r) => new Notice(`索引完成：${r.files} 个文件 · ${r.ms}ms`))
            .catch((error) => new Notice(`索引失败：${error instanceof Error ? error.message : String(error)}`));
        }
        return true;
      },
    });

    this.addCommand({
      id: 'rebuild-sqlite-index',
      name: 'Rebuild the SQLite index from markdown',
      checkCallback: (checking) => {
        if (!this.daemonIndex) return false;
        if (!checking) void this.daemonIndex.rebuild();
        return true;
      },
    });

    this.addCommand({
      id: 'show-operation-log',
      name: 'Show the operation log (sync/write trail)',
      callback: () => new OpLogModal(this).open(),
    });

    this.addCommand({
      id: 'restore-backup',
      name: 'Restore this file from an automatic backup',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== 'md') return false;
        if (!checking) new BackupRestoreModal(this, file).open();
        return true;
      },
    });

    this.addCommand({
      id: 'browse-all-backups',
      name: 'Browse all automatic backups',
      callback: () => new BackupRestoreModal(this).open(),
    });

    // Supertags: apply/remove the supertag of the block's own PAGE. The page's
    // own properties ARE the field template, so a block that lives on a
    // supertag page is already an instance of it — this materializes the
    // inherited fields onto the focused block.
    const supertagCmd = (id: string, label: string, run: (v: BlockEditorView) => boolean) => {
      this.addCommand({
        id,
        name: label,
        checkCallback: (checking) => {
          const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
          if (!view) return false;
          const path = view.file?.path;
          if (!path || !this.syncIndex?.supertagDef(path)) return false;
          if (!checking) run(view);
          return true;
        },
      });
    };
    supertagCmd('apply-supertag', 'Apply this page\'s supertag to the focused block', (v) =>
      v.applySupertag(v.file?.path ?? ''),
    );
    supertagCmd('remove-supertag', 'Remove this page\'s supertag from the focused block', (v) =>
      v.removeSupertag(v.file?.path ?? ''),
    );

    this.addCommand({
      id: 'prolog-query-builder',
      name: 'Build a Prolog query (visual builder)',
      callback: () => new PrologQueryBuilderModal(this).open(),
    });

    this.addCommand({
      id: 'insert-prolog-query',
      name: 'Insert an empty Prolog query block',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
        if (!view?.file) return false;
        if (!checking) view.insertTopLevelBlock(prologTemplate(), 'raw');
        return true;
      },
    });

    this.addCommand({
      id: 'open-todo-panel',
      name: 'Open the tasks panel',
      callback: () => void this.activatePanel(VIEW_TYPE_TODO_PANEL),
    });

    this.addCommand({
      id: 'open-backlink-panel',
      name: 'Open the linked references panel',
      callback: () => void this.activatePanel(VIEW_TYPE_BACKLINK_PANEL),
    });

    this.addCommand({
      id: 'open-unlinked-mentions-panel',
      name: 'Open the unlinked references panel',
      callback: () => void this.activatePanel(VIEW_TYPE_UNLINKED_PANEL),
    });

    this.addCommand({
      id: 'open-flashcard-panel',
      name: 'Review flashcards',
      callback: () => void this.activatePanel(VIEW_TYPE_FLASHCARD_PANEL),
    });

    this.addCommand({
      id: 'open-today-journal',
      name: "Open today's journal",
      callback: () => void openJournal(this),
    });

    // Logseq md parity: prev/next day journal navigation.
    const journalNav = (id: string, name: string, days: number): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
          if (!view) return false;
          if (!checking) void view.openAdjacentJournal(days);
          return true;
        },
      });
    };
    journalNav('open-prev-journal', 'Open previous daily note', -1);
    journalNav('open-next-journal', 'Open next daily note', 1);

    // Logseq md parity: global collapse / expand.
    const collapseCmd = (id: string, name: string, run: (v: BlockEditorView) => void): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
          if (!view) return false;
          if (!checking) run(view);
          return true;
        },
      });
    };
    collapseCmd('collapse-all', 'Collapse all blocks', (v) => v.collapseAll());
    collapseCmd('expand-all', 'Expand all blocks', (v) => v.expandAll());
    collapseCmd('toggle-collapse-all', 'Toggle collapse / expand all (Ctrl+\\)', (v) => v.toggleCollapseAll());

    this.addCommand({
      id: 'open-tag-panel',
      name: 'Open the tags panel',
      callback: () => void this.activatePanel(VIEW_TYPE_TAG_PANEL),
    });

    this.addCommand({
      id: 'search-blocks',
      name: 'Search blocks across the vault',
      callback: () => new BlockSearchModal(this.app, this).open(),
    });

    // ---------- Content search (port of siyuan-editor's search panel) ----------
    this.addCommand({
      id: 'open-content-search',
      name: 'Search file contents across the vault',
      callback: () => void this.activatePanel(VIEW_TYPE_CONTENT_SEARCH),
    });
    this.addCommand({
      id: 'content-search-selection',
      name: 'Search file contents for the selection',
      checkCallback: (checking) => {
        const sel = window.getSelection()?.toString().trim();
        if (!sel) return false;
        if (checking) return true;
        void (async () => {
          await this.activatePanel(VIEW_TYPE_CONTENT_SEARCH);
          const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_CONTENT_SEARCH)[0]?.view;
          if (view instanceof ContentSearchPanelView) {
            view.setQuery(sel);
            view.focusQuery();
            await view.run();
          }
        })();
        return true;
      },
    });

    // ---------- Recent files ----------
    this.addCommand({
      id: 'open-recent-panel',
      name: 'Open the recent files panel',
      callback: () => void this.activatePanel(VIEW_TYPE_RECENT_PANEL),
    });

    // ---------- Office / image viewers ----------
    this.addCommand({
      id: 'open-in-office-view',
      name: 'Reopen this file in the Office previewer',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (checking) return true;
        void this.openInView(VIEW_TYPE_OFFICE, file);
        return true;
      },
    });
    this.addCommand({
      id: 'open-in-image-view',
      name: 'Open this image in the enhanced viewer',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !isImageFile(file.name)) return false;
        if (checking) return true;
        void this.openInView(VIEW_TYPE_IMAGE, file);
        return true;
      },
    });
    this.addCommand({
      id: 'open-in-video-view',
      name: 'Open this video in the video player',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !isVideoFile(file.name)) return false;
        if (checking) return true;
        void this.openInView(VIEW_TYPE_VIDEO, file);
        return true;
      },
    });

    // File-explorer context menu: the "open with" entries plus the two new
    // viewers. Registered as an event so Obsidian owns the menu's lifetime.
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (file instanceof TFile) {
          menu.addSeparator();
          addOpenWithMenuItems(this.app, file, menu, virtualTreeOf(this.app)?.settings.openWithApps ?? []);
          if (isImageFile(file.name)) {
            menu.addItem((item) =>
              item
                .setTitle('在增强图片查看器中打开')
                .setIcon('image' as never)
                .onClick(() => void this.openInView(VIEW_TYPE_IMAGE, file)),
            );
          }
          if (isVideoFile(file.name)) {
            menu.addItem((item) =>
              item
                .setTitle('在视频播放器中打开')
                .setIcon('play' as never)
                .onClick(() => void this.openInView(VIEW_TYPE_VIDEO, file)),
            );
          }
          if (virtualTreeOf(this.app)?.settings.officeViewerEnabled !== false && OFFICE_EXTENSIONS.includes(file.extension.toLowerCase())) {
            menu.addItem((item) =>
              item
                .setTitle('用 Office 预览器打开')
                .setIcon('file-text' as never)
                .onClick(() => void this.openInView(VIEW_TYPE_OFFICE, file)),
            );
          }
          // 库内文本文件(Obsidian 没有应用内编辑器,默认只能丢给系统)给一个
          // 代码编辑器入口——与库外「同一文件同一编辑器」对齐(用户指令
          // 2026-10-25:Code.code-workspace 类型文件)。md 有块编辑器、canvas
          // 有自己的视图,不在此列。
          if (
            isTextFileName(file.name) &&
            !isMarkdownFile(file.name) &&
            file.extension.toLowerCase() !== 'canvas'
          ) {
            menu.addItem((item) =>
              item
                .setTitle('用代码编辑器打开')
                .setIcon('code' as never)
                .onClick(() => void this.openVaultFileInCodeEditor(file)),
            );
            // 复制 wikilink(尊重用户链接风格设置,timecodeRefs 同款链路)——
            // 贴进笔记即可链接代码文件;行锚版(#L42)在代码编辑器的行号右键里。
            menu.addItem((item) =>
              item
                .setTitle('复制链接')
                .setIcon('link' as never)
                .onClick(async () => {
                  try {
                    const source =
                      this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ?? '';
                    const link = this.app.fileManager.generateMarkdownLink(file, source, '', '');
                    await navigator.clipboard.writeText(link);
                    new Notice(`已复制 ${file.name} 的链接`);
                  } catch {
                    // 无焦点窗口 navigator 剪贴板被拒 → Electron clipboard 兜底
                    try {
                      const source =
                        this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ?? '';
                      const link = this.app.fileManager.generateMarkdownLink(file, source, '', '');
                      electronClipboard.writeText(link);
                      new Notice(`已复制 ${file.name} 的链接`);
                    } catch (e) {
                      new Notice(`复制失败:${String(e).slice(0, 80)}`);
                    }
                  }
                }),
            );
          }
        }
      }),
    );

    this.addCommand({
      id: 'open-block-graph',
      name: 'Open the block reference graph',
      callback: () => new BlockGraphModal(this).open(),
    });

    const pageSearchCmd = (id: string, name: string, withReplace: boolean): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          const v = this.app.workspace.getActiveViewOfType(BlockEditorView);
          if (!v) return false;
          if (!checking) v.openSearch(withReplace);
          return true;
        },
      });
    };
    pageSearchCmd('find-in-page', 'Find in page (block editor)', false);
    pageSearchCmd('replace-in-page', 'Find and replace in page (block editor)', true);

    // ---- Status bar: source-mode & native-editor toggles ----
    this.buildStatusBar();

    // ---- Block commands (act on the focused block of the active editor) ----
    const blockCmd = (
      id: string,
      name: string,
      can: (v: BlockEditorView) => boolean,
      run: (v: BlockEditorView) => void,
    ): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          const v = this.app.workspace.getActiveViewOfType(BlockEditorView);
          if (!v || !can(v)) return false;
          if (!checking) run(v);
          return true;
        },
      });
    };

    blockCmd(
      'zoom-in-block',
      'Focus (zoom in on) the focused block',
      (v) => !!v.focusedBlock,
      (v) => v.focusedBlock && v.zoomIn(v.focusedBlock),
    );
    blockCmd('zoom-out-block', 'Zoom out one level', (v) => !!v.zoomedBlock, (v) => v.zoomOut());
    blockCmd(
      'toggle-collapse-block',
      'Toggle collapse on the focused block',
      (v) => !!v.focusedBlock && v.focusedBlock.children.length > 0,
      (v) => v.focusedBlock && v.toggleCollapse(v.focusedBlock),
    );
    blockCmd(
      'cycle-todo-block',
      'Cycle TODO state of the focused block',
      (v) => !!v.focusedBlock && v.focusedBlock.kind === 'list',
      (v) => v.focusedBlock && v.toggleMarker(v.focusedBlock),
    );
    // Mod+L 插入链接(og :editor/insert-link parity,2026-11-19):作用于
    // 当前聚焦块的 CM 视图,命令面板可寻(键位在 createBlockKeymap)。
    blockCmd(
      'insert-link',
      'Insert link (empty selection: [](); wraps selection as [text](url))',
      (v) => !!v.focusedView,
      (v) => v.focusedView && insertLinkCommand(v.focusedView),
    );

    this.addRibbonIcon('list-tree', 'Open with block editor / native editor', () => {
      const active = this.app.workspace.activeLeaf;
      if (!active) return;
      if (active.view instanceof BlockEditorView) this.switchToNative(active);
      else if (active.view.getViewType() === 'markdown') void this.switchToBlockEditor(active);
    });

    this.addRibbonIcon('calendar-day', "Open today's journal", () => void openJournal(this));
  }

  /**
   * 跨插件公开 API:用本插件的 logseq 风格块编辑器渲染管线,把一段
   * markdown 渲染进 container 并支持就地编辑(可关)。
   *
   * 返回 FragmentHost(一个 Component):调用方把它挂进自己的组件树
   * (addChild)或在不复用时 destroy(),即可随宿主视图回收 DOM 与监听。
   * 编辑提交(块文本落模型/结构变化)时触发 opts.onContentChange,参数是
   * 序列化后的 markdown —— 外部把它写回自己的存储(如 notebook 单元格)。
   */
  renderMarkdownFragment(container: HTMLElement, md: string, opts: FragmentOptions = {}): FragmentHost {
    const host = new FragmentHost(this, container, opts);
    host.setMarkdown(md);
    return host;
  }

  onunload(): void {
    // 惰性索引队列：先停定时器，避免卸载后还去 upsert 已断连的内核。
    if (this.lazyIndex.timer !== null) window.clearTimeout(this.lazyIndex.timer);
    this.lazyIndex.timer = null;
    if (this.lazyOpenTimer !== null) window.clearTimeout(this.lazyOpenTimer);
    this.lazyOpenTimer = null;
    this.lazyOpenPending.clear();

    // 守护进程收尾:先停事件再 dispose(退出流会把 in-flight 请求全 reject)。
    this.daemonIndex?.dispose();
    this.daemonIndex = null;

    // 块内代码块的 Monaco 单例常驻在 body 的隐藏池里,不显式销毁会随插件
    // 禁用/重载泄漏(外部代码视图的实例由各自的 view 自己 dispose)。
    // disposeMonaco/shutdownAllLsp 已随 code-editor 模块拆出（Step B）：
    // monaco 运行时与 LSP 子进程由 code-editor 自己的 onunload 释放，
    // 本模块禁用时它们保持独立启停，不再在此代管。
    shutdownPtyHelper();
    logOp(this, 'plugin.unload', '', 'ok');
    // Flush pending log records before the adapter access goes away.
    void flushOpLog(this);
    // Restore the patched method...
    if (this.origSetViewState) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (WorkspaceLeaf.prototype as any).setViewState = this.origSetViewState;
      this.origSetViewState = null;
    }
    // ...and put every block-editor leaf back to the native markdown view.
    // NOTE: leaf.getViewState() (leaf level, wraps the file under `state`) —
    // NOT view.getState(), which returns the flat view-level record.
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOCK_EDITOR)) {
      const file = (leaf.getViewState().state as { file?: string } | undefined)?.file;
      if (file) {
        void leaf.setViewState({ type: 'markdown', state: { file }, active: true } as ViewState);
      }
    }
    // Detach plugin-owned side panels.
    for (const vt of [VIEW_TYPE_TODO_PANEL, VIEW_TYPE_BACKLINK_PANEL, VIEW_TYPE_UNLINKED_PANEL, VIEW_TYPE_TAG_PANEL, VIEW_TYPE_FLASHCARD_PANEL]) {
      for (const leaf of this.app.workspace.getLeavesOfType(vt)) leaf.detach();
    }
  }

  /** 已扫描到的环境缓存(设置面板与运行路径共用)。 */
  private pyEnvs: PythonEnv[] | null = null;

  /** 发现环境(含仓库内的 venv);结果缓存,设置面板可强制刷新。 */
  discoveredPythonEnvs(force = false): PythonEnv[] {
    if (!force && this.pyEnvs) return this.pyEnvs;
    const roots: string[] = [];
    const base = (this.app.vault.adapter as unknown as { basePath?: string }).basePath;
    if (base) roots.push(base);
    this.pyEnvs = discoverPythonEnvs(roots);
    return this.pyEnvs;
  }

  /** 异步补版本号(不阻塞:列表先出,版本后到)。 */
  async refreshPythonEnvs(): Promise<void> {
    this.discoveredPythonEnvs(true);
    this.pyEnvs = await probeVersions(this.pyEnvs ?? []);
    this.applyPythonEnv();
  }

  /** 按设置决定当前生效的环境。自定义路径 > 下拉选择 > 自动探测。 */
  applyPythonEnv(): void {
    const custom = this.settings.pythonEnvCustomPath.trim();
    if (custom) {
      setActivePythonEnv({ id: custom, name: `${custom} (自定义)`, cmd: custom, args: [], kind: 'system' });
      return;
    }
    const id = this.settings.pythonEnvId;
    if (id) {
      const hit = this.discoveredPythonEnvs().find((e) => e.id === id);
      if (hit) {
        setActivePythonEnv(hit);
        return;
      }
    }
    setActivePythonEnv(null);
  }

  activePythonEnvLabel(): string {
    const env = getActivePythonEnv();
    if (!env) return '当前:自动探测';
    return `当前:${env.name}${env.version ? ' · ' + env.version : ''} — ${env.cmd}`;
  }

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Record<string, unknown> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, raw);
    // 双链提示权重规则（逐行 权重:正则）——links.ts parseLinkWeightRules 消费
    this.settings.linkWeightPatterns = Array.isArray(raw?.linkWeightPatterns)
      ? (raw!.linkWeightPatterns as unknown[]).filter((p): p is string => typeof p === 'string')
      : [];
    // 旧单开关迁移：仅当 data.json 里确实持久化过 refsDefaultCollapsed、
    // 且两个新开关都未持久化时，才让两者跟随旧值（之后以各自开关为准）。
    // 没有任何 refs 键的全新配置走 DEFAULT_SETTINGS——Unlinked references
    // 在大库上是全库线性扫描，默认折叠（见 types.ts 注释）。
    if (raw && raw.refsDefaultCollapsed !== undefined
        && raw.refsLinkedDefaultCollapsed === undefined && raw.refsUnlinkedDefaultCollapsed === undefined) {
      const legacy = raw.refsDefaultCollapsed === true;
      this.settings.refsLinkedDefaultCollapsed = legacy;
      this.settings.refsUnlinkedDefaultCollapsed = legacy;
    }
    // Sanitize numeric settings from older/corrupt data files.
    const d = Number(this.settings.saveDebounceMs);
    if (!Number.isFinite(d) || d < 0) this.settings.saveDebounceMs = DEFAULT_SETTINGS.saveDebounceMs;
    if (typeof this.settings.excludedFolders !== 'string') this.settings.excludedFolders = '';
    // 索引忽略名单（2026-11-28）：数组清洗；旧的「索引排除的文件夹」是一次性
    // 迁移来源——目录前缀语义换成等价的锚定正则（`^backups(/|$)`），迁移后删键。
    const legacyIndexFolders =
      typeof (raw as { indexExcludedFolders?: unknown } | null)?.indexExcludedFolders === 'string'
        ? String((raw as { indexExcludedFolders: string }).indexExcludedFolders)
        : '';
    const ignore = normalizeIgnoreConfig({
      blacklist: (this.settings as { indexIgnoreBlacklist?: unknown }).indexIgnoreBlacklist,
      whitelist: (this.settings as { indexIgnoreWhitelist?: unknown }).indexIgnoreWhitelist,
    });
    if (legacyIndexFolders.trim()) {
      for (const p of legacyFolderListToPatterns(legacyIndexFolders)) {
        if (!ignore.blacklist.includes(p)) ignore.blacklist.push(p);
      }
    }
    this.settings.indexIgnoreBlacklist = ignore.blacklist;
    this.settings.indexIgnoreWhitelist = ignore.whitelist;
    // Object.assign 会把旧键带进设置对象，删掉避免下次保存又写回 data.json。
    delete (this.settings as unknown as Record<string, unknown>).indexExcludedFolders;
    // Take-over scope defaults to 'all' so pre-scope configs keep the old behavior.
    if (this.settings.scopeMode !== 'all' && this.settings.scopeMode !== 'folders') {
      this.settings.scopeMode = 'all';
    }
    if (typeof this.settings.includedFolders !== 'string') this.settings.includedFolders = '';
    if (typeof this.settings.journalFolder !== 'string') this.settings.journalFolder = '';
    if (typeof this.settings.journalFormat !== 'string') this.settings.journalFormat = '';
    if (typeof this.settings.journalTemplate !== 'string') this.settings.journalTemplate = '';
    if (typeof this.settings.pythonEnvId !== 'string') this.settings.pythonEnvId = '';
    if (typeof this.settings.pythonEnvCustomPath !== 'string') this.settings.pythonEnvCustomPath = '';
    if (typeof this.settings.codeThemePref !== 'string') this.settings.codeThemePref = '';
    if (typeof this.settings.iconThemePref !== 'string') this.settings.iconThemePref = '';
    // Heading numbers (batch 24): boolean + format id (unknown ids fall back at render).
    if (typeof this.settings.headingNumberEnabled !== 'boolean') this.settings.headingNumberEnabled = false;
    if (typeof this.settings.headingNumberFormat !== 'string' || this.settings.headingNumberFormat === '') this.settings.headingNumberFormat = 'decimal-hierarchical';
    this.applyPythonEnv();
    if (typeof this.settings.customTemplateVars !== 'string') this.settings.customTemplateVars = '';
    // Shortcut groups: a config written before these settings existed has no
    // `shortcuts` key at all, and must keep stock Logseq behavior.
    this.settings.shortcuts = shortcutOverridesFrom(
      (this.settings as { shortcuts?: unknown }).shortcuts,
    );
    this.settings.backupsEnabled = this.settings.backupsEnabled !== false;
    this.settings.opLogEnabled = this.settings.opLogEnabled !== false;
    // Guide-line fold/unfold depths: non-negative int, 0 = all levels.
    const clampLevels = (v: number) => {
      const n = Number(v);
      return Number.isInteger(n) && n >= 0 ? Math.min(n, 99) : 0;
    };
    this.settings.guideLineCollapseLevels = clampLevels(this.settings.guideLineCollapseLevels);
    this.settings.guideLineExpandLevels = clampLevels(this.settings.guideLineExpandLevels);
    if (this.settings.pagePropsEditor !== 'native') this.settings.pagePropsEditor = 'logseq';
    // Per-page linked-reference filters: absent in every pre-filter config, and
    // each entry is sanitized (data.json is user-editable).
    const rawFilters = (this.settings as { refFilters?: unknown }).refFilters;
    const filters: BlockEditorSettings['refFilters'] = {};
    if (rawFilters && typeof rawFilters === 'object') {
      for (const [path, f] of Object.entries(rawFilters as Record<string, unknown>)) {
        const clean = refFilterFrom(f);
        if (isRefFilterActive(clean)) filters[path] = clean;
      }
    }
    this.settings.refFilters = filters;
    this.settings.sqliteIndexEnabled = this.settings.sqliteIndexEnabled !== false;
    this.settings.sqlitePersist = this.settings.sqlitePersist !== false;
    this.settings.sqliteAutoSync = this.settings.sqliteAutoSync !== false;
    // 惰性索引（2026-12-13）：默认开（types.ts DEFAULT_SETTINGS）；只有显式
    // false 的老配置才关闭。批大小 10~500，坏值回默认 40。
    this.settings.lazyIndexEnabled = this.settings.lazyIndexEnabled !== false;
    const lazyBatch = Number(this.settings.lazyIndexBatchSize);
    this.settings.lazyIndexBatchSize = Number.isFinite(lazyBatch)
      ? Math.min(500, Math.max(10, Math.round(lazyBatch)))
      : DEFAULT_SETTINGS.lazyIndexBatchSize;
    this.settings.externalCodeWrap = this.settings.externalCodeWrap !== false;
    // 编辑器设置:settings.json 是唯一存储(<configDir>/plugins/<dir>/settings.json),
    // 缺失即按默认创建。旧「代码编辑器自动换行」开关迁移:首次创建 settings.json
    // 时,若 data.json 里用户明确关过换行(externalCodeWrap === false),把
    // wordWrap:'off' 播种进去 —— 此后 data.json 里的 externalCodeWrap 不再被读取。
    initEditorSettingsStore(this);
    const editorSettings = loadEditorSettings(this);
    if (editorSettings.created && this.settings.externalCodeWrap === false) {
      saveEditorSettings({ ...editorSettings.settings, wordWrap: 'off' });
    }
    this.settings.lspEnabled = this.settings.lspEnabled !== false;
    if (!Array.isArray(this.settings.lspServers)) this.settings.lspServers = [];
    // 提示栏默认关闭（2026-11-26）：老配置被 loadSettings 回写过
    // externalBanner:true，分不清是旧默认值还是用户显式选择。一次性迁移：
    // 首次带新代码启动强制关并落标记；此后手动开/关都忠实保留。
    if (this.settings.externalBannerDefaultOffMigrated !== true) {
      this.settings.externalBanner = false;
      this.settings.externalBannerDefaultOffMigrated = true;
    }
    if (typeof this.settings.externalBanner !== 'boolean') {
      this.settings.externalBanner = DEFAULT_SETTINGS.externalBanner;
    }
    // 底部引用区默认关闭（2026-11-26）：同提示栏，老配置被回写过 true，
    // 一次性迁移到 false 并落标记；此后用户手动开/关都忠实保留。
    if (this.settings.pageReferencesDefaultOffMigrated !== true) {
      this.settings.pageReferencesEnabled = false;
      this.settings.pageReferencesDefaultOffMigrated = true;
    }
    if (typeof this.settings.pageReferencesEnabled !== 'boolean') {
      this.settings.pageReferencesEnabled = DEFAULT_SETTINGS.pageReferencesEnabled;
    }
    // 默认只读：新装/升级用户取 DEFAULT_SETTINGS(true)，老配置里若手写了
    // 非布尔值也收敛回布尔（避免 undefined 被当成「开」而误锁）。
    if (typeof this.settings.defaultReadOnly !== 'boolean') {
      this.settings.defaultReadOnly = DEFAULT_SETTINGS.defaultReadOnly;
    }
    // Absent in every pre-toggle config → the affordance stays visible.
    this.settings.addBlockAffordance = this.settings.addBlockAffordance !== false;
    // Same deal: absent → the hover decorations (line + plus) keep floating in.
    this.settings.addBlockMarks = this.settings.addBlockMarks !== false;

    this.settings.recentFiles = Array.isArray(this.settings.recentFiles)
      ? this.settings.recentFiles.filter((p): p is string => typeof p === 'string').slice(0, 60)
      : [];
    this.settings.contentSearch = contentSearchFrom(this.settings.contentSearch);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /**
   * Re-render every open block editor.
   *
   * Needed by settings that change how a block is RENDERED rather than what it
   * contains — turning the fold caret on/off, or hiding a property — where a
   * re-parse would be wrong (the markdown did not change) and leaving the view
   * stale would be a lie about the current settings.
   */
  refreshAllViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOCK_EDITOR)) {
      const view = leaf.view as BlockEditorView | null;
      if (view && typeof view.rerender === 'function') view.rerender();
    }
  }

  /** 虚拟链接词库防抖重建(fakelink 并入;settings 变更/右键排除词共用)。 */
  scheduleVirtualLinkRebuild(): void {
    if (this.settings.virtualLinksEnabled !== true) {
      this.virtualLinkIndex?.clear();
      return;
    }
    this.virtualLinkIndex?.scheduleRebuild();
  }

  // ------------------------------------------------------------------
  // Take-over patch
  // ------------------------------------------------------------------

  isExcluded(file: string): boolean {
    return pathInFolders(file, parseFolderList(this.settings.excludedFolders));
  }

  /** daemon 模式:订阅索引变更(与 blockIndex.onRebuild 同语义)。 */
  onDaemonIndexChange(cb: () => void): () => void {
    this.daemonIndexListeners.add(cb);
    return () => {
      this.daemonIndexListeners.delete(cb);
    };
  }

  /**
   * 统一的同步索引访问面(消费方用):daemon 模式返回客户端(小缓存同步 API),
   * 否则返回内存 blockIndex。两者同形(withIds/get/allTags/allCards/supertag*)。
   */
  /** 组装并启动守护进程索引客户端(桌面 + sqliteIndexEnabled)。失败返回 null——
   *  daemon-only:没有第二层索引兜底,失败即「无索引」。 */
  private async startDaemonIndex(): Promise<BlockIndexDaemonClient | null> {
    const client = new BlockIndexDaemonClient({
      app: this.app,
      pluginDir: this.manifest.dir ?? '',
      dbPath: this.sqliteDbPath,
      findNode: findNodeExe,
      ignore: () => this.indexIgnoreConfig(),
      onChange: () => this.notifyBlockIndexConsumers(),
      kernelResident: this.settings.kernelResident !== false,
      kernelTray: this.settings.kernelTray === true,
      // 库外内容倒排索引开关(getter:热改后 pushRuntimeConfig 即时推送内核)
      extFtsEnabled: () => this.settings.contentSearch.extFtsEnabled !== false,
      // 惰性索引（2026-12-13）：true 时客户端不跑启动全库 turboSync。
      lazyIndex: () => this.settings.lazyIndexEnabled === true,
      obsidianExe: process.execPath,
      // 内核托盘「退出内核并退出 Obsidian」（2026-11-28）：内核广播 quitApp
      // → 这里走宿主自己的 Quit 流程（保存拦截/提示照常）。
      onQuitRequest: () => this.quitHostFromKernel(),
    });
    try {
      await client.start();
      forwardVaultEvents(this, client);
      return client;
    } catch (e) {
      console.warn('[logseq] index daemon failed to start (no fallback index):', e);
      client.dispose();
      return null;
    }
  }

  /**
   * 宿主退出请求（内核托盘「退出内核并退出 Obsidian」，2026-11-28）：内核是
   * 独立进程，只能经 SSE 广播 quitApp，由这里真正退出 Obsidian。
   *
   * 落地方式（2026-11-28 实测钉版 1.15）：Obsidian **没有** `app:quit` 命令
   * （app: 前缀里只有 go-back/reload/settings 等，Quit 只在原生菜单），所以
   * 走 Electron `remote.app.quit()`——与菜单 Quit 同一条 before-quit /
   * workspace 'quit' 链路，save-control 的保存三选一与多库退出协调照常生效。
   * remote 拿不到（未来 Electron 移除 remote）时回落关当前窗口。
   */
  /**
   * 顶栏退出菜单「关闭 Obsidian 和内核」（2026-11-29 用户）：宿主发起的完整退出。
   * 经内核 exitAll op 走托盘第 5 项同一条链路（广播 quitApp → 宿主正常退出 →
   * 内核等断连后 gracefulStop）；内核不在/未启用时退化为只退宿主。
   */
  async closeHostAndKernel(): Promise<void> {
    if (Platform.isMobileApp) return;
    const client = this.daemonIndex;
    if (client) {
      const res = await client.exitAll();
      if (res?.ok) return; // 内核已接管：quitApp 广播会回调 quitHostFromKernel
    }
    // 内核没应答（旧内核、连接已断、或 op 不认识）时菜单语义不能打折：
    // 直接按 discovery 里的 pid 收掉内核，再退宿主，别把它留在后台。
    this.killKernelByDiscovery();
    this.quitHostFromKernel();
  }

  /** 兜底停内核：discovery 文件记着内核 pid（stop 标记为 true 说明已在停）。 */
  private killKernelByDiscovery(): void {
    try {
      const req = (window as unknown as { require?: (m: string) => unknown }).require;
      const fs = req?.('fs') as { readFileSync?: (p: string, enc: string) => string } | undefined;
      if (!fs?.readFileSync) return;
      const raw = fs.readFileSync(discoveryPath(this.sqliteDbPath), 'utf8');
      const info = JSON.parse(raw) as { pid?: number; stopping?: boolean };
      if (info.stopping === true) return; // 内核自己已经在收尾
      const pid = info.pid;
      if (typeof pid !== 'number' || pid <= 0) return;
      const kill = (globalThis as { process?: { kill?: (p: number) => void } }).process?.kill;
      kill?.(pid);
    } catch {
      /* 内核可能已退/没有 discovery：交回宿主退出即可 */
    }
  }

  quitHostFromKernel(): void {
    if (Platform.isMobileApp) return;
    try {
      const electron = (window as unknown as {
        require?: (m: string) => { remote?: { app?: { quit?: () => void } } };
      }).require?.('electron');
      if (typeof electron?.remote?.app?.quit === 'function') {
        electron.remote.app.quit();
        return;
      }
    } catch {
      /* 无 electron/remote → 关窗 */
    }
    try {
      window.close();
    } catch {
      /* 无路可走：保持运行，用户可手动退出 */
    }
  }

  get syncIndex(): {
    withIds(): import('./index/blockIndex').IndexedBlock[];
    get(id: string): import('./index/blockIndex').IndexedBlock | null;
    allTags(): string[];
    allCards(): import('./index/blockIndex').CardEntry[];
    supertagRegistry(): Map<string, import('./features/supertags').SupertagDef>;
    supertagDef(name: string): import('./features/supertags').SupertagDef | null;
    supertagInstances(tag: string): import('./index/blockIndex').IndexedBlock[];
    onRebuild(cb: () => void): () => void;
    readonly version: number;
    buildAll(): Promise<void>;
    allBlocks(): import('./index/blockIndex').IndexedBlock[];
    backlinksTo(path: string): import('./index/blockIndex').BacklinkEntry[];
    refsToBlock(id: string): import('./index/blockIndex').BacklinkEntry[];
    unlinkedMentions(query: string): import('./index/blockIndex').IndexedBlock[];
    tasksByMarker(marker: string): import('./index/blockIndex').IndexedBlock[];
    prewarmSignatures(): void;
  } | null {
    // daemon 客户端没有 onRebuild(监听器住在 plugin 上)——包一层同形适配。
    // 内存 BlockIndex 已退役（永不构造）——无 daemon 时门面为 null。
    const d = this.daemonIndex;
    if (!d) return null;
    return {
      withIds: () => d.withIds(),
      get: (id: string) => d.get(id),
      allTags: () => d.allTags(),
      allCards: () => d.allCards(),
      supertagRegistry: () => d.supertagRegistry(),
      supertagDef: (name: string) => d.supertagDef(name),
      supertagInstances: (tag: string) => d.supertagInstancesCached(tag),
      tasksByMarker: (marker: string) => d.tasksByMarkerCached(marker),
      onRebuild: (cb: () => void) => this.onDaemonIndexChange(cb),
      // 消费方（TODO 面板刷新/闪卡重建）→ 内核 rebuild RPC
      buildAll: () => {
        void d.rebuild().catch(() => {});
      },
      // 内核 withIds = 全量 id 块集(2026-11-21 prolog 链路重写:BLOCK_SQL 含
      // text/marker/tags/links/props/parent_id 全列,形状与 PrologFactBlock
      // 一致——{{query}}/{{query-table}}/prolog/query-builder 不再需要门面
      // 部分数据降级)。注意语义 = 仅 id 块(与 prolog fact 构建本就跳过无
      // id 块等价);tag 面板/未链接提及拿到 id 块子集(较此前空数组是改进)。
      allBlocks: () => d.withIds(),
      // 页面级反链/未链接提及:内核 SQL 尚未接线,诚实返回空
      backlinksTo: () => [],
      refsToBlock: (id: string) => this.daemonPrefetchedRefs.get(id) ?? [],
      unlinkedMentions: () => [],
      prewarmSignatures: () => {},
      get version() { return d.version; },
    } as unknown as NonNullable<ReturnType<() => LogseqEditorPlugin['syncIndex']>>;
  }

  /** badge 预取缓存(daemon 模式):当前打开文件的块引用反链,打开/变更时刷新。 */
  daemonPrefetchedRefs: Map<string, import('./index/blockIndex').BacklinkEntry[]> = new Map();

  /** 预取去重:同一文件只拉一次（文件切换/变更会再触发）。 */
  private prefetchingPath: string | null = null;

  /**
   * 预取一个文件内全部带 id 块的引用反链（块引用徽章的 daemon 数据源）。
   * 逐块 RPC（内核 SQL 毫秒级）;fill 后 notify 唤醒徽标重绘。
   */
  private async prefetchBlockRefs(path: string): Promise<void> {
    const d = this.daemonIndex;
    if (!d || this.prefetchingPath === path) return;
    this.prefetchingPath = path;
    try {
      const bs = await d.blocksByPath(path);
      for (const b of bs) {
        if (!b.blockId) continue;
        const refs = await d.refsToBlock(b.blockId).catch(() => []);
        if (refs.length) this.daemonPrefetchedRefs.set(b.blockId, refs);
      }
      this.notifyBlockIndexConsumers();
    } catch {
      /* daemon 忙/挂，下次打开再试 */
    } finally {
      this.prefetchingPath = null;
    }
  }

  /** daemon changed 事件落地:唤醒全部消费方缓存。 */
  notifyBlockIndexConsumers(): void {
    for (const cb of [...this.daemonIndexListeners]) {
      try {
        cb();
      } catch {
        /* 同 blockIndex.notify:监听器错误不外溢 */
      }
    }
  }

  /** 索引忽略配置（守护进程与库外清单过滤共用同一份，热改后现取）。 */
  indexIgnoreConfig(): IndexIgnoreConfig {
    return normalizeIgnoreConfig({
      blacklist: this.settings.indexIgnoreBlacklist,
      whitelist: this.settings.indexIgnoreWhitelist,
    });
  }

  /** 索引排除（独立于编辑器排除）：命中黑名单/白名单判定的文件不进块索引。 */
  isIndexExcluded(file: string): boolean {
    return isIndexIgnored(file, compileIndexIgnore(this.indexIgnoreConfig()));
  }

  // ------------------------------------------------------------------
  // 惰性索引 + 索引管理（2026-12-13 用户）
  // ------------------------------------------------------------------

  /** 内核起来后：惰性模式排 Markdown 队列；普通模式仍由客户端启动全量 sync。 */
  private onIndexClientReady(): void {
    if (this.settings.lazyIndexEnabled === true && this.daemonIndex) {
      this.startLazyIndexQueue(true);
    }
  }

  /** 全库 Markdown 的惰性/手动索引路径（排除索引忽略名单）。 */
  private allMarkdownPaths(): string[] {
    return this.app.vault
      .getMarkdownFiles()
      .map((f) => f.path)
      .filter((p) => !this.isIndexExcluded(p));
  }

  /** 把文件/文件夹展开成可索引的 Markdown 路径；文件夹递归。 */
  private collectMarkdownPaths(paths: string[], recursive = true): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (p: string): void => {
      if (this.isIndexExcluded(p) || seen.has(p)) return;
      seen.add(p);
      out.push(p);
    };
    // 只遍历 Obsidian 的 Markdown 清单（主库 7.9k），不要递归 9 万文件 /
    // 300GB 的目录树——右键一个课程目录也不该卡住主线程。
    const allMarkdown = this.app.vault.getMarkdownFiles();
    for (const p of paths) {
      const f = this.app.vault.getAbstractFileByPath(p);
      if (f instanceof TFile) {
        if (f.extension === 'md') add(f.path);
        continue;
      }
      if (!(f instanceof TFolder) || !recursive) continue;
      const prefix = f.path === '/' || f.path === '' ? '' : `${f.path.replace(/\/+$/, '')}/`;
      for (const md of allMarkdown) {
        if (md.path.startsWith(prefix)) add(md.path);
      }
    }
    return out;
  }

  /** 运行情况面板 / 状态栏查询用快照。内核统计失败时仍返回配置与队列状态。 */
  async indexRuntimeSnapshot(): Promise<IndexRuntimeSnapshot> {
    const d = this.daemonIndex;
    const supported = Platform.isDesktopApp && this.settings.sqliteIndexEnabled !== false;
    let indexedFiles = 0;
    let indexedBlocks = 0;
    let kernelVersion = 0;
    if (d) {
      try {
        const stats = await d.stats();
        indexedFiles = Number(stats.files) || 0;
        indexedBlocks = Number(stats.blocks) || 0;
        kernelVersion = d.version;
      } catch {
        /* 内核忙/刚重启：保留 0，面板继续显示队列 */
      }
    }
    const st = this.lazyIndex;
    return {
      supported,
      enabled: this.settings.sqliteIndexEnabled !== false,
      lazy: this.settings.lazyIndexEnabled === true,
      kernelRunning: d !== null,
      kernelVersion,
      indexedFiles,
      indexedBlocks,
      vaultMarkdown: this.app.vault.getMarkdownFiles().length,
      queuePending: st.queue.length,
      queueProcessed: st.processed,
      queueTotal: st.total,
      active: st.active,
      paused: st.paused,
      currentLabel: st.currentLabel,
      lastFinishedAt: st.lastFinishedAt,
      ...(st.lastError ? { lastError: st.lastError } : {}),
    };
  }

  /** 开关惰性索引；立即生效（开=排队列，关=清队列，下次启动回到全量 sync）。 */
  async setLazyIndexEnabled(enabled: boolean): Promise<void> {
    this.settings.lazyIndexEnabled = enabled === true;
    await this.saveSettings();
    if (enabled) {
      this.startLazyIndexQueue(true);
    } else {
      this.clearLazyIndexQueue();
    }
  }

  /** 暂停 / 继续后台补索引队列（不影响打开文件、右键等手动索引）。 */
  setLazyIndexPaused(paused: boolean): void {
    this.lazyIndex.paused = paused === true;
    if (!this.lazyIndex.paused) this.scheduleLazyPump(0);
  }

  clearLazyIndexQueue(): void {
    if (this.lazyIndex.timer !== null) {
      window.clearTimeout(this.lazyIndex.timer);
      this.lazyIndex.timer = null;
    }
    this.lazyIndex.queue = [];
    this.lazyIndex.processed = 0;
    this.lazyIndex.total = 0;
    this.lazyIndex.currentLabel = '';
  }

  /** 建队列：默认全库 Markdown；force=false 时已有队列不重建。 */
  startLazyIndexQueue(force: boolean): void {
    if (!this.daemonIndex || this.settings.lazyIndexEnabled !== true) return;
    if (this.lazyIndexStarting) return;
    if (!force && (this.lazyIndex.queue.length > 0 || this.lazyIndex.active)) {
      this.scheduleLazyPump(0);
      return;
    }
    this.lazyIndexStarting = true;
    try {
      const files = this.allMarkdownPaths();
      this.lazyIndex.queue = files.slice();
      this.lazyIndex.total = files.length;
      this.lazyIndex.processed = 0;
      this.lazyIndex.paused = false;
      this.lazyIndex.lastError = '';
      this.lazyIndex.currentLabel = '';
      this.scheduleLazyPump(300);
    } finally {
      this.lazyIndexStarting = false;
    }
  }

  private scheduleLazyPump(delay: number): void {
    if (this.lazyIndex.timer !== null) window.clearTimeout(this.lazyIndex.timer);
    this.lazyIndex.timer = window.setTimeout(() => {
      this.lazyIndex.timer = null;
      void this.pumpLazyIndexQueue();
    }, Math.max(0, delay));
  }

  private async pumpLazyIndexQueue(): Promise<void> {
    const st = this.lazyIndex;
    const d = this.daemonIndex;
    if (!d || st.active || st.paused || st.queue.length === 0) return;
    const size = this.settings.lazyIndexBatchSize;
    const batch = st.queue.splice(0, size);
    st.active = true;
    st.currentLabel =
      batch.length === 1 ? batch[0] : `${batch[0]} 等 ${batch.length} 个文件`;
    try {
      const outcome = await d.upsertFiles(batch);
      st.processed += batch.length;
      st.lastFinishedAt = Date.now();
      st.lastError = '';
      void outcome;
    } catch (error) {
      // 内核忙/挂：批次放回队首并暂停，交给面板「继续」或下次启动。
      st.queue.unshift(...batch);
      st.paused = true;
      st.lastError = error instanceof Error ? error.message : String(error);
    } finally {
      st.active = false;
      st.currentLabel = '';
      if (!st.paused && st.queue.length > 0) this.scheduleLazyPump(250);
    }
  }

  /**
   * 立即索引指定路径（打开文件自动调用 / 虚拟树右键 / 面板按钮）。
   * 文件夹递归；返回实际写入与跳过数。silent=true 时不弹进度 Notice。
   */
  async indexTargetsNow(paths: string[], recursive = true, silent = false): Promise<IndexJobResult> {
    const d = this.daemonIndex;
    if (!d) throw new Error('索引内核未运行');
    const files = this.collectMarkdownPaths(paths, recursive);
    if (files.length === 0) return { files: 0, skipped: 0, ms: 0, queued: 0 };
    const started = Date.now();
    let written = 0;
    let skipped = 0;
    const notice = silent ? null : new Notice(`正在索引 ${files.length} 个文件…`, 0);
    try {
      const size = Math.max(10, this.settings.lazyIndexBatchSize);
      for (let i = 0; i < files.length; i += size) {
        const batch = files.slice(i, i + size);
        const outcome = await d.upsertFiles(batch);
        written += Array.isArray(outcome.written) ? outcome.written.length : Number(outcome.files) || 0;
        skipped += Array.isArray(outcome.skipped) ? outcome.skipped.length : 0;
        if (notice) notice.setMessage(`正在索引 ${Math.min(i + size, files.length)}/${files.length}…`);
      }
      this.lazyIndex.lastFinishedAt = Date.now();
      this.lazyIndex.lastError = '';
      this.notifyBlockIndexConsumers();
      return { files: written, skipped, ms: Date.now() - started, queued: 0 };
    } finally {
      notice?.hide();
    }
  }

  /** 面板「补索引全部 Markdown」；返回实际写入统计。 */
  async indexAllMarkdownNow(): Promise<IndexJobResult> {
    const files = this.allMarkdownPaths();
    return this.indexTargetsNow(files, false);
  }

  /** 打开文件时低延迟插队索引（同一次事件循环里的多文件合并成一拍）。 */
  private queueOpenFileIndex(file: TFile): void {
    if (!this.daemonIndex || this.settings.lazyIndexEnabled !== true) return;
    if (file.extension !== 'md' || this.isIndexExcluded(file.path)) return;
    this.lazyOpenPending.add(file.path);
    if (this.lazyOpenTimer !== null) window.clearTimeout(this.lazyOpenTimer);
    this.lazyOpenTimer = window.setTimeout(() => {
      this.lazyOpenTimer = null;
      const paths = [...this.lazyOpenPending];
      this.lazyOpenPending.clear();
      if (!paths.length || !this.daemonIndex) return;
      void this.indexTargetsNow(paths, false, true).catch((error) => {
        this.lazyIndex.lastError = error instanceof Error ? error.message : String(error);
      });
    }, 150);
  }

  /**
   * 索引忽略名单热应用：把当前规则推给守护进程并触发一次增量同步
   * （新命中的文件被删除，新放开的文件被补索引）。内核未起时静默——
   * 下次启动会带新规则。
   */
  async applyIndexIgnoreRules(): Promise<void> {
    await this.daemonIndex?.setIndexIgnore();
  }

  /**
   * Per-page default-editor override: the page `editor` property. Logseq-format
   * page properties come from the registry (vault-wide — the block index keeps
   * it fresh for never-opened files too); frontmatter comes from Obsidian's
   * metadata cache. Both lookups are synchronous.
   */
  editorDefaultFor(file: string): EditorChoice | null {
    return (
      editorChoiceFromProps(getLogseqPageProps(file)) ??
      editorChoiceFromProps(
        this.app.metadataCache.getCache(file)?.frontmatter as Record<string, unknown> | undefined,
      )
    );
  }

  /** Automatic take-over decision for a vault-relative file path (page `editor` property overrides the settings). */
  shouldTakeOverFile(file: string): boolean {
    const s = this.settings;
    return takeOverForFile(
      this.editorDefaultFor(file),
      s.takeOverByDefault,
      s.scopeMode,
      s.includedFolders,
      s.excludedFolders,
      file,
    );
  }

  private patchSetViewState(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const proto = WorkspaceLeaf.prototype as any;
    const plugin = this;
    this.origSetViewState = proto.setViewState;
    proto.setViewState = async function patchedSetViewState(
      this: WorkspaceLeaf,
      state: ViewState,
      eState?: unknown,
    ): Promise<void> {
      // 【dirty 守卫】当前 view 有编辑痕迹（dirty=未落盘，touched=编辑过即保持，
      // 见 tabTouch.ts / BlockEditorView.markDirty 同款）且新 state 指向别的内容
      // → 不原地替换（原生 openFile 经 getUnpinnedLeaf 会选中 canNavigate 的
      // active 编辑 tab 并同 type setState 换文件，把用户正在编辑的标签页连同
      // 内容一起顶掉，2026-10-29 用户报），改到新 tab 打开。同文件重挂（刷新、
      // 面板/设置链路）放行；目标识别不了时也放行，避免误伤内部状态切换。
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cur = this.view as any;
      if (cur?.dirty === true || cur?.openTabSettings?.touched === true) {
        const curKey = String(cur?.abs ?? cur?.file?.path ?? '').toLowerCase();
        const st = (state?.state ?? {}) as { abs?: string; file?: string; path?: string };
        const nextKey = String(st.abs ?? st.file ?? st.path ?? '').toLowerCase();
        if (curKey && nextKey && curKey !== nextKey) {
          const fresh = plugin.app.workspace.getLeaf('tab');
          // 走 patch 递归一层：take-over 转换在 fresh 上照常生效
          return fresh.setViewState(state, eState);
        }
      }
      // shouldTakeOverFile folds in both the settings and the per-page
      // `editor` property, so this converts even when take-over is off
      // globally but the page opts in with `editor:: logseq`.
      const file = state.type === 'markdown' ? (state.state as { file?: string } | undefined)?.file : undefined;
      // Obsidian 1.14.4+ opens files OUTSIDE the vault as TExternalFile, whose
      // `path` carries the `file:` prefix. The NATIVE editor is built for those
      // (relative image/link resolution, outline, outgoing links) — taking them
      // over would drag an out-of-vault file into our vault-shaped editor, so
      // they always stay native, whatever the take-over settings say.
      if (file && plugin.isExternalVaultPath(file)) {
        return (plugin.origSetViewState as any).call(this, state, eState);
      }
      if (file && plugin.shouldTakeOverFile(file)) {
        state = { ...state, type: VIEW_TYPE_BLOCK_EDITOR } as ViewState;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (plugin.origSetViewState as any).call(this, state, eState);
    };
  }

  /** After enable/reload: convert already-open native markdown leaves. */
  private convertOpenMarkdownLeaves(): void {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      // leaf-level view state (file wrapped under `state`), spread whole so
      // mode/source survive the swap.
      const vs = leaf.getViewState();
      const file = (vs.state as { file?: string } | undefined)?.file;
      // Out-of-vault files stay native — same rule as the setViewState patch.
      if (file && !this.isExternalVaultPath(file) && this.shouldTakeOverFile(file)) {
        void leaf.setViewState({ ...vs, type: VIEW_TYPE_BLOCK_EDITOR } as ViewState);
      }
    }
  }

  // ------------------------------------------------------------------
  // native out-of-vault open (Obsidian 1.14.4+)
  // ------------------------------------------------------------------

  /**
   * Does this view-state file path refer to a file OUTSIDE the vault?
   *
   * On 1.14.4+ such files are `TExternalFile`s whose `path` is `file:` +
   * the absolute filesystem path (verified against the running app), and
   * `vault.getAbstractFileByPath` resolves them through its external fallback.
   * A vault file can never carry that prefix on Windows (`:` is illegal in
   * names); elsewhere the getRealPath check keeps a hypothetical `file:`-named
   * vault file out of this branch.
   */
  isExternalVaultPath(file: string): boolean {
    if (!file.startsWith('file:')) return false;
    try {
      const af = this.app.vault.getAbstractFileByPath(file) as TFile | null;
      return !!af && typeof (af as unknown as { getRealPath?: unknown }).getRealPath === 'function';
    } catch {
      return false;
    }
  }

  /** Can THIS Obsidian open out-of-vault files natively? (desktop, 1.14.4+ installer) */
  canOpenNativeExternal(): boolean {
    return (Platform as unknown as { canOpenExternalFiles?: boolean }).canOpenExternalFiles === true;
  }

  // ------------------------------------------------------------------
  // SQLite secondary index (markdown is the source of truth)
  // ------------------------------------------------------------------

  /**
   * Where the disposable database image is kept. Configurable via settings
   * (`sqliteDbDir`), default `<总设置库外存储根>/<库名>/unified-index` — an
   * arbitrary Node-fs absolute path, because vault.adapter resolves every path
   * against the vault root and cannot reach outside it.
   */
  private get sqliteDbPath(): string {
    // 命名沿 unified-index 惯例(vaultSlugOf,2026-10-25 用户指定):
    // E__HOME_BaiduSyncdisk-9d1843.sqlite——slug 后缀哈希可反查归属库
    // (后缀 .sqlite,用户 2026-10-25 指定)。目录 = unified-index(unified-search
    // 的旧 .db 已退役删除,新索引独占该目录;命名沿 unified-index 的
    // vaultSlugOf 惯例,可反查归属库;每库一个文件,共享文件会互清索引)。
    const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? '';
    return kernelDbPath(base, this.settings.sqliteDbDir, this.app.vault.getName?.());
  }

  /**
   * 狂暴索引(用户指定,2026-10-25):rebuild=全量重建 / sync=增量补索引。
   * 进度条用可更新 Notice;结束后报耗时与规模。仅 daemon 模式(内存索引
   * 没有这条路径)。public:设置页的狂暴按钮也走这里。
   */
  async runTurbo(mode: 'rebuild' | 'sync'): Promise<void> {
    const d = this.daemonIndex;
    if (!d) {
      new Notice('狂暴索引需要守护进程模式(设置里开启 SQLite 索引并重启)。');
      return;
    }
    const label = mode === 'rebuild' ? '狂暴重建' : '狂暴增量';
    const progressNotice: { current: Notice | null } = { current: null };
    let lastText = '';
    const show = (done: number, total: number): void => {
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      const text = `${label}: ${done}/${total} (${pct}%)`;
      if (text !== lastText) {
        lastText = text;
        progressNotice.current?.hide();
        progressNotice.current = new Notice(text, 0);
      }
    };
    show(0, 0);
    try {
      const r = await (mode === 'rebuild' ? d.turboRebuild(show) : d.turboSync(show));
      progressNotice.current?.hide();
      new Notice(`${label}完成: ${r.files} 文件 / ${r.blocks} 块 / ${r.ms}ms`);
      this.notifyBlockIndexConsumers();
    } catch (e) {
      progressNotice.current?.hide();
      new Notice(`${label}失败: ${String(e).slice(0, 120)}`);
    }
  }

  /** Called by the settings tab when the SQLite toggles change. daemon-only:
   *  关 = 停守护进程(无兜底索引);开 = 现场拉起。 */
  applySqliteSettings(): void {
    const want = this.settings.sqliteIndexEnabled;
    if (!want && this.daemonIndex) {
      this.daemonIndex.dispose();
      this.daemonIndex = null;
      this.notifyBlockIndexConsumers();
      return;
    }
    if (want && !this.daemonIndex && Platform.isDesktopApp) {
      void this.startDaemonIndex().then((c) => {
        // 赋值不能丢（2026-11-28）：漏写 this.daemonIndex 时开关打开后门面恒 null
        // ——索引其实在跑，但所有消费方都拿不到（重启才恢复）。
        this.daemonIndex = c;
        if (c) {
          this.onIndexClientReady();
          void c.upsertFiles([]); // 触发 changed→缓存预热
        }
        this.notifyBlockIndexConsumers();
      });
    }
  }

  /**
   * 内核出生参数（托盘/库位置）变更后调用：真重启守护进程。旧内核必须
   * 杀掉而非仅断连——驻留内核会被 discovery 探活复用，复用即丢失新出生
   * 参数（2026-11-06 实测：8:54 无 --tray 出生 → 8:56 开托盘不生效，
   * 托盘永远不出现）。sqliteDbDir 变更同走这里，新位置立即生效。
   */
  private sqliteIndexRestarting = false;

  restartSqliteIndex(): void {
    if (!Platform.isDesktopApp || this.sqliteIndexRestarting) return;
    this.sqliteIndexRestarting = true;
    void (async () => {
      try {
        const old = this.daemonIndex;
        this.daemonIndex = null;
        if (old) {
          // stopKernel（非 dispose）无论 resident 与否都优雅停机；
          // 缓一拍再拉起，给 /shutdown → process.exit 留出收尾时间，
          // 避免新客户端探活撞上垂死旧内核而复用。
          await old.stopKernel();
          await new Promise((r) => setTimeout(r, 500));
        }
        const c = await this.startDaemonIndex();
        this.daemonIndex = c;
        if (c) {
          this.onIndexClientReady();
          void c.upsertFiles([]); // 触发 changed→缓存预热（同 applySqliteSettings）
        }
        this.notifyBlockIndexConsumers();
      } catch (e) {
        console.warn('[logseq] sqlite index restart failed:', e);
      } finally {
        this.sqliteIndexRestarting = false;
      }
    })();
  }

  // ------------------------------------------------------------------
  // View switching
  // ------------------------------------------------------------------

  /**
   * Status bar: ONE mode chip showing the CURRENT editing mode. Click expands
   * a dropdown menu (Live preview / Page source mode / Native editor) with a
   * check on the active mode — direct switching instead of cycling.
   */
  private buildStatusBar(): void {
    const bar = this.addStatusBarItem();
    bar.addClass('lgp-statusbar');
    this.statusModeEl = bar.createEl('a', { cls: 'lgp-status-item' });
    // 状态栏贴屏幕底边,tooltip 默认朝下弹会压住条目本身(实测),指到上方。
    this.statusModeEl.setAttribute('data-tooltip-position', 'top');
    this.statusModeEl.addEventListener('click', (evt) => this.showModeMenu(evt));
    // Keep the label in sync with whatever view is active. A same-leaf view
    // TYPE swap (native ↔ block editor) does not fire active-leaf-change, so
    // also listen to layout-change.
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.updateStatusBar()));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.updateStatusBar()));
    // 库外文件标签页的主题图标:标签页头重建/被 setIcon 重设后丢失,借这两个
    // 事件重应用(applyMarkedTabIcons 有 marker 判断,重复触发代价可忽略)
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.refreshTabIcons()));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.refreshTabIcons()));
    // 原生 markdown 视图的头部路径(点击段/文件名弹同级文件面板,与自定义视图
    // 同款)。原生会重写头部面包屑,两个事件上重复补(applyNativeMarkdown-
    // HeaderPath 有 marker 判断,同文件不重画)。
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => this.applyNativeHeaderPaths()),
    );
    this.registerEvent(this.app.workspace.on('layout-change', () => this.applyNativeHeaderPaths()));

    // 核心文件浏览器：工具栏注入「定位当前文件」按钮。布局变化会重建面板，
    // 故每次都要重新注入（install 幂等）；register() 保证卸载时把自己摘掉。
    this.fileExplorerLocate = new FileExplorerLocateButton(this.app);
    this.register(() => this.fileExplorerLocate?.uninstall());
    this.app.workspace.onLayoutReady(() => this.fileExplorerLocate?.installAll());
    this.registerEvent(
      this.app.workspace.on('layout-change', () => this.fileExplorerLocate?.installAll()),
    );
    this.updateStatusBar();
  }

  /** Current editing mode of the active editor (menu check + chip label). */
  private currentMode(): 'edit' | 'source' | 'native' {
    if (this.app.workspace.getActiveViewOfType(BlockEditorView)) return 'edit';
    // 库外壳视图(md-external-block)内持块编辑器,同属 Logseq 编辑模式——
    // 不认它的话,库外文件的状态栏模式芯片直接隐身。
    if (this.app.workspace.getActiveViewOfType(ExternalBlockView)) return 'edit';
    const md = this.app.workspace.getActiveViewOfType(MarkdownView);
    // Obsidian's own raw source mode (mode 'source' + source flag true) —
    // NOT live preview, which is also an editing mode.
    if (md && md.getMode() === 'source' && md.getState()['source'] === true) return 'source';
    return 'native';
  }

  /**
   * 活动原生 Markdown 视图里的文件是不是库外文件（TExternalFile，path 带
   * `file:` 前缀）。是 → 返回磁盘绝对路径；库内文件/非外部 → null。
   */
  private externalMarkdownAbs(md: MarkdownView): string | null {
    const p = md.file?.path ?? '';
    return this.isExternalVaultPath(p) ? p.slice('file:'.length) : null;
  }

  /** Click → dropdown with the three modes; a check marks the current one. */
  private showModeMenu(evt: MouseEvent): void {
    const current = this.currentMode();
    const menu = new Menu();
    const entry = (title: string, icon: string, mode: 'edit' | 'source' | 'native') =>
      menu.addItem((item) =>
        item.setTitle(title).setIcon(icon).setChecked(mode === current).onClick(() => void this.applyMode(mode)),
      );
    entry('MD editor', 'lucide-eye', 'edit');
    entry('Page source mode', 'lucide-file-code', 'source');
    entry('Native editor', 'lucide-pencil-line', 'native');
    menu.showAtMouseEvent(evt);
  }

  /**
   * Switch the active editor to the picked mode (works from any mode).
   * Page source mode IS Obsidian's own native source mode: the leaf opens the
   * native markdown editor with `mode: 'source'` — the whole file as raw
   * markdown, nothing rendered.
   */
  private async applyMode(mode: 'edit' | 'source' | 'native'): Promise<void> {
    const leaf = this.app.workspace.activeLeaf;
    if (!leaf) return;
    const blockView = this.app.workspace.getActiveViewOfType(BlockEditorView);
    // 库外壳视图:内持块编辑器,与库内 BlockEditorView 同属「Logseq 编辑」档。
    const shell = this.app.workspace.getActiveViewOfType(ExternalBlockView);
    const md = this.app.workspace.getActiveViewOfType(MarkdownView);
    const mdExtAbs = md ? this.externalMarkdownAbs(md) : null;
    if (mode === 'edit') {
      if (shell) return;
      if (mdExtAbs) await this.switchExternalToBlockEditor(leaf, mdExtAbs);
      else if (!blockView && md) await this.switchToBlockEditor(leaf);
    } else if (mode === 'source') {
      if (blockView) this.switchToNative(leaf, 'source');
      else if (shell) this.switchExternalToNativeEditor(leaf, 'source');
      else if (md && !(md.getState()['source'] === true)) await this.setNativeSourceMode(leaf, true);
    } else {
      if (blockView) this.switchToNative(leaf);
      else if (shell) this.switchExternalToNativeEditor(leaf);
      else if (md && md.getState()['source'] === true) await this.setNativeSourceMode(leaf, false);
    }
    // In-view mode flips fire neither active-leaf-change nor layout-change —
    // refresh the chip explicitly.
    this.updateStatusBar();
  }

  /**
   * 库外壳视图 → Obsidian 原生编辑器（库外 TExternalFile 原生可编辑，1.14.4+）。
   * `sourceMode` 传 'source' 时直接落在整文件源码形态。
   */
  private switchExternalToNativeEditor(leaf: WorkspaceLeaf, sourceMode?: 'source'): void {
    const shell = leaf.view as ExternalBlockView | null;
    const abs = shell?.abs;
    if (!abs || !this.canOpenNativeExternal()) return;
    const state: Record<string, unknown> = { file: 'file:' + abs };
    if (sourceMode) {
      state.mode = 'source';
      state.source = true;
    }
    // file: 前缀会让接管补丁自己走原生分支；bypass 双保险。
    void this.bypassingSetViewState(leaf, { type: 'markdown', state, active: true } as ViewState);
  }

  /** 库外文件的原生编辑器 → 回 Logseq 块编辑器（壳视图按 abs 重建）。 */
  private async switchExternalToBlockEditor(leaf: WorkspaceLeaf, abs: string): Promise<void> {
    const name = abs.split(/[\\/]/).pop() ?? abs;
    await leaf.setViewState({
      type: VIEW_TYPE_EXTERNAL_BLOCK,
      state: { abs, name },
      active: true,
    } as ViewState);
  }

  private updateStatusBar(): void {
    const el = this.statusModeEl;
    if (!el) return;
    const mode = this.currentMode();
    const leaf = this.app.workspace.activeLeaf;
    const isMarkdown = !!leaf && leaf.view?.getViewType?.() === 'markdown';
    if (mode === 'native' && !isMarkdown) {
      el.style.display = 'none';
      return;
    }
    el.style.display = '';
    el.setText(mode === 'edit' ? 'MD editor' : mode === 'source' ? 'Page source mode' : 'Native editor');
    el.toggleClass('mod-active-srcmode', mode === 'source');
    el.setAttribute('aria-label', 'Editing mode — click to switch');
  }

  private switchToNative(leaf: WorkspaceLeaf, sourceMode?: 'source'): void {
    const file = (leaf.getViewState().state as { file?: string } | undefined)?.file;
    if (!file) return;
    const state: Record<string, unknown> = { file };
    if (sourceMode) {
      state.mode = 'source';
      state.source = true;
    }
    // Bypass the take-over patch: the markdown setViewState would otherwise be
    // converted straight back to the block editor (takeOverByDefault).
    void this.bypassingSetViewState(leaf, { type: 'markdown', state, active: true } as ViewState);
  }

  /** Flip the NATIVE editor in place between raw source mode and live preview. */
  private async setNativeSourceMode(leaf: WorkspaceLeaf, source: boolean): Promise<void> {
    const vs = leaf.getViewState();
    const state = (vs.state ?? {}) as Record<string, unknown>;
    state.mode = 'source';
    state.source = source;
    vs.state = state;
    await this.bypassingSetViewState(leaf, vs, { focus: true });
  }

  /** setViewState WITHOUT the take-over patch re-converting the file to the block editor. */
  private async bypassingSetViewState(leaf: WorkspaceLeaf, state: ViewState, eState?: unknown): Promise<void> {
    if (this.origSetViewState) await this.origSetViewState.call(leaf, state, eState);
    else await leaf.setViewState(state, eState);
  }

  /**
   * 在给定 leaf 上开**原生 markdown 视图**，绕过接管补丁（2026-11-23）。
   *
   * 供 sync-embeds 模块用：它把源笔记的真 MarkdownView 容器 reparent 到嵌入
   * 位置做双向编辑，需要整文件 `editor`；块编辑器（md-editor）没有
   * 这一层，接管后会被它判成 "Failed to load a markdown view"。游离 leaf
   * （new WorkspaceLeaf）同样适用——补丁装在 prototype 上，必须走 bypass。
   */
  async openNativeMarkdownInLeaf(
    leaf: WorkspaceLeaf,
    file: TFile,
    opts: { mode?: 'source' | 'preview'; active?: boolean } = {},
  ): Promise<void> {
    await this.bypassingSetViewState(leaf, {
      type: 'markdown',
      state: { file: file.path, mode: opts.mode ?? 'source' },
      active: opts.active === true,
    } as ViewState);
  }

  private async switchToBlockEditor(leaf: WorkspaceLeaf): Promise<void> {
    const file = (leaf.getViewState().state as { file?: string } | undefined)?.file;
    if (!file) return;
    await leaf.setViewState({ type: VIEW_TYPE_BLOCK_EDITOR, state: { file }, active: true } as ViewState);
  }

  /**
   * Resolve the constructor of Obsidian's native properties editor. The class
   * is not exported, so it is taken off a live instance: any open native
   * markdown view carries one; when none is open (take-over mode), a native
   * markdown view is flashed in a new tab for exactly this purpose and
   * detached again. Resolved once, cached.
   */
  async resolveNativePropsCtor(): Promise<unknown> {
    if (this.nativePropsCtor) return this.nativePropsCtor;
    if (!this.nativePropsCtorPromise) {
      this.nativePropsCtorPromise = (async () => {
        for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const ed = (leaf.view as any)?.metadataEditor;
          if (ed) {
            this.nativePropsCtor = ed.constructor;
            return this.nativePropsCtor;
          }
        }
        const file = this.app.workspace.getActiveFile() ?? this.app.vault.getMarkdownFiles()[0];
        if (!file) return null;
        const leaf = this.app.workspace.getLeaf(true);
        try {
          await this.bypassingSetViewState(leaf, { type: 'markdown', state: { file: file.path } } as ViewState);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          this.nativePropsCtor = (leaf.view as any)?.metadataEditor?.constructor ?? null;
        } finally {
          leaf.detach();
        }
        return this.nativePropsCtor;
      })();
    }
    return this.nativePropsCtorPromise;
  }

  /** Reveal a side panel, creating its leaf on first use. */
  /** Reveal a sidebar panel, creating its leaf on first use. */
  /**
   * Open a file in one of the plugin's own views (Office / image).
   *
   * `openFile` cannot do this — it dispatches on the extension through
   * Obsidian's registry — so the leaf is pointed at the view type directly and
   * the path handed to it through the view state.
   */
  async openInView(viewType: string, file: TFile): Promise<void> {
    const { workspace } = this.app;
    const leaf = workspace.getLeaf(false);
    await leaf.setViewState({ type: viewType, state: { path: file.path }, active: true });
    workspace.revealLeaf(leaf);
  }

  /**
   * 同一代码文件已开着标签页时聚焦复用,不再叠新页签(2026-10-29 用户报:
   * 打开同一个代码文件,每次都新开标签)。与图片/视频查看器
   * (virtual-tree openExternalInView)同策略:按视图已解析的 abs 匹配——in-vault
   * 叶子的 state 只有 {file},view.abs 是 setState 解析后的绝对路径,统一比它。
   */
  private activateExistingCodeLeaf(abs: string): boolean {
    const key = abs.replace(/\\/g, '/').toLowerCase();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXTERNAL_CODE)) {
      const view = leaf.view as ExternalCodeView | null;
      if (view?.abs && view.abs.replace(/\\/g, '/').toLowerCase() === key) {
        this.app.workspace.setActiveLeaf(leaf, { focus: true });
        return true;
      }
    }
    return false;
  }

  /** vault 相对路径 → 磁盘绝对路径(失败退回拼接 basePath,拿不到则原样)。 */
  private vaultAbsPath(rel: string): string {
    const adapter = this.app.vault.adapter as unknown as {
      getFullPath?: (p: string) => string;
      basePath?: string;
    };
    if (typeof adapter?.getFullPath === 'function') {
      try {
        return adapter.getFullPath(rel);
      } catch {
        /* fall through */
      }
    }
    const base = adapter?.basePath ?? '';
    return base ? `${base.replace(/[\\/]+$/, '')}/${rel}` : rel;
  }

  /**
   * 库内文件 → ExternalCodeView(用户指令 2026-10-25:Code.code-workspace
   * 类型文件等 Obsidian 没有应用内编辑器的文本,给一个代码编辑器入口)。
   * 视图的 setState 认 `{file}`(vault 相对路径),自己解析真实路径并挂
   * inVault 徽标;叶策略与库外 openInCodeDocView 同(设置分屏否则新标签)。
   */
  async openVaultFileInCodeEditor(file: TFile): Promise<void> {
    if (this.activateExistingCodeLeaf(this.vaultAbsPath(file.path))) return;
    const leaf = this.app.workspace.getLeaf(this.extSplitView() ? 'split' : 'tab');
    markLeafTabIcon(leaf, { name: file.name, rel: file.path });
    await leaf.setViewState({
      type: VIEW_TYPE_EXTERNAL_CODE,
      active: true,
      state: { file: file.path },
    });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.refreshTabIcons();
    this.refreshTabIconsSoon();
    logOp(this, 'vault.open', file.path, 'ok', 'code-editor');
  }

  /**
   * 库内 markdown 的虚拟文档树默认入口（用户 2026-11-03：虚拟树 md 默认
   * 原生编辑器，可在虚拟树设置里改）。`defaultChoice` 来自调用方设置；
   * 页面自己的 `editor` 属性（logseq 页面属性表 + frontmatter）仍然最优先，
   * 与接管补丁的逐页语义一致。
   *
   * 'logseq' → 照常 openFile（接管补丁把 state 转块编辑器）；'native' →
   * bypassingSetViewState 绕过补丁直进原生 markdown 视图。dirty 守卫与补丁
   * 内同款：目标 leaf 正编辑未落盘的其他文件时不原地顶掉，改到新 tab。
   */
  async openVaultMarkdownDefault(
    leaf: WorkspaceLeaf,
    file: TFile,
    defaultChoice: 'native' | 'logseq',
  ): Promise<void> {
    const choice = this.editorDefaultFor(file.path) ?? defaultChoice;
    if (choice !== 'native') {
      await leaf.openFile(file);
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cur = leaf.view as any;
    if (cur?.dirty === true || cur?.openTabSettings?.touched === true) {
      const curKey = String(cur?.abs ?? cur?.file?.path ?? '').toLowerCase();
      if (curKey && curKey !== file.path.toLowerCase()) {
        leaf = this.app.workspace.getLeaf('tab');
      }
    }
    await this.bypassingSetViewState(leaf, {
      type: 'markdown',
      state: { file: file.path },
      active: true,
    } as ViewState);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    logOp(this, 'vault.open', file.path, 'ok', 'native-editor');
  }

  /** Re-render every open recent-files panel. */
  refreshRecentPanels(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_RECENT_PANEL)) {
      const view = leaf.view as RecentPanelView | null;
      view?.render();
    }
  }

  async activatePanel(viewType: string): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(viewType)[0];
    if (existing) {
      workspace.revealLeaf(existing);
      return;
    }
    const leaf = workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: viewType, active: true });
    workspace.revealLeaf(leaf);
  }

  // ------------------------------------------------------------------
  // Block reference navigation
  // ------------------------------------------------------------------

  // ------------------------------------------------------------------
  // Prolog queries
  // ------------------------------------------------------------------

  /** Insert a ```prolog fence into the active block editor; false when none. */
  insertPrologQuery(source: string): boolean {
    const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
    if (!view || !view.file) return false;
    view.insertTopLevelBlock(source, 'raw');
    return true;
  }

  async openBlockRef(blockId: string): Promise<void> {
    const info = this.syncIndex?.get(blockId);
    if (!info) {
      new Notice(`Block not found: ${blockId}`);
      return;
    }
    if (this.app.workspace.getActiveViewOfType(BlockEditorView)?.file?.path === info.path) {
      this.app.workspace.getActiveViewOfType(BlockEditorView)!.revealBlock(blockId);
      return;
    }
    this.pendingReveal = { path: info.path, blockId };
    await this.app.workspace.openLinkText(info.path, '', false);
    const view = this.app.workspace.getActiveViewOfType(BlockEditorView);
    if (view && view.file?.path === info.path) {
      view.revealBlock(blockId);
      this.pendingReveal = null;
    }
    // else: view will pick up pendingReveal in onLoadFile
  }

  /**
   * Re-mount the open external-file views.
   *
   * Both the banner and the soft-wrap setting are baked in when the editor is
   * built, so toggling either has to rebuild rather than patch — a mounted
   * CodeMirror instance cannot change its extensions after the fact.
   */
  rerenderExternalViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXTERNAL_CODE)) {
      const view = leaf.view as ExternalCodeView | null;
      if (!view?.abs) continue;
      view.remount();
    }
    // 外部块编辑器壳视图:设置里的显示类开关(文末添加块/装饰)切换后要立即
    // 作用于已打开的外部文件,一并重渲染。
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXTERNAL_BLOCK)) {
      const view = leaf.view as ExternalBlockView | null;
      if (typeof view?.rerender === 'function') view.rerender();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOCK_EDITOR)) {
      const view = leaf.view as BlockEditorView | null;
      if (!view?.isExternal) continue;
      view.renderExternalSections();
    }
  }

  /**
   * 给打开库外文件的标签页补主题文件图标(虚拟文档树同款)。
   * 标签页头重建/setIcon 重设后 marker 元素丢失,layout-change 时重应用。
   */
  private refreshTabIcons(): void {
    const leaves = [
      VIEW_TYPE_EXTERNAL_CODE,
      VIEW_TYPE_EXTERNAL_BLOCK,
      VIEW_TYPE_EXTERNAL_FILE,
    ].flatMap((t) => this.app.workspace.getLeavesOfType(t));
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
   * 用 ExternalCodeView 打开库外代码文件(默认纯 Monaco 代码编辑器,见
   * externalCodeHybrid 默认 false;用户 2026-10-18 决策「代码文件不用混合
   * 编辑器了」)。混合模式(注释区 = Logseq 块编辑器)仍可在设置里开启
   * (视图头部的切换按钮已按用户 2026-10-29 要求移除)。库内代码文件经
   * registerExtensions 同走本视图。
   */
  private async openInCodeDocView(
    mount: ExternalMount,
    node: MountNode,
    opts?: { paneMode?: string | boolean },
  ): Promise<boolean> {
    if (!isTextFileName(node.name)) return false;
    // 修饰键点击 = 显式新标签:跳过既有叶复用。
    if (!opts?.paneMode && this.activateExistingCodeLeaf(node.abs)) return true;
    let data: string;
    try {
      data = await readTextAny(node.abs);
    } catch {
      return false; // 混合视图打不开时回落(代码编辑器/shim 会给出提示)
    }
    const leaf = this.app.workspace.getLeaf((opts?.paneMode ?? (this.extSplitView() ? 'split' : 'tab')) as PaneType);
    markLeafTabIcon(leaf, { name: node.name, rel: node.rel });
    await leaf.setViewState({
      type: VIEW_TYPE_EXTERNAL_CODE,
      active: true,
      state: {
        abs: node.abs,
        name: node.name,
        content: data,
        mountPath: mount.path,
        mountLabel: mount.label,
      },
    });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.refreshTabIcons();
    this.refreshTabIconsSoon();
    logOp(this, 'external.open', node.abs, 'ok', 'code-editor');
    return true;
  }
  private async openInBlockEditor(
    mount: ExternalMount,
    node: MountNode,
    opts?: { paneMode?: string | boolean },
  ): Promise<boolean> {
    if (!isMarkdownFile(node.name)) return false;
    try {
      await readTextAny(node.abs);
    } catch {
      return false; // the shim view reports the failure with the mount name
    }
    try {
      // A TextFileView only mounts with a real file, so one is opened and then
      // retargeted. Hand-attaching our own view DOES mount (measured) but leaves
      // Obsidian's view container empty — the screenshot showed the new-tab
      // placeholder instead of the file, with our tree squeezed below it, so that
      // route renders wrongly and is not used.
      //
      // Two things the user asked for, both here:
      //
      //  - Never touch an existing leaf. Reusing one (or the current tab) means
      //    the note they were reading gets replaced by the seed and then by the
      //    outside file — their work disappears from the screen.
      //  - Always a fresh tab. `getLeaf('tab')` creates one, so the seed's brief
      //    appearance is confined to a tab that did not exist a moment ago. The
      //    alternative, reusing a block editor already on screen, is instant
      //    (measured: a 5 ms window) but costs that editor's tab its contents.
      // The same route the code editor takes: an ItemView mounted by
      // setViewState, which needs no file at all. BlockEditorView is a
      // TextFileView and cannot be mounted that way, so a thin shell hosts it
      // (see ExternalBlockView for the measurements behind this).
      const leaf = this.app.workspace.getLeaf((opts?.paneMode ?? (this.extSplitView() ? 'split' : 'tab')) as PaneType);
      markLeafTabIcon(leaf, { name: node.name, rel: node.rel });
      await leaf.setViewState({
      type: VIEW_TYPE_EXTERNAL_BLOCK,
      active: true,
      state: {
        abs: node.abs,
        name: node.name,
        rel: node.rel,
        mountLabel: mount.label,
        mountPath: mount.path,
      },
    });
    if (!opts?.paneMode) this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.refreshTabIcons();
    this.refreshTabIconsSoon();
    logOp(this, 'external.open', node.abs, 'ok', 'block-editor');
    return true;
    } catch (e) {
      logOp(this, 'external.open', node.abs, 'error', String(e).slice(0, 160));
      return false;
    }
  }

  /**
   * Open an external code file in the plugin's own code editor.
   *
   * Code Files cannot be driven from outside: it exposes no plugin API (checked
   * its source — the only entry point is a static method on its view class, not
   * reachable from the instance), and its view is a TextFileView, so
   * setViewState without a file mounts nothing (measured: the leaf came back as
   * the "empty" placeholder). Rather than give up on code files, this opens them
   * in a view we own, which saves back to the original file.
   */
  private async openInCodeEditor(
    mount: ExternalMount,
    node: MountNode,
    opts?: { paneMode?: string | boolean },
  ): Promise<boolean> {
    if (isMarkdownFile(node.name)) return false;
    // 修饰键点击 = 显式新标签:跳过既有叶复用。
    if (!opts?.paneMode && this.activateExistingCodeLeaf(node.abs)) return true;
    let data: string;
    try {
      data = await readTextAny(node.abs);
    } catch {
      return false; // the shim view reports the failure with the mount name
    }
    // Our code view is a plain ItemView, not a TextFileView, so it mounts
    // without a file — no seed needed here (measured: setViewState on a
    // TextFileView type with no TFile yields the "empty" placeholder, which is
    // why the markdown path above has to borrow a live editor).
    const leaf = this.app.workspace.getLeaf((opts?.paneMode ?? 'tab') as PaneType);
    markLeafTabIcon(leaf, { name: node.name, rel: node.rel });
    await leaf.setViewState({
      type: VIEW_TYPE_EXTERNAL_CODE,
      active: true,
      state: {
        abs: node.abs,
        name: node.name,
        content: data,
        mountPath: mount.path,
        mountLabel: mount.label,
        // 右键「纯代码编辑器」入口:该文件覆盖为纯源码呈现(设置里可改默认)
        hybrid: false,
      },
    });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.refreshTabIcons();
    this.refreshTabIconsSoon();
    logOp(this, 'external.open', node.abs, 'ok', 'code-editor');
    return true;
  }

  /**
   * Fallback: the block-styled view that reads and writes the file directly.
   * Used when a real vault path cannot be created (e.g. the file is on another
   * volume). Same parser and serializer, so the markdown is identical — what is
   * missing is the native take-over, block references and backlinks.
   */
  private async openExternalInShimView(
    mount: ExternalMount,
    node: MountNode,
    opts?: { readOnly?: boolean; paneMode?: string | boolean },
  ): Promise<void> {
    let content: string;
    try {
      content = await readTextAny(node.abs);
    } catch (e) {
      // Name the mount, because the user clicked a row in a tree of many and
      // an absolute path alone would not tell them which one failed.
      new Notice(`无法读取「${mountDisplayName(mount)}」中的 ${node.name}：${String(e).slice(0, 90)}`);
      logOp(this, 'external.read', node.abs, 'error', String(e).slice(0, 200));
      return;
    }
    // Reuse the tab already showing this file instead of stacking duplicates.
    // 修饰键点击 = 显式新标签,跳过复用。
    if (!opts?.paneMode) {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXTERNAL_FILE)) {
        const view = leaf.view as ExternalFileView | null;
        if (view?.abs === node.abs && view.readOnly === false) {
          this.app.workspace.setActiveLeaf(leaf, { focus: true });
          return;
        }
      }
    }
    const leaf = this.app.workspace.getLeaf((opts?.paneMode ?? 'tab') as PaneType);
    markLeafTabIcon(leaf, { name: node.name, rel: node.rel });
    await leaf.setViewState({
      type: VIEW_TYPE_EXTERNAL_FILE,
      active: true,
      state: { abs: node.abs, name: node.name, readOnly: opts?.readOnly === true },
    });
    const view = leaf.view as ExternalFileView | null;
    if (view) await view.openExternal({ abs: node.abs, name: node.name, content, readOnly: opts?.readOnly });
    this.refreshTabIcons();
    this.refreshTabIconsSoon();
  }

  // ------------------------------------------------------------------
  // 虚拟文档树门面(2026-10-27 模块拆分)
  //
  // 库外文件的挂载面板/路由/查看器整体迁往 virtual-tree 模块。这里保留的四个
  // 方法是跨模块兼容门面:omnisearch/unified-search 按 legacyId 取本模块
  // (live.get('md-editor'),旧名 logseq),renderTree 经 host.plugin 调媒体打开——调用点不动,
  // 实现委托 virtualTreeOf()。virtual-tree 被禁用时门面降级为 Notice/空结果。
  // ------------------------------------------------------------------

  /** 库外文件叶策略(设置已迁 virtual-tree,经模块实例读)。 */
  private extSplitView(): boolean {
    return virtualTreeOf(this.app)?.settings.externalSplitView === true;
  }

  /** 兼容门面:打开一个库外挂载条目(omnisearch 搜索结果 / e2e 探针入口)。 */
  async openExternalEntry(
    mount: ExternalMount,
    node: MountNode,
    opts?: { readOnly?: boolean; forceCodeEditor?: boolean; forceBlockEditor?: boolean },
  ): Promise<void> {
    const dt = virtualTreeOf(this.app);
    if (!dt) {
      new Notice('虚拟文档树模块未启用，无法打开库外文件。');
      return;
    }
    await dt.openExternalEntry(mount, node, opts);
  }

  /** 兼容门面:库外媒体(图片/视频)→ virtual-tree 的增强查看器/播放器。 */
  async openExternalInView(viewType: string, spec: { abs: string; name?: string; t?: number }): Promise<void> {
    await virtualTreeOf(this.app)?.openExternalInView(viewType, spec);
  }

  /** 兼容门面:反查绝对路径属于哪个挂载(omnisearch 打开库外结果用)。 */
  resolveExternalMount(abs: string): { mount: ExternalMount; rel: string } | null {
    return virtualTreeOf(this.app)?.resolveExternalMount(abs) ?? null;
  }

  /** 兼容门面:列举库外可搜索文件(omnisearch / unified-search 的数据源)。 */
  listExternalSearchFiles(): Array<{ abs: string; name: string; mtime: number }> {
    return this.filterExternalForIndex(virtualTreeOf(this.app)?.listExternalSearchFiles() ?? []);
  }

  /** 协作式异步版:行走让出主线程,统一搜索的启动/周期推送走这条。 */
  async listExternalSearchFilesAsync(): Promise<Array<{ abs: string; name: string; mtime: number }>> {
    return this.filterExternalForIndex((await virtualTreeOf(this.app)?.listExternalSearchFilesAsync()) ?? []);
  }

  /**
   * 库外文件（绝对路径）的索引忽略过滤：与库内同一份黑白名单。
   * 挂载扫描是索引收录的第一道门——在这里滤掉，统一搜索/omnisearch 的
   * 库外推送清单就不会包含它们，守护进程侧连 stat 都省。
   */
  private filterExternalForIndex<T extends { abs: string }>(files: T[]): T[] {
    const rules = compileIndexIgnore(this.indexIgnoreConfig());
    if (!rules.active) return files;
    return files.filter((f) => !isIndexIgnoredPath(f.abs, rules));
  }

  /**
   * virtual-tree 的操作日志转发入口:virtual-tree 不 import 本模块(分层规则),
   * 经插件表运行时反查把 mount.add / external.open 等记录写进同一条
   * .logseq-editor/log.jsonl。
   */
  logOpPublic(op: string, file: string, status: 'ok' | 'error' | 'skipped', detail = ''): void {
    logOp(this, op, file, status, detail);
  }

  /**
   * HeaderMenuHost 适配面（headerPath 面包屑）：externalMounts 已随挂载域迁往
   * virtual-tree、revealInSystem 是 VirtualTreePlugin 的方法，这里合成一个满足
   * HeaderMenuHost 的对象给三个库外视图，避免它们各自摸 virtualTreeOf。
   */
  get headerMenuHost(): HeaderMenuHost {
    const dt = virtualTreeOf(this.app);
    return {
      settings: { externalMounts: dt?.settings.externalMounts },
      app: this.app,
      // mount is ExternalMountLike by the interface, but headerPath only ever
    // feeds back entries taken from host.settings.externalMounts — i.e. these
    // are full virtual-tree ExternalMounts at runtime.
    openExternalEntry: (mount, node) => this.openExternalEntry(mount as ExternalMount, node),
      revealInSystem: (abs) => dt?.revealInSystem(abs),
      // 右键上下文菜单（面包屑段/文件名/路径面板行）：库外文件夹/文件的完整
      // 菜单（重命名/删除/复制路径/系统操作 + 其他插件 file-menu 转发项）。
      paneMenuHost: dt
        ? {
            app: this.app,
            canOpenNativeExternal: () => this.canOpenNativeExternal(),
            revealInSystem: (abs) => dt.revealInSystem(abs),
            openWithSystem: (abs) => { void openWithSystemDefaultAt(abs); },
            refreshMounts: () => dt.refreshMounts(),
            vaultBasePath: () => dt.vaultBasePath(),
            // 「同步到库」：库外标签页的 ⋮ / 面包屑右键也能把当前文件
            // （或文件夹）用 mklink 链接进库；状态与执行统一走 virtual-tree。
            syncStateFor: (abs) => dt.syncStateFor(abs),
            syncToVault: (abs, name, isDir) => dt.syncToVault(abs, name, isDir),
            linkedStateFor: (abs, name) => dt.linkedStateFor(abs, name),
            unlinkToVault: (abs, name) => dt.unlinkToVault(abs, name),
            // 标签页 ⋮ 的「打开方式」子菜单用同一份自定义应用配置
            // （2026-11-24 用户：更多按钮里要有其他打开方式）。
            openWithApps: () => dt.settings.openWithApps ?? [],
          }
        : undefined,
    };
  }

  /**
   * 原生 markdown 视图的头部路径补画（用户 2026-11-03：原生编辑器打开库内或
   * 库外文件也一样，点路径弹同级文件面板）。全量 markdown 叶子逐个处理，
   * applyNativeMarkdownHeaderPath 内部有 marker 判断，同文件不重画。
   */
  applyNativeHeaderPaths(): void {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      applyNativeMarkdownHeaderPath(this.app, leaf, this.headerMenuHost);
    }
  }
}
