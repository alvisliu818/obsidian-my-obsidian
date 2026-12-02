# Sync Engine（并入说明）

- 上游：https://github.com/hesprs/sync-engine
- 许可：MIT（Copyright (c) 2026 Hēsperus and All Contributors）
- 收编版本：`3.4.3`
- 上游提交：`17e698e341e17596edea24fcf7cddd735d09088b`（2026-11-28）
- 宿主模块 id：`sync-engine`；descriptor 将 `manifest.version` 固定为 `3.4.3`，
  并 `migrateFrom: "sync-engine"`，首次启动继承独立版 `data.json`。

## 为什么走预构建产物

上游是 Bun + Turbo + tsdown 的独立插件工程（Solid/UnoCSS、自研 SynthKernel、
`bun.lock` 为 1.4.x 格式）。把源码直接塞进宿主的 esbuild/tsc 程序会与别名、
严格类型检查、CSS loader 冲突，因此和 `llm-hub` / `lmath` 一样：

- 源码整仓保留在 `modules/sync-engine/`，不进入宿主 `tsconfig` 的 include；
- 宿主只 `require("../modules/sync-engine/dist/main.cjs")`；
- 后端模块（S3/WebDAV/GDrive/Dropbox/加密/智能合并/i18n）是运行时 ESM，
  由 Sync Engine 的模块管理器从插件目录的 `modules/*.js` 发现并加载。

## 重新构建

```powershell
cd modules\sync-engine
bunx bun@1.4.4 install --frozen-lockfile
cd packages\plugin
bunx bun@1.4.4 run build:plugin
# 上游产物是 dist/main.js；宿主 require 桥要 CJS 扩展名：
Copy-Item ..\..\dist\main.js ..\..\dist\main.cjs -Force
cd ..\..
node ..\..\scripts\merge-sync-engine-styles.mjs
```

说明：上游 `package.json` 是 `"type": "module"`，如果直接 `require` 它的
`.js`，esbuild 会把 `module.exports` 当 ESM 全局变量处理并告警；落成 `.cjs`
后按扩展名走 CJS，产物本身仍是上游的 CJS bundle（`module.exports = SyncEngine`）。

## 官方运行时模块

`dist/modules/` 下是 `https://sync.consensia.cc/modules.json` 发布的官方构建，
下载时逐个按清单 `integrity` 做 sha256 校验：

| 模块 | 版本 |
| --- | --- |
| `s3` | 1.0.2 |
| `webdav` | 1.1.1 |
| `gdrive` | 1.0.3 |
| `dropbox` | 0.1.3 |
| `encryption` | 1.0.2 |
| `smart-merge` | 1.1.1 |
| `i18n-zh` / `i18n-zh-TW` / `i18n-ru` | 1.0.2 |
| `rclone-s3-timestamp` | 0.1.1 |

部署脚本把它们复制到 `<插件目录>/modules/`；Sync Engine 首次启动会扫描到
这些文件并写入自己的模块记录，默认全部 **disabled**，在“模块管理”里按需
启用（启用后才会出现对应后端设置）。用户自行装了更高版本时部署脚本保留
目标版本，不降级。

## 注意

- 官方模块默认 `source` 指向 `https://sync.consensia.cc/modules.json`；
  本地文件只是离线基线，模块自动更新仍会走上游源（版本相同不会重复下载）。
- `s3` 与 `encryption` 的配合：加密开启后，远端对象是密文；关闭加密不会
  自动解密历史对象，切换前先按上游提示处理。
- 宿主根 `styles.css` 已并入 `dist/styles.css`；改上游样式后必须重跑
  `scripts/merge-sync-engine-styles.mjs`，否则同步面板裸样式。
