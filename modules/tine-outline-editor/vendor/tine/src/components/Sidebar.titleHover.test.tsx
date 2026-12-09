import { afterEach, expect, it } from "vitest";
import { render } from "solid-js/web";
import { Sidebar } from "./Sidebar";
import { setFavorites, seedFavorites, setRecentPages } from "../ui";

afterEach(() => { setFavorites([]); setRecentPages([]); document.body.innerHTML = ""; });
it("GH #563: favorites and recents reveal full titles only when hovered and truncated", () => {
  const name = "A long page title with 📚 that must remain identifiable";
  seedFavorites([name]); setFavorites([{ name, kind: "page" }]); setRecentPages([{ name, kind: "page" }]);
  const root = document.createElement("div"); document.body.append(root);
  const dispose = render(() => <Sidebar />, root);
  try {
    for (const list of ["sidebar-favorites-list", "sidebar-recent-list"]) {
      const row = root.querySelector<HTMLElement>(`#${list} .nav-page`)!;
      const label = row.querySelector<HTMLElement>(".nav-page-label") ?? row;
      Object.defineProperties(label, { scrollWidth: { configurable: true, value: 400 }, clientWidth: { configurable: true, value: 160 } });
      label.dispatchEvent(new MouseEvent("mouseenter"));
      expect(label.title).toBe(name);
      label.dispatchEvent(new MouseEvent("mouseleave"));
      expect(label.title).toBe("");
      Object.defineProperty(label, "clientWidth", { configurable: true, value: 500 });
      label.dispatchEvent(new MouseEvent("mouseenter"));
      expect(label.title).toBe("");
    }
  } finally { dispose(); }
});
it("reveals a favorites name cut by the tree's horizontal scroll port", () => {
  const name = "A favorite page whose name runs past the sidebar edge";
  seedFavorites([name]); setFavorites([{ name, kind: "page" }]);
  const root = document.createElement("div"); document.body.append(root);
  const dispose = render(() => <Sidebar />, root);
  try {
    const list = root.querySelector<HTMLElement>("#sidebar-favorites-list")!;
    const label = root.querySelector<HTMLElement>("#sidebar-favorites-list .nav-page .nav-page-label")!;
    // The tree pans instead of ellipsizing, so the label is never narrower than
    // its text; only the port cuts the name.
    Object.defineProperties(label, {
      scrollWidth: { configurable: true, value: 320 },
      clientWidth: { configurable: true, value: 320 },
    });
    label.getBoundingClientRect = () => ({ left: 20, right: 340, width: 320, height: 20, top: 0, bottom: 20, x: 20, y: 0, toJSON: () => ({}) }) as DOMRect;
    list.getBoundingClientRect = () => ({ left: 0, right: 260, width: 260, height: 400, top: 0, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    label.dispatchEvent(new MouseEvent("mouseenter"));
    expect(label.title).toBe(name);
    label.dispatchEvent(new MouseEvent("mouseleave"));
    expect(label.title).toBe("");
    // Panned fully into view: the whole name is visible, so no tooltip.
    label.getBoundingClientRect = () => ({ left: 0, right: 240, width: 240, height: 20, top: 0, bottom: 20, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    label.dispatchEvent(new MouseEvent("mouseenter"));
    expect(label.title).toBe("");
  } finally { dispose(); }
});
