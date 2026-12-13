# Favorite tree quick filters for Tine

A reduced behavioral port of
[sethyuan/logseq-plugin-favorite-tree](https://github.com/sethyuan/logseq-plugin-favorite-tree).
It keeps the parts of the original that Tine's plugin API can express faithfully:
a page's `[[tag]]` parents, saved Linked References filter combinations, and the
Logseq `fixed::` favorite order. The sidebar tree itself is **not** reproduced;
see [What is not ported](#what-is-not-ported).

## Why this is reduced

Tine plugins are Rust guests that receive one focused block and return inert,
host-validated effects. API 0.2/0.3 has commands, slash commands, fixed block
decorations and scalar settings. It has no DOM, sidebar view, click target,
graph-wide page index, or layout authority. The upstream plugin is mostly a
React sidebar component backed by Logseq's datascript; none of that surface
exists here.

The honest portable subset is the page-header property protocol:

| Upstream behavior | This plugin |
| --- | --- |
| `fixed::` page property orders favorite rows | `Favorite tree: pin this page` writes `fixed::`; `unpin` removes it. Logseq's Favorite Tree reads the same property. |
| `quick-filters::` page property stores filter combinations | Preserved verbatim; read by the two filter commands below. |
| Clicking a quick-filter row applies `filters::` | `Favorite tree: next quick filter` applies the next combination to Tine's `filters::` page property, which drives Linked References. After the last row it clears the filter. |
| Saving a filter combination | `Favorite tree: save current filters` appends the current positive `filters::` set to `quick-filters::`. |
| `hierarchyProperty` (default `tags`) decides a page's parents | `Favorite tree: show parent pages` reads that property from the focused page header and reports its direct `[[page]]` parents. The **Hierarchy property** setting selects another property. |
| Namespace/tag child rows, sidebar resizing, Alt+click expand-all, per-graph expansion state | Not expressible; documented in `port-gap.json`. Tine's own Favorites and namespace views remain the tree surface. |

## Commands

All commands act on the **page-header/property block**, not on a body bullet.
Open it first by clicking the page title or its property rows; Tine then
materializes the page preamble as an ordinary first root and leaves the caret
in it. On a page with no properties yet, press <kbd>ArrowUp</kbd> from the first
body block, or add a property in Tine's page-properties panel and click it.
If a command reports “open the page-header editor”, that step was missed.
Commands also refuse blocks with body text, blocks carrying block-scoped keys
such as `tine.view:: table` or `id::`, and Org blocks, because Tine's
page-header editor is Markdown-only.

### Favorite tree: next quick filter

Cycles a page through its `quick-filters::` combinations:

1. No active filter → first combination.
2. A saved combination is active → the next one.
3. The last combination is active → clears `filters::`.
4. A manually chosen filter that matches no saved combination → first combination.

The command rewrites only `filters::` on the focused page header, for example:

```text
filters:: {"Work" true, "Active" true}
```

Tine's Linked References use that page property, so the result is visible
immediately.

### Favorite tree: save current filters

Build a filter with Tine's Linked References chips, then run this command while
the page header is focused. It appends the positive pages in the current
`filters::` value to `quick-filters::`. Duplicate sets are ignored. A saved row
can later be applied with the cycle command.

### Favorite tree: show parent pages

Upstream decides a favorite's parent from a page property, `tags` by default.
This command reads the same property from the focused page header and reports
the direct `[[page]]` parents:

```text
tags:: [[Project]], [[Area]]
```

reports `Parent pages from tags:: — Project + Area.` Set **Hierarchy property**
to another key (for example `parent`) to read a custom property instead. Missing
properties and values with prose are reported, never guessed.

This resolves the parent set only. A guest cannot enumerate the tagged pages
needed to draw children, so the command does not render a tree and does not
change `tags::`. Tine's native **Tagged Pages** section on the parent page remains
the visible child list.

### Favorite tree: pin this page

Writes the plugin's **Pin order** setting as a page property:

```text
fixed:: 3
```

This is the property the upstream sidebar sorts by. Tine itself orders Favorites
manually, so this command is for graphs shared with Logseq, or for a future
host-side favorite tree. New properties are prepended, matching Tine's own
page-property writer.

### Favorite tree: unpin this page

Removes `fixed::` and leaves every other property byte-for-byte intact.

## `quick-filters::` format

The value is a Logseq string property: one physical line, JSON-quoted, with
`\n` escapes for row breaks. Each row is one combination; `[[page]]` names are
the positive filters; an optional leading number sorts the row.

```text
quick-filters:: "1 [[Work]] [[Active]]\n[[Personal]]\n[[Reading]]"
```

- `1 [[Work]] [[Active]]` — numbered row, sorted first.
- `[[Personal]]` and `[[Reading]]` — unnumbered rows, in authored order.
- Rows are matched against `filters::` as case-insensitive sets, so capitalization
  does not defeat the cycle.
- Only positive (`true`) filters are stored; the upstream format has no
  representation for Tine's exclude chips.

Hand-written unquoted values such as `quick-filters:: [[Work]] [[Active]]` also
work. Saving a combination rewrites the property as one canonical JSON-quoted
line, preserving existing rows.

## Install

Build the release WASM, copy it next to the manifest, check it, then install
both files from one folder in Tine's Settings → Plugins picker:

```sh
cargo build --release
cp target/wasm32-unknown-unknown/release/tine_plugin_favorite_tree.wasm plugin.wasm
node ../../scripts/tine-plugin.mjs check . --json
```

On PowerShell use `Copy-Item` for the second line. In the picker, open the
`favorite-tree` folder and select `manifest.json` **and** `plugin.wasm`
together with Ctrl+click (or Ctrl+A in that folder; extra files are ignored),
then click Open. Tine's dialog cannot select two files from different
directories. The plugin arrives disabled; review it and enable it.
`manifest.json` declares desktop only. The guest is platform-neutral, but
Tine's porting policy requires a smoke test before claiming Android/iOS; that
test has not been run here.

## Development

```sh
cargo test --target x86_64-pc-windows-msvc   # host unit tests (Windows)
cargo build --release                        # wasm32-unknown-unknown, per .cargo/config.toml
```

`plugin.wasm` at the package root is the installable copy of the release build;
refresh it after every build (see Install).

The crate is split into:

- `src/properties.rs` — Markdown properties-only block parsing, byte-faithful
  CRLF/trailing-newline handling, prepend/replace/remove semantics.
- `src/quick_filters.rs` — `quick-filters::` parsing, `filters::` tolerant
  reader/writer, cycle and save state machine.
- `src/hierarchy.rs` — the `hierarchy-property` reader: strict `[[page]]`
  parent extraction from the focused page header.
- `src/lib.rs` — command dispatch, page-header precondition, settings memory,
  notices and effects.

The host unit tests cover property edits, quoted and unquoted quick-filter
values, numbered ordering, filter cycle boundaries, duplicate saving, tag and
custom-property parent resolution, missing/unreadable hierarchy values, non-header
refusal, Org refusal, settings reset, and wire field names.

## What is not ported

`port-gap.json` records four host gaps with proposed capabilities:

- `views.register.favorite-tree` — a host-rendered nested favorites surface.
- `graph.read.pages` — bounded page/property index for namespace and tag
  children.
- `views.register.quick-filters` — host-rendered clickable filter rows.
- `sidebar.width` — resizable sidebar split.

Tine's existing Favorites and namespace views already cover most of the first
gap's user value. This plugin deliberately does not imitate a tree with text,
notices, encoded markup, or a synthetic page.

## Provenance and license

- Upstream: `sethyuan/logseq-plugin-favorite-tree`, v1.2.1 bundle
  `dist/plugin-5bccead9.js` (SHA-256
  `658be0db…e30e30d9`). No source or markup was copied; this is a behavioral
  port of the property protocol.
- The archived upstream package contains no LICENSE file; its license is recorded
  as unknown in `manifest.json`. This port's own code is MIT (see `LICENSE`).
- AI-primary development (`aiDevelopment: "primary"`), reviewed and published as
  a Tine community plugin.
