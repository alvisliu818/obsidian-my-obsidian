# Hover Editor

- Upstream: https://github.com/nothingislost/obsidian-hover-editor
- Version: 0.11.31
- License: MIT (see LICENSE in this directory)
- Entry: main.cjs, built from the upstream GitHub Release main.js without source changes.
- Integration: loaded through the host's equire bridge; module settings migrate from the standalone plugin id on first use.
- Styles: upstream styles.css is merged into the repository root styles.css under a dedicated section.
- Note: Release main.js 原样作为 main.cjs，经宿主 require 桥加载；styles.css 并入根样式。
