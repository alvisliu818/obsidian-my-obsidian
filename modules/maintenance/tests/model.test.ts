import { describe, expect, it } from 'vitest';
import {
	DEFAULT_DEDUPE,
	dedupeCandidates,
	dedupePatternError,
	diffPluginVersions,
	duplicateSummary,
	formatBytes,
	isMarkdownFile,
	isTrashPath,
	mountState,
	nextPlanRun,
	pickKeeper,
	remapPath,
	sameNameGroups,
	sameSizeGroups,
	sanitizeDedupeOptions,
	sanitizePlan,
	setPathCaseInsensitive,
	snapshotStamp,
	snapshotsToPrune,
	summarizeExtensions,
	summarizeFolders,
} from '../src/model';

describe('maintenance model', () => {
	it('detects added, updated and removed plugins', () => {
		const changes = diffPluginVersions(
			{ a: '1.0.0', b: '2.0.0', c: '3.0.0' },
			[
				{ id: 'a', version: '1.0.0', folder: 'a', enabled: true },
				{ id: 'b', version: '2.1.0', folder: 'b', enabled: true },
				{ id: 'd', version: '1.0.0', folder: 'd', enabled: true },
			],
		);
		expect(changes).toEqual([
			{ id: 'b', from: '2.0.0', to: '2.1.0', kind: 'updated' },
			{ id: 'c', from: '3.0.0', to: null, kind: 'removed' },
			{ id: 'd', from: null, to: '1.0.0', kind: 'added' },
		]);
	});

	it('keeps newest snapshots and prunes the rest', () => {
		const snaps = [
			{ name: 'old', createdAt: 100, bytes: 1 },
			{ name: 'new', createdAt: 300, bytes: 1 },
			{ name: 'mid', createdAt: 200, bytes: 1 },
		];
		expect(snapshotsToPrune(snaps, 2).map((s) => s.name)).toEqual(['old']);
		expect(snapshotsToPrune(snaps, 0).map((s) => s.name)).toEqual(['mid', 'old']);
	});

	it('classifies mount states', () => {
		expect(mountState(true, 'external', [true])).toBe('ok');
		expect(mountState(true, 'external', [false])).toBe('missing');
		expect(mountState(true, 'merged', [true, false])).toBe('partial');
		expect(mountState(false, 'external', [true])).toBe('disabled');
		expect(mountState(true, 'remote', [null])).toBe('remote');
	});

	it('formats sizes and stable snapshot stamps', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(1536)).toBe('1.5 KB');
		expect(snapshotStamp(new Date(2026, 11, 4, 17, 8, 9))).toBe('20261204-170809');
	});

	it('summarizes space by top-level folder and extension', () => {
		const files = [
			{ path: 'a/one.png', size: 100 },
			{ path: 'a/two.pdf', size: 50 },
			{ path: 'b/three.md', size: 10 },
			{ path: 'root.md', size: 5 },
		];
		expect(summarizeFolders(files)).toEqual([
			{ folder: 'a', bytes: 150, files: 2 },
			{ folder: 'b', bytes: 10, files: 1 },
			{ folder: '/', bytes: 5, files: 1 },
		]);
		expect(summarizeExtensions(files).map((x) => x.ext)).toEqual(['png', 'pdf', 'md']);
	});

	it('groups same-size files and ignores empty files', () => {
		const files = [
			{ path: 'a', size: 10 },
			{ path: 'b', size: 10 },
			{ path: 'c', size: 20 },
			{ path: 'd', size: 0 },
			{ path: 'e', size: 0 },
		];
		expect(sameSizeGroups(files).map((g) => g.map((f) => f.path))).toEqual([['a', 'b']]);
	});

	it('sanitizes plans and computes the next weekly/monthly run', () => {
		const plan = sanitizePlan({
			enabled: true,
			frequency: 'weekly',
			weekday: 0,
			day: 99,
			hour: 3,
		});
		expect(plan.day).toBe(28);
		expect(plan.tasks.drill).toBe(true);
		const friday = new Date(2026, 11, 4, 18, 0, 0).getTime();
		expect(nextPlanRun(plan, friday)).toBe(new Date(2026, 11, 6, 3, 0, 0).getTime());
		const monthly = sanitizePlan({ enabled: true, frequency: 'monthly', day: 1, hour: 3 });
		expect(nextPlanRun(monthly, friday)).toBe(new Date(2027, 0, 1, 3, 0, 0).getTime());
	});

	it('remaps absolute mount paths, including Windows case differences', () => {
		setPathCaseInsensitive(true);
		expect(remapPath('E:\\HOME\\Notes\\a', 'E:\\HOME\\Notes', 'D:\\Notes')).toBe('D:/Notes/a');
		expect(remapPath('E:\\HOME\\Other\\a', 'E:\\HOME\\Notes', 'D:\\Notes')).toBeNull();
		setPathCaseInsensitive(false);
		expect(remapPath('/old/vault/a', '/old/vault', '/new/vault')).toBe('/new/vault/a');
	});

	it('sanitizes duplicate-finder options', () => {
		expect(sanitizeDedupeOptions(null)).toEqual(DEFAULT_DEDUPE);
		expect(sanitizeDedupeOptions({ minBytes: -5, scope: 'all', sameName: 1 })).toEqual({
			...DEFAULT_DEDUPE,
			minBytes: 0,
			scope: 'all',
		});
		expect(sanitizeDedupeOptions({ minBytes: Number.NaN }).minBytes).toBe(1024);
		expect(sanitizeDedupeOptions({ minBytes: 2000, maxBytes: 100 }).maxBytes).toBe(2000);
		expect(sanitizeDedupeOptions({ folders: ['a/', ' b\\c ', 'a', '', '/'] }).folders).toEqual(['a', 'b/c']);
		expect(sanitizeDedupeOptions({ include: '[', exclude: 'ok' })).toMatchObject({ include: '[', exclude: 'ok' });
	});

	it('filters duplicate candidates by scope and size range', () => {
		const files = [
			{ path: 'a.png', size: 2048, mtime: 1, ext: 'png' },
			{ path: 'note.md', size: 4096, mtime: 1, ext: 'md' },
			{ path: 'empty.bin', size: 0, mtime: 1, ext: 'bin' },
			{ path: 'tiny.txt', size: 10, mtime: 1, ext: 'txt' },
			{ path: 'huge.mp4', size: 9000, mtime: 1, ext: 'mp4' },
			{ path: '_trash/old/a.png', size: 2048, mtime: 1, ext: 'png' },
		];
		const opts = (patch: Partial<typeof DEFAULT_DEDUPE> = {}) => ({ ...DEFAULT_DEDUPE, ...patch });
		const attachments = dedupeCandidates(files, opts({ minBytes: 1024 }));
		expect(attachments.map((f) => f.path)).toEqual(['a.png', 'huge.mp4']);
		const all = dedupeCandidates(files, opts({ minBytes: 0, scope: 'all' }));
		expect(all.map((f) => f.path)).toEqual(['a.png', 'note.md', 'tiny.txt', 'huge.mp4']);
		const capped = dedupeCandidates(files, opts({ minBytes: 0, maxBytes: 2048, scope: 'all' }));
		expect(capped.map((f) => f.path)).toEqual(['a.png', 'tiny.txt']);
		expect(isMarkdownFile({ path: 'x/y.MD' })).toBe(true);
		expect(isTrashPath('_trash/a.png')).toBe(true);
		expect(isTrashPath('.trash/a.png')).toBe(true);
		expect(isTrashPath('_trashcan/a.png')).toBe(false);
	});

	it('filters by folder scope and include/exclude regex', () => {
		const files = [
			{ path: 'assets/photo.png', size: 3000, mtime: 1, ext: 'png' },
			{ path: 'assets/draft/photo.png', size: 3000, mtime: 1, ext: 'png' },
			{ path: 'assets/notes.txt', size: 3000, mtime: 1, ext: 'txt' },
			{ path: 'other/photo.png', size: 3000, mtime: 1, ext: 'png' },
			{ path: 'assets/deep/PHOTO.PNG', size: 3000, mtime: 1, ext: 'png' },
		];
		const base = { ...DEFAULT_DEDUPE, minBytes: 0, scope: 'all' as const };
		const scoped = dedupeCandidates(files, {
			...base,
			folders: ['assets'],
			include: '\\.(png|jpg)$',
			exclude: '/draft/',
		});
		expect(scoped.map((f) => f.path)).toEqual(['assets/photo.png', 'assets/deep/PHOTO.PNG']);
		const unscoped = dedupeCandidates(files, { ...base, include: '^other/' });
		expect(unscoped.map((f) => f.path)).toEqual(['other/photo.png']);
		expect(dedupePatternError({ include: '[', exclude: '' })).toContain('白名单');
		expect(dedupePatternError({ include: '', exclude: 'a(' })).toContain('黑名单');
		expect(dedupePatternError({ include: '', exclude: '' })).toBe('');
	});

	it('keeps the oldest copy and breaks ties by depth', () => {
		expect(
			pickKeeper([
				{ path: 'copy/b.png', mtime: 200 },
				{ path: 'original.png', mtime: 100 },
				{ path: 'copy/a.png', mtime: 200 },
			]),
		).toBe('original.png');
		expect(
			pickKeeper([
				{ path: 'deep/dir/a.png', mtime: 5 },
				{ path: 'a.png', mtime: 5 },
			]),
		).toBe('a.png');
		expect(pickKeeper([])).toBe('');
	});

	it('groups same-name files and skips scaffolding names', () => {
		const groups = sameNameGroups([
			{ path: 'a/photo.png', size: 1 },
			{ path: 'b/Photo.PNG', size: 2 },
			{ path: 'a/README.md', size: 1 },
			{ path: 'b/README.md', size: 1 },
			{ path: '_trash/old/photo.png', size: 3 },
			{ path: 'solo.png', size: 1 },
		]);
		expect(groups.map((g) => g.map((f) => f.path))).toEqual([['a/photo.png', 'b/Photo.PNG']]);
	});

	it('summarizes duplicate groups', () => {
		expect(
			duplicateSummary([
				{ wasted: 100, paths: ['a', 'b'] },
				{ wasted: 50, paths: ['c', 'd', 'e'] },
			]),
		).toEqual({ groups: 2, files: 5, wasted: 150 });
	});
});
