import { describe, expect, it } from 'vitest';
import {
	buildMergeHunks,
	detectConflictCopies,
	diffLines,
	mergeHunks,
	parseGitLogLine,
	relativeTime,
	sortTimeline,
	summarizeDiff,
	type VersionCandidate,
} from '../src/timeMachine';

const v = (id: string, at: number, source: VersionCandidate['source']): VersionCandidate => ({
	id,
	source,
	label: id,
	at,
	content: '',
	detail: '',
});

describe('版本与冲突中心', () => {
	it('diffLines 标出新增/删除/相同的行', () => {
		const ops = diffLines('a\nb\nc', 'a\nB\nc\nd');
		const changed = ops.filter((o) => o.type !== 'same').map((o) => `${o.type}:${o.text}`);
		expect(changed).toContain('del:b');
		expect(changed).toContain('add:B');
		expect(changed).toContain('add:d');
		expect(ops.filter((o) => o.type === 'same').map((o) => o.text)).toEqual(['a', 'c']);
	});

	it('summarizeDiff 统计增删', () => {
		const ops = diffLines('x\ny', 'x\nz\nw');
		const s = summarizeDiff(ops);
		expect(s.changed).toBe(true);
		expect(s.added).toBe(2);
		expect(s.removed).toBe(1);
		expect(summarizeDiff(diffLines('same', 'same')).changed).toBe(false);
	});

	it('识别 Dropbox / Syncthing / 手动 / iCloud 冲突副本', () => {
		const copies = detectConflictCopies([
			'日记 (conflicted copy 2026-11-02 12-30-00).md',
			'周报.sync-conflict-20261102-123000-ABCDEF.md',
			'清单（冲突）.md',
			'笔记 2.md',
			'笔记.md',
			'正常的 2 个想法.md',
		]);
		const byPath = Object.fromEntries(copies.map((c) => [c.path, c]));
		expect(byPath['日记 (conflicted copy 2026-11-02 12-30-00).md'].originalPath).toBe('日记.md');
		expect(byPath['周报.sync-conflict-20261102-123000-ABCDEF.md'].originalPath).toBe('周报.md');
		expect(byPath['清单（冲突）.md'].originalPath).toBe('清单.md');
		expect(byPath['笔记 2.md'].originalPath).toBe('笔记.md');
		// 没有同名正本的编号文件不算冲突，避免误伤正常命名
		expect(byPath['正常的 2 个想法.md']).toBeUndefined();
	});

	it('时间线按时间倒序，同时间快照优先于 git', () => {
		const list = sortTimeline([v('g1', 100, 'git'), v('s1', 100, 'snapshot'), v('s2', 200, 'snapshot')]);
		expect(list.map((x) => x.id)).toEqual(['s2', 's1', 'g1']);
	});

	it('相对时间在一周内用相对表述，超过用日期', () => {
		const now = Date.parse('2026-12-04T12:00:00+08:00');
		expect(relativeTime(now - 30 * 1000, now)).toBe('刚刚');
		expect(relativeTime(now - 5 * 60 * 1000, now)).toBe('5 分钟前');
		expect(relativeTime(now - 3 * 3600 * 1000, now)).toBe('3 小时前');
		expect(relativeTime(now - 3 * 86400 * 1000, now)).toBe('3 天前');
		expect(relativeTime(Date.parse('2026-09-01T00:00:00+08:00'), now)).toBe('2026-09-01');
		expect(relativeTime(0, now)).toBe('时间未知');
	});

	it('解析 git log 行', () => {
		expect(parseGitLogLine('abc123\t1700000000\tfix: 标题')).toEqual({
			sha: 'abc123',
			at: 1700000000000,
			subject: 'fix: 标题',
		});
		expect(parseGitLogLine('坏行')).toBeNull();
	});

	it('合并块：相同行合并成一块，改动按当前/副本成对', () => {
		const hunks = buildMergeHunks('a\nb\nc', 'a\nB\nc');
		expect(hunks.map((h) => h.type)).toEqual(['same', 'change', 'same']);
		expect(hunks[1].left).toEqual(['b']);
		expect(hunks[1].right).toEqual(['B']);
	});

	it('mergeHunks：选当前保留原行，选副本取副本行，未给选择时保守取当前', () => {
		const hunks = buildMergeHunks('a\nb\nc', 'a\nB\nc\nd');
		expect(hunks.map((h) => h.type)).toEqual(['same', 'change', 'same', 'change']);
		expect(mergeHunks(hunks, [])).toBe('a\nb\nc');
		// 每处变化都选副本，结果应与副本完全一致
		const allRight = hunks.map((h) => (h.type === 'same' ? 'left' : 'right'));
		expect(mergeHunks(hunks, allRight)).toBe('a\nB\nc\nd');
	});

	it('两边完全一致时只有 same 块', () => {
		const hunks = buildMergeHunks('x\ny', 'x\ny');
		expect(hunks.every((h) => h.type === 'same')).toBe(true);
		expect(mergeHunks(hunks, [])).toBe('x\ny');
	});
});
