/**
 * Serialization for Word annotations.
 *
 * Annotations live in a normal Markdown note (one note per .docx) so they
 * survive plugin restarts and can be read/edited from Obsidian itself. The
 * anchor metadata is kept in HTML comments; the body after it is the user
 * visible quote and note. This module has no Obsidian imports so the format
 * can be unit-tested without a vault.
 */

export type DocxAnnotationColor = "yellow" | "green" | "blue" | "pink" | "purple";

export interface DocxAnnotation {
  id: string;
  /** The only target in Word today: the document body. */
  target: "word";
  quote: string;
  prefix: string;
  suffix: string;
  /** Character offset in the body text, used when the quote occurs twice. */
  start?: number;
  /** End offset; needed for selections that cross a paragraph boundary. */
  end?: number;
  note: string;
  color: DocxAnnotationColor;
  createdAt: number;
  updatedAt: number;
  label?: string;
}

export const ANNOTATION_COLORS: DocxAnnotationColor[] = ["yellow", "green", "blue", "pink", "purple"];
const ANNOTATION_MARKER = "office-annotation:";
const ANNOTATION_RE = /<!--\s*office-annotation:([\s\S]*?)-->/g;

export function newDocxAnnotationId(): string {
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeAnnotationColor(value: unknown): DocxAnnotationColor {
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

function annotationMetadata(annotation: DocxAnnotation): string {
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
  // A JSON string containing "--" would close the HTML comment early. JSON's
  // \u002d escape keeps the marker parseable while preserving the value.
  return JSON.stringify(meta).replace(/--/g, "\\u002d\\u002d");
}

function annotationBlock(annotation: DocxAnnotation): string {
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

/** Render the whole annotation note. */
export function serializeDocxAnnotations(
  sourcePath: string,
  displayName: string,
  annotations: DocxAnnotation[],
): string {
  const header = [
    "---",
    `office-annotation-source: ${JSON.stringify(sourcePath)}`,
    "office-annotation-kind: word",
    `office-annotations: ${annotations.length}`,
    "---",
    "",
    `# Word 标注 · ${displayName}`,
    "",
    `> 源文件：\`${String(sourcePath).replace(/`/g, "'")}\``,
    "",
  ];
  if (!annotations.length) {
    header.push("还没有标注。在 Word 里选中文字后点「标注」。", "");
  } else {
    header.push(
      ...[...annotations]
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((annotation) => annotationBlock(annotation))
        .flatMap((block) => [block, ""]),
    );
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

/** Read annotations back from the Markdown note; malformed entries are skipped. */
export function parseDocxAnnotations(markdown: string): DocxAnnotation[] {
  const text = String(markdown || "");
  const matches = [...text.matchAll(ANNOTATION_RE)];
  const result: DocxAnnotation[] = [];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const metadata = parseMetadata(match[1]);
    if (!metadata) continue;
    const bodyStart = (match.index || 0) + match[0].length;
    const bodyEnd = i + 1 < matches.length ? matches[i + 1].index || text.length : text.length;
    const quote = String(metadata.quote || "").trim();
    if (!quote) continue;
    const now = Date.now();
    result.push({
      id: String(metadata.id || newDocxAnnotationId()),
      target: "word",
      quote,
      prefix: String(metadata.prefix || ""),
      suffix: String(metadata.suffix || ""),
      ...(Number.isFinite(Number(metadata.start)) ? { start: Number(metadata.start) } : {}),
      ...(Number.isFinite(Number(metadata.end)) ? { end: Number(metadata.end) } : {}),
      note: parseNote(text.slice(bodyStart, bodyEnd)),
      color: normalizeAnnotationColor(metadata.color),
      createdAt: Number(metadata.createdAt) || now,
      updatedAt: Number(metadata.updatedAt) || now,
      ...(metadata.label ? { label: String(metadata.label) } : {}),
    });
  }
  return result;
}
