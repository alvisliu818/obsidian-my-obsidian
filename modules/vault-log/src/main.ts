/**
 * 库记录（Vault Log）模块 —— 2026-12-04 从 life 拆出。
 *
 * 职责（原来都挤在 LifePlugin 里，约 500 行调度 + 1300 行视图）：
 *  - 引擎：全库文件签名快照、相对上次的变化（含重命名识别）——见 ./vaultLog；
 *  - 调度：0 点 / 每日时间点 / 固定周期 / 退出时自动打点，判定是纯函数；
 *  - 存储：记录与设置在自己的数据片；签名快照另存 sidecar（data.json 不吃
 *    万级签名表），路径仍是插件目录下 vault-log-*.json —— 与拆分前一致，
 *    老文件直接续用，不动一个字节；
 *  - 视图：库记录面板（life-vaultlog）+ 修改对比（life-vault-diff）。视图
 *    类型字符串保持原样，旧布局里存着的叶子照样还原；
 *  - 修改对比：git HEAD / 上次记录时点两条基线、CM6 装点、VSCode diff、撤回。
 *
 * 与 life 的关系：life 的 HOME 只是**消费方**（今日库变化、库记录区块、日历
 * 当日文件），通过 moduleInstance('vault-log') 读这里的数据；本模块不反过来
 * 依赖 life（唯一例外是设置页里「每日摘要提醒」的文案，不涉及数据）。
 */
import {
	Menu,
	Notice,
	Platform,
	Plugin,
	TFile,
	type Tasks,
	type WorkspaceLeaf,
} from 'obsidian';
import {
	changeSummary,
	dailyDue,
	dayKeyOf,
	diffLines,
	diffWithRenames,
	filterSigTable,
	officeLockIgnorer,
	periodDue,
	scanVaultSig,
	type LineDiff,
	type VaultDiffWithRenames,
} from './vaultLog';
import {
	DEFAULT_VAULT_LOG_DATA,
	sanitizeVaultLogData,
	type VaultLogData,
	type VaultLogRecord,
	type VaultLogSnapshotFile,
	type VaultLogTrigger,
} from './types';
import { genId } from './util';
import { VIEW_LIFE_VAULTLOG, VaultLogPanelView } from './views/vaultlog';
import { VIEW_LIFE_DIFF, VaultLogDiffView } from './vaultLogDiffView';
import { dispatchVaultDiffToCm, setVaultDiffEntry, vaultDiffExtension } from './editorDiffCm6';
import { renderVaultLogSettingsInto } from './views/vaultLogRender';
import { VaultLogSettingTab } from './ui/settingsTab';

export const VIEW_VAULT_LOG = VIEW_LIFE_VAULTLOG;
export const VIEW_VAULT_LOG_DIFF = VIEW_LIFE_DIFF;

/** 今日/某日文件变化的形状（HOME 日历与今日库变化共用）。 */
export interface VaultLogFileChanges {
	added: string[];
	modified: string[];
}

export default class VaultLogPlugin extends Plugin {
	/** 模块数据片（记录 + 设置 + 调度水位）。 */
	data: VaultLogData = DEFAULT_VAULT_LOG_DATA;
	/** 今日基线 = 今天之前最后一次打点时的库快照。 */
	dayBaseline: VaultLogSnapshotFile | null = null;

	private recordTimer: number | null = null;
	private saveTimer: number | null = null;
	/** 退出打点只做一次：菜单「关闭 Obsidian 和内核」先调 recordBeforeQuit,
	 *  随后 workspace quit 事件不能再补一条重复记录。 */
	private quitRecordPromise: Promise<void> | null = null;
	private quitRecorded = false;
	/** The baseline snapshot is ~5 MB per file on the main vault. Loading it
	 *  inline blocked the tail of the module boot queue (including Tine) for
	 *  seconds; read it after the UI is up and refresh the consumers. */
	private dayBaselineLoading: Promise<void> | null = null;

	// ---- 编辑期对比(record 基线)-----------------------------
	private editorDiffRegistry = new Map<string, { diff: LineDiff }>();
	private vaultShadow = new Map<string, string>();
	private vaultShadowBytes = 0;
	private shadowReady = false;
	private static readonly SHADOW_FILE_CAP = 400 * 1024;
	private static readonly SHADOW_TOTAL_CAP = 48 * 1024 * 1024;

	async onload(): Promise<void> {
		this.data = sanitizeVaultLogData(await this.loadData());
		this.addSettingTab(new VaultLogSettingTab(this.app, this));

		this.registerView(VIEW_LIFE_VAULTLOG, (leaf) => new VaultLogPanelView(leaf, this));
		this.registerView(VIEW_LIFE_DIFF, (leaf) => new VaultLogDiffView(leaf, this));

		// 关闭 Obsidian 时自动打点：quit 事件带 Tasks，异步会被等待。
		// 菜单「关闭 Obsidian 和内核」走 remote.app.quit(),实测不触发这个事件
		//(2026-12-12 实报:关闭后库记录没有打点),所以宿主退出前还会直接调
		// recordBeforeQuit();这里保留为系统窗口关闭/原生退出的兜底。
		this.registerEvent(
			this.app.workspace.on('quit', (tasks: Tasks) => {
				tasks.add(async () => {
					try {
						await this.recordBeforeQuit();
					} catch (e) {
						console.warn('[vault-log] 退出时记录失败', e);
					}
				});
			}),
		);

		// 原生编辑器的修改装点：新增绿 / 修改蓝，点标记开对比视图。
		this.registerEditorExtension(vaultDiffExtension((path) => void this.openRecordDiffView(path)));
		this.app.workspace.onLayoutReady(() => {
			if (this.baselineKind() === 'record') {
				window.setTimeout(() => void this.buildVaultShadowBaseline(), 3000);
			}
		});

		// Do not hold the module queue (and the Tine module behind it) on the
		// multi-megabyte baseline read. Its consumers refresh once it lands.
		window.setTimeout(() => void this.loadStartupDayBaseline(), 0);

		// 30s 一查：0 点补打 / 每日时间点 / 固定周期。
		this.recordTimer = window.setInterval(() => void this.tick(), 30000);
		this.register(() => {
			if (this.recordTimer !== null) window.clearInterval(this.recordTimer);
			if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		});

		const ribbon = this.addRibbonIcon('archive', '库记录（左键面板 / 右键记录）', (ev) => {
			if (ev.button === 2) return;
			void this.openPanel();
		});
		ribbon.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			const menu = new Menu();
			menu.addItem((i) => i.setTitle('记录库变化').setIcon('save').onClick(() => void this.record('manual')));
			menu.addItem((i) => i.setTitle('打开库记录面板').setIcon('archive').onClick(() => void this.openPanel()));
			menu.showAtMouseEvent(ev);
		});

		this.addCommand({
			id: 'open-vault-log',
			name: '打开库记录面板',
			callback: () => void this.openPanel(),
		});
		this.addCommand({
			id: 'vault-log-record-now',
			name: '记录库变化（手动打点）',
			callback: () => void this.record('manual'),
		});
	}

	async onunload(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.persist();
	}

	// ------------------------------------------------------------------
	// 数据
	// ------------------------------------------------------------------


	get records(): VaultLogRecord[] {
		return this.data.records;
	}

	/** 合并写盘（设置改动用；30ms 内的连续改动只写一次）。 */
	scheduleSave(): void {
		if (this.saveTimer !== null) return;
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.persist();
		}, 30);
	}

	async persist(): Promise<void> {
		await this.saveData(this.data);
	}

	/** 设置面板渲染（HOME / 库记录面板 / 设置页共用同一渲染层）。 */
	renderSettingsInto(el: HTMLElement, onChange: () => void): void {
		renderVaultLogSettingsInto(el, this.data.settings, onChange);
	}

	/** 记录侧的「每日摘要提醒」水位（提醒本身在 life：任务/习惯是它的数据）。 */
	markReminded(dateKey: string): void {
		this.data.lastRemindDate = dateKey;
		this.scheduleSave();
	}

	// ------------------------------------------------------------------
	// 调度
	// ------------------------------------------------------------------

	private async tick(): Promise<void> {
		const s = this.data.settings;
		if (!s.enabled) return;
		const now = new Date();
		const today = dayKeyOf(now);
		if (s.midnightRecord !== false && this.data.lastMidnightDate !== today) {
			this.data.lastMidnightDate = today;
			await this.record('midnight');
			return;
		}
		if (dailyDue(now, s.dailyTime, this.data.lastDailyDate)) {
			await this.record('daily');
			return;
		}
		if (periodDue(now, s.periodMin, this.data.lastPeriodAt)) {
			await this.record('period');
		}
	}

	/**
	 * 记录库变化：全库签名快照 vs 上一次快照 → 重命名/新增/修改/删除。
	 *
	 * - 首次记录只建基线（否则全库报「新增」）；
	 * - 签名一致的 删除↔新增 配对成重命名/移动；
	 * - 自动触发零变化不落记录（防空记录刷屏），但 quit 例外：
	 *   用户要看到「这个时点关闭过」的打点（2026-12-12 实报）。
	 */
	async record(trigger: VaultLogTrigger = 'manual'): Promise<VaultLogRecord> {
		const s = this.data.settings;
		const ignorePath = officeLockIgnorer(s.ignoreOfficeLocks !== false);
		const cur = scanVaultSig(this.app.vault, ignorePath);
		const snap = await this.loadSnapshotFile(this.snapshotPath());
		// 主快照读不到不能当「首次记录」：否则今天的变化被吞掉（2026-11-30 实报）。
		// 退回今日基线（昨天最后打点）继续做真实 diff。
		const prev = snap ?? (await this.loadSnapshotFile(this.dayBaselinePath()));
		if (!snap && prev) console.warn('[vault-log] 主快照读取失败，改用今日基线对比');
		const prevSig = prev ? filterSigTable(prev.sig, ignorePath) : {};
		const now = new Date();
		const today = dayKeyOf(now);
		if (trigger === 'daily') this.data.lastDailyDate = today;
		if (trigger === 'midnight') this.data.lastMidnightDate = today;
		if (trigger === 'period') this.data.lastPeriodAt = now.getTime();

		if (prev === null) {
			this.dayBaseline = { date: today, at: now.toISOString(), sig: cur };
			await this.saveDayBaseline(this.dayBaseline);
			await this.saveSnapshot(cur, today, now.toISOString());
			if (this.baselineKind() === 'record') void this.buildVaultShadowBaseline();
			const rec: VaultLogRecord = {
				id: genId(),
				at: now.toISOString(),
				date: today,
				trigger,
				added: [],
				modified: [],
				deleted: [],
				first: true,
				totalFiles: Object.keys(cur).length,
			};
			this.data.records = [rec, ...this.data.records].slice(0, 200);
			await this.persist();
			this.refreshViews();
			return rec;
		}

		const diff = diffWithRenames(prevSig, cur);
		// 今天第一次记录：prev 就是「今天之前最后一次打点」，冻结为今日基线。
		if (prev.date !== today) {
			this.dayBaseline = { ...prev, sig: prevSig };
			await this.saveDayBaseline(this.dayBaseline);
		}
		await this.saveSnapshot(cur, today, now.toISOString());
		const empty =
			diff.added.length + diff.modified.length + diff.deleted.length + diff.renames.length === 0;
		if (this.baselineKind() === 'record') await this.advanceVaultShadow(diff);
		if (empty && trigger !== 'manual' && trigger !== 'quit') {
			await this.persist();
			return {
				id: '',
				at: now.toISOString(),
				date: today,
				trigger,
				added: [],
				modified: [],
				deleted: [],
				totalFiles: Object.keys(cur).length,
			};
		}
		const cap = (list: string[]): string[] => (list.length > 500 ? list.slice(0, 500) : list);
		const rec: VaultLogRecord = {
			id: genId(),
			at: now.toISOString(),
			date: today,
			trigger,
			added: cap(diff.added),
			modified: cap(diff.modified),
			deleted: cap(diff.deleted),
			renames: diff.renames?.slice(0, 500),
			totalFiles: Object.keys(cur).length,
		};
		this.data.records = [rec, ...this.data.records].slice(0, 200);
		await this.persist();
		this.refreshViews();
		if (s.remind && trigger !== 'quit') {
			const label =
				trigger === 'manual' ? '手动' : trigger === 'daily' ? '每日' : trigger === 'midnight' ? '0 点' : '周期';
			new Notice('📋 库记录(' + label + '):' + changeSummary(diff, diff.renames.length));
		}
		return rec;
	}

	/**
	 * 退出前打点（宿主「关闭 Obsidian 和内核」直接 await 本方法）。
	 *
	 * 不能只依赖 workspace 'quit'：该菜单最终走 remote.app.quit()/window.close(),
	 * 实测 quit 事件不触发,库记录会缺这次退出打点。这里只跑一次；失败时把
	 * promise 清空,让随后可能到达的 quit 事件再兜底重试。
	 */
	async recordBeforeQuit(): Promise<void> {
		if (this.quitRecorded) return;
		if (this.quitRecordPromise) return this.quitRecordPromise;
		const s = this.data.settings;
		if (!s.enabled || s.quitRecord === false) return;
		this.quitRecordPromise = this.record('quit')
			.then(() => {
				this.quitRecorded = true;
			})
			.catch((e) => {
				console.warn('[vault-log] 退出前打点失败', e);
				throw e;
			})
			.finally(() => {
				this.quitRecordPromise = null;
			});
		return this.quitRecordPromise;
	}

	// ------------------------------------------------------------------
	// 今日 / 某日的文件变化（HOME 消费）
	// ------------------------------------------------------------------

	/** 现在的库 vs 今天之前最后一次打点。没有基线返回 null。 */
	todayChanges(): (VaultLogFileChanges & { deleted: string[]; renames: Array<{ from: string; to: string }>; totalFiles: number }) | null {
		const base = this.dayBaseline;
		if (!base) return null;
		const ignorePath = officeLockIgnorer(this.data.settings.ignoreOfficeLocks !== false);
		const cur = scanVaultSig(this.app.vault, ignorePath);
		const diff = diffWithRenames(filterSigTable(base.sig, ignorePath), cur);
		return {
			added: diff.added,
			modified: diff.modified,
			deleted: diff.deleted,
			renames: diff.renames,
			totalFiles: Object.keys(cur).length,
		};
	}

	/** 某日新增/修改文件：今天走实时 diff，历史日聚合当日记录（新增优先）。 */
	filesOnDate(key: string): VaultLogFileChanges | null {
		if (key === dayKeyOf(new Date()) && this.dayBaseline) {
			const live = this.todayChanges();
			return live ? { added: live.added, modified: live.modified } : null;
		}
		const added = new Set<string>();
		const modified = new Set<string>();
		for (const r of this.data.records) {
			if (r.date !== key || r.first) continue;
			for (const p of r.added) added.add(p);
			for (const p of r.modified) modified.add(p);
		}
		for (const p of added) modified.delete(p);
		const byPath = (a: string, b: string): number => a.localeCompare(b);
		return { added: [...added].sort(byPath), modified: [...modified].sort(byPath) };
	}

	// ------------------------------------------------------------------
	// 修改对比
	// ------------------------------------------------------------------

	baselineKind(): 'git' | 'record' {
		return this.data.settings.diffBaseline === 'record' ? 'record' : 'git';
	}

	/** obsidian-git 的 git 管理器；未启用或移动端返回 null（对比降级）。 */
	private gitDiffManager(): {
		showFileAtHead?: (path: string) => Promise<string | null>;
		restoreFileToHead?: (path: string) => Promise<boolean>;
	} | null {
		const host = (this.app as unknown as {
			plugins?: { plugins?: Record<string, { moduleInstance?: (id: string) => unknown } | undefined> };
		}).plugins?.plugins?.['obsidian-my-obsidian'];
		const git = host?.moduleInstance?.('obsidian-git') as
			| { gitManager?: { showFileAtHead?: unknown; restoreFileToHead?: unknown } }
			| undefined;
		const mgr = git?.gitManager as
			| { showFileAtHead?: (path: string) => Promise<string | null>; restoreFileToHead?: (path: string) => Promise<boolean> }
			| undefined;
		return mgr && typeof mgr.showFileAtHead === 'function' ? mgr : null;
	}

	private async readShadowable(path: string): Promise<string | null> {
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) return null;
		if (f.stat.size > VaultLogPlugin.SHADOW_FILE_CAP) return null;
		try {
			const content = await this.app.vault.cachedRead(f);
			if (content.includes('\u0000')) return null;
			return content;
		} catch {
			return null;
		}
	}

	private shadowSet(path: string, content: string): void {
		const old = this.vaultShadow.get(path);
		if (old !== undefined) this.vaultShadowBytes -= old.length;
		this.vaultShadow.set(path, content);
		this.vaultShadowBytes += content.length;
		while (this.vaultShadowBytes > VaultLogPlugin.SHADOW_TOTAL_CAP) {
			const oldest = this.vaultShadow.keys().next().value;
			if (oldest === undefined) break;
			this.vaultShadowBytes -= this.vaultShadow.get(oldest)?.length ?? 0;
			this.vaultShadow.delete(oldest);
		}
	}

	private shadowDelete(path: string): void {
		const old = this.vaultShadow.get(path);
		if (old !== undefined) this.vaultShadowBytes -= old.length;
		this.vaultShadow.delete(path);
	}

	private async buildVaultShadowBaseline(): Promise<void> {
		if (this.shadowReady || this.baselineKind() !== 'record') return;
		this.shadowReady = true;
		const ignorePath = officeLockIgnorer(this.data.settings.ignoreOfficeLocks !== false);
		const files = this.app.vault.getFiles().filter((f) => !ignorePath(f.path));
		let i = 0;
		const step = async (): Promise<void> => {
			const t0 = performance.now();
			while (i < files.length && performance.now() - t0 < 8) {
				const f = files[i++];
				const content = await this.readShadowable(f.path);
				if (content !== null) this.shadowSet(f.path, content);
			}
			if (i < files.length) window.setTimeout(() => void step(), 0);
		};
		await step();
	}

	private async advanceVaultShadow(diff: VaultDiffWithRenames): Promise<void> {
		for (const p of [...diff.modified, ...diff.added]) {
			const content = await this.readShadowable(p);
			if (content !== null) this.shadowSet(p, content);
			else this.shadowDelete(p);
		}
		for (const p of diff.deleted) this.shadowDelete(p);
		for (const r of diff.renames ?? []) {
			const content = this.vaultShadow.get(r.from) ?? (await this.readShadowable(r.to));
			this.shadowDelete(r.from);
			if (content !== null) this.shadowSet(r.to, content);
		}
	}

	async getRecordDiff(path: string): Promise<LineDiff | null> {
		if (this.data.settings.diffEnabled === false) return null;
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) return null;
		const before = await this.recordBaselineContent(path);
		if (before === null) return null;
		const cur = await this.app.vault.cachedRead(f);
		if (cur === before) return null;
		return diffLines(before, cur);
	}

	async recordBaselineContent(path: string): Promise<string | null> {
		if (this.data.settings.diffEnabled === false) return null;
		if (this.baselineKind() === 'record') return this.vaultShadow.get(path) ?? null;
		const mgr = this.gitDiffManager();
		if (!mgr?.showFileAtHead) return null;
		return await mgr.showFileAtHead(path);
	}

	async revertRecordFile(path: string): Promise<boolean> {
		const before = await this.recordBaselineContent(path);
		if (before === null) return false;
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) return false;
		const cur = await this.app.vault.cachedRead(f);
		if (cur === before) return true;
		await this.app.vault.modify(f, before);
		new Notice(
			`已撤回:${path} → ` +
				(this.baselineKind() === 'git' ? '上次提交(HEAD)' : '上次库记录时点') +
				'的内容',
		);
		this.refreshViews();
		await this.reloadExternalCodeViews(path);
		return true;
	}

	/** 撤回后强制重读打开中的代码视图（monaco 无 file→editor 同步）。 */
	private async reloadExternalCodeViews(path: string): Promise<void> {
		const wanted = path.replace(/\\/g, '/').toLowerCase();
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
		for (const leaf of leaves) {
			const v = leaf.view as {
				viewType?: string;
				abs?: string;
				reloadFromDisk?: () => Promise<void>;
			} | null;
			if (v?.viewType !== 'md-external-code' || typeof v.reloadFromDisk !== 'function') continue;
			const abs = typeof v.abs === 'string' ? v.abs.replace(/\\/g, '/').toLowerCase() : '';
			if (abs.endsWith('/' + wanted) || abs === wanted) await v.reloadFromDisk();
		}
	}

	/** 登记表读取侧（消费方：CM6 扩展 / monaco 视图）。 */
	getEditorDiff(path: string): { diff: LineDiff } | null {
		return this.editorDiffRegistry.get(path) ?? null;
	}

	/** 对比总开关切换后清装点。 */
	async refreshEditorDiffs(): Promise<void> {
		for (const p of [...this.editorDiffRegistry.keys()]) {
			this.editorDiffRegistry.delete(p);
			setVaultDiffEntry(p, null);
			dispatchVaultDiffToCm(this.app, p);
		}
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => leaves.push(leaf));
		for (const leaf of leaves) {
			const v = leaf.view as { viewType?: string; applyVaultDiffDecorations?: () => Promise<void> } | null;
			if (v?.viewType === 'md-external-code' && typeof v.applyVaultDiffDecorations === 'function') {
				try {
					await v.applyVaultDiffDecorations();
				} catch {
					/* 单视图失败不阻断 */
				}
			}
		}
	}

	async openModifiedFileWithDiff(path: string): Promise<void> {
		this.editorDiffRegistry.delete(path);
		if (this.data.settings.diffOpenWith === 'vscode') {
			await this.openRecordDiffInVscode(path);
			return;
		}
		await this.openRecordDiffView(path);
	}

	async openRecordDiffView(path: string): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_LIFE_DIFF)) {
			const v = leaf.view as { path?: string; refresh?: () => Promise<void> } | null;
			if (v?.path !== path) continue;
			this.app.workspace.revealLeaf(leaf);
			await v.refresh?.();
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		if (!leaf) return;
		await leaf.setViewState({ type: VIEW_LIFE_DIFF, active: true, state: { path } });
		this.app.workspace.revealLeaf(leaf);
	}

	/** 用 VSCode 打开两栏 diff；探测路径失败返回 false。 */
	async openRecordDiffInVscode(path: string): Promise<boolean> {
		if (Platform.isMobileApp) return false;
		const before = await this.recordBaselineContent(path);
		if (before === null) {
			new Notice('无基线内容:git 模块未启用或无库记录影子');
			return false;
		}
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) return false;
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const nodeRequire = eval('require') as NodeRequire;
		const fs = nodeRequire('fs') as typeof import('fs');
		const pathMod = nodeRequire('path') as typeof import('path');
		const osMod = nodeRequire('os') as typeof import('os');
		const cp = nodeRequire('child_process') as typeof import('child_process');
		const adapter = this.app.vault.adapter as { getBasePath?: () => string };
		const base = (adapter.getBasePath?.() ?? '').replace(/[\\/]+$/, '');
		const absCurrent = base ? base + '/' + path : path;
		let h = 5381;
		for (let i = 0; i < path.length; i++) h = (Math.imul(h, 33) ^ path.charCodeAt(i)) >>> 0;
		const tmp = pathMod.join(osMod.tmpdir(), 'obsidian-diff-base-' + h.toString(16) + (pathMod.extname(path) || '.txt'));
		fs.writeFileSync(tmp, before, 'utf8');
		const exe = this.resolveVscodeExe(fs);
		if (!exe) {
			new Notice('未找到 VSCode——可在库记录设置里填写 VSCode 路径');
			return false;
		}
		try {
			const child = cp.spawn(exe, ['--diff', tmp, absCurrent], {
				detached: true,
				stdio: 'ignore',
				shell: !/\.exe$/i.test(exe),
			});
			child.unref?.();
			return true;
		} catch (e) {
			new Notice('VSCode 启动失败:' + String(e).slice(0, 120));
			return false;
		}
	}

	private resolveVscodeExe(fs: typeof import('fs')): string | null {
		const custom = this.data.settings.vscodePath?.trim();
		const cands: string[] = [];
		if (custom) cands.push(custom);
		const local = process.env.LOCALAPPDATA;
		if (local) {
			cands.push(local + '\\Programs\\Microsoft VS Code\\Code.exe');
			cands.push(local + '\\Programs\\Microsoft VS Code Insiders\\Code.exe');
			cands.push(local + '\\Programs\\Cursor\\Cursor.exe');
		}
		cands.push('C:\\Program Files\\Microsoft VS Code\\Code.exe');
		cands.push('C:\\Program Files\\Cursor\\Cursor.exe');
		for (const c of cands) {
			try {
				if (c && fs.existsSync(c)) return c;
			} catch {
				/* 探测失败继续 */
			}
		}
		return 'code';
	}

	// ------------------------------------------------------------------
	// 快照文件（路径与拆分前一致，老文件续用）
	// ------------------------------------------------------------------

	private snapshotPath(): string {
		return (this.manifest.dir ?? '') + '/vault-log-snapshot.json';
	}

	private dayBaselinePath(): string {
		return (this.manifest.dir ?? '') + '/vault-log-day-baseline.json';
	}

	private async loadSnapshotFile(path: string): Promise<VaultLogSnapshotFile | null> {
		try {
			const raw = await this.app.vault.adapter.read(path);
			const data = JSON.parse(raw) as Record<string, unknown>;
			if (data && typeof data === 'object' && data.sig && typeof data.sig === 'object') {
				return {
					date: typeof data.date === 'string' ? data.date : '',
					at: typeof data.at === 'string' ? data.at : '',
					sig: data.sig as Record<string, string>,
				};
			}
			return { date: '', at: '', sig: data as unknown as Record<string, string> };
		} catch {
			return null;
		}
	}

	private async writeSnapshotFile(path: string, snap: VaultLogSnapshotFile): Promise<void> {
		await this.app.vault.adapter.write(path, JSON.stringify(snap));
	}

	private async saveSnapshot(sig: Record<string, string>, date: string, at: string): Promise<void> {
		await this.writeSnapshotFile(this.snapshotPath(), { date, at, sig });
	}

	private async saveDayBaseline(snap: VaultLogSnapshotFile): Promise<void> {
		await this.writeSnapshotFile(this.dayBaselinePath(), snap);
	}

	/**
	 * Load the baseline outside module boot. The snapshot is a few megabytes
	 * on the main vault and reading it inline delayed every later module by
	 * several seconds; once it arrives, HOME and the panel can repaint.
	 */
	private async loadStartupDayBaseline(): Promise<void> {
		if (this.dayBaselineLoading) return this.dayBaselineLoading;
		this.dayBaselineLoading = (async () => {
			try {
				this.dayBaseline = await this.resolveStartupDayBaseline();
				this.refreshViews();
			} catch (e) {
				console.warn('[vault-log] 启动基线读取失败', e);
			}
		})();
		return this.dayBaselineLoading;
	}

	/**
	 * 启动时确定今日基线：
	 *  - 主快照是今天之前的（含旧格式 date=''）→ 它就是「今天之前最后一次
	 *    打点」的库，直接采用并落盘；
	 *  - 主快照已是今天 → 用今天首次记录时冻结的日基线文件。
	 */
	private async resolveStartupDayBaseline(): Promise<VaultLogSnapshotFile | null> {
		const [snap, saved] = await Promise.all([
			this.loadSnapshotFile(this.snapshotPath()),
			this.loadSnapshotFile(this.dayBaselinePath()),
		]);
		const today = dayKeyOf(new Date());
		if (snap && snap.date !== today && (!saved || snap.date >= saved.date)) {
			await this.saveDayBaseline(snap);
			return snap;
		}
		return saved;
	}

	// ------------------------------------------------------------------
	// 视图
	// ------------------------------------------------------------------

	async openPanel(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_LIFE_VAULTLOG)[0];
		if (existing) {
			this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		if (!leaf) return;
		await leaf.setViewState({ type: VIEW_LIFE_VAULTLOG, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	/** 刷新本模块的视图 + life 的 HOME（记录/设置变更后调用）。 */
	refreshViews(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const t = leaf.view?.getViewType?.();
			if (t === VIEW_LIFE_VAULTLOG) {
				const v = leaf.view as { refresh?: () => void };
				if (typeof v.refresh === 'function') v.refresh();
			}
		});
		const host = (this.app as unknown as {
			plugins?: { plugins?: Record<string, { moduleInstance?: (id: string) => unknown } | undefined> };
		}).plugins?.plugins?.['obsidian-my-obsidian'];
		const life = host?.moduleInstance?.('life') as { refreshHomeViews?: () => void } | undefined;
		life?.refreshHomeViews?.();
	}
}
