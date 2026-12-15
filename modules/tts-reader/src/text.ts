/**
 * 朗读文本处理：把 Markdown 变成适合 TTS 的纯文本，并按段落/句子切分。
 *
 * 这些函数不依赖 Obsidian，方便单测。文本清洗规则参考了 Text to Speech、
 * Edge TTS、Voice Notes 等插件的使用习惯，但实现是独立编写的。
 */

export interface PrepareOptions {
	includeCode: boolean;
	includeTables: boolean;
	includeLinks: boolean;
	includeFrontmatter: boolean;
	includeComments: boolean;
}

export const DEFAULT_PREPARE_OPTIONS: PrepareOptions = {
	includeCode: false,
	includeTables: false,
	includeLinks: true,
	includeFrontmatter: false,
	includeComments: false,
};

export function stripFrontmatter(text: string): string {
	const normalized = text.replace(/\r\n?/g, "\n");
	if (!normalized.startsWith("---\n")) return normalized;
	const end = normalized.indexOf("\n---", 4);
	if (end < 0) return normalized;
	const after = normalized.indexOf("\n", end + 4);
	return after < 0 ? "" : normalized.slice(after + 1);
}

function removeFencedCode(text: string): string {
	return text.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, "");
}

function removeTables(text: string): string {
	const lines = text.split("\n");
	const kept: string[] = [];
	let inTable = false;
	for (const line of lines) {
		const isTableLine = /^\s*\|.*\|\s*$/.test(line);
		const isSeparator = /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes("-");
		if (isTableLine || isSeparator) {
			inTable = true;
			continue;
		}
		if (inTable && line.trim() === "") {
			inTable = false;
			continue;
		}
		inTable = false;
		kept.push(line);
	}
	return kept.join("\n");
}

function formatTablesAsText(text: string): string {
	return text
		.split("\n")
		.map((line) => {
			if (!/^\s*\|.*\|\s*$/.test(line)) return line;
			if (/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes("-")) return "";
			return line
				.replace(/^\s*\|/, "")
				.replace(/\|\s*$/, "")
				.split("|")
				.map((cell) => cell.trim())
				.filter(Boolean)
				.join("，");
		})
		.join("\n");
}

function wikiLinkLabel(inner: string): string {
	const withoutBlock = inner.split("#")[0] ?? inner;
	const pipe = withoutBlock.indexOf("|");
	if (pipe >= 0) return withoutBlock.slice(pipe + 1).trim();
	const target = withoutBlock.trim();
	const slash = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"));
	return (slash >= 0 ? target.slice(slash + 1) : target).replace(/\.md$/i, "");
}

/**
 * 把 Markdown 转成朗读文本。
 */
export function prepareSpeechText(raw: string, options: Partial<PrepareOptions> = {}): string {
	const opts = { ...DEFAULT_PREPARE_OPTIONS, ...options };
	let text = raw.replace(/\r\n?/g, "\n");

	if (!opts.includeFrontmatter) {
		text = stripFrontmatter(text);
	} else if (text.startsWith("---\n")) {
		const end = text.indexOf("\n---", 4);
		if (end > 0) {
			const after = text.indexOf("\n", end + 4);
			const front = text.slice(4, end).replace(/^\s*[A-Za-z0-9_-]+\s*:\s*/gm, "");
			text = `${front}\n${after < 0 ? "" : text.slice(after + 1)}`;
		}
	}

	if (!opts.includeComments) {
		text = text.replace(/%%[\s\S]*?%%/g, "");
		text = text.replace(/<!--[\s\S]*?-->/g, "");
	}

	if (!opts.includeCode) {
		text = removeFencedCode(text);
	}

	// 图片、PDF、音频等嵌入只保留可读的别名，避免把文件名念出来。
	text = text.replace(/!\[\[([^\]]+)]]/g, (_m, inner: string) => {
		const target = inner.split("|")[0]?.split("#")[0]?.trim() ?? "";
		return /\.(?:png|jpe?g|gif|webp|svg|bmp|pdf|mp3|wav|m4a|ogg|mp4|mov|webm)$/i.test(target)
			? ""
			: wikiLinkLabel(inner);
	});
	text = text.replace(/!\[[^\]]*]\([^)]*\)/g, "");

	text = text.replace(/\[\[([^\]]+)]]/g, (_m, inner: string) => wikiLinkLabel(inner));

	if (opts.includeLinks) {
		text = text.replace(/\[([^\]]+)]\(([^)]+)\)/g, "$1");
	} else {
		text = text.replace(/\[([^\]]+)]\(([^)]+)\)/g, "");
	}
	// 裸 URL 朗读体验很差，始终去掉；链接文字仍会保留。
	text = text.replace(/https?:\/\/[^\s<>()]+/gi, "");

	text = text.replace(/^\[\^[^\]]+]:.*(?:\n[ \t].*)*/gm, "");
	text = text.replace(/\[\^[^\]]+]/g, "");
	text = text.replace(/\^\[[^\]]*]/g, "");

	if (!opts.includeTables) {
		text = removeTables(text);
	} else {
		text = formatTablesAsText(text);
	}

	// 标题、引用、列表符号、任务框。
	text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
	text = text.replace(/^\s{0,3}>\s?/gm, "");
	text = text.replace(/^\s{0,3}[-*+]\s+(?:\[[ xX]\]\s*)?/gm, "");
	text = text.replace(/^\s{0,3}\d+[.)]\s+/gm, "");
	text = text.replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, "");

	// 行内标记与块引用 ID。
	text = text.replace(/`{1,3}([^`\n]+)`{1,3}/g, "$1");
	text = text.replace(/(\*\*|__|~~|==)(.*?)\1/g, "$2");
	text = text.replace(/(^|[\s(])([*_])([^*_\n]+)\2(?=$|[\s).,，。！？])/g, "$1$3");
	text = text.replace(/(^|\s)\^[A-Za-z0-9-]+\s*$/gm, "$1");
	text = text.replace(/<[^>\n]+>/g, "");

	text = text
		.split("\n")
		.map((line) => line.replace(/[ \t]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	return text;
}

/**
 * 按段落和句子切分。每段不超过 maxLen，尽量在标点处断开。
 */
export function splitSegments(text: string, maxLen = 420): string[] {
	const limit = Math.max(80, Math.min(2000, Math.round(maxLen)));
	const paragraphs = text.split(/\n{2,}/);
	const segments: string[] = [];

	const push = (value: string): void => {
		const trimmed = value.trim();
		if (trimmed) segments.push(trimmed);
	};

	for (const paragraph of paragraphs) {
		const clean = paragraph.trim();
		if (!clean) continue;
		if (clean.length <= limit) {
			push(clean);
			continue;
		}

		const sentences = clean.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) ?? [clean];
		let buffer = "";
		for (const sentence of sentences) {
			const part = sentence.trim();
			if (!part) continue;
			if (part.length > limit) {
				if (buffer) {
					push(buffer);
					buffer = "";
				}
				for (let i = 0; i < part.length; i += limit) push(part.slice(i, i + limit));
				continue;
			}
			if (buffer && buffer.length + part.length > limit) {
				push(buffer);
				buffer = part;
			} else {
				buffer += part;
			}
		}
		if (buffer) push(buffer);
	}

	return segments;
}

/**
 * 清理大模型摘要里常见的“以下是摘要”“好的”等前缀和 Markdown 符号。
 */
export function cleanSummary(input: string): string {
	let text = input.trim();
	if (!text) return "";

	text = text.replace(/^```[a-zA-Z]*\s*/m, "").replace(/```\s*$/m, "").trim();

	const prefixes = [
		/^好的[，,。！!\s]*/,
		/^(以下是|下面是|这是)(本?篇?笔记的?)?(摘要|概括|总结|内容摘要)[：:，,\s]*/,
		/^(摘要|概括|总结|内容摘要)[：:，,\s]*/,
		/^(根据|基于)(原文|笔记|内容)[，,：:\s]*/,
		/^我先[^。！？\n]*[。！？\n]*/,
		/^我需要[^。！？\n]*[。！？\n]*/,
		/^让我[^。！？\n]*[。！？\n]*/,
	];
	let changed = true;
	while (changed) {
		changed = false;
		for (const pattern of prefixes) {
			const next = text.replace(pattern, "").trim();
			if (next !== text) {
				text = next;
				changed = true;
				break;
			}
		}
	}

	text = text
		.replace(/^#{1,6}\s*/gm, "")
		.replace(/^\s*[-*+•]\s+/gm, "")
		.replace(/^\s*\d+[.)]\s+/gm, "")
		.replace(/\*\*|__|~~|==/g, "")
		.replace(/`{1,3}([^`\n]+)`{1,3}/g, "$1")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	const quotePairs: Array<[string, string]> = [
		['"', '"'],
		["“", "”"],
		["「", "」"],
	];
	for (const [open, close] of quotePairs) {
		if (text.startsWith(open) && text.endsWith(close) && text.length > open.length + close.length) {
			text = text.slice(open.length, -close.length).trim();
		}
	}

	return text;
}

export function sanitizeFileName(name: string): string {
	const cleaned = name.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
	return cleaned.slice(0, 80) || "朗读音频";
}

export function formatClock(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
	const total = Math.floor(seconds);
	const minutes = Math.floor(total / 60);
	const rest = total % 60;
	return `${minutes}:${String(rest).padStart(2, "0")}`;
}