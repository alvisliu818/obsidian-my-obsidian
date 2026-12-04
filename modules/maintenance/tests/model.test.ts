import { describe, expect, it } from 'vitest';
import {
	diffPluginVersions,
	formatBytes,
	mountState,
	nextPlanRun,
	remapPath,
	sameSizeGroups,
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
});
