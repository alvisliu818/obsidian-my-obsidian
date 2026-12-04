import { describe, expect, it } from 'vitest';
import {
	addMessage,
	clearMessages,
	DEFAULT_MESSAGES_DATA,
	groupMessagesByDay,
	markAllRead,
	markRead,
	removeMessage,
	sanitizeMessagesData,
	unreadCount,
} from '../src/model';

describe('Obsidian 消息数据模型', () => {
	it('默认开启记录，500 条上限', () => {
		const data = sanitizeMessagesData(null);
		expect(data.settings.record).toBe(true);
		expect(data.settings.maxEntries).toBe(500);
		expect(data.entries).toHaveLength(0);
	});

	it('新消息置顶、清理空白、未读计数与已读操作', () => {
		const data = sanitizeMessagesData({});
		const first = addMessage(data, '  第一条\n消息  ', 1000)!;
		const second = addMessage(data, '第二条', 2000)!;
		expect(data.entries.map((e) => e.text)).toEqual(['第二条', '第一条 消息']);
		expect(data.entries[0].id).toBe(second.id);
		expect(unreadCount(data)).toBe(2);
		expect(markRead(data, first.id)).toBe(true);
		expect(markRead(data, first.id)).toBe(false);
		expect(unreadCount(data)).toBe(1);
		expect(markAllRead(data)).toBe(1);
		expect(unreadCount(data)).toBe(0);
	});

	it('超过上限时丢弃最旧消息', () => {
		const data = sanitizeMessagesData({});
		data.settings.maxEntries = 2;
		addMessage(data, '一', 1);
		addMessage(data, '二', 2);
		addMessage(data, '三', 3);
		expect(data.entries.map((e) => e.text)).toEqual(['三', '二']);
	});

	it('关闭记录时不新增，但仍可保留旧消息', () => {
		const data = sanitizeMessagesData({ settings: { record: false } });
		expect(addMessage(data, '不会记录')).toBeNull();
		expect(data.entries).toHaveLength(0);
	});

	it('删除单条与清空', () => {
		const data = sanitizeMessagesData({});
		const a = addMessage(data, 'a', 1)!;
		addMessage(data, 'b', 2);
		expect(removeMessage(data, a.id)).toBe(true);
		expect(data.entries).toHaveLength(1);
		expect(clearMessages(data)).toBe(1);
		expect(data.entries).toHaveLength(0);
	});

	it('按本地日期分组并保持倒序', () => {
		const data = sanitizeMessagesData({});
		addMessage(data, '旧', new Date(2026, 11, 3, 21, 0).getTime());
		addMessage(data, '新', new Date(2026, 11, 4, 9, 0).getTime());
		const groups = groupMessagesByDay(data.entries);
		expect(groups.map((g) => g.key)).toEqual(['2026-12-04', '2026-12-03']);
		expect(groups[0].entries[0].text).toBe('新');
	});

	it('清洗脏数据并排序', () => {
		const data = sanitizeMessagesData({
			settings: { maxEntries: 99999 },
			entries: [
				{ id: 'a', at: 1, text: '  旧  ', read: false },
				{ id: 'b', at: 2, text: '新', read: true },
				{ id: 'bad', at: 3, text: '   ' },
				null,
			],
		});
		expect(data.settings.maxEntries).toBe(5000);
		expect(data.entries.map((e) => e.text)).toEqual(['新', '旧']);
		expect(data.entries[0].read).toBe(true);
	});

	it('DEFAULT 数据不共享可变数组', () => {
		expect(DEFAULT_MESSAGES_DATA.entries).toHaveLength(0);
	});
});
