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
import { firstLoadDone, graphMeta } from "@tine/graphSession";
import { setPagePropertiesReadOnly } from "@tine/pagePropertiesReadOnly";
import { setSpellcheckEnabled, setSpellcheckLanguages } from "@tine/spellcheckSettings";
import { setAutoEmbedVideoLinks } from "@tine/pasteSettings";
import { setHoverPreviewDelaySeconds } from "@tine/hoverPreviewSettings";
import { setSpaceAfterRefCompletion } from "@tine/refCompletionSettings";
import { setCopyStripCollapsed, setRefClickZoom } from "@tine/copySettings";
import { setShowHelpButton, setShowHelpButtonListener, showHelpButton } from "@tine/navSettings";
import { shortcutOverrides, setShortcutOverrides, setWideMode, wideMode } from "@tine/ui";
import {
  normalizePagePropertyFormat,
  pagePropertyFormat,
  setPagePropertyFormat,
  type PagePropertyFormat,
} from "@tine/pagePropertyFormat";
import { commandDefaults } from "@tine/keybindings";
import {
  normalizeShortcutOverrides,
  type TineShortcutBinding,
  type TineShortcutCatalogRow,
} from "../../src/shortcutCatalog";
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
  showHelpButton: boolean;
  /** 页面属性写进 .md 的语法：Obsidian 的 YAML frontmatter 或 Tine 的 `key::` 属性块。 */
  pagePropertiesFormat: PagePropertyFormat;
  /** Tine 里的页面属性只读；Obsidian 原生属性面板不受影响。 */
  pagePropertiesReadOnly: boolean;
  shortcuts: Record<string, TineShortcutBinding>;
}

/** 宿主刚下发的页面属性格式：信号变化若与之相同，是宿主回放，不再反向上报。 */
let hostPropertyFormat: PagePropertyFormat | null = null;

/** 宿主刚下发的宽屏值：信号变化若与之相同，是宿主回放，不再反向上报。 */
let hostWide: boolean | null = null;
/** 宿主正在应用帮助按钮开关时，Tine 的写入回调不要回声。 */
let applyingHostHelp = false;
/** 宿主刚下发的快捷键覆盖（JSON），用于区分回放和用户在 Tine 里的修改。 */
let hostShortcuts: string | null = null;

/** Tine's own settings UI computes this from defaults + graph config + overrides.
 *  The host settings page needs the same rows to show labels and effective keys. */
function shortcutCatalog(): TineShortcutCatalogRow[] {
  const config = (graphMeta()?.shortcuts ?? {}) as Record<string, TineShortcutBinding>;
  const overrides = shortcutOverrides();
  return commandDefaults().map((command) => ({
    id: command.id,
    label: command.label,
    english: command.english,
    binding: command.binding,
    alias: command.id in overrides || command.id in config ? undefined : command.alias,
    effective: overrides[command.id] ?? config[command.id] ?? command.binding,
    overridden: command.id in overrides,
    scope: command.scope,
  }));
}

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
  if (typeof prefs.showHelpButton === "boolean" && showHelpButton() !== prefs.showHelpButton) {
    applyingHostHelp = true;
    setShowHelpButton(prefs.showHelpButton);
  }
  if (prefs.pagePropertiesFormat !== undefined) {
    hostPropertyFormat = normalizePagePropertyFormat(prefs.pagePropertiesFormat);
    setPagePropertyFormat(hostPropertyFormat);
  }
  if (typeof prefs.pagePropertiesReadOnly === "boolean") {
    setPagePropertiesReadOnly(prefs.pagePropertiesReadOnly);
  }
  if (prefs.shortcuts !== undefined) {
    const shortcuts = normalizeShortcutOverrides(prefs.shortcuts);
    hostShortcuts = JSON.stringify(shortcuts);
    setShortcutOverrides(shortcuts);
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
  // Tine's own settings toggle calls setShowHelpButton(); report that write
  // back, but ignore the one the host just asked us to apply.
  setShowHelpButtonListener((value) => {
    if (applyingHostHelp) {
      applyingHostHelp = false;
      return;
    }
    void rpc("editor.prefs.patch", { showHelpButton: value }).catch((error) => {
      console.error("Tine outline: saving help button failed", error);
    });
  });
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
    if (name === "editor.shortcuts.request") {
      const id = (payload as { id?: unknown } | undefined)?.id;
      try {
        void rpc("editor.shortcuts.catalog", {
          id: typeof id === "number" ? id : undefined,
          rows: shortcutCatalog(),
        }).catch((error) => {
          console.error("Tine outline: sending shortcut catalogue failed", error);
        });
      } catch (error) {
        console.error("Tine outline: building shortcut catalogue failed", error);
      }
    }
  });
  // 宽屏模式是 Tine 自己 UI 里的开关（快捷键 / 设置页 / 命令面板）；
  // 它只写 iframe 的 localStorage，重启即丢。把信号变化回报宿主落库。
  let lastWide = wideMode();
  // 快捷键同理：Tine 设置页写入 localStorage，插件 data.json 才是持久的。
  let lastShortcuts = JSON.stringify(shortcutOverrides());
  // 页面属性格式在 Tine 设置页（设置 → 文件）里也能改：回到宿主落库，
  // 由宿主决定写盘语法（桌面端自己存 tine-settings.json，这里只回报宿主）。
  let lastPropertyFormat = pagePropertyFormat();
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
    createEffect(() => {
      const value = pagePropertyFormat();
      if (value === lastPropertyFormat) return;
      lastPropertyFormat = value;
      if (hostPropertyFormat !== null) {
        if (value === hostPropertyFormat) {
          hostPropertyFormat = null;
          return;
        }
        hostPropertyFormat = null;
      }
      void rpc("editor.prefs.patch", { pagePropertiesFormat: value }).catch((error) => {
        console.error("Tine outline: saving the page-properties format failed", error);
      });
    });
    createEffect(() => {
      const value = shortcutOverrides();
      const signature = JSON.stringify(value);
      if (signature === lastShortcuts) return;
      lastShortcuts = signature;
      if (hostShortcuts !== null) {
        if (signature === hostShortcuts) {
          hostShortcuts = null;
          return;
        }
        hostShortcuts = null;
      }
      void rpc("editor.prefs.patch", { shortcuts: value }).catch((error) => {
        console.error("Tine outline: saving shortcuts failed", error);
      });
    });
  });
}
