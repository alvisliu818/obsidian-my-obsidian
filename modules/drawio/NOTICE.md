# Drawio 模块收编说明

- 上游：<https://github.com/doge-liang/obsidian-drawio>
- 收编版本：`0.7.2`（manifest id：`drawio-editor`）
- 源码快照 commit：`d8def5b2d79b7b0b112a91f594b813437bc639d6`
- 模块目录：`modules/drawio/`
- 宿主模块 id：`drawio-editor`，`migrateFrom: "drawio-editor"`
- 上游许可：MIT（`LICENSE`，Copyright (c) 2026 doge-liang）
- 内置 draw.io viewer / stencil 数据：Apache-2.0（`licenses/drawio/`；release `main.js` 的 banner 也保留了 Apache-2.0 声明）

## 为什么走预构建产物 require 桥

`main.cjs` 取 upstream release `0.7.2` 的 `main.js` 构建产物（为强制 CommonJS，模块内改名为 `.cjs`），不是宿主源码直连：

- 上游 esbuild 有专属的 `.txt` loader、`viewer.min.js` 构建期消毒（`scripts/sanitize-viewer.mjs`）、`supported: { 'dynamic-import': false }` 以及 Node 内置模块守卫；这些是移动端不崩、预览不注入脚本的前提。
- `viewer.min.txt`、`webapp/` 都是上游 gitignore 的构建期资产，仓库里没有；源码直连需要先跑 `npm run fetch-drawio`（下载 draw.io war，约 145MB 的未压缩 webapp）再复刻一套构建。
- 因此按 `lmath`/`llm-hub` 的先例：模块只保留上游源码与 release 产物，宿主用 require 桥接进 bundle；改上游源码后，需在 `modules/drawio` 内按上游流程重新构建并替换 `main.cjs`。

release `main.cjs` SHA256（原 release asset 文件名 `main.js`，内容未改）：

```text
B6D9FB6CADC15D2184367E60CEFACB3E5A95C0A58E35B535B2E76BEE0F96574A
```

2026-12-01 为本机网络补丁重新构建的 `main.cjs` SHA256：

```text
24049DEB5B7151BD96D2E6A910B4E3C47220F561F7D27F08EA201B717FBBB3A3
```

重构建原因：原 release 的下载器只用 `node:https`，不经过系统/Electron 代理；本机 GitHub
直连报 `read ECONNRESET`。`src/desktop/webappInstaller.ts` 的下载顺序改为：
1. 宿主 `hostServices.getProxy()` 返回了代理时，用 `node:http` CONNECT + `node:tls` 建隧道流式下载（设置页 `startInstall` 传入 `plugin.hostServices.getProxy()`）；
2. 否则先试 `requestUrl`（Electron 网络栈，普通网络可用）；
3. 最后才用 `node:https` 直连。

本机 `http://127.0.0.1:7897` 下已验证一键安装完整跑通。另用已安装的 v31.1.8 webapp 生成构建期
`viewer.min.txt` / `stencils.generated.txt` 后重跑上游 esbuild。模块源码与产物以外的行为未改。

## 宿主适配

- 宿主通过 `startModule` 给实例注入自己的数据片，`loadData()/saveData()` 仍按上游原样调用，因此上游设置与迁移逻辑不改。
- `manifest.dir` 保持宿主真实插件目录：离线 editor 安装器把 `webapp/` 装到宿主插件目录，预览/编辑器按同一路径找。
- 设置页由宿主截获进「Drawio」二级页；数据片首次从独立版 `drawio-editor` 的 `data.json` 继承。
- 宿主 `md-editor` 原先把所有非媒体 `![[...]]` 都当 page-embed 盒渲染，`![[x.drawio]]` 会显示
  `page not found`。已在 `modules/md-editor/src/blocks/renderTree.ts` 增加让行：目标扩展名在
  Obsidian `embedRegistry` 有原生处理器（Drawio / PDF / canvas 等）时不再 token 化，交给
  `MarkdownRenderer`；`.md` 仍走原来的 page-embed 路径。
- 上游 `styles.css` 原样并入根 `styles.css`（模块内保留参考副本）；选择器全部是 `.drawio-*` / `body.drawio-align-left`，未加宿主作用域，和上游一致。
- 离线 webapp 不随仓库提交：默认 `offline` 模式首次使用会在设置页提示一键安装（约 53MB，从 GitHub 下载）；也可切到 `online`/自定义 URL。预览本身不需要 webapp，viewer 已在 `main.js` 内。
- 编辑仍仅桌面端可用；移动端保留代码块/嵌入/独立文件的只读预览，和上游 `isDesktopOnly: false` 的声明一致。

## 文件说明

- `src/`、`tests/`、`scripts/`、`CLAUDE.md`、`README*`、`package*.json` 等为 upstream 源码/文档快照，供追溯和以后重新构建。
- `main.cjs` 是 release 预构建产物（原 `main.js` 改名以强制 CommonJS 解析），宿主 require 桥的运行时依赖，必须入库；2026-12-01 的本地重构建版本也沿用该文件名。
- `styles.css` 是 upstream 样式参考副本；实际生效的是根 `styles.css` 末尾追加的同内容段落。
- `licenses/drawio/` 保留 draw.io 的 Apache-2.0 许可与说明。
