/**
 * 任务中心：兼容 Obsidian Tasks 语法的轻量解析与编辑工具。
 *
 * 不依赖 Tasks 插件的私有 API，直接读写 Markdown 文本，因此：
 *  - Tasks 插件仍可继续查询/编辑同一批任务；
 *  - 手机端、局域网同步、Git 看到的都是普通 Markdown；
 *  - 侧栏可以在 Tasks 未启用时独立工作。
 */

export type TaskStatus = "todo" | "in-progress" | "done" | "cancelled" | "other";
export type TaskPriority = "highest" | "high" | "medium" | "low" | "lowest";
export type DueState = "overdue" | "today" | "upcoming" | "later" | "none" | "done";

export interface TaskRecord {
	id: string;
	path: string;
	line: number;
	raw: string;
	indent: string;
	bullet: string;
	statusChar: string;
	status: TaskStatus;
	description: string;
	due: string | null;
	scheduled: string | null;
	start: string | null;
	created: string | null;
	done: string | null;
	cancelled: string | null;
	recurrence: string | null;
	priority: TaskPriority | null;
	tags: string[];
	heading: string;
	taskId: string | null;
	dependsOn: string[];
	completed: boolean;
}

const TASK_RE = /^(\s*)([-*+]|\d+[.)])\s+\[(.)\]\s+(.*)$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/u;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;

const PRIORITY_EMOJI: Record<TaskPriority, string> = {
	highest: "🔺",
	high: "⏫",
	medium: "🔼",
	low: "🔽",
	lowest: "⏬",
};

const PRIORITY_BY_EMOJI: Record<string, TaskPriority> = {
	"🔺": "highest",
	"⏫": "high",
	"🔼": "medium",
	"🔽": "low",
	"⏬": "lowest",
};

const STATUS_LABELS: Record<TaskStatus, string> = {
	todo: "待办",
	"in-progress": "进行中",
	done: "已完成",
	cancelled: "已取消",
	other: "其他",
};

export function statusLabel(status: TaskStatus): string {
	return STATUS_LABELS[status];
}

function statusFromChar(char: string): TaskStatus {
	if (char === "x" || char === "X") return "done";
	if (char === "-") return "cancelled";
	if (char === "/" || char === ">") return "in-progress";
	if (char === " ") return "todo";
	return "other";
}

function normalizeTag(raw: string): string {
	return raw.replace(/^#/, "").replace(/[。，、；：！？…·"'"'（）()\[\]【】《》〈〉「」『』.,;:!?]+$/u, "").trim();
}

function collectTags(content: string): string[] {
	const out: string[] = [];
	const re = /#([\p{L}\p{N}_/-]+)/gu;
	let match: RegExpExecArray | null;
	while ((match = re.exec(content))) {
		const before = content[match.index - 1] ?? "";
		if (before === "#" || /[\p{L}\p{N}_/]/u.test(before)) continue;
		const tag = normalizeTag(match[1] ?? "");
		if (tag && !out.includes(tag)) out.push(tag);
	}
	return out;
}

function dateAfterEmoji(content: string, emoji: string): string | null {
	const escaped = emoji.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = content.match(new RegExp(`${escaped}\\s*(\\d{4}-\\d{2}-\\d{2})`, "u"));
	return match?.[1] ?? null;
}

function textAfterEmoji(content: string, emoji: string): string | null {
	const escaped = emoji.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = content.match(
		new RegExp(`${escaped}\\s*([^📅⏳🛫➕✅❌🔁🔺⏫🔼🔽⏬🆔⛔#]+)`, "u"),
	);
	const value = match?.[1]?.trim() ?? "";
	return value || null;
}

function priorityFromContent(content: string): TaskPriority | null {
	for (const [emoji, priority] of Object.entries(PRIORITY_BY_EMOJI)) {
		if (content.includes(emoji)) return priority;
	}
	return null;
}

function cleanDescription(content: string): string {
	let text = content;
	text = text.replace(/📅\s*\d{4}-\d{2}-\d{2}/gu, " ");
	text = text.replace(/⏳\s*\d{4}-\d{2}-\d{2}/gu, " ");
	text = text.replace(/🛫\s*\d{4}-\d{2}-\d{2}/gu, " ");
	text = text.replace(/➕\s*\d{4}-\d{2}-\d{2}/gu, " ");
	text = text.replace(/✅\s*\d{4}-\d{2}-\d{2}/gu, " ");
	text = text.replace(/❌\s*\d{4}-\d{2}-\d{2}/gu, " ");
	text = text.replace(/🔁\s*[^#📅⏳🛫➕✅❌🔁🔺⏫🔼🔽⏬🆔⛔]+/gu, " ");
	text = text.replace(/🆔\s*[^\s#]+/gu, " ");
	text = text.replace(/⛔\s*[^#📅⏳🛫➕✅❌🔁🔺⏫🔼🔽⏬🆔⛔]+/gu, " ");
	text = text.replace(/[🔺⏫🔼🔽⏬]/gu, " ");
	text = text.replace(/#[\p{L}\p{N}_/-]+/gu, " ");
	return text.replace(/\s+/g, " ").trim();
}

export function parseTaskLine(
	line: string,
	lineNo: number,
	path: string,
	heading = "",
): TaskRecord | null {
	const match = line.match(TASK_RE);
	if (!match) return null;
	const statusChar = match[3] ?? " ";
	const content = match[4] ?? "";
	const status = statusFromChar(statusChar);
	const tags = collectTags(content);
	const description = cleanDescription(content) || content.trim();
	const id = `${path}:${lineNo}`;
	return {
		id,
		path,
		line: lineNo,
		raw: line,
		indent: match[1] ?? "",
		bullet: match[2] ?? "-",
		statusChar,
		status,
		description,
		due: dateAfterEmoji(content, "📅"),
		scheduled: dateAfterEmoji(content, "⏳"),
		start: dateAfterEmoji(content, "🛫"),
		created: dateAfterEmoji(content, "➕"),
		done: dateAfterEmoji(content, "✅"),
		cancelled: dateAfterEmoji(content, "❌"),
		recurrence: textAfterEmoji(content, "🔁"),
		priority: priorityFromContent(content),
		tags,
		heading,
		taskId: content.match(/🆔\s*([^\s#]+)/u)?.[1] ?? null,
		dependsOn: (textAfterEmoji(content, "⛔") ?? "")
			.split(/[,\s]+/)
			.map((value) => value.trim())
			.filter(Boolean),
		completed: status === "done",
	};
}

export function parseTasks(content: string, path: string): TaskRecord[] {
	const lines = content.replace(/\r\n?/g, "\n").split("\n");
	let fenceChar = "";
	let fenceLen = 0;
	let heading = "";
	let frontmatterEnd = -1;
	if ((lines[0] ?? "").trim() === "---") {
		for (let i = 1; i < Math.min(lines.length, 300); i++) {
			if ((lines[i] ?? "").trim() === "---") {
				frontmatterEnd = i;
				break;
			}
		}
	}
	const out: TaskRecord[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (i <= frontmatterEnd) continue;
		if (fenceChar) {
			const close = line.match(/^\s*(`{3,}|~{3,})\s*$/u);
			if (close && close[1]?.[0] === fenceChar && (close[1]?.length ?? 0) >= fenceLen) {
				fenceChar = "";
				fenceLen = 0;
			}
			continue;
		}
		const fence = line.match(FENCE_RE);
		if (fence) {
			fenceChar = fence[1]?.[0] ?? "`";
			fenceLen = fence[1]?.length ?? 3;
			continue;
		}
		const headingMatch = line.match(HEADING_RE);
		if (headingMatch) {
			heading = headingMatch[2]?.trim() ?? "";
			continue;
		}
		const task = parseTaskLine(line, i, path, heading);
		if (task) out.push(task);
	}
	return out;
}

function replaceCheckbox(line: string, statusChar: string): string {
	return line.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)(\])/u, (_m, start: string, _old: string, end: string) => {
		return `${start}${statusChar}${end}`;
	});
}

/** 把元数据插到行尾标签前，保持 `#tag` 仍然在最后，便于 Tasks 与标签检索。 */
function appendBeforeTags(line: string, token: string): string {
	const clean = line.replace(/\s+$/u, "");
	const tag = clean.match(/\s+(#[\p{L}\p{N}_/-]+(?:\s+#[\p{L}\p{N}_/-]+)*)\s*$/u);
	if (tag?.index !== undefined) {
		const before = clean.slice(0, tag.index).replace(/\s+$/u, "");
		return `${before} ${token} ${tag[1]}`;
	}
	return `${clean} ${token}`;
}

export function toggleTaskLine(line: string, doneDate: string | null = null): string {
	const match = line.match(TASK_RE);
	if (!match) return line;
	const current = match[3] ?? " ";
	const wasDone = current === "x" || current === "X";
	let next = replaceCheckbox(line, wasDone ? " " : "x");
	if (wasDone || !doneDate) {
		return next.replace(/✅\s*\d{4}-\d{2}-\d{2}/gu, "").replace(/\s+$/u, "");
	}
	next = next.replace(/✅\s*\d{4}-\d{2}-\d{2}/gu, "").replace(/\s+$/u, "");
	return appendBeforeTags(next, `✅ ${doneDate}`);
}

export function setTaskStatus(line: string, statusChar: string): string {
	if (!TASK_RE.test(line)) return line;
	return replaceCheckbox(line, statusChar.charAt(0) || " ");
}

export function cycleTaskStatus(line: string, chars: string[] = [" ", "/", "x", "-"]): string {
	const match = line.match(TASK_RE);
	if (!match) return line;
	const current = match[3] ?? " ";
	const index = chars.indexOf(current);
	const next = chars[(index + 1 + chars.length) % chars.length] ?? " ";
	return replaceCheckbox(line, next);
}

export function setDueDate(line: string, date: string | null): string {
	const next = line.replace(/📅\s*\d{4}-\d{2}-\d{2}/gu, "").replace(/\s+$/u, "");
	if (!date) return next;
	return appendBeforeTags(next, `📅 ${date}`);
}

export function setPriority(line: string, priority: TaskPriority | null): string {
	const next = line.replace(/[🔺⏫🔼🔽⏬]/gu, "").replace(/\s+$/u, "");
	if (!priority) return next;
	return appendBeforeTags(next, PRIORITY_EMOJI[priority]);
}

export function priorityEmoji(priority: TaskPriority | null): string {
	return priority ? PRIORITY_EMOJI[priority] : "";
}

export function priorityLabel(priority: TaskPriority | null): string {
	if (!priority) return "无";
	return {
		highest: "最高",
		high: "高",
		medium: "中",
		low: "低",
		lowest: "最低",
	}[priority];
}

export function formatDateLocal(date: Date): string {
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayISO(now = new Date()): string {
	return formatDateLocal(now);
}

export function parseISODate(value: string): Date | null {
	const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!match) return null;
	const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	return Number.isNaN(date.getTime()) ? null : date;
}

function startOfDay(date: Date): number {
	return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

export function daysBetween(from: Date, to: string): number | null {
	const target = parseISODate(to);
	if (!target) return null;
	return Math.round((startOfDay(target) - startOfDay(from)) / 86400000);
}

export function dueState(task: TaskRecord, today = new Date()): DueState {
	if (task.completed || task.status === "cancelled") return "done";
	if (!task.due) return "none";
	const diff = daysBetween(today, task.due);
	if (diff === null) return "none";
	if (diff < 0) return "overdue";
	if (diff === 0) return "today";
	if (diff <= 7) return "upcoming";
	return "later";
}

export function dueLabel(task: TaskRecord, today = new Date()): string {
	if (!task.due) return "无日期";
	const diff = daysBetween(today, task.due);
	if (diff === null) return task.due;
	if (diff < 0) return `逾期 ${Math.abs(diff)} 天`;
	if (diff === 0) return "今天";
	if (diff === 1) return "明天";
	if (diff <= 7) return `${diff} 天后`;
	return task.due;
}

export function sortTasks(tasks: TaskRecord[], today = new Date()): TaskRecord[] {
	const stateWeight: Record<DueState, number> = {
		overdue: 0,
		today: 1,
		upcoming: 2,
		later: 3,
		none: 4,
		done: 5,
	};
	return [...tasks].sort((a, b) => {
		const wa = stateWeight[dueState(a, today)];
		const wb = stateWeight[dueState(b, today)];
		if (wa !== wb) return wa - wb;
		if (a.due && b.due && a.due !== b.due) return a.due.localeCompare(b.due);
		if (a.path !== b.path) return a.path.localeCompare(b.path);
		return a.line - b.line;
	});
}

export function openTasks(tasks: TaskRecord[]): TaskRecord[] {
	return tasks.filter((task) => !task.completed && task.status !== "cancelled");
}

export function groupByDue(tasks: TaskRecord[], today = new Date()): Array<{ state: DueState; tasks: TaskRecord[] }> {
	const order: DueState[] = ["overdue", "today", "upcoming", "later", "none", "done"];
	return order
		.map((state) => ({
			state,
			tasks: sortTasks(
				tasks.filter((task) => dueState(task, today) === state),
				today,
			),
		}))
		.filter((group) => group.tasks.length > 0);
}

export function nextMonth(date: Date, delta: number): Date {
	return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

export function daysInMonth(year: number, month: number): number {
	return new Date(year, month + 1, 0).getDate();
}

export function firstWeekday(year: number, month: number): number {
	// 0 = Monday, 6 = Sunday (Chinese calendar convention).
	const day = new Date(year, month, 1).getDay();
	return (day + 6) % 7;
}
