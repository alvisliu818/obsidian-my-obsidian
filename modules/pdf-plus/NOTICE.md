# PDF++

- Upstream: https://github.com/RyotaUshio/obsidian-pdf-plus
- Version: 0.40.31
- License: MIT (see LICENSE in this directory)
- Entry: main.cjs, built from the upstream GitHub Release main.js.
- Local patch: `Lib.checkForUpdates` no longer calls `console.error` when the GitHub release check fails (e.g. HTTP 403 rate limit), so startup stays quiet while update checking still degrades gracefully.
- Integration: loaded through the host's equire bridge; module settings migrate from the standalone plugin id on first use.
- Styles: upstream styles.css is merged into the repository root styles.css under a dedicated section.
- Note: Release main.js 原样作为 main.cjs，经宿主 require 桥加载；styles.css 并入根样式。
