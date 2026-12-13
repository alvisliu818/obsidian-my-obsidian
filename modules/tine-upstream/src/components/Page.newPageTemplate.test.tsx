import { afterEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { backend } from "../backend";
import { resetStore } from "../document";
import { graphMeta, setGraphMeta } from "../graphSession";
import { mainPaneRouter, resetTabsToJournals } from "../router";
import { resetNearObserverForTests } from "../lazyObserve";
import { PageView } from "./Page";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetNearObserverForTests();
  resetStore();
  resetTabsToJournals();
  setGraphMeta(null);
  document.body.replaceChildren();
});

/** The template the graph's `:default-templates {:pages "Pages"}` names. */
function templateOf(blocks: { raw: string; children?: { raw: string }[] }[]) {
  return [{
    name: "Pages", page: "Pages", kind: "page" as const,
    blocks: blocks.map((block) => ({
      id: "", raw: block.raw, collapsed: false,
      children: (block.children ?? []).map((child) => ({ id: "", raw: child.raw, collapsed: false, children: [] })),
    })),
  }];
}

it("a page created by following a link starts with the default page template", async () => {
  setGraphMeta({ ...(graphMeta() ?? {}), root: "test-graph", default_page_template: "Pages" } as never);
  vi.spyOn(backend(), "getPage").mockResolvedValue(null);
  vi.spyOn(backend(), "listTemplates").mockResolvedValue(templateOf([
    { raw: "## 概述" },
    { raw: "## 要点", children: [{ raw: "子项" }] },
    { raw: "创建于 <% current page %>" },
  ]) as never);

  mainPaneRouter.replaceActiveRoute({ kind: "page", name: "Brand New", pageKind: "page" });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <PageView />, host);
  try {
    await vi.waitFor(() => expect(host.querySelectorAll(".ls-block").length).toBeGreaterThanOrEqual(3));
    const text = [...host.querySelectorAll(".ls-block")].map((block) => block.textContent?.trim());
    expect(text[0]).toContain("概述");
    expect(text[1]).toContain("要点");
    // Nested template blocks keep their depth.
    expect(host.querySelectorAll(".ls-block .ls-block").length).toBe(1);
    // Template variables are expanded for the page being created.
    expect(host.textContent).toContain("Brand New");
    expect(backend().listTemplates).toHaveBeenCalledWith("Pages");
  } finally { dispose(); }
});

it("a page without a configured template opens as one empty block", async () => {
  setGraphMeta({ ...(graphMeta() ?? {}), root: "test-graph", default_page_template: null } as never);
  vi.spyOn(backend(), "getPage").mockResolvedValue(null);
  const listTemplates = vi.spyOn(backend(), "listTemplates").mockResolvedValue([] as never);

  mainPaneRouter.replaceActiveRoute({ kind: "page", name: "Plain New", pageKind: "page" });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <PageView />, host);
  try {
    await vi.waitFor(() => expect(host.querySelectorAll(".ls-block").length).toBe(1));
    expect(listTemplates).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("an existing page is never re-templated", async () => {
  setGraphMeta({ ...(graphMeta() ?? {}), root: "test-graph", default_page_template: "Pages" } as never);
  vi.spyOn(backend(), "getPage").mockResolvedValue({
    id: "pages/Old.md", name: "Old", title: "Old", kind: "page", pre_block: null,
    blocks: [{ id: "old-1", raw: "kept", collapsed: false, children: [] }],
  } as never);
  const listTemplates = vi.spyOn(backend(), "listTemplates").mockResolvedValue(templateOf([{ raw: "## 概述" }]) as never);

  mainPaneRouter.replaceActiveRoute({ kind: "page", name: "Old", pageKind: "page" });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <PageView />, host);
  try {
    await vi.waitFor(() => expect(host.querySelectorAll(".ls-block").length).toBe(1));
    expect(host.textContent).toContain("kept");
    expect(host.textContent).not.toContain("概述");
    expect(listTemplates).not.toHaveBeenCalled();
  } finally { dispose(); }
});
