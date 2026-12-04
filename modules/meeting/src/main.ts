/**
 * 会议记录流水线（2026-12-04）。
 *
 * 四块能力原本分散在四个模块里：录音（audio-recorder）、转写（它的 provider/
 * 队列）、纪要模板（没人做）、收件箱（life）。本模块只负责把它们串起来：
 *
 *   1. 「新建会议记录」：建一篇带 frontmatter 的会议笔记，录音模块在时顺手开录；
 *   2. 「整理会议笔记」：选一段转写文本（.md/.txt），解析成说话人+时间戳的行，
 *      生成纪要 + 行动项表格，原文本附在文末；
 *   3. 「行动项写入收件箱」：从任意笔记里抽 `- [ ]` / TODO / 待办 行，写进 life
 *      的收件箱（inbox 任务），带着来源笔记的链接；
 *   4. 侧栏面板：最近会议笔记列表 + 三个动作的入口。
 *
 * 不做自动摘要：那需要模型；模板留了「概要」，想要摘要就让 LLM Hub 处理生成
 * 出来的这篇笔记。
 */
import {
	App,
	ItemView,
	Modal,
	Notice,
	Plugin,
	TFile,
	TFolder,
	WorkspaceLeaf,
} from "obsidian";
import {
	actionToTaskTitle,
	buildMeetingNote,
	extractActions,
	parseTranscript,
	type ActionItem,
} from "./meetingNotes";

export const VIEW_MEETING = "myobsidian-meeting";

interface MeetingSettings {
	/** 新笔记落到哪个文件夹 */
	folder: string;
	/** 生成笔记后是否自动把行动项写进收件箱 */
	autoPushActions: boolean;
}

const DEFAULT_SETTINGS: MeetingSettings = { folder: "会议", autoPushActions: true };

function todayKey(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function clockLabel(): string {
	const d = new Date();
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function safeFileName(s: string): string {
	return s.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) || "会议";
}

/** 宿主实例（单插件 id 下所有模块共用）里取兄弟模块。 */
interface HostLike {
	moduleInstance?(id: string): unknown;
}

export default class MeetingPlugin extends Plugin {
	settings: MeetingSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as Partial<MeetingSettings> | null;
		this.settings = {
			folder: typeof raw?.folder === "string" && raw.folder.trim() ? raw.folder.trim() : DEFAULT_SETTINGS.folder,
			autoPushActions: raw?.autoPushActions !== false,
		};

		this.registerView(VIEW_MEETING, (leaf) => new MeetingView(leaf, this));
		this.addRibbonIcon("mic", "会议记录", () => void this.openView());

		this.addCommand({
			id: "meeting-new",
			name: "会议：新建会议记录",
			callback: () => this.promptNew(),
		});
		this.addCommand({
			id: "meeting-digest",
			name: "会议：整理会议笔记（从转写生成纪要）",
			callback: () => this.digest(),
		});
		this.addCommand({
			id: "meeting-push-actions",
			name: "会议：行动项写入收件箱",
			callback: () => this.pushFromActiveNote(),
		});
		this.addCommand({
			id: "meeting-open",
			name: "会议：打开会议面板",
			callback: () => void this.openView(),
		});
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	host(): HostLike | null {
		const plugins = (this.app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins;
		return (plugins?.[this.manifest.id] as HostLike | undefined) ?? null;
	}

	async openView(): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_MEETING)[0] ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_MEETING, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	// -------------------------------------------------------------- 新建

	/** 面板与命令共用的入口：先问标题，再建笔记。 */
	promptNew(): void {
		new PromptModal(this.app, "新建会议记录", `例如：周会 ${todayKey()}`, (title) => void this.newMeeting(title)).open();
	}

	async newMeeting(title?: string): Promise<void> {
		const name = title?.trim() || `会议 ${clockLabel()}`;
		const path = await this.uniquePath(`${this.settings.folder}/${todayKey()}-${safeFileName(name)}.md`);
		const note = buildMeetingNote({ title: name, date: todayKey(), lines: [], actions: [] });
		await this.ensureFolder(this.settings.folder);
		const file = await this.app.vault.create(path, note);
		await this.app.workspace.getLeaf("tab").openFile(file);
		this.startRecording();
		this.refreshViews();
	}

	private refreshViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_MEETING)) {
			const view = leaf.view;
			if (view instanceof MeetingView) view.refresh();
		}
	}

	/** 录音模块在就顺手开录；不在就提示，不阻断建笔记。 */
	private startRecording(): void {
		const rec = this.host()?.moduleInstance?.("audio-recorder") as
			| { recordingManager?: { startRecording?: () => Promise<void> } }
			| undefined;
		try {
			const start = rec?.recordingManager?.startRecording;
			if (typeof start === "function") {
				void start.call(rec?.recordingManager);
				new Notice("已开始录音");
				return;
			}
		} catch (e) {
			console.warn("[meeting] 启动录音失败", e);
		}
		new Notice("录音模块未启用，只创建了会议笔记");
	}

	// -------------------------------------------------------------- 整理

	async digest(): Promise<void> {
		const files = this.app.vault.getFiles().filter((f) => ["md", "txt", "json"].includes(f.extension));
		if (!files.length) {
			new Notice("库里没有可用的转写文本");
			return;
		}
		new FilePickModal(this.app, files, (file) => void this.digestFile(file)).open();
	}

	async digestFile(file: TFile): Promise<void> {
		const raw = await this.app.vault.cachedRead(file);
		// 会议笔记自身带 frontmatter：整理时只取正文；已有「原始转写」小节就只取那一节，
		// 避免把生成好的纪要表格当成交谈行再解析一遍。
		const body = raw.replace(/^---[\s\S]*?\n---\n/, "");
		const marker = "## 原始转写";
		const markerAt = body.indexOf(marker);
		const sourceText = markerAt >= 0 ? body.slice(markerAt + marker.length) : body;
		const lines = parseTranscript(sourceText);
		const actions = extractActions(sourceText);
		const title = file.basename.replace(/^\d{4}-\d{2}-\d{2}-/, "");
		const path = await this.uniquePath(`${this.settings.folder}/${todayKey()}-${safeFileName(title)}-纪要.md`);
		const note = buildMeetingNote({
			title,
			date: todayKey(),
			source: `[[${file.path}]]`,
			lines,
			actions,
			extra: body.trim(),
		});
		await this.ensureFolder(this.settings.folder);
		const created = await this.app.vault.create(path, note);
		await this.app.workspace.getLeaf("tab").openFile(created);
		if (this.settings.autoPushActions && actions.length) {
			const pushed = this.pushActions(actions, file.path);
			new Notice(`已生成纪要：${created.path} · 行动项 ${pushed} 条写入收件箱`);
		} else {
			new Notice(`已生成纪要：${created.path}`);
		}
	}

	/** 把当前笔记里的行动项写进收件箱；面板按钮也走这里。 */
	pushFromActiveNote(): void {
		const view = this.app.workspace.getActiveViewOfType(ItemView);
		const file = (view as unknown as { file?: TFile } | null)?.file;
		const fallback = this.app.workspace.getActiveFile();
		const target = file instanceof TFile ? file : fallback;
		if (!target || target.extension !== "md") {
			new Notice("先在编辑器里打开一篇会议笔记");
			return;
		}
		void this.app.vault.cachedRead(target).then((raw) => {
			const actions = extractActions(raw);
			if (!actions.length) {
				new Notice("这篇笔记里没有识别到行动项（用 `- [ ] 事项 @负责人` 写）");
				return;
			}
			const n = this.pushActions(actions, target.path);
			new Notice(`已写入收件箱 ${n} 条`);
		});
	}

	/** 写进 life 收件箱：标题带上来源笔记的 wiki 链接，便于回溯。 */
	pushActions(actions: ActionItem[], sourcePath: string): number {
		const life = this.host()?.moduleInstance?.("life") as
			| {
				store?: {
					settings: { tasks: Array<Record<string, unknown>> };
					scheduleSave(): void;
				};
				refreshHomeViews?: () => void;
			 }
			| undefined;
		const store = life?.store;
		if (!store?.settings?.tasks) {
			new Notice("life 模块未启用，行动项没有写入");
			return 0;
		}
		let n = 0;
		for (const a of actions) {
			const title = actionToTaskTitle(a).slice(0, 120);
			// 同一个来源里同名事项已经进过收件箱就跳过，避免重复运行叠条目
			const exists = store.settings.tasks.some((t) => t.inbox === true && t.title === title);
			if (exists) continue;
			store.settings.tasks.push({
				id: `meet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
				title,
				due: a.due && /^\d{4}-\d{2}-\d{2}$/.test(a.due) ? a.due : "",
				inbox: true,
				priority: 1,
				done: false,
				status: "todo",
				createdAt: Date.now(),
				note: `来自 [[${sourcePath}]]`,
			});
			n++;
		}
		if (n) {
			store.scheduleSave();
			life?.refreshHomeViews?.();
		}
		return n;
	}

	// -------------------------------------------------------------- 文件

	private async ensureFolder(folder: string): Promise<void> {
		if (!folder) return;
		const existing = this.app.vault.getAbstractFileByPath(folder);
		if (existing instanceof TFolder) return;
		if (!existing) {
			try {
				await this.app.vault.createFolder(folder);
			} catch {
				/* 并发创建时忽略 */
			}
		}
	}

	private async uniquePath(path: string): Promise<string> {
		if (!(await this.app.vault.adapter.exists(path))) return path;
		const base = path.replace(/\.md$/, "");
		for (let i = 2; i < 100; i++) {
			const candidate = `${base}-${i}.md`;
			if (!(await this.app.vault.adapter.exists(candidate))) return candidate;
		}
		return `${base}-${Date.now()}.md`;
	}
}

// ---------------------------------------------------------------- 视图

class MeetingView extends ItemView {
	constructor(leaf: WorkspaceLeaf, private plugin: MeetingPlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_MEETING;
	}
	getDisplayText(): string {
		return "会议记录";
	}
	getIcon(): string {
		return "mic";
	}

	async onOpen(): Promise<void> {
		this.render();
	}

	refresh(): void {
		if (this.contentEl.isShown()) this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-meeting");

		const bar = contentEl.createDiv({ cls: "myobs-meeting__bar" });
		bar.createEl("h2", { text: "会议记录" });
		const actions = bar.createDiv({ cls: "myobs-meeting__actions" });
		const mk = (label: string, cb: () => void, primary = false) => {
			const b = actions.createEl("button", { text: label, cls: primary ? "mod-cta" : undefined });
			b.type = "button";
			b.addEventListener("click", cb);
		};
		mk("新建 + 录音", () => this.plugin.promptNew(), true);
		mk("整理转写", () => void this.plugin.digest());
		mk("行动项入收件箱", () => this.plugin.pushFromActiveNote());

		const hint = contentEl.createDiv({ cls: "myobs-meeting__hint" });
		hint.setText(
			"流程：新建会议记录（自动开录音）→ 录音转写 → 整理转写生成纪要 → 行动项进 life 收件箱。行动项写法：「- [ ] 事项 @负责人 截止 2026-12-10」。",
		);

		// 最近会议笔记：按修改时间倒序，取 12 条
		const notes = this.app.vault
			.getMarkdownFiles()
			.filter((f) => f.path.startsWith(this.plugin.settings.folder + "/"))
			.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
			.slice(0, 12);
		const list = contentEl.createDiv({ cls: "myobs-meeting__list" });
		if (!notes.length) {
			list.createDiv({ cls: "myobs-meeting__empty", text: `「${this.plugin.settings.folder}」下还没有会议笔记。` });
			return;
		}
		for (const f of notes) {
			const row = list.createDiv({ cls: "myobs-meeting__row" });
			const link = row.createEl("a", { text: f.basename });
			link.addEventListener("click", (ev) => {
				ev.preventDefault();
				void this.app.workspace.getLeaf("tab").openFile(f);
			});
			row.createSpan({ cls: "myobs-meeting__meta", text: new Date(f.stat?.mtime ?? 0).toLocaleString() });
			const digest = row.createEl("button", { text: "整理" });
			digest.type = "button";
			digest.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void this.plugin.digestFile(f);
			});
		}
	}
}

// ---------------------------------------------------------------- 弹窗

class PromptModal extends Modal {
	private value = "";

	constructor(
		app: App,
		private title: string,
		private placeholder: string,
		private onSubmit: (value: string) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl("h2", { text: this.title });
		const input = contentEl.createEl("input", { type: "text" });
		input.placeholder = this.placeholder;
		input.addEventListener("input", () => (this.value = input.value));
		input.addEventListener("keydown", (ev) => {
			if (ev.key === "Enter") {
				ev.preventDefault();
				this.submit();
			}
		});
		window.setTimeout(() => input.focus(), 0);
		const bar = contentEl.createDiv({ cls: "myobs-meeting__modal-bar" });
		const ok = bar.createEl("button", { text: "确定", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => this.submit());
		const cancel = bar.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
	}

	private submit(): void {
		const v = this.value.trim();
		this.close();
		if (v) this.onSubmit(v);
	}
}

class FilePickModal extends Modal {
	private filter = "";

	constructor(
		app: App,
		private files: TFile[],
		private onPick: (file: TFile) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl("h2", { text: "选择转写文本" });
		const input = contentEl.createEl("input", { type: "text" });
		input.placeholder = "按文件名筛选";
		input.addEventListener("input", () => {
			this.filter = input.value.toLowerCase();
			this.renderList(list);
		});
		const list = contentEl.createDiv({ cls: "myobs-meeting__pick-list" });
		this.renderList(list);
		window.setTimeout(() => input.focus(), 0);
	}

	private renderList(list: HTMLElement): void {
		list.empty();
		const items = this.files
			.filter((f) => !this.filter || f.path.toLowerCase().includes(this.filter))
			.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
			.slice(0, 80);
		for (const f of items) {
			const row = list.createDiv({ cls: "myobs-meeting__pick" });
			row.createSpan({ text: f.path });
			row.createSpan({ cls: "myobs-meeting__meta", text: `${Math.round((f.stat?.size ?? 0) / 1024)} KB` });
			row.addEventListener("click", () => {
				this.close();
				this.onPick(f);
			});
		}
	}
}
