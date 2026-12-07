/**
 * When a Markdown note opens in Tine instead of the note's usual editor.
 *
 * These are pure rules; `main.ts` applies them right before a `markdown` view
 * would open. Two signals, most specific first:
 *
 *  1. the page `editor` property — `editor: tine` in YAML frontmatter (the
 *     property panel) or `editor:: tine` in the Logseq-style property block at
 *     the top of the file; `logseq` / `native` opt the note back out. This is
 *     the same property the block editor already honours, so the two agree.
 *  2. the folder list from this module's settings — every `.md` under it opens
 *     in Tine unless the page property says otherwise.
 */
export type EditorChoice = "tine" | "logseq" | "native" | null;

/** One `key:: value` page-property line (Logseq model). */
const PROPERTY_LINE = /^([A-Za-z][A-Za-z0-9_-]*)::[ \t]*(.*)$/;

/** Normalize one property value; anything unrecognized means "no override". */
export function editorChoiceOf(raw: unknown): EditorChoice {
	if (raw === undefined || raw === null) return null;
	const value = String(Array.isArray(raw) ? (raw[0] ?? "") : raw)
		.trim()
		.toLowerCase();
	if (value === "tine") return "tine";
	if (value === "logseq") return "logseq";
	if (value === "native") return "native";
	return null;
}

/** The `editor` property of a frontmatter-shaped record (key case-insensitive). */
export function editorChoiceFromProps(
	props: Record<string, unknown> | null | undefined,
): EditorChoice {
	if (!props) return null;
	for (const [key, value] of Object.entries(props)) {
		if (key.toLowerCase() === "editor") return editorChoiceOf(value);
	}
	return null;
}

/**
 * The `editor` property of a Logseq-style property block at the top of the
 * file: leading `key:: value` lines, ended by a blank line or the first body
 * line. Frontmatter is not handled here (the metadata cache covers it).
 */
export function editorChoiceFromPageText(text: string): EditorChoice {
	if (!text) return null;
	const lines = text.split(/\r?\n/);
	let index = 0;
	while (index < lines.length && lines[index].trim() === "") index++;
	for (; index < lines.length; index++) {
		const line = lines[index];
		if (line.trim() === "") return null;
		const match = PROPERTY_LINE.exec(line);
		if (!match) return null;
		if (match[1].toLowerCase() === "editor") return editorChoiceOf(match[2]);
	}
	return null;
}

/** Folder list from settings: lines or commas, no leading/trailing slashes. */
export function normalizeFolders(
	raw: readonly string[] | string | null | undefined,
): string[] {
	const items =
		typeof raw === "string" ? raw.split(/[\n,]/) : Array.isArray(raw) ? raw : [];
	const folders: string[] = [];
	const seen = new Set<string>();
	for (const item of items) {
		const folder = String(item).trim().replace(/^\/+|\/+$/g, "").replace(/\\/g, "/");
		if (!folder || seen.has(folder)) continue;
		seen.add(folder);
		folders.push(folder);
	}
	return folders;
}

/** True when `file` is the folder itself or lies somewhere under it. */
export function inFolders(file: string, folders: readonly string[]): boolean {
	const path = file.replace(/\\/g, "/");
	return folders.some((folder) => path === folder || path.startsWith(`${folder}/`));
}

/**
 * The routing decision. An explicit page choice wins either way; without one
 * the folder list decides (and an empty list leaves every note alone).
 */
export function shouldOpenInTine(
	choice: EditorChoice,
	folders: readonly string[],
	file: string,
): boolean {
	if (choice) return choice === "tine";
	return inFolders(file, folders);
}
