# tine-seen

Headless CLI port of Tine's native `owner::seen::last_changed` walk, used by the
Obsidian host's bullet-history hover. It is deliberately built against the same
`tine-core` revision and the same structural aligner as the Tauri app, so the
per-block attribution is not a line diff.

Input: `tine-seen <graph-root> <graph-relative-page>`, with the current page
text on stdin (the exact text Tine's `seenPageSnapshot` produces). Output is a
JSON array of `{ block_path, changed: { kind, time? } }`, where `kind` is
`committed`, `uncommitted`, `history_limit`, or `unknown`.

Build from the Tine workspace:

```powershell
$env:CARGO_TARGET_DIR = "E:\HOME\Code\tine\tine\target"
cargo build --manifest-path tools/tine-seen/Cargo.toml
```

The produced `target/debug/tine-seen.exe` is deployed next to the Obsidian plugin
as `tine-seen.exe`.
