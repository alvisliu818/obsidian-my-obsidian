import { describe, expect, it } from "vitest";
import { MODULE_GROUPS, resolveModuleGroups } from "../src/moduleGroups";

/**
 * 这 90 个 id 是 `src/main.ts` 当前 descriptors 的快照。新增/删除模块时
 * 同步改这里，测试会强制要求模块组覆盖到每一个模块，避免设置页悄悄多出
 * 一个「其他」组或某个模块从列表里消失。
 */
const MODULE_IDS = [
	"obsidian-messages",
	"virtual-tree",
	"code-editor",
	"md-editor",
	"jupyter",
	"breadcrumb",
	"life",
	"doc-assist",
	"material-icon-theme",
	"tracetime",
	"llm-hub",
	"sync-engine",
	"lmath",
	"drawio-editor",
	"excalidraw",
	"fleurdict",
	"office-suite",
	"onlyoffice",
	"ai-image-analyzer",
	"obsidian-git",
	"chs-patch",
	"text-extractor",
	"omnisearch",
	"save-control",
	"open-tab-settings",
	"templater",
	"css-editor",
	"style-settings",
	"editing-toolbar",
	"blue-topaz",
	"current-view",
	"audio-recorder",
	"media-journal",
	"music-player",
	"media-extended",
	"audio-player",
	"advanced-rename-and-delete-handler",
	"attachment-manager",
	"custom-attachment-location",
	"frontmatter-markdown-links",
	"external-rename-handler",
	"better-markdown-links",
	"obsidian-livesync",
	"scrolling",
	"commander",
	"ribbon-organizer",
	"browser",
	"spaced-repetition",
	"shellcommands",
	"abstract-folder",
	"hearth",
	"vault-explorer",
	"latex-delimiter-renderer",
	"myst-reader",
	"fold-anywhere",
	"unified-search",
	"dataview",
	"code-link",
	"plugin-community",
	"file-props",
	"super-useful-sql",
	"advanced-uri",
	"terminal",
	"easy-sync",
	"lan-vault-sync",
	"sync-embeds",
	"find-unlinked-files",
	"diagnostics",
	"vault-lint",
	"tag-pages",
	"note-insights",
	"heading-tools",
	"task-center",
	"pdf-studio",
	"time-machine",
	"vault-log",
	"triage",
	"trash",
	"maintenance",
	"tine-outline-editor",
	"quickadd",
	"meta-bind",
	"pdf-plus",
	"tasks",
	"linter",
	"smart-connections",
	"advanced-tables",
	"hover-editor",
	"kanban",
	"advanced-canvas",
];

describe("module groups", () => {
	it("covers every descriptor exactly once", () => {
		const resolution = resolveModuleGroups(MODULE_IDS.map((id) => ({ id })));
		expect(resolution.unknown).toEqual([]);
		expect(resolution.duplicates).toEqual([]);
		expect(resolution.unassigned).toEqual([]);
		expect(resolution.groups.map((group) => group.id)).not.toContain("other");
		expect(
			resolution.groups
				.flatMap((group) => group.descriptors.map((descriptor) => descriptor.id))
				.sort(),
		).toEqual([...MODULE_IDS].sort());
	});

	it("keeps group ids and names unique", () => {
		expect(new Set(MODULE_GROUPS.map((group) => group.id)).size).toBe(MODULE_GROUPS.length);
		expect(new Set(MODULE_GROUPS.map((group) => group.name)).size).toBe(MODULE_GROUPS.length);
	});

	it("puts a newly added module into the fallback group", () => {
		const resolution = resolveModuleGroups([{ id: "brand-new-module" }]);
		expect(resolution.unassigned.map((descriptor) => descriptor.id)).toEqual(["brand-new-module"]);
		expect(resolution.groups.map((group) => group.id)).toContain("other");
	});
});
