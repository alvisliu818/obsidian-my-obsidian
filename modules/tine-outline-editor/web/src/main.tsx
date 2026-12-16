/**
 * Embedded Tine bootstrap for the Obsidian outline editor view.
 *
 * This is upstream `src/main.tsx` minus the native desktop shell: the same
 * Solid app, provider tree, router, panes, block editor and renderer are
 * mounted unchanged. Only two things are ours: the iframe sizing/hide-chrome
 * stylesheet and the "open the vault file this view was created for" step.
 */
import { render } from "solid-js/web";
import { App } from "@tine/App";
import "@tine/session";
import { bindHost } from "@tine/document";
import { initParser } from "@tine/render/parse";
import { applyAccent, applyTheme } from "@tine/ui";
import { backend } from "@tine/backend";
import { startUiLanguage } from "@tine/i18n/preference";
import { installBackendClock } from "@tine/journal";
import { mainPaneRouter } from "@tine/router";
import { installPlatformAttribute } from "@tine/nativeChrome";
import { installSystemInsetOwner } from "@tine/systemInsets";
import { installEditableEmojiPlatform } from "@tine/editableEmoji";
import { installTextareaPrimarySelectionGuard } from "@tine/textareaPrimarySelection";
import { installMiddleClickPasteGuard } from "@tine/middleClickPaste";
import "@tine/lsShimInstall";
import { installVaultAssets } from "./vaultAssets";
import { setPageRelativeResources } from "@tine/resourcePath";
import { installTreeLinks } from "./treeLinks";
import { installPageSwitch } from "./pageSwitch";
import { installBlockReveal } from "./blockReveal";
import { installEditorPrefs } from "./editorPrefs";
import { installGraphCore } from "./graphCore";
import { installPageHost } from "./pageHostRemote";
import { installSaveBridge } from "./saveBridge";
import { installHostCommands } from "./hostCommands";
import { rpc } from "./rpc";

// Same style layers as Tine's desktop entry, in the same order.
import "@tine/styles/inter.css";
import "@fontsource-variable/noto-emoji/wght.css";
import "katex/dist/katex.min.css";
import "pdfjs-dist/web/pdf_viewer.css";
import "@tine/styles/theme.css";
import "@tine/styles/editableEmoji.css";
import "@tine/styles/app.css";
import "@tine/styles/settingsRows.css";
import "@tine/styles/guideLevels.css";
import "@tine/styles/touchGestures.css";
import "@tine/styles/topbar.css";
import "@tine/styles/readiness.css";
import "@tine/styles/themePresentation.css";
import "@tine/styles/pdf-workspace.css";
import "@tine/styles/settingsControls.css";
import "@tine/styles/query.css";
import "@tine/styles/query-calm.css";
import "@tine/styles/conflicts.css";
import "@tine/styles/allPages.css";
import "@tine/styles/namespacesView.css";
import "@tine/styles/comments.css";
import "@tine/styles/region-failure.css";
import "@tine/styles/published.css";
import "./embed.css";

document.documentElement.classList.add("tine-embed");

installPlatformAttribute();
installSystemInsetOwner();
installEditableEmojiPlatform();
installTextareaPrimarySelectionGuard();
installMiddleClickPasteGuard();
// Obsidian notes author local resource links relative to the note's own
// directory (or the vault root), not to Tine's graph-root `assets/` folder.
setPageRelativeResources(true);
installVaultAssets();
applyTheme();
applyAccent();
installBackendClock(() => backend().localClock());

const search = new URLSearchParams(window.location.search);
const targetPath = search.get("path") ?? "";
const targetName = search.get("name") ?? "";
const targetKind = search.get("kind") === "journal" ? "journal" : "page";

let settlePageHost: () => void = () => {};
const pageHostBound = new Promise<void>((resolve) => {
  settlePageHost = resolve;
});

// Start the expensive parser and locale load immediately, but do not block
// the first paint on them. The app shell can mount while the 1.5MB WASM module
// compiles; page.open waits on `pageHostBound`, which below is only resolved
// after both parser and language are settled.
const parserSettled = initParser().catch((error) => console.error("lsdoc-wasm init failed", error));
const languageReady = startUiLanguage().catch((error) =>
  console.error("ui language unavailable", error)
);

/** The browser mock preloads a graph before `loadGraphPath`, so its early
 *  "already current" branch never binds the native document host. Binding it
 *  here makes Tine acquire pages from the kernel's PageHost. `page.ready` waits
 *  for this promise, so the host view never sends a page before the binding
 *  exists and the first edit already runs through the kernel. */
async function bindPageHost(): Promise<void> {
  try {
    // A page must not be released to Tine until its renderer exists.
    await Promise.allSettled([parserSettled, languageReady]);
    const started = Date.now();
    // The page host is a thin bridge to the kernel and does not need the
    // whole-vault graph. Waiting for the first graph load used to make a cold
    // vault give up after 20s, leaving every later page.open unanswered.
    try {
      await bindHost();
      void rpc("page.diag", { line: `main bindHost ok ${Date.now() - started}ms` }).catch(
        () => undefined
      );
    } catch (error) {
      void rpc("page.diag", {
        line: `main bindHost FAILED ${String((error as Error)?.message ?? error)}`,
      }).catch(() => undefined);
      return;
    }
    // `?path=` remains for an embed that opens its first page by route instead
    // of the host's page.open event.
    if (!targetPath) return;
    try {
      mainPaneRouter.openFile(targetPath, targetName || "Untitled", targetKind, {
        inPlace: true,
      });
    } catch (error) {
      console.error("Tine outline: could not open", targetPath, error);
    }
  } finally {
    settlePageHost();
  }
}

const root = document.getElementById("root")!;
// Mount the shell first. Parser/locale continue in parallel; `bindPageHost`
// holds the first page until they settle, so nothing renders half-parsed.
try {
  root.replaceChildren();
  // 先换 page host，再挂 App：App 挂载时 document host 就会订阅 page-mail。
  installPageHost();
  installSaveBridge();
  installHostCommands();
  render(() => <App />, root);
  installTreeLinks();
  installPageSwitch(pageHostBound);
  installBlockReveal();
  installEditorPrefs();
  installGraphCore();
  void bindPageHost();
} catch (error) {
  console.error("Tine outline failed to start", error);
  root.textContent = `Tine 大纲编辑器启动失败：${String(error)}`;
}
