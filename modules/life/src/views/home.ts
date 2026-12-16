/**
 * HOME 标签页(2026-11-19 阶段 D):一页聚合——今日库变化、库记录列表
 * (点击展开明细,总体/按文件夹双视图)、迷你月网格(任务/计划圆点)、
 * 任务/收件箱/习惯/计时摘要(点击跳对应面板)、日记显示(今日/最近,
 * 阶段 D2)、库记录设置(折叠)。
 *
 * 数据源全部来自本模块 store(tasks 含收件箱/habits/plans/timer + vaultLog
 * 记录序列);打开即全量渲染,操作后局部重绘(store 薄层惯例)。
 * 库记录引擎见 ../vaultLog(纯逻辑);调度与手动打点在 main.ts。
 * 日记数据源 = md-editor 的 journal 体系(journalPathFor + openJournalFor,
 * 经 moduleInstance 运行时取 md-editor 实例, dailyNote.ts 同款调用)。
 */
import { TFile, ItemView, Notice, type EventRef, type WorkspaceLeaf } from 'obsidian';
import { journalPathFor, openJournalFor } from '../../../md-editor/src/features/dailyNote';
import { addDays } from '../../../md-editor/src/core/journalDate';
import type LifePlugin from '../main';
import type LogseqEditorPlugin from '../../../md-editor/src/main';
import { VIEW_LIFE_HOME } from './homeTypes';
import { SnapshotPreviewModal } from './snapshotPreview';
import { monthGrid, todayKey, formatDuration, dateKey, parseDateKey, daysInMonth, localClockFromIso } from '../util';
import { normalizeHomeSectionOrder } from '../homeSections';
import { completeTask, openTasksDueOn, taskOccursOn } from '../taskModel';
import { habitCount, habitDueOn, habitIsDone, habitIsSkipped, habitTarget, habitWeekMet } from '../habitModel';
import { VIEW_LIFE_TASKS } from './tasks';
import { changeSummary, filterVaultLogRecordsByDate, sortVaultLogRecordsDesc } from '../../../vault-log/src/vaultLog';
import type { VaultLogRecord } from '../../../vault-log/src/types';
import {
	renderDiffListsInto,
	renderRecordListInto,
	renderRecordSummaryRow,
	type VaultLogUiState,
} from '../../../vault-log/src/views/vaultLogRender';
import { vaultLogApi } from '../vaultLogBridge';

export { VIEW_LIFE_HOME };

/** Git 历史条目(HOME 区块用到的字段;来自 obsidian-git GitManager.log)。 */
interface GitCommitLite {
	hash: string;
	date: string;
	message: string;
	author?: { name?: string };
	diff?: { changed?: number; files?: Array<{ path: string; vaultPath?: string; fromPath?: string }> };
}

/** 保存历史快照(HOME 区块;来自 save-control.listAllSnapshotFiles)。 */
interface SaveSnapshotLite {
	timestamp: string;
	name?: string;
	favorite?: boolean;
	filePath: string;
	content?: string;
}

interface SnapshotFileLite {
	targetPath: string;
	kind: 'vault' | 'external';
	lastAt: string;
	count: number;
	snapshots: SaveSnapshotLite[];
}

/** 保存历史目录树节点(2026-11-24 用户:按文件夹 = 逐级目录树)。 */
interface SavePathNode {
	name: string;
	/** 完整目录路径(根 = '';收起状态按它记键) */
	fullPath: string;
	dirs: Map<string, SavePathNode>;
	files: SnapshotFileLite[];
}

interface SaveControlApi {
	listAllSnapshotFiles?: () => Promise<SnapshotFileLite[]>;
	readSnapshotContent?: (filePath: string) => Promise<{ content?: string } | null>;
}

interface GitModuleApi {
	gitManager?: {
		log?: (file?: string, relativeToVault?: boolean, limit?: number) => Promise<GitCommitLite[]>;
	};
	tools?: {
		openDiff?: (opts: Record<string, unknown>) => void;
	};
}

export class LifeHomeView extends ItemView {
	/** 库记录明细视图:overall = 总体列表;folder = 按顶级文件夹分组 */
	private detailMode: 'overall' | 'folder' = 'folder';
	/** 明细展开针对的记录 */
	private detailRecordId: string | null = null;
	/** 目录树收起集(共享渲染层按「记录id::路径」记键) */
	private collapsedDirs = new Set<string>();
	private settingsOpen = false;
	/** 今日库变化(实时 diff)明细是否展开(2026-11-22) */
	private todayLiveExpanded = false;
	/** 库记录日期筛选(2026-11-21 用户):yyyy-mm-dd,''=全部;只存视图 UI state,不落盘 */
	private filterDate = '';
	/** Git 历史(HOME 区块,2026-11-22 用户):异步缓存 + 展开集 */
	private gitLog: GitCommitLite[] | null = null;
	private gitLogError = '';
	private gitLogExpanded = new Set<string>();
	private gitRetryTimer: number | null = null;
	private gitRetryCount = 0;
	/** 保存历史(HOME 区块,2026-11-22 用户):所有有历史的文件 + 列表/按文件夹 */
	private saveFiles: SnapshotFileLite[] = [];
	private saveDetailMode: 'overall' | 'folder' = 'overall';
	private saveExpanded = new Set<string>();
	private saveCollapsedDirs = new Set<string>();
	private saveHistoryError = '';
	/** HOME 大日历(2026-11-24 用户):当前展示年月 + 选中日期(视图状态,不落盘) */
	private calYear = new Date().getFullYear();
	private calMonth0 = new Date().getMonth();
	private calSelectedKey = todayKey();
	/** 懒加载(2026-11-22 用户:提高启动速度):首次渲染推迟到启动空闲后,
	 * 且只在本视图可见时执行;历史数据加载也一并推迟。 */
	private lazyRendered = false;
	private lazyScheduled = false;
	private lazyTimer: number | null = null;
	private lazyIdleId: number | null = null;
	/** 切回/打开文件后延迟刷新 HOME(等 md-editor 的 file-open 先把最近列表更新完) */
	private visibleRefreshTimer: number | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: LifePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_LIFE_HOME;
	}

	getDisplayText(): string {
		return 'HOME';
	}

	getIcon(): string {
		return 'home';
	}

	async onOpen(): Promise<void> {
		// 懒加载:启动阶段只挂空壳,内容与历史(Git/保存历史)等启动空闲后
		// 再渲染——HOME 自动打开也不再阻塞 Obsidian 首屏。
		this.contentEl.addClass('life-home');
		this.contentEl.createDiv({ cls: 'life-home-muted', text: '加载中…' });
		this.scheduleLazyRender();
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', () => {
				if (!this.lazyRendered) this.scheduleLazyRender();
				else this.scheduleVisibleRefresh();
			}),
		);
		this.registerEvent(
			this.app.workspace.on('file-open', () => {
				if (this.lazyRendered) this.scheduleVisibleRefresh();
			}),
		);
		this.register(() => {
			if (this.lazyTimer !== null) window.clearTimeout(this.lazyTimer);
			if (this.visibleRefreshTimer !== null) window.clearTimeout(this.visibleRefreshTimer);
			const cancel = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
			if (this.lazyIdleId !== null && typeof cancel === 'function') cancel(this.lazyIdleId);
		});
		// obsidian-git 在 life 之后才建好 gitManager:就绪/刷新事件到达时补拉一次
		const ws = this.app.workspace as unknown as { on(name: string, cb: () => void): EventRef };
		this.registerEvent(ws.on('obsidian-git:refreshed', () => void this.refreshGitHistory()));
		this.registerEvent(ws.on('obsidian-git:status-changed', () => void this.refreshGitHistory()));
		this.register(() => {
			if (this.gitRetryTimer !== null) window.clearTimeout(this.gitRetryTimer);
		});
	}

	/** 视图当前是否可见(后台标签页不渲染;首次激活时再排)。 */
	private isViewVisible(): boolean {
		const el = this.containerEl as HTMLElement & { isShown?: () => boolean };
		return typeof el.isShown === 'function' ? el.isShown() : el.getClientRects().length > 0;
	}

	/** 切回 HOME 或打开文件后小延迟重绘,确保最近文件列表拿到最新数据。 */
	private scheduleVisibleRefresh(): void {
		if (this.visibleRefreshTimer !== null) return;
		this.visibleRefreshTimer = window.setTimeout(() => {
			this.visibleRefreshTimer = null;
			if (this.lazyRendered && this.isViewVisible()) this.render();
		}, 80);
	}

	/** 懒渲染调度:启动空闲时执行一次(2s 超时兜底),不可见则等激活事件。 */
	private scheduleLazyRender(): void {
		if (this.lazyRendered || this.lazyScheduled) return;
		this.lazyScheduled = true;
		const run = (): void => {
			this.lazyScheduled = false;
			this.lazyIdleId = null;
			this.lazyTimer = null;
			if (this.lazyRendered) return;
			if (!this.isViewVisible()) return; // 后台标签:等 active-leaf-change
			this.lazyRendered = true;
			this.render();
			void this.loadHomeHistory();
		};
		const idle = (window as unknown as {
			requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
		}).requestIdleCallback;
		if (typeof idle === 'function') {
			this.lazyIdleId = idle(run, { timeout: 2000 });
		} else {
			this.lazyTimer = window.setTimeout(run, 60);
		}
	}

	/** 外部刷新入口(记录/设置变更后由 LifePlugin 调)。 */
	refresh(): void {
		// 首次渲染还没发生:只重新排队懒渲染(启动期不抢跑)
		if (!this.lazyRendered) {
			this.scheduleLazyRender();
			return;
		}
		this.render();
	}

	// ------------------------------------------------------------------
	// HOME 历史区块(2026-11-22 用户):Git 提交 + 保存历史(参考库记录)
	// ------------------------------------------------------------------

	/** 取并入模块实例(与 ExternalCodeView/life 其他跨模块调用同款鸭子类型)。 */
	private hostModule<T>(id: string): T | null {
		const host = (
			this.app as unknown as {
				plugins?: {
					plugins?: Record<string, { moduleInstance?: (id: string) => unknown } | undefined>;
				};
			}
		).plugins?.plugins?.['obsidian-my-obsidian'];
		return (host?.moduleInstance?.(id) as T | undefined) ?? null;
	}

	private async loadHomeHistory(): Promise<void> {
		await Promise.all([this.fetchGitHistory(), this.fetchSaveHistory()]);
		this.render();
	}

	private async fetchGitHistory(): Promise<void> {
		try {
			const git = this.hostModule<GitModuleApi>('obsidian-git');
			const mgr = git?.gitManager;
			if (!mgr?.log) {
				this.gitLog = [];
				this.gitLogError = 'Git 模块未就绪（稍后自动重试，或点「刷新」）。';
				this.scheduleGitRetry();
				return;
			}
			this.gitLog = (await mgr.log(undefined, true, 10)) ?? [];
			this.gitLogError = '';
			this.gitRetryCount = 0;
		} catch (e) {
			this.gitLog = [];
			this.gitLogError = `读取 Git 历史失败:${String(e).slice(0, 100)}`;
			this.scheduleGitRetry();
		}
	}

	private scheduleGitRetry(): void {
		if (this.gitRetryTimer !== null || this.gitRetryCount >= 5) return;
		this.gitRetryCount++;
		this.gitRetryTimer = window.setTimeout(() => {
			this.gitRetryTimer = null;
			void this.refreshGitHistory();
		}, 4000);
	}

	private async refreshGitHistory(): Promise<void> {
		// 懒加载未完成时不抢跑渲染(首次渲染后会统一拉一次)
		if (!this.lazyRendered) return;
		const before = `${this.gitLog ? this.gitLog.length : 'null'}|${this.gitLogError}`;
		await this.fetchGitHistory();
		const after = `${this.gitLog ? this.gitLog.length : 'null'}|${this.gitLogError}`;
		if (after !== before) this.render();
	}

	private async fetchSaveHistory(): Promise<void> {
		const sc = this.hostModule<SaveControlApi>('save-control');
		if (!sc?.listAllSnapshotFiles) {
			this.saveFiles = [];
			this.saveHistoryError = '保存历史模块未启用。';
			return;
		}
		try {
			this.saveFiles = (await sc.listAllSnapshotFiles()) ?? [];
			this.saveHistoryError = '';
		} catch (e) {
			this.saveFiles = [];
			this.saveHistoryError = `读取保存历史失败:${String(e).slice(0, 100)}`;
		}
	}

	private async refreshSaveHistory(): Promise<void> {
		await this.fetchSaveHistory();
		this.render();
	}

	private async previewSnapshot(targetPath: string, snap: SaveSnapshotLite): Promise<void> {
		const sc = this.hostModule<SaveControlApi>('save-control');
		try {
			const rec = await sc?.readSnapshotContent?.(snap.filePath);
			new SnapshotPreviewModal(
				this.app,
				`${targetPath} · ${this.fmtWhen(snap.timestamp)}`,
				rec?.content ?? snap.content ?? '',
			).open();
		} catch (e) {
			new Notice(`读取历史版本失败:${String(e).slice(0, 80)}`);
		}
	}

	/** 保存历史区块:所有有历史的文件;列表或按文件夹(逐级目录树)。 */
	private renderSaveSection(container: HTMLElement): void {
		const head = container.createDiv({ cls: 'life-home-sec-head' });
		head.createDiv({
			cls: 'life-home-sec-title',
			text: `保存历史${this.saveFiles.length ? `（${this.saveFiles.length} 个文件）` : ''}`,
		});
		const btns = head.createDiv({ cls: 'life-home-head-btns' });
		const refresh = btns.createEl('button', { cls: 'life-home-mode-btn', text: '刷新' });
		refresh.addEventListener('click', () => void this.refreshSaveHistory());
		// 云端历史版本(2026-11-22 用户):OneDrive / 百度同步空间是逐文件接口,
		// 没法在 HOME 里全量枚举;入口放在挂载面板的文件右键。
		const cloudBtn = btns.createEl('button', { cls: 'life-home-mode-btn', text: '云端历史' });
		cloudBtn.setAttr('title', 'OneDrive / 百度同步空间:在挂载面板右键文件 →「云端历史版本」');
		cloudBtn.addEventListener('click', () => {
			// 优先走 virtual-tree 自己的激活逻辑(统一文件面板/左侧栏,和 ribbon 一致)
			const vt = this.hostModule<{ activatePanel?: (t: string) => Promise<void> }>('virtual-tree');
			if (vt?.activatePanel) void vt.activatePanel('vt-mount-panel');
			else void this.openModuleView('vt-mount-panel');
			new Notice('在挂载面板右键 OneDrive / 百度网盘文件 →「云端历史版本」。');
		});

		if (this.saveHistoryError) {
			container.createDiv({ cls: 'life-home-muted', text: this.saveHistoryError });
			return;
		}
		if (this.saveFiles.length === 0) {
			container.createDiv({ cls: 'life-home-muted', text: '还没有任何保存历史。' });
			return;
		}
		// 列表 / 按文件夹:两个常显按钮(与「库记录」同款),当前模式高亮。
		const modeRow = container.createDiv({ cls: 'life-home-mode-row' });
		for (const [label, mode] of [
			['列表', 'overall'],
			['按文件夹', 'folder'],
		] as const) {
			const btn = modeRow.createEl('button', { cls: 'life-home-mode-btn', text: label });
			if (this.saveDetailMode === mode) btn.addClass('is-active');
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.saveDetailMode = mode;
				this.render();
			});
		}
		// 文件可能很多(实测 215+):列表区独立滚动,别把 HOME 拉成无限长
		const list = container.createDiv({ cls: 'life-home-hist-list' });
		if (this.saveDetailMode === 'overall') {
			// 列表模式只看最近 10 个文件(2026-11-24 用户);按文件夹模式可看全部
			const shown = this.saveFiles.slice(0, 10);
			for (const file of shown) this.renderSaveFileRow(list, file, 0);
			if (this.saveFiles.length > shown.length) {
				list.createDiv({
					cls: 'life-home-muted',
					text: `…还有 ${this.saveFiles.length - shown.length} 个文件(切到「按文件夹」查看全部)`,
				});
			}
			return;
		}
		this.renderSaveTree(list, this.buildSaveTree(), 0);
	}

	/** 保存历史文件路径 → 逐级目录树(根节点自身不渲染)。 */
	private buildSaveTree(): SavePathNode {
		const root: SavePathNode = { name: '', fullPath: '', dirs: new Map(), files: [] };
		for (const file of this.saveFiles) {
			const segs = file.targetPath.replace(/\\/g, '/').split('/').filter(Boolean);
			segs.pop(); // 末段是文件名
			let node = root;
			for (const seg of segs) {
				let next = node.dirs.get(seg);
				if (!next) {
					next = {
						name: seg,
						fullPath: node.fullPath ? `${node.fullPath}/${seg}` : seg,
						dirs: new Map(),
						files: [],
					};
					node.dirs.set(seg, next);
				}
				node = next;
			}
			node.files.push(file);
		}
		return root;
	}

	/** 目录(含子目录)里的文件总数。 */
	private countSaveTreeFiles(node: SavePathNode): number {
		let n = node.files.length;
		for (const child of node.dirs.values()) n += this.countSaveTreeFiles(child);
		return n;
	}

	/** 目录树递归渲染:目录行可收起,深度用左内边距表达。 */
	private renderSaveTree(container: HTMLElement, node: SavePathNode, depth: number): void {
		const pad = (d: number): string => `padding-left:${6 + d * 14}px`;
		for (const dir of [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
			const collapsed = this.saveCollapsedDirs.has(dir.fullPath);
			const row = container.createDiv({ cls: 'life-home-hist-row is-dir', attr: { style: pad(depth) } });
			row.createSpan({ cls: 'life-home-hist-chevron', text: collapsed ? '▸' : '▾' });
			row.createSpan({ cls: 'life-home-hist-msg', text: dir.name });
			row.setAttr('title', dir.fullPath);
			row.createSpan({ cls: 'life-home-hist-meta', text: `${this.countSaveTreeFiles(dir)} 个文件` });
			row.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (collapsed) this.saveCollapsedDirs.delete(dir.fullPath);
				else this.saveCollapsedDirs.add(dir.fullPath);
				this.render();
			});
			if (!collapsed) this.renderSaveTree(container, dir, depth + 1);
		}
		const files = [...node.files].sort((a, b) =>
			this.saveBaseName(a.targetPath).localeCompare(this.saveBaseName(b.targetPath)),
		);
		for (const file of files) this.renderSaveFileRow(container, file, depth);
	}

	private saveBaseName(path: string): string {
		return path.replace(/\\/g, '/').split('/').pop() || path;
	}

	private renderSaveFileRow(container: HTMLElement, file: SnapshotFileLite, depth: number): void {
		const expanded = this.saveExpanded.has(file.targetPath);
		const row = container.createDiv({
			cls: 'life-home-hist-row',
			attr: { style: `padding-left:${6 + depth * 14}px` },
		});
		row.createSpan({ cls: 'life-home-hist-chevron', text: expanded ? '▾' : '▸' });
		row.createSpan({ cls: 'life-home-hist-msg', text: this.saveBaseName(file.targetPath) });
		row.setAttr('title', file.targetPath);
		row.createSpan({
			cls: 'life-home-hist-meta',
			text: `${file.kind === 'external' ? '库外 · ' : ''}${file.count} 版本 · ${this.fmtWhen(file.lastAt)}`,
		});
		row.addEventListener('click', () => {
			if (expanded) this.saveExpanded.delete(file.targetPath);
			else this.saveExpanded.add(file.targetPath);
			this.render();
		});
		if (!expanded) return;
		const box = container.createDiv({
			cls: 'life-home-hist-files',
			attr: { style: `margin-left:${24 + depth * 14}px` },
		});
		for (const snap of file.snapshots.slice(0, 10)) {
			const srow = box.createDiv({ cls: 'life-home-hist-row is-snap' });
			srow.createSpan({ cls: 'life-home-hist-msg', text: `${snap.name || '自动保存'}${snap.favorite ? ' ★' : ''}` });
			srow.createSpan({
				cls: 'life-home-hist-meta',
				text: `${this.fmtWhen(snap.timestamp)} · ${(snap.content ?? '').length} 字`,
			});
			srow.setAttr('title', '点击预览该历史版本');
			srow.addEventListener('click', (ev) => {
				ev.stopPropagation();
				void this.previewSnapshot(file.targetPath, snap);
			});
		}
		if (file.snapshots.length > 10) {
			box.createDiv({ cls: 'life-home-muted', text: `…还有 ${file.snapshots.length - 10} 个版本` });
		}
	}

	private openCommitFile(commit: GitCommitLite, file: { path: string; fromPath?: string }): void {
		const git = this.hostModule<GitModuleApi>('obsidian-git');
		if (git?.tools?.openDiff) {
			git.tools.openDiff({
				aFile: file.fromPath ?? file.path,
				aRef: `${commit.hash}^`,
				bFile: file.path,
				bRef: commit.hash,
			});
			return;
		}
		void this.openModuleView('git-history-view');
	}

	private async openModuleView(viewType: string): Promise<void> {
		const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf('tab');
		if (!leaf) return;
		await leaf.setViewState({ type: viewType, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	private fmtWhen(value: string): string {
		const d = new Date(value);
		if (Number.isNaN(d.getTime())) return value.slice(0, 16);
		const p = (n: number): string => String(n).padStart(2, '0');
		return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('life-home');
		const s = this.plugin.store.settings;
		const vl = vaultLogApi(this.app);
		const now = new Date();

		// ---- 头部:日期 + 立即记录按钮 ----
		const head = contentEl.createDiv({ cls: 'life-home-head' });
		head.createDiv({ cls: 'life-home-date', text: `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日` });
		const headBtns = head.createDiv({ cls: 'life-home-head-btns' });
		const recBtn = headBtns.createEl('button', { cls: 'life-home-rec-btn', text: '记录库变化' });
		recBtn.disabled = !vl;
		recBtn.addEventListener('click', () => void vl?.record('manual'));
		const gear = headBtns.createEl('button', { cls: 'life-home-gear', attr: { 'aria-label': '库记录设置' } });
		gear.setText('⚙');
		gear.disabled = !vl;
		gear.addEventListener('click', () => {
			this.settingsOpen = !this.settingsOpen;
			this.render();
		});

		// ---- 库记录设置(折叠;渲染层由 vault-log 模块提供) ----
		if (this.settingsOpen && vl) {
			const sec = contentEl.createDiv({ cls: 'life-home-section is-settings' });
			sec.createDiv({ cls: 'life-home-sec-title', text: '库记录设置' });
			vl.renderSettingsInto(sec, () => {
				vl.scheduleSave();
				void vl.refreshEditorDiffs();
			});
		}

		// ---- 各区块:顺序来自设置页「HOME 组件排序」(2026-11-22 用户) ----
		for (const id of normalizeHomeSectionOrder(s.homeSectionOrder)) {
			const sec = contentEl.createDiv({ cls: 'life-home-section' });
			switch (id) {
				case 'todayChanges':
					this.renderTodayChangesSection(sec);
					break;
				case 'recentFiles':
					this.renderRecentFilesSection(sec);
					break;
				case 'vaultLog':
					this.renderVaultLogSection(sec);
					break;
				case 'gitHistory':
					this.renderGitHistorySection(sec);
					break;
				case 'saveHistory':
					this.renderSaveSection(sec);
					break;
				case 'calendar':
					this.renderCalendarSection(sec);
					break;
				case 'diary':
					sec.createDiv({ cls: 'life-home-sec-title', text: '日记' });
					this.renderDiarySection(sec);
					break;
				case 'overview':
					sec.createDiv({ cls: 'life-home-sec-title', text: '今日概览' });
					this.renderLifeSummaries(sec);
					break;
			}
		}
	}

	/**
	 * 今日库变化(2026-11-22 用户语义):现在的库 vs 今天之前最后一次打点的库。
	 * 基线 = 插件启动时读入的 dayBaseline(昨天最后打点的快照);实时扫描当前
	 * 库算 diff,不再只显示今天已落盘记录里的数字。没有基线时回落旧行为。
	 */
	private renderTodayChangesSection(sec: HTMLElement): void {
		const head = sec.createDiv({ cls: 'life-home-sec-head' });
		head.createDiv({ cls: 'life-home-sec-title', text: '今日库变化' });
		const btns = head.createDiv({ cls: 'life-home-head-btns' });
		const refresh = btns.createEl('button', { cls: 'life-home-mode-btn', text: '刷新' });
		refresh.addEventListener('click', () => this.render());

		const vl = vaultLogApi(this.app);
		if (!vl) {
			sec.createDiv({ cls: 'life-home-muted', text: '(库记录模块未启用,今日库变化不可用)' });
			return;
		}
		const base = vl.dayBaseline;
		if (!base) {
			// 没有今日基线(升级后首日/快照缺失):回落显示最近一条记录
			const latest = vl.records[0] ?? null;
			if (latest) {
				renderRecordSummaryRow(sec, latest);
				sec.createDiv({
					cls: 'life-home-muted',
					text: `还没有今日基线;上面是最近一条记录(${latest.date.slice(5)})。`,
				});
			} else {
				sec.createDiv({ cls: 'life-home-muted', text: '还没有任何记录。点「记录库变化」打第一笔。' });
			}
			return;
		}

		const live = vl.todayChanges();
		if (!live) return;
		const diff = { added: live.added, modified: live.modified, deleted: live.deleted, renames: live.renames };
		const total = live.added.length + live.modified.length + live.deleted.length + live.renames.length;
		const today = todayKey();
		const baseLabel = !base.date
			? '上次打点'
			: base.date === today
				? `今天 ${base.at ? localClockFromIso(base.at) : ''} 首次打点`
				: `${base.date.slice(5)}${base.at ? ' ' + localClockFromIso(base.at) : ''} 最后打点`;
		const row = sec.createDiv({ cls: 'life-home-rec-summary is-live' });
		row.createSpan({ cls: 'life-home-rec-counts', text: changeSummary(diff, live.renames.length) });
		row.createSpan({ cls: 'life-home-rec-meta', text: `此刻 vs ${baseLabel}` });
		row.setAttr('title', '现在的库 与 今天之前最后一次打点时的库 对比(点击展开明细)');
		row.addEventListener('click', () => {
			this.todayLiveExpanded = !this.todayLiveExpanded;
			this.render();
		});
		if (total === 0) {
			sec.createDiv({ cls: 'life-home-muted', text: '与基线一致,今天还没有变化。' });
			return;
		}
		if (!this.todayLiveExpanded) return;

		const modeRow = sec.createDiv({ cls: 'life-home-mode-row' });
		for (const [label, mode] of [
			['总体', 'overall'],
			['按文件夹', 'folder'],
		] as const) {
			const btn = modeRow.createEl('button', { cls: 'life-home-mode-btn', text: label });
			if (this.detailMode === mode) btn.addClass('is-active');
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.detailMode = mode;
				this.render();
			});
		}
		const synthetic: VaultLogRecord = {
			id: 'today-live',
			at: new Date().toISOString(),
			date: today,
			trigger: 'manual',
			added: diff.added,
			modified: diff.modified,
			deleted: diff.deleted,
			renames: diff.renames,
			totalFiles: live.totalFiles,
		};
		const detail = sec.createDiv({ cls: 'life-home-rec-detail' });
		renderDiffListsInto(
			detail,
			synthetic,
			this.detailMode,
			{
				expandedIds: new Set([synthetic.id]),
				detailMode: this.detailMode,
				settingsOpen: false,
				collapsedDirs: this.collapsedDirs,
			},
			{
				onToggleRecord: () => undefined,
				onModeChange: (mode) => {
					this.detailMode = mode;
					this.render();
				},
				onManualRecord: () => void vl?.record('manual'),
				onOpenFile: (path) => void this.plugin.app.workspace.openLinkText(path, ''),
				onOpenModified: (path) => void vl?.openModifiedFileWithDiff(path),
				onCompareFile: (path) => void vl?.openRecordDiffView(path),
			},
		);
	}

	/** 库记录列表(倒序;日期筛选,与独立库记录面板同款)。 */
	private renderVaultLogSection(sec: HTMLElement): void {
		const vl = vaultLogApi(this.app);
		sec.createDiv({ cls: 'life-home-sec-title', text: '库记录' });
		if (!vl) {
			sec.createDiv({ cls: 'life-home-muted', text: '(库记录模块未启用)' });
			return;
		}
		// 日期筛选:选日期只看该天,「全部」清空恢复;状态不落盘
		const filterRow = sec.createDiv({ cls: 'life-home-head-btns' });
		const dateInput = filterRow.createEl('input', {
			cls: 'life-home-date-filter',
			attr: { type: 'date', 'aria-label': '按日期筛选记录' },
		});
		dateInput.value = this.filterDate;
		dateInput.addEventListener('change', () => {
			this.filterDate = dateInput.value.trim();
			this.render();
		});
		const clearBtn = filterRow.createEl('button', {
			cls: 'life-home-mode-btn',
			text: '全部',
			attr: { 'aria-label': '清除日期筛选,显示全部记录' },
		});
		clearBtn.addEventListener('click', () => {
			if (this.filterDate === '') return; // 已是全部,避免无谓重绘
			this.filterDate = '';
			this.render();
		});
		const shown = filterVaultLogRecordsByDate(sortVaultLogRecordsDesc(vl.records), this.filterDate);
		if (this.filterDate !== '' && shown.length === 0) {
			sec.createDiv({ cls: 'life-home-muted', text: `${this.filterDate} 当天没有记录。点「全部」清除筛选。` });
		} else if (shown.length === 0) {
			sec.createDiv({ cls: 'life-home-muted', text: '暂无记录。' });
		} else {
			const ui: VaultLogUiState = {
				expandedIds: this.detailRecordId ? new Set([this.detailRecordId]) : new Set(),
				detailMode: this.detailMode,
				settingsOpen: this.settingsOpen,
				collapsedDirs: this.collapsedDirs,
			};
			renderRecordListInto(sec, shown.slice(0, 10), ui, {
				onToggleRecord: (id) => {
					this.detailRecordId = this.detailRecordId === id ? null : id;
					this.render();
				},
				onModeChange: (mode) => {
					this.detailMode = mode;
					this.render();
				},
				onManualRecord: () => void vl?.record('manual'),
				onOpenFile: (path) => void this.plugin.app.workspace.openLinkText(path, ''),
				onOpenModified: (path) => void vl?.openModifiedFileWithDiff(path),
				onCompareFile: (path) => void vl?.openRecordDiffView(path),
			});
		}
	}

	/** Git 历史:最近 10 条提交,展开看文件。 */
	private renderGitHistorySection(sec: HTMLElement): void {
		const gitHead = sec.createDiv({ cls: 'life-home-sec-head' });
		gitHead.createDiv({ cls: 'life-home-sec-title', text: 'Git 历史' });
		const gitBtns = gitHead.createDiv({ cls: 'life-home-head-btns' });
		const gitRefresh = gitBtns.createEl('button', { cls: 'life-home-mode-btn', text: '刷新' });
		gitRefresh.addEventListener('click', () => void this.loadHomeHistory());
		const gitOpen = gitBtns.createEl('button', { cls: 'life-home-mode-btn', text: '历史视图' });
		gitOpen.addEventListener('click', () => void this.openModuleView('git-history-view'));
		if (this.gitLog === null) {
			sec.createDiv({ cls: 'life-home-muted', text: '加载中…' });
		} else if (this.gitLogError) {
			sec.createDiv({ cls: 'life-home-muted', text: this.gitLogError });
		} else if (this.gitLog.length === 0) {
			sec.createDiv({ cls: 'life-home-muted', text: '暂无提交。' });
		} else {
			for (const c of this.gitLog) {
				const expanded = this.gitLogExpanded.has(c.hash);
				const row = sec.createDiv({ cls: 'life-home-hist-row' });
				row.createSpan({ cls: 'life-home-hist-chevron', text: expanded ? '▾' : '▸' });
				row.createSpan({ cls: 'life-home-hist-hash', text: c.hash.slice(0, 7) });
				const msg = row.createSpan({ cls: 'life-home-hist-msg', text: c.message.split('\n')[0] || '(无提交信息)' });
				msg.setAttr('title', c.message);
				row.createSpan({
					cls: 'life-home-hist-meta',
					text: `${c.author?.name ?? ''} · ${this.fmtWhen(c.date)} · ${c.diff?.changed ?? 0} 文件`,
				});
				row.addEventListener('click', () => {
					if (expanded) this.gitLogExpanded.delete(c.hash);
					else this.gitLogExpanded.add(c.hash);
					this.render();
				});
				if (!expanded) continue;
				const files = c.diff?.files ?? [];
				const box = sec.createDiv({ cls: 'life-home-hist-files' });
				if (!files.length) {
					box.createDiv({ cls: 'life-home-muted', text: '没有文件变更（合并/空提交）。' });
					continue;
				}
				for (const f of files.slice(0, 20)) {
					const frow = box.createDiv({ cls: 'life-home-hist-file', text: f.path });
					frow.setAttr('title', '打开该提交的差异');
					frow.addEventListener('click', (ev) => {
						ev.stopPropagation();
						this.openCommitFile(c, f);
					});
				}
				if (files.length > 20) {
					box.createDiv({ cls: 'life-home-muted', text: `…还有 ${files.length - 20} 个文件` });
				}
			}
		}
	}

	/** 大日历区块:迷你月网格 + 选中日明细(任务/计划/文件变化)。 */
	private renderCalendarSection(sec: HTMLElement): void {
		sec.createDiv({ cls: 'life-home-sec-title', text: '大日历' });
		sec.createDiv({ cls: 'life-home-muted', text: '点日期切换当日明细(任务/计划/文件变化);完整版在「大日历」面板 →' });
		this.renderMiniCalendar(sec);
	}


	/** 迷你月网格:点日期切换;任务/计划圆点保留。 */
	private renderMiniCalendar(container: HTMLElement): void {
		const s = this.plugin.store.settings;
		const today = todayKey();

		// 月份导航(2026-11-24 用户:日期可点击切换;跨月看历史变化)
		const bar = container.createDiv({ cls: 'life-home-cal-bar' });
		const prev = bar.createEl('button', { cls: 'life-home-mode-btn', text: '‹', attr: { 'aria-label': '上一月' } });
		prev.addEventListener('click', () => this.shiftMiniCalendar(-1));
		bar.createSpan({ cls: 'life-home-cal-title', text: `${this.calYear} 年 ${this.calMonth0 + 1} 月` });
		const next = bar.createEl('button', { cls: 'life-home-mode-btn', text: '›', attr: { 'aria-label': '下一月' } });
		next.addEventListener('click', () => this.shiftMiniCalendar(1));
		const todayBtn = bar.createEl('button', { cls: 'life-home-mode-btn', text: '今天' });
		todayBtn.addEventListener('click', () => {
			const now = new Date();
			this.calYear = now.getFullYear();
			this.calMonth0 = now.getMonth();
			this.calSelectedKey = todayKey();
			this.render();
		});

		const cells = monthGrid(this.calYear, this.calMonth0, today);
		const grid = container.createDiv({ cls: 'life-home-cal' });
		const headRow = grid.createDiv({ cls: 'life-home-cal-row is-head' });
		for (const w of ['一', '二', '三', '四', '五', '六', '日']) headRow.createSpan({ cls: 'life-home-cal-wd', text: w });
		for (const cell of cells) {
			const cellEl = grid.createDiv({
				cls:
					'life-home-cal-cell' +
					(cell.inMonth ? '' : ' is-out') +
					(cell.key === today ? ' is-today' : '') +
					(cell.key === this.calSelectedKey ? ' is-selected' : ''),
			});
			cellEl.createSpan({ cls: 'life-home-cal-day', text: String(cell.day) });
			const taskCount = s.tasks.filter((t) => !t.done && taskOccursOn(t, cell.key)).length;
			const planCount = s.plans.filter((p) => p.date === cell.key).length;
			if (taskCount > 0) cellEl.createSpan({ cls: 'life-home-cal-dot is-task', text: String(taskCount) });
			if (planCount > 0) cellEl.createSpan({ cls: 'life-home-cal-dot is-plan', text: String(planCount) });
			cellEl.addEventListener('click', () => {
				this.calSelectedKey = cell.key;
				// 点到前后月填充格 → 连同月份一起切换
				if (!cell.inMonth) {
					const d = parseDateKey(cell.key);
					if (d) {
						this.calYear = d.getFullYear();
						this.calMonth0 = d.getMonth();
					}
				}
				this.render();
			});
		}

		this.renderMiniCalendarDetail(container);
	}

	/** 月份切换:保持选中日的「几号」,超出当月天数时收敛到月末。 */
	private shiftMiniCalendar(delta: number): void {
		this.calMonth0 += delta;
		while (this.calMonth0 < 0) {
			this.calMonth0 += 12;
			this.calYear--;
		}
		while (this.calMonth0 > 11) {
			this.calMonth0 -= 12;
			this.calYear++;
		}
		const selected = parseDateKey(this.calSelectedKey);
		const day = Math.min(selected ? selected.getDate() : 1, daysInMonth(this.calYear, this.calMonth0));
		this.calSelectedKey = dateKey(new Date(this.calYear, this.calMonth0, day));
		this.render();
	}

	/** 选中日明细:任务/计划(含已完成)+ 文件变化(开关控制)。 */
	private renderMiniCalendarDetail(container: HTMLElement): void {
		const key = this.calSelectedKey;
		const s = this.plugin.store.settings;
		const detail = container.createDiv({ cls: 'life-home-cal-detail' });
		detail.createDiv({ cls: 'life-home-cal-detail-title', text: `${key} 明细` });

		const tasks = s.tasks.filter((t) => taskOccursOn(t, key));
		const plans = s.plans.filter((p) => p.date === key);
		if (!tasks.length && !plans.length) {
			detail.createDiv({ cls: 'life-home-muted', text: '当天没有任务和计划。' });
		} else {
			const bindToggle = (row: HTMLElement, toggle: () => void, checked: boolean): void => {
				row.setAttr('role', 'checkbox');
				row.setAttr('aria-checked', checked ? 'true' : 'false');
				row.tabIndex = 0;
				row.addEventListener('click', () => toggle());
				row.addEventListener('keydown', (ev) => {
					if (ev.key !== 'Enter' && ev.key !== ' ') return;
					ev.preventDefault();
					toggle();
				});
			};
			for (const t of tasks.slice(0, 8)) {
				const row = detail.createDiv({
					cls: 'life-home-cal-item' + (t.done ? ' is-done' : ''),
				});
				row.createDiv({ cls: 'life-tasks__box', text: t.done ? '☑' : '☐' });
				row.createSpan({ cls: 'life-home-cal-item-text', text: `[任务${t.done ? '✓' : ''}] ${t.title}` });
				// 整行可点：HOME 明细没有独立的编辑态，点一下就是完成/撤销。
				// 重复任务要把「当前明细的日期」作为下一实例锚点。
				bindToggle(
					row,
					() => {
						const s = this.plugin.store.settings;
						completeTask(
							s.tasks,
							t.id,
							(ids) => {
								s.tasks = s.tasks.filter((x) => !ids.includes(x.id));
							},
							key,
						);
						this.plugin.store.scheduleSave();
						this.render();
					},
					t.done,
				);
			}
			if (tasks.length > 8) detail.createDiv({ cls: 'life-home-muted', text: `…还有 ${tasks.length - 8} 条任务` });
			for (const p of plans.slice(0, 8)) {
				const row = detail.createDiv({
					cls: 'life-home-cal-item' + (p.done ? ' is-done' : ''),
				});
				row.createDiv({ cls: 'life-tasks__box', text: p.done ? '☑' : '☐' });
				row.createSpan({
					cls: 'life-home-cal-item-text',
					text: `[计划${p.done ? '✓' : ''}] ${p.time ? p.time + ' ' : ''}${p.title}`,
				});
				bindToggle(
					row,
					() => {
						p.done = !p.done;
						this.plugin.store.scheduleSave();
						this.render();
					},
					p.done,
				);
			}
			if (plans.length > 8) detail.createDiv({ cls: 'life-home-muted', text: `…还有 ${plans.length - 8} 条计划` });
		}

		this.renderMiniCalendarFiles(detail, key);
	}

	/** 当日文件变化:今天走实时 diff(启动基线),历史日聚合库记录。 */
	private renderMiniCalendarFiles(detail: HTMLElement, key: string): void {
		const s = this.plugin.store.settings;
		const showAdded = s.homeCalendarShowAdded !== false;
		const showModified = s.homeCalendarShowModified !== false;
		if (!showAdded && !showModified) return;

		const vl = vaultLogApi(this.app);
		const files = this.collectCalendarFiles(key);
		const added = showAdded ? files.added : [];
		const modified = showModified ? files.modified : [];
		if (!added.length && !modified.length) {
			const hasData = key === todayKey() || !!vl?.records.some((r) => r.date === key);
			detail.createDiv({
				cls: 'life-home-muted',
				text: hasData ? '当天没有新增/修改的文件。' : '当天没有库记录,无法显示文件变化。',
			});
			return;
		}

		detail.createDiv({ cls: 'life-home-cal-files-title', text: '文件变化' });
		const box = detail.createDiv({ cls: 'life-home-cal-files' });
		const rec: VaultLogRecord = {
			id: `calendar-${key}`,
			at: `${key}T00:00:00`,
			date: key,
			trigger: 'manual',
			added,
			modified,
			deleted: [],
			totalFiles: 0,
		};
		renderDiffListsInto(
			box,
			rec,
			'overall',
			{ expandedIds: new Set([rec.id]), detailMode: 'overall', settingsOpen: false },
			{
				onToggleRecord: () => undefined,
				onModeChange: () => undefined,
				onManualRecord: () => void vl?.record('manual'),
				onOpenFile: (path) => void this.app.workspace.openLinkText(path, ''),
				onOpenModified: (path) => void vl?.openModifiedFileWithDiff(path),
				onCompareFile: (path) => void vl?.openRecordDiffView(path),
			},
		);
	}

	/** 某日新增/修改文件:今天实时 diff,历史日聚合当日库记录(新增优先)。
	 *  数据与聚合都在 vault-log 模块里(它的记录它自己最清楚),这里只读结果。 */
	private collectCalendarFiles(key: string): { added: string[]; modified: string[] } {
		const files = vaultLogApi(this.app)?.filesOnDate(key);
		return files ?? { added: [], modified: [] };
	}

	/**
	 * 最近文件:优先用 md-editor 持久化的「最近使用」列表(与侧栏面板同源,
	 * 重启后仍保留);md-editor 不可用或列表为空时回落到 Obsidian 自带的
	 * workspace.getLastOpenFiles()。只显示仍在库中的文件,点击打开。
	 */
	private renderRecentFilesSection(sec: HTMLElement): void {
		const head = sec.createDiv({ cls: 'life-home-sec-head' });
		head.createDiv({ cls: 'life-home-sec-title', text: '最近文件' });
		const btns = head.createDiv({ cls: 'life-home-head-btns' });
		const refresh = btns.createEl('button', { cls: 'life-home-mode-btn', text: '刷新' });
		refresh.addEventListener('click', () => this.render());

		const paths: string[] = [];
		const seen = new Set<string>();
		const pushPath = (value: unknown): void => {
			if (typeof value !== 'string' || !value || seen.has(value)) return;
			if (!(this.app.vault.getAbstractFileByPath(value) instanceof TFile)) return;
			seen.add(value);
			paths.push(value);
		};
		const md = this.hostModule<{ settings?: { recentFiles?: unknown } }>('md-editor');
		const persisted = md?.settings?.recentFiles;
		if (Array.isArray(persisted)) {
			for (const p of persisted) pushPath(p);
		}
		if (paths.length === 0) {
			const ws = this.app.workspace as unknown as { getLastOpenFiles?: () => unknown };
			const workspaceRecent = typeof ws.getLastOpenFiles === 'function' ? ws.getLastOpenFiles() : null;
			if (Array.isArray(workspaceRecent)) {
				for (const p of workspaceRecent) pushPath(p);
			}
		}

		if (paths.length === 0) {
			sec.createDiv({ cls: 'life-home-muted', text: '还没有最近打开的文件。' });
			return;
		}
		const list = sec.createDiv({ cls: 'life-home-recent' });
		for (const p of paths) {
			const file = this.app.vault.getAbstractFileByPath(p);
			if (!(file instanceof TFile)) continue;
			const row = list.createDiv({ cls: 'life-home-recent-row' });
			row.createSpan({ cls: 'life-home-recent-name', text: file.name });
			const dir = file.parent && file.parent.path !== '/' ? file.parent.path : '/';
			row.createSpan({ cls: 'life-home-recent-dir', text: dir });
			row.title = file.path;
			row.addEventListener('click', () => {
				void this.app.workspace.openLinkText(file.path, '', false);
			});
		}
	}

	/**
	 * 日记节(2026-11-19 阶段 D2):今日日记(存在=行+预览;不存在=创建按钮)
	 * + 最近 7 天的日记行。数据源 = md-editor 的 journal 体系(journalPathFor
	 * 解析路径 / openJournalFor 创建并打开)——运行时取 md-editor 模块实例。
	 */
	private renderDiarySection(container: HTMLElement): void {
		const host2 = window.app.plugins.plugins['obsidian-my-obsidian'] as unknown as { moduleInstance?: (id: string) => LogseqEditorPlugin | undefined };
		const md = host2?.moduleInstance?.('md-editor') as
			| LogseqEditorPlugin
			| undefined;
		if (!md) {
			container.createDiv({ cls: 'life-home-muted', text: '(md-editor 模块未启用,日记不可用)' });
			return;
		}
		const list = container.createDiv({ cls: 'life-home-diary' });
		list.createDiv({ cls: 'life-home-muted', text: '加载中…' });
		void (async () => {
			list.empty();
			const today = new Date();
			const todayPath = journalPathFor(md, today);
			const recent: { path: string; date: Date; file: TFile }[] = [];
			for (let i = 0; i < 7; i++) {
				const d = addDays(today, -i);
				const p = journalPathFor(md, d);
				const af = this.app.vault.getAbstractFileByPath(p);
				if (af instanceof TFile) recent.push({ path: p, date: d, file: af });
			}
			const todayFile = recent[0] && recent[0].date.getTime() >= new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() ? recent[0].file : null;
			const labelOf = (d: Date): string => {
				const p = (n: number) => String(n).padStart(2, '0');
				return `${p(d.getMonth() + 1)}/${p(d.getDate())}`;
			};
			const openRow = (p: string): void => {
				void this.app.workspace.openLinkText(p, '', false);
			};
			// 今日日记行:存在=高亮行(点击打开+预览);不存在=创建按钮
			if (todayFile) {
				const row = list.createDiv({ cls: 'life-home-diary-row is-today' });
				row.createSpan({ cls: 'life-home-diary-name', text: '今日日记' });
				row.createSpan({ cls: 'life-home-diary-meta', text: todayPath });
				row.addEventListener('click', () => openRow(todayPath));
			} else {
				const mk = list.createEl('button', { cls: 'life-home-mode-btn', text: '创建并打开今日日记' });
				mk.addEventListener('click', () => void openJournalFor(md, 0));
			}
			// 最近日记行(跳过今日;今天已在上方或缺失)
			for (const r of recent.slice(todayFile ? 1 : 0)) {
				const row = list.createDiv({ cls: 'life-home-diary-row' });
				row.createSpan({ cls: 'life-home-diary-name', text: labelOf(r.date) + (r.path.endsWith(todayPath) ? '(今日)' : '') });
				row.createSpan({ cls: 'life-home-diary-meta', text: r.path });
				row.addEventListener('click', () => openRow(r.path));
			}
			// 今日日记预览(前 6 行)
			if (todayFile) {
				try {
					const content = await this.app.vault.cachedRead(todayFile);
					const lines = content.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('---')).slice(0, 6);
					for (const line of lines) {
						list.createDiv({ cls: 'life-home-diary-preview', text: line.slice(0, 80) });
					}
				} catch {
					/* 预览失败静默 */
				}
			}
		})();
	}

	/** 今日概览:任务/收件箱/习惯/计时四卡,点击跳对应面板。 */
	private renderLifeSummaries(container: HTMLElement): void {
		const s = this.plugin.store.settings;
		const today = todayKey();
		const cards = container.createDiv({ cls: 'life-home-cards' });
		const mkCard = (title: string, lines: string[], panel: string, icon: string, onClick?: () => void) => {
			const card = cards.createDiv({ cls: 'life-home-card is-clickable' });
			card.createDiv({ cls: 'life-home-card-title', text: `${icon} ${title}` });
			if (lines.length === 0) card.createDiv({ cls: 'life-home-muted', text: '(空)' });
			for (const line of lines.slice(0, 5)) card.createDiv({ cls: 'life-home-card-line', text: line });
			card.addEventListener('click', onClick ?? (() => void this.plugin.activatePanel(panel)));
		};
		// 无 due 的重复任务由 taskOccursOn 按规则展开，不能只看 t.due===today；
		// 收件箱/已完成由 openTasksDueOn 统一排除。
		const dueToday = openTasksDueOn(s.tasks, today);
		const prio = s.tasks.filter((t) => !t.inbox && !t.done && t.priority === 2).slice(0, 3);
		mkCard(
			'任务',
			[...dueToday.slice(0, 3).map((t) => `[今日] ${t.title}`), ...prio.map((t) => `[高优] ${t.title}`)],
			'life-tasks',
			'✅',
		);
		mkCard(
			'收件箱',
			s.tasks.filter((t) => t.inbox && !t.done).slice(0, 5).map((t) => t.title),
			VIEW_LIFE_TASKS,
			'📥',
			() => {
				void this.plugin.openTasksInbox();
			},
		);
		const activeHabits = s.habits.filter((h) => !h.archived);
		const dueHabits = activeHabits.filter(
			(h) =>
				h.start <= today &&
				habitDueOn(h, today) &&
				!habitIsSkipped(h, today) &&
				(!habitWeekMet(h, today) || habitIsDone(h, today)),
		);
		const doneHabits = dueHabits.filter((h) => habitIsDone(h, today)).length;
		const habitLines = dueHabits.slice(0, 5).map((h) => {
			const count = habitCount(h, today);
			const mark = habitIsDone(h, today) ? '✓' : count > 0 ? `${count}/${habitTarget(h)}` : '○';
			return `${mark} ${h.emoji ? h.emoji + ' ' : ''}${h.name}`;
		});
		if (activeHabits.length === 0) habitLines.push('(空)');
		else if (dueHabits.length === 0) habitLines.push('今天没有安排');
		mkCard(
			dueHabits.length > 0 ? `习惯 ${doneHabits}/${dueHabits.length}` : '习惯',
			habitLines,
			'life-habits',
			'🔥',
		);
		const run = s.timerRun;
		if (run && !run.paused) {
			const remain = run.kind === 'stopwatch' ? Date.now() - run.startedAt : Math.max(0, run.baseMs - (Date.now() - run.startedAt));
			mkCard('计时', [`${run.kind === 'pomodoro' ? '番茄' : run.kind === 'countdown' ? '倒计时' : '正计时'} ${formatDuration(remain)}${run.label ? ' · ' + run.label : ''}`], 'life-timer', '⏱');
		} else {
			mkCard('计时', ['(未运行)'], 'life-timer', '⏱');
		}
	}
}