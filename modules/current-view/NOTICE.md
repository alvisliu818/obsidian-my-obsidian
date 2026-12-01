# Current View — 来源与并入说明

- 上游：https://github.com/luceast/obsidian-current-view
- 作者：Lucas Ostmann（LucEast）
- 许可：MIT（见本目录 `LICENSE`）
- 收编版本：v1.6.4（`a035ee0905a0e480da716f9f999d30c1020011f4`，2026-10-14）
- 独立版 manifest id：`current-view`；独立版 v1.5.2 的 `data.json` 通过宿主 `migrateFrom` 首次导入。

## 适配

- 源码直连：模块保留上游 `src/` 与 `src/ui/settings-tab.ts` 等完整实现，由宿主 `src/main.ts` 直接 import；未改写业务逻辑。
- 宿主严格 TypeScript 配置下的类型适配只涉及三处：`settings`/`openedFiles` 用 definite assignment；`desiredMode` 显式收窄为 `"source" | "preview"`；1.15 typings 没有 `file-menu`/`folder-menu` 重载、且 `active-leaf-change` 回调允许 `null`，三处 `workspace.on` 按 `as any` 调用（运行时参数不变）。
- 模块的 `manifest.version` 由宿主 descriptor 覆盖为 `1.6.4`，settings tab 由宿主截获到「Current View」二级页。
- 上游 `styles.css` 已原样并入宿主根 `styles.css` 末尾，选择器未改名，因此文件管理器与 Notebook Navigator 的锁图标样式保持原样。
- 独立版与合并版不要同时启用；合并版首次启动会读取 `<configDir>/plugins/current-view/data.json` 并迁移到宿主数据片。
- 注意：Current View 只识别原生 `MarkdownView`。md-editor 模块接管为 `md-editor` 视图的文件不在其作用范围；需要在 md-editor 的接管范围中排除这些笔记，或给页面加 `editor:: markdown`。
