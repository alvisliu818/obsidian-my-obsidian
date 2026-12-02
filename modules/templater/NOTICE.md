# Templater v2.27.0

| 项目 | 值 |
| --- | --- |
| 上游 | https://github.com/SilentVoid13/Templater |
| 作者 | SilentVoid（维护者 Zachatoo） |
| 许可 | **AGPL-3.0-only**（见 `LICENSE.TXT`） |
| 版本 | 2.27.0 |
| 上游提交 | `006dc61f64902dc9c72cad15c26b988576339719`（2026-11-08 `chore(release): 2.27.0`） |
| 收编日期 | 2026-12-02 |
| 模块 id | `templater` |
| 上游插件 id | `templater-obsidian` |

## 功能

Templater 是 Obsidian 的模板引擎：用类 Handlebars 的 `<% … %>` 语法插入
变量、函数结果与 JavaScript 逻辑；支持模板文件夹、模板热键、启动模板、
按文件夹/正则自动套用模板、用户脚本、系统命令、语法高亮与编辑器补全。

## 许可提示

本模块是 **AGPL-3.0-only**。它并入本聚合插件后，聚合作品整体应按
AGPL-3.0 对待；本仓库其余模块多为 GPL-3.0/MIT。与 `terminal` 模块的
AGPL 先例一致，本仓库为个人库内使用、不对外分发。各上游自己的版权与
许可义务不因合并而消失。

## 为什么走预构建产物 + require 桥

Templater 的独立构建链不是宿主 esbuild 能等价复现的：

1. `esbuild.config.mjs` 自带 `esbuild-plugin-toml`、`wasmPlugin`（把
   `@silentvoid13/rusty_engine/rusty_engine_bg.wasm` 以 binary loader
   内嵌）和 `copyOutputPlugin`；
2. `@codemirror/language` 钉在 `github:lishid/cm-language` 的固定提交；
3. 源码大量使用 `src/` baseUrl 裸导入（`settings/Settings`、
   `core/Templater` 等），与宿主现有 `src/*` 别名体系冲突；
4. 产物需要在 `main.js` 里保留 `obsidian`、`@codemirror/*`、`child_process`
   等 external，运行时由 Obsidian/Electron 提供。

因此沿用 `lmath` / `drawio` / `sync-engine` 的做法：源码整仓放在
`modules/templater`，`main.js` 用上游自己的构建流程生成，宿主经
`require("../modules/templater/main.js")` 加载。**改源码后必须先在
`modules/templater` 内重新构建，再构建宿主。**

```powershell
cd modules/templater
pnpm install --frozen-lockfile
pnpm run build          # 上游 esbuild -> main.js
cd ../..
node scripts/merge-templater-styles.mjs
npm run build           # 宿主 esbuild + tsc
```

`pnpm-workspace.yaml` 只做了 pnpm 12 的安装适配：显式放行
`@codemirror/language` 的 GitHub `prepare` 脚本与 `esbuild` 的 postinstall，
并拒绝与本构建无关的测试驱动/原生 LevelDB postinstall。上游源码本身未做
功能性修改。

## 宿主适配

- **数据片**：沿用宿主 `startModule` 的 `loadData`/`saveData` 遮蔽，
  Templater 的 settings 落在 `data.json` 的
  `modules.templater.data`。
- **首次迁移**：descriptor 的 `migrateFrom: "templater-obsidian"` 会在
  数据片为空且旧 `<configDir>/plugins/templater-obsidian/data.json` 存在时
  一次性导入原独立版设置。导入后以数据片为准。
- **设置页**：Templater 的 `TemplaterSettingTab` 由宿主
  `addSettingTab` 截获，在宿主设置页「Templater」行展开渲染。
- **兼容别名**：启动时把模块实例挂到
  `app.plugins.plugins["templater-obsidian"]`（非 enumerable getter，
  已存在独立版时不覆盖），供 Current View 的「Templater 新建文件延迟判定」
  以及用户模板里的 `tp.app.plugins.plugins["templater-obsidian"]` 访问；
  卸载时仅当该键仍指向本模块实例才摘除。
- **样式**：`modules/templater/styles.css` 由
  `scripts/merge-templater-styles.mjs` 以固定 MARKER 幂等并入根
  `styles.css`。
- **设置迁移安全**：Templater 的 `LocalSettings` 仍走
  `app.loadLocalStorage("templater-local-settings")`，与独立版共享同一
  浏览器 local storage 键；系统命令/启动模板等设备本地安全开关不会因合并
  而重置。
- **独立版让位**：descriptor 声明
  `skipWhenPluginEnabled: "templater-obsidian"`。只要库的
  `community-plugins.json` 里还启用着独立版，合并模块本次就不 onload
  （避免命令重复注册、file-open/create 监听双跑导致模板执行两次）；
  停用独立版并重启后，合并模块自动接管。宿主不会自动停用用户插件。

## 与独立版共存

合并版与独立版 `templater-obsidian` 同时启用会重复注册命令、模板热键和
文件创建监听。请只启用其中一个；若要迁移，先让合并版启动一次完成数据片
导入，再停用/卸载独立版。
