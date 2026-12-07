/**
 * What a `[[...]]` link may point at, besides Tine's own page graph.
 *
 * Tine answers a link from its graph inventory, which only knows the vault's
 * Markdown files. Everything else the user can see in the vault — attachments,
 * PDFs, source files — and every file of an enabled external mount lives
 * outside that inventory, so a `[[report.pdf]]` would render as a missing page
 * and click through to a blank one.
 *
 * This module builds the second answer set: a flat list of link targets with
 * the canonical text you type between the brackets, where the file really is,
 * and (for mounts) which mount it came from. It is pure data plus one scanning
 * function; opening a target stays in `treeLinks.ts`, and the iframe receives
 * only `toDto()` — names and origins, never absolute paths it cannot use.
 */
import type { App } from "obsidian";
import * as nodePath from "node:path";
import {
	compileFilter,
	dirPruned,
	entryMatches,
	extOfName,
} from "../../virtual-tree/src/features/mountFilter";
import { scanExternalAsync } from "../../virtual-tree/src/features/extFs";

export const MARKDOWN_EXTENSION = /\.(md|markdown)$/i;

/** `vault` = a file Obsidian owns; `external` = a file behind a mount. */
export type LinkSource = "vault" | "external";

export interface LinkTarget {
	/** The text typed between the brackets that reaches this file. */
	name: string;
	/** Vault-relative path (`vault`) or absolute path (`external`). */
	path: string;
	source: LinkSource;
	/** Lowercase extension without the dot; `""` when the name has none. */
	ext: string;
	/** Context label: the vault folder, or the mount's label. */
	origin: string;
	/** External only: the mount id, used to route the open back through it. */
	mount?: string;
	/** External only: path relative to the mount root, `/`-separated. */
	rel?: string;
	/** True for a row that only exists so `[[stem]]` finds `stem.ext`. */
	alias?: boolean;
	/** Name of the row a shortened alias stands for. */
	aliasOf?: string;
}

/** A mount as it appears in the virtual-tree settings (defensive view). */
export interface MountSpec {
	id: string;
	kind?: string;
	path: string;
	label?: string;
	include?: string;
	exclude?: string;
	enabled?: boolean;
	sources?: string[];
}

export interface BuiltLinkIndex {
	targets: LinkTarget[];
	truncated: boolean;
}

/** What the iframe gets: no absolute paths, no mount wiring. */
export interface LinkTargetDto {
	name: string;
	source: LinkSource;
	origin: string;
	ext: string;
	alias?: boolean;
}

// --------------------------------------------------------------- link text

/**
 * The link text a user actually targeted: `[[Note|shown]]`, `[[Note#Head]]`
 * and `[[Note^block]]` all name `Note`. A leading `!` (embed) is dropped so an
 * embed resolves just like the link it wraps.
 */
export function cleanLinkName(raw: string): string {
	let text = String(raw ?? "").trim();
	if (!text) return "";
	if (text.startsWith("!")) text = text.slice(1).trim();
	if ((text.startsWith("[[") && text.endsWith("]]")) || (text.startsWith("{{") && text.endsWith("}}"))) {
		text = text.slice(2, -2);
	}
	const pipe = text.indexOf("|");
	if (pipe >= 0) text = text.slice(0, pipe);
	const anchor = text.search(/[#^]/);
	if (anchor >= 0) text = text.slice(0, anchor);
	return text.replace(/\\+$/, "").trim();
}

/**
 * Comparison key: slashes normalized, edges trimmed, case folded, NFC. This is
 * the same folding Obsidian applies to file names, so `[[Photo.PNG]]` finds
 * `photo.png` instead of reporting a missing page.
 */
export function linkKey(name: string): string {
	return String(name ?? "")
		.normalize("NFC")
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}

function stemOf(name: string): string {
	return name.replace(/\.[A-Za-z0-9_-]+$/, "");
}

// ------------------------------------------------------------------ vault

export interface VaultFileLike {
	path: string;
	basename?: string;
	extension?: string;
}

/**
 * Vault paths arrive already normalized from Obsidian; this only guards the
 * shapes a hand-edited or mocked entry can have. Kept local so the index unit
 * tests need no Obsidian runtime.
 */
function normalizeVaultPath(path: string): string {
	return path
		.replace(/\\/g, "/")
		.replace(/\/{2,}/g, "/")
		.replace(/^\.\//, "")
		.replace(/^\/+/, "");
}

/**
 * Vault files Tine cannot open itself: everything that is not Markdown. The
 * Markdown notes are deliberately absent — they are pages in Tine's graph and
 * must keep resolving (and rendering) as pages, not as file links.
 */
export function vaultTargets(files: readonly VaultFileLike[]): LinkTarget[] {
	const targets: LinkTarget[] = [];
	for (const file of files) {
		if (!file?.path) continue;
		const path = normalizeVaultPath(file.path);
		if (MARKDOWN_EXTENSION.test(path)) continue;
		// Obsidian's `basename` is the name WITHOUT the extension; take the file
		// name from the path so a mocked entry cannot silently drop `.png`.
		const base = path.slice(path.lastIndexOf("/") + 1) || file.basename || path;
		const slash = path.lastIndexOf("/");
		targets.push({
			name: base,
			path,
			source: "vault",
			ext: extOfName(base),
			origin: slash > 0 ? path.slice(0, slash) : "",
		});
	}
	return targets;
}

// --------------------------------------------------------------- external

/** Directories no one links to: VCS data, dependency trees, app state. */
const NOISY_DIRECTORIES = new Set([
	".git",
	".hg",
	".svn",
	".obsidian",
	".trash",
	".stfolder",
	".dropbox.cache",
	".venv",
	"__pycache__",
	".idea",
	".vscode",
	"node_modules",
	"$recycle.bin",
	"system volume information",
]);

function isNoisyDir(rel: string): boolean {
	const segment = rel.slice(rel.lastIndexOf("/") + 1).toLowerCase();
	if (!segment) return true;
	// Dot-directories are tool state far more often than they are content.
	return segment.startsWith(".") || NOISY_DIRECTORIES.has(segment);
}

function isNoisyFile(name: string): boolean {
	const lower = name.toLowerCase();
	return lower.startsWith("~$") || lower === ".ds_store" || lower === "thumbs.db" || lower === "desktop.ini";
}

function isAbsoluteMountPath(value: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/");
}

/**
 * Only local `external` mounts can be indexed. `vault` mounts are inside the
 * vault (already covered), `remote` mounts need a network round trip per
 * directory, and `merged` mounts glue several roots together — none of them
 * can answer a link synchronously enough to be worth scanning on every open.
 */
export function isIndexableMount(mount: MountSpec): boolean {
	if (!mount || mount.enabled === false) return false;
	if ((mount.kind ?? "external") !== "external") return false;
	return !!mount.path && isAbsoluteMountPath(mount.path);
}

export interface MountScanLimits {
	/** Files kept per mount; a huge folder contributes its first N only. */
	perMount?: number;
	depth?: number;
}

/**
 * Walk one mount with the tree's own filter rules, so a link index never
 * offers a file the virtual tree itself hides (include/exclude patterns), and
 * never one the tree would not open either.
 */
export async function mountTargets(
	mount: MountSpec,
	limits: MountScanLimits = {},
): Promise<BuiltLinkIndex> {
	const filter = compileFilter({ include: mount.include ?? "", exclude: mount.exclude ?? "" });
	const root = mount.path.replace(/[\\/]+$/, "");
	const label = (mount.label ?? "").trim() || nodePath.basename(root) || mount.id;
	const scan = await scanExternalAsync(root, {
		shouldEnterDir: (rel) => !dirPruned(rel, filter) && !isNoisyDir(rel),
		keepFile: (rel, name) => entryMatches(rel, filter) && !isNoisyFile(name),
		limit: limits.perMount ?? 6000,
		depth: limits.depth ?? 8,
	});
	const targets: LinkTarget[] = [];
	for (const entry of scan.entries) {
		if (entry.isDir) continue;
		const markdown = MARKDOWN_EXTENSION.test(entry.name);
		targets.push({
			name: markdown ? stemOf(entry.name) : entry.name,
			path: nodePath.join(root, ...entry.rel.split("/")),
			source: "external",
			ext: extOfName(entry.name),
			origin: label,
			mount: mount.id,
			rel: entry.rel,
		});
	}
	return { targets, truncated: scan.truncated };
}

// ------------------------------------------------------------------ index

/**
 * Add the second spelling of a name: `report.pdf` also answers `[[report]]`,
 * and `report.md` (whose primary name is the stem, the Obsidian convention)
 * also answers `[[report.md]]`. An alias is only added when no real file
 * already claims that text — a real file always outranks a shortened name.
 */
export function withStemAliases(targets: readonly LinkTarget[]): LinkTarget[] {
	const claimed = new Set<string>();
	for (const target of targets) claimed.add(linkKey(target.name));
	const out: LinkTarget[] = [];
	for (const target of targets) out.push(target);
	for (const target of targets) {
		const alt = target.name === stemOf(target.name) ? `${target.name}.${target.ext}` : stemOf(target.name);
		if (!alt || alt === target.name || !target.ext) continue;
		const key = linkKey(alt);
		if (claimed.has(key)) continue;
		claimed.add(key);
		out.push({ ...target, name: alt, alias: true, aliasOf: target.name });
	}
	return out;
}

function pathKey(target: LinkTarget): string {
	const rel = target.source === "vault" ? target.path : `${target.mount ?? ""}/${target.rel ?? ""}`;
	return linkKey(rel);
}

/** Vault first, then a real name before a shortened one. */
function preferred(list: readonly LinkTarget[]): LinkTarget {
	return (
		list.find((target) => target.source === "vault" && !target.alias) ??
		list.find((target) => !target.alias) ??
		list.find((target) => target.source === "vault") ??
		list[0]
	);
}

/**
 * Resolve one link text: exact name, then a shortened alias, then the
 * `mount/folder/file` spelling Obsidian also accepts for links.
 */
export function resolveTarget(targets: readonly LinkTarget[], raw: string): LinkTarget | null {
	const key = linkKey(cleanLinkName(raw));
	if (!key) return null;
	const named = targets.filter((target) => !target.alias && linkKey(target.name) === key);
	if (named.length) return preferred(named);
	const aliased = targets.filter((target) => target.alias && linkKey(target.name) === key);
	if (aliased.length) {
		// Hand back the file itself, not the shortened spelling that found it.
		for (const alias of aliased) {
			const owner = targets.find(
				(target) =>
					!target.alias && target.path === alias.path && target.mount === alias.mount,
			);
			if (owner) return owner;
		}
		return preferred(aliased);
	}
	const byPath = targets.filter((target) => {
		const path = pathKey(target);
		return path === key || path.endsWith(`/${key}`);
	});
	return byPath.length ? preferred(byPath) : null;
}

/**
 * The iframe's view of the index. Duplicate link texts collapse here (the
 * first, vault-first row wins) because a completion list cannot sensibly offer
 * two identical rows; resolution still sees every row.
 */
export function toDto(targets: readonly LinkTarget[]): LinkTargetDto[] {
	const seen = new Set<string>();
	const out: LinkTargetDto[] = [];
	for (const target of targets) {
		const key = linkKey(target.name);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		out.push({
			name: target.name,
			source: target.source,
			origin: target.origin,
			ext: target.ext,
			...(target.alias ? { alias: true } : {}),
		});
	}
	return out;
}

export interface BuildLinkOptions {
	/** Also scan enabled external mounts (settings toggle). */
	includeExternal: boolean;
	perMount?: number;
	/** Hard cap over all mounts, so a bad mount cannot blow up the payload. */
	total?: number;
}

/** Build the whole index: vault files first, then every indexable mount. */
export async function buildLinkIndex(
	app: App,
	mounts: readonly MountSpec[],
	options: BuildLinkOptions,
): Promise<BuiltLinkIndex> {
	const targets = vaultTargets(app.vault.getFiles() as VaultFileLike[]);
	let truncated = false;
	const total = options.total ?? 15000;
	if (options.includeExternal) {
		for (const mount of mounts) {
			if (!isIndexableMount(mount)) continue;
			if (targets.length >= total) {
				truncated = true;
				break;
			}
			try {
				const scan = await mountTargets(mount, {
					perMount: Math.min(options.perMount ?? 6000, total - targets.length),
				});
				targets.push(...scan.targets);
				truncated = truncated || scan.truncated;
			} catch {
				// A mount that vanished or is unreadable must not break links to
				// everything else.
			}
		}
	}
	return { targets: withStemAliases(targets), truncated };
}
