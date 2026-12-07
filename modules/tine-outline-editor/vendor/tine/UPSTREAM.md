# Tine runtime provenance

- Upstream project: Tine
- Upstream version: 0.10.0-beta.2
- Source working tree: `E:\HOME\Code\tine\tine`
- Base commit: `1ea923cec4a43e4aeaec9e15bd8482d5278dbf08`
- Snapshot date: 2026-12-07
- License: AGPL-3.0-only; see `LICENSE` and the upstream README's licensing notes.

This directory is a source snapshot, not a Git submodule and not a build-time
reference to the source checkout. The source checkout was dirty only in
`docs/UI-REGRESSION-TESTING.md` and the untracked `Tine Dev.cmd`; neither is part
of the editor runtime snapshot.

The snapshot excludes upstream test files, guard tests, snapshots and the
`src/tests` harness. Runtime source, styles and generated WASM artifacts retain
their upstream relative paths. Obsidian integration lives outside this directory
where possible; the Vite build aliases the backend/platform boundary instead of
forking block editing, document, parsing or serialization code.

When updating, replace the runtime snapshot as one unit, retain the same entry
points, update the commit/version above, and run the module's upstream-parity and
Markdown round-trip suites. Do not mix generated WASM JS and base64 payloads from
different Tine revisions.
