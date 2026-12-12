/**
 * 已并入当前聚合插件的上游社区插件 id。
 *
 * 详情页的「已合并」标记只认这个集合：克隆/复制仍然是可用的（有时就是想拉
 * 一份上游源码看实现），标记只负责告诉用户「这个功能本插件已经自带，不必
 * 再装独立版」。
 *
 * 清单来源：
 * - modules/<模块>/manifest.json 的 id（第三方模块收编时保留的上游 id）；
 * - 没有根 manifest 的合并模块，按 NOTICE/README 的上游 id 补：
 *   advanced-uri、attachment-manager、save-control；
 * - README 里出现过的上游 id 别名（老目录快照/不同发布渠道可能用旧 id）。
 *
 * 新增合并模块时同步补这里；只影响展示，不会改变克隆/复制行为。
 */
const MERGED_PLUGIN_IDS = new Set<string>([
	// modules/*/manifest.json
	'abstract-folder',
	'advanced-canvas',
	'advanced-audio-recorder',
	'advanced-rename-and-delete-handler',
	'ai-image-analyzer',
	'audio-player',
	'better-markdown-links',
	'breadcrumb-nav',
	'cm-chs-patch',
	'cmdr',
	'code-link',
	'css-editor',
	'current-view',
	'custom-attachment-location',
	'dataview',
	'drawio-editor',
	'easy-sync',
	'external-rename-handler',
	'find-unlinked-files',
	'fleurdict',
	'fold-anywhere',
	'frontmatter-markdown-links',
	'hearth',
	'latex-delimiter-renderer',
	'llm-hub',
	'lmath',
	'material-icon-theme',
	'media-extended',
	'media-recorder',
	'momentum-life',
	'music-player',
	'obsidian-browser',
	'obsidian-doc-assist',
	'obsidian-excalidraw-plugin',
	'obsidian-git',
	'obsidian-hover-editor',
	'obsidian-jupyter-notebook',
	'obsidian-kanban',
	'obsidian-linter',
	'obsidian-livesync',
	'obsidian-logseq',
	'obsidian-meta-bind-plugin',
	'obsidian-shellcommands',
	'obsidian-spaced-repetition',
	'obsidian-tasks-plugin',
	'office-suite',
	'omnisearch',
	'onlyoffice',
	'open-tab-settings',
	'pdf-plus',
	'quickadd',
	'ribbon-organizer',
	'save-control',
	'scrolling',
	'smart-connections',
	'super-useful-sql',
	'sync-embeds',
	'sync-engine',
	'table-editor-obsidian',
	'templater-obsidian',
	'terminal',
	'text-extractor',
	'tracetime',
	'vault-explorer',

	// 无根 manifest 的合并模块（NOTICE/README 上游 id）
	'obsidian-advanced-uri',
	'attachments-library',
	'obsidian-binary-file-manager-plugin',
	'pixnote',
	'save-history',
	'autosave-control',

	// README 上游 id 别名（老目录快照/不同发布渠道）
	'obsidian-breadcrumb-nav',
	'obsidian-material-icon-theme',
	'obsidian-tracetime',
	'obsidian-omnisearch',
	'obsidian-text-extractor',
	'obsidian-commander',
	'obsidian-drawio',
	'obsidian-code-link',
	'obsidian-vault-explorer',
	'obsidian-onlyoffice',
	'obsidian-binary-file-manager',
]);

/** 该社区插件 id 是否已并入当前聚合插件。 */
export function isMergedPlugin(id: string | null | undefined): boolean {
	return !!id && MERGED_PLUGIN_IDS.has(id);
}

/** 供单测/设置页统计使用，避免测试依赖内部 Set 的可变引用。 */
export function mergedPluginIds(): string[] {
	return [...MERGED_PLUGIN_IDS];
}
