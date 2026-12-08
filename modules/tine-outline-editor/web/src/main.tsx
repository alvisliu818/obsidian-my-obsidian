/**
 * Embedded Tine bootstrap for the Obsidian outline editor view.
 *
 * This is upstream `src/main.tsx` minus the native desktop shell: the same
 * Solid app, provider tree, router, panes, block editor and renderer are
 * mounted unchanged. Only two things are ours: the iframe sizing/hide-chrome
 * stylesheet and the "open the vault file this view was created for" step.
 */
import { createEffect, createRoot } from "solid-js";
import { render } from "solid-js/web";
import { App } from "@tine/App";
import "@tine/session";
import { initParser } from "@tine/render/parse";
import { applyAccent, applyTheme } from "@tine/ui";
import { backend } from "@tine/backend";
import { startUiLanguage } from "@tine/i18n/preference";
import { installBackendClock } from "@tine/journal";
import { firstLoadDone } from "@tine/graphSession";
import { mainPaneRouter } from "@tine/router";
import { installPlatformAttribute } from "@tine/nativeChrome";
import { installSystemInsetOwner } from "@tine/systemInsets";
import { installEditableEmojiPlatform } from "@tine/editableEmoji";
import { installTextareaPrimarySelectionGuard } from "@tine/textareaPrimarySelection";
import { installMiddleClickPasteGuard } from "@tine/middleClickPaste";
import "@tine/lsShimInstall";
import { installVaultAssets } from "./vaultAssets";
import { installTreeLinks } from "./treeLinks";
import { installPageSwitch } from "./pageSwitch";
import { installEditorPrefs } from "./editorPrefs";
import { installGraphCore } from "./graphCore";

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
installVaultAssets();
applyTheme();
applyAccent();
installBackendClock(() => backend().localClock());

const search = new URLSearchParams(window.location.search);
const targetPath = search.get("path") ?? "";
const targetName = search.get("name") ?? "";

function openTargetOnce() {
  if (!targetPath) return;
  let opened = false;
  createRoot(() => {
    createEffect(() => {
      if (opened || !firstLoadDone()) return;
      opened = true;
      // The route pins the exact vault-relative file, so duplicate page names
      // and frontmatter titles cannot open the wrong note.
      queueMicrotask(() => {
        try {
          mainPaneRouter.openFile(targetPath, targetName || "Untitled", "page", {
            inPlace: true,
          });
        } catch (error) {
          console.error("Tine outline: could not open", targetPath, error);
        }
      });
    });
  });
}

const root = document.getElementById("root")!;
const parserSettled = initParser().catch((error) => console.error("lsdoc-wasm init failed", error));
const languageReady = startUiLanguage().catch((error) =>
  console.error("ui language unavailable", error)
);

void Promise.all([parserSettled, languageReady]).then(
  () => {
    root.replaceChildren();
    render(() => <App />, root);
    openTargetOnce();
    // After the app exists: Tine's backend singleton and the parser are both up.
    installTreeLinks();
    installPageSwitch();
    installEditorPrefs();
    installGraphCore();
  },
  (error) => {
    console.error("Tine outline failed to start", error);
    root.textContent = `Tine 大纲编辑器启动失败：${String(error)}`;
  }
);
