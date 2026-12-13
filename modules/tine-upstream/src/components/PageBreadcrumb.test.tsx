import { afterEach, expect, it, vi } from "vitest";
import { PaneContext } from "../panes";
import { clearSelection, selectBlock } from "../document";
import { loadSingle } from "../document/workingSet";
import { backend } from "../backend";
import { blk, installBlockEditorLifecycle, mount, page } from "../tests/blockEditorTestkit";
import { resetBreadcrumbSettingsForTests } from "../breadcrumbSettings";
import type { PaneRouter } from "../router";
import { PageBreadcrumb } from "./PageBreadcrumb";

installBlockEditorLifecycle();
afterEach(() => resetBreadcrumbSettingsForTests());

function fixture(selected = "leaf") {
  const leaf = blk("leaf", "Leaf");
  const child = { ...blk("child", "Child"), children: [leaf] };
  const root = { ...blk("root", "Root"), children: [child, blk("sibling", "Sibling")] };
  const other = blk("other", "Other root");
  loadSingle(page("Bread", [root, other]));
  selectBlock(selected);
}

function renderBreadcrumb(
  openPageAtBlock = vi.fn(),
  within?: () => Element | null,
  roots: string[] = ["root", "other"],
  pageProperties: { key: string; value: string }[] = [],
) {
  const openPageTarget = vi.fn();
  const router = { openPageAtBlock, openPageTarget } as unknown as PaneRouter;
  const mounted = mount(() => (
    <PaneContext.Provider value={{ paneId: "main", router } as never}>
      <PageBreadcrumb
        pageName="Bread"
        pageLabel="Bread"
        pageTarget={{ name: "Bread", pageKind: "page" }}
        roots={roots}
        surface="main"
        within={within}
        pageProperties={pageProperties}
      />
    </PaneContext.Provider>
  ));
  return { ...mounted, openPageAtBlock, openPageTarget };
}

it("shows page → root → … → selected block", () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    expect(root.querySelector(".page-breadcrumb-page-label")?.textContent).toBe("Bread");
    const crumbs = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")];
    expect(crumbs.map((crumb) => crumb.textContent?.trim())).toEqual(["Root", "Child", "Leaf"]);
    expect(crumbs.at(-1)?.classList.contains("current")).toBe(true);
  } finally { dispose(); }
});

it("starts from page roots when no block is focused", async () => {
  fixture();
  clearSelection();
  const { root, dispose, openPageAtBlock } = renderBreadcrumb();
  try {
    const next = root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!;
    expect(next.previousElementSibling?.classList.contains("crumb-sep")).toBe(false);
    next.click();
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.textContent?.replace("•", "").trim()))
      .toEqual(["Root", "Other root"]);
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Root']")!.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "root" });
  } finally { dispose(); }
});

it("opens one level of siblings from a crumb, with a drill icon only on rows that have children", async () => {
  fixture();
  const { root, dispose, openPageAtBlock } = renderBreadcrumb();
  try {
    const child = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Child")!;
    child.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(menu.querySelector(".page-breadcrumb-menu-title")).toBeNull();
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Child", "Sibling"]);
    const rows = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row")];
    const rowTitle = (row: HTMLElement) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title");
    expect(rows.filter((row) => row.querySelector(".page-breadcrumb-menu-next")).map(rowTitle))
      .toEqual(["Child"]);
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling']")!.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "sibling" });
  } finally { dispose(); }
});

it("lists pages sharing this page's tags when the page crumb is hovered", async () => {
  const root = { ...blk("root", "Root"), children: [blk("child", "Child")] };
  loadSingle(page("Bread", [root]));
  clearSelection();
  vi.spyOn(backend(), "taggedPages").mockResolvedValue({
    anchor: "page",
    total: 2,
    pages: [
      { path: "pages/Bread.md", name: "Bread", kind: "page", properties: [["tags", "[[测试]]"]] },
      { path: "pages/Sibling page.md", name: "Sibling page", kind: "page", properties: [["tags", "[[测试]]"]] },
    ],
    exceeded: false,
    diagnostics: [],
    report: { supported: true, ran: [], ignored: [] },
  } as never);
  const { root: host, dispose, openPageTarget } = renderBreadcrumb(vi.fn(), undefined, ["root"],
    [{ key: "tags", value: "[[测试]]" }]);
  try {
    host.querySelector<HTMLElement>(".page-breadcrumb-page")!
      .dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Sibling page"]);
    expect(menu.querySelector(".page-breadcrumb-menu-tags")?.textContent).toBe("#测试");
    // Related-page rows are pages, not blocks: no drill affordance.
    expect(menu.querySelector(".page-breadcrumb-menu-next")).toBeNull();
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling page']")!.click();
    expect(openPageTarget).toHaveBeenCalledWith({ name: "Sibling page", pageKind: "page" });
  } finally { dispose(); }
});

it("scrolls to a sibling within the current outline instead of navigating", async () => {
  fixture();
  const scope = document.createElement("div");
  const target = document.createElement("div");
  target.className = "ls-block";
  target.dataset.blockId = "sibling";
  target.scrollIntoView = vi.fn();
  scope.append(target);
  const { root, dispose, openPageAtBlock } = renderBreadcrumb(vi.fn(), () => scope);
  try {
    const child = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Child")!;
    child.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Sibling']")!.click();
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
    expect(target.classList.contains("block-flash")).toBe(true);
    expect(openPageAtBlock).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("expands a row's children inside the same vertical tree", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    expect(document.querySelectorAll(".page-breadcrumb-menu").length).toBe(1);
    const group = menu.querySelector<HTMLElement>(".page-breadcrumb-tree-group")!;
    expect([...group.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='1'] .page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Child", "Sibling"]);
    expect(group.closest(".page-breadcrumb-menu")).toBe(menu);
  } finally { dispose(); }
});

it("keeps the panel on crumb hover but leaves row expansion to the arrow when the preference is off", async () => {
  fixture();
  resetBreadcrumbSettingsForTests(false);
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const row = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((candidate) => candidate.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    row.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(0);
    row.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
  } finally { dispose(); }
});

it("lists only heading blocks when the titles-only preference is on", async () => {
  const section = { ...blk("section", "Section\nheading:: true"), properties: [["heading", "true"]] as [string, string][], children: [
    { ...blk("sub", "Subsection\nheading:: 2"), properties: [["heading", "2"]] as [string, string][] }, blk("plain-child", "Plain child"),
  ] };
  const root = { ...blk("root", "Root\nheading:: true"), properties: [["heading", "true"]] as [string, string][], children: [section, blk("plain", "Plain body")] };
  loadSingle(page("Bread", [root]));
  selectBlock("section");
  resetBreadcrumbSettingsForTests(true, true);
  const { root: host, dispose } = renderBreadcrumb(vi.fn(), undefined, ["root"]);
  try {
    const sectionCrumb = [...host.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Section")!;
    sectionCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect([...menu.querySelectorAll(".page-breadcrumb-menu-item")].map((item) => item.getAttribute("title")))
      .toEqual(["Section"]);
    const row = menu.querySelector<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")!;
    row.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    expect([...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-tree-group .page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Subsection"]);
  } finally { dispose(); }
});

it("applies the configured panel width and height", async () => {
  fixture();
  resetBreadcrumbSettingsForTests(true, false, 720, 640);
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(menu.dataset.panelWidth).toBe("720");
    expect(menu.dataset.panelHeight).toBe("640");
  } finally { dispose(); }
});

it("pins the bar to the top while scrolling unless the preference is off", () => {
  resetBreadcrumbSettingsForTests(true, false, 560, 480, false);
  const { root, dispose } = renderBreadcrumb();
  try {
    const bar = root.querySelector<HTMLElement>(".page-breadcrumb")!;
    expect(bar.classList.contains("page-breadcrumb-sticky")).toBe(false);
    resetBreadcrumbSettingsForTests(true, false, 560, 480, true);
    expect(bar.classList.contains("page-breadcrumb-sticky")).toBe(true);
  } finally { dispose(); }
});

it("updates an open panel when the size preference changes", async () => {
  fixture("child");
  const { root, dispose } = renderBreadcrumb();
  try {
    root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!.click();
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    resetBreadcrumbSettingsForTests(true, false, 680, 520);
    await vi.waitFor(() => expect(menu.dataset.panelWidth).toBe("680"));
    expect(menu.dataset.panelHeight).toBe("520");
  } finally { dispose(); }
});

it("nests deeper levels under their row without opening another panel", async () => {  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const row = (depth: number, title: string) =>
      [...menu.querySelectorAll<HTMLElement>(`.page-breadcrumb-menu-row[data-depth='${depth}']`)]
        .find((candidate) => candidate.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === title)!;
    row(0, "Root").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1), { timeout: 1500 });
    row(1, "Child").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(2), { timeout: 1500 });
    expect(document.querySelectorAll(".page-breadcrumb-menu").length).toBe(1);
    const groups = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-tree-group")];
    expect(groups[0].contains(groups[1])).toBe(true);
    expect([...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='2'] .page-breadcrumb-menu-item")]
      .map((item) => item.getAttribute("title"))).toEqual(["Leaf"]);
  } finally { dispose(); }
});

it("keeps a branch open when a sibling is hovered", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const row = (depth: number, title: string) =>
      [...menu.querySelectorAll<HTMLElement>(`.page-breadcrumb-menu-row[data-depth='${depth}']`)]
        .find((candidate) => candidate.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === title)!;
    row(0, "Root").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1), { timeout: 1500 });
    row(0, "Other root").dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1);
  } finally { dispose(); }
});

it("closes the panel when the pointer leaves it", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    menu.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    await vi.waitFor(() => expect(document.querySelector(".page-breadcrumb-menu")).toBeNull());
  } finally { dispose(); }
});

it("stays open while the pointer moves from the crumb into the panel", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    root.querySelector<HTMLElement>(".page-breadcrumb")!
      .dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    menu.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.querySelector(".page-breadcrumb-menu")).toBe(menu);
  } finally { dispose(); }
});

it("closes the panel when the pointer leaves the bar away from it", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    await vi.waitFor(() => expect(document.querySelector(".page-breadcrumb-menu")).not.toBeNull());
    root.querySelector<HTMLElement>(".page-breadcrumb")!
      .dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    await vi.waitFor(() => expect(document.querySelector(".page-breadcrumb-menu")).toBeNull());
  } finally { dispose(); }
});

it("does not open a pending panel after the pointer leaves the bar", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    root.querySelector<HTMLElement>(".page-breadcrumb")!
      .dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(document.querySelector(".page-breadcrumb-menu")).toBeNull();
  } finally { dispose(); }
});

it("expands and collapses a branch without changing the breadcrumb trail", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    const arrow = rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!;
    arrow.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    expect([...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")].map((crumb) => crumb.textContent?.trim()))
      .toEqual(["Root", "Child", "Leaf"]);
    const expanded = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!
      .querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!;
    expect(expanded.getAttribute("aria-expanded")).toBe("true");
    expanded.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(0));
    const collapsed = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!
      .querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!;
    expect(collapsed.getAttribute("aria-expanded")).toBe("false");
  } finally { dispose(); }
});

it("slides a freshly expanded branch to the panel's left edge by default", async () => {
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const scrollTo = vi.fn();
    Object.defineProperty(menu, "scrollTo", { configurable: true, value: scrollTo });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ left: 0, behavior: "smooth" }));
  } finally { dispose(); }
});

it("keeps the panel's horizontal position when the expansion-scroll preference is off", async () => {
  resetBreadcrumbSettingsForTests(true, false, 560, 480, true, true, false);
  fixture();
  const { root, dispose } = renderBreadcrumb();
  try {
    const rootCrumb = [...root.querySelectorAll<HTMLElement>(".page-breadcrumb-block")]
      .find((crumb) => crumb.textContent?.trim() === "Root")!;
    rootCrumb.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    const scrollTo = vi.fn();
    Object.defineProperty(menu, "scrollTo", { configurable: true, value: scrollTo });
    const rootRow = [...menu.querySelectorAll<HTMLElement>(".page-breadcrumb-menu-row[data-depth='0']")]
      .find((row) => row.querySelector(".page-breadcrumb-menu-item")?.getAttribute("title") === "Root")!;
    rootRow.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-next")!.click();
    await vi.waitFor(() => expect(menu.querySelectorAll(".page-breadcrumb-tree-group").length).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollTo).not.toHaveBeenCalled();
  } finally { dispose(); }
});

it("opens the next level from the current block", async () => {
  fixture("child");
  const { root, dispose, openPageAtBlock } = renderBreadcrumb();
  try {
    root.querySelector<HTMLButtonElement>(".page-breadcrumb-next")!.click();
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>(".page-breadcrumb-menu");
      expect(found).not.toBeNull();
      return found!;
    });
    menu.querySelector<HTMLButtonElement>(".page-breadcrumb-menu-item[title='Leaf']")?.click();
    expect(openPageAtBlock).toHaveBeenCalledWith({ name: "Bread", pageKind: "page", block: "leaf" });
  } finally { dispose(); }
});

