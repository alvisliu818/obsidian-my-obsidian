# Style Settings（并入说明）

- 上游：https://github.com/mgmeyers/obsidian-style-settings
- 版本：1.0.9（manifest），源码提交 `8ecefa9`
- 作者：mgmeyers
- 许可：GPL-3.0（见 `LICENSE.md`）

## 收编方式

整仓源码嵌套在 `modules/style-settings/`，宿主通过预构建产物
`modules/style-settings/main.js` 载入（`{ default: Plugin 子类 }`）。

上游 esbuild 把 `src/css/*.css` 与 Pickr 主题编译为 `main.css`；宿主只有一个
`styles.css`，因此由根脚本 `scripts/merge-style-settings-styles.mjs` 合并进根样式。

## 本地适配

1. 上游 `@simonwep/pickr` 指向 GitHub fork，构建环境无法直连 GitHub；本仓库改用
   npm 上的 `@simonwep/pickr@^1.9.1`。用到的 API 与主题 CSS 路径一致。
2. `package.json` 的 build 脚本保留上游的 tsc；本机 tsc 4.7 与根 `@types/jsdom`
   不兼容，实际构建直接跑 `node esbuild.config.mjs production`。
3. 产物 `main.js` / `main.css` 随宿主 git 跟踪；改上游源码后重新构建并跑样式合并脚本。

## 与宿主的边界

- 设置 tab 由宿主截获，显示在模块设置页；独立版 `obsidian-style-settings` 仍启用时
  本模块让位（`skipWhenPluginEnabled`）。
- 首次启用会继承独立版 `data.json`（`migrateFrom`）。
- 上游的 `style-settings` 视图与命令保留，视图类型为 `style-settings-view`。
