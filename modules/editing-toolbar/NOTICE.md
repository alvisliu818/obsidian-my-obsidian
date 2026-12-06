# Editing Toolbar — 第三方来源与修改说明

- 上游：https://github.com/cumany/obsidian-editing-toolbar
- 版本：4.1.15
- 作者：Cuman
- 许可证：Mozilla Public License 2.0（以仓库根 `LICENSE` 为准；上游
  `package.json` 的 `license: MIT` 与 LICENSE 文件不一致，这里按 LICENSE 文件标注）
- 收编日期：2026-12-06

## 收编方式

整仓源码放在 `modules/editing-toolbar/`，保留 `src/`、`styles.css`、`manifest.json`、
`rollup.config.js`、`tsconfig.json`、`LICENSE`、`README.md` 与 CHANGELOG。排除上游的
`.git`、`node_modules`、测试库目录、GitHub workflow、演示 GIF 和 `pnpm-lock.yaml`。

聚合插件通过 `src/main.ts` 里的 require 桥加载预构建 `modules/editing-toolbar/main.js`，
再把模块注册为宿主的 `editing-toolbar` descriptor。独立版仍启用时模块自动让位
（`skipWhenPluginEnabled: "editing-toolbar"`），曾装独立版的用户会继承原 `data.json`
（`migrateFrom: "editing-toolbar"`）。

## 本地修改

1. `package.json` 的 `@simonwep/pickr` 从 GitHub 归档 URL 改为 npm 的 `^1.9.1`：
   当前网络无法直连 GitHub tarball，npm 版本 API 兼容。
2. `src/util/viewUtils.ts` 的 `isAllowedViewType` 在独立版
   `app.plugins.plugins['editing-toolbar']` 不存在时，回退到宿主
   `moduleInstance('editing-toolbar')`。不改的话，嵌入后按视图类型保存的
   `viewTypeSettings` 永远读不到，工具栏的「本视图显示/隐藏」会失效。
3. 构建命令保持上游 `npm run build`（Rollup + TypeScript + terser）。产物先写入上游
   默认的测试库目录，再复制到模块根 `main.js`；测试库目录不随仓库提交。
4. `styles.css` 由 `scripts/merge-editing-toolbar-styles.mjs` 合并进聚合插件根
   `styles.css`，因为嵌入后 Obsidian 不会再自动加载模块自己的 styles.css。
5. `main.js` 是上游 Rollup 预构建产物，由宿主 require 桥直接加载；根 `.gitignore`
   已精确放行 `modules/editing-toolbar/main.js`。

## 已知限制：md-editor

聚合宿主的 `md-editor` 模块用块式编辑器接管 Markdown 笔记，没有 Obsidian
`MarkdownView.editor`；`CommandsManager.getActiveEditor()` 返回 null，工具栏按钮
拿不到编辑器。实测在 `md-editor` 里强制放行只会显示一条**点不动的工具栏**，所以
默认白名单没有加 `md-editor`。Editing Toolbar 目前只在原生 Markdown 视图、
Canvas 等它原本支持的视图里出现；要在块编辑器里用，需要另写一层
md-editor → Obsidian Editor 适配，不能靠放开白名单解决。

## 重新构建

```powershell
cd modules/editing-toolbar
npm install --legacy-peer-deps --ignore-scripts
npm run build
# 把 Editing-Toolbar-Test-Vault/.obsidian/plugins/editing-toolbar/main.js
# 复制到 modules/editing-toolbar/main.js
cd ../..
node scripts/merge-editing-toolbar-styles.mjs
node esbuild.mjs production
```
