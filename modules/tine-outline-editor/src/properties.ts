/**
 * Obsidian YAML frontmatter ⇄ Tine page properties.
 *
 * Tine is a Logseq editor: a page's properties are the `key:: value` lines at
 * the top of the page (its "preamble"). Obsidian keeps the same information in
 * the YAML frontmatter instead, and the property panel, search, tags and
 * dataviews all read it from there.
 *
 * The bridge shows the frontmatter to Tine as a preamble and folds the edited
 * preamble back into the header on save, so a property changed in Tine is a
 * property Obsidian sees — and a header written in Obsidian shows up as page
 * properties in Tine.
 *
 * Only what both sides can express takes part:
 *
 *   - scalars (`title: x`, `rating: 5`, `done: true`, dates), empty values and
 *     sequences of scalars (`tags`, flow or block style) become ordinary
 *     `key:: value` lines;
 *   - a nested map, a list of maps, a block scalar or a value carrying a YAML
 *     comment is shown as a JSON-wrapped raw YAML fragment
 *     (`key:: {"yaml":"key:\n  image: x"}`), so every top-level key stays
 *     visible and editable; an untouched fragment is written back byte for
 *     byte, an edited one replaces exactly those lines;
 *   - `tine.*` keys are Tine's own page metadata and stay hidden;
 *   - a top-level key outside Tine's `key::` grammar (a colon, a space, a
 *     quote) gets a reversible hex alias in the preamble and is shown under
 *     its real name in the property panel; its value stays a raw YAML fragment.
 *
 * The header is edited line by line, not re-serialized, so comments, ordering,
 * quoting and every untouched key survive a save byte for byte. Keys added in
 * Tine are appended, keys deleted there are removed. A list written in block
 * style comes back in flow style (`[a, b]`): that is the one formatting change
 * made on purpose, because it is what makes the list editable in Tine.
 */

/**
 * How a page's properties are written into the Markdown file.
 *
 * Tine's editor always shows them as `key:: value` lines (its Logseq model);
 * this only decides the syntax the file keeps on disk:
 *
 *   - `obsidian` (default): YAML frontmatter, so Obsidian's own property panel,
 *     search, tags and Dataview read them;
 *   - `tine`: the same properties as a Logseq preamble at the top of the file
 *     (back to the Tine/Logseq vault model; Obsidian then sees them as text).
 */
export type PagePropertyFormat = "obsidian" | "tine";

/** Anything but an explicit `tine` stays on the Obsidian format. */
export function normalizePagePropertyFormat(value: unknown): PagePropertyFormat {
	return value === "tine" ? "tine" : "obsidian";
}

export interface FrontmatterParts {
	/** The whole header, both `---` fences included. */
	raw: string;
	/** The text between the fences. */
	yaml: string;
	/** Everything after the header. */
	body: string;
	/** The line ending the header uses, so a CRLF note stays CRLF. */
	newline: "\n" | "\r\n";
}

/**
 * Split a leading `---` fence from the body. Unlike a regex, this accepts an
 * empty header (`---\n---`), a closing fence at EOF, and a UTF-8 BOM. The BOM
 * is dropped when the header is rewritten; Obsidian itself does not need it.
 */
export function splitFrontmatter(text: string): FrontmatterParts {
	const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
	const opening = /^---[ \t]*(\r?\n)/.exec(source);
	if (!opening) return { raw: "", yaml: "", body: source, newline: "\n" };
	const newline = opening[1] as "\n" | "\r\n";
	const yamlStart = opening[0].length;
	let cursor = yamlStart;
	while (cursor <= source.length) {
		const lineEnd = source.indexOf("\n", cursor);
		const end = lineEnd === -1 ? source.length : lineEnd + 1;
		const line = source.slice(cursor, end).replace(/\r?\n$/, "");
		if (/^---[ \t]*$/.test(line)) {
			const yaml = source.slice(yamlStart, cursor).replace(/\r?\n$/, "");
			return {
				raw: source.slice(0, end),
				yaml,
				body: source.slice(end),
				newline,
			};
		}
		if (lineEnd === -1) break;
		cursor = end;
	}
	return { raw: "", yaml: "", body: source, newline: "\n" };
}

/** A Logseq page-property line: column zero, `key:: value`. */
const PROPERTY_LINE = /^([^\s:#][^:]*?)[ \t]*::[ \t]?(.*)$/;

/**
 * Tine's property-line grammar only accepts letters, marks, digits, `_`, `.`,
 * `/` and `-` in a key. A YAML key with a colon, space or quote therefore gets
 * a reversible alias in the preamble, and the row's label is decoded again in
 * the page-properties panel. The alias value is the entry's raw YAML, so the
 * edit path is the same as any other complex property.
 */
const YAML_KEY_ALIAS = "__yaml_key__";
const TINE_PROPERTY_KEY = /^[\p{L}\p{M}\p{N}_./-]+$/u;

function needsKeyAlias(key: string): boolean {
	return key !== key.trim() || !TINE_PROPERTY_KEY.test(key) || key.startsWith(YAML_KEY_ALIAS);
}

function tineKeyFor(key: string): string {
	if (!needsKeyAlias(key)) return key;
	const hex = Array.from(new TextEncoder().encode(key), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	return `${YAML_KEY_ALIAS}${hex}`;
}

/** Decode a preamble key back to the YAML key it stands for, or null. */
export function yamlKeyFromTine(key: string): string | null {
	if (!key.startsWith(YAML_KEY_ALIAS)) return null;
	const hex = key.slice(YAML_KEY_ALIAS.length);
	if (!hex || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}

const BLOCK_ITEM = /^[ \t]*-[ \t]+(.+)$/;

/** Whether a block-list item is one scalar, not a nested list or mapping. */
function blockItemIsScalar(item: string): boolean {
	const body = item.replace(/^-[ \t]*/, "").trim();
	return body !== "" && !body.startsWith("-") && !body.includes(": ") && !body.endsWith(":");
}

type ValueType = "scalar" | "list" | "null" | "other";

/** Key inside the JSON wrapper that carries a complex entry's YAML lines. */
const RAW_VALUE_KEY = "yaml";

interface HeaderEntry {
	kind: "entry";
	key: string;
	type: ValueType;
	/** Inline value text as written, without the key and colon. */
	value: string;
	/** Items of a `list` entry, unquoted. */
	items: string[];
	/** The physical lines this entry owns, first line included. */
	lines: string[];
}

interface HeaderRaw {
	kind: "raw";
	lines: string[];
}

type HeaderBlock = HeaderEntry | HeaderRaw;

function isHiddenKey(key: string): boolean {
	return key.trim().toLowerCase().startsWith("tine.");
}

/** Strip YAML quoting from a scalar as written in the header. */
function unquote(text: string): string {
	const value = text.trim();
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		try {
			return JSON.parse(value) as string;
		} catch {
			return value.slice(1, -1);
		}
	}
	if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
		return value.slice(1, -1).replace(/''/g, "'");
	}
	return value;
}

/** Split a flow sequence body (`a, "b, c"`) on its separating commas. */
function splitFlowItems(body: string): string[] | null {
	const items: string[] = [];
	let current = "";
	let quote: string | null = null;
	for (let i = 0; i < body.length; i++) {
		const char = body[i];
		if (quote) {
			current += char;
			if (char === quote && body[i - 1] !== "\\") quote = null;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			current += char;
			continue;
		}
		// Nested collections are not a scalar sequence.
		if (char === "[" || char === "{" || char === "]") return null;
		if (char === ",") {
			items.push(current.trim());
			current = "";
			continue;
		}
		current += char;
	}
	if (quote) return null;
	items.push(current.trim());
	return items;
}

/** Whether this inline value is something the preamble can represent. */
function classifyValue(valueText: string): ValueType {
	const value = valueText.trim();
	if (!value) return "null";
	if (value === "~" || /^null$/i.test(value)) return "null";
	if (/^[|>&*!{]/.test(value)) return "other";
	// A trailing ` # comment` would silently become part of the value.
	if (/[ \t]#/.test(value) && !/^["']/.test(value)) return "other";
	if (value.startsWith("[")) {
		if (!value.endsWith("]")) return "other";
		return splitFlowItems(value.slice(1, -1)) ? "list" : "other";
	}
	return "scalar";
}

/**
 * One top-level YAML mapping line → key and the text after its colon.
 *
 * A quoted key may contain `:` and spaces (`"a:b"`, `'my key'`); a plain key
 * may contain a colon that is not followed by a space (`a:b: value`). Finding
 * the separator instead of taking the first colon is what keeps such keys
 * intact for the alias path above.
 */
function topLevelKeyLine(line: string): { key: string; value: string } | null {
	if (!line.trim() || line.startsWith(" ") || line.startsWith("\t")) return null;
	if (line.startsWith("#") || line.startsWith("-")) return null;
	const quote = line[0] === '"' || line[0] === "'" ? line[0] : null;
	if (quote) {
		let end = 1;
		while (end < line.length) {
			if (quote === '"' && line[end] === "\\") {
				end += 2;
				continue;
			}
			if (line[end] === quote) {
				if (quote === "'" && line[end + 1] === "'") {
					end += 2;
					continue;
				}
				break;
			}
			end++;
		}
		if (end >= line.length) return null;
		let colon = end + 1;
		while (line[colon] === " " || line[colon] === "\t") colon++;
		if (line[colon] !== ":") return null;
		const key = unquote(line.slice(0, end + 1));
		return key ? { key, value: line.slice(colon + 1) } : null;
	}
	for (let i = 0; i < line.length; i++) {
		if (line[i] !== ":") continue;
		const next = line[i + 1];
		if (next !== undefined && next !== " " && next !== "\t") continue;
		const key = line.slice(0, i).trim();
		return key ? { key, value: line.slice(i + 1) } : null;
	}
	return null;
}

function parseHeader(yaml: string): HeaderBlock[] {
	if (yaml === "") return [];
	const lines = yaml.split(/\r?\n/);
	const blocks: HeaderBlock[] = [];
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		const parsed = topLevelKeyLine(line);
		if (!parsed) {
			blocks.push({ kind: "raw", lines: [line] });
			index++;
			continue;
		}
		const entry: HeaderEntry = {
			kind: "entry",
			key: parsed.key,
			type: "scalar",
			value: parsed.value,
			items: [],
			lines: [line],
		};
		index++;
		// Continuation lines: indented text, block-list items, block scalars.
		while (index < lines.length) {
			const next = lines[index];
			if (next.startsWith(" ") || next.startsWith("\t") || BLOCK_ITEM.test(next)) {
				entry.lines.push(next);
				index++;
				continue;
			}
			break;
		}
		if (entry.lines.length > 1) {
			const items = entry.lines.slice(1).map((next) => BLOCK_ITEM.exec(next));
			const blockList =
				items.every((item) => item && blockItemIsScalar(item[1])) && !entry.value.trim();
			if (blockList) {
				entry.type = "list";
				entry.items = items.map((item) => unquote(item?.[1] ?? ""));
			} else {
				entry.type = "other";
			}
		} else {
			entry.type = classifyValue(entry.value);
			if (entry.type === "list") {
				const flow = splitFlowItems(entry.value.trim().slice(1, -1)) ?? [];
				entry.items = flow.map(unquote);
			}
		}
		blocks.push(entry);
	}
	return blocks;
}

/** A list item as Tine's single property line shows it. Items that contain a
 *  comma or a quote are quoted so the round trip cannot split them. */
function listTextItem(item: string): string {
	return item.includes(",") || item.includes('"') ? JSON.stringify(item) : item;
}

/** The value Tine shows for one entry. */
function propertyValueOf(entry: HeaderEntry): string {
	// A key Tine's grammar cannot name stays one opaque YAML fragment, whatever
	// its value shape is: the row label is decoded, the value is edited as YAML.
	if (needsKeyAlias(entry.key)) return JSON.stringify({ [RAW_VALUE_KEY]: entry.lines.join("\n") });
	if (entry.type === "list") return entry.items.map(listTextItem).join(", ");
	if (entry.type === "null") return "";
	if (entry.type === "other") return JSON.stringify({ [RAW_VALUE_KEY]: entry.lines.join("\n") });
	return unquote(entry.value);
}

/** Decode an edited raw fragment back into the lines that replace the entry. */
function rawLines(value: string): string[] | null {
	try {
		const parsed = JSON.parse(value.trim()) as Record<string, unknown> | null;
		const text = parsed?.[RAW_VALUE_KEY];
		if (typeof text !== "string") return null;
		const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
		while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
		return lines;
	} catch {
		return null;
	}
}

function representable(entry: HeaderEntry): boolean {
	return !isHiddenKey(entry.key);
}

/** The preamble Tine should see for a header, in header order. */
export function headerToPreamble(header: string): string {
	if (!header) return "";
	const blocks = parseHeader(splitFrontmatter(header).yaml);
	const lines: string[] = [];
	for (const block of blocks) {
		if (block.kind !== "entry" || !representable(block)) continue;
		const value = propertyValueOf(block);
		const key = tineKeyFor(block.key);
		lines.push(value ? `${key}:: ${value}` : `${key}::`);
	}
	return lines.join("\n");
}

/** `preamble` + blank line + `body`, or the body alone when nothing shows. */
export function pageTextForTine(header: string, body: string): string {
	const preamble = headerToPreamble(header);
	if (!preamble) return body;
	return `${preamble}\n\n${trimLeadingBlankLines(body)}`;
}

interface Preamble {
	entries: Array<[string, string]>;
	body: string;
}

/** Split the text Tine saved into its property lines and the body. */
export function splitPreamble(text: string): Preamble {
	const lines = text.split(/\r?\n/);
	const entries: Array<[string, string]> = [];
	let index = 0;
	while (index < lines.length) {
		const match = PROPERTY_LINE.exec(lines[index]);
		if (!match) break;
		entries.push([match[1].trim(), match[2].trim()]);
		index++;
	}
	return { entries, body: trimLeadingBlankLines(lines.slice(index).join("\n")) };
}

type ScalarKind = "number" | "boolean" | "string";

function scalarKind(entry: HeaderEntry): ScalarKind {
	const text = entry.value.trim();
	if (/^-?\d+(?:\.\d+)?$/.test(text)) return "number";
	if (/^(?:true|false)$/i.test(text)) return "boolean";
	return "string";
}

const RESERVED = /^(?:true|false|null|yes|no|on|off|~)$/i;
const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const UNSAFE = /[:#[\]{}&*!|>'"%@`,]/;

/** Keys Obsidian reads as lists, for properties first written in Tine. */
const LIST_KEYS = new Set(["tags", "tag", "aliases", "alias", "cssclasses"]);

/** One scalar as YAML, quoted only when it must be. */
function yamlText(value: string): string {
	if (!value) return '""';
	if (!UNSAFE.test(value) && !RESERVED.test(value) && !NUMERIC.test(value) && !/^[\s]|[\s]$/.test(value)) {
		return value;
	}
	return JSON.stringify(value);
}

/** Keep the original type when the new text still fits it. */
function formatScalar(text: string, kind: ScalarKind): string {
	const value = text.trim();
	if (!value) return '""';
	if (kind === "number" && NUMERIC.test(value)) return value;
	if (kind === "boolean" && /^(?:true|false)$/i.test(value)) return value.toLowerCase();
	return yamlText(value);
}

function formatListEntry(key: string, value: string): string {
	// Tine edits a list as one comma-separated line. Parse it quote-aware so an
	// item such as `"a,b"` survives instead of becoming two items.
	const text = value.trim();
	const body = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
	const items = (splitFlowItems(body) ?? body.split(","))
		.map((item) => unquote(item))
		.filter((item) => item !== "");
	if (!items.length) return `${key}: []`;
	return `${key}: [${items.map((item) => yamlText(item)).join(", ")}]`;
}

function rewriteEntry(entry: HeaderEntry, value: string): string {
	if (entry.type === "list") return formatListEntry(entry.key, value);
	if (entry.type === "null") {
		return value.trim() ? `${entry.key}: ${yamlText(value.trim())}` : `${entry.key}:`;
	}
	return `${entry.key}: ${formatScalar(value, scalarKind(entry))}`;
}

/** An edited raw entry: its YAML lines when they still describe the same key,
 *  otherwise the typed text as that key's scalar value. */
function rewriteRawEntry(entry: HeaderEntry, value: string): string[] {
	const lines = rawLines(value);
	if (!lines) {
		return [value.trim() ? `${entry.key}: ${yamlText(value.trim())}` : `${entry.key}:`];
	}
	const keepsKey = lines.length > 0 && lines[0].trimStart().startsWith(`${entry.key}:`);
	if (keepsKey) return lines;
	return lines.every((line) => !line.trim())
		? [`${entry.key}:`]
		: [`${entry.key}: ${yamlText(lines.join("\n"))}`];
}

export interface MergedNote {
	/** The new property block in the selected format, its own trailing newline
	 *  included; empty when there are no properties. */
	header: string;
	/** The body, without the blank lines the header used to sit behind. */
	body: string;
}

function trimLeadingBlankLines(text: string): string {
	return text.replace(/^(?:[ \t]*\r?\n)+/, "");
}

/** The representable entries of a YAML block, as property lines see them. */
function yamlEntries(yaml: string): Array<[string, string]> {
	const entries: Array<[string, string]> = [];
	for (const block of parseHeader(yaml)) {
		if (block.kind !== "entry" || !representable(block)) continue;
		entries.push([tineKeyFor(block.key), propertyValueOf(block)]);
	}
	return entries;
}

/**
 * Fold what Tine saved back into the note's property block.
 *
 * `originalHeader` is the header the page was opened with (empty for a note
 * that had none), so keys removed in Tine disappear and keys added there
 * appear, while every key Tine never saw is kept exactly as it was.
 *
 * Tine may hand the page back either as `key:: value` lines (its own model) or
 * as a `---` fenced block once the header has been edited in place, so both
 * shapes are accepted as the property source.
 *
 * `format` decides the syntax written back:
 *
 *   - `obsidian` (default): the YAML frontmatter this bridge has always written,
 *     edited line by line so comments, ordering and keys Tine never saw survive;
 *   - `tine`: a Logseq preamble (`key:: value` lines) at the top of the file.
 *     Only what a preamble can express is written — nested maps, block scalars
 *     and commented values are dropped there, which is the whole point of the
 *     Obsidian format.
 */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A cheap pre-save check for the raw-YAML editor. It is deliberately not a
 * YAML parser: it catches the mistakes the line editor can introduce (empty
 * text, a changed key, a lost indent, a tab indent) before they reach disk.
 * Returns a user-facing error, or null when the fragment looks writable.
 */
export function validateRawEntry(key: string, text: string): string | null {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const first = lines[0];
	if (!first?.trim()) return "第一行不能为空";
	if (!new RegExp(`^${escapeRegExp(key)}[ \\t]*:`).test(first)) {
		return `第一行必须以 “${key}:” 开头`;
	}
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (!line.trim()) continue;
		if (/^[ ]*\t/.test(line)) return "YAML 缩进不能用 Tab";
		if (!/^[ \t]/.test(line) && !/^-\s/.test(line) && !line.startsWith("#")) {
			return "嵌套行必须缩进，或写成 “- 项”";
		}
	}
	return null;
}

export function mergeProperties(
	originalHeader: string,
	savedText: string,
	format: PagePropertyFormat = "obsidian",
	baselineHeader?: string,
): MergedNote {
	const wrapped = splitFrontmatter(savedText);
	const preamble = splitPreamble(savedText);
	const entries: Array<[string, string]> = wrapped.raw ? yamlEntries(wrapped.yaml) : preamble.entries;
	const body = wrapped.raw ? trimLeadingBlankLines(wrapped.body) : preamble.body;
	const original = splitFrontmatter(originalHeader);
	const hadHeader = original.raw !== "";
	if (!hadHeader && !entries.length) return { header: "", body: savedText };

	const blocks = hadHeader ? parseHeader(original.yaml) : [];
	const saved = new Map<string, string>();
	for (const [key, value] of entries) saved.set(key, value);
	const written = new Set<string>();
	// 可选的基线：Tine 打开这篇时看到的头。有基线时做三方合并，外部（原生
	// 属性面板/同步工具）在 Tine 打开后改过的键，不会被 Tine 缓冲里的旧值
	// 覆盖；Tine 自己改过的键仍然以 Tine 为准。
	const baseline = baselineHeader === undefined ? null : splitFrontmatter(baselineHeader);
	const baselineValues = new Map<string, string>();
	if (baseline?.raw) {
		for (const block of parseHeader(baseline.yaml)) {
			if (block.kind !== "entry" || !representable(block)) continue;
			baselineValues.set(tineKeyFor(block.key), propertyValueOf(block));
		}
	}
	if (format === "tine") {
		const lines = preambleLines(blocks, entries, saved, written);
		if (!lines.length) return { header: "", body };
		return { header: `${lines.join("\n")}\n`, body };
	}
	const lines: string[] = [];

	for (const block of blocks) {
		if (block.kind === "raw" || !representable(block)) {
			lines.push(...block.lines);
			continue;
		}
		const savedKey = tineKeyFor(block.key);
		const value = saved.get(savedKey);
		if (value === undefined) {
			// Tine 的文本里没有这个键：基线也没有它，说明它是 Tine 打开后外部
			// 新加的，保留；基线里有，才是 Tine 自己删掉的。
			if (baselineHeader !== undefined && !baselineValues.has(savedKey)) {
				lines.push(...block.lines);
			}
			continue;
		}
		written.add(savedKey);
		// 外部改了、Tine 没改（或 Tine 从没见过这个键）：保留磁盘上的新值。
		if (
			baselineHeader !== undefined &&
			propertyValueOf(block) !== value &&
			(!baselineValues.has(savedKey) || baselineValues.get(savedKey) === value)
		) {
			lines.push(...block.lines);
			continue;
		}
		// 未改动的键保留磁盘上的原始排版：block list 仍是 block list，
		// 注释、缩进和引号都不因为一次 round-trip 被重排。
		if (value === propertyValueOf(block)) lines.push(...block.lines);
		else if (needsKeyAlias(block.key))
			lines.push(...(rawLines(value) ?? block.lines));
		else if (block.type === "other") lines.push(...rewriteRawEntry(block, value));
		else lines.push(rewriteEntry(block, value));
	}
	for (const [key, value] of entries) {
		// `tine.*` 默认只是 Tine 的运行时元数据，不写进磁盘头；但
		// `tine.journal-sections` 是今天日记区域的持久化标记，必须落盘，
		// 否则新建的页面在重启后无法被 locateSectionsPages 找到。
		const persisted = key.trim().toLowerCase() === "tine.journal-sections";
		if (written.has(key) || (isHiddenKey(key) && !persisted)) continue;
		// 磁盘上已经没有、基线里 Tine 也没改：外部删除的键不要被 Tine
		// 缓冲里的旧值复活。
		if (baselineHeader !== undefined && baselineValues.get(key) === value) continue;
		// 别名 key 的价值就是它携带的 YAML 原文；用户新加这种行时按原文落盘。
		if (yamlKeyFromTine(key) !== null) {
			const raw = rawLines(value);
			if (raw) lines.push(...raw);
			continue;
		}
		if (!value) {
			lines.push(`${key}:`);
			continue;
		}
		if (persisted && /^(?:true|false)$/i.test(value.trim())) {
			lines.push(`${key}: ${value.trim().toLowerCase()}`);
			continue;
		}
		// Keys Obsidian itself reads as lists: a comma list typed in Tine is
		// meant as a list here too.
		if (LIST_KEYS.has(key.trim().toLowerCase())) {
			lines.push(formatListEntry(key, value));
			continue;
		}
		lines.push(`${key}: ${yamlText(value)}`);
	}

	while (lines.length && lines[0].trim() === "") lines.shift();
	while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
	if (!lines.length) {
		// An empty `---/---` block that Tine never had a property to edit stays
		// as it was; only a header whose keys were all deleted disappears.
		if (hadHeader && blocks.length === 0 && !entries.length) return { header: original.raw, body };
		return { header: "", body };
	}
	const nl = original.newline;
	return { header: `---${nl}${lines.join(nl)}${nl}---${nl}`, body };
}

/**
 * The same merge as a Logseq preamble: one `key:: value` line per property, in
 * header order, new keys appended. A preamble cannot hold a nested map, a block
 * scalar or an inline comment, so those entries of the old header are not
 * carried over (they only exist while the file is on the YAML format).
 */
function preambleLines(
	blocks: HeaderBlock[],
	entries: Array<[string, string]>,
	saved: Map<string, string>,
	written: Set<string>,
): string[] {
	const lines: string[] = [];
	for (const block of blocks) {
		// A Logseq preamble has no syntax for a raw YAML fragment; that mode is
		// the explicit "no Obsidian frontmatter" choice.
		if (block.kind !== "entry" || block.type === "other" || needsKeyAlias(block.key) || !representable(block)) continue;
		const value = saved.get(block.key);
		if (value === undefined) continue;
		written.add(block.key);
		lines.push(value ? `${block.key}:: ${value}` : `${block.key}::`);
	}
	for (const [key, value] of entries) {
		const persisted = key.trim().toLowerCase() === "tine.journal-sections";
		if (written.has(key) || (isHiddenKey(key) && !persisted)) continue;
		if (yamlKeyFromTine(key) !== null) continue;
		lines.push(value ? `${key}:: ${value}` : `${key}::`);
	}
	return lines;
}
