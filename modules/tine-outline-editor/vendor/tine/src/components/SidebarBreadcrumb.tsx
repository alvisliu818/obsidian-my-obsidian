// A persistent tree in the left sidebar. In its default heading mode it lists
// every heading on the page, indented by heading level and collapsible; with
// the setting off it falls back to the active page followed by the focused
// block's ancestors. Clicking a row scrolls that block into view and flashes it.
import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js";
import { route } from "../router";
import { editingId } from "../editorController";
import {
  depthOf, expandAncestors, formatForBlock, node as docNode,
  pageRoots, selectBlock, selectedIds, singleSelectedId,
} from "../document";
import { breadcrumbLabel, breadcrumbPath } from "../breadcrumbPath";
import { sidebarBreadcrumbHeadingsOnly } from "../breadcrumbSettings";
import { effectiveHeadingLevel, facetsOf } from "../render/facets";
import { ReferenceDisclosure } from "./ReferenceDisclosure";
import { revealOutlineBlock } from "../outlineViewport";
import { focusedPaneId } from "../panes";
import { t } from "../i18n";
import { useOwnerWindow } from "../windowRealm";
import "../styles/sidebarBreadcrumb.css";

type CrumbNode = {
  key: string;
  label: string;
  /** The outline block this row scrolls to. */
  blockId: string;
  /** 1–6 for heading-outline rows. */
  headingLevel?: number;
  current: boolean;
  children: CrumbNode[];
};

/** The page is the section header, not another tree row. */
type PageOutline = { key: string; label: string; children: CrumbNode[] };

const [expanded, setExpanded] = createSignal(true);

export function SidebarBreadcrumb(): JSX.Element {
  const owner = useOwnerWindow();
  const [collapsedIds, setCollapsedIds] = createSignal<ReadonlySet<string>>(new Set());
  const pageName = createMemo(() => {
    const r = route();
    return r.kind === "page" ? r.name : null;
  });
  const pageKey = createMemo(() => pageName() ? `page:${pageName()}` : null);

  /** The last level clicked in this tree. A real sidebar click blurs an active
   *  editor, so the live selection can disappear between mousedown and click;
   *  this keeps the outline on the level the person just chose. */
  const [pinnedId, setPinnedId] = createSignal<string | null>(null);
  createEffect(on(pageName, () => { setPinnedId(null); setCollapsedIds(new Set<string>()); }));

  /** The caret/edit target in this page, matching the horizontal bar's rule:
   *  an active edit wins, then the single selection, then any selected block. */
  const anchorId = createMemo(() => {
    const name = pageName();
    if (!name) return null;
    const edited = editingId();
    if (edited && docNode(edited)?.page === name) return edited;
    const single = singleSelectedId();
    if (single && docNode(single)?.page === name) return single;
    for (const id of selectedIds()) {
      if (docNode(id)?.page === name) return id;
    }
    return null;
  });

  const pathAnchor = createMemo(() => {
    const anchor = anchorId();
    if (anchor) return anchor;
    const pinned = pinnedId();
    return pinned && docNode(pinned)?.page === pageName() ? pinned : null;
  });

  /** The heading that owns the current block. A non-heading block highlights
   *  the nearest heading above it, so the outline still marks the reader's
   *  section without inventing a row for the block itself. */
  const currentHeadingId = createMemo(() => {
    let cursor = pathAnchor();
    while (cursor) {
      const block = docNode(cursor);
      if (!block) return null;
      const facets = facetsOf(block.raw, formatForBlock(cursor));
      if (facets.headingLevel !== null || facets.headingAuto) return cursor;
      cursor = block.parent;
    }
    return null;
  });

  /** Every heading on the page, indented by effective heading level. Document
   *  nesting is deliberately ignored: Tine headings can sit under non-heading
   *  blocks or under a same-level heading, but H2 always reads one step under
   *  H1. Collapsed subtrees still contribute; the outline is the page. */
  const outline = createMemo<CrumbNode[]>(() => {
    const name = pageName();
    const root = pageKey();
    if (!name || !root || !sidebarBreadcrumbHeadingsOnly()) return [];
    const roots: CrumbNode[] = [];
    const stack: { level: number; row: CrumbNode }[] = [];
    const visit = (id: string) => {
      const block = docNode(id);
      if (!block || block.page !== name) return;
      const facets = facetsOf(block.raw, formatForBlock(id));
      const level = effectiveHeadingLevel(facets, depthOf(id));
      if (level !== null) {
        while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
        const parent = stack[stack.length - 1]?.row ?? null;
        const row: CrumbNode = {
          key: id,
          label: breadcrumbLabel(id),
          blockId: id,
          headingLevel: level,
          current: id === currentHeadingId(),
          children: [],
        };
        (parent ? parent.children : roots).push(row);
        stack.push({ row, level });
      }
      for (const child of block.children) visit(child);
    };
    for (const pageRoot of pageRoots(name)) visit(pageRoot);
    return roots;
  });

  const tree = createMemo<PageOutline | null>(() => {
    const name = pageName();
    const root = pageKey();
    if (!name || !root) return null;
    const pageLabel = name.startsWith("hls__") ? name.slice(5) : name;
    const anchor = pathAnchor();
    let children: CrumbNode[];
    if (sidebarBreadcrumbHeadingsOnly()) {
      children = outline();
    } else {
      const path = breadcrumbPath(name, anchor);
      // A page block repeats the section header; top-level content blocks do
      // not, even though both can be parentless in the document.
      const ids = path.length > 0
        && !docNode(path[0])?.parent
        && breadcrumbLabel(path[0]) === pageLabel
        ? path.slice(1) : path;
      children = [];
      for (let index = ids.length - 1; index >= 0; index--) {
        const id = ids[index];
        children = [{
          key: id,
          label: breadcrumbLabel(id),
          blockId: id,
          current: index === ids.length - 1,
          children,
        }];
      }
    }
    return { key: root, label: pageLabel, children };
  });

  /** Keep the current heading's ancestors open when the caret moves. Only
   *  opens the chain to the current row; branches the reader folded elsewhere
   *  stay folded. The updater avoids tracking the collapsed set, otherwise
   *  folding the current branch would immediately reopen it. */
  createEffect(() => {
    if (!sidebarBreadcrumbHeadingsOnly()) return;
    const current = currentHeadingId();
    const root = tree();
    if (!current || !root) return;
    const parents = new Map<string, string | null>();
    const walk = (node: CrumbNode, parent: string | null): void => {
      parents.set(node.key, parent);
      for (const child of node.children) walk(child, node.key);
    };
    for (const child of root.children) walk(child, root.key);
    if (!parents.has(current)) return;
    setCollapsedIds(prev => {
      const next = new Set(prev);
      let changed = false;
      let key: string | null = current;
      while (key) {
        const parent: string | null = parents.get(key) ?? null;
        if (!parent) break;
        if (next.delete(parent)) changed = true;
        key = parent;
      }
      return changed ? next : prev;
    });
  });

  const toggle = (key: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const count = createMemo(() => {
    const root = tree();
    if (!root) return 0;
    const walk = (row: CrumbNode): number =>
      1 + row.children.reduce((sum, child) => sum + walk(child), 0);
    return root.children.reduce((sum, child) => sum + walk(child), 0);
  });

  const jump = (node: CrumbNode) => {
    setPinnedId(node.blockId);
    // Selecting the clicked level keeps the trail on that path: the sidebar
    // click blurs an active editor, and without a selection the trail would
    // collapse to the page after the edit ends.
    selectBlock(node.blockId);
    expandAncestors(node.blockId);
    const scope = owner.document.querySelector<HTMLElement>(
      `[data-pane-id="${focusedPaneId()}"] .main-content`,
    ) ?? owner.document.querySelector<HTMLElement>(".main-content");
    if (!scope) return;
    let tries = 0;
    const reveal = () => {
      revealOutlineBlock(node.blockId, scope);
      const element = scope.querySelector<HTMLElement>(`.ls-block[data-block-id="${node.blockId}"]`);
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

  return (
    <Show when={tree()}>
      <div class="nav-section sidebar-breadcrumb" data-sidebar-section="breadcrumb">
        <button
          type="button"
          class="nav-section-header nav-first-level nav-section-toggle"
          data-sidebar-section-toggle="breadcrumb"
          aria-expanded={expanded()}
          aria-controls="sidebar-breadcrumb-list"
          onClick={() => setExpanded((open) => !open)}
        >
          <ReferenceDisclosure class="nav-toggle-caret" collapsed={!expanded()} />
          <span class="sidebar-breadcrumb-title" title={tree()?.label}>{tree()?.label}</span>
          <span class="nav-section-count">{count()}</span>
        </button>
        <Show when={expanded()}>
          <div id="sidebar-breadcrumb-list" class="sidebar-breadcrumb-tree" role="tree"
            aria-label={tree()?.label}>
            <OutlineBranch
              nodes={tree()?.children ?? []}
              collapsed={collapsedIds()}
              collapsible={sidebarBreadcrumbHeadingsOnly()}
              onToggle={toggle}
              onJump={jump}
            />
          </div>
        </Show>
      </div>
    </Show>
  );
}

/** One row per node; each child list is nested inside its parent row so the
 *  guide line and elbow are real list structure, not computed indent. */
function OutlineBranch(props: {
  nodes: readonly CrumbNode[];
  collapsed: ReadonlySet<string>;
  collapsible: boolean;
  onToggle: (key: string) => void;
  onJump: (node: CrumbNode) => void;
}): JSX.Element {
  return (
    <ul class="sidebar-breadcrumb-list" role="group">
      <For each={props.nodes}>
        {(node) => {
          const hasChildren = () => node.children.length > 0;
          const isCollapsed = () => props.collapsible && props.collapsed.has(node.key);
          return (
            <li class="sidebar-breadcrumb-branch" role="treeitem" aria-current={node.current ? "location" : undefined}>
              <div class="sidebar-breadcrumb-row" classList={{ current: node.current }} data-heading={node.headingLevel}>
                <Show
                  when={props.collapsible && hasChildren()}
                  fallback={props.collapsible ? <span class="sidebar-breadcrumb-caret-spacer" /> : null}
                >
                  <button
                    type="button"
                    class="sidebar-breadcrumb-caret"
                    aria-expanded={!isCollapsed()}
                    aria-label={t(isCollapsed() ? "sidebar-favorites-expand" : "sidebar-favorites-collapse")}
                    onClick={(event) => { event.stopPropagation(); props.onToggle(node.key); }}
                  >
                    <ReferenceDisclosure class="sidebar-breadcrumb-caret-icon" collapsed={isCollapsed()} />
                  </button>
                </Show>
                <button type="button" class="sidebar-breadcrumb-main" title={node.label}
                  onClick={() => props.onJump(node)}>
                  <span class="sidebar-breadcrumb-label">{node.label}</span>
                  <Show when={node.headingLevel}>
                    {(level) => <span class="sidebar-breadcrumb-level">H{level()}</span>}
                  </Show>
                </button>
              </div>
              <Show when={!isCollapsed() && hasChildren()}>
                <OutlineBranch
                  nodes={node.children}
                  collapsed={props.collapsed}
                  collapsible={props.collapsible}
                  onToggle={props.onToggle}
                  onJump={props.onJump}
                />
              </Show>
            </li>
          );
        }}
      </For>
    </ul>
  );
}
