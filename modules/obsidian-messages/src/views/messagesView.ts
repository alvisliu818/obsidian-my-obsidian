import { ItemView, type WorkspaceLeaf } from "obsidian";
import type ObsidianMessagesPlugin from "../main";
import { groupMessagesByDay, MESSAGES_VIEW_TYPE, type MessageEntry } from "../model";

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function dayKey(d: Date): string {
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function timeLabel(at: number): string {
	const d = new Date(at);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function dateLabel(key: string, today: string, yesterday: string): string {
	if (key === today) return "今天";
	if (key === yesterday) return "昨天";
	const [y, m, d] = key.split("-");
	return `${Number(y)} 年 ${Number(m)} 月 ${Number(d)} 日`;
}

export class ObsidianMessagesView extends ItemView {
	private unsubscribe: (() => void) | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: ObsidianMessagesPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return MESSAGES_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Obsidian 消息";
	}

	getIcon(): string {
		return "message-square";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("myobs-msg-view");
		this.unsubscribe = this.plugin.subscribe(() => this.render());
		this.render();
	}

	async onClose(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = null;
	}

	private render(): void {
		const root = this.contentEl;
		root.empty();
		const entries = this.plugin.entries;
		const unread = this.plugin.unreadCount();

		const head = root.createDiv({ cls: "myobs-msg-head" });
		const title = head.createDiv({ cls: "myobs-msg-title" });
		title.createSpan({ text: "Obsidian 消息" });
		title.createSpan({
			cls: "myobs-msg-count",
			text: `${entries.length} 条${unread ? ` · ${unread} 条未读` : ""}`,
		});

		const actions = head.createDiv({ cls: "myobs-msg-actions" });
		const readAll = actions.createEl("button", { text: "全部已读" });
		readAll.disabled = unread === 0;
		readAll.addEventListener("click", () => this.plugin.markAllRead());
		const clear = actions.createEl("button", { text: "清空" });
		clear.disabled = entries.length === 0;
		clear.addEventListener("click", () => {
			if (!entries.length) return;
			if (!window.confirm(`清空 ${entries.length} 条 Obsidian 消息记录？`)) return;
			this.plugin.clearMessages();
		});

		if (!entries.length) {
			root.createDiv({
				cls: "myobs-msg-empty",
				text: "还没有记录到 Obsidian 消息。插件通过 Notice 弹出的提示会自动出现在这里。",
			});
			return;
		}

		const list = root.createDiv({ cls: "myobs-msg-list" });
		const now = new Date();
		const today = dayKey(now);
		const yesterdayDate = new Date(now.getTime() - 86400000);
		const yesterday = dayKey(yesterdayDate);
		for (const group of groupMessagesByDay(entries)) {
			list.createDiv({ cls: "myobs-msg-day", text: dateLabel(group.key, today, yesterday) });
			for (const entry of group.entries) {
				this.renderEntry(list, entry);
			}
		}

		root.createDiv({
			cls: "myobs-msg-foot",
			text: `记录范围为 Obsidian 内的 Notice 弹窗；最多保留 ${this.plugin.messageSettings.maxEntries} 条。`,
		});
	}

	private renderEntry(parent: HTMLElement, entry: MessageEntry): void {
		const row = parent.createDiv({ cls: `myobs-msg-row${entry.read ? "" : " is-unread"}` });
		row.createDiv({ cls: "myobs-msg-dot" });
		const main = row.createDiv({ cls: "myobs-msg-main" });
		const top = main.createDiv({ cls: "myobs-msg-top" });
		top.createSpan({ cls: "myobs-msg-time", text: timeLabel(entry.at) });
		top.createSpan({ cls: "myobs-msg-state", text: entry.read ? "已读" : "未读" });
		main.createDiv({ cls: "myobs-msg-text", text: entry.text });
		const del = row.createEl("button", {
			cls: "myobs-msg-del",
			text: "×",
			attr: { "aria-label": "删除这条消息" },
		});
		del.addEventListener("click", (ev) => {
			ev.stopPropagation();
			this.plugin.removeMessage(entry.id);
		});
		row.addEventListener("click", () => this.plugin.markRead(entry.id));
	}
}
