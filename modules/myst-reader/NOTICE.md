myst-reader v1.0.5
=================

Upstream    https://github.com/yoav-palti/myst-reader
Author      yoav-palti
License     MIT (see LICENSE) — the aggregate plugin is GPL-3.0; MIT is
            permissive and may be redistributed inside it provided this
            notice and the upstream license travel with the code.
Version     1.0.5, minAppVersion 1.7.2 (upstream b87f5c3)

What it does
------------
Renders a documented subset of MyST Markdown in Obsidian's **native Markdown
editor**: Reading view (markdown postprocessor) and Live Preview (CM6
StateField). Supported directives include admonitions/dropdowns, math with
labels, figure/image, code/code-block/code-cell, list-table/table, rubric,
epigraph/pull-quote, and sandboxed raw HTML. The note source is never
rewritten; source mode always shows the original Markdown.

Integration
-----------
- `src/main.ts` is imported directly in the host's `src/main.ts`; the module
  descriptor registers it as `myst-reader` with version 1.0.5.
- `desktopOnly: false`: the upstream plugin targets both desktop and mobile.
- `skipWhenPluginEnabled: "myst-reader"`: if the standalone plugin is still
  enabled, the merged module yields instead of registering a second editor
  extension and markdown postprocessor.
- CM6 imports resolve to Obsidian's own `@codemirror/state` and
  `@codemirror/view` (host build externals), so Live Preview decorations share
  the same editor instance as the native editor.
- `styles.css` is merged into the host's `styles.css` under
  `/* ==================== MyST Reader (modules/myst-reader) ==================== */`.
  The host stylesheet is hand-maintained and must be merged into, never
  overwritten.

Changes relative to upstream
----------------------------
No functional changes to the renderer. The only adaptations are host-side:

1. Upstream `tests/myst.test.ts` was switched from `node:test` to vitest
   (`import { test } from "vitest"`); assertions are unchanged.
2. Upstream `tests/host.test.mjs` was re-expressed as `tests/host.test.ts`
   against the host's vitest + happy-dom setup. It covers the same surface:
   registration, Reading view, Live Preview decoration lifecycle, raw HTML
   sandbox/cleanup, unsafe paths, and MathJax injection. The old esbuild/vm
   harness is not used because the host compiles the module directly.
3. `obsidian-stub.js` and `vitest.config.ts` mirror the existing
   `modules/latex-delimiter-renderer` test setup.

Verification
------------
`npx vitest run --root modules/myst-reader` — 35 tests pass (23 parser/render
tests + 12 host-adapter tests).
