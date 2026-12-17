# Tine source provenance

- Upstream project: Tine
- Upstream version: 0.10.0-beta.2
- Fork remote: `ssh://git@github.com/alvisliu818/tine.git`
- Working tree: `../../../../tine` (outside this repository: `E:\HOME\Code\tine`)
- Base commit: `ec5b6c7943bf7f3ef6a59643b45762eefa1c08b4`
- Fork sync commit: `ea83447` (`chore: sync Tine 0.10.0-beta.2 snapshot with Obsidian outline patches`)
- Fork lockfile commit: `6aa5143` (`chore: add pnpm lockfile`)
- Fork PowerShell-highlight commit: `f1a9cce` (`feat: highlight PowerShell fenced code blocks`)
- Fork fast-launcher commit: `4243359` (`chore: add fast Windows dev launcher`)
- Fork language-set commit: `639f19a` (`feat: register more fenced code block languages`)
- Fork launcher-guidance commit: `b77170d` (`docs: update Fast launcher first-run guidance`)
- Fork launcher-lifecycle commit: `955adab` (`Tie Tine Dev Fast to a job object so console and window close each other`)
- Fork page-relative resources commit: `dcf5ac5` (`feat: resolve page-relative resource paths in embedded hosts`)
- Fork assets-relative-path commit: `54c8129` (`fix: resolve assets/ paths relative to the owning page`)
- Fork embedded-scroll-memory commit: `8a3475c` (`fix: skip scroll memory writes in Obsidian embed`)
- Fork route-loading keep commit: `bd5b262` (`fix: keep previous page visible while next route loads`)
- License: AGPL-3.0-only; see `../../../../tine/LICENSE` and the upstream README's licensing notes.

The Tine source is a **build-time dependency**, not part of this repository's
tracked tree. It lives outside the repository at `E:\HOME\Code\tine`;
`tine-kernel` and this module reference it by relative path. The deployed Obsidian plugin contains only built artifacts, never Tine
source.

The fork working tree contains the full Git-tracked source of Tine 0.10.0-beta.2:
`src/`, `crates/`, `src-tauri/`, `scripts/`, `docs/`, `website/`, `packaging/`,
`flatpak/`, `fastlane/`, `plugin-sdk/`, `community-plugins/`, `tools/` and
`tests/`. Build products (`node_modules/`, `target/`, `dist/`, untracked
`src-tauri/gen` outputs) are excluded.

Seven runtime files retain the integration patches required by the Obsidian
iframe adapter; all other tracked frontend files match the base commit byte-for-byte:

- `src/components/Page.tsx`
- `src/journal.ts`
- `src/journalSections.ts`
- `src/keybindings.ts`
- `src/navSettings.ts`
- `src/App.tsx` (skip Tine's background flush when `?host=obsidian`; the Obsidian save-control owns saving)
- `src/scrollMemory.ts` (skip persisting `tine.scroll` into notes when `?host=obsidian`, so reading/scrolling/app switching never dirties a note in manual-save mode)

The fork also carries the manual-save hold hook in
`crates/tine-store/src/page_host/{mod,progress,binding_publication,conformance}.rs`
(`PageHost::set_hold_saves`; dirty pages stay in memory until `save_now`).

These patches add the embed hooks imported by this module
(`displayJournalTitle`, `setExternalPaletteCommandSource`,
`setShowHelpButtonListener`, `journalSectionsPages`) and keep journal headings
in sync with the host graph's title format.

The fork also carries page-relative resource resolution for embedded hosts
(`dcf5ac5`, `54c8129`): `src/resourcePath.ts`, `src/pagePathForBlock.ts`,
`src/render/inline.tsx`, `src/render/PdfAssetLink.tsx`,
`src/render/relativeFileLink.ts`, `src/render/externalPdfPath.ts`,
`src/components/AudioOverlay.tsx`, `src/pageIconImage.ts` and `src/ui.ts`.
It is dormant by default; this module enables it at boot with
`setPageRelativeResources(true)` so Obsidian notes resolve `./img.png`,
`../media/clip.mp4`, `/root-img.png`, `assets/photo.png` and PDFs from their
own directory (or the vault root). Every in-graph name — including paths under
`assets/` — reaches the Obsidian adapter with a leading `/` (vault-root
marker); legacy `assets/`-relative names are kept only when page-relative
resolution is off.

The fork uses pnpm (`packageManager: pnpm@12.6.0`); install with
`pnpm install --frozen-lockfile`.

The source tree contains upstream test fixtures with paths longer than Windows'
legacy `MAX_PATH`; check it out with `git config core.longpaths true` on Windows.

## Standalone desktop build

```powershell
cd E:\HOME\Code\tine
pnpm install --frozen-lockfile
pnpm exec tauri build --no-bundle

$env:TINE_GRAPH = "E:\HOME\BaiduSyncdisk"
.\target\release\tine.exe
```

`pnpm run app` starts the full Tauri development window. Desktop builds need
Node.js 22.13+, pnpm 12.6+, Rust/Cargo and the platform WebView (WebView2 on
Windows). The Android/iOS projects are not part of the desktop build.
