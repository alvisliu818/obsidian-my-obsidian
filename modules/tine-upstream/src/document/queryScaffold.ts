/** How much of a query's surroundings one answer may omit. A template group is
 *  a handful of blocks; the cap only keeps a pathological page (a query nested
 *  under a huge outline) from shipping thousands of ids to the executor. */
export const QUERY_SCAFFOLD_LIMIT = 512;

/** What the walk needs from one outline node. */
export interface ScaffoldNode {
  parent: string | null;
  children: readonly string[];
}

/** The block group a query is written inside: its parent block's whole subtree,
 *  or — when the query block sits at page top level — its own subtree.
 *
 *  A dashboard of queries is scaffolding, not page content: without this, a
 *  query that matches its own block (a `[[page]]` argument, a `contains(...)`
 *  value) lists the dashboard back to itself. The executor omits these ids from
 *  block rows through `ExecutionContext.omit_blocks`. */
export function queryScaffoldIds(
  blockId: string | undefined,
  node: (id: string) => ScaffoldNode | undefined,
): string[] {
  if (!blockId) return [];
  const host = node(blockId);
  if (!host) return [];
  const root = host.parent ?? blockId;
  const ids: string[] = [];
  const pending = [root];
  while (pending.length > 0 && ids.length < QUERY_SCAFFOLD_LIMIT) {
    const id = pending.pop() as string;
    ids.push(id);
    const current = node(id);
    if (!current) continue;
    for (let index = current.children.length - 1; index >= 0; index -= 1) {
      pending.push(current.children[index]);
    }
  }
  return ids;
}
