import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, useContext, type JSX } from "solid-js";
import { t } from "../i18n";
import { PaneContext, focusedRouter, openRouteInOtherPane } from "../panes";
import {
  blockRef, expandAncestors, formatForBlock, node as docNode, selectedIds, singleSelectedId,
} from "../document";
import { activeSurface, editingId, editingSurface } from "../editorController";
import { openPageTargetInNewTab, pageTargetFromBlockRef, type PageTarget } from "../router";
import { openPageInSidebar } from "../ui";
import { internalLinkAuxClick, internalLinkDest, internalLinkMouseDown } from "../linkGesture";
import { PageIcon } from "./PageIcon";
import { pageIcon } from "../pageIconBatch";
import { InlineText } from "../render/inline";
import { EmojiText } from "../render/emoji";
import { facetsOf } from "../render/facets";
import { breadcrumbAutoExpand, breadcrumbHeadingsOnly, breadcrumbPanelHeight, breadcrumbPanelWidth, breadcrumbScrollExpandedToLeft, breadcrumbSticky } from "../breadcrumbSettings";
import { breadcrumbLabel, breadcrumbPath } from "../breadcrumbPath";
import { FloatingPortal } from "./FloatingPortal";
import { revealOutlineBlock } from "../outlineViewport";
import { useOwnerWindow } from "../windowRealm";
import { backend } from "../backend";
import { pageIdentityKey } from "../pageIdentity";
import type { PageKind } from "../types";
import type { PageRow } from "../editor/queryIr";
import "../styles/breadcrumb.css";

const MENU_LIMIT = 20;
/** Fallback width for the first measurement before layout; the setting supplies
 *  the real width and the CSS `min()` caps it to the viewport. */
const MENU_WIDTH = 560;
const HOVER_DELAY_MS = 400;
const SUBMENU_DELAY_MS = 400;
/** Grace period after the pointer leaves the panel or the crumb bar, so the
 *  4px gap between a crumb and the panel it opens does not close it mid-move. */
const LEAVE_DELAY_MS = 200;

/** One node of the vertical breadcrumb tree. A popup may hang under a row of
 *  the level above; it is rendered inside the same panel, indented under that
 *  row, never in a separate side-by-side panel. */
type PopupItem =
  | { kind: "block"; id: string }
  | { kind: "page"; name: string; pageKind: PageKind; label: string; tags: string[] };
type Menu = {
  items: PopupItem[];
  active: string | null;
};


/** The page's block path: page → root → … → the focused/selected block.
 *  Hovering a crumb opens one vertical tree with that block's siblings. Every
 *  row that owns children carries a ▸ that expands them in place, indented
 *  below the row; hover also opens a branch after a beat. Clicking a crumb
 *  scrolls to the block and makes it the trail's last level; clicking a row's
 *  text scrolls to it and returns the trail to the caret. Nothing here selects
 *  or edits. */
export function PageBreadcrumb(props: {
  pageName: string;
  pageLabel: string;
  pageTarget: PageTarget;
  roots: readonly string[];
  surface: string;
  /** The page's outline element. Supplied by PageSection so a crumb scrolls
   *  within this page instead of navigating to a zoomed route. */
  within?: () => Element | null;
  /** Page-level properties from the opening pre-block; the page crumb lists
   *  pages whose `tags::` shares a value with this page. */
  pageProperties?: readonly { key: string; value: string }[];
}): JSX.Element {
  const pane = useContext(PaneContext);
  const router = pane?.router ?? focusedRouter();
  const owner = useOwnerWindow();
  const [menu, setMenu] = createSignal<Menu | null>(null);
  /** Branches the person opened by hover or arrow, keyed by block row. The
   *  map, rather than one open chain, lets two sibling branches stay open at
   *  the same time; only an explicit collapse, closing the menu, outside click,
   *  Escape or navigation removes them. */
  const [expanded, setExpanded] = createSignal<Record<string, PopupItem[]>>({});
  /** The block a crumb click made the trail's end. It lasts until the caret
   *  moves elsewhere or a menu row's text is clicked. */
  const [focal, setFocal] = createSignal<string | null>(null);
  let menuEl: HTMLElement | undefined;
  let menuAnchor: HTMLElement | undefined;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let expandToken = 0;
  let scrollRaf: number | null = null;
  let relatedCache: { key: string; time: number; items: PopupItem[] } | null = null;

  const currentId = createMemo(() => {
    const edited = editingId();
    if (edited && docNode(edited)?.page === props.pageName) {
      const surface = editingSurface() ?? activeSurface();
      if (surface === null || surface === undefined || surface === props.surface) return edited;
    }
    // A selection is a subtree closure on this line: its single root is the
    // block the person pointed at, while the closure also holds descendants.
    const single = singleSelectedId();
    if (single && docNode(single)?.page === props.pageName) return single;
    for (const id of selectedIds()) {
      if (docNode(id)?.page === props.pageName) return id;
    }
    return null;
  });

  /** The block the trail ends at: the crumb the person clicked, otherwise
   *  whatever the caret or selection points at. */
  const anchorId = createMemo(() => {
    const drilled = focal();
    if (drilled && docNode(drilled)?.page === props.pageName) return drilled;
    return currentId();
  });

  /** Root first, current block last. A block from another page (a stale
   *  selection after navigation) contributes nothing. */
  const path = createMemo(() => breadcrumbPath(props.pageName, anchorId()));

  const label = breadcrumbLabel;

  /** The one parser-owned heading fact. An ATX prefix or `heading:: N` lands in
   *  `heading_level`; `heading:: true` is `headingAuto` and takes its level from
   *  the block's depth. Either makes the block a heading, and the popup never
   *  re-recognizes the syntax itself. */
  const isHeading = (id: string) => {
    const node = docNode(id);
    if (!node) return false;
    const facets = facetsOf(node.raw, formatForBlock(id));
    return facets.headingLevel !== null || facets.headingAuto;
  };

  const siblings = (id: string): string[] => {
    const node = docNode(id);
    if (!node) return [];
    const parent = node.parent;
    const list = parent ? docNode(parent)?.children ?? [] : props.roots;
    const visible = breadcrumbHeadingsOnly() ? list.filter(isHeading) : list;
    return windowAround(visible, id, MENU_LIMIT);
  };

  const childrenOf = (id: string | null): string[] => {
    const list = id === null ? [...props.roots] : [...(docNode(id)?.children ?? [])];
    const visible = breadcrumbHeadingsOnly() ? list.filter(isHeading) : list;
    return visible.slice(0, MENU_LIMIT);
  };

  const blockItems = (ids: string[]): PopupItem[] => ids.map((id) => ({ kind: "block", id }));

  /** The page's own `tags::` value, from the opening pre-block properties. */
  const pageTags = (): string[] => {
    for (const entry of props.pageProperties ?? []) {
      if (entry.key.toLowerCase() === "tags") return extractTags(entry.value);
    }
    return [];
  };

  /** The reference plugin's page-crumb menu: pages whose `tags::` shares a
   *  value with this page, each labelled with the shared tags. There is no
   *  cheaper index for the intersection, so each tag is queried once and the
   *  result is cached per page/tag set while its crumb is in use. */
  const relatedPages = async (): Promise<PopupItem[]> => {
    const tags = pageTags();
    const cacheKey = `${props.pageName}\0${tags.join("\0")}`;
    if (relatedCache?.key === cacheKey && Date.now() - relatedCache.time < 10_000) return relatedCache.items;
    if (tags.length === 0) {
      relatedCache = { key: cacheKey, time: Date.now(), items: [] };
      return [];
    }
    const pages = new Map<string, Extract<PopupItem, { kind: "page" }>>();
    for (const tag of tags.slice(0, 8)) {
      try {
        const result = await backend().taggedPages(tag);
        if (result.anchor !== "page") continue;
        for (const row of result.pages as PageRow[]) {
          if (pageIdentityKey(row.name) === pageIdentityKey(props.pageName)) continue;
          const value = row.properties.find(([name]) => name.toLowerCase() === "tags")?.[1] ?? "";
          const shared = extractTags(value).filter((candidate) =>
            tags.some((name) => name.toLowerCase() === candidate.toLowerCase()));
          const id = pageIdentityKey(row.name);
          const existing = pages.get(id);
          if (existing) {
            for (const name of shared) {
              if (!existing.tags.some((tagName) => tagName.toLowerCase() === name.toLowerCase())) {
                existing.tags.push(name);
              }
            }
          } else {
            pages.set(id, { kind: "page", name: row.name, pageKind: row.kind, label: row.name, tags: shared });
          }
        }
      } catch {
        // A failed tag read hides some related pages; it never breaks the bar.
      }
    }
    const items: PopupItem[] = [...pages.values()].slice(0, MENU_LIMIT);
    relatedCache = { key: cacheKey, time: Date.now(), items };
    return items;
  };

  const clearTimers = () => {
    if (showTimer !== undefined) clearTimeout(showTimer);
    showTimer = undefined;
  };

  const cancelClose = () => {
    if (leaveTimer !== undefined) clearTimeout(leaveTimer);
    leaveTimer = undefined;
  };

  /** The pointer left the panel (or the bar, heading nowhere near it): close
   *  after a beat. Entering either surface again cancels the pending close,
   *  so sliding off a crumb and into the panel it opened keeps it alive. */
  const closeSoon = () => {
    cancelClose();
    if (!menu()) return;
    leaveTimer = setTimeout(() => {
      leaveTimer = undefined;
      // A missed enter/leave pair must not shut a panel the pointer sits on.
      if (menuEl?.matches(":hover")) return;
      closeAll();
    }, LEAVE_DELAY_MS);
  };

  const closeAll = () => {
    clearTimers();
    cancelClose();
    if (scrollRaf !== null) { cancelAnimationFrame(scrollRaf); scrollRaf = null; }
    expandToken++;
    menuEl = undefined;
    menuAnchor = undefined;
    setMenu(null);
    setExpanded({});
  };

  /** The tree is one panel pinned under the crumb that opened it. It grows
   *  downward; there is no side-by-side placement to calculate. */
  const positionMenu = () => {
    const element = menuEl;
    const anchor = menuAnchor;
    if (!element || !anchor || !menu()) return;
    if (!anchor.isConnected) { closeAll(); return; }
    const rect = anchor.getBoundingClientRect();
    const width = element.offsetWidth || MENU_WIDTH;
    const maxLeft = Math.max(8, owner.innerWidth - width - 8);
    const left = Math.max(8, Math.min(rect.left, maxLeft));
    let top = rect.bottom + 4;
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    const height = element.offsetHeight;
    if (height && top + height + 8 > owner.innerHeight) {
      top = Math.max(8, owner.innerHeight - height - 8);
      element.style.top = `${top}px`;
    }
  };

  /** Open a fresh tree under a crumb. A crumb that is already the menu's
   *  anchor is left alone, so moving into and out of the panel does not lose
   *  branches the person opened. */
  const openMenu = (spec: { anchor: HTMLElement; items: PopupItem[]; active?: string | null }) => {
    if (spec.items.length === 0) return;
    clearTimers();
    expandToken++;
    menuAnchor = spec.anchor;
    setExpanded({});
    setMenu({ items: spec.items.slice(0, MENU_LIMIT), active: spec.active ?? null });
    requestAnimationFrame(positionMenu);
  };

  const hoverOpen = (
    anchor: HTMLElement,
    items: PopupItem[] | (() => Promise<PopupItem[]>),
    active: string | null,
  ) => {
    cancelClose();
    if (menu() && menuAnchor === anchor) {
      if (showTimer !== undefined) clearTimeout(showTimer);
      showTimer = undefined;
      return;
    }
    if (showTimer !== undefined) clearTimeout(showTimer);
    const token = ++expandToken;
    showTimer = setTimeout(async () => {
      showTimer = undefined;
      const resolved = typeof items === "function" ? await items() : items;
      if (token !== expandToken) return;
      openMenu({ anchor, items: resolved, active });
    }, HOVER_DELAY_MS);
  };

  /** Hovering a row with children opens that branch in place. Other branches
   *  stay open; only the row's own ▸ or closing the menu collapses it. */
  const hoverRow = (_level: number, id: string) => {
    if (!breadcrumbAutoExpand()) return;
    const key = `block:${id}`;
    if (showTimer !== undefined) clearTimeout(showTimer);
    showTimer = undefined;
    expandToken++;
    if (expanded()[key] !== undefined) return;
    if (childrenOf(id).length === 0) return;
    const token = ++expandToken;
    showTimer = setTimeout(() => {
      showTimer = undefined;
      if (token !== expandToken || !menu() || !breadcrumbAutoExpand()) return;
      const children = blockItems(childrenOf(id));
      if (children.length === 0) return;
      setExpanded((current) => ({ ...current, [key]: children }));
      requestAnimationFrame(positionMenu);
    }, SUBMENU_DELAY_MS);
  };

  /** Align a row's start with the panel's left edge after its branch opens, so
   *  the new children are reachable without hunting for the horizontal scroll. */
  const scrollRowToLeft = (id: string) => {
    if (!breadcrumbScrollExpandedToLeft()) return;
    const menu = menuEl;
    const row = [...(menu?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [])].find((candidate) => candidate.dataset.rowId === id);
    if (!menu || !row) return;
    const left = Math.max(0, row.offsetLeft - 2);
    if (typeof menu.scrollTo === "function") menu.scrollTo({ left, behavior: "smooth" });
    else menu.scrollLeft = left;
  };

  /** The disclosure arrow expands or collapses that branch without changing
   *  the breadcrumb trail, and without touching any other open branch. */
  const toggleRow = (_level: number, id: string) => {
    const key = `block:${id}`;
    clearTimers();
    expandToken++;
    if (expanded()[key] !== undefined) {
      setExpanded((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      requestAnimationFrame(positionMenu);
      return;
    }
    const children = blockItems(childrenOf(id));
    if (children.length === 0) return;
    setExpanded((current) => ({ ...current, [key]: children }));
    requestAnimationFrame(() => {
      positionMenu();
      scrollRowToLeft(id);
    });
  };

  /** Reference-plugin behaviour: reveal collapsed ancestors, scroll the
   *  existing page to the block, flash it, and leave selection/edit state
   *  alone. PageSection supplies its outline; without one (component tests /
   *  unusual hosts) fall back to the router's block navigation. */
  const jump = (id: string) => {
    closeAll();
    setFocal(null);
    const scope = props.within?.() ?? null;
    if (!scope) {
      const ref = blockRef(id);
      if (ref) router.openPageAtBlock({ ...pageTargetFromBlockRef(ref), block: id });
      return;
    }
    expandAncestors(id);
    let tries = 0;
    const reveal = () => {
      revealOutlineBlock(id, scope);
      const element = scope.querySelector<HTMLElement>(`.ls-block[data-block-id="${id}"]`);
      if (!element) {
        if (tries++ < 20) setTimeout(reveal, 50);
        return;
      }
      element.scrollIntoView({ block: "center", behavior: "smooth" });
      element.classList.add("block-flash");
      setTimeout(() => element.classList.remove("block-flash"), 1200);
    };
    reveal();
  };

  /** Clicking a crumb selects that level as the trail's end, like the
   *  reference plugin's selectBlock; its ▸ then offers the next level. */
  const focusCrumb = (id: string) => {
    jump(id);
    setFocal(id);
  };

  const openPageTargetAt = (target: PageTarget, event: MouseEvent) => {
    closeAll();
    setFocal(null);
    const dest = internalLinkDest(event);
    if (dest === "sidebar") openPageInSidebar(target);
    else if (dest === "background") openPageTargetInNewTab(target);
    else if (dest === "pane") openRouteInOtherPane({ kind: "page", ...target });
    else router.openPageTarget(target);
  };

  const openPage = (event: MouseEvent) => openPageTargetAt(props.pageTarget, event);

  const activeId = () => menu()?.active ?? currentId();
  const branchFor = (id: string) => expanded()[`block:${id}`];

  /** One vertical tree, rooted in the only visible panel. Each expanded branch
   *  is a group nested directly below its row; sibling branches stay open. */
  function renderPopup(items: PopupItem[], level: number, nested: boolean): JSX.Element {
    return (
      <div class={nested ? "page-breadcrumb-tree-group" : "page-breadcrumb-tree-root"}
        data-level={level}>
        <For each={items}>
          {(item) => renderItem(item, level)}
        </For>
      </div>
    );
  }

  function renderItem(item: PopupItem, level: number): JSX.Element {
    if (item.kind === "page") {
      return (
        <div class="page-breadcrumb-menu-row" data-depth={level}>
          <span class="page-breadcrumb-menu-caret-spacer" aria-hidden="true" />
          <button type="button" role="treeitem" class="page-breadcrumb-menu-item page-breadcrumb-menu-page"
            title={item.label}
            onClick={(event) => openPageTargetAt({ name: item.name, pageKind: item.pageKind }, event)}>
            <span class="page-breadcrumb-menu-label"><EmojiText text={item.label} /></span>
            <Show when={item.tags.length > 0}>
              <span class="page-breadcrumb-menu-tags">
                {item.tags.map((tag) => `#${tag}`).join(" ")}
              </span>
            </Show>
          </button>
        </div>
      );
    }
    const open = () => branchFor(item.id);
    return (
      <>
        <div class="page-breadcrumb-menu-row" data-depth={level} data-row-id={item.id}
          onPointerEnter={() => hoverRow(level, item.id)}>
          <Show when={childrenOf(item.id).length > 0}
            fallback={<span class="page-breadcrumb-menu-caret-spacer" aria-hidden="true" />}>
            <button type="button" class="page-breadcrumb-menu-next"
              title={t("page-breadcrumb-next-level")}
              aria-label={t("page-breadcrumb-next-level")}
              aria-expanded={open() !== undefined}
              onClick={(event) => {
                event.stopPropagation();
                toggleRow(level, item.id);
              }}>
              <span aria-hidden="true">▸</span>
            </button>
          </Show>
          <button type="button" role="treeitem" class="page-breadcrumb-menu-item"
            classList={{ current: item.id === activeId() }}
            title={label(item.id)}
            onClick={() => jump(item.id)}>
            <InlineText text={label(item.id)} format={formatForBlock(item.id)} />
          </button>
        </div>
        <Show when={open()}>
          {(children) => (
            <div class="page-breadcrumb-tree-children">
              {renderPopup(children(), level + 1, true)}
            </div>
          )}
        </Show>
      </>
    );
  }

  createEffect(on(currentId, () => { setFocal(null); closeAll(); }));
  // The panel size is a preference, so an open panel must re-anchor when the
  // person changes it instead of keeping the old edge clamp.
  createEffect(() => {
    breadcrumbPanelWidth();
    breadcrumbPanelHeight();
    if (menu()) requestAnimationFrame(positionMenu);
  });
  onMount(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.(".page-breadcrumb-menu")) closeAll();
    };
    const onScroll = (event: Event) => {
      if (!menu()) return;
      if ((event.target as Element | null)?.closest?.(".page-breadcrumb-menu")) return;
      if (scrollRaf !== null) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        positionMenu();
      });
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") closeAll(); };
    owner.document.addEventListener("pointerdown", onPointerDown, true);
    owner.addEventListener("scroll", onScroll, true);
    owner.document.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => {
      clearTimers();
      cancelClose();
      owner.document.removeEventListener("pointerdown", onPointerDown, true);
      owner.removeEventListener("scroll", onScroll, true);
      owner.document.removeEventListener("keydown", onKeyDown, true);
    });
  });
  onCleanup(() => { clearTimers(); cancelClose(); });

  return (
    <>
      <div class="page-breadcrumb" classList={{ "page-breadcrumb-sticky": breadcrumbSticky() }} aria-label={t("page-breadcrumb-block-path")}
        onPointerEnter={cancelClose}
        onPointerLeave={() => { if (menu()) closeSoon(); else clearTimers(); }}>
        <a class="crumb crumb-page page-breadcrumb-page"
          data-ref={props.pageName}
          title={props.pageLabel}
          onMouseDown={internalLinkMouseDown}
          onPointerEnter={(event) => hoverOpen(event.currentTarget as HTMLElement, relatedPages, null)}
          onClick={openPage}
          onAuxClick={(event) => internalLinkAuxClick(event, () => openPageTargetInNewTab(props.pageTarget))}>
          <Show when={pageIcon(props.pageName)}>
            {(value) => <PageIcon value={value()} name={props.pageName} />}
          </Show>
          <span class="page-breadcrumb-page-label"><EmojiText text={props.pageLabel} /></span>
        </a>
        <For each={path()}>
          {(id, index) => {
            const last = () => index() === path().length - 1;
            return (
              <>
                <span class="crumb-sep" aria-hidden="true">›</span>
                <a class="crumb page-breadcrumb-block" classList={{ current: last() }}
                  data-ref={id}
                  title={label(id)}
                  aria-current={last() ? "location" : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerEnter={(event) => hoverOpen(event.currentTarget as HTMLElement, blockItems(siblings(id)), id)}
                  onClick={() => focusCrumb(id)}>
                  <InlineText text={label(id)} format={formatForBlock(id)} />
                </a>
              </>
            );
          }}
        </For>
        <Show when={childrenOf(anchorId()).length > 0}>
          <button type="button" class="page-breadcrumb-next"
            title={t("page-breadcrumb-next-level")}
            aria-label={t("page-breadcrumb-next-level")}
            aria-haspopup="tree"
            aria-expanded={menu() !== null}
            onPointerEnter={(event) => hoverOpen(event.currentTarget as HTMLElement, blockItems(childrenOf(anchorId())), currentId())}
            onClick={(event) => {
              event.stopPropagation();
              if (menu()) { closeAll(); return; }
              openMenu({
                anchor: event.currentTarget as HTMLElement,
                items: blockItems(childrenOf(anchorId())),
                active: currentId(),
              });
            }}>
            ▸
          </button>
        </Show>
      </div>
      <Show when={menu()}>
        {(open) => (
          <FloatingPortal>
            <div class="page-breadcrumb-menu" role="tree" data-level="0"
              data-panel-width={breadcrumbPanelWidth()}
              data-panel-height={breadcrumbPanelHeight()}
              style={{
                width: `min(${breadcrumbPanelWidth()}px, calc(100vw - 16px))`,
                "max-height": `min(${breadcrumbPanelHeight()}px, calc(100vh - 16px))`,
              }}
              onPointerEnter={cancelClose}
              onPointerLeave={closeSoon}
              ref={(element) => {
                menuEl = element;
                requestAnimationFrame(positionMenu);
              }}>
              {renderPopup(open().items, 0, false)}
            </div>
          </FloatingPortal>
        )}
      </Show>
    </>
  );
}

/** A menu of 20 around the current item, not the first 20 of a huge sibling
 *  set. The current item stays visible and the window never exceeds the limit. */
function windowAround(items: readonly string[], current: string, limit: number): string[] {
  if (items.length <= limit) return [...items];
  const at = items.indexOf(current);
  const start = at < 0 ? 0 : Math.max(0, Math.min(at - Math.floor(limit / 2), items.length - limit));
  return items.slice(start, start + limit);
}

/** A `tags::` value → page names. `[[a]] [[b]]` wins; plain comma lists are the
 *  fallback, as in the reference plugin's extractTags. */
function extractTags(value: string): string[] {
  const out: string[] = [];
  const pattern = /\[\[([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const tag = match[1].trim();
    if (tag) out.push(tag);
  }
  if (out.length === 0) {
    for (const part of value.split(/[,，]/)) {
      const tag = part.trim();
      if (tag) out.push(tag);
    }
  }
  return out;
}
