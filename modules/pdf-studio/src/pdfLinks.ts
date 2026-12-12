/**
 * PDF 链接语法（2026-12-13 自建 PDF Studio）。
 *
 * 兼容 PDF++ 在笔记里写下的深链：
 *   [[paper.pdf#page=3&selection=12.3,45.6,78.9,50.2&color=yellow|引文]]
 * 也兼容普通 Markdown 链接与 ![[paper.pdf#page=3]] 嵌入。
 *
 * 选区坐标统一为「页面左上角为原点、0..100 的百分比」，与 PDF++ 的
 * selection 参数一致；渲染层会同时接受 0..1 的小数，避免旧链接失效。
 * 这里只做纯字符串解析，不依赖 Obsidian，方便单测。
 */

export type PdfLinkFormat = "wiki" | "markdown";

export interface PdfSelectionRect {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}

export interface ParsedPdfSubpath {
	page: number | null;
	selection: PdfSelectionRect[];
	selectionRaw: string | null;
	color: string | null;
	annot: string | null;
}

export interface PdfLinkOccurrence extends ParsedPdfSubpath {
	raw: string;
	format: PdfLinkFormat;
	embed: boolean;
	target: string;
	subpath: string;
	alias: string | null;
	start: number;
	end: number;
	line: number;
	column: number;
}

export interface BuildPdfLinkOptions {
	target: string;
	page?: number | null;
	selection?: PdfSelectionRect[] | null;
	color?: string | null;
	annot?: string | null;
	alias?: string | null;
	format?: PdfLinkFormat;
}

const WIKI_PDF_LINK = /(!)?\[\[([^\]\n|#]+?\.pdf)(?:#([^\]\n|]*))?(?:\|([^\]\n]*))?\]\]/gi;
const MARKDOWN_PDF_LINK = /(!)?\[([^\]\n]*)\]\(([^)\n]+?\.pdf)(?:#([^)\n]*))?\)/gi;

const GENERIC_ALIASES = new Set([
	"pdf",
	"PDF",
	"链接",
	"link",
	"打开",
	"open",
	"打开 pdf",
	"open pdf",
]);

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function round(value: number, digits = 2): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value.replace(/\+/g, " "));
	} catch {
		return value;
	}
}

function cleanTarget(raw: string, keepRelative = false): string {
	let target = raw.trim();
	if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
	target = safeDecode(target);
	target = target.replace(/^file:\/\//i, "");
	target = target.replace(/\\/g, "/");
	target = target.replace(/^\/+/, "");
	if (!keepRelative) {
		while (target.startsWith("./")) target = target.slice(2);
	}
	return target;
}

/** 把 alias 里不适合放进 wikilink 的字符压平。 */
export function cleanPdfAlias(value: string | null | undefined, maxLength = 180): string {
	if (!value) return "";
	const cleaned = value
		.replace(/\r?\n/g, " ")
		.replace(/\|/g, "｜")
		.replace(/\[\[|\]\]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

export function isGenericPdfAlias(alias: string | null | undefined): boolean {
	const value = (alias ?? "").trim();
	if (!value) return true;
	if (GENERIC_ALIASES.has(value)) return true;
	return /^(第\s*)?\d+\s*页$/.test(value);
}

/**
 * 解析 #page=3&selection=...&color=yellow&annot=...。
 * 同时兼容 `;` 分隔和 URL 编码后的逗号。
 */
export function parsePdfSubpath(subpath: string | null | undefined): ParsedPdfSubpath {
	const result: ParsedPdfSubpath = {
		page: null,
		selection: [],
		selectionRaw: null,
		color: null,
		annot: null,
	};
	if (!subpath) return result;

	const raw = subpath.replace(/^#/, "");
	// `;` 只用在 selection 内部分隔多行矩形，不能再当参数分隔符。
	const parts = raw.split("&");
	for (const part of parts) {
		const eq = part.indexOf("=");
		if (eq <= 0) continue;
		const key = safeDecode(part.slice(0, eq)).trim().toLowerCase();
		const value = safeDecode(part.slice(eq + 1)).trim();
		if (!value) continue;

		if (key === "page" || key === "p") {
			const match = value.match(/\d+/);
			if (match) result.page = Math.max(1, Number(match[0]));
		} else if (key === "selection" || key === "rect" || key === "highlight") {
			result.selectionRaw = value;
			result.selection = parseSelectionRects(value);
		} else if (key === "color" || key === "colour") {
			result.color = value;
		} else if (key === "annot" || key === "annotation") {
			result.annot = value;
		}
	}
	return result;
}

/** 支持 `x1,y1,x2,y2` 与多行 `...;...;...`。整组都 <=1 时按 0..1 小数处理，否则按 0..100 百分比处理。 */
export function parseSelectionRects(value: string): PdfSelectionRect[] {
	const rects: PdfSelectionRect[] = [];
	for (const token of value.split(/[;|]/)) {
		const numbers = token
			.split(",")
			.map((part) => Number.parseFloat(part.replace(/%/g, "").trim()))
			.filter((number) => Number.isFinite(number));
		if (numbers.length < 4) continue;
		const source = numbers.slice(0, 4);
		const isFraction = source.every((number) => number >= 0 && number <= 1);
		const normalized = source.map((number) => {
			const scaled = isFraction ? number * 100 : number;
			return clamp(scaled, 0, 100);
		});
		const [a, b, c, d] = normalized;
		rects.push({
			x1: round(Math.min(a, c)),
			y1: round(Math.min(b, d)),
			x2: round(Math.max(a, c)),
			y2: round(Math.max(b, d)),
		});
	}
	return rects;
}

function locateLine(lineStarts: number[], index: number): { line: number; column: number } {
	let low = 0;
	let high = lineStarts.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		const start = lineStarts[mid] ?? 0;
		const next = lineStarts[mid + 1] ?? Number.POSITIVE_INFINITY;
		if (index < start) high = mid - 1;
		else if (index >= next) low = mid + 1;
		else return { line: mid + 1, column: index - start + 1 };
	}
	return { line: 1, column: index + 1 };
}

function pushOccurrence(
	out: PdfLinkOccurrence[],
	lineStarts: number[],
	match: RegExpExecArray,
	format: PdfLinkFormat,
	target: string,
	subpath: string,
	alias: string | null,
): void {
	const start = match.index;
	const raw = match[0] ?? "";
	if (!raw) return;
	const parsed = parsePdfSubpath(subpath);
	const location = locateLine(lineStarts, start);
	out.push({
		raw,
		format,
		embed: Boolean(match[1]),
		target: cleanTarget(target),
		subpath: subpath.replace(/^#/, ""),
		alias: alias ? alias.trim() : null,
		start,
		end: start + raw.length,
		line: location.line,
		column: location.column,
		...parsed,
	});
}

/** 解析一段 Markdown 中所有指向 PDF 的链接（按出现顺序）。 */
export function parsePdfLinks(text: string): PdfLinkOccurrence[] {
	if (!text || !/\.pdf/i.test(text)) return [];
	const lineStarts = [0];
	for (let i = 0; i < text.length; i += 1) {
		if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
	}
	const out: PdfLinkOccurrence[] = [];

	WIKI_PDF_LINK.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = WIKI_PDF_LINK.exec(text))) {
		pushOccurrence(out, lineStarts, match, "wiki", match[2] ?? "", match[3] ?? "", match[4] ?? null);
	}

	MARKDOWN_PDF_LINK.lastIndex = 0;
	while ((match = MARKDOWN_PDF_LINK.exec(text))) {
		pushOccurrence(out, lineStarts, match, "markdown", match[3] ?? "", match[4] ?? "", match[2] ?? null);
	}

	return out.sort((a, b) => a.start - b.start);
}

/** 构建 PDF++ 兼容链接。 */
export function buildPdfLink(options: BuildPdfLinkOptions): string {
	const target = cleanTarget(options.target);
	const params: string[] = [];
	if (options.page && options.page > 0) params.push(`page=${Math.round(options.page)}`);
	if (options.selection && options.selection.length > 0) {
		params.push(`selection=${options.selection.map((rect) => formatSelectionRect(rect)).join(";")}`);
	}
	if (options.color) params.push(`color=${encodeURIComponent(options.color)}`);
	if (options.annot) params.push(`annot=${encodeURIComponent(options.annot)}`);

	const hash = params.length > 0 ? `#${params.join("&")}` : "";
	const alias = cleanPdfAlias(options.alias);
	if (options.format === "markdown") {
		const href = `${encodeURI(target)}${hash}`;
		return `[${alias || target}](${href})`;
	}
	return `[[${target}${hash}${alias ? `|${alias}` : ""}]]`;
}

export function formatSelectionRect(rect: PdfSelectionRect): string {
	return [rect.x1, rect.y1, rect.x2, rect.y2].map((value) => round(value, 2)).join(",");
}

/** 由 PDF 页面 DOM 里的逐行屏幕矩形生成百分比矩形。 */
export function selectionRectsFromLines(
	lines: Array<{ left: number; top: number; right: number; bottom: number }>,
	width: number,
	height: number,
	maxRects = 6,
): PdfSelectionRect[] {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [];
	const rects = lines
		.filter((line) => Number.isFinite(line.left) && Number.isFinite(line.top))
		.map((line) => {
			const x1 = clamp((line.left / width) * 100, 0, 100);
			const y1 = clamp((line.top / height) * 100, 0, 100);
			const x2 = clamp((line.right / width) * 100, 0, 100);
			const y2 = clamp((line.bottom / height) * 100, 0, 100);
			return {
				x1: round(Math.min(x1, x2)),
				y1: round(Math.min(y1, y2)),
				x2: round(Math.max(x1, x2)),
				y2: round(Math.max(y1, y2)),
			};
		})
		.filter((rect) => rect.x2 > rect.x1 && rect.y2 > rect.y1);
	if (rects.length === 0) return [];
	if (rects.length <= maxRects) return rects;
	const minX = Math.min(...rects.map((rect) => rect.x1));
	const minY = Math.min(...rects.map((rect) => rect.y1));
	const maxX = Math.max(...rects.map((rect) => rect.x2));
	const maxY = Math.max(...rects.map((rect) => rect.y2));
	return [{ x1: round(minX), y1: round(minY), x2: round(maxX), y2: round(maxY) }];
}

/** 把 [[../pdfs/a.pdf]] 解析成相对 Vault 根的路径（只处理 .. 和 .）。 */
export function resolvePdfTarget(sourcePath: string, target: string): string {
	const cleaned = cleanTarget(target, true);
	if (!cleaned.includes("/") || cleaned.startsWith("http://") || cleaned.startsWith("https://")) return cleaned;
	if (!cleaned.startsWith(".") && !cleaned.includes("/../")) return cleaned;

	const base = sourcePath.split("/");
	base.pop();
	const segments = cleaned.split("/");
	for (const segment of segments) {
		if (!segment || segment === ".") continue;
		if (segment === "..") base.pop();
		else base.push(segment);
	}
	return base.join("/");
}
