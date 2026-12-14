/**
 * 跨块定位（iframe 侧）。
 *
 * 宿主拿不到跨源 iframe 里的 DOM，所以「滚到哪一块」只能由前端自己做：
 * 宿主通过 `hostCall("block.reveal", {block, text})` 把 `.tinelink` 里记的
 * 块 id 和原文送进来，这里等页面渲染出目标块、滚到中间并闪一下。
 *
 * 关键点：Tine 是懒渲染，长文档里靠后的块根本没挂到 DOM 上，只在文档树里。
 * 所以先按原文在整页文档树里找到块 id，再交给 Tine 自己的
 * `openPageAtBlock`（= 全文搜索结果跳转）去展折叠祖先、挂载并滚动。
 */

import { openPageAtBlock, mainPaneRouter } from "@tine/router";
import { node as docNode, pageByName } from "@tine/document";
import { inPageFindBlockText } from "@tine/inpageFind";
import {
  compactText,
  findBlockElement,
  normalizeBlockText,
  ownBlockText,
  pickDocBlock,
  type BlockMatch,
  type DocBlock,
} from "./blockLocate";
import { registerHostMethod } from "./rpc";

interface RevealRequest {
  block?: string;
  text?: string;
}

export interface RevealResult {
  ok: boolean;
  matchedBy?: "id" | "ref" | "text" | "store";
  id?: string;
  text?: string;
  reason?: string;
}

const REVEAL_CLASS = "tine-block-reveal";
const REVEAL_MS = 1800;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** 页面刚切过来时块还没渲染，等它出现（最多 timeoutMs）。 */
async function waitForBlock(
  block: string,
  text: string,
  timeoutMs: number
): Promise<BlockMatch | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const hit = findBlockElement(document, block, text);
    if (hit) return hit;
    await sleep(120);
  }
  return null;
}

async function waitForElement(id: string, timeoutMs: number): Promise<HTMLElement | null> {
  const selector = `.ls-block[data-block-id="${id}"],[data-block-id="${id}"]`;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) return el;
    await sleep(80);
  }
  return null;
}

/** 整页文档树（含没挂到 DOM 的懒块）里的所有块，正文按 Tine 的渲染口径算。 */
function pageBlocks(name: string): DocBlock[] {
  const page = pageByName(name);
  if (!page) return [];
  const out: DocBlock[] = [];
  const seen = new Set<string>();
  const stack = [...page.roots].reverse();
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = docNode(id);
    if (!node) continue;
    out.push({
      id,
      text: inPageFindBlockText(id, node.raw, page.format),
      parent: node.parent,
      collapsed: !!node.collapsed,
    });
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
  }
  return out;
}

/** 在当前页的文档树里按原文找到块，返回 Tine 自己的块 id。 */
function findInStore(text: string): { name: string; id: string } | null {
  const needle = compactText(text);
  if (!needle) return null;
  const route = mainPaneRouter.route();
  if (route.kind !== "page") return null;
  const hit = pickDocBlock(pageBlocks(route.name), text);
  return hit ? { name: route.name, id: hit.id } : null;
}

/** 把命中行滚到视口中间；块本身比视口高时（超长段落）优先对准原文那一行。 */
function scrollMatchLine(el: HTMLElement, text: string): void {
  const needle = compactText(text).slice(0, 16);
  const scroller = el.closest<HTMLElement>(".main-content");
  const center = (rect: DOMRect) => {
    if (scroller) {
      const box = scroller.getBoundingClientRect();
      scroller.scrollTop += rect.top + rect.height / 2 - (box.top + box.height / 2);
    } else {
      window.scrollBy({ top: rect.top + rect.height / 2 - window.innerHeight / 2 });
    }
  };
  if (needle.length >= 6) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!compactText(node.data).includes(needle)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.height > 0) {
        center(rect);
        return;
      }
    }
  }
  el.scrollIntoView({ block: "center", inline: "nearest" });
}

/** 滚到块中间并闪一下；重复定位同一块也能重新播放动画。 */
export function flashBlock(el: HTMLElement, text = ""): void {
  scrollMatchLine(el, text);
  // 页面还在长高（图片/表格落地）时平滑滚动会被后续渲染冲掉，补一次即时定位。
  window.setTimeout(() => scrollMatchLine(el, text), 420);
  el.classList.remove(REVEAL_CLASS);
  // 强制回流，连续两次定位同一块也能重新触发动画。
  void el.offsetWidth;
  el.classList.add(REVEAL_CLASS);
  window.setTimeout(() => el.classList.remove(REVEAL_CLASS), REVEAL_MS);
}

/** 当前页的文档树与查找结果，供故障排查（iframe 里 `window.__tineBlockLocate()`）。 */
function debugSnapshot(text: string): string {
  const route = mainPaneRouter.route();
  if (route.kind !== "page") return `route=${route.kind}`;
  const page = pageByName(route.name);
  const blocks = pageBlocks(route.name);
  return JSON.stringify({
    route: route.name,
    pageKind: route.pageKind,
    pageLoaded: !!page,
    format: page?.format ?? null,
    roots: page?.roots.length ?? 0,
    blocks: blocks.length,
    first: blocks.slice(0, 3).map((b) => ({ id: b.id, text: b.text.slice(0, 40) })),
    needle: compactText(text).slice(0, 60),
  });
}

async function waitForStoreTarget(text: string, timeoutMs: number): Promise<{ name: string; id: string } | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hit = findInStore(text);
    if (hit) return hit;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => window.setTimeout(resolve, 250));
  }
}

async function reveal(payload: unknown): Promise<RevealResult> {
  const request = (payload ?? {}) as RevealRequest;
  const block = typeof request.block === "string" ? request.block : "";
  const text = typeof request.text === "string" ? request.text : "";
  if (!block && !normalizeBlockText(text)) return { ok: false, reason: "empty-block" };

  // 1) `.tinelink` 里记的 id 恰好是 Tine 的块 id：直接命中。
  const wanted = block.replace(/^\^+/, "").trim();
  if (wanted) {
    const direct = document.querySelector<HTMLElement>(
      `[data-block-id="${wanted}"],[data-block-ref="${wanted}"]`
    );
    if (direct) {
      flashBlock(direct, text);
      return { ok: true, matchedBy: "id", id: wanted, text: ownBlockText(direct).slice(0, 120) };
    }
  }

  // 2) 懒渲染：在整页文档树里按原文定位，再交给 Tine 自己的
  //    `openPageAtBlock`（= 全文搜索结果跳转）去展折叠祖先、挂载并滚动。
  //    刚点开链接文件时页面还在切换，这里轮询等目标页真正就位。
  const target = await waitForStoreTarget(text, 6000);
  if (target) {
    const route = mainPaneRouter.route();
    if (route.kind === "page") {
      openPageAtBlock(route.name, route.pageKind, target.id, route.path);
      const el = await waitForElement(target.id, 8000);
      if (el) {
        flashBlock(el, text);
        return { ok: true, matchedBy: "store", id: target.id, text: ownBlockText(el).slice(0, 120) };
      }
    }
  }

  // 3) 已挂载的块：按原文命中。
  const mounted = findBlockElement(document, block, text);
  if (mounted) {
    flashBlock(mounted.el, text);
    return {
      ok: true,
      matchedBy: mounted.matchedBy,
      id: mounted.el.getAttribute("data-block-id") ?? "",
      text: ownBlockText(mounted.el).slice(0, 120),
    };
  }

  // 4) 兜底：再等 DOM 一轮（页面切换/数据写入有延迟）。
  const late = await waitForBlock(block, text, 8000);
  if (!late) return { ok: false, reason: `block-not-found ${debugSnapshot(text)}` };
  flashBlock(late.el, text);
  return {
    ok: true,
    matchedBy: late.matchedBy,
    id: late.el.getAttribute("data-block-id") ?? "",
    text: ownBlockText(late.el).slice(0, 120),
  };
}

export function installBlockReveal(): void {
  registerHostMethod("block.reveal", (payload) => reveal(payload));
}