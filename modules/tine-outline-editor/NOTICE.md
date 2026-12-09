# License and adaptation notice

The runtime under `vendor/tine/` is copied from Tine 0.10.0-beta.2 and is licensed
under GNU Affero General Public License v3.0 only. The complete license is at
`vendor/tine/LICENSE`; source provenance is recorded in `vendor/tine/UPSTREAM.md`.
Tine's upstream README also documents its Logseq-derived CSS and asset notices.

The Obsidian host adapter, iframe bootstrap, RPC transport and Vault graph
service are integration code in this module. The copied Tine block editor,
outline/document operations, renderer, CodeMirror integration and Markdown
serializer are not replaced by the host's existing `md-editor` implementation.

The module does not build or ship Tine's native Rust desktop shell at runtime;
the complete upstream source, including the Tauri shell, is vendored for
provenance and standalone desktop builds. Native application surfaces such as
graph switching, Git, publishing, quick sharing and community plugin management
are outside this module's Obsidian UI. Browser-core graph reads, outline
editing and the Tine page-save protocol are retained through the Obsidian
adapter.
