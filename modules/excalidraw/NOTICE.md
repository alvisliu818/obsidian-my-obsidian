# Excalidraw 模块说明

## 来源与版本

- 上游：`zsviczian/obsidian-excalidraw-plugin`
- 版本：`2.29.4`（tag `198b85d53a2af0df63380cbda070adac14fdc4ec`，2026-11-22）
- 宿主模块 id：`excalidraw`
- 上游插件 id：`obsidian-excalidraw-plugin`
- 作者：Zsolt Viczian
- 许可证：**GNU AGPL-3.0**（根 `LICENSE`）。上游 `package.json` 写的是 `MIT`，与根 `LICENSE` 冲突；分发与修改一律按 AGPL-3.0 处理。

## 产物

根目录三个文件来自官方 GitHub Release `2.29.4`：

| 文件 | 字节 | SHA256 |
| --- | ---: | --- |
| `main.cjs`（原始 `main.js` 打补丁后） | 4,883,165 | `730D50704948A0915D5F8E06013A3EDF28552F89DDEE49E08ED6CAEA9C2E1263` |
| `styles.css` | 368,563 | `5013ED45350CC03607635265F1335E96F28A73CEC99FBD187BD1A7D9F7BF621A` |
| `manifest.json` | 470 | `EA355271A624206630E1160AA947365FD10B07CFB03060BA38752F3A23E54161` |

原始 `main.js` 的 SHA256 为 `DCC03CD987D038B408E287C387C012874006C89F194CF822118842A73FAA0DD5`，补丁后增加 54 字节。

`source/` 是从 tag `2.29.4` 用 `git archive` 取出的源码快照（`src/`、`scripts/` 与构建配置；不含 `docs/`、`assets/`、`images/`、示例库与 zip）。根 `styles.css` 是 release 的最终合并样式，`source/styles.css` 是上游源码样式，二者不要混用。

## 为什么走预构建产物

上游源码是完整 rollup + React 19 工程，依赖 `@zsviczian/excalidraw` 等大量包；仓库不带 `node_modules`，在宿主里重跑整套上游构建链成本高，且 release 已提供与 `2.29.4` 对应的 `main.js`。因此宿主走 `require("../modules/excalidraw/main.cjs")` 桥，把产物打进宿主 bundle；不需要单独部署 `main.cjs`。

`main.cjs` 顶层只 require `obsidian`、`@codemirror/*`、`@lezer/*`，均在宿主 esbuild 的 external 列表内；React 19 运行时由 release bundle 自带，宿主不需要提供 React。

## 宿主适配补丁

上游仍假设自己的插件 id 是 `obsidian-excalidraw-plugin`，而宿主只允许一个插件 id。已做以下定向修改（源码快照与 release 产物同步）：

1. `src/view/components/menu/ToolsPanel.tsx`、`src/view/components/menu/EmbeddableActionsMenu.tsx`
   - `obsidian-excalidraw-plugin:crop-image` → `obsidian-my-obsidian:crop-image`。
   - 宿主下命令前缀是宿主 id，不改则裁剪按钮执行不到命令。
2. `src/core/managers/MarkdownPostProcessor.ts` 长按逻辑
   - 从 `app.plugins.plugins["obsidian-excalidraw-plugin"]` 改为取宿主实例的 `moduleInstance("excalidraw")`。
   - 宿主 `src/main.ts` 同时把模块实例挂到 `app.plugins.plugins["obsidian-excalidraw-plugin"]` 兼容键（独立版启用时模块让位，不会覆盖）。
3. `src/shared/Scripts.ts` 卸载脚本命令
   - 命令 id 从固定 `PLUGIN_ID` 改为 `this.plugin.manifest.id`，否则宿主下删除脚本时清不掉 `obsidian-my-obsidian:<script>` 命令。
4. 宿主 `src/main.ts`
   - 启动 Excalidraw 前把实例 `_loaded` 置为 `true`。上游多处（`MonkeyPatchManager` 的 `setViewState` 重定向、`ExcalidrawAutomate`、`MarkdownPostProcessor`）用它判断插件是否处于加载完成状态；宿主绕过 `Plugin.load()`，默认 `_loaded=false`，不置位会导致 `.excalidraw.md` 不被接管。
   - 暴露 `app.plugins.plugins["obsidian-excalidraw-plugin"]` 兼容别名，供依赖旧 id 查找实例的脚本/第三方插件使用。
   - descriptor 使用 `migrateFrom: "obsidian-excalidraw-plugin"`、`skipWhenPluginEnabled: "obsidian-excalidraw-plugin"`。独立版仍启用时模块不 boot；停用独立版并重启后，模块接管并一次性迁入独立版 `data.json`。
   - `restartOnEnable: true`：模块注册 view、文件扩展名和原型补丁，热切换不保证幂等，开关后重启生效。

`PLUGIN_ID` 常量本身保留旧值：`excalidrawViewUtils` 会先按旧 id 找实例，找不到时回退 `EXCALIDRAW_PLUGIN`；兼容别名存在时两条路都能拿到本模块实例。若把常量改成宿主 id，candidate 会命中宿主插件而不是模块，反而让 command-link opt-in 设置写错对象。

## 已知限制

- 只做内部三处命令/lookup 的定向修复。外部插件若检查 `app.plugins.manifests["obsidian-excalidraw-plugin"]`（而非 `plugins` 表），仍看不到本模块；依赖旧 manifest id 的第三方集成可能不完整。
- Excalidraw CLI 的根命令会跟随 `manifest.id` 变成 `obsidian-my-obsidian`，上游文档里的 `obsidian-excalidraw-plugin:...` 示例不适用。
- 设置页深链接（`app.setting.openTabById(this.plugin.manifest.id)`）会打开宿主设置页，不一定直接落到 Excalidraw 子页；设置项本身通过宿主 capturedTabs 渲染。
- `styles.css` 是 368KB minified 单行；与宿主根样式合并后如有暗色/亮色冲突，优先在宿主根样式末尾做局部覆盖，不回改 release。
- 移动端未实测；manifest `isDesktopOnly:false`，但宿主模块与部分 Excalidraw 功能在移动端可能降级。

## 重新构建

源码在 `source/` 已带上述 1–3 的补丁。若要从源码重建：

```sh
cd modules/excalidraw/source
npm ci
npm run build
# 用 dist/main.js 覆盖 ../main.cjs，用构建产出的 styles.css 覆盖 ../styles.css
```

注意上游 `package.json` 的 `version` 仍是旧值 `2.2.5`（与 `manifest.json` 的 `2.29.4` 不一致），这是上游仓库现状，不代表模块版本。
