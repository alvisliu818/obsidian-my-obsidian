# CSS Editor 模块说明

本目录是 [Zachatoo/obsidian-css-editor](https://github.com/Zachatoo/obsidian-css-editor) v1.15.0 的源码快照与宿主适配版。

- 上游提交：`06b969e`（2026-10-03，tag/版本 1.15.0）
- 上游许可证：MIT（见本目录 `LICENSE`）
- 上游作者：Zachatoo（https://zachyoung.dev）

## 为什么是预构建产物

上游 `src/main.ts` 使用 `src/...` baseUrl 裸导入、`./icons/css-icon.svg` 的 esbuild `text` loader，并且入口依赖 `monkey-around`、代码编辑器扩展等自己的构建配置。为了保证宿主 bundle 的依赖边界和构建可重复，本模块保留上游 `esbuild.config.mjs`，在模块目录内单独构建出 `main.js`，宿主通过 `require("../modules/css-editor/main.js")` 的 require 桥加载。`main.js` 必须随源码入库。

## 宿主适配

- **编辑器统一**：删除上游的 `CssEditorView`、`codemirror-extensions/`、`components/Search.ts`、`utils/colors.ts`、`utils/view-helpers.ts`。CSS 片段现在交给宿主 `md-editor` 的 `ExternalCodeView`（Monaco / Code Editor，视图类型 `logseq-external-code`）打开；片段路径仍是 `<configDir>/snippets/<name>.css`。
- **可编辑性**：`ExternalCodeView` 默认跟随 md-editor 的「以只读模式打开」设置；CSS Editor 打开/复用时会把该视图的只读开关纠正为可编辑（每个标签独立，不写回宿主设置），因为片段本来就是用来编辑的。布局恢复出的 deferred 叶子会先 `loadIfDeferred` 再聚焦，避免纠正落在尚未挂载的空视图上。
- **活动片段反推**：删除/启停命令按当前活动 `ExternalCodeView` 的绝对路径反查 `.obsidian/snippets`；绝对路径与片段目录都先归一化再比较（大小写不敏感），避免 Windows 路径/大小写差异导致命令误判。
- **删除顺序**：先 detach 对应编辑器叶子让 Monaco 完成最后一次落盘，再删文件，防止防抖保存把刚删除的文件写回来。
- **设置页右键「编辑」**：在「设置 → 外观 → CSS 样式代码片段」的原生列表行上补一个右键菜单项「编辑」，点击后用宿主 Code Editor 打开该片段。1.15 的设置是独立弹窗，监听器绑定在 `app.setting.win.document` 上；菜单也在设置窗口内自绘，避免 Obsidian `Menu` 固定挂到主窗口导致看不见。
- **保留功能**：创建片段、快速切换、删除、启停、Ribbon、`Meta+/` 热键拦截、删除确认。
- **移除的 CM 专用设置**：折行 / 缩进 / 相对行号；这些现在由宿主 Code Editor 的全局编辑器设置控制。设置页只保留「删除前确认」。
- **id 与迁移**：模块 id `css-editor`，`migrateFrom: "css-editor"`；若用户仍启用独立版 CSS Editor，宿主 descriptor 的 `skipWhenPluginEnabled: "css-editor"` 会让位，避免命令/视图重复注册。
- **桌面限制**：宿主 Code Editor 是桌面 Monaco 基建，因此本模块 descriptor 标记 `desktopOnly: true`。

## 重新构建

```bash
cd modules/css-editor
npm ci
npm run build
```

产物 `main.js`（约 25 KB，只 require `obsidian`）由宿主构建链直接加载；修改本目录源码后必须先执行上面的构建，再构建宿主。
