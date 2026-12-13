import type { BlockDto } from "../types";

/** A line that starts a Tine block: a Markdown bullet or an ordered item. */
const LIST_ITEM = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(.*)$/;

function indentWidth(prefix: string): number {
  let width = 0;
  for (const char of prefix) width += char === "\t" ? 2 : 1;
  return width;
}

function block(raw: string): BlockDto {
  return { id: "", raw, collapsed: false, children: [] };
}

/**
 * Read the body of an Obsidian/Templater note template as a Tine outline.
 *
 * The external template is ordinary Markdown, while Tine's page DTO is a tree
 * of block texts. Bullets/ordered items become blocks at their indentation
 * depth; prose, headings and fenced code attach to the preceding block, or
 * start a root block when there is none. This is intentionally a small reader,
 * not a second Markdown parser: the external template only has to seed a page,
 * after which Tine owns the text.
 */
export function externalTemplateBlocks(text: string): BlockDto[] {
  const roots: BlockDto[] = [];
  const stack: Array<{ indent: number; node: BlockDto }> = [];
  let current: BlockDto | null = null;

  for (const source of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = source.replace(/[ \t]+$/, "");
    if (!line.trim()) {
      current = null;
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const indent = indentWidth(item[1]);
      const node = block(item[2]);
      while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
      if (stack.length) stack[stack.length - 1].node.children.push(node);
      else roots.push(node);
      stack.push({ indent, node });
      current = node;
      continue;
    }
    if (current) {
      current.raw += `${current.raw.endsWith("\n") ? "" : "\n"}${line.trimStart()}`;
      continue;
    }
    const node = block(line);
    roots.push(node);
    current = node;
  }

  const trim = (nodes: BlockDto[]): void => {
    for (const node of nodes) {
      node.raw = node.raw.replace(/\n+$/, "");
      trim(node.children);
    }
  };
  trim(roots);
  return roots;
}
