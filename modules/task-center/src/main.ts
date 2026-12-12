/**
 * 任务中心（2026-12-13 自建）。
 *
 * 在 Tasks 语法之上补上「一个面板里把任务用起来」的部分：
 *  - 收件箱 / 今天 / 即将 / 看板 / 日历 / 已完成 六个视图；
 *  - 快速新建、勾选完成、拖拽改状态、右键改日期/优先级；
 *  - 扫描全库或指定文件夹，按到期日排序，显示逾期与统计；
 *  - 到期提醒（Obsidian 内 Notice，手机端没有系统级通知）。
 *
 * 任务仍然是普通 Markdown checkbox，Tasks 插件可以继续查询同一批任务。
 */
import {
	ItemView,
	MarkdownView,
	Menu,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	WorkspaceLeaf,
	normalizePath,
	setIcon,
	type App,
	type TAbstractFile,
} from "obsidian";
import {
	cycleTaskStatus,
	daysBetween,
	dueLabel,
	dueState,
	formatDateLocal,
	groupByDue,
	nextMonth,
	openTasks,
	parseTaskLine,
	parseTasks,
	priorityEmoji,
	priorityLabel,
	setDueDate,
	setPriority,
	setTaskStatus,
	sortTasks,
	todayISO,
	toggleTaskLine,
	type TaskPriority,
	type TaskRecord,
	type TaskStatus,
} from "./taskUtils";

export const VIEW_TASK_CENTER = "myobs-task-center";

type TaskViewMode = "inbox" | "today" | "upcoming" | "board" | "calendar" | "done";

interface TaskCenterSettings {
	scanFolders: string;
	inboxPath: string;
	quickAddHeading: string;
	defaultView: TaskViewMode;
	includeCompleted: boolean;
	doneDate: boolean;
	reminders: boolean;
	reminderHour: number;
	maxTasks: number;
}

const DEFAULT_SETTINGS: TaskCenterSettings = {
	scanFolders: "",
	inboxPath: "Inbox.md",
	quickAddHeading: "## Tasks",
	defaultView: "today",
	includeCompleted: false,
	doneDate: true,
	reminders: false,
	reminderHour: 9,
	maxTasks: 2000,
};

const VIEW_LABELS: Record<TaskViewMode, string> = {
	inbox: "收件箱",
	today: "今天",
	upcoming: "即将",
	board: "看板",
	calendar: "日历",
	done: "已完成",
};

const BOARD_COLUMNS: Array<{ id: TaskStatus; char: string; label: string }> = [
	{ id: "todo", char: " ", label: "待办" },
	{ id: "in-progress", char: "/", label: "进行中" },
	{ id: "done", char: "x", label: "已完成" },
	{ id: "cancelled", char: "-", label: "已取消" },
	{ id: "other", char: "?", label: "其他" },
];

function sanitizeSettings(raw: Partial<TaskCenterSettings> | null): TaskCenterSettings {
	const views: TaskViewMode[] = ["inbox", "today", "upcoming", "board", "calendar", "done"];
	const int = (value: unknown, fallback: number, min: number, max: number): number => {
		const n = typeof value === "number" ? value : Number(value);
		if (!Number.isFinite(n)) return fallback;
		return Math.min(max, Math.max(min, Math.round(n)));
	};
	const inbox = typeof raw?.inboxPath === "string" && raw.inboxPath.trim() ? raw.inboxPath.trim() : DEFAULT_SETTINGS.inboxPath;
	return {
		scanFolders: typeof raw?.scanFolders === "string" ? raw.scanFolders : DEFAULT_SETTINGS.scanFolders,
		inboxPath: inbox.endsWith(".md") ? inbox : `${inbox}.md`,
		quickAddHeading:
			typeof raw?.quickAddHeading === "string" && raw.quickAddHeading.trim()
				? raw.quickAddHeading.trim()
				: DEFAULT_SETTINGS.quickAddHeading,
		defaultView: raw?.defaultView && views.includes(raw.defaultView) ? raw.defaultView : DEFAULT_SETTINGS.defaultView,
		includeCompleted: raw?.includeCompleted === true,
		doneDate: raw?.doneDate !== false,
		reminders: raw?.reminders === true,
		reminderHour: int(raw?.reminderHour, DEFAULT_SETTINGS.reminderHour, 0, 23),
		maxTasks: int(raw?.maxTasks, DEFAULT_SETTINGS.maxTasks, 100, 20000),
	};
}

function parseFolderList(value: string): string[] {
	return value
		.split(/[\n,;]+/)
		.map((part) => part.trim())
		.filter(Boolean)
		.map((part) => normalizePath(part.replace(/^\/+|\/+$/g, "")))
		.filter(Boolean);
}

function inFolders(path: string, folders: string[]): boolean {
	if (!folders.length) return true;
	return folders.some((folder) => path === folder || path.startsWith(`${folder}/`));
}

function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(Math.max(1, limit), Math.max(1, items.length)) }, async () => {
		while (true) {
			const index = next++;
			if (index >= items.length) return;
			results[index] = await fn(items[index] as T);
		}
	});
	return Promise.all(workers).then(() => results);
}

function renderInline(parent: HTMLElement, source: string): void {
	const text = source.replace(/\r/g, "");
	const re = /(\*\*[^*\n]+\*\*|__[^_\n]+__|==[^=\n]+==|`[^`\n]+`)/g;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text))) {
		if (match.index > last) parent.appendText(text.slice(last, match.index));
		const token = match[0];
		if (token.startsWith("**") || token.startsWith("__")) {
			parent.createEl("strong", { text: token.slice(2, -2) });
		} else if (token.startsWith("==")) {
			parent.createEl("mark", { text: token.slice(2, -2) });
		} else {
			parent.createEl("code", { text: token.slice(1, -1) });
		}
		last = match.index + token.length;
	}
	if (last < text.length) parent.appendText(text.slice(last));
}

function renderTaskTags(parent: HTMLElement, task: TaskRecord): void {
	if (!task.tags.length) return;
	const tags = parent.createDiv({ cls: "myobs-task__tags" });
	for (const tag of task.tags) tags.createSpan({ cls: "myobs-task__tag", text: `#${tag}` });
}

function isTaskFile(file: TFile): boolean {
	return file.extension === "md";
}

function dateWithOffset(days: number): string {
	const date = new Date();
	date.setDate(date.getDate() + days);
	return formatDateLocal(date);
}

class TaskQuickAddModal extends Modal {
	private textEl!: HTMLInputElement;
	private dateEl!: HTMLInputElement;
	private priorityEl!: HTMLSelectElement;
	private pathEl!: HTMLInputElement;
	private headingEl!: HTMLInputElement;

	constructor(
		app: App,
		private readonly owner: TaskCenterPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-task-modal");
		contentEl.createEl("h2", { text: "新建任务" });
		const form = contentEl.createDiv({ cls: "myobs-task-form" });
		const row = (label: string): HTMLElement => {
			const wrap = form.createDiv({ cls: "myobs-task-form__row" });
			wrap.createSpan({ cls: "myobs-task-form__label", text: label });
			return wrap;
		};

		this.textEl = row("任务").createEl("input", {
			type: "text",
			cls: "myobs-task-form__input",
			attr: { placeholder: "要做什么？" },
		});
		this.dateEl = row("到期").createEl("input", {
			type: "date",
			cls: "myobs-task-form__input",
		});
		this.priorityEl = row("优先级").createEl("select", { cls: "dropdown myobs-task-form__input" });
		this.priorityEl.createEl("option", { value: "", text: "无" });
		for (const [value, label] of [
			["highest", "最高"],
			["high", "高"],
			["medium", "中"],
			["low", "低"],
			["lowest", "最低"],
		] as Array<[TaskPriority, string]>) {
			this.priorityEl.createEl("option", { value, text: label });
		}
		this.pathEl = row("写入").createEl("input", {
			type: "text",
			cls: "myobs-task-form__input",
			attr: { placeholder: "Inbox.md" },
		});
		this.pathEl.value = this.owner.settings.inboxPath;
		this.headingEl = row("标题下").createEl("input", {
			type: "text",
			cls: "myobs-task-form__input",
			attr: { placeholder: "## Tasks" },
		});
		this.headingEl.value = this.owner.settings.quickAddHeading;

		const hint = form.createDiv({ cls: "myobs-task-form__hint" });
		hint.setText("任务会写成 Tasks 兼容的 Markdown checkbox；到期日与优先级使用 Tasks 的 emoji 语法。");

		const buttons = contentEl.createDiv({ cls: "myobs-task-modal__buttons" });
		const ok = buttons.createEl("button", { text: "添加", cls: "mod-cta" });
		ok.type = "button";
		ok.addEventListener("click", () => void this.submit());
		const cancel = buttons.createEl("button", { text: "取消" });
		cancel.type = "button";
		cancel.addEventListener("click", () => this.close());
		this.textEl.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				void this.submit();
			}
		});
		window.setTimeout(() => this.textEl.focus(), 0);
	}

	private async submit(): Promise<void> {
		const text = this.textEl.value.trim();
		if (!text) {
			new Notice("任务内容不能为空");
			return;
		}
		const priority = (this.priorityEl.value || null) as TaskPriority | null;
		const target = this.pathEl.value.trim() || this.owner.settings.inboxPath;
		const heading = this.headingEl.value.trim() || this.owner.settings.quickAddHeading;
		this.close();
		await this.owner.createTask({
			text,
			due: this.dateEl.value || null,
			priority,
			path: target,
			heading,
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class TaskCenterView extends ItemView {
	private mode: TaskViewMode;
	private query = "";
	private calendarCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
	private loading = false;
	private error = "";
	private refreshTimer = 0;
	private draggedId: string | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly owner: TaskCenterPlugin,
	) {
		super(leaf);
		this.mode = owner.settings.defaultView;
	}

	getViewType(): string {
		return VIEW_TASK_CENTER;
	}

	getDisplayText(): string {
		return "任务中心";
	}

	getIcon(): string {
		return "check-square";
	}

	async onOpen(): Promise<void> {
		this.registerEvent(
			this.app.metadataCache.on("changed", () => this.scheduleRefresh(500)),
		);
		this.registerEvent(
			this.app.vault.on("modify", (file: TAbstractFile) => {
				if (isTaskFile(file as TFile)) this.scheduleRefresh(600);
			}),
		);
		this.registerEvent(
			this.app.vault.on("create", (file: TAbstractFile) => {
				if (isTaskFile(file as TFile)) this.scheduleRefresh(600);
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file: TAbstractFile) => {
				if (file instanceof TFile && file.extension === "md") this.scheduleRefresh(600);
			}),
		);
		this.render();
		await this.reload();
	}

	async onClose(): Promise<void> {
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
	}

	private scheduleRefresh(delay = 400): void {
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = 0;
			void this.reload();
		}, delay);
	}

	async reload(): Promise<void> {
		this.loading = true;
		this.error = "";
		this.render();
		try {
			await this.owner.scan(true);
		} catch (e) {
			this.error = `扫描失败：${(e as Error).message}`;
		} finally {
			this.loading = false;
			this.render();
		}
	}

	refreshNow(): void {
		void this.reload();
	}

	private tasks(): TaskRecord[] {
		const today = new Date();
		const all = this.owner.cache;
		const q = this.query.trim().toLowerCase();
		const filtered = q
			? all.filter((task) =>
					[task.description, task.path, task.heading, ...task.tags].join("\n").toLowerCase().includes(q),
				)
			: all;
		if (this.mode === "inbox") {
			return sortTasks(
				filtered.filter((task) => (this.owner.settings.includeCompleted ? true : !task.completed)),
				today,
			);
		}
		if (this.mode === "today") {
			return sortTasks(
				filtered.filter((task) => {
					const state = dueState(task, today);
					return !task.completed && (state === "overdue" || state === "today");
				}),
				today,
			);
		}
		if (this.mode === "upcoming") {
			return sortTasks(
				filtered.filter((task) => {
					if (task.completed || !task.due) return false;
					const diff = daysBetween(today, task.due);
					return diff !== null && diff >= 1 && diff <= 14;
				}),
				today,
			);
		}
		if (this.mode === "done") {
			return sortTasks(filtered.filter((task) => task.completed || task.status === "cancelled"), today);
		}
		return filtered;
	}

	private stats(): { overdue: number; today: number; week: number; none: number; all: number } {
		const now = new Date();
		const open = openTasks(this.owner.cache);
		let overdue = 0;
		let today = 0;
		let week = 0;
		let none = 0;
		for (const task of open) {
			const state = dueState(task, now);
			if (state === "overdue") overdue++;
			else if (state === "today") today++;
			else if (state === "upcoming") week++;
			else if (state === "none") none++;
		}
		return { overdue, today, week, none, all: open.length };
	}

	private render(): void {
		const oldScroll = this.contentEl.querySelector<HTMLElement>(".myobs-task__scroll")?.scrollTop ?? 0;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("myobs-task");

		const top = contentEl.createDiv({ cls: "myobs-task__top" });
		const titleRow = top.createDiv({ cls: "myobs-task__title-row" });
		titleRow.createSpan({ cls: "myobs-task__title", text: "任务中心" });
		const stats = this.stats();
		titleRow.createSpan({ cls: "myobs-task__total", text: String(stats.all) });
		const actions = titleRow.createDiv({ cls: "myobs-task__actions" });
		const button = (icon: string, label: string, onClick: () => void): void => {
			const el = actions.createEl("button", {
				cls: "clickable-icon myobs-task__icon",
				attr: { "aria-label": label, title: label },
			});
			setIcon(el, icon);
			el.type = "button";
			el.addEventListener("click", onClick);
		};
		button("plus", "新建任务", () => this.owner.openQuickAdd());
		button("refresh-cw", "刷新", () => this.refreshNow());

		const statsRow = top.createDiv({ cls: "myobs-task__stats" });
		const addStat = (label: string, value: number, cls: string): void => {
			const item = statsRow.createDiv({ cls: `myobs-task__stat ${cls}` });
			item.createSpan({ cls: "myobs-task__stat-value", text: String(value) });
			item.createSpan({ cls: "myobs-task__stat-label", text: label });
		};
		addStat("逾期", stats.overdue, "is-overdue");
		addStat("今天", stats.today, "is-today");
		addStat("7 天", stats.week, "is-week");
		addStat("无日期", stats.none, "is-none");

		const tabs = top.createDiv({ cls: "myobs-task__tabs" });
		for (const mode of Object.keys(VIEW_LABELS) as TaskViewMode[]) {
			const tab = tabs.createEl("button", {
				cls: `myobs-task__tab${this.mode === mode ? " is-active" : ""}`,
				text: VIEW_LABELS[mode],
			});
			tab.type = "button";
			tab.addEventListener("click", () => {
				this.mode = mode;
				this.render();
			});
		}

		const search = top.createEl("input", {
			type: "search",
			cls: "myobs-task__search",
			attr: { placeholder: "筛选任务…", "aria-label": "筛选任务" },
		});
		search.value = this.query;
		search.addEventListener("input", () => {
			this.query = search.value;
			this.render();
		});

		const scroll = contentEl.createDiv({ cls: "myobs-task__scroll" });
		scroll.scrollTop = oldScroll;
		if (this.error) {
			scroll.createDiv({ cls: "myobs-task__error", text: this.error });
			return;
		}
		if (this.loading && !this.owner.cache.length) {
			scroll.createDiv({ cls: "myobs-task__empty", text: "正在扫描任务…" });
			return;
		}
		if (this.mode === "board") {
			this.renderBoard(scroll);
			return;
		}
		if (this.mode === "calendar") {
			this.renderCalendar(scroll);
			return;
		}
		const tasks = this.tasks();
		if (!tasks.length) {
			scroll.createDiv({
				cls: "myobs-task__empty",
				text: this.query ? "没有匹配的任务。" : "这个视图里没有任务。",
			});
			return;
		}
		for (const group of groupByDue(tasks)) {
			const section = scroll.createDiv({ cls: `myobs-task__group is-${group.state}` });
			const head = section.createDiv({ cls: "myobs-task__group-head" });
			head.createSpan({ text: this.groupLabel(group.state) });
			head.createSpan({ cls: "myobs-task__group-count", text: String(group.tasks.length) });
			const list = section.createDiv({ cls: "myobs-task__list" });
			for (const task of group.tasks) this.renderRow(list, task, false);
		}
	}

	private groupLabel(state: ReturnType<typeof dueState>): string {
		return {
			overdue: "逾期",
			today: "今天",
			upcoming: "7 天内",
			later: "以后",
			none: "无日期",
			done: "已完成",
		}[state];
	}

	private renderRow(parent: HTMLElement, task: TaskRecord, draggable: boolean): void {
		const row = parent.createDiv({ cls: `myobs-task__row is-${task.status}` });
		row.setAttribute("data-task-id", task.id);
		if (draggable) {
			row.setAttribute("draggable", "true");
			row.addEventListener("dragstart", (event) => {
				this.draggedId = task.id;
				event.dataTransfer?.setData("text/myobs-task", task.id);
				if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
				row.addClass("is-dragging");
			});
			row.addEventListener("dragend", () => {
				this.draggedId = null;
				row.removeClass("is-dragging");
			});
		}

		const check = row.createEl("input", {
			type: "checkbox",
			cls: "myobs-task__check",
			attr: { "aria-label": task.completed ? "标记未完成" : "标记完成" },
		});
		check.checked = task.completed;
		check.addEventListener("change", () => {
			void this.owner.updateTask(task, (line) =>
				toggleTaskLine(line, this.owner.settings.doneDate ? todayISO() : null),
			);
		});

		const body = row.createDiv({ cls: "myobs-task__body" });
		const desc = body.createDiv({ cls: "myobs-task__desc" });
		renderInline(desc, task.description);
		const meta = body.createDiv({ cls: "myobs-task__meta" });
		if (task.due) {
			const due = meta.createSpan({
				cls: `myobs-task__due is-${dueState(task)}`,
				text: dueLabel(task),
			});
			due.title = task.due;
		}
		if (task.priority) meta.createSpan({ cls: "myobs-task__priority", text: priorityLabel(task.priority) });
		if (task.recurrence) meta.createSpan({ cls: "myobs-task__recurrence", text: `🔁 ${task.recurrence}` });
		if (task.heading) meta.createSpan({ cls: "myobs-task__heading", text: task.heading });
		meta.createSpan({ cls: "myobs-task__path", text: `${task.path}:${task.line + 1}` });
		renderTaskTags(body, task);
		const more = row.createEl("button", {
			cls: "clickable-icon myobs-task__more",
			attr: { "aria-label": "任务操作", title: "任务操作" },
		});
		setIcon(more, "more-horizontal");
		more.type = "button";
		more.addEventListener("click", (event) => {
			event.stopPropagation();
			this.openMenu(more, task);
		});

		row.addEventListener("click", (event) => {
			if ((event.target as HTMLElement).closest("input,button")) return;
			void this.owner.openAt(task);
		});
		row.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			this.openMenu(event, task);
		});
	}

	private openMenu(event: MouseEvent | HTMLElement, task: TaskRecord): void {
		const menu = new Menu();
		menu.addItem((item) => item.setTitle("打开源文件").setIcon("corner-down-right").onClick(() => void this.owner.openAt(task)));
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(task.completed ? "标记未完成" : "标记完成")
				.setIcon(task.completed ? "circle" : "check-circle")
				.onClick(() =>
					void this.owner.updateTask(task, (line) =>
						toggleTaskLine(line, this.owner.settings.doneDate ? todayISO() : null),
					),
				),
		);
		for (const [label, char] of [
			["待办", " "],
			["进行中", "/"],
			["已完成", "x"],
			["已取消", "-"],
		] as Array<[string, string]>) {
			menu.addItem((item) =>
				item
					.setTitle(`状态：${label}`)
					.setIcon("circle-dot")
					.onClick(() => void this.owner.updateTask(task, (line) => setTaskStatus(line, char))),
			);
		}
		menu.addSeparator();
		for (const [label, date] of [
			["今天", todayISO()],
			["明天", dateWithOffset(1)],
			["下周", dateWithOffset(7)],
		] as Array<[string, string]>) {
			menu.addItem((item) =>
				item
					.setTitle(`到期：${label}`)
					.setIcon("calendar")
					.onClick(() => void this.owner.updateTask(task, (line) => setDueDate(line, date))),
			);
		}
		menu.addItem((item) =>
			item
				.setTitle("清除到期日")
				.setIcon("calendar-x")
				.onClick(() => void this.owner.updateTask(task, (line) => setDueDate(line, null))),
		);
		menu.addSeparator();
		for (const priority of ["highest", "high", "medium", "low", "lowest"] as TaskPriority[]) {
			menu.addItem((item) =>
				item
					.setTitle(`优先级：${priorityLabel(priority)}`)
					.setIcon("flag")
					.onClick(() => void this.owner.updateTask(task, (line) => setPriority(line, priority))),
			);
		}
		menu.addItem((item) =>
			item
				.setTitle("清除优先级")
				.setIcon("flag-off")
				.onClick(() => void this.owner.updateTask(task, (line) => setPriority(line, null))),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle("复制任务")
				.setIcon("copy")
				.onClick(() => {
					void navigator.clipboard.writeText(task.raw).then(
						() => new Notice("已复制任务"),
						() => new Notice("复制失败"),
					);
				}),
		);
		if (event instanceof MouseEvent) menu.showAtMouseEvent(event);
		else {
			const rect = event.getBoundingClientRect();
			menu.showAtPosition({ x: rect.left, y: rect.bottom + 2 });
		}
	}

	private renderBoard(parent: HTMLElement): void {
		const tasks = this.tasks();
		const board = parent.createDiv({ cls: "myobs-task__board" });
		for (const column of BOARD_COLUMNS) {
			const colTasks = tasks.filter((task) => task.status === column.id);
			if (column.id === "other" && !colTasks.length) continue;
			const col = board.createDiv({ cls: `myobs-task__column is-${column.id}` });
			const head = col.createDiv({ cls: "myobs-task__column-head" });
			head.createSpan({ text: column.label });
			head.createSpan({ cls: "myobs-task__column-count", text: String(colTasks.length) });
			const body = col.createDiv({ cls: "myobs-task__column-body" });
			body.addEventListener("dragover", (event) => {
				event.preventDefault();
				body.addClass("is-over");
			});
			body.addEventListener("dragleave", () => body.removeClass("is-over"));
			body.addEventListener("drop", (event) => {
				event.preventDefault();
				body.removeClass("is-over");
				const id = event.dataTransfer?.getData("text/myobs-task") || this.draggedId;
				if (!id) return;
				const task = this.owner.cache.find((item) => item.id === id);
				if (!task) return;
				void this.owner.updateTask(task, (line) => setTaskStatus(line, column.char));
			});
			for (const task of colTasks) this.renderRow(body, task, true);
			if (!colTasks.length) body.createDiv({ cls: "myobs-task__column-empty", text: "拖动任务到这里" });
		}
	}

	private renderCalendar(parent: HTMLElement): void {
		const cursor = this.calendarCursor;
		const year = cursor.getFullYear();
		const month = cursor.getMonth();
		const head = parent.createDiv({ cls: "myobs-task__calendar-head" });
		const prev = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "上个月" } });
		setIcon(prev, "chevron-left");
		prev.type = "button";
		prev.addEventListener("click", () => {
			this.calendarCursor = nextMonth(cursor, -1);
			this.render();
		});
		head.createSpan({ cls: "myobs-task__calendar-title", text: `${year} 年 ${month + 1} 月` });
		const next = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "下个月" } });
		setIcon(next, "chevron-right");
		next.type = "button";
		next.addEventListener("click", () => {
			this.calendarCursor = nextMonth(cursor, 1);
			this.render();
		});

		const weekdays = parent.createDiv({ cls: "myobs-task__calendar-weekdays" });
		for (const label of ["一", "二", "三", "四", "五", "六", "日"]) {
			weekdays.createSpan({ text: label });
		}
		const grid = parent.createDiv({ cls: "myobs-task__calendar-grid" });
		const first = new Date(year, month, 1);
		const offset = (first.getDay() + 6) % 7;
		const days = new Date(year, month + 1, 0).getDate();
		const tasks = this.tasks().filter((task) => task.due);
		const byDate = new Map<string, TaskRecord[]>();
		for (const task of tasks) {
			const list = byDate.get(task.due as string) ?? [];
			list.push(task);
			byDate.set(task.due as string, list);
		}
		for (let i = 0; i < offset + days + ((7 - ((offset + days) % 7)) % 7); i++) {
			const day = i - offset + 1;
			const cell = grid.createDiv({ cls: "myobs-task__calendar-cell" });
			if (day < 1 || day > days) {
				cell.addClass("is-blank");
				continue;
			}
			const date = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
			const dateHead = cell.createDiv({ cls: "myobs-task__calendar-date" });
			dateHead.setText(String(day));
			if (todayISO() === date) dateHead.addClass("is-today");
			const list = byDate.get(date) ?? [];
			for (const task of list.slice(0, 3)) {
				const chip = cell.createDiv({
					cls: `myobs-task__calendar-chip${task.completed ? " is-done" : ""}`,
					text: task.description,
				});
				chip.title = task.description;
				chip.addEventListener("click", () => void this.owner.openAt(task));
			}
			if (list.length > 3) cell.createDiv({ cls: "myobs-task__calendar-more", text: `+${list.length - 3}` });
		}
	}
}

class TaskCenterSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly owner: TaskCenterPlugin,
	) {
		super(app, owner);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("myobs-task-settings");
		containerEl.createEl("h2", { text: "任务中心" });

		new Setting(containerEl)
			.setName("默认视图")
			.setDesc("打开任务中心时默认停在哪个视图。")
			.addDropdown((dropdown) => {
				for (const mode of Object.keys(VIEW_LABELS) as TaskViewMode[]) dropdown.addOption(mode, VIEW_LABELS[mode]);
				dropdown.setValue(this.owner.settings.defaultView).onChange(async (value) => {
					this.owner.settings.defaultView = value as TaskViewMode;
					await this.owner.saveSettings();
					this.owner.refreshViews();
				});
			});

		new Setting(containerEl)
			.setName("扫描文件夹")
			.setDesc("留空扫描全库；一行一个文件夹，例如 `Projects`、`Daily`。")
			.addTextArea((text) => {
				text.setValue(this.owner.settings.scanFolders)
					.setPlaceholder("留空 = 全库")
					.onChange(async (value) => {
						this.owner.settings.scanFolders = value;
						await this.owner.saveSettings();
						this.owner.refreshViews();
					});
				text.inputEl.rows = 3;
			});

		new Setting(containerEl)
			.setName("收集箱文件")
			.setDesc("快速新建任务默认写入的 Markdown 文件。")
			.addText((text) =>
				text
					.setValue(this.owner.settings.inboxPath)
					.setPlaceholder("Inbox.md")
					.onChange(async (value) => {
						const path = value.trim() || DEFAULT_SETTINGS.inboxPath;
						this.owner.settings.inboxPath = path.endsWith(".md") ? path : `${path}.md`;
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("收集箱标题")
			.setDesc("新任务插到这个标题下面；找不到标题时追加到文件末尾。")
			.addText((text) =>
				text
					.setValue(this.owner.settings.quickAddHeading)
					.setPlaceholder("## Tasks")
					.onChange(async (value) => {
						this.owner.settings.quickAddHeading = value.trim() || DEFAULT_SETTINGS.quickAddHeading;
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("收件箱包含已完成")
			.setDesc("打开后收件箱视图也显示已完成任务。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.includeCompleted).onChange(async (value) => {
					this.owner.settings.includeCompleted = value;
					await this.owner.saveSettings();
					this.owner.refreshViews();
				}),
			);

		new Setting(containerEl)
			.setName("完成时写入日期")
			.setDesc("通过任务中心勾选完成时追加 `✅ YYYY-MM-DD`。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.doneDate).onChange(async (value) => {
					this.owner.settings.doneDate = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("到期提醒")
			.setDesc("Obsidian 打开时每天提醒一次逾期/今天到期任务；手机端没有系统级通知。")
			.addToggle((toggle) =>
				toggle.setValue(this.owner.settings.reminders).onChange(async (value) => {
					this.owner.settings.reminders = value;
					await this.owner.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("提醒时间")
			.setDesc("小时（0-23），默认 9 点。")
			.addText((text) =>
				text
					.setValue(String(this.owner.settings.reminderHour))
					.setPlaceholder("9")
					.onChange(async (value) => {
						const n = Number(value);
						if (!Number.isFinite(n)) return;
						this.owner.settings.reminderHour = Math.min(23, Math.max(0, Math.round(n)));
						await this.owner.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("最多任务数")
			.setDesc("扫描结果超过后只保留前 N 条，避免大库卡顿。")
			.addText((text) =>
				text
					.setValue(String(this.owner.settings.maxTasks))
					.setPlaceholder("2000")
					.onChange(async (value) => {
						const n = Number(value);
						if (!Number.isFinite(n)) return;
						this.owner.settings.maxTasks = Math.min(20000, Math.max(100, Math.round(n)));
						await this.owner.saveSettings();
						this.owner.refreshViews();
					}),
			);
	}
}

export default class TaskCenterPlugin extends Plugin {
	settings: TaskCenterSettings = { ...DEFAULT_SETTINGS };
	cache: TaskRecord[] = [];
	lastScanAt = 0;
	private scanning = false;
	private lastReminderDate = "";
	/** 新建/刚写入的文件可能还没进入 metadata cache，扫描时强制读取。 */
	private readonly forceScanPaths = new Set<string>();

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as
			| (Partial<TaskCenterSettings> & { lastReminderDate?: string })
			| null;
		this.settings = sanitizeSettings(raw);
		this.lastReminderDate = typeof raw?.lastReminderDate === "string" ? raw.lastReminderDate : "";
		this.addSettingTab(new TaskCenterSettingTab(this.app, this));
		this.registerView(VIEW_TASK_CENTER, (leaf) => new TaskCenterView(leaf, this));
		this.addRibbonIcon("check-square", "任务中心", () => void this.open());
		this.addCommand({ id: "task-center-open", name: "打开任务中心", callback: () => void this.open() });
		this.addCommand({
			id: "task-center-quick-add",
			name: "任务中心：新建任务",
			callback: () => this.openQuickAdd(),
		});
		this.addCommand({
			id: "task-center-refresh",
			name: "任务中心：刷新",
			callback: () => {
				void this.scan(true).then(() => this.refreshViews());
			},
		});
		this.addCommand({
			id: "task-center-toggle-current",
			name: "任务中心：切换当前行完成状态",
			callback: () =>
				void this.transformCurrentLine((line) =>
					toggleTaskLine(line, this.settings.doneDate ? todayISO() : null),
				),
		});
		this.addCommand({
			id: "task-center-cycle-current",
			name: "任务中心：循环当前行状态",
			callback: () => void this.transformCurrentLine((line) => cycleTaskStatus(line)),
		});
		this.addCommand({
			id: "task-center-due-today",
			name: "任务中心：当前任务设为今天到期",
			callback: () => void this.transformCurrentLine((line) => setDueDate(line, todayISO())),
		});
		this.addCommand({
			id: "task-center-due-tomorrow",
			name: "任务中心：当前任务设为明天到期",
			callback: () => void this.transformCurrentLine((line) => setDueDate(line, dateWithOffset(1))),
		});
		this.registerInterval(window.setInterval(() => void this.checkReminders(), 60_000));
		window.setTimeout(() => void this.checkReminders(), 8000);
	}

	async onunload(): Promise<void> {
		this.app.workspace.detachLeavesOfType(VIEW_TASK_CENTER);
	}

	async saveSettings(): Promise<void> {
		await this.saveData({ ...this.settings, lastReminderDate: this.lastReminderDate });
	}

	async scan(_force = false): Promise<TaskRecord[]> {
		if (this.scanning) return this.cache;
		this.scanning = true;
		try {
			const folders = parseFolderList(this.settings.scanFolders);
			const files = this.app.vault.getMarkdownFiles().filter((file) => inFolders(file.path, folders));
			const targets = files.filter((file) => {
				if (this.forceScanPaths.has(file.path)) return true;
				const cache = this.app.metadataCache.getFileCache(file);
				return cache?.listItems?.some((item) => item.task !== undefined) ?? false;
			});
			const active = this.app.workspace.getActiveFile();
			if (active && isTaskFile(active) && !targets.some((file) => file.path === active.path)) {
				targets.push(active);
			}
			const parsed = await mapLimit(targets, 8, async (file) => {
				try {
					const content = await this.app.vault.cachedRead(file);
					return parseTasks(content, file.path);
				} catch {
					return [];
				}
			});
			for (const file of targets) {
				const cache = this.app.metadataCache.getFileCache(file);
				if (cache?.listItems?.some((item) => item.task !== undefined)) this.forceScanPaths.delete(file.path);
			}
			this.cache = sortTasks(parsed.flat()).slice(0, this.settings.maxTasks);
			this.lastScanAt = Date.now();
			return this.cache;
		} finally {
			this.scanning = false;
		}
	}

	async open(): Promise<void> {
		const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TASK_CENTER, active: true });
		this.app.workspace.revealLeaf(leaf);
		this.refreshViews();
	}

	openQuickAdd(): void {
		new TaskQuickAddModal(this.app, this).open();
	}

	refreshViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TASK_CENTER)) {
			if (leaf.view instanceof TaskCenterView) leaf.view.refreshNow();
		}
	}

	async createTask(input: {
		text: string;
		due: string | null;
		priority: TaskPriority | null;
		path: string;
		heading: string;
	}): Promise<void> {
		const path = normalizePath(input.path.endsWith(".md") ? input.path : `${input.path}.md`);
		this.forceScanPaths.add(path);
		const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (parent) {
			let current = "";
			for (const segment of parent.split("/")) {
				current = current ? `${current}/${segment}` : segment;
				if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current);
			}
		}
		const existing = this.app.vault.getAbstractFileByPath(path);
		const file: TFile =
			existing instanceof TFile
				? existing
				: await this.app.vault.create(path, `${input.heading}\n\n`);
		const line = `- [ ] ${input.text.trim()}${input.due ? ` 📅 ${input.due}` : ""}${input.priority ? ` ${priorityEmoji(input.priority)}` : ""}`;
		await this.app.vault.process(file, (data) => {
			const lines = data.replace(/\r\n?/g, "\n").split("\n");
			const headingIndex = lines.findIndex((value) => value.trim() === input.heading.trim());
			if (headingIndex >= 0) {
				let insert = headingIndex + 1;
				while (insert < lines.length && lines[insert]?.trim() === "") insert++;
				lines.splice(insert, 0, line);
			} else {
				if (lines.length && lines[lines.length - 1]?.trim() !== "") lines.push("");
				lines.push(input.heading, "", line, "");
			}
			return lines.join("\n");
		});
		new Notice("任务已添加");
		await this.scan(true);
		this.refreshViews();
	}

	async updateTask(task: TaskRecord, transform: (line: string) => string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(task.path);
		if (!(file instanceof TFile)) {
			new Notice("任务源文件不存在");
			return;
		}
		let changed = false;
		await this.app.vault.process(file, (data) => {
			const lines = data.replace(/\r\n?/g, "\n").split("\n");
			let index = task.line;
			if (lines[index] !== task.raw) {
				const found = lines.findIndex((line) => line === task.raw);
				if (found >= 0) index = found;
			}
			if (index < 0 || index >= lines.length) return data;
			const next = transform(lines[index] as string);
			if (next === lines[index]) return data;
			lines[index] = next;
			changed = true;
			return lines.join("\n");
		});
		if (!changed) return;
		await this.scan(true);
		this.refreshViews();
	}

	async openAt(task: TaskRecord): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(task.path);
		if (!(file instanceof TFile)) {
			new Notice("源文件不存在");
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(file);
		if (leaf.view instanceof MarkdownView) {
			const from = { line: task.line, ch: 0 };
			leaf.view.editor.setCursor(from);
			leaf.view.editor.scrollIntoView({ from, to: { line: task.line, ch: 0 } }, true);
		}
	}

	private activeEditorLine(): { view: MarkdownView; line: number } | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) {
			new Notice("请先打开一篇 Markdown 笔记");
			return null;
		}
		return { view, line: view.editor.getCursor().line };
	}

	private async transformCurrentLine(transform: (line: string) => string): Promise<void> {
		const active = this.activeEditorLine();
		if (!active) return;
		const raw = active.view.editor.getLine(active.line);
		if (!parseTaskLine(raw, active.line, active.view.file?.path ?? "")) {
			new Notice("当前行不是 Markdown 任务");
			return;
		}
		active.view.editor.setLine(active.line, transform(raw));
		await this.scan(true);
		this.refreshViews();
	}

	private async checkReminders(): Promise<void> {
		if (!this.settings.reminders) return;
		const now = new Date();
		if (now.getHours() < this.settings.reminderHour) return;
		const today = todayISO(now);
		if (this.lastReminderDate === today) return;
		if (!this.cache.length) await this.scan();
		const due = openTasks(this.cache).filter((task) => {
			const state = dueState(task, now);
			return state === "overdue" || state === "today";
		});
		if (!due.length) {
			this.lastReminderDate = today;
			await this.saveSettings();
			return;
		}
		new Notice(`任务提醒：${due.length} 个任务逾期或今天到期`, 8000);
		this.lastReminderDate = today;
		await this.saveSettings();
	}
}
