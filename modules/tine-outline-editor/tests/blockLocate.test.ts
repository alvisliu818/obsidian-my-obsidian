/**
 * 跨块定位的查找规则：`.tinelink` 里记的块 id / 原文 → Tine DOM 里的块行。
 *
 * 用 jsdom 造最小 DOM，不依赖 Tine 的 solid 组件。
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import {
  compactText,
  findBlockElement,
  normalizeBlockText,
  ownBlockText,
  pickDocBlock,
} from "../web/src/blockLocate";

function domOf(html: string): Document {
  return new JSDOM(`<!doctype html><body><div class="page">${html}</div></body>`).window.document;
}

const block = (id: string, text: string, extra = "") =>
  `<div data-block-id="${id}" ${extra}><div class="block-main">` +
  `<div class="block-content-wrapper"><div class="block-content">${text}</div></div></div></div>`;

describe("normalizeBlockText", () => {
  it("折叠空白并去掉行尾 ^id", () => {
    expect(normalizeBlockText("  一段   话 ^blk-1 ")).toBe("一段 话");
  });

  it("去掉 id:: 标记", () => {
    expect(normalizeBlockText("标题 id:: 0f3a-11")).toBe("标题");
  });
});

describe("compactText", () => {
  it("去掉 Markdown 记号与标点，只留文字数字", () => {
    expect(compactText("**发件箱到页面**：`RealTimeWorker` 轮询")).toBe(
      compactText("发件箱到页面：RealTimeWorker 轮询")
    );
  });

  it("全角半角归一", () => {
    expect(compactText("ＡＢＣ１２３")).toBe("abc123");
  });
});

describe("pickDocBlock", () => {
  const docBlocks = [
    { id: "parent", text: "标题", parent: null, collapsed: false },
    { id: "target", text: "发件箱到页面实时推送：消息与待推送事件同事务写入 PostgreSQL", parent: "parent", collapsed: false },
    { id: "other", text: "别的一段话", parent: null, collapsed: false },
  ];

  it("忽略 Markdown 记号后仍能命中", () => {
    const hit = pickDocBlock(
      docBlocks,
      "**发件箱到页面实时推送**：消息与待推送事件同事务写入 `PostgreSQL`"
    );
    expect(hit?.id).toBe("target");
  });

  it("完全相等优先于包含关系", () => {
    const hit = pickDocBlock(docBlocks, "标题");
    expect(hit?.id).toBe("parent");
  });

  it("空原文不乱匹配", () => {
    expect(pickDocBlock(docBlocks, "  ")).toBeNull();
  });
});

describe("findBlockElement", () => {
  it("先按 data-block-id 命中", () => {
    const doc = domOf(block("b1", "第一段") + block("b2", "第二段"));
    const hit = findBlockElement(doc, "b2", "第二段");
    expect(hit?.matchedBy).toBe("id");
    expect(hit?.el.getAttribute("data-block-id")).toBe("b2");
  });

  it("再按 data-block-ref 命中（块里写了 id::）", () => {
    const doc = domOf(block("b1", "第一段") + block("b2", "第二段", 'data-block-ref="42"'));
    const hit = findBlockElement(doc, "42", "");
    expect(hit?.matchedBy).toBe("ref");
    expect(hit?.el.getAttribute("data-block-id")).toBe("b2");
  });

  it("id 对不上时按原文精确匹配", () => {
    const doc = domOf(block("b1", "第一段") + block("b2", "并发控制与实时消息推送"));
    const hit = findBlockElement(doc, "t-abc12345", "并发控制与实时消息推送");
    expect(hit?.matchedBy).toBe("text");
    expect(hit?.el.getAttribute("data-block-id")).toBe("b2");
  });

  it("原文带格式残留时按前缀匹配，且优先更贴近的那一块", () => {
    const doc = domOf(
      block("parent", "标题") +
        block("child", "标题与它的很长很长很长的后续正文，包含很多额外的细节说明")
    );
    const hit = findBlockElement(doc, "", "标题");
    expect(hit?.el.getAttribute("data-block-id")).toBe("parent");
  });

  it("Markdown 记号与渲染后的正文也能对上", () => {
    const doc = domOf(block("b1", "发件箱到页面实时推送：消息同事务写入 PostgreSQL"));
    const hit = findBlockElement(
      doc,
      "t-abc12345",
      "**发件箱到页面实时推送**：消息同事务写入 `PostgreSQL`"
    );
    expect(hit?.matchedBy).toBe("text");
    expect(hit?.el.getAttribute("data-block-id")).toBe("b1");
  });

  it("找不到时返回 null，空输入也不乱匹配", () => {
    const doc = domOf(block("b1", "第一段"));
    expect(findBlockElement(doc, "t-deadbeef", "并不存在的段落")).toBeNull();
    expect(findBlockElement(doc, "", "")).toBeNull();
  });

  it("只比较块自己的正文，不含子块", () => {
    const doc = domOf(
      `<div data-block-id="p"><div class="block-main"><div class="block-content-wrapper">父段</div></div>` +
        `<div class="block-children-container">${block("c", "子段")}</div></div>`
    );
    const parent = doc.querySelector('[data-block-id="p"]') as HTMLElement;
    expect(ownBlockText(parent)).toBe("父段");
    const hit = findBlockElement(doc, "", "子段");
    expect(hit?.el.getAttribute("data-block-id")).toBe("c");
  });
});