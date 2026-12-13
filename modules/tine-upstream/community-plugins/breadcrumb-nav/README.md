# Breadcrumb Nav — not expressible as a Tine plugin (port gap)

Upstream: `b-yp/logseq-page-breadcrumb`, in the rewritten form distributed as a
single `index.html` (38,906 bytes) plus a bundled `logseq.libs.js`. Its
user-visible behavior:

- a persistent trail `page > root > ... > current block` in the page header;
- hovering a crumb lists that level's sibling blocks;
- a trailing `▸` lists the next level, with hover-to-drill-down submenus;
- clicking an entry expands collapsed ancestors, scrolls the block to the top,
  and leaves the selection and caret untouched.

## Why there is no `manifest.json` / `plugin.wasm` here

Tine plugins are WebAssembly guests behind a deliberately narrow API (see
`docs/plugins/README.md`, `src/plugins/protocol.ts`, `src/plugins/manifest.ts`).
API 0.2/0.3 grants only:

- `commands.register`, `slash-commands.register`, `block-decorations.register`,
  `graph.read.visible`, `graph.write.block`, `settings.read`, `settings.write`;
- effects `notice`, `replace-block-text`, `insert-at-caret`,
  `block-decoration`, `set-setting` — every one of them inert and host-validated;
- one focused block per command (`id`, `raw`, `parentId`, `depth`, `format`).

So a guest cannot draw a bar, cannot open a menu, cannot navigate, and cannot
read an ancestor's text or the page title. Block decorations would be the only
positional surface, and the host does not run them in production yet:
`PluginManager.decorateBlocks` is annotated “Not called in production; the
dynamic decoration client waits for the plugin API design” (`src/plugins/manager.ts:421`).

Per the project's own porting rule (“if the behavior does not fit, stop and
document the missing semantic operation”), this package ships a gap report
instead of a look-alike that would encode a menu in notices.

## Where the feature actually lives

The maintained implementation is host-side code in the Tine fork, on branch
`feat/beta-tag-tree-breadcrumb`:

- `src/components/PageBreadcrumb.tsx` — trail, sibling/next-level menu, drill-down;
- `src/styles/breadcrumb.css` — bar and popup styling;
- `src/components/PageBreadcrumb.test.tsx` — menu and hover coverage.

It is installed as part of Tine itself, not as a plugin.

## What would make this portable

`port-gap.json` names the four missing host operations and the smallest
capability that would express each one:

| Gap | Proposed capability |
| --- | --- |
| Host-rendered trail in the page header | `views.register.breadcrumb` |
| Bounded ancestor read (parent texts + page title) | `graph.read.block-chain` |
| Reveal a block (expand ancestors, scroll to top) | `editor.reveal-block` |
| Host-rendered anchored popup menu | `views.register.popup-menu` |

None of them hands a guest DOM, HTML, CSS, native calls or graph-wide access.
