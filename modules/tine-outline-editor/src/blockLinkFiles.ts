/**
 * 块链接文件（`.tinelink`）的库内读写：把「链接文件在哪」登记进目标页属性，
 * 再按属性反过来查这些文件还在不在。
 *
 * 属性键：
 *   tine-link-paths    每个元素一条库内相对路径，最近的在前，最多 20 条
 *   tine-link-updated  最近一次登记时间（本地可读，2026-12-14 00:41:07）
 *
 * 参考 siyuan-virtual-tree 的 `.syfe` doc-link（`custom-syfe-link-paths`）：
 * 那边双击启动器把落点写进块属性；这边文件本来就在库内，所以打开即登记。
 * 纯格式（内容构建/解析、位置合并）在 `blockLinkFormat.ts`，可直接单测。
 */
import type { App } from "obsidian";
import { TFile, normalizePath } from "obsidian";
import {
	ABSOLUTE_LOCATOR,
	BLOCK_LINK_KEY,
	BLOCK_LINK_UPDATED_KEY,
	ensureTineEditorProperty,
	formatLinkStamp,
	isBlockLinkPath,
	mergeLinkLocations,
	normalizeLocator,
	normalizeVaultPath,
	parseBlockLinkContent,
	splitLinkLocations,
	type BlockLinkItem,
	type BlockLinkRow,
	type LinkLocationState,
} from "./blockLinkFormat";

export {
	BLOCK_LINK_EXT,
	BLOCK_LINK_KEY,
	BLOCK_LINK_UPDATED_KEY,
	MAX_BLOCK_LINKS,
	blockLinkFileName,
	blockLinkFileNameForBlock,
	blockLinkPathForBlock,
	buildBlockLinkContent,
	formatLinkStamp,
	isBlockLinkPath,
	linkBaseName,
	linkDirName,
	mergeLinkLocations,
	normalizeLocator,
	parseBlockLinkContent,
	sanitizeBlockId,
	siblingBlockLinkPath,
	splitLinkLocations,
} from "./blockLinkFormat";
export type { BlockLinkContent, BlockLinkItem, BlockLinkRow, LinkLocationState } from "./blockLinkFormat";

const MARKDOWN = /\.(md|markdown)$/i;

/** 把 `page=` / `[[笔记]]` 解析成库内的 TFile。 */
export function resolveBlockLinkPage(app: App, page: string): TFile | null {
	const raw = normalizeVaultPath(page).trim();
	if (!raw) return null;
	const direct = app.vault.getAbstractFileByPath(normalizePath(raw));
	if (direct instanceof TFile) return direct;
	try {
		const hit = app.metadataCache.getFirstLinkpathDest(raw.replace(MARKDOWN, ""), "");
		if (hit instanceof TFile) return hit;
	} catch {
		// 索引还没建好：调用方按「找不到目标」处理。
	}
	return null;
}

/** 库内相对路径 → 绝对路径；已经是绝对路径的原样返回。 */
export function absoluteLinkPath(app: App, locator: string): string {
	const value = normalizeLocator(locator);
	if (!value) return "";
	if (ABSOLUTE_LOCATOR.test(value)) return value;
	const base = vaultBasePath(app).replace(/\\/g, "/").replace(/\/+$/, "");
	return base ? `${base}/${value.replace(/^\/+/, "")}` : value;
}

/** `E:/a/b.tinelink` → `E:/a`；没有目录时返回空串。 */
export function linkParentPath(locator: string): string {
	const value = normalizeLocator(locator);
	const index = value.lastIndexOf("/");
	return index > 0 ? value.slice(0, index) : "";
}

export interface BlockLinkPathState {
	/** 属性里原来的值（可能是旧版相对路径）。 */
	locator: string;
	/** 解析后的绝对路径。 */
	absolute: string;
	/** 桌面端能查时为布尔；移动端/查不了时为 null。 */
	exists: boolean | null;
}

/** 属性面板一次查一批路径；绝对化与存在性都在这里统一。 */
export function blockLinkPathStates(app: App, locators: string[]): BlockLinkPathState[] {
	return locators.map((locator) => {
		const absolute = absoluteLinkPath(app, locator);
		return {
			locator,
			absolute,
			exists: absolute ? absoluteLocationExists(absolute) : false,
		};
	});
}

// ---------------------------------------------------------------- 存在性检查

function nodeFs(): { existsSync: (path: string) => boolean } | null {
	try {
		const req = (window as unknown as { require?: (id: string) => unknown }).require;
		if (typeof req !== "function") return null;
		const fs = req("fs") as { existsSync?: (path: string) => boolean } | null;
		if (!fs || typeof fs.existsSync !== "function") return null;
		return fs as { existsSync: (path: string) => boolean };
	} catch {
		return null;
	}
}

/** 库外绝对路径：桌面端能查，移动端给 null（未知，不算失效）。 */
export function absoluteLocationExists(locator: string): boolean | null {
	const fs = nodeFs();
	if (!fs) return null;
	try {
		return fs.existsSync(locator);
	} catch {
		return null;
	}
}

export function linkLocationState(app: App, locator: string): LinkLocationState {
	const path = normalizeLocator(locator);
	if (!path) return "missing";
	if (ABSOLUTE_LOCATOR.test(path)) {
		const exists = absoluteLocationExists(path);
		if (exists === null) return "unknown";
		return exists ? "ok" : "missing";
	}
	return app.vault.getAbstractFileByPath(normalizePath(path)) ? "ok" : "missing";
}

// ------------------------------------------------------------------ 读 / 写

/**
 * 确保「链接指向的目标笔记」带页面属性 `editor: tine`。
 * 这是链接文件的语义落点：`.tinelink` 只记录坐标，编辑器路由归目标页自己。
 */
export async function markBlockLinkPageEditor(app: App, pagePath: string): Promise<boolean> {
	const page = app.vault.getAbstractFileByPath(normalizePath(String(pagePath ?? "")));
	if (!(page instanceof TFile) || !MARKDOWN.test(page.path)) return false;
	let changed = false;
	await app.fileManager.processFrontMatter(page, (frontmatter: Record<string, unknown>) => {
		changed = ensureTineEditorProperty(frontmatter);
	});
	return changed;
}

export async function recordBlockLinkAt(app: App, pagePath: string, linkPath: string): Promise<boolean> {
	const page = app.vault.getAbstractFileByPath(normalizePath(String(pagePath ?? "")));
	const link = absoluteLinkPath(app, String(linkPath ?? ""));
	if (!(page instanceof TFile) || !link) return false;
	let changed = false;
	await app.fileManager.processFrontMatter(page, (frontmatter: Record<string, unknown>) => {
		const prev = splitLinkLocations(frontmatter[BLOCK_LINK_KEY]);
		const merged = mergeLinkLocations(prev, [link]);
		if (merged[0] !== prev[0] || merged.length !== prev.length) changed = true;
		frontmatter[BLOCK_LINK_KEY] = merged;
		frontmatter[BLOCK_LINK_UPDATED_KEY] = formatLinkStamp();
		if (ensureTineEditorProperty(frontmatter)) changed = true;
	});
	return changed;
}

export async function removeBlockLinkAt(app: App, pagePath: string, locator: string): Promise<boolean> {
	const page = app.vault.getAbstractFileByPath(normalizePath(String(pagePath ?? "")));
	const target = normalizeLocator(locator);
	if (!(page instanceof TFile) || !target) return false;
	let removed = false;
	await app.fileManager.processFrontMatter(page, (frontmatter: Record<string, unknown>) => {
		const prev = splitLinkLocations(frontmatter[BLOCK_LINK_KEY]);
		const next = prev.filter((entry) => entry !== target);
		if (next.length === prev.length) return;
		removed = true;
		if (next.length) {
			frontmatter[BLOCK_LINK_KEY] = next;
		} else {
			delete frontmatter[BLOCK_LINK_KEY];
			delete frontmatter[BLOCK_LINK_UPDATED_KEY];
		}
	});
	return removed;
}

/** 老数据迁移：把属性里的库内相对路径改写成绝对路径；返回改过的笔记路径。 */
export async function migrateBlockLinkPaths(app: App): Promise<string[]> {
	const changed: string[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter as
			| Record<string, unknown>
			| undefined;
		if (!frontmatter || !(BLOCK_LINK_KEY in frontmatter)) continue;
		const prev = splitLinkLocations(frontmatter[BLOCK_LINK_KEY]);
		if (!prev.length) continue;
		const next = mergeLinkLocations([], prev.map((locator) => absoluteLinkPath(app, locator)));
		if (next.length === prev.length && next.every((value, index) => value === prev[index])) {
			continue;
		}
		try {
			await app.fileManager.processFrontMatter(file, (matter: Record<string, unknown>) => {
				matter[BLOCK_LINK_KEY] = next;
			});
			changed.push(file.path);
		} catch {
			// 单篇写失败不影响其它笔记；下次启动会再试。
		}
	}
	return changed;
}

/**
 * 全库旧链接文件：把每个 `.tinelink` 指向的目标笔记补上 `editor: tine`。
 * 返回改过的笔记路径；已有属性、模板空 `page=`、目标缺失的都跳过。
 */
export async function ensureBlockLinkPageEditors(app: App): Promise<string[]> {
	const pages = new Map<string, TFile>();
	for (const file of app.vault.getFiles()) {
		if (!isBlockLinkPath(file.path)) continue;
		try {
			const parsed = parseBlockLinkContent(await app.vault.read(file));
			const page = resolveBlockLinkPage(app, parsed.page);
			if (page instanceof TFile && MARKDOWN.test(page.path)) pages.set(page.path, page);
		} catch {
			// 单个链接文件读失败不影响其它链接。
		}
	}
	const changed: string[] = [];
	for (const page of pages.values()) {
		try {
			if (await markBlockLinkPageEditor(app, page.path)) changed.push(page.path);
		} catch {
			// 单篇写失败下次启动再试。
		}
	}
	return changed;
}

/** 全库扫描：哪些笔记登记了块链接文件、每条还在不在。 */
export function collectBlockLinkRows(app: App): BlockLinkRow[] {
	const rows: BlockLinkRow[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter as
			| Record<string, unknown>
			| undefined;
		if (!frontmatter || !(BLOCK_LINK_KEY in frontmatter)) continue;
		const locators = splitLinkLocations(frontmatter[BLOCK_LINK_KEY]);
		if (!locators.length) continue;
		const items: BlockLinkItem[] = locators.map((locator) => ({
			locator,
			state: linkLocationState(app, locator),
		}));
		rows.push({
			pagePath: file.path,
			updated: String(frontmatter[BLOCK_LINK_UPDATED_KEY] ?? "").trim(),
			items,
			missing: items.filter((item) => item.state === "missing").length,
		});
	}
	rows.sort((a, b) => b.missing - a.missing || a.pagePath.localeCompare(b.pagePath));
	return rows;
}

/** 单篇笔记里已经失效的链接位置（打开这篇时提醒用）。 */
export function missingBlockLinksFor(app: App, pagePath: string): string[] {
	const file = app.vault.getAbstractFileByPath(normalizePath(String(pagePath ?? "")));
	if (!(file instanceof TFile)) return [];
	const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter as
		| Record<string, unknown>
		| undefined;
	if (!frontmatter || !(BLOCK_LINK_KEY in frontmatter)) return [];
	return splitLinkLocations(frontmatter[BLOCK_LINK_KEY]).filter(
		(locator) => linkLocationState(app, locator) === "missing",
	);
}

// ------------------------------------------------------------------ 系统定位

export function vaultBasePath(app: App): string {
	try {
		const adapter = app.vault.adapter as { getBasePath?: () => string };
		return adapter.getBasePath?.() ?? "";
	} catch {
		return "";
	}
}

/**
 * 在系统资源管理器里定位（选中）库内文件；桌面端走 Electron 的
 * `shell.showItemInFolder`，移动端没有文件管理器，直接返回 false。
 */
export function revealVaultPath(app: App, locator: string): boolean {
	const absolute = absoluteLinkPath(app, locator);
	if (!absolute) return false;
	const exists = absoluteLocationExists(absolute);
	const target = exists === false ? linkParentPath(absolute) : absolute;
	if (!target) return false;
	try {
		const req = (window as unknown as { require?: (id: string) => unknown }).require;
		if (typeof req !== "function") return false;
		const shell = (req("electron") as {
			shell?: {
				showItemInFolder?: (target: string) => void;
				openPath?: (target: string) => Promise<string>;
			};
		} | null)?.shell;
		if (exists === false) {
			if (!shell?.openPath) return false;
			void shell.openPath(target);
			return true;
		}
		if (!shell?.showItemInFolder) return false;
		shell.showItemInFolder(absolute);
		return true;
	} catch {
		return false;
	}
}