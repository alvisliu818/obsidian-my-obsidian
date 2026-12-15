/**
 * 手动保存桥接（iframe 内）。
 *
 * Tine 的文档模型在 iframe 里，宿主按 Ctrl+S / 点保存按钮 / save-control 的
 * 保存时通过 hostCall `document.flush` 调这里：flushAll() 会立即发送未提交的
 * 输入、调用 host.saveNow 让内核 PageHost 跳过 hold 落盘，并等到发布完成。
 *
 * 焦点在 Tine 编辑器里时 Ctrl+S 的 keydown 只到达 iframe，Obsidian 自己的
 * `editor:save-file` 热键收不到，所以在捕获阶段拦住 Mod+S 走同一条保存链路。
 */
import { flushAll } from "@tine/document";
import { pushToast } from "@tine/toasts";
import { registerHostMethod, rpc } from "./rpc";

let inflight: Promise<boolean> | null = null;

async function flushNow(): Promise<boolean> {
  if (inflight) return inflight;
  inflight = (async () => {
    let ok = false;
    try {
      ok = await flushAll();
    } catch (error) {
      console.error("Tine outline: save failed", error);
      ok = false;
    }
    if (!ok) pushToast("保存未完成：请检查冲突后重试", "error");
    await rpc("save.commit", { ok }, 10_000).catch(() => undefined);
    return ok;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

export function installSaveBridge(): void {
  registerHostMethod("document.flush", () => flushNow());
  window.addEventListener(
    "keydown",
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void flushNow();
    },
    true
  );
}
