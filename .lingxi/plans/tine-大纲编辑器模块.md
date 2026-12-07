---
name: Tine 大纲编辑器模块
overview: 在当前聚合插件中新增 `modules/tine-outline-editor`，原样复用本地 Tine 工作树的 SolidJS 页面/块编辑器、文档模型、CM6、渲染与 WASM 图核心。采用“每视图独立 iframe + 宿主集中式 Vault 图服务 + Worker 索引”的结构，既保持 Tine 状态隔离，也让引用、反链、搜索和查询覆盖整个 Obsidian Vault；仅通过命令和文件菜单手动打开，不改变现有 MD Editor。
todos:
  - id: vendor-runtime
    content: 收录并记录 Tine 编辑器运行时、样式、WASM、许可和独立依赖快照。
    status: in_progress
  - id: build-shell
    content: 实现 Solid/Vite 独立前端、iframe 视图隔离、本地静态服务和 RPC 后端入口。
    status: pending
  - id: vault-graph
    content: 实现集中式 Vault 图服务、Worker、整库读取、增量更新及版本化安全保存。
    status: pending
  - id: obsidian-integration
    content: 接入宿主模块描述、手动打开命令、文件菜单、导航和完整生命周期。
    status: pending
  - id: tests
    content: 补充上游回归、适配层单测、Markdown 往返与 Obsidian 端到端测试。
    status: pending
  - id: verify-build
    content: 安装依赖并完成新模块及宿主构建、测试和产物核验。
    status: pending
---

# 新建 Tine 大纲型 Markdown 编辑器模块

## 已确认的项目事实

- 当前宿主通过 `src/main.ts` 的模块描述表启动各模块，根 `esbuild.mjs` 聚合打包；已有 `md-editor`，不能重复抢占 `.md` 默认视图。
- Tine 编辑器不是单一组件：`PageView / BlockList / Block / Editor / Cm6BlockEditor` 依赖 `document`、路由、UI 状态、渲染管线和保存协议。
- Tine 文档状态是每 WebView 单例，因此不能让多个 Obsidian 视图直接共享同一运行上下文。
- Tine 的 `graphReads / graphStoreReads / BrowserGraph` 已提供整库页面、引用、反链、搜索、查询和 Markdown 序列化能力；`submit_page_json` 会返回保存后的完整文本，并支持版本拒绝。
- BrowserGraph 接受任意目录下的 `.md` / `.markdown`，无需改变 Obsidian 文件布局。
- 复用源为 `E:\HOME\Code\tine\tine` 当前工作树，基准提交 `1ea923cec4a43e4aeaec9e15bd8482d5278dbf08`；该工作树仅有文档和启动脚本的本地改动，编辑器源码本身未显示为已修改。

## 实施结构

新增 `modules/tine-outline-editor/`，分为四层：

1. **Tine 运行时快照 `vendor/tine/`**
   - 按实际入口依赖闭包收录页面、块列表、块编辑器、CM6、document/editor/render、图读取适配、样式、生成的 WASM JS/base64 与所需静态资源。
   - `Block`、`Page`、`BlockList`、编辑操作、解析与序列化源码保持原样，不重写交互、不套用现有 md-editor 的解析器。
   - 保存上游 `LICENSE`、版权/许可说明和 `UPSTREAM.md`，记录本地路径、提交、版本及同步方法；不修改原 Tine 项目，也不把其绝对路径作为后续构建依赖。

2. **独立编辑器前端 `web/`**
   - 使用 Tine 对应的 SolidJS、Vite 与锁定依赖版本单独构建，避免宿主对 CodeMirror 的 external 和 React JSX 配置污染 Tine。
   - 新入口初始化 Tine 解析器、快捷键、主题、语言、编辑器设置和 watcher，挂载现有 `PageView` 及其必需的 Pane/Router/上下文，而非重新实现页面。
   - 通过构建别名仅替换后端与平台入口为 RPC 适配器；编辑器、文档树和渲染文件不改。
   - 每个 Obsidian 视图使用独立 iframe 和独立 Tine 前端实例；静态 JS/CSS/WASM/字体/Worker 由仅监听 `127.0.0.1` 的本地静态服务提供，复用宿主已有的安全路径检查与引用计数模式。

3. **Obsidian 宿主模块 `src/`**
   - 提供 `TineOutlinePlugin`、自定义视图、生命周期、命令与文件菜单。
   - 新命令为“用 Tine 大纲编辑器打开当前文件”，文件菜单提供同等入口；支持 `.md` / `.markdown`，不调用 `registerExtensions`，不替换默认 Markdown 或 MD Editor。
   - 视图状态保存文件路径，支持工作区恢复；内部页面/块导航经桥接同步回 Obsidian，切换文件前先刷新 Tine 待保存内容。
   - 在 `src/main.ts` 注册模块描述，桌面端启用、支持单独开关；不加入安全模式核心集合，不修改其他模块行为。
   - RPC 严格校验视图实例、消息来源、origin、请求 ID 和文件路径；关闭/卸载时先 `flushAll`，再注销客户端、释放 iframe、Worker 引用与本地服务。

4. **集中式 Vault 图服务与 Worker**
   - 首次打开视图时才初始化，避免宿主启动即扫描整库；一个大图服务被所有 Tine 视图共享，每个视图仍有独立 host session。
   - 宿主枚举 Vault 内 Markdown 和可用的 Logseq 配置，Worker 中运行 Tine BrowserGraph；解析、整库搜索和查询不阻塞 Obsidian UI。
   - 复用 `graphReads / graphStoreReads` 实现页面清单、路径读取、引用补全、反链、块引用、搜索和查询；资源文件经 Vault 二进制接口与资源 URL 适配。
   - 监听 Vault create/modify/delete/rename，按串行队列增量调用 `replace_files`，向各视图发送 Tine 的外部变更/页面邮件事件，并去除自身保存回声。
   - 保存使用 Tine 原始 `PageDto -> submit_page_json -> Markdown` 链路，以客户端版本执行旧提交拒绝；按路径串行写回同一 Vault 文件，写入成功后才确认 Tine 保存完成。
   - Vault 写入失败时不返回成功，并恢复 Worker 中该文件保存前文本、保留编辑器未保存状态；外部变更和另一视图写入通过版本检查进入冲突流程，不直接覆盖新内容。
   - 页面创建、删除、重命名、跨页移动和资产写入按 Tine 协议适配；浏览器核心无法提供同等安全语义的操作必须明确拒绝并保持原文件，不伪造成功。

## 构建与项目接入

- 为新模块配置独立 `package.json`、`tsconfig`、Vite/Vitest 构建与测试脚本，并接入根 `pnpm-workspace.yaml` / 锁文件。
- 根构建先产出 Tine iframe 静态包，再执行现有宿主聚合；新增图 Worker 懒包，部署脚本复制模块 `dist` 与所需懒包。
- 根 `dev` / `build` 均能生成完整产物；新增 `test:tine-outline`，纳入相应测试入口。
- 新模块附 README，说明手动打开入口、整库初始化成本、许可及与 MD Editor 的并存关系。

## 验证

1. **上游回归**：选取 Tine 的 outline、Block 编辑、CM6、document、graph reads 与序列化测试在 vendored 运行时下执行，确认搬运未改变行为。
2. **适配层单测**：覆盖任意 Vault 路径映射、整库读取、增量事件、重复/乱序 RPC、多客户端 session、旧版本拒绝、写盘失败回滚、关闭刷新和路径越界拒绝。
3. **Markdown 往返**：使用 Tine fixtures 验证未编辑保存不改变文本，编辑后保留层级、属性、任务、代码块、数学、引用与换行格式。
4. **Obsidian 端到端**：验证命令/文件菜单打开，Enter/Tab/Shift-Tab、折叠、块选择、CM6 输入、`[[...]]` 补全、反链、搜索、查询、链接导航、保存后重载、双视图同步、外部修改冲突和关闭前保存。
5. **构建回归**：执行新模块 typecheck/test/build、根 typecheck、根生产构建及相关现有测试；核对产物确实包含 iframe 资源和图 Worker。只生成与验证，不提交、不推送、不部署到真实库。

## 范围边界

包含完整编辑器及整库引用/反链/搜索/查询；不包含 Tine 完整应用壳、图库选择器、Git、发布、快速分享、社区插件管理和 Tauri 原生窗口。上述应用级功能不因源码被收录而自动暴露到 Obsidian。
