import { describe, expect, it } from 'vitest';
import { lifeSettingsFrom, migrateTodosToTasks } from '../src/store';
import { DEFAULT_LIFE_SETTINGS } from '../src/types';

describe('life 旧代办迁移', () => {
	it('把 todos 迁成 inbox 任务并保留完成态/时间', () => {
		const s = lifeSettingsFrom({
			tasks: [
				{ id: 't1', title: '已有任务', due: '2026-12-04', priority: 2, done: false, createdAt: 1 },
			],
			todos: [
				{ id: 'd1', title: '买牛奶', done: false, createdAt: 10 },
				{ id: 'd2', title: '已经完成', done: true, createdAt: 20, doneAt: 30 },
			],
		});

		expect('todos' in s).toBe(false);
		expect(s.tasks).toHaveLength(3);
		const milk = s.tasks.find((t) => t.id === 'd1')!;
		expect(milk).toMatchObject({
			title: '买牛奶',
			due: '',
			inbox: true,
			priority: 1,
			done: false,
			status: 'todo',
			createdAt: 10,
		});
		const done = s.tasks.find((t) => t.id === 'd2')!;
		expect(done).toMatchObject({ inbox: true, done: true, status: 'done', doneAt: 30 });
	});

	it('id 冲突时生成新 id，不覆盖真实任务', () => {
		const s = lifeSettingsFrom({
			tasks: [{ id: 'same', title: '真实任务', due: '', priority: 1, done: false, createdAt: 1 }],
			todos: [{ id: 'same', title: '旧代办', done: false, createdAt: 2 }],
		});
		expect(s.tasks).toHaveLength(2);
		expect(s.tasks.find((t) => t.id === 'same')?.title).toBe('真实任务');
		expect(s.tasks.find((t) => t.inbox)?.id).not.toBe('same');
	});

	it('空标题/脏条目跳过，迁移函数可重复调用', () => {
		const s = lifeSettingsFrom({ tasks: [], todos: [{ id: 'x', title: '   ' }, null, { title: '有效' }] });
		expect(s.tasks).toHaveLength(1);
		expect(s.tasks[0].title).toBe('有效');
		expect(migrateTodosToTasks(s, [])).toBe(0);
		expect(s.tasks).toHaveLength(1);
	});

	it('默认设置不含 todos 字段', () => {
		expect('todos' in DEFAULT_LIFE_SETTINGS).toBe(false);
	});

	it('任务提醒渠道缺省开启，关闭状态可持久化', () => {
		const defaults = lifeSettingsFrom({});
		expect(defaults.taskReminderNotice).toBe(true);
		expect(defaults.taskReminderSystem).toBe(true);
		const off = lifeSettingsFrom({ taskReminderNotice: false, taskReminderSystem: false });
		expect(off.taskReminderNotice).toBe(false);
		expect(off.taskReminderSystem).toBe(false);
		// 旧数据没有字段时不能误关
		expect(lifeSettingsFrom({ tasks: [] }).taskReminderNotice).toBe(true);
	});
});
