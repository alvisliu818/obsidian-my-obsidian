import { describe, expect, it } from "vitest";
import { QUERY_SCAFFOLD_LIMIT, queryScaffoldIds } from "./queryScaffold";

/** a
 *  ├─ b
 *  │  ├─ q   (the query block)
 *  │  │  └─ r1
 *  │  └─ x
 *  └─ c */
const tree: Record<string, { parent: string | null; children: string[] }> = {
  a: { parent: null, children: ["b", "c"] },
  b: { parent: "a", children: ["q", "x"] },
  q: { parent: "b", children: ["r1"] },
  r1: { parent: "q", children: [] },
  x: { parent: "b", children: [] },
  c: { parent: "a", children: [] },
};
const node = (id: string) => tree[id];

describe("queryScaffoldIds", () => {
  it("takes the parent block's whole subtree, the query block included", () => {
    expect(queryScaffoldIds("q", node)).toEqual(["b", "q", "r1", "x"]);
  });

  it("falls back to the query block's own subtree at page top level", () => {
    expect(queryScaffoldIds("a", node)).toEqual(["a", "b", "q", "r1", "x", "c"]);
  });

  it("omits nothing when the block is not in the loaded document", () => {
    expect(queryScaffoldIds("missing", node)).toEqual([]);
    expect(queryScaffoldIds(undefined, node)).toEqual([]);
  });

  it("stops at the cap instead of shipping a whole outline", () => {
    const chain: Record<string, { parent: string | null; children: string[] }> = {
      root: { parent: null, children: ["q"] },
      q: { parent: "root", children: [] },
    };
    let parent = "q";
    for (let index = 0; index < QUERY_SCAFFOLD_LIMIT + 10; index += 1) {
      const id = `n${index}`;
      chain[id] = { parent, children: [] };
      chain[parent].children.push(id);
      parent = id;
    }
    expect(queryScaffoldIds("q", (id) => chain[id])).toHaveLength(QUERY_SCAFFOLD_LIMIT);
  });
});
