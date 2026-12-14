/**
 * 块链接文件（`.tinelink`）的纯格式部分：内容构建/解析、位置表合并、短名。
 *
 * 单独一层是为了能直接单测：这里不 import `obsidian`，读写库、查存在性都在
 * `blockLinkFiles.ts`。文件内容用 INI 风格，`url=` 只在没有 `page=` 时兜底，
 * 手写的 `[[笔记#^块]]` 也能认。
 */
export const BLOCK_LINK_EXT = "tinelink";
export const BLOCK_LINK_KEY = "tine-link-paths";
export const BLOCK_LINK_UPDATED_KEY = "tine-link-updated";
export const MAX_BLOCK_LINKS = 20;

const MARKDOWN = /\.(md|markdown)$/i;
export const ABSOLUTE_LOCATOR = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;

export interface BlockLinkContent {
	/** 目标页：库内相对路径，或 `[[笔记]]` 里那种文件名。 */
	page: string;
	/** 目标块 id（可选，暂时只登记、用于面板说明）。 */
	block?: string;
	/** 目标块的首行文本，只用于人看/打开时提示。 */
	blockText?: string;
	/** 目标页标题，只用于人看。 */
	title?: string;
	created?: number;
}

export type LinkLocationState = "ok" | "missing" | "unknown";

export interface BlockLinkItem {
	locator: string;
	state: LinkLocationState;
}

export interface BlockLinkRow {
	/** 登记了链接文件的那篇笔记。 */
	pagePath: string;
	updated: string;
	items: BlockLinkItem[];
	missing: number;
}

/** 库内相对路径归一：反斜杠转正斜杠、去 `./`、压掉重复斜杠。 */
export function normalizeVaultPath(value: string): string {
	return String(value ?? "")
		.replace(/\\/g, "/")
		.replace(/^\.\//, "")
		.replace(/\/{2,}/g, "/")
		.replace(/^\/+/, "")
		.trim();
}

export function isBlockLinkPath(path: string): boolean {
	return new RegExp(`\\.${BLOCK_LINK_EXT}$`, "i").test(String(path ?? "").trim());
}

/**
 * 把「链接指向的目标笔记」的页面属性 `editor` 设为 `tine`（大小写不敏感）。
 * 返回是否真的改了；已有 `editor: tine` 时保持原键名不动，避免重复属性。
 */
export function ensureTineEditorProperty(frontmatter: Record<string, unknown>): boolean {
	const key = Object.keys(frontmatter).find((name) => name.toLowerCase() === "editor");
	if (key) {
		if (String(frontmatter[key] ?? "").trim().toLowerCase() === "tine") return false;
		frontmatter[key] = "tine";
		return true;
	}
	frontmatter.editor = "tine";
	return true;
}

export function blockLinkFileName(pagePath: string): string {
	const base = String(pagePath ?? "").split("/").pop() || "link.md";
	return `${base.replace(MARKDOWN, "")}.${BLOCK_LINK_EXT}`;
}

/** 链接文件的默认落点：目标页旁边的同名 `.tinelink`。 */
export function siblingBlockLinkPath(pagePath: string): string {
	const parts = normalizeVaultPath(pagePath).split("/").filter(Boolean);
	parts.pop();
	parts.push(blockLinkFileName(pagePath));
	return parts.join("/");
}

export function buildBlockLinkContent(link: BlockLinkContent, created = Date.now()): string {
	const page = normalizeVaultPath(link.page);
	const title = String(link.title ?? "").replace(/[\r\n]+/g, " ").trim();
	const block = String(link.block ?? "").trim();
	const blockText = String(link.blockText ?? "").replace(/[\r\n]+/g, " ").trim();
	const query = [`file=${encodeURIComponent(page)}`];
	if (block) query.push(`block=${encodeURIComponent(block)}`);
	const lines = [
		"[TineBlockLink]",
		`page=${page}`,
		`block=${block}`,
	];
	if (blockText) lines.push(`blocktext=${blockText}`);
	lines.push(
		`title=${title}`,
		`url=obsidian://tine-block?${query.join("&")}`,
		`created=${created}`,
	);
	return `${lines.join("\r\n")}\r\n`;
}

/**
 * `.tinelink` 的空白模板：给资源管理器「新建」菜单和手工复制用。
 * `page` 由使用者改成目标笔记的库内路径；其余字段可以留空。
 */
export function buildBlockLinkTemplateContent(): string {
	return [
		"[TineBlockLink]",
		"page=",
		"block=",
		"blocktext=",
		"title=",
		"url=",
		"created=0",
	].join("\r\n") + "\r\n";
}

/** 块 id 里只留文件名安全的字符：`^blk-1` → `blk-1`。 */
export function sanitizeBlockId(block: string): string {
	return String(block ?? "")
		.trim()
		.replace(/^\^+/, "")
		.replace(/[^A-Za-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
}

/** 链接到块的文件名：`索引.md` + `blk-1` → `索引--blk-1.tinelink`。 */
export function blockLinkFileNameForBlock(pagePath: string, block: string): string {
	const stem = blockLinkFileName(pagePath).replace(new RegExp(`\\.${BLOCK_LINK_EXT}$`, "i"), "");
	const suffix = sanitizeBlockId(block) || "block";
	return `${stem}--${suffix}.${BLOCK_LINK_EXT}`;
}

/** 链接到块的落点：和目标页同目录。 */
export function blockLinkPathForBlock(pagePath: string, block: string): string {
	const parts = normalizeVaultPath(pagePath).split("/").filter(Boolean);
	parts.pop();
	parts.push(blockLinkFileNameForBlock(pagePath, block));
	return parts.join("/");
}

function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

function queryOf(url: string): Map<string, string> {
	const out = new Map<string, string>();
	const index = url.indexOf("?");
	if (index < 0) return out;
	for (const pair of url.slice(index + 1).split("&")) {
		if (!pair) continue;
		const eq = pair.indexOf("=");
		const key = eq < 0 ? pair : pair.slice(0, eq);
		const value = eq < 0 ? "" : pair.slice(eq + 1);
		out.set(decode(key).trim().toLowerCase(), decode(value).trim());
	}
	return out;
}

/** `[[笔记#^块]]` / `[[笔记|别名]]` 也当链接文件内容，手写的文件不至于打不开。 */
function applyWikiLink(raw: string, out: BlockLinkContent): void {
	const match = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(raw);
	if (!match) return;
	let target = match[1].trim();
	const alias = (match[2] ?? "").trim();
	let block = "";
	const anchor = target.search(/[#^]/);
	if (anchor >= 0) {
		block = target.slice(anchor + 1).replace(/^\^/, "").trim();
		target = target.slice(0, anchor).trim();
	}
	if (!target) return;
	out.page = normalizeVaultPath(target);
	if (!out.block && block) out.block = block;
	if (!out.title && alias) out.title = alias;
}

export function parseBlockLinkContent(text: string): BlockLinkContent {
	const raw = String(text ?? "");
	const out: BlockLinkContent = { page: "" };
	const fields = new Map<string, string>();
	for (const line of raw.split(/\r?\n/)) {
		const match = /^\s*([A-Za-z][\w .-]*)\s*=\s*(.*)$/.exec(line);
		if (!match) continue;
		fields.set(match[1].trim().toLowerCase(), match[2].trim());
	}
	const pick = (...keys: string[]): string => {
		for (const key of keys) {
			const value = fields.get(key);
			if (value) return value;
		}
		return "";
	};
	out.page = normalizeVaultPath(pick("page", "file", "path"));
	const block = pick("block", "blockid", "block-id", "anchor");
	if (block) out.block = block;
	const blockText = pick("blocktext", "block-text");
	if (blockText) out.blockText = blockText;
	const title = pick("title", "name");
	if (title) out.title = title;
	const created = pick("created");
	if (/^\d{10,}$/.test(created)) out.created = Number(created);
	const url = pick("url");
	if (url) {
		const query = queryOf(url);
		const file = query.get("file") ?? query.get("path") ?? "";
		if (!out.page && file) out.page = normalizeVaultPath(file);
		if (!out.block) {
			const anchor = query.get("block") ?? query.get("blockid") ?? "";
			if (anchor) out.block = anchor;
		}
	}
	if (!out.page) applyWikiLink(raw, out);
	return out;
}

// ------------------------------------------------------------ 属性里的位置表

export function normalizeLocator(value: string): string {
	return String(value ?? "")
		.replace(/\\/g, "/")
		.replace(/^\.\//, "")
		.trim();
}

/** 属性值既可能是 YAML 列表，也可能是多行文本（手写的旧数据）。 */
export function splitLinkLocations(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.map((entry) => normalizeLocator(String(entry ?? ""))).filter(Boolean);
	}
	if (typeof value === "string") {
		return value
			.split(/\r?\n/)
			.map((entry) => normalizeLocator(entry))
			.filter(Boolean);
	}
	return [];
}

/** 新位置排前面，旧的顺延；同值去重，超过上限丢掉最旧的。 */
export function mergeLinkLocations(prev: string[], incoming: string[], max = MAX_BLOCK_LINKS): string[] {
	const out: string[] = [];
	const push = (value: string): void => {
		const text = normalizeLocator(value);
		if (!text || out.includes(text)) return;
		out.push(text);
	};
	for (const value of incoming) push(value);
	for (const value of prev) push(value);
	return out.slice(0, Math.max(1, max));
}

export function formatLinkStamp(ms = Date.now()): string {
	const date = new Date(Number(ms) || Date.now());
	if (Number.isNaN(date.getTime())) return "";
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
		+ `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 面板/通知用的短名：`260817/00/索引.tinelink` → `索引.tinelink`。 */
export function linkBaseName(locator: string): string {
	const parts = normalizeLocator(locator).split("/").filter(Boolean);
	return parts.length ? parts[parts.length - 1] : locator;
}

/** 面板里显示目录：库内相对路径去掉最后一段。 */
export function linkDirName(locator: string): string {
	const parts = normalizeLocator(locator).split("/").filter(Boolean);
	parts.pop();
	return parts.join("/");
}