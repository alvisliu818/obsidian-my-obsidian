/**
 * Tine editor preferences owned by the Obsidian plugin.
 *
 * Tine persists these in its device preferences (`app_bool` / `app_string`).
 * Inside the embed that store is the browser mock, and the mock only lives as
 * long as the iframe — so the plugin's `data.json` is the durable side: the
 * host ships them as `?prefs=` when the frame boots and republishes them as an
 * `editor.prefs` event whenever a switch changes in Obsidian.
 *
 * Only per-device editor preferences live here. Settings that Tine resolves in
 * its Rust core (logical outdenting, graph tooltips) stay inside Tine: the
 * embed has no core to apply them to.
 */
import { createEffect, createRoot } from "solid-js";
import { firstLoadDone } from "@tine/graphSession";
import { setSpellcheckEnabled, setSpellcheckLanguages } from "@tine/spellcheckSettings";
import { setAutoEmbedVideoLinks } from "@tine/pasteSettings";
import { setHoverPreviewDelaySeconds } from "@tine/hoverPreviewSettings";
import { setSpaceAfterRefCompletion } from "@tine/refCompletionSettings";
import { setCopyStripCollapsed, setRefClickZoom } from "@tine/copySettings";
import { setWideMode, wideMode } from "@tine/ui";
import { onHostEvent, rpc } from "./rpc";

export interface EditorPrefs {
  spellcheck: boolean;
  spellcheckLanguages: string;
  autoEmbedVideoLinks: boolean;
  hoverPreviewDelaySeconds: number;
  spaceAfterRefCompletion: boolean;
  copyStripCollapsed: boolean;
  refClickZoom: boolean;
  wideMode: boolean;
}

/** 宿主刚下发的宽屏值：信号变化若与之相同，是宿主回放，不再反向上报。 */
let hostWide: boolean | null = null;

/** Apply whatever the payload carries; unknown or mistyped keys are skipped so
 *  a stale host cannot poison a newer editor. */
export function applyEditorPrefs(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const prefs = raw as Partial<EditorPrefs>;
  if (typeof prefs.spellcheck === "boolean") setSpellcheckEnabled(prefs.spellcheck);
  if (typeof prefs.spellcheckLanguages === "string") setSpellcheckLanguages(prefs.spellcheckLanguages);
  if (typeof prefs.autoEmbedVideoLinks === "boolean") setAutoEmbedVideoLinks(prefs.autoEmbedVideoLinks);
  if (typeof prefs.hoverPreviewDelaySeconds === "number"
    && Number.isFinite(prefs.hoverPreviewDelaySeconds) && prefs.hoverPreviewDelaySeconds >= 0) {
    setHoverPreviewDelaySeconds(prefs.hoverPreviewDelaySeconds);
  }
  if (typeof prefs.spaceAfterRefCompletion === "boolean") setSpaceAfterRefCompletion(prefs.spaceAfterRefCompletion);
  if (typeof prefs.copyStripCollapsed === "boolean") setCopyStripCollapsed(prefs.copyStripCollapsed);
  if (typeof prefs.refClickZoom === "boolean") setRefClickZoom(prefs.refClickZoom);
  if (typeof prefs.wideMode === "boolean") {
    hostWide = prefs.wideMode;
    setWideMode(prefs.wideMode);
  }
}

/**
 * Boot from `?prefs=`, then follow the host's live `editor.prefs` events.
 *
 * Tine's own `init*Settings()` calls (App onMount) read the mock store; those
 * reads are in flight when this runs, so the preferences are applied again once
 * the graph reports its first load — by then the startup reads have settled and
 * the plugin's values are the last word.
 */
export function installEditorPrefs(): void {
  // The newest prefs seen from the host; the first-load effect replays them.
  let latest: unknown = null;
  const remember = (payload: unknown) => {
    latest = payload;
    applyEditorPrefs(payload);
  };
  const boot = new URLSearchParams(window.location.search).get("prefs");
  if (boot) {
    try {
      remember(JSON.parse(boot));
    } catch (error) {
      console.error("Tine outline: bad prefs in the frame URL", error);
    }
  }
  onHostEvent((name, payload) => {
    if (name === "editor.prefs") remember(payload);
  });
  // 宽屏模式是 Tine 自己 UI 里的开关（快捷键 / 设置页 / 命令面板）；
  // 它只写 iframe 的 localStorage，重启即丢。把信号变化回报宿主落库。
  let lastWide = wideMode();
  createRoot(() => {
    createEffect(() => {
      if (firstLoadDone()) applyEditorPrefs(latest);
    });
    createEffect(() => {
      const value = wideMode();
      if (value === lastWide) return;
      lastWide = value;
      if (hostWide !== null) {
        // 这次变化来自宿主下发，不要回声造成保存抖动。
        if (value === hostWide) {
          hostWide = null;
          return;
        }
        hostWide = null;
      }
      void rpc("editor.prefs.patch", { wideMode: value }).catch((error) => {
        console.error("Tine outline: saving wide mode failed", error);
      });
    });
  });
}
