/**
 * 标签页面与标签管理的纯函数层。
 *
 * 这里不 import obsidian：标签页路径、标签树、颜色分组、重命名/合并都在
 * 普通字符串上完成，桌面与移动端共用，测试也能直接跑。
 */

export interface TagGroup {
	id: string;
	name: string;
	/** 逗号分隔；支持 `project/*` 通配和 `/^daily\//` 正则。 */
	pattern: string;
	color: string;
}

export interface TagPageSettings {
	/** 点击 #标签 直接打开标签页（false 时仅 Alt/Option 点击打开）。 */
	openTagOnClick: boolean;
	/** 标签页不存在时：create 自动创建，ask 询问，search 回退到标签搜索。 */
	missingPageAction: "create" | "ask" | "search";
	/** 标签页放在库内哪个目录；空 = 库根。嵌套标签按层级建子目录。 */
	tagPageFolder: string;
	/** 标签页里的引用块是否同时列出子标签的笔记。 */
	includeNestedReferences: boolean;
	/** 给标签应用颜色（具体标签色 / 标签组色）。 */
	enableTagColors: boolean;
	/** 输入 # 时是否用页面名/别名做补全（默认关，避免盖掉原生标签补全）。 */
	enableHashPageSuggest: boolean;
	/** 标签页正文里的 tag-page 代码块默认展示多少条引用。 */
	maxReferences: number;
	/** 具体标签颜色，key 为小写标签名。 */
	tagColors: Record<string, string>;
	/** 标签组：给一类标签统一配色，也可在标签中心按组折叠。 */
	tagGroups: TagGroup[];
}

export const DEFAULT_TAG_PAGE_SETTINGS: TagPageSettings = {
	openTagOnClick: true,
	missingPageAction: "create",
	tagPageFolder: "Tags",
	includeNestedReferences: true,
	enableTagColors: true,
	enableHashPageSuggest: false,
	maxReferences: 200,
	tagColors: {},
	tagGroups: [],
};

export function sanitizeTagPageSettings(raw: Partial<TagPageSettings> | null | undefined): TagPageSettings {
	const base = { ...DEFAULT_TAG_PAGE_SETTINGS, ...(raw ?? {}) };
	const colors: Record<string, string> = {};
	for (const [tag, color] of Object.entries(raw?.tagColors ?? {})) {
		const t = normalizeTag(tag);
		const c = String(color ?? "").trim();
		if (t && /^#[0-9a-f]{3,8}$/i.test(c)) colors[tagKey(t)] = c;
	}
	const groups: TagGroup[] = [];
	for (const group of Array.isArray(raw?.tagGroups) ? raw!.tagGroups : []) {
		if (!group || typeof group !== "object") continue;
		const name = String(group.name ?? "").trim();
		const pattern = String(group.pattern ?? "").trim();
		const color = String(group.color ?? "").trim();
		if (!name || !pattern || !/^#[0-9a-f]{3,8}$/i.test(color)) continue;
		groups.push({
			id: String(group.id ?? `group-${groups.length + 1}`),
			name,
			pattern,
			color,
		});
	}
	return {
		openTagOnClick: raw?.openTagOnClick !== false,
		missingPageAction:
			raw?.missingPageAction === "ask" || raw?.missingPageAction === "search"
				? raw.missingPageAction
				: "create",
		tagPageFolder: normalizeFolder(raw?.tagPageFolder ?? base.tagPageFolder),
		includeNestedReferences: raw?.includeNestedReferences !== false,
		enableTagColors: raw?.enableTagColors !== false,
		enableHashPageSuggest: raw?.enableHashPageSuggest === true,
		maxReferences:
			typeof raw?.maxReferences === "number" && raw.maxReferences > 0
				? Math.min(2000, Math.round(raw.maxReferences))
				: DEFAULT_TAG_PAGE_SETTINGS.maxReferences,
		tagColors: colors,
		tagGroups: groups,
	};
}

export function tagListFromValue(value: unknown): string[] {
	const out: string[] = [];
	const add = (item: unknown): void => {
		if (typeof item === "string") {
			for (const part of item.split(/[,\s]+/)) {
				const tag = normalizeTag(part);
				if (tag) out.push(tag);
			}
		} else if (Array.isArray(item)) {
			for (const child of item) add(child);
		}
	};
	add(value);
	return [...new Set(out)];
}


export interface TagTreeNode {
	tag: string;
	name: string;
	/** 该标签自身被多少篇笔记使用。 */
	count: number;
	/** 含所有子标签的合计。 */
	total: number;
	children: TagTreeNode[];
}

export interface RenameTagOptions {
	/** `#foo` 改成 `#bar` 时，`#foo/child` 是否一并改成 `#bar/child`。 */
	renameSubtags: boolean;
	/** 标签页里 aliases 恰好等于旧标签时，一并改写。 */
	updateAliases: boolean;
}

export const DEFAULT_RENAME_OPTIONS: RenameTagOptions = {
	renameSubtags: true,
	updateAliases: true,
};

export function normalizeTag(raw: string): string {
	let tag = String(raw ?? "").trim();
	tag = tag.replace(/^#+/, "");
	if (tag.startsWith("[[") && tag.endsWith("]]")) tag = tag.slice(2, -2);
	tag = tag.replace(/\\/g, "/");
	tag = tag.replace(/\/{2,}/g, "/");
	tag = tag.replace(/^\/+|\/+$/g, "");
	// Obsidian 的 metadata cache 会把句末标点一起算进标签（如 “#foo。”）。
	// 标签本身不允许这些标点，统一剥掉，避免标签中心出现带句号的伪标签。
	tag = tag.replace(/[。，、；：！？…·"'“”‘’（）()\[\]【】《》〈〉「」『』.,;:!?]+$/u, "");
	return tag;
}

export function tagKey(tag: string): string {
	return normalizeTag(tag).toLocaleLowerCase();
}

export function tagDisplay(tag: string): string {
	const t = normalizeTag(tag);
	return t ? `#${t}` : "";
}

export function isValidTag(tag: string): boolean {
	const t = normalizeTag(tag);
	return !!t && !/[\s#^[\]|\\]/.test(t) && !t.split("/").some((p) => !p);
}

export function isSameOrSubTag(candidate: string, target: string, includeSubtags = true): boolean {
	const c = tagKey(candidate);
	const t = tagKey(target);
	if (!c || !t) return false;
	return c === t || (includeSubtags && c.startsWith(`${t}/`));
}

export function relativeSubTag(candidate: string, parent: string): string {
	const c = normalizeTag(candidate);
	const p = normalizeTag(parent);
	if (tagKey(c) === tagKey(p)) return "";
	if (c.toLocaleLowerCase().startsWith(`${p.toLocaleLowerCase()}/`)) {
		return c.slice(p.length + 1);
	}
	return "";
}

/** 把 `parent/child` 中的 child 换到新父标签下；不匹配时返回原标签。 */
export function reparentTag(tag: string, oldParent: string, newParent: string, includeSubtags: boolean): string {
	const t = normalizeTag(tag);
	if (!isSameOrSubTag(t, oldParent, includeSubtags)) return t;
	const rest = relativeSubTag(t, oldParent);
	const next = normalizeTag(newParent) + (rest ? `/${rest}` : "");
	return next;
}

export function sanitizePathSegment(segment: string): string {
	let s = String(segment ?? "")
		.replace(/[\\/:*?"<>|#^[\]]/g, "-")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, "");
	if (!s) s = "tag";
	if (s.length > 80) s = s.slice(0, 80).trim();
	return s;
}

export function normalizeFolder(folder: string): string {
	return String(folder ?? "")
		.replace(/\\/g, "/")
		.replace(/\/{2,}/g, "/")
		.replace(/^\/+|\/+$/g, "")
		.trim();
}

/** 标签页在库内的默认路径；嵌套标签会建子目录。 */
export function tagPageFilePath(tag: string, folder: string): string {
	const t = normalizeTag(tag);
	const parts = t.split("/").filter(Boolean).map(sanitizePathSegment);
	const root = normalizeFolder(folder);
	return [...(root ? [root] : []), ...parts].join("/") + ".md";
}

function yamlString(value: string): string {
	return JSON.stringify(String(value));
}

/** 创建标签页时写进去的 Markdown：别名让 [[标签]] / #标签 都指向它。 */
export function buildTagPageContent(tag: string): string {
	const t = normalizeTag(tag);
	const quoted = yamlString(t);
	return [
		"---",
		"aliases:",
		`  - ${quoted}`,
		"tag-page: true",
		`tag-page-tag: ${quoted}`,
		"tags: []",
		"cssclasses:",
		"  - tag-page",
		"---",
		"",
		`# ${t}`,
		"",
		"```tag-page",
		`tag: ${t}`,
		"```",
		"",
	].join("\n");
}

export function parseTagPageBlock(source: string): string {
	const line = String(source ?? "")
		.split(/\r?\n/)
		.map((l) => l.trim())
		.find((l) => /^tag\s*:/i.test(l));
	if (!line) {
		const first = String(source ?? "").trim();
		return normalizeTag(first);
	}
	const raw = line.replace(/^tag\s*:/i, "").trim();
	const unquoted = raw.replace(/^["']|["']$/g, "");
	return normalizeTag(unquoted);
}

/** 从 metadataCache.getTags() 的 { tag: count } 建树，父节点聚合子节点。 */
export function buildTagTree(counts: Record<string, number>): TagTreeNode[] {
	interface MutableNode {
		tag: string;
		name: string;
		count: number;
		total: number;
		children: Map<string, MutableNode>;
	}
	const roots = new Map<string, MutableNode>();
	for (const [rawTag, rawCount] of Object.entries(counts)) {
		const tag = normalizeTag(rawTag);
		if (!tag) continue;
		const count = Number(rawCount) || 0;
		const parts = tag.split("/").filter(Boolean);
		let path = "";
		let bucket = roots;
		for (let i = 0; i < parts.length; i++) {
			path = path ? `${path}/${parts[i]}` : parts[i];
			let node = bucket.get(parts[i]);
			if (!node) {
				node = { tag: path, name: parts[i], count: 0, total: 0, children: new Map() };
				bucket.set(parts[i], node);
			}
			if (i === parts.length - 1) node.count += count;
			bucket = node.children;
		}
	}
	const finalize = (nodes: Map<string, MutableNode>): TagTreeNode[] => {
		const list: TagTreeNode[] = [];
		for (const n of nodes.values()) {
			const children = finalize(n.children);
			const total = n.count + children.reduce((sum, child) => sum + child.total, 0);
			list.push({ tag: n.tag, name: n.name, count: n.count, total, children });
		}
		list.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
		return list;
	};
	return finalize(roots);
}

export function filterTagTree(nodes: TagTreeNode[], query: string): TagTreeNode[] {
	const q = String(query ?? "").trim().toLocaleLowerCase();
	if (!q) return nodes;
	const out: TagTreeNode[] = [];
	for (const node of nodes) {
		const children = filterTagTree(node.children, q);
		if (node.tag.toLocaleLowerCase().includes(q) || children.length > 0) {
			out.push({ ...node, children });
		}
	}
	return out;
}

export function flattenTagTree(nodes: TagTreeNode[]): TagTreeNode[] {
	const out: TagTreeNode[] = [];
	for (const node of nodes) {
		out.push(node);
		out.push(...flattenTagTree(node.children));
	}
	return out;
}

function patternToRegExp(pattern: string): RegExp | null {
	const p = pattern.trim().replace(/^#/, "");
	if (!p) return null;
	if (p.length > 2 && p.startsWith("/") && p.endsWith("/")) {
		try {
			return new RegExp(p.slice(1, -1), "i");
		} catch {
			return null;
		}
	}
	if (!p.includes("*")) return null;
	const escaped = p
		.split("*")
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join(".*");
	return new RegExp(`^${escaped}$`, "i");
}

export function matchTagGroup(tag: string, groups: TagGroup[]): TagGroup | null {
	const t = tagKey(tag);
	for (const group of groups ?? []) {
		for (const raw of String(group.pattern ?? "").split(",")) {
			const p = raw.trim();
			if (!p) continue;
			const re = patternToRegExp(p);
			if (re) {
				if (re.test(tag) || re.test(normalizeTag(tag))) return group;
				continue;
			}
			const prefix = tagKey(p);
			if (t === prefix || t.startsWith(`${prefix}/`)) return group;
		}
	}
	return null;
}

export function colorForTag(tag: string, settings: Pick<TagPageSettings, "tagColors" | "tagGroups">): string | null {
	let current = normalizeTag(tag);
	while (current) {
		const exact = settings.tagColors?.[tagKey(current)];
		if (exact) return exact;
		const group = matchTagGroup(current, settings.tagGroups);
		if (group?.color) return group.color;
		const slash = current.lastIndexOf("/");
		if (slash < 0) break;
		current = current.slice(0, slash);
	}
	return null;
}

export interface FrontmatterSplit {
	/** 包含两条 --- 行；没有 frontmatter 时为空串。 */
	raw: string;
	/** frontmatter 之后的正文。 */
	body: string;
}

export function splitFrontmatter(content: string): FrontmatterSplit {
	const lines = String(content ?? "").split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return { raw: "", body: String(content ?? "") };
	for (let i = 1; i < lines.length; i++) {
		if (lines[i].trim() === "---") {
			return {
				raw: lines.slice(0, i + 1).join("\n"),
				body: lines.slice(i + 1).join("\n"),
			};
		}
	}
	return { raw: "", body: String(content ?? "") };
}

function replaceScalarTag(raw: string, oldTag: string, newTag: string, options: RenameTagOptions): string | null {
	const value = raw.trim();
	if (!value) return null;
	const quote = value.startsWith('"') && value.endsWith('"') ? '"' : value.startsWith("'") && value.endsWith("'") ? "'" : "";
	const inner = quote ? value.slice(1, -1) : value;
	const normalized = normalizeTag(inner);
	if (!isSameOrSubTag(normalized, oldTag, options.renameSubtags)) return null;
	const next = reparentTag(normalized, oldTag, newTag, options.renameSubtags);
	if (quote) return `${quote}${next}${quote}`;
	return next;
}

function renameFrontmatter(fmLines: string[], oldTag: string, newTag: string, options: RenameTagOptions): boolean {
	let changed = false;
	const tagKeyRe = /^(\s*)(tags?|aliases?)\s*:\s*(.*)$/i;
	for (let i = 0; i < fmLines.length; i++) {
		const m = fmLines[i].match(tagKeyRe);
		if (!m) continue;
		const indent = m[1] ?? "";
		const key = m[2].toLocaleLowerCase();
		const isAlias = key.startsWith("alias");
		if (isAlias && !options.updateAliases) continue;
		let value = m[3] ?? "";
		// 行内值
		if (value.trim()) {
			if (value.trim().startsWith("[") && value.trim().endsWith("]")) {
				const inner = value.trim().slice(1, -1);
				const parts = inner.split(",");
				let dirty = false;
				const nextParts = parts.map((part) => {
					const replaced = replaceScalarTag(part, oldTag, newTag, options);
					if (replaced === null) return part;
					dirty = true;
					return part.replace(part.trim(), replaced);
				});
				if (dirty) {
					fmLines[i] = `${indent}${m[2]}: [${nextParts.join(",").trim()}]`;
					changed = true;
				}
			} else {
				const replaced = replaceScalarTag(value, oldTag, newTag, options);
				if (replaced !== null) {
					fmLines[i] = `${indent}${m[2]}: ${replaced}`;
					changed = true;
				}
			}
			continue;
		}
		// 块列表
		for (let j = i + 1; j < fmLines.length; j++) {
			const line = fmLines[j];
			const item = line.match(/^(\s*)-\s+(.*)$/);
			if (!item) break;
			const replaced = replaceScalarTag(item[2] ?? "", oldTag, newTag, options);
			if (replaced !== null) {
				fmLines[j] = `${item[1]}- ${replaced}`;
				changed = true;
			}
		}
	}
	return changed;
}

function replaceTagsInPlainText(text: string, oldTag: string, newTag: string, options: RenameTagOptions): string {
	const re = /(^|[\s([{>"'，。；：！？、])#([\p{L}\p{N}_\-/]+)/gu;
	return text.replace(re, (match, prefix: string, raw: string, offset: number) => {
		// `[文字](#foo)` 是链接目标，不是标签。
		if (prefix === "(" && text.slice(Math.max(0, offset - 1), offset) === "]") return match;
		const tag = normalizeTag(raw);
		if (!isSameOrSubTag(tag, oldTag, options.renameSubtags)) return match;
		const next = reparentTag(tag, oldTag, newTag, options.renameSubtags);
		return `${prefix}#${next}`;
	});
}

/** 只替换反引号外的标签，代码片段内的 #foo 不动。 */
function replaceTagsOutsideInlineCode(line: string, oldTag: string, newTag: string, options: RenameTagOptions): string {
	let out = "";
	let i = 0;
	let inCode = false;
	while (i < line.length) {
		if (line[i] === "`") {
			let j = i;
			while (j < line.length && line[j] === "`") j++;
			out += line.slice(i, j);
			inCode = !inCode;
			i = j;
			continue;
		}
		if (inCode) {
			out += line[i];
			i++;
			continue;
		}
		let j = i;
		while (j < line.length && line[j] !== "`") j++;
		out += replaceTagsInPlainText(line.slice(i, j), oldTag, newTag, options);
		i = j;
	}
	return out;
}

function renameBodyTags(body: string, oldTag: string, newTag: string, options: RenameTagOptions): { body: string; changed: boolean } {
	const lines = body.split(/\r?\n/);
	let changed = false;
	let fence: { char: string; len: number } | null = null;
	let inComment = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
		if (fence) {
			if (fenceMatch && fenceMatch[1][0] === fence.char && fenceMatch[1].length >= fence.len) fence = null;
			continue;
		}
		if (fenceMatch) {
			fence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
			continue;
		}
		let work = line;
		if (inComment) {
			const end = work.indexOf("-->");
			if (end < 0) continue;
			work = work.slice(end + 3);
			inComment = false;
		}
		// 注释和标签同处一行时，宁可整行不动，也不要把注释标记拆掉。
		if (work.includes("<!--")) {
			inComment = !work.includes("-->");
			continue;
		}
		const next = replaceTagsOutsideInlineCode(work, oldTag, newTag, options);
		if (next !== line) {
			lines[i] = next;
			changed = true;
		}
	}
	return { body: lines.join("\n"), changed };
}

export function renameTagsInMarkdown(
	content: string,
	oldTag: string,
	newTag: string,
	options: RenameTagOptions = DEFAULT_RENAME_OPTIONS,
): { content: string; changed: boolean } {
	const oldNorm = normalizeTag(oldTag);
	const newNorm = normalizeTag(newTag);
	if (!oldNorm || !newNorm || tagKey(oldNorm) === tagKey(newNorm)) return { content, changed: false };
	const { raw, body } = splitFrontmatter(content);
	let changed = false;
	let nextRaw = raw;
	if (raw) {
		const lines = raw.split(/\r?\n/);
		if (renameFrontmatter(lines, oldNorm, newNorm, options)) {
			nextRaw = lines.join("\n");
			changed = true;
		}
	}
	const nextBody = renameBodyTags(body, oldNorm, newNorm, options);
	if (nextBody.changed) changed = true;
	if (!changed) return { content, changed: false };
	const separator = nextRaw ? "\n" : "";
	return { content: `${nextRaw}${separator}${nextBody.body}`, changed: true };
}

/** 标签页索引：把 frontmatter 的 aliases/tag-page-tag 和文件 basename 都算进去。 */
export function tagAliasesFromFrontmatter(frontmatter: Record<string, unknown> | undefined): string[] {
	if (!frontmatter) return [];
	const out: string[] = [];
	const add = (value: unknown): void => {
		if (typeof value === "string") {
			const tag = normalizeTag(value);
			if (tag) out.push(tag);
		} else if (Array.isArray(value)) {
			for (const item of value) add(item);
		}
	};
	add(frontmatter["tag-page-tag"]);
	add(frontmatter["aliases"]);
	add(frontmatter["alias"]);
	return [...new Set(out)];
}
