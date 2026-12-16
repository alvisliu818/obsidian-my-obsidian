/**
 * One Tine editor for the whole workspace.
 *
 * Tine's graph lives in WASM inside the iframe and is built from the entire
 * vault. Giving every tab its own iframe therefore meant paying a full vault
 * read and a full parse each time a page was opened. Instead this host owns a
 * single frame that never moves between documents: it is one child of
 * `document.body`, laid over whichever view is in front, and shrunk to a
 * transparent stub (still running) when no view holds it.
 *
 * Two ways to put a page on screen:
 *  - hot: the running frame is asked over RPC to open the page in place, which
 *    only pushes that note's current text into the existing graph;
 *  - cold: the frame is rebuilt with `?path=`, used when there is no frame yet
 *    or the running one cannot answer.
 */
import { TFile, parseYaml, type App } from "obsidian";
import * as path from "node:path";
import { existsSync } from "node:fs";
import type TineOutlinePlugin from "./main";
import { TineBridge } from "./bridge";
import { normalizePagePropertyFormat, splitFrontmatter } from "./properties";
import type { TineShortcutCatalogRow } from "./shortcutCatalog";
import { kernelCall } from "./kernelRegistry";
import { ensureStaticServer, serverToken } from "./server";
import { TineOutlineView } from "./view";

const MARKDOWN = /\.(md|markdown)$/i;

export type ShowResult = { ok: true } | { ok: false; message: string };

export class TineEditorHost {
  private readonly plugin: TineOutlinePlugin;
  private readonly app: App;
  private frame: HTMLIFrameElement | null = null;
  private bridge: TineBridge | null = null;
  private owner: TineOutlineView | null = null;
  private origin = "";
  private session = "";
  private loading: Promise<boolean> | null = null;
  /** Bumped whenever the frame is torn down; stale async boots see the mismatch and abort. */
  private frameVersion = 0;
  /** Vault path the current frame was cold-booted with (`null` for preload). */
  private bootedPath: string | null = null;
  private saveControlConfig: { enabled: boolean; delayMs: number } | null = null;
  private showing: { key: string; promise: Promise<ShowResult> } | null = null;
  /** Monotonic request id; only the newest show request may own the editor. */
  private showToken = 0;
  /** Serialize page switches so two tabs cannot interleave RPC responses. */
  private showQueue: Promise<void> = Promise.resolve();
  private carrier: HTMLElement | null = null;
  private container: HTMLElement | null = null;
  private geometryObserver: ResizeObserver | null = null;
  private readonly onWindowResize = () => this.syncGeometry();
  /** 无视图持有（Tine 标签页全关）后的空闲释放计时器：常驻 iframe 也回收内存。 */
  private parkedReleaseTimer: number | null = null;
  private warming = false;
  private disposed = false;
  /** 用户关掉过的页；下次重开先让前端 forget，避免旧 working set 挡住同一物理页。 */
  private readonly closedPaths = new Set<string>();
  /** Why the last page switch was refused (kept across frame rebuilds). */
  lastOpenFailure = "";

  constructor(plugin: TineOutlinePlugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    window.addEventListener("resize", this.onWindowResize);
  }

  /** The view currently holding the editor (its leaf is the one to open links from). */
  get current(): TineOutlineView | null {
    return this.owner;
  }

  /** Whether a live frame exists (preloaded or attached). */
  get live(): boolean {
    return !!this.frame && !!this.bridge && !this.disposed;
  }

  /**
   * Boot the editor in the background so the first open is already warm.
   * No page is requested: the app comes up on its own start screen and the
   * graph is built while the user is still doing something else.
   */
  preload(): void {
    if (this.disposed || this.frame || this.warming) return;
    this.warming = true;
    void this.ensureFrame(null)
      .catch((error) => console.error("Tine outline: preload failed", error))
      .finally(() => {
        this.warming = false;
      });
  }

  /**
   * Put `file` on screen inside `container`, taking the editor from its
   * previous view if needed. Returns the failure message when the frame
   * cannot be started at all (missing build, server error).
   *
   * Calls are de-duplicated by view and path: opening a leaf fires both
   * `setState` and `active-leaf-change`, and two page requests in flight
   * would race each other's acknowledgement — the loser would then think the
   * page was refused and rebuild the frame.
   */
  async show(container: HTMLElement, view: TineOutlineView, file: TFile): Promise<ShowResult> {
    const key = `${view.identityKey}\u0000${file.path}`;
    if (this.showing?.key === key) return this.showing.promise;
    const token = ++this.showToken;
    const promise = this.enqueueShow(
      () => this.doShow(container, view, file, token),
      token,
      { ok: true }
    );
    this.showing = { key, promise };
    try {
      return await promise;
    } finally {
      if (this.showing?.promise === promise) this.showing = null;
    }
  }

  /**
   * Run page switches one at a time. A show request superseded while it waits
   * in the queue is a no-op: its view will be served by the newer request.
   */
  private enqueueShow(
    run: () => Promise<ShowResult>,
    token: number,
    staleResult: ShowResult
  ): Promise<ShowResult> {
    const previous = this.showQueue;
    let release!: () => void;
    this.showQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous
      .catch(() => undefined)
      .then(async () => {
        try {
          if (this.disposed || token !== this.showToken) return staleResult;
          return await run();
        } finally {
          release();
        }
      });
  }

  /** Drop the open PageHost buffer for `path` after a host-side disk write. */
  async discard(path: string): Promise<void> {
    await this.bridge?.discardPage(path);
  }

  /**
   * 用户关掉了这篇 Tine 页：丢掉 PageHost 的旧缓冲，下次重开先 forget。
   * 如果不清理，改过 `editor` 属性后再打开会撞上旧页的 working set，
   * Tine 会显示「physical page is no longer available at that path」。
   */
  markClosed(path: string): void {
    if (!path) return;
    this.closedPaths.add(path);
    void this.discard(path).catch(() => undefined);
  }

  /** Flush pending PageHost edits for `path` before a host-side read/write. */
  async flush(path: string): Promise<boolean> {
    return this.bridge ? this.bridge.flushPage(path) : true;
  }

  /** save-control 探针：当前 Tine 编辑器是否有未落盘的编辑。 */
  isDirty(path: string): boolean {
    return this.bridge ? this.bridge.isDirty(path) : false;
  }

  /** 整个共享 Tine 编辑器是否还有未保存的页。 */
  hasAnyDirty(): boolean {
    return this.bridge ? this.bridge.dirtyPaths().length > 0 : false;
  }

  /** 立刻把 Tine 里所有未落盘编辑写出去（Ctrl+S / 保存按钮 / 自动保存）。 */
  async saveAll(): Promise<boolean> {
    return this.bridge ? this.bridge.saveAll() : false;
  }

  /** save-control 下发自动落盘节奏（关=只标脏，Ctrl+S/保存并关闭才写）。 */
  configureSaveControl(opts: { enabled: boolean; delayMs: number }): void {
    this.saveControlConfig = { enabled: opts.enabled === true, delayMs: opts.delayMs };
    this.bridge?.configureAutoSave(this.saveControlConfig);
  }

  /** 「不保存并关闭/不保存并退出」：丢弃 PageHost 里的未落盘缓冲。 */
  async discardDirty(path?: string): Promise<void> {
    await this.bridge?.discardDirty(path);
  }

  /** 磁盘版本是否已超过当前桥接的页面缓冲（外部改了 frontmatter）。 */
  async isStale(path: string): Promise<boolean> {
    return this.bridge ? this.bridge.isStale(path) : false;
  }

  /** 这次文件变化是否来自 Tine 自己的写盘。 */
  isOwnWrite(path: string): boolean {
    return this.bridge ? this.bridge.isOwnWrite(path) : false;
  }

  /** 外部改了 frontmatter：先接管新头，再 flush 正文才不会被旧头覆盖。 */
  async adoptDiskFrontmatter(path: string): Promise<boolean> {
    return this.bridge ? this.bridge.adoptDiskFrontmatter(path) : false;
  }

  /**
   * 不重建 iframe 刷新当前页：先让前端切到 Journals 并 forget 旧页，
   * 再让宿主重新 page.open 这篇。失败时调用方仍可走重建兜底。
   */
  async reloadPage(file: TFile): Promise<boolean> {
    const bridge = this.bridge;
    if (!bridge) return false;
    const identity = await this.pageIdentity(file);
    // 完整 YAML 改了 title 后，内核 DTO 可能还在旧名字上；按新标题开页，
    // 否则 Page.tsx 会把这次打开当成「物理页改名」，被旧页的 active edit 挡住。
    // title 被删掉时页面名回到文件名，内核同样可能还记着旧标题。
    const displayName =
      (await this.displayNameFromDisk(file)) ||
      (identity.kind === "page" ? file.basename : identity.name);
    if (!(await bridge.forgetPageForReload(identity.name))) return false;
    return bridge.openPage(file, displayName, identity.kind);
  }

  /** Obsidian 页面属性里的 `title` 就是 Tine 的页面名；读盘拿最新值。 */
  private async displayNameFromDisk(file: TFile): Promise<string> {
    try {
      const parts = splitFrontmatter(await this.app.vault.cachedRead(file));
      if (!parts.yaml) return "";
      const parsed = parseYaml(parts.yaml) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
      const title = (parsed as Record<string, unknown>).title;
      return typeof title === "string" ? title.trim() : "";
    } catch {
      return "";
    }
  }

  /** Show Tine's Journals feed in a view that is not bound to a note. */
  async showJournals(container: HTMLElement, view: TineOutlineView): Promise<ShowResult> {
    const key = `${view.identityKey}\u0000@journals`;
    if (this.showing?.key === key) return this.showing.promise;
    const token = ++this.showToken;
    const promise = this.enqueueShow(
      () => this.doShowJournals(container, view, token),
      token,
      { ok: true }
    );
    this.showing = { key, promise };
    try {
      return await promise;
    } finally {
      if (this.showing?.promise === promise) this.showing = null;
    }
  }

  private async doShow(
    container: HTMLElement,
    view: TineOutlineView,
    file: TFile,
    token: number
  ): Promise<ShowResult> {
    const current = () => !this.disposed && token === this.showToken;
    if (!MARKDOWN.test(file.path)) {
      return { ok: false, message: `无法用 Tine 打开：${file.path} 不是 Markdown 文件` };
    }

    // A first open (or a frame dropped by the setting) boots with the page in
    // the URL, so the app opens it itself and there is no home screen flash.
    let openedByUrl = false;
    if (!this.live) {
      const mounted = await this.coldMount(file);
      if (!mounted.ok) return mounted;
      if (!current()) return { ok: true };
      // Concurrent opens share one cold boot; only the caller whose path won
      // the URL can return without an RPC openPage. The others fall through
      // and hot-switch the freshly booted frame to their own page.
      openedByUrl = this.bootedPath === file.path;
    } else if (this.frame && !this.frame.isConnected) {
      this.park();
    }

    if (!this.adopt(view, container)) return { ok: true };
    if (openedByUrl) {
      await this.bridge!.waitReady(90_000);
      return { ok: true };
    }

    // A preloaded frame may still be building its graph; wait for the front
    // end to say it is mounted before asking it to switch pages.
    if (!(await this.bridge!.waitReady(90_000))) {
      if (!current()) return { ok: true };
      const mounted = await this.coldMount(file);
      if (!mounted.ok) return mounted;
      if (!current()) return { ok: true };
      if (!this.adopt(view, container)) return { ok: true };
      return { ok: true };
    }

    // A parked frame the browser froze would swallow the request and only cost
    // the ack timeout; ask whether it is awake before sending the page.
    if (!(await this.bridge!.probe(2000))) {
      if (!current()) return { ok: true };
      this.lastOpenFailure = "the parked editor stopped answering";
      console.warn(`Tine outline: parked editor is unresponsive, rebuilding for ${file.path}`);
      const mounted = await this.coldMount(file);
      if (!mounted.ok) return mounted;
      if (!current()) return { ok: true };
      if (!this.adopt(view, container)) return { ok: true };
      return { ok: true };
    }
    if (!current()) return { ok: true };

    let answered = false;
    try {
      const identity = await this.pageIdentity(file);
      if (!current()) return { ok: true };
      if (this.closedPaths.delete(file.path)) {
        // 上一篇关掉时可能留下了前端 working set；重开前先让它忘掉旧页，
        // 否则同路径会被旧 transactional page 挡成「no longer available」。
        await this.bridge!.forgetPageForReload(identity.name).catch(() => false);
      }
      if (!current()) return { ok: true };
      answered = await this.bridge!.openPage(file, identity.name, identity.kind);
    } catch (error) {
      console.error("Tine outline: page switch failed", error);
    }
    if (answered) {
      if (!current()) return { ok: true };
      return { ok: true };
    }
    if (!current()) return { ok: true };

    // The graph does not know this page (created while parked, or a rename):
    // rebuild with the page in the URL, which the app opens on its own.
    console.warn(
      `Tine outline: rebuilding the frame for ${file.path} (${this.lastOpenFailure || "no answer"})`
    );
    const mounted = await this.coldMount(file);
    if (!mounted.ok) return mounted;
    if (!current()) return { ok: true };
    if (!this.adopt(view, container)) return { ok: true };
    return { ok: true };
  }

  /**
   * Switch the one running frame to Tine's Journals route. A cold frame boots
   * without a page, then the route notice moves it to the feed; a live frame
   * gets the same notice in place. The host waits for the front end to mount
   * and answer the probe first, so a parked/frozen frame is rebuilt instead of
   * swallowing the command.
   */
  private async doShowJournals(
    container: HTMLElement,
    view: TineOutlineView,
    token: number
  ): Promise<ShowResult> {
    const current = () => !this.disposed && token === this.showToken;
    if (this.frame && !this.frame.isConnected) this.park();

    if (!this.live) {
      const mounted = await this.coldMount(null);
      if (!mounted.ok) return mounted;
      if (!current()) return { ok: true };
    }
    if (!this.adopt(view, container)) return { ok: true };

    if (!(await this.bridge!.waitReady(90_000))) {
      if (!current()) return { ok: true };
      this.destroy();
      const mounted = await this.coldMount(null);
      if (!mounted.ok) return mounted;
      if (!current()) return { ok: true };
      if (!this.adopt(view, container)) return { ok: true };
      if (!(await this.bridge!.waitReady(90_000))) {
        return { ok: false, message: "Tine 前端尚未就绪，请重开这个标签页。" };
      }
    }

    if (!(await this.bridge!.probe(2000))) {
      if (!current()) return { ok: true };
      this.destroy();
      const mounted = await this.coldMount(null);
      if (!mounted.ok) return mounted;
      if (!current()) return { ok: true };
      if (!this.adopt(view, container)) return { ok: true };
      if (!(await this.bridge!.waitReady(90_000))) {
        return { ok: false, message: "Tine 编辑器没有响应，请重开这个标签页。" };
      }
    }
    if (!current()) return { ok: true };

    // A frame preloaded before the configured format landed uses Tine's
    // default journal names. Ask the live graph; a mismatch means a rebuild
    // from the host snapshot is cheaper than leaving "Dec 9th, 2026" on screen.
    const expectedFormat = this.plugin.journalTitleFormat().trim();
    if (expectedFormat) {
      const actualFormat = await this.bridge!.journalFormat();
      if (!current()) return { ok: true };
      if (actualFormat !== null && actualFormat !== expectedFormat) {
        this.destroy();
        const mounted = await this.coldMount(null);
        if (!mounted.ok) return mounted;
        if (!current()) return { ok: true };
        if (!this.adopt(view, container)) return { ok: true };
        if (!(await this.bridge!.waitReady(90_000))) {
          return { ok: false, message: "Tine 前端尚未就绪，请重开这个标签页。" };
        }
      }
    }
    if (!current()) return { ok: true };

    if (await this.bridge!.openJournals()) return { ok: true };
    return { ok: false, message: "Tine 没有响应 Journals 切换，请重开这个标签页。" };
  }

  /** This view is done with the editor: park it, or drop it if not kept warm. */
  release(view: TineOutlineView): void {
    if (this.owner !== view) return;
    this.owner = null;
    if (this.plugin.settings.preloadEditor !== true) {
      this.destroy();
      return;
    }
    this.park();
    this.scheduleParkedRelease();
  }

  /** 常驻 iframe 在无视图持有 5 分钟后释放（下次打开冷启动重建）。 */
  private scheduleParkedRelease(): void {
    if (this.parkedReleaseTimer !== null) window.clearTimeout(this.parkedReleaseTimer);
    this.parkedReleaseTimer = window.setTimeout(() => {
      this.parkedReleaseTimer = null;
      if (!this.owner && !this.disposed) this.destroy();
    }, 5 * 60_000);
  }

  private cancelParkedRelease(): void {
    if (this.parkedReleaseTimer !== null) {
      window.clearTimeout(this.parkedReleaseTimer);
      this.parkedReleaseTimer = null;
    }
  }

  /** Another leaf became active: if it is a Tine view, move the editor there. */
  focus(view: TineOutlineView): void {
    if (this.disposed) return;
    if (this.owner === view) {
      // Same tab shown again (its group came forward): just re-place it.
      view.revealEditor();
      return;
    }
    // Its own open is already under way; asking again would race that request.
    if (this.showing?.key.startsWith(`${view.identityKey}\u0000`)) return;
    void view.claimEditor();
  }

  notifyLinksChanged(): void {
    this.bridge?.notifyLinksChanged();
  }

  /** 设置页改了编辑器偏好：推给正在跑的 iframe，不用重开视图。 */
  syncEditorPrefs(): void {
    this.bridge?.applyEditorPrefs(this.plugin.editorPrefs());
  }

  /**
   * The settings page asks Tine itself for its command catalogue. A preloaded
   * frame already has it; a cold plugin starts the hidden frame once so settings
   * never has to guess labels or default bindings.
   */
  async requestShortcutCatalog(): Promise<TineShortcutCatalogRow[] | null> {
    if (this.disposed) return null;
    this.preload();
    const deadline = Date.now() + 20_000;
    while (!this.bridge && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    const bridge = this.bridge;
    if (!bridge) return null;
    if (!(await bridge.waitReady(45_000))) return null;
    return bridge.requestShortcutCatalog();
  }

  /** 读内核 GraphMeta；没有活着的 iframe 时返回 null（内核可能还没起来）。 */
  async readCoreMeta(): Promise<unknown> {
    return this.bridge ? this.bridge.readCoreMeta() : null;
  }

  /**
   * 跨块定位：块链接文件打开后，让 iframe 自己滚到那一块并闪一下。
   * 前端未就绪/找不到块时返回 `{ok:false, reason}`，调用方退回文字提示。
   */
  async revealBlock(
    block: string,
    text = "",
    timeoutMs = 12_000
  ): Promise<{ ok: boolean; matchedBy?: string; reason?: string }> {
    if (this.disposed) return { ok: false, reason: "editor-disposed" };
    const deadline = Date.now() + 20_000;
    while (!this.bridge && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    const bridge = this.bridge;
    if (!bridge) return { ok: false, reason: "editor-not-live" };
    if (!(await bridge.waitReady(45_000))) return { ok: false, reason: "editor-not-ready" };
    return bridge.revealBlock(block, text, timeoutMs);
  }

  /** 写内核 config.edn 里的图形开关；返回重开库后的新 meta。 */
  async writeCoreFlag(key: string, enabled: boolean): Promise<unknown> {
    return this.bridge ? this.bridge.writeCoreFlag(key, enabled) : null;
  }

  /** 插件设置页写盘后把新 meta 推给运行中的 iframe。 */
  applyGraphMeta(meta: unknown): void {
    this.bridge?.applyGraphMeta(meta);
  }

  /**
   * Tear down the live frame without touching the single-flight `loading`
   * task. `destroy()` also cancels any pending boot; failed boots call this
   * directly so their own `loading` slot is cleared by `ensureFrame`'s finally.
   */
  private resetFrame(): void {
    this.frameVersion += 1;
    this.cancelParkedRelease();
    if (this.owner) {
      const owner = this.owner;
      this.owner = null;
      owner.lostEditor();
    }
    this.bridge?.dispose();
    this.bridge = null;
    this.frame?.remove();
    this.frame = null;
    this.bootedPath = null;
    this.container = null;
    this.geometryObserver?.disconnect();
    this.geometryObserver = null;
    this.carrier?.remove();
    this.carrier = null;
    this.session = "";
    // Older concurrent boots could append a second iframe into the carrier and
    // lose the reference to the first one. Always sweep leftovers so an
    // orphaned frame (with a disposed bridge) cannot keep intercepting input.
    for (const stray of document.querySelectorAll("iframe.tine-outline-frame")) stray.remove();
    for (const stray of document.querySelectorAll(".tine-outline-parking")) stray.remove();
  }

  destroy(): void {
    this.loading = null;
    this.resetFrame();
  }

  // ------------------------------------------------------------- internals

  private adopt(view: TineOutlineView, container: HTMLElement): boolean {
    const active = this.app.workspace.activeLeaf;
    const activeView = active?.view;
    if (activeView instanceof TineOutlineView && activeView !== view) {
      // A background/restored leaf finished booting after the user already
      // switched tabs. Never let it steal the editor from the active tab;
      // ask the active one to claim it after this queue item finishes.
      this.scheduleActiveTineClaim();
      return false;
    }
    this.cancelParkedRelease();
    if (this.owner && this.owner !== view) this.owner.lostEditor();
    this.owner = view;
    view.takeEditor();
    this.attach(container);
    return true;
  }

  /** Recover from a stale show finishing while another Tine tab is active. */
  private scheduleActiveTineClaim(): void {
    window.setTimeout(() => {
      if (this.disposed) return;
      const active = this.app.workspace.activeLeaf;
      const view = active?.view;
      if (!(view instanceof TineOutlineView) || this.owner === view) return;
      this.focus(view);
    }, 0);
  }

  /**
   * Point the (never moved) frame at this view's content element.
   *
   * The iframe lives for the whole session as one child of `document.body`:
   * re-parenting an iframe re-creates its document in Chromium, which would
   * reload Tine and rebuild the graph — the very cost this host exists to
   * avoid. Instead the carrier is a fixed overlay whose rectangle follows the
   * view it belongs to.
   */
  private attach(container: HTMLElement): void {
    if (!this.frame) return;
    this.mountCarrier();
    this.container = container;
    if (!this.geometryObserver) {
      this.geometryObserver = new ResizeObserver(() => this.syncGeometry());
    }
    this.geometryObserver.disconnect();
    this.geometryObserver.observe(container);
    this.syncGeometry();
  }

  /** Re-place the overlay after the workspace changed (tab shown, panes moved). */
  reveal(view: TineOutlineView, container: HTMLElement): void {
    if (this.owner !== view) return;
    this.attach(container);
  }

  /** Keep the overlay exactly over the view's content element. */
  private syncGeometry(): void {
    const carrier = this.carrier;
    if (!carrier || !this.container?.isConnected) {
      this.park();
      return;
    }
    const rect = this.container.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) {
      // The leaf's tab group is hidden: stop covering the screen.
      this.park();
      return;
    }
    carrier.style.left = `${rect.left}px`;
    carrier.style.top = `${rect.top}px`;
    carrier.style.width = `${rect.width}px`;
    carrier.style.height = `${rect.height}px`;
    carrier.style.opacity = "1";
    carrier.style.pointerEvents = "auto";
  }

  private mountCarrier(): void {
    if (!this.carrier) {
      const carrier = document.createElement("div");
      carrier.className = "tine-outline-parking";
      // Fixed overlay, deliberately never `visibility:hidden` and never
      // off-screen: a document the browser considers unseen can be frozen, and
      // a frozen frame stops answering page requests.
      carrier.style.cssText =
        "position:fixed;top:0;left:0;width:1200px;height:800px;overflow:hidden;" +
        "opacity:0;pointer-events:none;z-index:20;contain:layout;";
      this.carrier = carrier;
    }
    if (!this.carrier.isConnected) document.body.appendChild(this.carrier);
    if (this.frame && this.frame.parentElement !== this.carrier) this.carrier.appendChild(this.frame);
  }

  /** Stop covering anything, but stay laid out so the app keeps running. */
  private park(): void {
    if (!this.frame) return;
    this.mountCarrier();
    this.container = null;
    this.geometryObserver?.disconnect();
    const carrier = this.carrier!;
    carrier.style.left = "0px";
    carrier.style.top = "0px";
    carrier.style.width = "1200px";
    carrier.style.height = "800px";
    carrier.style.opacity = "0";
    carrier.style.pointerEvents = "none";
  }

  private async coldMount(file: TFile | null): Promise<ShowResult> {
    const started = await this.ensureFrame(file);
    if (!started) {
      return {
        ok: false,
        message:
          "Tine 前端尚未构建或部署。请在本插件目录下运行模块构建（modules/tine-outline-editor）并重新部署。",
      };
    }
    return { ok: true };
  }

  /**
   * Tine's route compares `path`, display `name` and `kind` against the page
   * DTO, so the cold-boot URL must carry the DTO's values rather than the
   * file's basename. Journal files are named `2026_09_20` but display as
   * `Sep 20th, 2026` and are `kind=journal`; treating them as ordinary pages
   * makes the route reject the page after the host has already opened it.
   */
  private async pageIdentity(file: TFile): Promise<{ name: string; kind: "journal" | "page" }> {
    const normalized = file.path.replace(/\\/g, "/");
    const guessed: "journal" | "page" = /(^|\/)journals\//i.test(normalized) ? "journal" : "page";
    // A page's `title` is the name Tine displays (and the name a later reload
    // forgets). Use it for the route too, so one physical file keeps one page
    // slot whether it was opened from the tree, a reload, or a cold mount.
    const title = guessed === "page" ? await this.displayNameFromDisk(file) : "";
    // The numeric filename is the display name only when the graph's journal
    // title format is `yyyy_MM_dd`. Any other format makes the WASM graph call
    // the same file `Dec 9th, 2026`; guessing here would make Tine's cold route
    // reject the page with "physical page no longer available at that path".
    if (
      guessed === "journal" &&
      /^\d{4}_\d{2}_\d{2}$/.test(file.basename) &&
      this.plugin.journalTitleFormat().trim() === "yyyy_MM_dd"
    ) {
      return { name: file.basename, kind: "journal" };
    }
    // Obsidian lets two notes share a basename or a `title`; Tine's name owner
    // would answer only one of them. Ask for this exact path first, so opening
    // `a/Same.md` never returns the DTO of `b/Same.md`.
    try {
      const reply = await kernelCall("pageByPath", { path: normalized }, 8_000);
      const dto = reply.json as { id?: string; name?: string; kind?: string } | null;
      if (reply.found && dto && (!dto.id || dto.id === normalized)) {
        return {
          name: title || dto.name || file.basename,
          kind: dto.kind === "journal" ? "journal" : "page",
        };
      }
    } catch {
      // An older kernel has no path read; fall back to the name query below.
    }
    for (const kind of [guessed, guessed === "journal" ? "page" : "journal"] as const) {
      try {
        const reply = await kernelCall("page", { name: file.basename, kind }, 8_000);
        const dto = reply.json as { id?: string; name?: string; kind?: string } | null;
        if (reply.found && dto && (!dto.id || dto.id === normalized)) {
          return {
            name: title || dto.name || file.basename,
            kind: dto.kind === "journal" ? "journal" : "page",
          };
        }
      } catch {
        // Fall through to the basename; a missing DTO must not block opening.
      }
    }
    return { name: title || file.basename, kind: guessed };
  }

  /**
   * Create (or rebuild) the frame. `file` puts that page in the URL; null
   * boots the app with no page, which is what preloading and page switches
   * want. Concurrent callers share one boot.
   */
  private ensureFrame(file: TFile | null): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    // One cold boot at a time. A second caller joins the in-flight boot and
    // later hot-switches to its own page if the URL booted a different one.
    if (this.loading) return this.loading;
    if (this.frame && this.frame.isConnected && !file) return Promise.resolve(true);
    const task = this.buildFrame(file);
    this.loading = task;
    const clear = () => {
      if (this.loading === task) this.loading = null;
    };
    task.then(clear, clear);
    return task;
  }

  private async buildFrame(file: TFile | null): Promise<boolean> {
    const root = this.assetRoot();
    if (!root) return false;

    let port = 0;
    try {
      port = await ensureStaticServer(root);
    } catch (error) {
      console.error("Tine outline: static server failed", error);
      return false;
    }
    if (this.disposed) return false;

    this.resetFrame();
    const version = this.frameVersion;
    this.origin = `http://127.0.0.1:${port}`;
    this.session = crypto.randomUUID();

    let identity: { name: string; kind: "journal" | "page" } | null = null;
    if (file) {
      identity = await this.pageIdentity(file);
      if (this.disposed || version !== this.frameVersion) return false;
    }

    const src = new URL(`${this.origin}/index.html`);
    src.searchParams.set("session", this.session);
    src.searchParams.set("token", serverToken());
    // 前端用它区分 Obsidian 嵌入模式：没有 config.edn，桌面端的改名提示不适用。
    src.searchParams.set("host", "obsidian");
    // Tine 的编辑器偏好由插件保存：iframe 自带的那份存储活不过重启。
    src.searchParams.set("prefs", JSON.stringify(this.plugin.editorPrefs()));
    if (file && identity) {
      src.searchParams.set("path", file.path);
      src.searchParams.set("name", identity.name);
      src.searchParams.set("kind", identity.kind);
    }

    const frame = document.createElement("iframe");
    frame.className = "tine-outline-frame";
    frame.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:var(--background-primary);";
    // The frame is served from a loopback origin, not `app://obsidian.md`, so
    // it is already cross-origin to Obsidian and cannot reach the host DOM.
    // Chrome warns (and sandboxing is weakened) whenever allow-scripts and
    // allow-same-origin are combined, so this deliberately uses a plain
    // cross-origin iframe instead of a sandbox with that pair.
    frame.setAttribute("allow", "clipboard-read; clipboard-write");
    this.frame = frame;
    this.bootedPath = file?.path ?? null;
    // A frame that is not in a document never boots, so it parks first and a
    // view moves it into place later.
    this.park();

    this.bridge = new TineBridge({
      app: this.app,
      session: this.session,
      token: serverToken(),
      origin: this.origin,
      frame,
      onError: (message) => console.error("Tine outline host:", message),
      onOpenFailure: (reason) => {
        this.lastOpenFailure = reason;
      },
      syncProperties: () => this.plugin.settings.syncProperties !== false,
      propertiesFormat: () => normalizePagePropertyFormat(this.plugin.editorPrefs().pagePropertiesFormat),
      kernelGraph: () => this.plugin.settings.kernelGraph === true,
      onCoreMeta: (meta) => this.plugin.rememberCoreMeta(meta),
      onFileWritten: (path) => this.plugin.gitAuto.noteChange(path),
      onDirtyChange: () => this.plugin.tineDirtyChanged(),
      onPagesSaved: (changes) => this.plugin.noteTinePagesSaved(changes),
      onEditorPrefsChange: (patch) => { void this.plugin.updateEditorPrefs(patch); },
      linkOpensInNewTab: (explicit) => this.plugin.linkOpensInNewTab(explicit),
      openLinkedFile: (file, newTab) => this.plugin.openLinkedFile(file, newTab),
      currentTinePath: () => this.owner?.path ?? "",
      journalTitleFormat: () => this.plugin.journalTitleFormat(),
      initialPages: () => this.plugin.openTinePaths(),
      links: {
        index: () => this.plugin.treeLinks.dto(),
        open: (name, options) => {
          const owner = this.owner;
          return this.plugin.treeLinks.open(name, {
            newTab: options?.newTab === true,
            leaf: owner?.leaf,
            sourcePath: owner?.path ?? "",
          });
        },
        invalidate: () => this.plugin.treeLinks.invalidate(),
      },
      blockLinks: {
        state: (paths) => Promise.resolve(this.plugin.blockLinkState(paths)),
        reveal: (path) => this.plugin.revealBlockLink(path),
        locate: (path) => this.plugin.locateBlockLink(path),
      },
    });

    if (this.saveControlConfig) this.bridge.configureAutoSave(this.saveControlConfig);
    const loaded = new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), 15_000);
      frame.addEventListener(
        "load",
        () => {
          window.clearTimeout(timer);
          resolve(true);
        },
        { once: true }
      );
    });
    // Attach the load listener before assigning `src`: a local static server
    // can finish loading before a listener added afterwards runs, which used
    // to make a successfully loaded frame report "前端尚未构建或部署".
    frame.src = src.toString();
    const ok = await loaded;
    if (!ok || this.disposed || version !== this.frameVersion) {
      if (version === this.frameVersion) this.resetFrame();
      return false;
    }
    return true;
  }

  private assetRoot(): string | null {
    const manifestDir = this.plugin.manifest.dir;
    if (!manifestDir) return null;
    // Obsidian's manifest.dir is vault-relative; existsSync would resolve it
    // against the app's process CWD instead of the vault.
    const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
    const absoluteManifestDir = path.isAbsolute(manifestDir)
      ? manifestDir
      : path.join(base, manifestDir);
    const candidates = [
      path.join(absoluteManifestDir, "tine-outline-editor", "web-dist"),
      path.join(absoluteManifestDir, "web-dist"),
    ];
    for (const candidate of candidates) {
      if (existsSync(path.join(candidate, "index.html"))) return candidate;
    }
    return null;
  }
}