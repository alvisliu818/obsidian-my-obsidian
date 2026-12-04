/**
 * Obsidian 消息模块的数据模型。
 *
 * 只做「记录/未读/清理」这类纯函数，DOM 捕获与视图在 main.ts。
 * 消息按时间倒序保存，最多保留 maxEntries 条，避免 data.json 无限膨胀。
 */

export const MESSAGES_VIEW_TYPE = "myobsidian-messages";
export const DEFAULT_MAX_ENTRIES = 500;
export const MAX_ENTRIES_CAP = 5000;

export interface MessageEntry {
	id: string;
	/** 毫秒时间戳 */
	at: number;
	text: string;
	read: boolean;
}

export interface ObsidianMessagesSettings {
	/** 是否记录 Notice 弹窗 */
	record: boolean;
	/** 最多保留条数 */
	maxEntries: number;
}

export interface ObsidianMessagesData {
	entries: MessageEntry[];
	settings: ObsidianMessagesSettings;
}

export const DEFAULT_MESSAGES_SETTINGS: ObsidianMessagesSettings = {
	record: true,
	maxEntries: DEFAULT_MAX_ENTRIES,
};

export const DEFAULT_MESSAGES_DATA: ObsidianMessagesData = {
	entries: [],
	settings: { ...DEFAULT_MESSAGES_SETTINGS },
};

function clampMax(raw: unknown): number {
	const n = typeof raw === "number" ? Math.floor(raw) : NaN;
	if (!Number.isFinite(n) || n < 50) return DEFAULT_MAX_ENTRIES;
	return Math.min(n, MAX_ENTRIES_CAP);
}

function cleanText(raw: unknown): string {
	if (typeof raw !== "string") return "";
	return raw.replace(/\s+/g, " ").trim().slice(0, 4000);
}

function newId(): string {
	return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeMessagesData(raw: unknown): ObsidianMessagesData {
	const o = (raw ?? {}) as {
		entries?: unknown;
		settings?: { record?: unknown; maxEntries?: unknown };
	};
	const settings: ObsidianMessagesSettings = {
		record: o.settings?.record !== false,
		maxEntries: clampMax(o.settings?.maxEntries),
	};
	const entries: MessageEntry[] = [];
	if (Array.isArray(o.entries)) {
		for (const item of o.entries) {
			if (!item || typeof item !== "object") continue;
			const e = item as Partial<MessageEntry>;
			const text = cleanText(e.text);
			if (!text) continue;
			entries.push({
				id: typeof e.id === "string" && e.id ? e.id : newId(),
				at: typeof e.at === "number" && Number.isFinite(e.at) ? e.at : Date.now(),
				text,
				read: e.read === true,
			});
		}
	}
	entries.sort((a, b) => b.at - a.at);
	return { entries: entries.slice(0, settings.maxEntries), settings };
}

/** 记录一条消息；记录关闭/空文本时返回 null。 */
export function addMessage(
	data: ObsidianMessagesData,
	text: string,
	at = Date.now(),
): MessageEntry | null {
	if (!data.settings.record) return null;
	const clean = cleanText(text);
	if (!clean) return null;
	const entry: MessageEntry = { id: newId(), at, text: clean, read: false };
	data.entries.unshift(entry);
	if (data.entries.length > data.settings.maxEntries) {
		data.entries.length = data.settings.maxEntries;
	}
	return entry;
}

export function unreadCount(data: ObsidianMessagesData): number {
	return data.entries.reduce((n, e) => n + (e.read ? 0 : 1), 0);
}

export function markRead(data: ObsidianMessagesData, id: string): boolean {
	const entry = data.entries.find((e) => e.id === id);
	if (!entry || entry.read) return false;
	entry.read = true;
	return true;
}

export function markAllRead(data: ObsidianMessagesData): number {
	let changed = 0;
	for (const entry of data.entries) {
		if (!entry.read) {
			entry.read = true;
			changed++;
		}
	}
	return changed;
}

export function removeMessage(data: ObsidianMessagesData, id: string): boolean {
	const index = data.entries.findIndex((e) => e.id === id);
	if (index < 0) return false;
	data.entries.splice(index, 1);
	return true;
}

export function clearMessages(data: ObsidianMessagesData): number {
	const count = data.entries.length;
	data.entries = [];
	return count;
}

/** 按本地日期分组，保持 entries 的倒序；返回组内也保持倒序。 */
export function groupMessagesByDay(entries: MessageEntry[]): Array<{ key: string; entries: MessageEntry[] }> {
	const groups = new Map<string, MessageEntry[]>();
	for (const entry of entries) {
		const d = new Date(entry.at);
		const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
		const list = groups.get(key);
		if (list) list.push(entry);
		else groups.set(key, [entry]);
	}
	return [...groups.entries()].map(([key, list]) => ({ key, entries: list }));
}
