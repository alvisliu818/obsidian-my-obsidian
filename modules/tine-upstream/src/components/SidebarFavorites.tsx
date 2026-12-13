import { t } from "../i18n";
import { ReferenceDisclosure } from "./ReferenceDisclosure";
// The left sidebar's Favorites list (family 22): one flat run of rows in
// pre-order, indented by depth. The visible index IS `data-row-index`, so a
// drop found by elementFromPoint needs no translation, and a label row and a
// favorite row drag on exactly the same terms.
import { For, Show, createEffect, createResource, createSignal, on, type JSX } from "solid-js";
import { resolveBlockBatched, blockRefTarget } from "../resolveBatch";
import { changed, pageChangeKey } from "../changeKeys";
import { readOr } from "../resourceRead";
import { visibleBody } from "../render/block";
import { formatForPage } from "../document";
import { openPageTarget, replaceActiveRoute, openInNewTab } from "../router";
import { openRouteInOtherPane } from "../panes";
import { openBlockInSidebar, openBlockRefContextMenu } from "../ui";
import { internalLinkAuxClick, internalLinkDest, internalLinkMouseDown } from "../linkGesture";
import {
  addFavoriteGroup, deleteFavoriteGroup, favoritesLayout, moveFavoriteRow,
  renameFavoriteGroup, setFavoriteRowCollapsed,
} from "../favorites";
import { type FavRow, isWithin, itemKind, resolveDrop, visibleRows } from "../favoritesLayout";
import { SidebarTitle } from "./SidebarTitle";
import { pageIcon } from "../pageIconBatch";
import type { PageKind } from "../types";
import { backend } from "../backend";
import { graphEpoch, graphMeta, pageInventoryRev } from "../graphSession";
import { graphOwner, latestOwner, readOwned } from "../owned";
import { allPageNames } from "../pages";
import { pageIdentityKey } from "../pageIdentity";
import { referenceKey } from "../referenceKeys";
import type { PageRow } from "../editor/queryIr";
import { namespaceNode } from "./Namespace";
import { beginRowReorderDrag, rowReorderClickSuppressed, type RowDropTarget } from "./rowReorder";
import "../styles/favorites.css";

/** Nesting step in px; also one pointer "step" right when choosing a depth. */
const INDENT_PX = 16;
/** The page tree is a view over namespaces and `tags::`, not a second
 *  arrangement. Keep it bounded: a malformed or enormous graph must not turn
 *  the sidebar into an unbounded recursive query. */
const MAX_TAG_DEPTH = 8;
const TAGGED_LIMIT = 30;

/** Favorite Tree ordering: `fixed::` first (lower values first), then name. */
function fixedOrder(page: PageRow): number {
  const value = page.properties.find(([key]) => key.toLowerCase() === "fixed")?.[1];
  const parsed = value === undefined ? Number.NaN : Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

/** One page's tagged children, owned like every other graph read. A failed or
 *  stale read is an empty list, never a sidebar crash. */
async function readTaggedChildren(name: string, owners: object, key: string): Promise<PageRow[]> {
  try {
    const owner = latestOwner(owners, key, graphOwner());
    const read = await readOwned(owner, backend().taggedPages(name));
    if (read.kind !== "current" || read.value.anchor !== "page") return [];
    return [...read.value.pages];
  } catch {
    return [];
  }
}

/** One row of a favorite's expanded page tree (the Logseq Favorite Tree
 *  plugin's row): a namespace child or a page tagged with the parent. */
export type TreeRow = {
  name: string;
  kind: PageKind;
  /** What the row shows: the segment below the parent for a namespace child
   *  (the plugin's `displayName`), the full name for a tagged page. */
  label: string;
  /** The plugin's `:block/properties :fixed`; absent sorts last. */
  fixed: number;
};
/** Merge one page's child sources into the Favorite Tree's rows, in the
 *  plugin's order: `fixed::` ascending first, then label. Namespace children
 *  carry the label below their parent (`displayName`); tagged pages show their
 *  full name. A tagged page named below the parent (`name/...`) is already a
 *  namespace row, and a page seen twice is kept once. */
export function mergeChildRows(
  name: string,
  namespaceChildren: readonly { full: string; seg: string; kind?: PageKind }[],
  tagged: readonly PageRow[],
): TreeRow[] {
  const rows: TreeRow[] = [];
  const seen = new Set<string>([pageIdentityKey(name)]);
  const add = (row: TreeRow) => {
    const identity = pageIdentityKey(row.name);
    if (seen.has(identity)) return;
    seen.add(identity);
    rows.push(row);
  };
  for (const child of namespaceChildren) {
    add({ name: child.full, kind: child.kind ?? "page", label: child.seg, fixed: Number.POSITIVE_INFINITY });
  }
  const below = `${pageIdentityKey(name)}/`;
  for (const page of tagged) {
    if (pageIdentityKey(page.name).startsWith(below)) continue;
    add({ name: page.name, kind: page.kind, label: page.name, fixed: fixedOrder(page) });
  }
  return rows
    .sort((left, right) => left.fixed - right.fixed || left.label.localeCompare(right.label))
    .slice(0, TAGGED_LIMIT);
}

/** The Favorite Tree's children of `name`: its namespace descendants (the
 *  plugin's `:block/namespace` children, from the shared page inventory) and
 *  pages tagged with it (`tags::` / the `hierarchyProperty`). */
async function readChildRows(name: string, kind: PageKind, owners: object, key: string): Promise<TreeRow[]> {
  let namespaceChildren: { full: string; seg: string; kind?: PageKind }[] = [];
  try {
    namespaceChildren = namespaceNode(allPageNames(), name)?.children ?? [];
  } catch {
    // The other child sources still load.
  }
  const tagged = await readTaggedChildren(name, owners, key);
  return mergeChildRows(name, namespaceChildren, tagged);
}

/** Alt+Click on an arrow opens or closes a row's WHOLE subtree, like the
 *  plugin's `allExpansionState`: the value is forced on every descendant as it
 *  mounts, so levels that are not loaded yet follow too. */
type AllExpansion = { value: boolean; epoch: number };

/** Expanded favorites survive a restart, per graph, like the plugin's
 *  `expansion-<graph>.json`. */
const TREE_STATE_PREFIX = "tine.favorite-tree.expanded:";
function treeStateKey(): string {
  return `${TREE_STATE_PREFIX}${graphMeta()?.root ?? ""}`;
}
function readTreeExpansion(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(treeStateKey()) ?? "{}");
    return value !== null && typeof value === "object" ? value as Record<string, boolean> : {};
  } catch {
    return {};
  }
}
function writeTreeExpansion(state: Record<string, boolean>): void {
  try {
    localStorage.setItem(treeStateKey(), JSON.stringify(state));
  } catch {
    // Private mode or a full quota: the tree still works, it just forgets.
  }
}

/** A stable id per `allPageNames()` array object. The list is a new array only
 *  when the inventory's page set changes, and reading it here keeps a row's
 *  child resource reactive to the first load and to later names (O(1), no
 *  whole-list scan per favorite). */
const nameListVersions = new WeakMap<readonly string[], number>();
let nextNameListVersion = 0;
function pageNameListVersion(): number {
  const names = allPageNames();
  let version = nameListVersions.get(names);
  if (version === undefined) {
    version = ++nextNameListVersion;
    nameListVersions.set(names, version);
  }
  return version;
}

/** The persisted open/closed state every tree row reads (the plugin keeps one
 *  expansion file per graph; this is the same map in localStorage). */
type ExpansionState = {
  isExpanded: (key: string) => boolean;
  setExpanded: (key: string, next: boolean) => void;
};

/** A page nested under a favorite or another page. Every row loads only its
 *  own direct children; expanding one level never walks the whole graph.
 *  Cycles and repeated pages are cut by the ancestor list. */
function SidebarTreePage(props: {
  row: TreeRow;
  depth: number;
  ancestors: string[];
  isActive: (name: string) => boolean;
  targetName: (name: string, kind: PageKind) => string;
  open: (name: string, kind: PageKind, gesture: "normal" | "sidebar" | "new-tab" | "pane" | "context", point?: { x: number; y: number }) => void;
  expansion: ExpansionState;
  forced?: AllExpansion;
}): JSX.Element {
  const [ownAll, setOwnAll] = createSignal<AllExpansion>();
  const owners = {};
  const name = props.row.name;
  const kind = props.row.kind;
  const expanded = () => props.expansion.isExpanded(name);
  // A forced value from an Alt+Click above applies here, and clears the row's
  // own earlier force so the newest one wins.
  createEffect(on(() => props.forced?.epoch, () => {
    const forced = props.forced;
    if (!forced) return;
    setOwnAll(undefined);
    props.expansion.setExpanded(name, forced.value);
  }));
  const [answer] = createResource(
    () => props.depth >= MAX_TAG_DEPTH
      ? null
      : `${name}\0${changed(referenceKey("tags", name))}\0${changed(pageChangeKey(name))}\0${graphEpoch()}\0${pageInventoryRev()}\0${pageNameListVersion()}`,
    () => readChildRows(name, kind, owners, "favorite-child"),
  );
  const children = () => (answer() ?? [])
    .filter((row) => !props.ancestors.includes(pageIdentityKey(row.name)))
    .slice(0, TAGGED_LIMIT);
  const style = () => ({ "padding-left": `${6 + props.depth * INDENT_PX}px` });
  const open = (gesture: "normal" | "sidebar" | "new-tab" | "pane", point?: { x: number; y: number }) =>
    props.open(name, kind, gesture, point);
  const forced = () => ownAll() ?? props.forced;
  return (
    <>
      <div class="nav-page nav-tag-page" classList={{ active: props.isActive(props.targetName(name, kind)) }}
        style={style()}
        onMouseDown={internalLinkMouseDown}
        onClick={(event) => {
          const dest = internalLinkDest(event);
          open(dest === "sidebar" ? "sidebar" : dest === "background" ? "new-tab" : dest === "pane" ? "pane" : "normal");
        }}
        onAuxClick={(event) => internalLinkAuxClick(event, () => open("new-tab"))}
        onContextMenu={(event) => {
          event.preventDefault();
          props.open(name, kind, "context", { x: event.clientX, y: event.clientY });
        }}
      >
        <Show when={children().length > 0} fallback={<span class="nav-fav-spacer" />}>
          <button type="button" class="nav-fav-tree-toggle nav-fav-tree-toggle-inline" aria-expanded={expanded()}
            aria-label={expanded() ? t("sidebar-favorites-collapse-child-pages") : t("sidebar-favorites-expand-child-pages")}
            onClick={(event) => {
              event.stopPropagation();
              const next = !expanded();
              props.expansion.setExpanded(name, next);
              if (event.altKey) setOwnAll({ value: next, epoch: (ownAll()?.epoch ?? 0) + 1 });
            }}>
            <ReferenceDisclosure class="nav-toggle-caret" collapsed={!expanded()} />
          </button>
        </Show>
        <SidebarTitle icon={pageIcon(name)} pageName={name} text={props.row.label} fullTitle={name}
          clipWithin="#sidebar-favorites-list" />
      </div>
      <Show when={expanded() && children().length > 0}>
        <For each={children()}>
          {(child) => <SidebarTreePage row={child} depth={props.depth + 1}
            ancestors={[...props.ancestors, pageIdentityKey(name)]}
            isActive={props.isActive} targetName={props.targetName} open={props.open}
            expansion={props.expansion} forced={forced()} />}
        </For>
      </Show>
    </>
  );
}

const [dropTarget, setDropTarget] = createSignal<RowDropTarget | null>(null);
const [dropDepth, setDropDepth] = createSignal(0);

/** Resolve a drop at `target` for the row at `from`, over the rows that remain
 *  once the dragged subtree is lifted out. Depth is the dragged row's own
 *  depth plus one level per indent step the pointer moved right of the grab. */
function resolveFor(rows: FavRow[], from: number, target: RowDropTarget) {
  const origin = rows[from];
  const slot = target.index + (target.before ? 0 : 1);
  const kept = rows.map((row, i) => ({ row, i })).filter(({ row }) => !isWithin(row.path, origin.path));
  const restSlot = kept.filter(({ i }) => i < slot).length;
  return resolveDrop(kept.map(({ row }) => row), restSlot, origin.depth + Math.round(target.dx / INDENT_PX));
}

function startDrag(from: number, event: PointerEvent) {
  if ((event.target as HTMLElement | null)?.closest("button, a, input, [contenteditable=\"true\"]")) return;
  const rows = visibleRows(favoritesLayout());
  beginRowReorderDrag(event, "#sidebar-favorites-list .nav-page",
    (target) => {
      if (target) setDropDepth(resolveFor(rows, from, target).depth);
      setDropTarget(target);
    },
    (target) => {
      const { parent, index } = resolveFor(rows, from, target);
      moveFavoriteRow(rows[from].path, parent, index);
    },
    // Touch and pen: hold still to pick a row up, move first and the list scrolls
    // (D-20261019-FT1, the Tabs list's gesture, GH #704). Mouse is unchanged.
    { touchHold: true });
}

/** The favorites tree. `targetName` is used only for the active highlight;
 *  `open` receives the favorite's stored name. Click opens, shift-click opens
 *  in the right sidebar, middle-click opens a new tab. Page favorites may also
 *  expose their Favorite Tree subtree (namespace descendants and `tags::`
 *  pages) through the caret; Alt+Click on the caret opens the whole subtree. */
export function SidebarFavorites(props: {
  isActive: (name: string) => boolean;
  targetName: (name: string, kind: PageKind) => string;
  open: (name: string, kind: PageKind, gesture: "normal" | "sidebar" | "new-tab" | "pane" | "context", point?: { x: number; y: number }) => void;
  onActiveNavigationComplete?: () => void;
}): JSX.Element {
  const [treeExpanded, setTreeExpanded] = createSignal(readTreeExpansion());
  // The graph root is the persisted tree's identity (the plugin keys its
  // expansion file by graph too), so a graph switch reloads the saved state.
  createEffect(on(() => graphMeta()?.root, () => setTreeExpanded(readTreeExpansion()), { defer: true }));
  const setTreeExpansion = (name: string, next: boolean) => {
    setTreeExpanded((prev) => {
      const state = { ...prev, [name]: next };
      writeTreeExpansion(state);
      return state;
    });
  };
  const expansion: ExpansionState = {
    isExpanded: (key) => treeExpanded()[key] ?? false,
    setExpanded: setTreeExpansion,
  };
  return (
    <div id="sidebar-favorites-list">
      <For each={visibleRows(favoritesLayout())}>
        {(row, i) => {
          const [block] = createResource(
            () => row.node.blockId ? `${row.node.blockId}\0${changed(`block:${row.node.blockId}`)}` : null,
            () => resolveBlockBatched(row.node.blockId!),
          );
          const source = () => readOr(block, undefined, "favorite block");
          const dropping = () => dropTarget()?.index === i();
          const rowClass = () => ({ "row-drop-before": dropping() && dropTarget()!.before, "row-drop-after": dropping() && !dropTarget()!.before });
          const style = () => ({
            "padding-inline-start": `${6 + row.depth * INDENT_PX}px`,
            ...(dropping() ? { "--fav-drop-indent": `${6 + dropDepth() * INDENT_PX}px` } : {}),
          });
          const name = row.node.target;
          const kind = row.node.kind ?? itemKind(name ?? "");
          const [allExpansion, setAllExpansion] = createSignal<AllExpansion>();
          const treeOwners = {};
          // Peek one level on mount: the caret is offered only when the
          // favorite actually has a page tree (namespace or tag rows).
          const [treeAnswer] = createResource(
            () => (name !== null && !row.node.blockId
              ? `${name}\0${changed(referenceKey("tags", name))}\0${changed(pageChangeKey(name))}\0${graphEpoch()}\0${pageInventoryRev()}\0${pageNameListVersion()}`
              : null),
            () => readChildRows(name!, kind, treeOwners, "favorite-root"),
          );
          const treeChildren = () => (treeAnswer() ?? [])
            .filter((child) => name === null || pageIdentityKey(child.name) !== pageIdentityKey(name))
            .slice(0, TAGGED_LIMIT);
          const treeOpen = () => name !== null && (treeExpanded()[name] ?? false);
          const treeAvailable = () => name !== null && !row.node.blockId && treeChildren().length > 0;
          const treeToggle = (inline: boolean) => (
            <button type="button" classList={{ "nav-fav-tree-toggle": true, "nav-fav-tree-toggle-inline": inline }}
              aria-expanded={treeOpen()}
              aria-label={treeOpen() ? t("sidebar-favorites-collapse-child-pages") : t("sidebar-favorites-expand-child-pages")}
              title={t("sidebar-favorites-child-pages")}
              onClick={(event) => {
                event.stopPropagation();
                const next = !treeOpen();
                setTreeExpansion(name!, next);
                // Alt+Click: open or close every level below too.
                if (event.altKey) setAllExpansion((prev) => ({ value: next, epoch: (prev?.epoch ?? 0) + 1 }));
              }}>
              <ReferenceDisclosure class="nav-toggle-caret" collapsed={!treeOpen()} />
            </button>
          );
          const toggle = (
            <Show when={row.node.children.length > 0}
              fallback={
                <Show when={treeAvailable()} fallback={<span class="nav-fav-spacer" />}>
                  {treeToggle(true)}
                </Show>
              }>
              <button type="button" class="nav-fav-group-toggle" aria-expanded={!row.node.collapsed}
                aria-label={row.node.collapsed ? t("sidebar-favorites-expand") : t("sidebar-favorites-collapse")}
                onClick={() => setFavoriteRowCollapsed(row.path, !row.node.collapsed)}>
                <ReferenceDisclosure class="nav-toggle-caret" collapsed={!!row.node.collapsed} />
              </button>
            </Show>
          );
          if (name === null && !row.node.blockId) return (
            <div class="nav-page nav-fav-group" data-row-index={i()} classList={rowClass()} style={style()}
              onPointerDown={(e) => startDrag(i(), e)}>
              {toggle}
              <input class="nav-fav-group-name" size={Math.max(row.node.raw.length, 4)} value={row.node.raw}
                aria-label={t("sidebar-favorites-rename-group", { groupName: String(row.node.raw) })}
                onChange={(e) => renameFavoriteGroup(row.path, e.currentTarget.value)} />
              {/* Deleting a group keeps its favorites (they move up), so no confirm. */}
              <button type="button" class="nav-fav-group-delete" title={t("sidebar-favorites-delete-this-group-what-it-holds-moves-up")}
                aria-label={t("sidebar-favorites-delete-group", { groupName: String(row.node.raw) })} onClick={() => deleteFavoriteGroup(row.path)}>×</button>
            </div>
          );
          const title = () => row.node.blockId ? (source()?.blocks[0] ? visibleBody(source()!.blocks[0].raw, formatForPage(source()!.page)).join(" ") : row.node.blockId) : name!;
          const open = (gesture: "normal" | "sidebar" | "new-tab" | "pane" | "context", point?: { x: number; y: number }) => {
            if (!row.node.blockId) { props.open(name!, kind, gesture, point); return; }
            const group = source();
            if (!group) return;
            const target = blockRefTarget(row.node.blockId, group);
            const route = { kind: "page" as const, name: target.page, pageKind: target.pageKind, block: target.uuid, ...(target.path ? { path: target.path } : {}) };
            if (gesture === "sidebar") openBlockInSidebar(target);
            else if (gesture === "new-tab") openInNewTab(route);
            else if (gesture === "pane") openRouteInOtherPane(route);
            else if (gesture === "context" && point) openBlockRefContextMenu(point.x, point.y, target.uuid, target.page, target.pageKind, target.path);
            else { openPageTarget(route); replaceActiveRoute(route); props.onActiveNavigationComplete?.(); }
          };
          return (
            <>
              <div class="nav-page" data-row-index={i()} classList={{ active: name !== null && props.isActive(props.targetName(name, kind)), ...rowClass() }}
                style={style()}
                onPointerDown={(e) => startDrag(i(), e)}
                onMouseDown={internalLinkMouseDown}
                onClick={(e) => {
                  if (rowReorderClickSuppressed()) return;
                  const dest = internalLinkDest(e);
                  open(dest === "sidebar" ? "sidebar" : dest === "background" ? "new-tab" : dest === "pane" ? "pane" : "normal");
                }}
                onAuxClick={(e) => internalLinkAuxClick(e, () => open("new-tab"))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  open("context", { x: e.clientX, y: e.clientY });
                }}
              >
                {toggle}
                {/* ⭐ via EmojiText: WebKitGTK's Skia COLRv1 path crashes painting a
                    raw color-emoji glyph on hardened libstdc++ (#29). */}
                <SidebarTitle icon={name ? pageIcon(name) || "⭐" : "⭐"} pageName={name ?? undefined} text={title()} fullTitle={title()}
                  clipWithin="#sidebar-favorites-list" />
                <Show when={row.node.children.length > 0 && treeAvailable()}>
                  {treeToggle(false)}
                </Show>
              </div>
              <Show when={treeOpen() && treeChildren().length > 0}>
                <For each={treeChildren()}>
                  {(child) => <SidebarTreePage row={child} depth={row.depth + 1}
                    ancestors={[pageIdentityKey(name!)]}
                    isActive={props.isActive} targetName={props.targetName} open={props.open}
                    expansion={expansion} forced={allExpansion()} />}
                </For>
              </Show>
            </>
          );
        }}
      </For>
      <button type="button" class="nav-fav-add-group" onClick={() => addFavoriteGroup()}>{t("sidebar-favorites-new-group")}</button>
    </div>
  );
}
