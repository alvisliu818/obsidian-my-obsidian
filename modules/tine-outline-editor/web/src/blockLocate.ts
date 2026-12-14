/**
 * 跨块定位的纯逻辑：在 Tine 的 DOM / 文档树里找出「这一块对应哪一行」。
 *
 * 和传输层（`blockReveal.ts` / `rpc.ts`）分开，是为了能在 node + jsdom 的
 * 单测里直接跑：宿主只送来 `.tinelink` 里记的块 id 与原文，查找的口径全部
 * 集中在这里。
 */

export type BlockMatch = { el: HTMLElement; matchedBy: "id" | "ref" | "text" };

export type DocBlock = {
  id: string;
  /** 已渲染/去标记的正文，比较前会再压缩一次。 */
  text: string;
  parent: string | null;
  collapsed: boolean;
};

/** 折叠空白，去掉行尾 `^id` 与 `id:: xxx` 这些不属于正文的标记。 */
export function normalizeBlockText(raw: string): string {
  return String(raw ?? "")
    .replace(/\r/g, "")
    .replace(/\s*\^[A-Za-z0-9_-]{1,64}\s*$/g, "")
    .replace(/\s*id::\s*[^\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 只留文字与数字（含中日韩）：`**粗体**`、反引号、链接符号、标点全部丢掉。
 *
 * `.tinelink` 里存的是 Markdown 原文，Tine 侧算的是渲染后的正文，
 * 一边有 `**`、一边没有，直接比较永远差一点，必须先压到同一口径。
 */
export function compactText(raw: string): string {
  return normalizeBlockText(raw)
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
}

/** 一个块自己的正文（不含子块）：`.block-content-wrapper` 是正文容器。 */
export function ownBlockText(el: HTMLElement): string {
  const body =
    el.querySelector<HTMLElement>(".block-content-wrapper") ??
    el.querySelector<HTMLElement>(".block-main") ??
    el;
  return normalizeBlockText(body.textContent ?? "");
}

/**
 * 从文档树里挑出最符合的一段：优先完全相等，其次包含关系，多个候选取最短
 * （避免命中把目标包在里面的父块）。
 */
export function pickDocBlock(blocks: readonly DocBlock[], text: string): DocBlock | null {
  const needle = compactText(text);
  if (!needle) return null;
  const scored = blocks
    .map((block) => ({ block, compact: compactText(block.text) }))
    .filter((entry) => entry.compact.length > 0);
  const exact = scored.filter((entry) => entry.compact === needle);
  if (exact.length) return exact[0].block;
  const contains = scored
    .filter(
      (entry) => entry.compact.includes(needle) || needle.includes(entry.compact)
    )
    .sort((left, right) => Math.abs(left.compact.length - needle.length) - Math.abs(right.compact.length - needle.length));
  return contains.length ? contains[0].block : null;
}

/**
 * 按 id → `data-block-ref` → 正文的顺序找块。
 *
 * `.tinelink` 里的块 id 是 Obsidian 侧算的（行尾 `^id` 或 `t-<fnv8>`），
 * 和 Tine 的内部 id 不一定相同，所以原文匹配是常态路径而不是兜底。
 */
export function findBlockElement(
  root: ParentNode,
  block: string,
  text: string
): BlockMatch | null {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-block-id]"));
  const wanted = String(block ?? "").replace(/^\^+/, "").trim();
  if (wanted) {
    const byId = nodes.find((node) => node.getAttribute("data-block-id") === wanted);
    if (byId) return { el: byId, matchedBy: "id" };
    const byRef = nodes.find((node) => node.getAttribute("data-block-ref") === wanted);
    if (byRef) return { el: byRef, matchedBy: "ref" };
  }
  const needle = compactText(text);
  if (!needle) return null;
  const scored = nodes
    .map((el) => ({ el, compact: compactText(ownBlockText(el)) }))
    .filter((entry) => entry.compact.length > 0);
  const exact = scored.filter((entry) => entry.compact === needle);
  if (exact.length) return { el: exact[0].el, matchedBy: "text" };
  const prefix = scored
    .filter(
      (entry) => entry.compact.includes(needle) || needle.includes(entry.compact)
    )
    .sort(
      (left, right) =>
        Math.abs(left.compact.length - needle.length) - Math.abs(right.compact.length - needle.length)
    );
  if (prefix.length) return { el: prefix[0].el, matchedBy: "text" };
  return null;
}