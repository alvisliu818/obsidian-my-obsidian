/**
 * 笔记里「可以链接的块」清单：标题 / 列表项 / 引用 / 段落。
 *
 * 只做 Markdown 文本解析，不碰 Obsidian API，方便单测。每个块都有稳定 id：
 * - 行尾写了 Obsidian 块 id（`^blk-1`）就用它；
 * - 没写的按「行号 + 内容」算一个 `t-xxxxxxxx`，重新排版前都能对上。
 */
export interface PageBlock {
	/** 稳定 id：`^id` 去掉尖号，或 `t-<hash8>`。 */
	id: string;
	/** 中文类型，直接显示：标题2 / 列表 / 引用 / 段落。 */
	kind: string;
	/** 原文行号（1 起），面板里用来提示位置。 */
	line: number;
	/** 块正文（已去掉 `#` / `-` / `^id` 等标记）。 */
	text: string;
}

const HASH_MASK = 0xffffffff;

function hash32(text: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < text.length; index += 1) {
		hash ^= text.charCodeAt(index);
		hash = (hash * 0x01000193) & HASH_MASK;
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

const BLOCK_ID_TAIL = /\s\^([A-Za-z0-9_-]+)\s*$/;

function stripBlockId(raw: string): { text: string; id: string } {
	const match = BLOCK_ID_TAIL.exec(raw);
	if (!match) return { text: raw.trim(), id: "" };
	return { text: raw.slice(0, match.index).trim(), id: match[1] };
}

export function collectPageBlocks(markdown: string): PageBlock[] {
	const lines = String(markdown ?? "").replace(/\r\n/g, "\n").split("\n");
	let start = 0;
	// 跳过 YAML frontmatter：它不是一个可链接的块。
	if (lines[0]?.trim() === "---") {
		for (let index = 1; index < lines.length; index += 1) {
			if (lines[index].trim() === "---") {
				start = index + 1;
				break;
			}
		}
	}
	const blocks: PageBlock[] = [];
	let fence = "";
	let paragraphOpen = false;
	for (let index = start; index < lines.length; index += 1) {
		const raw = lines[index];
		const trimmed = raw.trim();
		if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
			const marker = trimmed.slice(0, 3);
			if (!fence) fence = marker;
			else if (fence === marker) fence = "";
			paragraphOpen = false;
			continue;
		}
		if (fence) continue;
		if (!trimmed) {
			paragraphOpen = false;
			continue;
		}
		const line = index + 1;
		const push = (kind: string, text: string, id?: string): void => {
			const cleaned = stripBlockId(text);
			const body = cleaned.text;
			if (!body) return;
			blocks.push({
				id: id || cleaned.id || `t-${hash32(`${line}:${body}`)}`,
				kind,
				line,
				text: body,
			});
		};

		const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
		if (heading) {
			push(`标题${heading[1].length}`, heading[2]);
			paragraphOpen = false;
			continue;
		}
		const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(trimmed);
		if (item) {
			push("列表", item[1]);
			paragraphOpen = false;
			continue;
		}
		const quote = /^>\s?(.*)$/.exec(trimmed);
		if (quote) {
			push("引用", quote[1]);
			paragraphOpen = false;
			continue;
		}
		// 段落：只收第一行，后面同段落/缩进续行不重复成新块。
		if (!paragraphOpen) {
			push("段落", trimmed);
			paragraphOpen = true;
		}
	}
	return blocks;
}

/** 选择器里显示的短标签，避免超长段落撑爆列表。 */
export function blockPreview(text: string, max = 90): string {
	const flat = String(text ?? "").replace(/\s+/g, " ").trim();
	return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}