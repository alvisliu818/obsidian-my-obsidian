/**
 * Obsidian sometimes hands a tab a `file:` URL instead of a vault-relative
 * path. That happens when a note was opened from an external "native file"
 * entry: the workspace state stores `file:E:/vault/note.md`, and every link
 * click then passes that absolute URL as the source path.
 *
 * Obsidian's link resolver only understands vault paths, so a `[[Tine/page]]`
 * property link from such a tab fails with "file or folder does not exist".
 * These helpers turn an inside-the-vault `file:` URL back into the path the
 * vault actually indexes, and leave anything outside the vault untouched.
 */

function normalizeBase(basePath: string | null | undefined): string {
	return String(basePath ?? "")
		.replace(/\\/g, "/")
		.replace(/\/+$/, "");
}

/** The path portion of a `file:` URL, without the scheme and host noise. */
function fileUrlBody(raw: string): string | null {
	if (!/^file:/i.test(raw)) return null;
	let body = raw.slice("file:".length).replace(/\\/g, "/");
	// Decode before reading the shape: a percent-encoded drive (`E%3A`) or a
	// Chinese folder name should still become a normal local path.
	try {
		body = decodeURIComponent(body);
	} catch {
		// A malformed escape is still a path; keep the raw spelling.
	}
	// file:///E:/… and file://E:/… both mean a local path. file://host/… keeps
	// the host segment for a moment, then drops it (Obsidian is not a browser).
	if (body.startsWith("//")) {
		body = body.slice(2);
		if (!/^[A-Za-z]:/.test(body)) {
			const slash = body.indexOf("/");
			body = slash >= 0 ? body.slice(slash + 1) : "";
		}
	}
	if (/^\/[A-Za-z]:/.test(body)) body = body.slice(1);
	return body || null;
}

/**
 * Convert a `file:` URL inside the vault to a vault-relative path. Any other
 * input (a normal vault path, or an absolute URL outside the vault) is
 * returned unchanged.
 */
export function vaultPathFromFileUrl(raw: string, basePath: string | null | undefined): string {
	if (typeof raw !== "string" || !raw) return raw;
	const base = normalizeBase(basePath);
	if (!base) return raw;
	const body = fileUrlBody(raw);
	if (!body) return raw;
	const prefix = `${base.toLowerCase()}/`;
	if (!body.toLowerCase().startsWith(prefix)) return raw;
	return body.slice(prefix.length);
}

/**
 * The same conversion for a link target, keeping `#subpath` / `|alias` intact.
 * `openLinkText` receives path and subpath separately, but a tab's own state
 * and a hand-written link can carry the whole spelling.
 */
export function vaultLinkFromFileUrl(raw: string, basePath: string | null | undefined): string {
	if (typeof raw !== "string" || !raw) return raw;
	const hash = raw.indexOf("#");
	const pipe = raw.indexOf("|");
	const cut = hash >= 0 && (pipe < 0 || hash < pipe) ? hash : pipe;
	const pathPart = cut >= 0 ? raw.slice(0, cut) : raw;
	const suffix = cut >= 0 ? raw.slice(cut) : "";
	const converted = vaultPathFromFileUrl(pathPart, basePath);
	return converted === pathPart ? raw : converted + suffix;
}
