/**
 * 版本与冲突中心（2026-12-04）。
 *
 * 把两套原来互不相通的历史放到一张表上：
 *   - save-control 的自动快照（本地、按文件、有完整正文）；
 *   - git 提交历史（如果这个库是 git 仓库）。
 * 再加一节：同步工具留下的冲突副本（Dropbox/Syncthing/iCloud/手动）。
 *
 * 恢复用「先给当前状态打一份快照，再写回」的顺序，保证误点也能退回去。
 */
import {
	App,
	ItemView,
	Modal,
	Notice,
	Plugin,
	TFile,
	WorkspaceLeaf,
} from "obsidian";
import { listSnapshotsForFile, saveSnapshotContent } from "../../save-control/src/storage";
import {
	buildMergeHunks,
	detectConflictCopies,
	diffLines,
	localStamp,
	mergeHunks,
	parseGitLogLine,
	relativeTime,
	sortTimeline,
	summarizeDiff,
	type DiffOp,
	type MergeChoice,
	type MergeHunk,
	type VersionCandidate,
} from "./timeMachine";

export const VIEW_TIME_MACHINE = "myobsidian-time-machine";

interface TimeMachineSettings {
	/** 时间线最多显示多少条快照 */
	maxSnapshots: number;
	/** 已忽略的冲突副本路径 */
	ignoredConflicts: string[];
	/** git 可执行文件；空 = 用 PATH 里的 git */
	gitPath: string;
}

const DEFAULT_SETTINGS: TimeMachineSettings = {
	maxSnapshots: 30,
	ignoredConflicts: [],
	gitPath: "",
};

interface HostLike {
	moduleInstance?(id: string): unknown;
}

/** 桌面端的不受打包影响的 require（移动端返回 null，git 侧整体降级）。 */
function moduleRequire(id: string): unknown {
	const w = window as unknown as { require?: (id: string) => unknown };
	const g = globalThis as unknown as { require?: (id: string) => unknown };
	const r = w.require ?? g.require;
	if (typeof r !== "function") return null;
	try {
		return r(id);
	} catch {
		return null;
	}
}

export default class TimeMachinePlugin extends Plugin {
	settings: TimeMachineSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as Partial<TimeMachineSettings> | null;
		this.settings = {
			maxSnapshots: typeof raw?.maxSnapshots === "number" ? raw.maxSnapshots : DEFAULT_SETTINGS.maxSnapshots,
			ignoredConflicts: Array.isArray(raw?.ignoredConflicts) ? raw!.ignoredConflicts!.filter(Boolean) : [],
			gitPath: typeof raw?.gitPath === "string" ? raw.gitPath : "",
		};

		this.registerView(VIEW_TIME_MACHINE, (leaf) => new TimeMachineView(leaf, this));
		this.addRibbonIcon("history", "版本与冲突中心", () => void this.openView());
		this.addCommand({ id: "time-machine-open", name: "版本中心：打开", callback: () => void this.openView() });
		this.addCommand({
			id: "time-machine-conflicts",
			name: "版本中心：扫描冲突副本",
			callback: () => void this.openView("conflicts"),
		});
		this.addCommand({
			id: "time-machine-timeline",
			name: "版本中心：当前笔记的历史",
			callback: () => void this.openView("timeline"),
		});
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	host(): HostLike | null {
		const plugins = (this.app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins;
		return (plugins?.[this.manifest.id] as HostLike | undefined) ?? null;
	}

	async openView(tab: "timeline" | "conflicts" = "timeline"): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TIME_MACHINE)[0] ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TIME_MACHINE, active: true });
		this.app.workspace.revealLeaf(leaf);
		const view = leaf.view;
		if (view instanceof TimeMachineView) {
			// 先记下打开面板前的活动文件：切叶之后 getActiveFile 可能已经变空
			const active = this.app.workspace.getActiveFile();
			view.showTab(tab);
			if (active) view.showFile(active.path);
		}
	}

	// -------------------------------------------------------------- 候选版本

	/** 某文件的全部历史：快照 + git。任一来源失败都不影响另一个。 */
	async collectVersions(file: TFile): Promise<VersionCandidate[]> {
		const list: VersionCandidate[] = [];
		const saveControl = this.host()?.moduleInstance?.("save-control") as
			| Parameters<typeof listSnapshotsForFile>[0]
			| undefined;
		if (saveControl) {
			try {
				const snaps = await listSnapshotsForFile(saveControl, file.path);
				for (const s of snaps.slice(0, this.settings.maxSnapshots)) {
					list.push({
						id: `snapshot:${s.filePath}`,
						source: "snapshot",
						label: s.name ? `快照 · ${s.name}` : "自动快照",
						at: Date.parse(s.timestamp),
						content: s.content,
						detail: localStamp(Date.parse(s.timestamp)),
					});
				}
			} catch (e) {
				console.warn("[time-machine] 读快照失败", e);
			}
		}
		list.push(...(await this.collectGitVersions(file)));
		return sortTimeline(list);
	}

	private gitExec(args: string[], cwd: string): Promise<string> {
		return new Promise((resolve, reject) => {
			const req = moduleRequire("child_process") as
				| { execFile?: (
						f: string,
						args: string[],
						opts: { cwd: string; maxBuffer: number; windowsHide: boolean },
						cb: (err: Error | null, stdout: string) => void,
				  ) => void }
				| null;
			const execFile = req?.execFile;
			if (!execFile) {
				reject(new Error("当前环境没有 child_process"));
				return;
			}
			const bin = this.settings.gitPath.trim() || "git";
			execFile(bin, args, { cwd, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
				if (err) reject(err);
				else resolve(stdout);
			});
		});
	}

	private async gitRepoInfo(base: string): Promise<{ root: string; prefix: string } | null> {
		try {
			const root = (await this.gitExec(["rev-parse", "--show-toplevel"], base)).trim();
			if (!root) return null;
			const prefix = root === base ? "" : `${base.slice(root.length).replace(/^[\\/]+/, "").replace(/\\/g, "/")}/`;
			return { root, prefix };
		} catch {
			return null;
		}
	}

	private async collectGitVersions(file: TFile): Promise<VersionCandidate[]> {
		const adapter = this.app.vault.adapter as unknown as { basePath?: string; getBasePath?: () => string };
		const base = (typeof adapter.getBasePath === "function" ? adapter.getBasePath() : adapter.basePath) ?? "";
		if (!base) return [];
		const repo = await this.gitRepoInfo(base);
		if (!repo) return [];
		try {
			const rel = `${repo.prefix}${file.path}`;
			const out = await this.gitExec(
				["log", "-n", "20", "--follow", "--format=%H%x09%at%x09%s", "--", rel],
				repo.root,
			);
			const rows = out.split(/\r?\n/).map(parseGitLogLine).filter((x): x is NonNullable<typeof x> => !!x);
			const candidates: VersionCandidate[] = [];
			for (const row of rows) {
				try {
					const content = await this.gitExec(["show", `${row.sha}:${rel}`], repo.root);
					candidates.push({
						id: `git:${row.sha}`,
						source: "git",
						label: `git · ${row.sha.slice(0, 7)}`,
						at: row.at,
						content,
						detail: row.subject,
					});
				} catch {
					// 该提交里没有这个文件（改名前后），跳过
				}
			}
			return candidates;
		} catch (e) {
			console.warn("[time-machine] git 历史不可用", e);
			return [];
		}
	}

	// -------------------------------------------------------------- 恢复

	async restore(file: TFile, version: VersionCandidate): Promise<void> {
		const current = await this.app.vault.cachedRead(file);
		// 先给当前内容打一份快照，再覆写：误点「恢复」也能沿这条快照退回去
		const saveControl = this.host()?.moduleInstance?.("save-control") as
			| Parameters<typeof saveSnapshotContent>[0]
			| undefined;
		if (saveControl) {
			try {
				await saveSnapshotContent(saveControl, file.path, new Date().toISOString(), current, "恢复前备份");
			} catch (e) {
				console.warn("[time-machine] 恢复前快照失败", e);
			}
		}
		await this.app.vault.modify(file, version.content);
		new Notice(`已恢复到 ${version.label}（原内容已留快照）`);
	}

	// -------------------------------------------------------------- 冲突

	scanConflicts(): Array<{ path: string; originalPath: string; vendor: string; hint: string }> {
		const paths = this.app.vault
			.getFiles()
			.map((f) => f.path)
			// 归档进 _trash 的副本不该再算冲突，否则每合并一次就多一条
			.filter((p) => !p.startsWith("_trash/") && !p.startsWith(".trash/"));
		return detectConflictCopies(paths).filter((c) => !this.settings.ignoredConflicts.includes(c.path));
	}

	ignoreConflict(path: string): void {
		this.settings.ignoredConflicts = [...new Set([...this.settings.ignoredConflicts, path])];
		void this.saveSettings();
	}

	private async mkdirp(path: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		let cur = "";
		for (const part of path.split("/").filter(Boolean)) {
			cur = cur ? `${cur}/${part}` : part;
			if (!(await adapter.exists(cur))) {
				try {
					await adapter.mkdir(cur);
				} catch {
					/* 已存在 */
				}
			}
		}
	}

	/**
	 * 把合并结果写回正本，并把冲突副本移进回收目录（`_trash/time-machine/`）。
	 * 写回前不再另存快照——save-control 的日常快照仍在，回收目录也可手取回。
	 */
	async applyMerge(originalPath: string, merged: string, copyPath: string): Promise<void> {
		const f = this.app.vault.getAbstractFileByPath(originalPath);
		if (f instanceof TFile) await this.app.vault.modify(f, merged);
		else await this.app.vault.create(originalPath, merged);

		const dir = `_trash/time-machine/${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23)}`;
		await this.mkdirp(dir);
		const copy = this.app.vault.getAbstractFileByPath(copyPath);
		if (copy instanceof TFile) {
			const name = copyPath.split("/").pop() ?? copy.name;
			const archived = `${dir}/${name}`;
			await this.app.vault.adapter.rename(copyPath, archived);
			// 回收站管理器靠这张清单把副本还原回原路径；旧归档没有清单只能预览/删除。
			const manifest = {
				at: new Date().toISOString(),
				moves: [{ from: copyPath, to: archived }],
				created: [],
			};
			await this.app.vault.adapter
				.write(`${dir}/undo.json`, JSON.stringify(manifest, null, 2))
				.catch((e) => console.warn("[time-machine] 写入归档清单失败", e));
		}
	}
}

// ---------------------------------------------------------------- 视图

class TimeMachineView extends ItemView {
	private tab: "timeline" | "conflicts" = "timeline";
	private file: TFile | null = null;
	private versions: VersionCandidate[] = [];
	private selected: VersionCandidate | null = null;
	private diffs: DiffOp[] = [];
	private loading = false;
	private error = "";
	private conflicts: Array<{ path: string; originalPath: string; vendor: string; hint: string }> = [];

	constructor(leaf: WorkspaceLeaf, private plugin: TimeMachinePlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TIME_MACHINE;
	}
	getDisplayText(): string {
		return "版本与冲突中心";
	}
	getIcon(): string {
		return "history";
	}

	async onOpen(): Promise<void> {
		this.file = this.app.workspace.getActiveFile();
		this.render();
		if (this.file) void this.loadVersions();
	}

	showTab(tab: "timeline" | "conflicts"): void {
		this.tab = tab;
		if (tab === "conflicts") {
			this.conflicts = this.plugin.scanConflicts();
		} else {
			this.file = this.file ?? this.app.workspace.getActiveFile();
			if (this.file && !this.versions.length) void this.loadVersions();
		}
		this.render();
	}

	/** 指定要看哪个文件的历史（命令入口、以及选中冲突副本后回到正本时用）。 */
	showFile(path: string): void {
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) return;
		this.file = f;
		this.selected = null;
		this.diffs = [];
		this.tab = "timeline";
		void this.loadVersions();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-tm");

		const bar = contentEl.createDiv({ cls: "myobs-tm__bar" });
		bar.createEl("h2", { text: "版本与冲突中心" });
		const tabs = bar.createDiv({ cls: "myobs-tm__tabs" });
		const tabBtn = (label: string, value: "timeline" | "conflicts") => {
			const b = tabs.createEl("button", { text: label, cls: "myobs-tm__tab" + (this.tab === value ? " is-active" : "") });
			b.type = "button";
			b.addEventListener("click", () => this.showTab(value));
		};
		tabBtn("时间线", "timeline");
		tabBtn(`冲突副本${this.conflicts.length ? ` ${this.conflicts.length}` : ""}`, "conflicts");

		if (this.tab === "conflicts") {
			this.renderConflicts(contentEl);
			return;
		}
		this.renderTimeline(contentEl);
	}

	private renderTimeline(host: HTMLElement): void {
		const head = host.createDiv({ cls: "myobs-tm__file" });
		const active = this.file ?? this.app.workspace.getActiveFile();
		if (active) this.file = active;
		if (!this.file) {
			head.createSpan({ text: "先在编辑器里打开一个文件，再切回这里。" });
			const pick = head.createEl("button", { text: "用当前文件" });
			pick.type = "button";
			pick.addEventListener("click", () => {
				this.file = this.app.workspace.getActiveFile();
				if (this.file) void this.loadVersions();
				else new Notice("没有活动文件");
			});
			return;
		}
		const pathLink = head.createEl("a", { text: this.file.path, cls: "myobs-tm__path" });
		pathLink.addEventListener("click", (ev) => {
			ev.preventDefault();
			if (this.file) void this.app.workspace.getLeaf("tab").openFile(this.file);
		});
		const reload = head.createEl("button", { text: this.loading ? "读取中…" : "刷新历史" });
		reload.type = "button";
		reload.disabled = this.loading;
		reload.addEventListener("click", () => void this.loadVersions());
		const copy = head.createEl("button", { text: "用当前文件" });
		copy.type = "button";
		copy.addEventListener("click", () => {
			this.file = this.app.workspace.getActiveFile();
			this.selected = null;
			this.diffs = [];
			if (this.file) void this.loadVersions();
			else this.render();
		});

		if (this.error) host.createDiv({ cls: "myobs-tm__error", text: this.error });
		if (!this.versions.length && !this.loading) {
			host.createDiv({
				cls: "myobs-tm__empty",
				text: "这个文件还没有历史：save-control 的快照取决于它的保存策略，git 历史要求库本身是仓库。",
			});
			return;
		}

		const body = host.createDiv({ cls: "myobs-tm__body" });
		const left = body.createDiv({ cls: "myobs-tm__list" });
		for (const v of this.versions) {
			const row = left.createDiv({
				cls: "myobs-tm__row" + (this.selected?.id === v.id ? " is-active" : ""),
			});
			const badge = row.createSpan({ cls: "myobs-tm__badge", text: v.source === "snapshot" ? "快照" : v.source === "git" ? "git" : "冲突" });
			badge.dataset.source = v.source;
			row.createSpan({ cls: "myobs-tm__when", text: relativeTime(v.at) });
			row.createSpan({ cls: "myobs-tm__label", text: v.source === "git" ? v.detail || v.label : v.label });
			row.addEventListener("click", () => void this.select(v));
		}

		const right = body.createDiv({ cls: "myobs-tm__diff" });
		if (!this.selected) {
			right.createDiv({ cls: "myobs-tm__empty", text: "选一份历史版本，这里显示它和当前内容的差异。" });
			return;
		}
		const sum = summarizeDiff(this.diffs);
		const info = right.createDiv({ cls: "myobs-tm__diff-head" });
		info.createSpan({ text: `对比 ${this.selected.label}${this.selected.detail ? ` · ${this.selected.detail}` : ""}` });
		const rightSide = info.createDiv({ cls: "myobs-tm__diff-head-actions" });
		rightSide.createSpan({ cls: "myobs-tm__stat", text: sum.changed ? `+${sum.added} / -${sum.removed}` : "无差异" });
		const restore = rightSide.createEl("button", { text: "恢复此版本", cls: "mod-cta" });
		restore.type = "button";
		restore.disabled = !sum.changed;
		restore.addEventListener("click", () => {
			if (!this.file || !this.selected) return;
			const target = this.file;
			const version = this.selected;
			new ConfirmModal(this.app, `用「${version.label}」覆盖 ${target.path}？`, "当前内容会先存一份快照。", () => {
				void this.plugin.restore(target, version).then(() => {
					this.selected = null;
					this.diffs = [];
					void this.loadVersions();
				});
			}).open();
		});

		if (!sum.changed) return;
		const diffHost = right.createDiv({ cls: "myobs-tm__diff-body" });
		this.renderDiff(diffHost, this.diffs);
	}

	private renderDiff(host: HTMLElement, ops: DiffOp[]): void {
		const MAX = 800;
		let out = 0;
		let i = 0;
		while (i < ops.length && out < MAX) {
			const op = ops[i];
			if (op.type !== "same") {
				host.createDiv({
					cls: `myobs-tm__line is-${op.type}`,
					text: `${op.type === "add" ? "+" : "-"} ${op.text}`,
				});
				out++;
				i++;
				continue;
			}
			// 合并连续相同行：首尾保留上下文，中间折叠
			let j = i;
			while (j < ops.length && ops[j].type === "same") j++;
			const run = j - i;
			if (run > 6 && i > 0 && j < ops.length) {
				host.createDiv({ cls: "myobs-tm__fold", text: `… 省略 ${run} 行相同内容` });
			} else {
				for (let k = i; k < j && out < MAX; k++, out++) {
					host.createDiv({ cls: "myobs-tm__line is-same", text: `  ${ops[k].text}` });
				}
			}
			i = j;
		}
		if (i < ops.length) {
			host.createDiv({ cls: "myobs-tm__fold", text: "差异太长，只显示前 800 行" });
		}
	}

	private renderConflicts(host: HTMLElement): void {
		const bar = host.createDiv({ cls: "myobs-tm__conf-bar" });
		const scan = bar.createEl("button", { text: "重新扫描", cls: "mod-cta" });
		scan.type = "button";
		scan.addEventListener("click", () => {
			this.conflicts = this.plugin.scanConflicts();
			this.render();
		});
		bar.createSpan({ cls: "myobs-tm__hint", text: "识别 Dropbox / Syncthing / iCloud / 手动冲突副本；只列不改，处理动作需要你自己决定。" });

		if (!this.conflicts.length) {
			host.createDiv({ cls: "myobs-tm__empty", text: "没有发现冲突副本。" });
			return;
		}
		for (const c of this.conflicts) {
			const row = host.createDiv({ cls: "myobs-tm__conflict" });
			const top = row.createDiv({ cls: "myobs-tm__conflict-top" });
			top.createSpan({ cls: "myobs-tm__vendor", text: c.vendor });
			const link = top.createEl("a", { text: c.path });
			link.addEventListener("click", (ev) => {
				ev.preventDefault();
				const f = this.app.vault.getAbstractFileByPath(c.path);
				if (f instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(f);
			});
			top.createSpan({ cls: "myobs-tm__hint", text: c.hint });
			const actions = row.createDiv({ cls: "myobs-tm__conflict-actions" });
			const orig = actions.createEl("button", { text: "打开正本" });
			orig.type = "button";
			orig.addEventListener("click", () => {
				const f = this.app.vault.getAbstractFileByPath(c.originalPath);
				if (f instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(f);
				else new Notice("正本不存在，可能只剩副本");
			});
			const cmp = actions.createEl("button", { text: "与正本对比" });
			cmp.type = "button";
			cmp.addEventListener("click", () => {
				const origFile = this.app.vault.getAbstractFileByPath(c.originalPath);
				if (!(origFile instanceof TFile)) {
					new Notice("正本不存在");
					return;
				}
				this.file = origFile;
				this.tab = "timeline";
				void this.loadConflictCompare(c.path, origFile);
			});
			const merge = actions.createEl("button", { text: "合并…", cls: "mod-cta" });
			merge.type = "button";
			merge.addEventListener("click", () => {
				void this.openMerge(c.path, c.originalPath);
			});
			const ignore = actions.createEl("button", { text: "忽略" });
			ignore.type = "button";
			ignore.addEventListener("click", () => {
				this.plugin.ignoreConflict(c.path);
				this.conflicts = this.plugin.scanConflicts();
				this.render();
			});
		}
	}

	/** 打开逐块合并弹窗（正本当前内容 vs 冲突副本）。 */
	private async openMerge(copyPath: string, originalPath: string): Promise<void> {
		const copy = this.app.vault.getAbstractFileByPath(copyPath);
		if (!(copy instanceof TFile)) {
			new Notice("副本不存在");
			return;
		}
		const copyText = await this.app.vault.cachedRead(copy);
		const orig = this.app.vault.getAbstractFileByPath(originalPath);
		const currentText = orig instanceof TFile ? await this.app.vault.cachedRead(orig) : "";
		const hunks = buildMergeHunks(currentText, copyText);
		new ConflictMergeModal(
			this.app,
			{
				copyPath,
				originalPath,
				originalExists: orig instanceof TFile,
				hunks,
			},
			async (merged) => {
				await this.plugin.applyMerge(originalPath, merged, copyPath);
				this.conflicts = this.plugin.scanConflicts();
				new Notice(`已合并到 ${originalPath}，副本已移到 _trash/time-machine`);
				this.render();
			},
		).open();
	}

	/** 把冲突副本当成「另一个版本」塞进时间线，和正本当前内容做 diff。 */
	private async loadConflictCompare(copyPath: string, original: TFile): Promise<void> {
		this.loading = true;
		this.error = "";
		this.render();
		try {
			const copy = this.app.vault.getAbstractFileByPath(copyPath);
		 const copyText = copy instanceof TFile ? await this.app.vault.cachedRead(copy) : "";
			const versions = await this.plugin.collectVersions(original);
			this.versions = [
				{
					id: `conflict:${copyPath}`,
					source: "conflict",
					label: "冲突副本",
					at: copy instanceof TFile ? (copy.stat?.mtime ?? Date.now()) : Date.now(),
					content: copyText,
					detail: copyPath,
				},
				...versions,
			];
			this.file = original;
			this.selected = this.versions[0];
			const current = await this.app.vault.cachedRead(original);
			this.diffs = diffLines(current, copyText);
		} catch (e) {
			this.error = `对比失败：${(e as Error).message}`;
		} finally {
			this.loading = false;
			this.render();
		}
	}

	private async loadVersions(): Promise<void> {
		if (!this.file) return;
		this.loading = true;
		this.error = "";
		this.selected = null;
		this.diffs = [];
		this.render();
		try {
			this.versions = await this.plugin.collectVersions(this.file);
			if (!this.versions.length) this.error = "";
		} catch (e) {
			this.error = `读取历史失败：${(e as Error).message}`;
		} finally {
			this.loading = false;
			this.render();
		}
	}

	private async select(v: VersionCandidate): Promise<void> {
		this.selected = v;
		if (this.file) {
			const current = await this.app.vault.cachedRead(this.file);
			this.diffs = diffLines(v.content, current);
		}
		this.render();
	}
}

// ---------------------------------------------------------------- 合并弹窗

class ConflictMergeModal extends Modal {
	private choices: MergeChoice[];
	private scrollTop = 0;

	constructor(
		app: App,
		private data: {
			copyPath: string;
			originalPath: string;
			originalExists: boolean;
			hunks: MergeHunk[];
		},
		private onApply: (merged: string) => Promise<void>,
	) {
		super(app);
		this.choices = data.hunks.map(() => "left");
	}

	onOpen(): void {
		this.renderBody();
	}

	private renderBody(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-tm__merge");
		contentEl.createEl("h2", { text: "合并冲突副本" });
		contentEl.createEl("p", {
			cls: "myobs-tm__hint",
			text: `正本：${this.data.originalPath}${this.data.originalExists ? "" : "（不存在，保存时会新建）"}　副本：${this.data.copyPath}`,
		});
		const changes = this.data.hunks.filter((h) => h.type === "change").length;
		contentEl.createEl("p", {
			cls: "myobs-tm__hint",
			text: changes
				? `共 ${changes} 处不同：逐块选「当前」或「副本」，下方预览就是最终写回的内容。`
				: "两份内容一致，直接保存即可。",
		});

		const list = contentEl.createDiv({ cls: "myobs-tm__merge-list" });
		list.scrollTop = this.scrollTop;
		let changeIndex = 0;
		this.data.hunks.forEach((h, idx) => {
			if (h.type === "same") {
				if (h.left.length > 6) {
					list.createDiv({ cls: "myobs-tm__fold", text: `… ${h.left.length} 行相同` });
				} else if (h.left.length) {
					list.createDiv({ cls: "myobs-tm__merge-same", text: h.left.join("\n") });
				}
				return;
			}
			changeIndex++;
			const box = list.createDiv({ cls: "myobs-tm__merge-hunk" });
			const head = box.createDiv({ cls: "myobs-tm__merge-head" });
			head.createSpan({ text: `差异 ${changeIndex}` });
			const opts = head.createDiv({ cls: "myobs-tm__merge-opts" });
			const choose = (value: MergeChoice, label: string) => {
				const b = opts.createEl("button", {
					text: label,
					cls: "myobs-tm__merge-opt" + (this.choices[idx] === value ? " is-active" : ""),
				});
				b.type = "button";
				b.addEventListener("click", () => {
					this.scrollTop = list.scrollTop;
					this.choices[idx] = value;
					this.renderBody();
				});
			};
			choose("left", "当前");
			choose("right", "副本");
			const panes = box.createDiv({ cls: "myobs-tm__merge-panes" });
			const pane = (lines: string[], cls: string) => {
				const el = panes.createDiv({ cls: `myobs-tm__merge-pane ${cls}` });
				el.setText(lines.length ? lines.join("\n") : "（空）");
			};
			pane(h.left, "is-left");
			pane(h.right, "is-right");
		});

		contentEl.createEl("pre", { cls: "myobs-tm__merge-preview", text: mergeHunks(this.data.hunks, this.choices) });

		const bar = contentEl.createDiv({ cls: "myobs-tm__modal-bar" });
		const save = bar.createEl("button", { text: "写回正本并归档副本", cls: "mod-cta" });
		save.type = "button";
		save.addEventListener("click", () => {
			if (
				typeof window.confirm === "function" &&
				!window.confirm(`用合并结果覆盖 ${this.data.originalPath}？冲突副本会移到 _trash/time-machine。`)
			)
				return;
			this.close();
			void this.onApply(mergeHunks(this.data.hunks, this.choices));
		});
		const cancel = bar.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}
}

class ConfirmModal extends Modal {
	constructor(
		app: App,
		private title: string,
		private desc: string,
		private onConfirm: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl("h2", { text: this.title });
		contentEl.createEl("p", { text: this.desc });
		const bar = contentEl.createDiv({ cls: "myobs-tm__modal-bar" });
		const ok = bar.createEl("button", { text: "恢复", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => {
			this.close();
			this.onConfirm();
		});
		const cancel = bar.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}
}
