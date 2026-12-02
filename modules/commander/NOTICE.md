# Commander 模块说明

- 上游：`phibr0/obsidian-commander`（作者 jsmorabito & phibr0），v0.7.1，MIT License。
- 本地路径：`E:\HOME\Code\obsidian\obsidian-commander`，上游提交 `5428a6e9969d3b94d51abf0e13c746ac4b05553c`。
- 本模块保留完整上游源码、构建脚本、locale 与预构建产物，便于按上游构建链重建。
- 宿主模块 id：`commander`；独立插件 id：`cmdr`，通过 `migrateFrom: "cmdr"` 继承原独立版 `data.json`。
- 运行时入口 `main.cjs` 是上游 `npm run build:esbuild` 生成 `main.js` 的副本（CJS，esbuild external 保留 `obsidian`、`electron` 与 CodeMirror 包）。
- `styles.css` 是上游构建链生成并由 Tailwind 压缩后的样式；根 `styles.css` 内由 `scripts/merge-commander-styles.mjs` 合并同一份内容。

## 本地构建

```powershell
cd modules/commander
npm ci
npm run build:esbuild
# 上游脚本会尝试复制到 ../../vault/.obsidian/plugins/cmdr/，路径不存在时报错可忽略
Copy-Item main.js main.cjs -Force
```

改上游源码后必须重新生成 `main.cjs` 和 `styles.css`，再运行根目录的样式合并脚本并构建宿主。

## 产物指纹

- `main.cjs`：216,264 B，SHA256 `3A8E4BD5C2F61E045EAD3FFB1412D41E113AD6C25B399A0FBAF9124B4EBEC886`
- `styles.css`：6,568 B，SHA256 `FD7B727B3701A9F1CB1DFB29AD61278D3D880BD6A8411CC0AECA276C25B03F4E`
- `LICENSE.md`：MIT，Copyright (c) 2022 Phillip Bronzel。

## 本地适配

- `src/util.tsx` 的 `updateMacroCommands` 原先把待删除宏命令前缀写死为 `cmdr:macro-`；宿主注入的 manifest id 是 `obsidian-my-obsidian`，宏命令实际前缀随之变化。已改为 `${plugin.manifest.id}:macro-`，避免模块重载后命令面板残留重复宏命令。上游源码中也同步了这处补丁，重新构建即可复现。

## 已知差异

- 上游 `Open Commander Settings` 命令使用 `this.manifest.id` 打开设置页。宿主给模块注入的 manifest id 是 `obsidian-my-obsidian`，因此该命令会打开宿主设置根页；Commander 的设置页仍可从宿主模块列表进入。
- 宿主用 `saveData/loadData` 数据片替换模块独立 `data.json`，`saveSettings()` 调用会写回宿主设置而不是独立文件。
