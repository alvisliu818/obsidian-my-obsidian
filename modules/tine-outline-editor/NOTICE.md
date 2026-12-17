# License and adaptation notice

The runtime is built from the Tine fork working tree at `../../../../tine`, copied
from Tine 0.10.0-beta.2 and licensed under GNU Affero General Public License v3.0
only. The complete license is at `../../../../tine/LICENSE`; source provenance is
recorded in `UPSTREAM.md` and in the fork's Git history. Tine's upstream README
also documents its Logseq-derived CSS and asset notices.

The Tine source is a build-time dependency only: it lives outside the main
repository (at `E:\HOME\Code\tine`) and is not copied into the deployed Obsidian plugin.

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
