# Tine source provenance

- Upstream project: Tine
- Upstream version: 0.10.0-beta.2
- Source working tree: `E:\HOME\Code\tine-repo` (legacy path `E:\HOME\Code\tine\tine` is a directory junction)
- Base commit: `ec5b6c7943bf7f3ef6a59643b45762eefa1c08b4`
- Snapshot date: 2026-12-09
- Snapshot scope: full Git-tracked source tree from `git archive HEAD`
- Snapshot size: 6404 tracked files, about 90 MB
- License: AGPL-3.0-only; see `LICENSE` and the upstream README's licensing notes.

This directory is a source snapshot, not a Git submodule and not a build-time
reference to the source checkout. It contains the complete upstream source
needed to build the Tine desktop application independently:

- `src/`, `public/`, `fixtures/`, `index.html` and the Vite configs
- `package.json`, `package-lock.json` and the release scripts
- `Cargo.toml`, `Cargo.lock`, `crates/` and `src-tauri/` (including the tracked
  Android project config under `src-tauri/gen/android`)
- `docs/`, `website/`, `packaging/`, `flatpak/`, `fastlane/`, `plugin-sdk/`,
  `community-plugins/`, `tools/` and `tests/`

The source checkout was dirty only in `docs/UI-REGRESSION-TESTING.md` and the
untracked `Tine Dev.cmd`; neither is part of this snapshot.

The archive intentionally excludes untracked build products, which are
reproducible and must not be committed:

- `.git/` and nested Git repositories
- `node_modules/`
- `target/`
- `dist/`
- `src-tauri/gen/**` build outputs (the tracked Android project configuration
  remains)
- local screenshots, test results and agent scratch files

The Obsidian integration lives outside this directory. The module's Vite build
aliases the backend/platform boundary instead of forking block editing,
document, parsing or serialization code. The plugin does not build or ship the
Tauri desktop shell at runtime; the full source is vendored so the desktop
application can still be built from this checkout.

Five runtime files retain the integration patches that existed in the previous
subset snapshot; all other tracked files are byte-identical to upstream `HEAD`:

- `src/components/Page.tsx`
- `src/journal.ts`
- `src/journalSections.ts`
- `src/keybindings.ts`
- `src/navSettings.ts`

These patches add the embed hooks the Obsidian iframe adapter imports
(`displayJournalTitle`, `setExternalPaletteCommandSource`,
`setShowHelpButtonListener`, `journalSectionsPages`) and keep journal headings
in sync with the host graph's title format.

The snapshot contains upstream test fixtures with paths longer than Windows'
legacy `MAX_PATH`; check this repository out with `git config core.longpaths
true` on Windows.

## Standalone desktop build

```powershell
cd modules\tine-outline-editor\vendor\tine
npm ci
npx tauri build --no-bundle

$env:TINE_GRAPH = "E:\HOME\BaiduSyncdisk"
.\target\release\tine.exe
```

`npm run app` starts the full Tauri development window. Desktop builds need
Node.js 22.13+, Rust/Cargo and the platform WebView (WebView2 on Windows). The
Android/iOS projects are not part of the desktop build.

When updating, replace the whole snapshot from the new upstream `HEAD` with
`git archive`, retain the same entry points, update the commit/version above,
and run both the module's upstream-parity/Markdown round-trip suites and a
standalone `npx tauri build --no-bundle`.
