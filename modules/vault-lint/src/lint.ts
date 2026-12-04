/**
 * 库巡检的纯规则层（2026-12-04）。
 *
 * 不碰 Obsidian API：输入是一组「笔记文本 + 文件清单」，输出是问题列表。
 * 这样规则能在 vitest 里直接被喂数据，不用起 Obsidian 实例。
 *
 * 规则一次只报一件事，路径统一用库内相对路径：
 *   - broken-link：指向不存在笔记的 [[链接]]
 *   - duplicate-name：多个文件同 basename（[[名字]] 会解析到哪个不确定）
 *   - empty-note：只有空白/frontmatter、没有正文
 *   - stale-note：超过 N 天没改
 *   - missing-frontmatter：缺必需字段
 *   - tag-variant：同一标签存在大小写变体（#AI / #ai）
 *   - orphan-attachment：没有任何笔记引用的附件
 */

export interface NoteInfo {
	/** 库内相对路径 */
	path: string;
	/** 含扩展名的文件名 */
	name: string;
	/** 不含扩展名 */
	basename: string;
	content: string;
	/** 最后修改时间 epoch ms */
	mtime: number;
}

export interface FileInfo {
	path: string;
	name: string;
	basename: string;
	extension: string;
}

export type LintRule =
	| "broken-link"
	| "duplicate-name"
	| "empty-note"
	| "stale-note"
	| "missing-frontmatter"
	| "tag-variant"
	| "orphan-attachment";

export interface LintIssue {
	rule: LintRule;
	/** 出问题的文件 */
	path: string;
	/** 一句话说明（面板直接显示） */
	detail: string;
	/** 相关目标（断链目标、重名的其它路径、标签变体…） */
	related?: string[];
}

export interface LintOptions {
	/** 超过多少天没改算陈旧 */
	staleDays: number;
	/** frontmatter 必须包含的键 */
	requiredKeys: string[];
	/** 判定空笔记时允许的最小正文字符数 */
	emptyThreshold: number;
}

export const DEFAULT_LINT_OPTIONS: LintOptions = {
	staleDays: 180,
	requiredKeys: [],
	emptyThreshold: 12,
};

// ---------------------------------------------------------------- 解析

export interface ParsedLink {
	/** 链接目标（去掉 # / | 之后的部分） */
	target: string;
	/** 是否是嵌入 ![[...]] */
	embed: boolean;
}

const WIKI_LINK = /!?\[\[([^\]]+)\]\]/g;
const MD_LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** 抽 [[wiki]] 与 [md](path) 两类内部链接；外链、块引用与纯锚点跳过。 */
export function extractLinks(content: string): ParsedLink[] {
	const out: ParsedLink[] = [];
	for (const m of content.matchAll(WIKI_LINK)) {
		const raw = m[1];
		const embed = m[0].startsWith("!");
		let target = raw.split("|")[0].trim();
		// [[#^block]] / [[#标题]]：只指向本文，不算跨文件链接
		if (target.startsWith("#")) continue;
		target = target.split("#")[0].trim();
		if (!target) continue;
		out.push({ target, embed });
	}
	for (const m of content.matchAll(MD_LINK)) {
		const href = m[1].trim();
		if (/^(https?:|mailto:|tel:|data:|#)/i.test(href)) continue;
		// 去掉 ./ 与 URL 编码，只留路径
		const target = href.replace(/^\.\//, "").replace(/^\.\.\//, "");
		if (!target) continue;
		out.push({ target, embed: m[0].startsWith("!") });
	}
	return out;
}

/** 解析 frontmatter 顶层键（只做 `key: value` 的浅解析，够用且不引依赖）。 */
export function parseFrontmatterKeys(content: string): string[] {
	const trimmed = content.replace(/^\uFEFF/, "");
	if (!trimmed.startsWith("---")) return [];
	const end = trimmed.indexOf("\n---", 3);
	if (end < 0) return [];
	const block = trimmed.slice(3, end);
	const keys: string[] = [];
	for (const line of block.split("\n")) {
		const m = /^([A-Za-z0-9_\-$]+)\s*:/.exec(line);
		if (m) keys.push(m[1]);
	}
	return keys;
}

/** 去掉 frontmatter 与空白之后剩下的正文长度。 */
export function bodyLength(content: string): number {
	const trimmed = content.replace(/^\uFEFF/, "");
	let body = trimmed;
	if (trimmed.startsWith("---")) {
		const end = trimmed.indexOf("\n---", 3);
		if (end >= 0) body = trimmed.slice(end + 4);
	}
	return body.replace(/\s+/g, "").length;
}

// ---------------------------------------------------------------- 规则

/** 库内所有可被 [[...]] 解析到的名字：basename 与相对路径（含/不含扩展名）。 */
export function buildNameIndex(files: FileInfo[]): Set<string> {
	const index = new Set<string>();
	for (const f of files) {
		index.add(f.basename.toLowerCase());
		index.add(f.name.toLowerCase());
		index.add(f.path.toLowerCase());
		index.add(f.path.slice(0, f.path.length - f.extension.length - 1).toLowerCase());
	}
	return index;
}

export function findBrokenLinks(notes: NoteInfo[], files: FileInfo[]): LintIssue[] {
	const index = buildNameIndex(files);
	const issues: LintIssue[] = [];
	for (const note of notes) {
		const seen = new Set<string>();
		for (const link of extractLinks(note.content)) {
			const key = link.target.toLowerCase();
			if (index.has(key)) continue;
			// 带扩展名的图片/PDF 也走同一索引；仍找不到才算断链
			if (seen.has(key)) continue;
			seen.add(key);
			issues.push({
				rule: "broken-link",
				path: note.path,
				detail: `指向不存在的 ${link.embed ? "嵌入" : "链接"}：${link.target}`,
				related: [link.target],
			});
		}
	}
	return issues;
}

export function findDuplicateBasenames(notes: NoteInfo[]): LintIssue[] {
	const byBase = new Map<string, NoteInfo[]>();
	for (const n of notes) {
		const key = n.basename.toLowerCase();
		const list = byBase.get(key) ?? [];
		list.push(n);
		byBase.set(key, list);
	}
	const issues: LintIssue[] = [];
	for (const [base, list] of byBase) {
		if (list.length < 2) continue;
		for (const n of list) {
			issues.push({
				rule: "duplicate-name",
				path: n.path,
				detail: `「${base}」有 ${list.length} 个同名笔记，[[${n.basename}]] 的指向不确定`,
				related: list.filter((x) => x !== n).map((x) => x.path),
			});
		}
	}
	return issues;
}

export function findEmptyNotes(notes: NoteInfo[], threshold: number): LintIssue[] {
	const issues: LintIssue[] = [];
	for (const n of notes) {
		if (bodyLength(n.content) <= threshold) {
			issues.push({ rule: "empty-note", path: n.path, detail: "正文为空（只有标题/frontmatter/空白）" });
		}
	}
	return issues;
}

export function findStaleNotes(notes: NoteInfo[], now: number, days: number): LintIssue[] {
	const cutoff = now - days * 24 * 60 * 60 * 1000;
	const issues: LintIssue[] = [];
	for (const n of notes) {
		if (n.mtime > 0 && n.mtime < cutoff) {
			const age = Math.floor((now - n.mtime) / (24 * 60 * 60 * 1000));
			issues.push({ rule: "stale-note", path: n.path, detail: `${age} 天没有修改` });
		}
	}
	return issues;
}

export function findMissingFrontmatter(notes: NoteInfo[], keys: string[]): LintIssue[] {
	if (!keys.length) return [];
	const issues: LintIssue[] = [];
	for (const n of notes) {
		const present = new Set(parseFrontmatterKeys(n.content));
		const missing = keys.filter((k) => !present.has(k));
		if (missing.length) {
			issues.push({
				rule: "missing-frontmatter",
				path: n.path,
				detail: `缺少字段：${missing.join(" / ")}`,
				related: missing,
			});
		}
	}
	return issues;
}

/** 行内 #tag 与 frontmatter tags 都算；大小写不同视为同一标签的两个变体。 */
export function collectTags(note: NoteInfo): string[] {
	const tags: string[] = [];
	const fm = note.content.replace(/^\uFEFF/, "");
	if (fm.startsWith("---")) {
		const end = fm.indexOf("\n---", 3);
		if (end > 0) {
			const block = fm.slice(3, end);
			const inline = /tags\s*:\s*\[([^\]]*)\]/.exec(block);
			if (inline) {
				for (const part of inline[1].split(",")) {
					const t = part.trim().replace(/^["']|["']$/g, "");
					if (t) tags.push(t);
				}
			} else {
				const list = /tags\s*:\s*\n((?:\s*-\s*.+\n?)+)/.exec(block);
				if (list) {
					for (const line of list[1].split("\n")) {
						const t = line.replace(/^\s*-\s*/, "").trim().replace(/^["']|["']$/g, "");
						if (t) tags.push(t);
					}
				}
			}
		}
	}
	for (const m of note.content.matchAll(/(^|\s)#([\p{L}\p{N}_/-]{2,})/gu)) {
		tags.push(m[2]);
	}
	return tags;
}

export function findTagVariants(notes: NoteInfo[]): LintIssue[] {
	const spellings = new Map<string, Set<string>>();
	const where = new Map<string, string[]>();
	for (const n of notes) {
		for (const tag of collectTags(n)) {
			const key = tag.toLowerCase();
			const set = spellings.get(key) ?? new Set<string>();
			set.add(tag);
			spellings.set(key, set);
			const files = where.get(key) ?? [];
			if (!files.includes(n.path)) files.push(n.path);
			where.set(key, files);
		}
	}
	const issues: LintIssue[] = [];
	for (const [key, set] of spellings) {
		if (set.size < 2) continue;
		const variants = [...set];
		for (const file of where.get(key) ?? []) {
			issues.push({
				rule: "tag-variant",
				path: file,
				detail: `标签写法不一致：${variants.join(" / ")}`,
				related: variants,
			});
		}
	}
	return issues;
}

/** 附件（非 md 文件）没有被任何笔记链接/嵌入即视为孤立。 */
export function findOrphanAttachments(
	notes: NoteInfo[],
	attachments: FileInfo[],
): LintIssue[] {
	const referenced = new Set<string>();
	for (const n of notes) {
		for (const link of extractLinks(n.content)) {
			const target = link.target.toLowerCase();
			referenced.add(target);
			referenced.add(target.split("/").pop() ?? target);
		}
	}
	const issues: LintIssue[] = [];
	for (const a of attachments) {
		const byName = a.name.toLowerCase();
		const byBase = a.basename.toLowerCase();
		const byPath = a.path.toLowerCase();
		if (referenced.has(byName) || referenced.has(byBase) || referenced.has(byPath)) continue;
		issues.push({
			rule: "orphan-attachment",
			path: a.path,
			detail: `没有任何笔记引用这个 ${a.extension || "文件"}`,
		});
	}
	return issues;
}

// ---------------------------------------------------------------- 汇总

export interface LintResult {
	issues: LintIssue[];
	/** 各规则条数（含 0），面板按固定顺序展示 */
	counts: Record<LintRule, number>;
	scannedNotes: number;
	scannedAttachments: number;
}

export const RULE_LABELS: Record<LintRule, string> = {
	"broken-link": "断链",
	"duplicate-name": "重名笔记",
	"empty-note": "空笔记",
	"stale-note": "陈旧笔记",
	"missing-frontmatter": "缺字段",
	"tag-variant": "标签写法不一致",
	"orphan-attachment": "孤立附件",
};

export const RULE_ORDER: LintRule[] = [
	"broken-link",
	"duplicate-name",
	"empty-note",
	"stale-note",
	"missing-frontmatter",
	"tag-variant",
	"orphan-attachment",
];

export function runLint(
	notes: NoteInfo[],
	attachments: FileInfo[],
	options: LintOptions,
	now = Date.now(),
): LintResult {
	const counts = Object.fromEntries(RULE_ORDER.map((r) => [r, 0])) as Record<LintRule, number>;
	const issues: LintIssue[] = [];
	const push = (list: LintIssue[]) => {
		for (const i of list) {
			counts[i.rule]++;
			issues.push(i);
		}
	};
	// 断链与孤立附件都要全文件索引，重名只看笔记
	const allFiles: FileInfo[] = [
		...notes.map((n) => ({
			path: n.path,
			name: n.name,
			basename: n.basename,
			extension: n.name.includes(".") ? n.name.split(".").pop() ?? "" : "",
		})),
		...attachments,
	];
	push(findBrokenLinks(notes, allFiles));
	push(findDuplicateBasenames(notes));
	push(findEmptyNotes(notes, options.emptyThreshold));
	push(findStaleNotes(notes, now, options.staleDays));
	push(findMissingFrontmatter(notes, options.requiredKeys));
	push(findTagVariants(notes));
	push(findOrphanAttachments(notes, attachments));
	return { issues, counts, scannedNotes: notes.length, scannedAttachments: attachments.length };
}
