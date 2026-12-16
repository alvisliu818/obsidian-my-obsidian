/**
 * `[[...]]` links that point at files Tine's own graph does not contain.
 *
 * Tine answers a page link from its inventory (the vault's Markdown). Anything
 * else — a PDF attachment, a source file, a note inside an external mount —
 * renders as a "missing page" and opens a blank page. The host already knows
 * every such file (`src/linkIndex.ts`); this module makes three things line up
 * inside the iframe, without touching the vendored app:
 *
 *   1. rendering — a link whose target exists in the host index is marked
 *      `data-vt-link`, so the missing-page styling no longer applies;
 *   2. completion — `backend().quickSwitch` (the one function behind `[[`
 *      completion) is wrapped to merge those file names into Tine's own rows;
 *   3. opening — a capture-phase click on such a link asks the host to open
 *      the real file, and falls back to Tine's own `openPage` when it cannot.
 *
 * Everything is additive: an ordinary page link keeps Tine's exact behaviour,
 * because it never carries `data-vt-link` and is never intercepted.
 */
import { backend } from "@tine/backend";
import { fuzzyScore } from "@tine/editor/autocomplete";
import { pageIdentityKey } from "@tine/pageIdentity";
import { openPage } from "@tine/router";
import type { PageEntry } from "@tine/types";
import { onHostEvent, rpc } from "./rpc";

interface TreeTarget {
	name: string;
	source: "vault" | "external";
	origin: string;
	ext: string;
	alias?: boolean;
}

const INDEX_TTL_MS = 20_000;
const INDEX_RETRY_MS = 8_000;
const INDEX_PREFETCH_DELAY_MS = 1500;
const MAX_MERGED_ROWS = 8;

let targets: TreeTarget[] = [];
let byKey = new Map<string, TreeTarget>();
let byFold = new Map<string, TreeTarget>();
let builtAt = 0;
let lastRetry = 0;
let refreshTimer = 0;
let loading: Promise<void> | null = null;
let installed = false;

/** Same folding Obsidian applies to file names, for the click-path fallback. */
function fold(name: string): string {
	return String(name ?? "")
		.normalize("NFC")
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "")
		.replace(/\s+/g, " ")
		.toLowerCase();
}

function identityOf(name: string): string {
	try {
		return pageIdentityKey(name);
	} catch {
		// Before the parser settles the WASM key is unavailable; folding is a
		// close enough stand-in for the handful of links already on screen.
		return fold(name);
	}
}

function indexOf(entries: TreeTarget[]): void {
	targets = entries;
	byKey = new Map();
	byFold = new Map();
	for (const target of entries) {
		const key = identityOf(target.name);
		if (!byKey.has(key)) byKey.set(key, target);
		const folded = fold(target.name);
		if (!byFold.has(folded)) byFold.set(folded, target);
	}
	builtAt = Date.now();
	paint(document);
}

/** Pull the host index; concurrent callers share one request. */
function ensureIndex(maxAgeMs = INDEX_TTL_MS): Promise<void> {
	if (targets.length && Date.now() - builtAt < maxAgeMs) return Promise.resolve();
	if (loading) return loading;
	loading = (async () => {
		try {
			const result = await rpc<{ entries?: TreeTarget[] }>("links.index");
			indexOf(Array.isArray(result?.entries) ? result.entries : []);
		} catch (error) {
			console.error("tine tree links: index unavailable", error);
		} finally {
			loading = null;
		}
	})();
	return loading;
}

/** Rebuild soon, once, no matter how many change notices arrive at once. */
function scheduleIndexRefresh(delay = 600): void {
	if (refreshTimer) return;
	refreshTimer = window.setTimeout(() => {
		refreshTimer = 0;
		void ensureIndex(0);
	}, delay);
}

// ------------------------------------------------------------- completion

/** Is the caret inside a `#tag` trigger rather than a `[[page` one? */
function inTagTrigger(): boolean {
	const selection = document.getSelection();
	if (!selection || !selection.isCollapsed) return false;
	const node = selection.anchorNode;
	if (!node || node.nodeType !== Node.TEXT_NODE) return false;
	const before = (node.nodeValue ?? "").slice(0, selection.anchorOffset);
	return before.lastIndexOf("#") > before.lastIndexOf("[[");
}

function pageEntry(target: TreeTarget): PageEntry {
	return { name: target.name, kind: "page", date_key: null, path: "" };
}

/** Merge file names into Tine's own completion rows, best match first. */
function mergeCompletions(base: PageEntry[], query: string, limit: number): PageEntry[] {
	if (!targets.length) return base;
	const taken = new Set(base.map((page) => identityOf(page.name)));
	const scored: Array<{ score: number; target: TreeTarget }> = [];
	for (const target of targets) {
		if (taken.has(identityOf(target.name))) continue;
		const score = fuzzyScore(query, target.name);
		if (score > 0) scored.push({ score, target });
	}
	if (!scored.length) return base;
	scored.sort((left, right) => right.score - left.score || left.target.name.length - right.target.name.length);
	const room = Math.max(0, Math.min(MAX_MERGED_ROWS, limit - base.length));
	const extra = scored.slice(0, room).map(({ target }) => pageEntry(target));
	return extra.length ? [...base, ...extra] : base;
}

type QuickSwitch = (
	query: string,
	limit: number,
	editor?: { pageName: string; blockId: string; originalRaw: string; session?: string },
	transliteration?: boolean,
) => Promise<PageEntry[]>;

function patchQuickSwitch(): void {
	const instance = backend() as unknown as { quickSwitch?: QuickSwitch };
	const original = instance.quickSwitch;
	if (typeof original !== "function") return;
	// The browser backend is a Proxy that documents member override by
	// assignment, which is exactly the seam this needs (no vendor edit).
	instance.quickSwitch = async (query, limit, editor, transliteration) => {
		const base = await original.call(instance, query, limit, editor, transliteration);
		const text = String(query ?? "").trim();
		// A tag completion is a different namespace: a file name there would
		// just insert `#report.pdf`.
		if (!text || inTagTrigger()) return base;
		await ensureIndex();
		return mergeCompletions(base, text, limit || 100);
	};
}

// ------------------------------------------------------------------ clicks

function cleanRefName(raw: string): string {
	let text = String(raw ?? "").trim();
	if (text.startsWith("[[") && text.endsWith("]]")) text = text.slice(2, -2).trim();
	const pipe = text.indexOf("|");
	if (pipe >= 0) text = text.slice(0, pipe).trim();
	const subpath = text.search(/[#^]/);
	if (subpath >= 0) text = text.slice(0, subpath).trim();
	return text;
}

function anchorOf(node: EventTarget | null): HTMLElement | null {
	const element = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
	// Only actual page links: `a.tag`, `.block-ref` and `.page-breadcrumb-block`
	// also carry `data-ref`, but they are not pages (tag / block navigation).
	const host =
		element?.closest?.(
			"a.page-ref, button.reference-page, .reference-page, a.crumb-page, a.page-breadcrumb-page",
		) ?? null;
	return host instanceof HTMLElement ? host : null;
}

function lookupIndex(key: string): TreeTarget | null {
	if (!key) return null;
	return byKey.get(key) ?? byKey.get(identityOf(key)) ?? byFold.get(fold(key)) ?? null;
}

function indexedTargetOf(anchor: HTMLElement): TreeTarget | null {
	const ref = anchor.getAttribute("data-ref") ?? "";
	const hit = lookupIndex(ref);
	if (hit) return hit;
	const label = cleanRefName(anchor.textContent ?? "");
	return lookupIndex(label);
}

function targetOf(anchor: HTMLElement): TreeTarget | null {
	const hit = indexedTargetOf(anchor);
	if (hit) return hit;
	// Tine's `data-ref` on page references is the canonical page identity; the
	// visible text may be an Obsidian alias (`[[note|alias]]`), an icon, or
	// bracketed. Resolve from `data-ref` first so aliased vault links reach the
	// host instead of falling back to Tine's in-frame router.
	const ref = cleanRefName(anchor.getAttribute("data-ref") ?? "");
	const label = ref || cleanRefName(anchor.textContent ?? "");
	if (!label) return null;
	// 库内普通页：宿主索引里没有它也算一个目标，交给 Obsidian 开标签页。
	return { name: label, source: "vault", origin: "", ext: "md" };
}

/** Only links the host index claims are ours; every other link is Tine's. */
function claimable(anchor: HTMLElement): boolean {
	return anchor.hasAttribute("data-vt-link") || anchor.hasAttribute("data-missing-page");
}

/** 库内页链接也归宿主：点它开 Obsidian 标签页，不在帧内跳转。 */
function pageRefOf(anchor: HTMLElement): boolean {
	// Tine 的页链接形态：正文 `a.page-ref`、面包屑 `.crumb-page`、
	// 以及「未链接引用」面板里渲染的 `button.reference-page`。
	return (
		anchor.classList.contains("page-ref") ||
		anchor.classList.contains("reference-page") ||
		anchor.classList.contains("crumb-page") ||
		anchor.classList.contains("page-breadcrumb-page")
	);
}

async function openTreeTarget(target: TreeTarget, modifierNewTab: boolean): Promise<void> {
	// 宿主按设置决定新标签页还是原标签页；Ctrl/Cmd/Shift 始终新标签页。
	try {
		const opened = await rpc<{ opened?: boolean }>("page.openTab", { name: target.name, newTab: modifierNewTab });
		if (opened?.opened) return;
	} catch (error) {
		void rpc("page.diag", { line: `page.openTab rejected ${String((error as Error)?.message ?? error)}` }).catch(() => undefined);
	}
	try {
		const result = await rpc<{ opened?: boolean }>("links.open", { name: target.name, newTab: modifierNewTab });
		if (result?.opened) return;
	} catch (error) {
		console.error("tine tree links: open failed", error);
	}
	// 宿主打不开时才回落 Tine 的 openPage，避免死链。
	openPage(target.name);
}

function onClick(event: MouseEvent): void {
	// 无条件记录一次点击落点：坐标是否命中链接、链接长什么样，靠这条判定。
	const raw = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
	void rpc("page.diag", {
		line: `rawclick tag=${raw ? raw.tagName : "none"} cls=${raw ? String(raw.className).slice(0, 40) : ""} html=${raw ? raw.outerHTML.slice(0, 70) : ""}`,
	}).catch(() => undefined);
	const anchor = anchorOf(event.target);
	if (!anchor) return;
	const target = targetOf(anchor);
	// 点击诊断：判定拦截是否生效、锚点长什么样。
	void rpc("page.diag", {
		line: `click class=${anchor.className.slice(0, 40)} target=${target ? target.name : "none"} html=${anchor.outerHTML.slice(0, 60)}`,
	}).catch(() => undefined);
	if (!target) return;
	if (!claimable(anchor) && !pageRefOf(anchor)) return;
	event.preventDefault();
	event.stopPropagation();
	event.stopImmediatePropagation();
	void openTreeTarget(target, event.metaKey || event.ctrlKey || event.shiftKey);
}

function onAuxClick(event: MouseEvent): void {
	if (event.button !== 1) return;
	onClick(event);
}

// ------------------------------------------------------------------- paint

/** Mark the anchors whose target the host knows, so they render as real links. */
function paint(root: ParentNode): void {
	const anchors = root.querySelectorAll?.("a.page-ref[data-missing-page]:not([data-vt-link])");
	if (!anchors) return;
	let unmatched = 0;
	for (const anchor of anchors) {
		const target = indexedTargetOf(anchor as HTMLAnchorElement);
		if (target) {
			anchor.setAttribute("data-vt-link", "");
			anchor.setAttribute("data-vt-source", target.source);
			if (target.origin) anchor.setAttribute("title", `${target.origin} · ${target.name}`);
		} else {
			unmatched += 1;
		}
	}
	// A link that is missing here may just be newer than the index (a file
	// dropped into the vault while this tab was open). Retry a rebuild, but at
	// most every few seconds, and never from a paint the rebuild itself caused.
	if (unmatched && !loading && Date.now() - builtAt > INDEX_RETRY_MS && Date.now() - lastRetry > INDEX_RETRY_MS) {
		lastRetry = Date.now();
		scheduleIndexRefresh(300);
	}
}

function watchDom(): void {
	// Tine re-renders a block on every keystroke; a batch per mutation tick keeps
	// the sweep cheap while never leaving a link half-styled.
	let scheduled = false;
	const observer = new MutationObserver(() => {
		if (scheduled) return;
		scheduled = true;
		queueMicrotask(() => {
			scheduled = false;
			if (targets.length) paint(document);
		});
	});
	observer.observe(document.body, { childList: true, subtree: true });
}

/**
 * Install once, after the parser is up (the identity key and the host index
 * both need it). Safe to call before the graph has loaded — the DOM watcher
 * paints links as they appear.
 */
export function installTreeLinks(): void {
	if (installed) return;
	installed = true;
	patchQuickSwitch();
	document.addEventListener("click", onClick, true);
	document.addEventListener("auxclick", onAuxClick, true);
	watchDom();
	onHostEvent((name) => {
		if (name !== "links.changed") return;
		// The host saw the vault change; rebuild on the next use (and repaint
		// whatever is already on screen).
		scheduleIndexRefresh();
	});
	// Off the startup path: the first `[[` should not pay for the mount scan.
	window.setTimeout(() => void ensureIndex(0), INDEX_PREFETCH_DELAY_MS);
}

