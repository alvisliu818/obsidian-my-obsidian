import { describe, expect, it } from 'vitest';
import {
	findBrokenLinks,
	findDuplicateBasenames,
	findEmptyNotes,
	findOrphanAttachments,
	findStaleNotes,
	findTagVariants,
	parseFrontmatterKeys,
	runLint,
	bodyLength,
	type FileInfo,
	type NoteInfo,
} from '../src/lint';

const note = (path: string, content: string, mtime = Date.now()): NoteInfo => ({
	path,
	name: path.split('/').pop()!,
	basename: path.split('/').pop()!.replace(/\.md$/, ''),
	content,
	mtime,
});

const file = (path: string): FileInfo => ({
	path,
	name: path.split('/').pop()!,
	basename: path.split('/').pop()!.replace(/\.[^.]+$/, ''),
	extension: path.split('.').pop() ?? '',
});

const NOW = Date.parse('2026-12-04T00:00:00Z');

describe('库巡检规则', () => {
	it('断链只报解析不到的链接，块引用与外链跳过', () => {
		const notes = [
			note('a.md', '[[存在]] [[缺失]] [[#标题]] [[#^block]] [外链](https://x.com) [内链](存在.md)'),
		];
		const files = [file('a.md'), file('存在.md')];
		const issues = findBrokenLinks(notes, files);
		expect(issues).toHaveLength(1);
		expect(issues[0].related).toEqual(['缺失']);
	});

	it('重名笔记每个文件各报一条，related 指向其它同名文件', () => {
		const notes = [note('x/日记.md', ''), note('y/日记.md', '')];
		const issues = findDuplicateBasenames(notes);
		expect(issues).toHaveLength(2);
		expect(issues[0].related).toEqual(['y/日记.md']);
	});

	it('空笔记按去空白后的正文长度判断，只有 frontmatter 也算空', () => {
		const notes = [note('empty.md', '---\ntitle: x\n---\n\n  '), note('ok.md', '这是一段足够长的正文，不会被当成空笔记。')];
		const issues = findEmptyNotes(notes, 12);
		expect(issues.map((i) => i.path)).toEqual(['empty.md']);
	});

	it('陈旧笔记按天数阈值', () => {
		const notes = [
			note('old.md', 'x', NOW - 200 * 86400000),
			note('new.md', 'x', NOW - 10 * 86400000),
		];
		const issues = findStaleNotes(notes, NOW, 180);
		expect(issues).toHaveLength(1);
		expect(issues[0].detail).toContain('200');
	});

	it('标签大小写变体成组报告', () => {
		const notes = [note('a.md', '#AI 内容'), note('b.md', '#ai 内容')];
		const issues = findTagVariants(notes);
		expect(issues).toHaveLength(2);
		expect(issues[0].related).toEqual(['AI', 'ai']);
	});

	it('frontmatter 键解析与缺字段', () => {
		const content = '---\ntags: [a, b]\nstatus: draft\n---\n正文';
		expect(parseFrontmatterKeys(content)).toEqual(['tags', 'status']);
		const issues = runLint([note('a.md', content)], [], {
			staleDays: 180,
			requiredKeys: ['status', 'date'],
			emptyThreshold: 12,
		}, NOW);
		expect(issues.counts['missing-frontmatter']).toBe(1);
	});

	it('孤立附件：被 [[附件名]] 或 ![[附件]] 引用即不算孤立', () => {
		const notes = [note('a.md', '![[图.png]] 和 [[文档.pdf]]')];
		const attachments = [file('assets/图.png'), file('assets/文档.pdf'), file('assets/没人用.zip')];
		const issues = findOrphanAttachments(notes, attachments);
		expect(issues.map((i) => i.path)).toEqual(['assets/没人用.zip']);
	});

	it('bodyLength 去掉 frontmatter 与空白', () => {
		expect(bodyLength('---\na: 1\n---\n\n a b ')).toBe(2);
		expect(bodyLength('纯文本')).toBe(3);
	});

	it('runLint 汇总各规则条数', () => {
		const notes = [
			note('a.md', '[[没有]] 这是一段足够长的正文 #Tag'),
			note('b.md', '#tag 这也是一段足够长的正文内容'),
			note('empty.md', ''),
		];
		const result = runLint(notes, [file('x.png')], { staleDays: 180, requiredKeys: [], emptyThreshold: 12 }, NOW);
		expect(result.scannedNotes).toBe(3);
		expect(result.counts['broken-link']).toBe(1);
		expect(result.counts['empty-note']).toBe(1);
		expect(result.counts['tag-variant']).toBe(2);
		expect(result.counts['orphan-attachment']).toBe(1);
	});
});
