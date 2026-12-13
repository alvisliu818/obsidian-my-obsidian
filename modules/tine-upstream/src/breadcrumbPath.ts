// Shared page → root → … → focused block path used by the horizontal breadcrumb
// bar and the sidebar's vertical breadcrumb tree. Pure reads of the live
// document; callers supply the page and the block they consider current.
import { formatForBlock, node as docNode } from "./document";
import { visibleBody } from "./render/block";

/** Root first, anchor last. A block from another page (a stale selection after
 *  navigation) contributes nothing. */
export function breadcrumbPath(pageName: string, anchorId: string | null): string[] {
  if (!anchorId) return [];
  const ids: string[] = [];
  let cursor: string | null = anchorId;
  while (cursor !== null) {
    const node = docNode(cursor);
    if (!node || node.page !== pageName) break;
    ids.unshift(cursor);
    cursor = node.parent;
  }
  return ids;
}

/** The block's visible first line; a properties-only block falls back to its
 *  key, matching the trail's existing labels. */
export function breadcrumbLabel(id: string): string {
  const node = docNode(id);
  if (!node) return "…";
  const body = visibleBody(node.raw, formatForBlock(id))[0]?.trim();
  if (body) return body;
  const first = (node.raw.split("\n")[0] ?? "").trim();
  const property = /^([\w-]+)::/.exec(first)?.[1];
  return property ?? (first || "…");
}
