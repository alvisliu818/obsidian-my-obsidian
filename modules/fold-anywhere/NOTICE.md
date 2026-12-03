fold-anywhere 2.1.1
===================

Upstream    https://github.com/Quorafind/Obsidian-Fold-Anywhere
Author      Boninall (Quorafind)
License     MIT — the upstream manifest/package declare MIT; no separate
            LICENSE file is present in the upstream checkout. The aggregate
            plugin is GPL-3.0; MIT is permissive and may be redistributed
            inside it provided this notice and the upstream license travel
            with the code.
Version     2.1.1, minAppVersion 0.15.0

What it does
------------
Fold any text by inserting paired markers (`%% REGION %%` /
`%% ENDREGION %%`), by line markers, or by selecting text and using the
plugin command. Fold markers render as clickable icons in Live Preview.
Also exposes editor context-menu entries, commands, and an "auto fold on
load" setting. Fold ranges are persisted per file in the `aw-folds`
localStorage key.

Why it is imported directly instead of a require bridge
------------------------------------------------------ 
The upstream source is five TypeScript files and compiles against the
host's strict tsconfig after mechanical adaptation. `@codemirror/*` is
already externalized by esbuild (Obsidian provides the runtime copy), and
`monkey-around` is already a host dependency. Direct import keeps the
folding extension, commands and setting tab type-checked with the rest of
the host.

Changes relative to upstream
----------------------------
- Settings model moved to `src/settings.ts`; plugin entry, fold service and
  line utilities import it directly. This removes a runtime import cycle
  (upstream's fold service imported the plugin entry only for a type).
- `App.loadLocalStorage("aw-folds")` is normalized for both parsed-object
  and JSON-string return shapes. Upstream called `JSON.parse` unconditionally
  and silently lost saved folds when Obsidian returned an object.
- Removed `lodash.cloneDeep` (a shallow copy is sufficient for this flat
  settings record); removed the now-unused `foldState` / `StateEffect`
  imports and a dead `lineFoldEndMatch` read. Added explicit `this` types
  to the `monkey-around` wrappers required by the host tsconfig.
- Removed the upstream `console.log(parsedFolds, file)` startup noise.
- The custom `fold-horizontal` icon uses `stroke: currentColor` instead of
  hard-coded black, so menu/command icons inherit the active theme.
- Styles: `.button-container` is scoped under `.fold-anywhere-ask-modal`;
  the rest of `styles.css` is unchanged.
- Module descriptor yields to the standalone `fold-anywhere` plugin when
  it is still enabled (`skipWhenPluginEnabled`), so both copies never
  register duplicate commands/extensions. Standalone settings are inherited
  once through `migrateFrom`.

Surfaces covered
----------------
  Native editor Live Preview   registerEditorExtension
  Logseq block editor          per-block CM6 extension (see limitation below)
  Context menu / commands      registerContextMenu / registerCommands

Known limitations
-----------------
- The Logseq/`md-editor` block editor mounts one independent CM6 document
  per block. A region that spans multiple blocks cannot be folded as one
  range; only markers inside the focused/editable block are actionable.
  Read-only static blocks hide `%%` comments and therefore show no marker.
- Fold ranges are persisted in the `aw-folds` localStorage key, keyed by
  file path.
- `patchObsidianFoldMethods` wraps the private Obsidian `getFoldInfo` /
  `applyFoldInfo` methods to persist `aw-folds` alongside native folds.
  Behaviour may change if Obsidian changes those private methods.
- Auto-fold on load runs on `workspace.onLayoutReady` for native
  `MarkdownView` editors only; the block editor gets the extension but
  its persisted auto-fold pass is not separately iterated.
