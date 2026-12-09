import { editorIn } from "../tests/editorDriver";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { For } from "solid-js";
import { render } from "solid-js/web";
import { startEditing } from "../editorController";
import { initParser } from "../render/parse";
import { pageByName, resetStore } from "../document";
import { loadSingle } from "../document/workingSet";
import { doc } from "../document/model";
import type { BlockDto, PageDto } from "../types";
import { Block } from "./Block";
import { backend } from "../backend";

beforeAll(async () => {
  await initParser();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetStore();
  document.body.innerHTML = "";
});

function page(raw: string): PageDto {
  const block: BlockDto = { id: "external-file-host", raw, collapsed: false, children: [] };
  return { name: "External file", kind: "page", title: "External file", pre_block: null, format: "md", blocks: [block] };
}

async function runCommand(): Promise<() => void> {
  const raw = "/file";
  loadSingle(page(raw));
  startEditing("external-file-host", raw.length);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const dispose = render(() => (
    <For each={pageByName("External file")?.roots ?? []}>{(id) => <Block id={id} />}</For>
  ), root);
  const textarea = editorIn(root);
  textarea.focus();
  textarea.input(raw, raw.length, { inputType: "insertText", data: "e" });
  const item = () => [...document.body.querySelectorAll<HTMLElement>(".autocomplete .ac-item")]
    .find((candidate) => candidate.querySelector(".ac-label")?.textContent === "Link external file");
  await vi.waitFor(() => expect(item()).toBeDefined());
  item()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  return dispose;
}

describe("/external-file (user, 2026-12-06)", () => {
  it("inserts one file: link per picked file and remembers the folder", async () => {
    const read = vi.spyOn(backend(), "getAppString").mockResolvedValue("");
    const pick = vi.spyOn(backend(), "pickFiles").mockResolvedValue([
      "C:\\Users\\me\\a b.pdf",
      "C:\\Users\\me\\c.txt",
    ]);
    const write = vi.spyOn(backend(), "setAppString").mockResolvedValue(undefined);
    const dispose = await runCommand();
    try {
      await vi.waitFor(() => expect(doc.byId["external-file-host"].raw).toBe(
        "[a b.pdf](file:///C:/Users/me/a%20b.pdf)\n[c.txt](file:///C:/Users/me/c.txt)",
      ));
      expect(read).toHaveBeenCalledWith("last_external_file_dir", "");
      expect(pick).toHaveBeenCalledWith(undefined);
      expect(write).toHaveBeenCalledWith("last_external_file_dir", "C:/Users/me");
    } finally { dispose(); }
  });

  it("leaves the block empty when the picker fails or is cancelled", async () => {
    vi.spyOn(backend(), "getAppString").mockResolvedValue("");
    const pick = vi.spyOn(backend(), "pickFiles").mockRejectedValue(new Error("no portal"));
    const dispose = await runCommand();
    try {
      await vi.waitFor(() => expect(pick).toHaveBeenCalled());
      // The trigger is removed and no half-written link is left behind.
      await vi.waitFor(() => expect(doc.byId["external-file-host"].raw).toBe(""));
    } finally { dispose(); }
  });
});
