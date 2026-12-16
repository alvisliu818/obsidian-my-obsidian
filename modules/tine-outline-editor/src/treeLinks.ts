/**
 * Opening a `[[...]]` link that is not a Tine page.
 *
 * The iframe knows link *names* only (see `linkIndex.ts` for the data); this
 * service turns one name into an actual open, through the owner of the file:
 *
 *   - a vault note      → the Tine tab the click came from, in place;
 *   - a vault file      → its normal Obsidian view (image, PDF, editor…);
 *   - an external file  → the virtual tree's own opener, so the file gets the
 *                         editor its mount settings ask for.
 *
 * The index is cached and rebuilt on demand, so a click never waits for a
 * full mount scan once the first build has happened.
 */
import type { App, TFile, WorkspaceLeaf } from "obsidian";
import { TFile as TFileClass } from "obsidian";
import type TineOutlinePlugin from "./main";
import {
	MARKDOWN_EXTENSION,
	buildLinkIndex,
	cleanLinkName,
	resolveTarget,
	toDto,
	type BuiltLinkIndex,
	type LinkTarget,
	type LinkTargetDto,
	type MountSpec,
} from "./linkIndex";

const INDEX_TTL_MS = 20_000;

export interface TreeLinkOpenResult {
	opened: boolean;
	kind?: "note" | "file" | "external";
	reason?: string;
}

export interface TreeLinkOpenOptions {
	sourcePath?: string;
	newTab?: boolean;
	/** The Tine leaf the click came from; used for in-place note navigation. */
	leaf?: WorkspaceLeaf | null;
}

const VIRTUAL_TREE_ALIAS = "obsidian-virtual-tree";
const VIRTUAL_TREE_LEGACY = "obsidian-doc-tree";

/** The slice of virtual-tree this module needs, read structurally. */
export interface VirtualTreeLike {
	settings?: { externalMounts?: MountSpec[] };
	openExternalEntry?: (
		mount: MountSpec,
		node: unknown,
		opts?: { paneMode?: string | boolean },
	) => Promise<void>;
}

/**
 * Runtime lookup, never a static import: the tree sits above this module, and
 * an absent/disabled tree must simply mean "external links cannot open".
 */
export function virtualTree(app: App): VirtualTreeLike | null {
	const table = (app as unknown as { plugins?: { plugins?: Record<string, unknown> } } | null | undefined)
		?.plugins?.plugins;
	const alias = (table?.[VIRTUAL_TREE_ALIAS] ?? table?.[VIRTUAL_TREE_LEGACY]) as
		| VirtualTreeLike
		| undefined;
	if (alias?.openExternalEntry) return alias;
	// The merged host does not register embedded modules in `app.plugins`; the
	// instance lives in its `live` map (same fallback `virtualTreeOf` uses).
	const host = table?.["obsidian-my-obsidian"] as { live?: Map<string, unknown> } | undefined;
	const live = host?.live?.get?.("virtual-tree") as VirtualTreeLike | undefined;
	return live?.openExternalEntry ? live : null;
}

export class TreeLinkService {
	private readonly plugin: TineOutlinePlugin;
	private cache: { builtAt: number; index: BuiltLinkIndex } | null = null;
	private building: Promise<BuiltLinkIndex> | null = null;

	constructor(plugin: TineOutlinePlugin) {
		this.plugin = plugin;
	}

	private get app(): App {
		return this.plugin.app;
	}

	/** Drop the cache: the vault or a mount changed underneath it. */
	invalidate(): void {
		this.cache = null;
	}

	private mounts(): MountSpec[] {
		const list = virtualTree(this.app)?.settings?.externalMounts;
		return Array.isArray(list) ? (list as MountSpec[]) : [];
	}

	/** The whole index, cached for `maxAgeMs`; concurrent callers share one build. */
	async index(maxAgeMs = INDEX_TTL_MS): Promise<BuiltLinkIndex> {
		if (this.cache && Date.now() - this.cache.builtAt < maxAgeMs) return this.cache.index;
		if (this.building) return this.building;
		this.building = (async () => {
			try {
				const index = await buildLinkIndex(this.app, this.mounts(), {
					includeExternal: this.plugin.settings.linkMounts !== false,
				});
				this.cache = { builtAt: Date.now(), index };
				return index;
			} finally {
				this.building = null;
			}
		})();
		return this.building;
	}

	/** What the iframe asks for: names and origins, never absolute paths. */
	async dto(): Promise<{ entries: LinkTargetDto[]; truncated: boolean }> {
		const index = await this.index();
		return { entries: toDto(index.targets), truncated: index.truncated };
	}

	async open(name: string, options: TreeLinkOpenOptions = {}): Promise<TreeLinkOpenResult> {
		const raw = cleanLinkName(name);
		if (!raw) return { opened: false, reason: "empty" };
		// Obsidian's own answerer first: it knows every vault note, attachment
		// and relative spelling, so it stays the authority inside the vault.
		const vaultHit = this.resolveVault(raw, options.sourcePath ?? "");
		if (vaultHit) {
			await this.openVaultFile(vaultHit, options);
			return { opened: true, kind: MARKDOWN_EXTENSION.test(vaultHit.path) ? "note" : "file" };
		}
		const index = await this.index(5_000);
		const target = resolveTarget(index.targets, raw);
		if (!target) return { opened: false, reason: "not-found" };
		if (target.source === "vault") {
			const file = this.app.vault.getAbstractFileByPath(target.path);
			if (!(file instanceof TFileClass)) return { opened: false, reason: "file-gone" };
			await this.openVaultFile(file, options);
			return { opened: true, kind: MARKDOWN_EXTENSION.test(file.path) ? "note" : "file" };
		}
		return this.openExternal(target, options);
	}

	private resolveVault(linktext: string, sourcePath: string): TFile | null {
		try {
			const source = this.plugin.normalizeInputPath(sourcePath);
			const file = this.app.metadataCache.getFirstLinkpathDest(linktext, source);
			return file instanceof TFileClass ? file : null;
		} catch {
			return null;
		}
	}

	private async openVaultFile(file: TFile, options: TreeLinkOpenOptions): Promise<void> {
		const newTab = this.plugin.linkOpensInNewTab(options.newTab === true);
		const sourceLeaf = options.leaf ?? this.plugin.activeTineLeaf();
		if (MARKDOWN_EXTENSION.test(file.path)) {
			if (!newTab && sourceLeaf) {
				await this.plugin.openFileIn(sourceLeaf, file);
				return;
			}
			await this.plugin.openFile(file, newTab);
			return;
		}
		if (!newTab && sourceLeaf) {
			await sourceLeaf.openFile(file);
			this.app.workspace.setActiveLeaf(sourceLeaf, { focus: true });
			return;
		}
		let leaf: WorkspaceLeaf;
		try {
			leaf = newTab ? this.app.workspace.getLeaf("tab") : this.app.workspace.getLeaf(false);
		} catch {
			// No tab group yet: let Obsidian pick a leaf instead of throwing.
			leaf = this.app.workspace.getLeaf(false);
		}
		await leaf.openFile(file);
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		if (newTab) this.app.workspace.revealLeaf(leaf);
	}

	private async openExternal(
		target: LinkTarget,
		options: TreeLinkOpenOptions,
	): Promise<TreeLinkOpenResult> {
		const tree = virtualTree(this.app);
		if (!tree?.openExternalEntry) return { opened: false, reason: "tree-missing" };
		const mount = this.mounts().find((candidate) => candidate.id === target.mount);
		if (!mount) return { opened: false, reason: "mount-missing" };
		const node = {
			name: target.path.split(/[\\/]/).pop() || target.name,
			rel: target.rel ?? "",
			abs: target.path,
			isDir: false,
			children: [] as unknown[],
		};
		// The tree routes by content and its own settings (native editor, block
		// editor, viewer, system app), so a link behaves exactly like a click in
		// the tree panel.
		const newTab = this.plugin.linkOpensInNewTab(options.newTab === true);
		await tree.openExternalEntry(mount, node, newTab ? { paneMode: "tab" } : undefined);
		return { opened: true, kind: "external" };
	}
}
