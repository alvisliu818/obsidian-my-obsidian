import { describe, expect, it } from 'vitest';
import { isMergedPlugin, mergedPluginIds } from '../src/mergedPlugins';

describe('已合并插件标记', () => {
	it('识别第三方模块 manifest 里的上游 id', () => {
		expect(isMergedPlugin('templater-obsidian')).toBe(true);
		expect(isMergedPlugin('obsidian-excalidraw-plugin')).toBe(true);
		expect(isMergedPlugin('cmdr')).toBe(true);
		expect(isMergedPlugin('drawio-editor')).toBe(true);
	});

	it('识别无根 manifest 的合并模块与 README 别名', () => {
		expect(isMergedPlugin('obsidian-advanced-uri')).toBe(true);
		expect(isMergedPlugin('save-history')).toBe(true);
		expect(isMergedPlugin('autosave-control')).toBe(true);
		expect(isMergedPlugin('attachments-library')).toBe(true);
		expect(isMergedPlugin('obsidian-omnisearch')).toBe(true);
	});

	it('自研/未合并/空值不误标', () => {
		expect(isMergedPlugin('time-machine')).toBe(false);
		expect(isMergedPlugin('plugin-community')).toBe(false);
		expect(isMergedPlugin('some-random-plugin')).toBe(false);
		expect(isMergedPlugin(null)).toBe(false);
		expect(isMergedPlugin(undefined)).toBe(false);
	});

	it('清单无重复且规模合理', () => {
		const ids = mergedPluginIds();
		expect(ids.length).toBeGreaterThan(50);
		expect(new Set(ids).size).toBe(ids.length);
	});
});
