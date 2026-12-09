/**
 * Markdown serialization for OnlyOffice annotations.
 *
 * One sidecar note per Office file, written under `Office标注`. The note is
 * the source of truth: users can edit the quote/note text in Obsidian, then
 * press "刷新" in the OnlyOffice annotation panel. The anchor metadata lives
 * in an HTML comment; the body stays readable Markdown.
 *
 * The format deliberately matches the Word annotation note format
 * (`office-annotation:` markers), so both editors use the same mental model
 * and either parser can inspect the other's note.
 */

export type OnlyOfficeAnnotationColor = "yellow" | "green" | "blue" | "pink" | "purple";

export interface OnlyOfficeAnnotation {
	id: string;
	target: "word";
	quote: string;
	prefix: string;
	suffix: string;
	/** Character offset in the document, used when the quote occurs twice. */
	start?: number;
	/** End offset of the selection. */
	end?: number;
	note: string;
	color: OnlyOfficeAnnotationColor;
	createdAt: number;
	updatedAt: number;
	label?: string;
}

export const ONLYOFFICE_ANNOTATION_COLORS: OnlyOfficeAnnotationColor[] = [
	"yellow",
	"green",
	"blue",
	"pink",
	"purple",
];

const ANNOTATION_MARKER = "office-annotation:";
const ANNOTATION_RE = /<!--\s*office-annotation:([\s\S]*?)-->/g;

export function newOnlyOfficeAnnotationId(): string {
	return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeOnlyOfficeAnnotationColor(value: unknown): OnlyOfficeAnnotationColor {
	return value === "green" || value === "blue" || value === "pink" || value === "purple"
		? value
		: "yellow";
}

function oneLine(value: string): string {
	return String(value || "").replace(/\s+/g, " ").trim();
}

function escapeMarkdownLine(value: string): string {
	return String(value || "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function annotationMetadata(annotation: OnlyOfficeAnnotation): string {
	const meta = {
		id: annotation.id,
		target: annotation.target,
		quote: annotation.quote,
		prefix: annotation.prefix,
		suffix: annotation.suffix,
		...(annotation.start === undefined ? {} : { start: annotation.start }),
		...(annotation.end === undefined ? {} : { end: annotation.end }),
		color: annotation.color,
		createdAt: annotation.createdAt,
		updatedAt: annotation.updatedAt,
		...(annotation.label ? { label: annotation.label } : {}),
	};
	// A JSON string containing "--" would close the HTML comment early.
	return JSON.stringify(meta).replace(/--/g, "\\u002d\\u002d");
}

function annotationBlock(annotation: OnlyOfficeAnnotation): string {
	const quote = escapeMarkdownLine(oneLine(annotation.quote));
	const noteLines = String(annotation.note || "").replace(/\r/g, "").split("\n");
	const first = noteLines.shift() || "";
	const rest = noteLines.map((line) => `\n  ${line}`).join("");
	return [
		`<!-- ${ANNOTATION_MARKER}${annotationMetadata(annotation)} -->`,
		`> ${quote || "（无引文）"}`,
		`- 批注：${first}${rest}`,
	].join("\n");
}

/** Render the whole sidecar note. */
export function serializeOnlyOfficeAnnotations(
	sourcePath: string,
	displayName: string,
	annotations: OnlyOfficeAnnotation[],
): string {
	const header = [
		"---",
		`office-annotation-source: ${JSON.stringify(sourcePath)}`,
		"office-annotation-kind: onlyoffice",
		`office-annotations: ${annotations.length}`,
		"---",
		"",
		`# OnlyOffice 标注 · ${displayName}`,
		"",
		`> 源文件：\`${String(sourcePath).replace(/`/g, "'")}\``,
		"",
	];
	if (!annotations.length) {
		header.push("还没有标注。在 OnlyOffice 里选中文字后点「标注」。", "");
	} else {
		const sorted = [...annotations].sort((a, b) => a.createdAt - b.createdAt);
		for (const annotation of sorted) {
			header.push(annotationBlock(annotation), "");
		}
	}
	return `${header.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

function parseNote(body: string): string {
	const lines = body.replace(/\r/g, "").split("\n");
	const index = lines.findIndex((line) => /^\s*(?:-|\*)?\s*批注：/.test(line));
	if (index < 0) return "";
	const first = lines[index].replace(/^\s*(?:-|\*)?\s*批注：\s?/, "");
	const rest = lines
		.slice(index + 1)
		.map((line) => line.replace(/^\s{0,2}/, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return [first, rest].filter((part) => part.length > 0).join("\n").trim();
}

function parseMetadata(raw: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(raw);
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** Read annotations back from the note; malformed entries are skipped. */
export function parseOnlyOfficeAnnotations(markdown: string): OnlyOfficeAnnotation[] {
	const text = String(markdown || "");
	const re = new RegExp(ANNOTATION_RE.source, "g");
	const matches: RegExpExecArray[] = [];
	let match: RegExpExecArray | null = null;
	while ((match = re.exec(text))) matches.push(match);
	const result: OnlyOfficeAnnotation[] = [];
	for (let i = 0; i < matches.length; i++) {
		const current = matches[i];
		const metadata = parseMetadata(current[1]);
		if (!metadata) continue;
		const bodyStart = (current.index || 0) + current[0].length;
		const bodyEnd = i + 1 < matches.length ? matches[i + 1].index || text.length : text.length;
		const quote = String(metadata.quote || "").trim();
		if (!quote) continue;
		const now = Date.now();
		result.push({
			id: String(metadata.id || newOnlyOfficeAnnotationId()),
			target: "word",
			quote,
			prefix: String(metadata.prefix || ""),
			suffix: String(metadata.suffix || ""),
			...(Number.isFinite(Number(metadata.start)) ? { start: Number(metadata.start) } : {}),
			...(Number.isFinite(Number(metadata.end)) ? { end: Number(metadata.end) } : {}),
			note: parseNote(text.slice(bodyStart, bodyEnd)),
			color: normalizeOnlyOfficeAnnotationColor(metadata.color),
			createdAt: Number(metadata.createdAt) || now,
			updatedAt: Number(metadata.updatedAt) || now,
			...(metadata.label ? { label: String(metadata.label) } : {}),
		});
	}
	return result;
}
