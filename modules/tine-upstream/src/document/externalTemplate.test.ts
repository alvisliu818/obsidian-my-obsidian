import { describe, expect, it } from "vitest";
import { externalTemplateBlocks } from "./externalTemplate";
import { newPageWith, type PageTemplateSeed } from "./pageTemplate";

describe("externalTemplateBlocks", () => {
  it("keeps bullets as an indented block tree and drops list markers", () => {
    const blocks = externalTemplateBlocks([
      "Intro paragraph",
      "",
      "- first",
      "  - child",
      "    continued",
      "- second",
    ].join("\n"));
    expect(blocks.map((block) => block.raw)).toEqual(["Intro paragraph", "first", "second"]);
    expect(blocks[1].children[0].raw).toBe("child\ncontinued");
  });

  it("keeps ordered items and separates prose paragraphs", () => {
    const blocks = externalTemplateBlocks("1. one\n2. two\n\n# Heading\n\nbody");
    expect(blocks.map((block) => block.raw)).toEqual(["one", "two", "# Heading", "body"]);
  });
});

describe("newPageWith", () => {
  it("merges the external preamble with template blocks", () => {
    const seed: PageTemplateSeed = {
      preBlock: "editor:: tine\ncreated:: 2026-12-12",
      blocks: [{ id: "", raw: "template body", collapsed: false, children: [] }],
    };
    const page = newPageWith("New note", "page", seed);
    expect(page.pre_block).toBe(seed.preBlock);
    expect(page.blocks).toEqual(seed.blocks);
  });

  it("keeps the default empty block when a preamble has no body", () => {
    const page = newPageWith("New note", "page", { preBlock: "editor:: tine", blocks: [] });
    expect(page.pre_block).toBe("editor:: tine");
    expect(page.blocks).toHaveLength(1);
    expect(page.blocks[0].raw).toBe("");
  });
});
