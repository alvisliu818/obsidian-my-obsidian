import { afterEach, expect, it } from "vitest";
import { render } from "solid-js/web";
import { clearSelection, selectBlock, singleSelectedId } from "../document";
import { loadSingle } from "../document/workingSet";
import { mainPaneRouter } from "../router";
import { resetBreadcrumbSettingsForTests } from "../breadcrumbSettings";
import { blk, installBlockEditorLifecycle, page } from "../tests/blockEditorTestkit";
import { SidebarBreadcrumb } from "./SidebarBreadcrumb";

installBlockEditorLifecycle();
afterEach(() => {
  resetBreadcrumbSettingsForTests();
  clearSelection();
});

const labels = (host: HTMLElement) =>
  [...host.querySelectorAll(".sidebar-breadcrumb-label")].map((row) => row.textContent);

it("lists every heading on the page as a nested outline", () => {
  const leaf = { ...blk("leaf", "Leaf heading"), heading_level: 3 };
  const child = { ...blk("child", "Child heading"), heading_level: 2, children: [leaf] };
  const root = {
    ...blk("root", "Root heading"),
    heading_level: 1,
    children: [child, blk("note", "plain note")],
  };
  loadSingle(page("Bread", [root, { ...blk("second", "Second root heading"), heading_level: 1 }]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("leaf");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual([
      "Root heading", "Child heading", "Leaf heading", "Second root heading",
    ]);
    expect(host.querySelector(".sidebar-breadcrumb-title")?.textContent).toBe("Bread");
    expect(host.querySelector(".sidebar-breadcrumb-dot")).toBeNull();
    // H1 → H2 → H3: one list per level gives the rails their structure.
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(3);
    expect(host.querySelector(".nav-section-count")?.textContent).toBe("4");
    const current = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row.current")];
    expect(current.map((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent))
      .toEqual(["Leaf heading"]);
    expect([...host.querySelectorAll(".sidebar-breadcrumb-level")].map((row) => row.textContent))
      .toEqual(["H1", "H2", "H3", "H1"]);
  } finally { dispose(); }
});

it("indents by heading level, not by document nesting", () => {
  const child = { ...blk("child", "Child heading"), heading_level: 2 };
  loadSingle(page("Bread", [{
    ...blk("root", "Root heading"),
    heading_level: 2,
    children: [child],
  }]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
    // The two H2 rows are siblings, so there is one heading list, not two.
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(1);
    expect([...host.querySelectorAll(".sidebar-breadcrumb-level")].map((row) => row.textContent))
      .toEqual(["H2", "H2"]);
  } finally { dispose(); }
});

it("collapses and expands a heading branch", () => {
  const child = { ...blk("child", "Child heading"), heading_level: 2 };
  const root = {
    ...blk("root", "Root heading"),
    heading_level: 1,
    children: [child],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
    const rootRow = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent === "Root heading")!;
    const caret = rootRow.querySelector<HTMLButtonElement>(".sidebar-breadcrumb-caret")!;
    expect(caret.getAttribute("aria-expanded")).toBe("true");
    caret.click();
    expect(labels(host)).toEqual(["Root heading"]);
    expect(caret.getAttribute("aria-expanded")).toBe("false");
    caret.click();
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
  } finally { dispose(); }
});

it("reopens the branch that owns a newly selected heading", async () => {
  const child = { ...blk("child", "Child heading"), heading_level: 2 };
  const root = {
    ...blk("root", "Root heading"),
    heading_level: 1,
    children: [child],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent === "Root heading")!;
    rootRow.querySelector<HTMLButtonElement>(".sidebar-breadcrumb-caret")!.click();
    expect(labels(host)).toEqual(["Root heading"]);
    selectBlock("child");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(labels(host)).toEqual(["Root heading", "Child heading"]);
  } finally { dispose(); }
});

it("keeps showing all headings when nothing is selected", () => {
  loadSingle(page("Bread", [
    { ...blk("root", "Root heading"), heading_level: 1 },
    { ...blk("second", "Second heading"), heading_level: 2 },
  ]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  clearSelection();
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root heading", "Second heading"]);
    expect(host.querySelector(".sidebar-breadcrumb-row.current")).toBeNull();
  } finally { dispose(); }
});

it("falls back to the selected path when sidebar headings are off", () => {
  resetBreadcrumbSettingsForTests(true, false, 560, 480, true, false);
  const leaf = blk("leaf", "Leaf");
  const child = { ...blk("child", "Child"), children: [leaf] };
  const root = { ...blk("root", "Root"), heading_level: 1, children: [child] };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("leaf");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    expect(labels(host)).toEqual(["Root", "Child", "Leaf"]);
    expect(host.querySelector(".sidebar-breadcrumb-title")?.textContent).toBe("Bread");
    expect(host.querySelectorAll(".sidebar-breadcrumb-list").length).toBe(3);
    const rows = [...host.querySelectorAll<HTMLElement>(".sidebar-breadcrumb-row")];
    expect(rows.at(-1)?.classList.contains("current")).toBe(true);
    expect(rows[0].classList.contains("current")).toBe(false);
  } finally { dispose(); }
});

it("selects a clicked heading and keeps it current after an edit ends", () => {
  const root = {
    ...blk("root", "Root"),
    heading_level: 1,
    children: [{ ...blk("child", "Child"), heading_level: 2 }],
  };
  loadSingle(page("Bread", [root]));
  mainPaneRouter.openPage("Bread", "page", { inPlace: true });
  selectBlock("child");
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <SidebarBreadcrumb />, host);
  try {
    const rootRow = [...host.querySelectorAll<HTMLButtonElement>(".sidebar-breadcrumb-main")]
      .find((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim() === "Root")!;
    rootRow.click();
    expect(singleSelectedId()).toBe("root");
    // A real click blurs an editor and can drop the selection a tick later; the
    // outline must still mark the level the person clicked.
    clearSelection();
    expect([...host.querySelectorAll(".sidebar-breadcrumb-row.current")]
      .map((row) => row.querySelector(".sidebar-breadcrumb-label")?.textContent?.trim())).toEqual(["Root"]);
  } finally { dispose(); }
});
