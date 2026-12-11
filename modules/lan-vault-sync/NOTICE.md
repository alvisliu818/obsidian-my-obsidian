# LAN Vault Sync

This module merges two LAN sync implementations behind one module switch:

1. **Upstream real-time sync** — `senjanson/lan-vault-sync` v0.5.4, MIT.
   Source snapshot: https://github.com/senjanson/lan-vault-sync
   - Yjs CRDT text sync, binary attachment sync in chunks, AES-256-GCM
     transport, UDP discovery + manual peer addresses, QR/protocol pairing.
   - Version history, recovery center, sync log, diagnostics, health rules,
     delete breaker and bulk-delete confirmation.
   - Phone is client-only; desktop can accept incoming connections.
   - Upstream state lives in `<config>/plugins/lan-vault-sync/` (CRDT state,
     file index, conflicts, history, logs), as in the standalone plugin.

2. **Manual three-way sync** — this repository's earlier LAN sync work.
   - Desktop HTTP server (`/api/lan-sync/*`, token auth, 4 MB chunks,
     resumable writes, path traversal protection).
   - Phone/desktop client using Obsidian `requestUrl`.
   - Explicit tasks: local folder ↔ remote shared root, include/exclude,
     direction, per-file size limit.
   - Preview plan, select items, execute, three-way baseline, conflict
     copies, deletion propagation/protection.
   - State: `lan-sync-settings.json` and `lan-sync-baseline.json` sidecars in
     the host plugin folder; it never reads or writes the upstream CRDT state.

## Integration changes

- Upstream source is vendored under `src/upstream/` with its relative imports
  intact. The only source edits are:
  - `openManualSyncPanel()` no-op hook on the upstream plugin class.
  - A "Manual three-way sync" section in the upstream settings tab.
- `src/main.ts` extends the upstream plugin, creates the manual controller,
  registers the ribbon/command, and guards real-time start while a manual task
  is running.
- Manual settings are stored separately because the upstream settings writer
  rewrites its whole data object.
- The root stylesheet appends the upstream `styles.css` section.

## License

Upstream code is MIT; see `LICENSE`. The manual engine is part of this
repository (GPL-3.0).
