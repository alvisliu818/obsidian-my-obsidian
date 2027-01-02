# obsidian-my-obsidian 需求文档

> **适用仓库**：`E:\HOME\Code\obsidian\obsidian-my-obsidian`
> **文档基线**：`f894686a8`（2027-01-02 文档提交）；本次增补见第 32 章
> **记录日期**：2027-01-02
> **来源**：本项目历史对话、Git 提交记录、`README.md`、`WIP-pending-*.md`、`docs/` 设计文档、`.workbuddy/memory/` 项目记录；2026-11-30 至 2026-12-06、2026-12-16 至 2026-12-28 会话历史对话（见第 17、18 章增补）；2026-11-22 至 2026-11-23 会话历史对话（见第 19 章补记）；2026-11-30 面包屑/查找条与 EasySync 设置页布局会话（见第 17 章末补记）；2026-11-24 会话历史对话（见第 20 章增补）；2026-10-29 会话历史对话（见第 6、10 章补记与第 16 章变更记录）；2026-11-27 会话历史对话（见第 21 章补记）；2026-10-21 会话历史对话（见第 22 章补记：ARDH 收编与 Yarn PnP 工程迁移）；2026-10-18 会话历史对话（见第 23 章补记：混合编辑器注释区六项改造与库内外入口合流）；2026-12-10 会话历史对话（见第 24 章补记：Tine 页面属性 Obsidian 格式的设置开关、落盘格式与 Rust 内核/桌面端读写）；2026-11-23 插件社区/全局代理/设置复制/移动端包会话（见第 25 章补记）；2026-11-29 会话历史对话（正文补充 REQ-SYNC-06、REQ-VTREE-02 与第 16 章变更记录：EasySync 大文件例外、范围白名单例外与虚拟树右键同步到 OneDrive）；2026-11-30 至 2026-12-01 会话历史对话（见第 26 章补记：find-unlinked-files 并入、文件视图活动文件、库记录时间与基线、块索引链接语法与 Canvas）；2026-11-25 会话历史对话（见第 27 章补记：浏览器崩溃修复、虚拟树/编辑器修复与发布会话）；2026-12-17 会话历史对话（见第 18 章 REQ-TINE-01（补充）：Tine fork 外迁到 `E:\HOME\Code\tine` 与插件构建产物边界）；2026-11-29 至 2026-11-30 会话历史对话（见第 28 章补记：Life 任务七件套与重复规则、LMath 模块、代码块运行输出持久化、自绘标题栏拖窗与双击）；2026-11-23 parent 属性挂载两处显示修复会话（见第 30 章补记）；2026-10-11 会话历史对话（见第 31 章补记：虚拟文档树懒加载、不截断、挂载过滤与数据库索引默认关闭）；2026-11-28 会话历史对话（见第 32 章补记：浏览器模块对齐思源 0.3.14、扩展数据目录与扩展 ID 固化、v0.2.27 发布）
> **状态**：持续维护。本仓库此前没有独立需求文档，本文件依据历史对话和仓库现状首次建立；后续功能、修复、验收口径和架构决策应同步更新。
> **本轮增补**：2027-01-02 第十四轮，据 2026-11-28 会话历史对话新增第 32 章补记：REQ-BROWSER-02（浏览器模块对齐思源 0.3.14：菜单关闭链、隐藏/显示高亮、选区气泡开关、右键常驻标注、扩展数据目录与 CRX 公钥钉 ID 及存储迁移）与 REQ-DELIVERY-08（v0.2.27 发布）；同步需求总览与第 16 章变更记录，文档维护规则顺延为第 33 章。2027-01-02 第十三轮，据 2026-10-11 会话历史对话新增第 31 章补记：REQ-VTREE-11（外部挂载逐层懒加载、不截断与视口渲染）、REQ-VTREE-12（挂载过滤默认关闭与设置页开关）、REQ-INDEX-04（SQLite 数据库索引默认关闭，内存块索引保留）；同步需求总览、第 16 章变更记录，文档维护规则顺延为第 32 章。2027-01-02 第十二轮，据 2026-11-23 parent 属性挂载两处显示修复会话新增第 30 章补记：REQ-VTREE-10（parent 自动挂载与原位保留两处显示）、`vaultScanLayer` 不再摘出浮动笔记、`findNodes` 支持链式同名行挂子层、定位改走普通 ancestors 路径；同步需求总览与第 16 章变更记录，文档维护规则顺延为第 31 章。2027-01-02 第十一轮，据 2026-11-24/25 会话历史对话新增第 29 章补记：REQ-EDITOR-01（补充）Monaco 滚动条样式设置、REQ-MENU-02 标签页 ⋮ 文件操作与「打开方式」子菜单、REQ-LIFE-04 侧边导航面板、REQ-VTREE-08 新建无扩展名文件、REQ-VTREE-09 定位当前文件系列修复、REQ-BUILD-03 移动端四条构建线与 REQ-ARCH-02（补充）思源移动端 require 调研；同步需求总览与第 16 章变更记录，文档维护规则顺延不变。2027-01-02 第三轮，根据 2026-11-27 会话补记第 21 章：虚拟文档树「回收站位置」可配置并对库内删除生效、插件镜像命名与索引直接落位、旧 `.vt` 布局迁移；右键菜单不追光标、滚轮滚动、隐藏滚动条（后于 2026-12-03 提升为宿主「菜单跟随鼠标滚动」，默认关闭即该行为）。同步补充需求总览、变更记录与遗留风险，文档维护规则顺延为第 22 章。此前同轮已补记第 19、20 章，2026-12-28 一轮已补充第 17、18 章及既有章节细节。本轮（第四轮）据 2026-10-21 会话历史对话补记第 22 章：收编 Advanced Rename and Delete Handler v2.3.0 打通 Custom Attachment Location 依赖门禁（ModuleDescriptor manifest 覆盖机制）、上游 git 历史嫁接、Yarn 4 Plug'n'Play 工程迁移（该基线已于 2026-11-24 被 pnpm 取代，历史边界保留）；同步新增 REQ-BUILD-02、补充 REQ-BUILD-01、第 12 章矩阵与第 16 章变更记录，文档维护规则顺延为第 23 章。本轮（第五轮）据 2026-10-29 会话历史对话补记 REQ-UI-02（面包屑下一级 `›` 合一、`hoverDelayMs` 悬浮延时设置）与 REQ-EDITOR-01（代码视图右缘空白带定案——`.view-content` 12px 内边距归零、概览标尺三连关、`monaco.css` 滑块圆角细条、头部「切换为混合模式」按钮移除）及第 16 章变更记录（`69d847ccb`、`393edc601`）。本轮（第六轮）据 2026-10-18 会话历史对话新增第 23 章补记：REQ-EDITOR-01（补充）混合代码编辑器注释区六项体验改造（`d0143533`）与库内外代码文件入口合流（`e9340622`）；同步 REQ-EDITOR-01 正文补混合模式默认行为一句、第 16 章变更记录两行。本轮（第七轮）据 2026-11-23 插件社区/全局代理/设置复制/移动端包会话新增第 25 章补记：REQ-COMMUNITY-02 插件社区模块（克隆/模板复制/详情可选中、数据片迁移）、REQ-UI-07 设置页文字可选中复制、REQ-HOST-06 全局代理与 hostServices 注入、REQ-BUILD-01（补充）pnpm 全量构建复核、REQ-HOST-04（补充）移动端专用包与桌面模块跳过、REQ-DELIVERY-06 v0.2.11 发布与主库部署；同步需求总览、第 16 章变更记录与第 15 章待办。本轮（第八轮）据 2026-11-29 会话历史对话补充 REQ-SYNC-06 EasySync 大文件例外与范围白名单例外（大文件例外支持纯路径/正则模式并同时约束本地上传与云端下载；范围白名单例外命中即放行，并最终统一为同时越过范围过滤与大小闸门），以及 REQ-VTREE-02（补充）虚拟树文件/文件夹右键「同步到 OneDrive」/「已同步 OneDrive」（正文展开，不单列章节）；同步 REQ-SYNC-03、第 4 章、需求总览、第 16 章变更记录与第 15 章待办并保留本章下文编号。本轮（第九轮）据 2026-11-30 至 2026-12-01 会话历史对话新增第 26 章补记：REQ-VIEW-01 自定义文件视图继承 `FileView` 并暴露活动文件（图片/视频/Office/代码/Notebook；重叠 external mount 的 abs 反查库内 TFile）、REQ-LIFE-03 库记录本地时间显示与今日基线保护、REQ-INDEX-03 块索引补齐 Markdown 图片/引用式/HTML/含空格路径与 `.canvas` 解析及反链面板合并、REQ-UNLINK-01（补充）find-unlinked-files 模块并入；同步需求总览、第 16 章变更记录，文档维护规则顺延为第 28 章。本轮（第十轮）据 2026-12-17 会话历史对话补充第 18 章 REQ-TINE-01（补充）：Tine fork 源码、dev 构建产物（`target/`、`dist/`、`node_modules/`）与 `Tine Dev Fast.cmd` 迁出 `modules/`，集中到 `E:\HOME\Code\tine`；Obsidian 插件自身的构建产物（`modules/tine-kernel/target/`、`modules/tine-kernel/tools/tine-seen.exe`、`modules/tine-outline-editor/web-dist/`）仍保留在 `modules/`，同步更新构建/部署引用与第 16 章变更记录。本轮（第十一轮）据 2026-11-29 至 2026-11-30 会话历史对话新增第 28 章补记：REQ-LIFE-01（补充）任务七件套、重复规则与提醒、大日历周期展开；REQ-EDITOR-04 代码块运行输出（matplotlib 出图、缩放/高度设置、同级 sidecar 持久化）；REQ-HOST-05（补充）LMath 模块并入与纵向布局；REQ-WINDOW-01（补充）自绘标题栏拖窗尺寸稳定/跟手与空白区双击最大化（后续 2026-12-01 由原生 PowerShell 窗口方案取代）；同步需求总览与第 16 章变更记录，文档维护规则顺延为第 29 章。

---

## 1. 产品定位

`obsidian-my-obsidian` 是一个**单插件聚合宿主**：一个 `manifest.json`、一个 `main.js` 启动壳和一个 `bundle.cjs` 实现包，把多个自用 Obsidian 插件、自研模块和外部工具集成到同一个插件中，并在设置页按模块开关。

它不是 Obsidian 官方内核，也不是思源内核的替代品。当前主数据源仍然是 Obsidian Vault 中的普通 Markdown 文件、附件和 `.obsidian` 配置；索引、搜索、同步、版本历史、编辑器和外部进程等能力以插件模块或本地 Sidecar/Kernel 形式增强。

### 1.1 核心目标

1. **一个插件管理大量能力**：避免在 Obsidian 中启用几十个独立插件，减少重复命令、重复监听和设置分散。
2. **保留 Markdown 与外部工具链**：笔记仍可被 Git、VS Code、PyCharm、脚本、网盘和其他 Markdown 工具直接处理。
3. **桌面端能力完整，移动端可裁剪**：移动端保留同步、浏览、基础编辑等可用能力；依赖 Node、Electron、本地进程、Docker 或原生可执行文件的功能在移动端降级或隐藏。
4. **重任务外移**：搜索、索引、SQLite、同步、大文件处理、Tine 内核等重任务尽量放到独立进程、常驻 Kernel 或异步队列，避免长期阻塞 Obsidian 渲染进程。
5. **交互细节对齐自用习惯**：虚拟文档树、面包屑、状态栏、弹窗、右键菜单、版本历史和外部 IDE 打开方式保持稳定、紧凑、可预期。
6. **新增入口不破坏旧入口**：新增命令、按钮、菜单项或设置项时，默认保留原有入口；只有用户明确要求移除、隐藏或迁移时才删除旧入口。

### 1.2 非目标

- 不把 Obsidian 改造成完整的思源块数据库内核。
- 不承诺完整兼容所有第三方 Obsidian 插件；自研聚合模块优先通过内部适配器与 Obsidian API 解耦。
- 不以替代 Git、OneDrive、局域网同步、S3/WebDAV 等既有外部系统为目标，而是增强、编排和提供冲突处理。
- 不默认迁移用户原始 Markdown 文件格式；除明确的属性、链接或版本快照格式外，不批量改写笔记正文。

---

## 2. 需求总览

| 编号 | 模块 | 核心需求 |
| --- | --- | --- |
| REQ-HOST-01 | 聚合宿主 | 单 manifest、启动壳、bundle 懒加载、模块开关与设置迁移 |
| REQ-HOST-02 | 配置与运行态 | 设置原子写入、损坏恢复、按 Vault 隔离运行时目录和外部存储 |
| REQ-HOST-03 | 启动与内存 | 减少启动阻塞、空闲释放编辑器/iframe、Kernel 按需启动 |
| REQ-HOST-04 | 移动端 | 支持精简包与完整包构建，桌面专属能力运行时跳过或隐藏；独立移动端专用包 `vX.Y.Z-mobile`（`isDesktopOnly:false`）；MOBILE_BUILD 四条构建线 easy/vt/core/full（见第 29 章 REQ-BUILD-03） |
| REQ-VTREE-01 | 虚拟文档树 | 文件/文件夹/外部挂载浏览、展开状态、当前文件高亮、最近使用和工具栏 |
| REQ-VTREE-02 | 虚拟文档树 | 隐藏/例外规则、聚集视图、标签属性、原生文件菜单和同步入口 |
| REQ-VTREE-03 | 虚拟文档树 | `.tinelink` 专属图标、Tine 链接新建、Monaco/外部 IDE 打开 |
| REQ-MENU-01 | 右键菜单 | 打开方式支持 VSCode、PyCharm、Monaco、系统应用和自定义应用 |
| REQ-HIST-01 | Git 历史 | 文件/文件夹 Git 历史、提交文件选择、补丁查看、VS Code 差异比较 |
| REQ-HIST-02 | Save Control | 自动保存、写盘版本、快照历史、批量删除、恢复、比较和 VS Code diff |
| REQ-UI-01 | 状态栏 | 状态栏提示统一向上弹出，方向和箭头正确，不遮挡、不重复堆叠 |
| REQ-UI-02 | 面包屑 | 面包屑字体和图标紧凑，长标题省略号，悬浮层不超大，长路径可横向滚动；吸顶面包屑不被原生查找条遮挡；下一级 `›` 兼任分隔与入口，悬浮弹出延时可配置 |
| REQ-UI-03 | 弹窗与提示 | 弹窗宽度适配、内容不被裁切；虚拟树提示优先使用自绘卡片 |
| REQ-SYNC-01 | 局域网同步 | 设备发现、热点自动切换、实时同步、暂停恢复、进度、冲突和回收站 |
| REQ-SYNC-02 | 局域网传输 | 大文件和移动端二进制分块传输、暂存、哈希缓存、文件/文件夹发送 |
| REQ-SYNC-03 | 云盘与对象存储 | EasySync OneDrive、Sync Engine、S3/R2/MinIO/WebDAV/GDrive/Dropbox 等能力共存；库外同步根总开关/范围/移动端映射与设置页整块布局 |
| REQ-SYNC-04 | EasySync 协议迁移 | V2/V3 世代协议：迁移审阅只用 v3 加入，v2 仅作前驱字节证据；v2 scope 过期不再阻塞、不再清审阅 |
| REQ-SYNC-05 | EasySync 计划审阅 | 重新暂存的 V2 激活审阅必定弹「同步计划已更新」，不被「计划未变」去重吞掉 |
| REQ-SYNC-06 | EasySync 范围与大小例外 | 大文件例外支持路径/正则模式；范围白名单例外命中即越过范围过滤与大小闸门；右键菜单只写范围白名单例外 |
| REQ-TINE-01 | Tine 嵌入 | Tine 大纲编辑器、Kernel RPC、块链接、页面属性 YAML、资源路径、标签图标和后退历史 |
| REQ-TINE-02 | Tine 保存 | Ctrl+S、修改态、慢保存直写与超时重试、滚动不标脏、手动保存保持、Save Control 对接和切换前保存 |
| REQ-TINE-03 | Tine 页面属性 | 写盘默认 Obsidian YAML frontmatter（`obsidian`/`tine` 两处设置入口同源）；Rust 内核/桌面端按文件自身语法读写 YAML 头，属性查询与别名同步可用 |
| REQ-INDEX-01 | 统一索引 | Rust 常驻 Kernel、HTTP RPC/SSE、SQLite FTS/Dataview/ext、惰性队列、索引面板和右键重建 |
| REQ-INDEX-02 | 索引边界 | 统一索引进 Rust Kernel 后的覆盖范围、渲染端/移动端回落与辅助索引缓存边界 |
| REQ-INDEX-03 | 块索引 | Markdown 图片/引用式/HTML/含空格路径解析、`.canvas` 节点入索引、反链面板异步块级查询与 metadataCache 文件级合并 |
| REQ-SEARCH-01 | 搜索与查询 | 统一搜索、Omnisearch、Dataview、SQL/属性查询和索引结果融合 |
| REQ-SEARCH-02 | 图片 AI 索引 | 索引 sidecar 与图片同目录、`{名}_{扩展名}_index.json`、按索引内容反查图片、旧命名迁移与统一索引桥修复 |
| REQ-EDITOR-01 | 编辑器 | Monaco 代码视图、代码链接、外部代码打开、滚动条样式和编辑器扩展；代码视图右缘贴边无空白带（内边距归零/概览标尺关/滑块细条），头部混合模式切换按钮移除；混合模式注释区六项体验（类思源注释区、无圆点、背景对齐、`#` 不渲染标题、动态行号、加/删标记重切分），库内外代码文件入口合流；滚动条样式设置 `scrollbarStyle`（custom=细圆角半透明 / native=Monaco 默认） |
| REQ-MSG-01 | 消息与诊断 | 消息中心、运行状态栏、运行面板、更新检查失败降噪和错误诊断 |
| REQ-ARCH-01 | 架构边界 | 明确 Obsidian 与思源架构差异，不把“复刻 UI”误判为“复刻内核” |
| REQ-ARCH-02 | 移动端内核 | Obsidian 社区插件、原生 Tine 移动端与思源移动端的内核形态与能力边界；思源移动端 `require` 调研：`window.require` 仅桌面 Electron 存在，插件内 `require` 形参只识别 `siyuan`（见第 29 章） |
| REQ-HOME-01 | HOME | 最近文件区块、默认排序、库内过滤与切回自动刷新 |
| REQ-DELIVERY-01 | 交付验证 | 类型检查、构建、独立测试库/虚拟桌面验证、主库部署、提交推送和文档更新 |
| REQ-UNLINK-01 | 未引用文件 | 虚拟树右键未引用文件面板、预览与多选删除、库外链接索引与查找范围 |
| REQ-VIEW-01 | 文件视图 | 图片/视频/Office/代码/Notebook 自定义视图继承 `FileView`、同步活动文件；重叠挂载 abs 反查库内 TFile |
| REQ-ATTACH-01 | 按文件夹附件 | 按文件夹存放附件规则、优先级、相对链接与转换命令 |
| REQ-ATTACH-02 | 附件管理器 | 侧车元数据笔记、PDF/图片元数据、回填、未链接扫描、导入与 Bases |
| REQ-WINDOW-01 | 原生窗口框架 | 自绘标题栏右键拖窗、最大化拖动还原、原生窗口操作与窗口尺寸稳定 |
| REQ-VTREE-04 | 虚拟文档树 | 新建文件聚焦、添加附加文件、合并挂载（本地/网盘/远程 Git） |
| REQ-VTREE-05 | 虚拟文档树 | 当前文档常驻高亮、关闭清除、Office 临时锁文件忽略；右键菜单默认不追光标、滚轮滚动、无滚动条（宿主「菜单跟随鼠标滚动」默认关闭） |
| REQ-VTREE-06 | 虚拟文档树 | 回收站位置可配置（自定义目录直接用）、库内/库外删除统一进插件回收站、镜像与 index.json、旧 `.vt` 布局迁移 |
| REQ-NEWTAB-01 | 新标签页 | 搜索索引、固定/收藏、条目排序、右键菜单、网页搜索、图标一致与全宽布局 |
| REQ-UI-05 | 侧栏滚动 | 点击侧栏图标冻结滚动、Ribbon 跟随鼠标滚动全局开关、菜单跟随鼠标滚动（默认关：不追光标/滚轮/无滚动条） |
| REQ-UI-06 | 侧栏图标 | EasySync 云图标点击回执（面板已开时描边脉冲），冷启动点击不丢失 |
| REQ-UI-07 | 设置页文字 | 设置页宿主页/模块二级页/搜索结果文字可选中复制，按钮保持不可选 |
| REQ-LIFE-01 | Life | 习惯系统、全日历、记账、倒数日、世界时钟、任务收件箱、库记录拆分 |
| REQ-LIFE-02 | HOME 大日历 | 日期可点击切换、月导航、按日展示新增/修改文件与显示开关 |
| REQ-LIFE-03 | 库记录 | `at` 按本地时区显示 HH:mm；主快照缺失时回退今日基线不重置；刷新占位视图守卫 |
| REQ-EDITOR-02 | 原生编辑器增强 | 引述块渲染（表格/标题/代码块/折叠）、Live Preview 代码块折叠、collapsed:: 懒折叠、大纲代码块紧凑与缩进 |
| REQ-MENU-02 | 标签页 ⋮ | 库外文件标签页 pane menu 接入文件操作与「打开方式」子菜单（重命名/删除/复制链接/绝对路径/同步到库/系统打开/新窗口/重新加载/混合切换；openWithApps 过滤与空配置系统项兜底） |
| REQ-LIFE-04 | Life | 侧边导航面板 `life-nav`：常用/更多两组 11 项，点击主区标签页打开，当前面板行高亮 |
| REQ-VTREE-08 | 虚拟文档树 | 新建文件支持无扩展名（Dockerfile/Makefile 勾选、清空扩展名自动勾选、会话记忆） |
| REQ-VTREE-09 | 虚拟文档树 | 定位当前文件：多挂载候选按已展开/加载评分、`revealPrefer` 可配置（expanded/vault/external）、恢复标签页与图片/视频视图可定位 |
| REQ-VTREE-10 | 虚拟文档树 | parent 属性挂载：带 `parent:` 的笔记在真实目录原位**与**父笔记名下虚拟子行两处同时显示，两处指向同一真实文件；链式 parent 下同名行都挂子层，定位走原位 |
| REQ-VTREE-11 | 虚拟文档树 | 外部挂载逐层懒加载（只扫当前层）、默认不设条数/深度截断、一律视口渲染；元信息统计改「已加载 N 文件 · M 文件夹」（见第 31 章） |
| REQ-VTREE-12 | 虚拟文档树 | 挂载过滤设置页开关 `mountFilterEnabled`（默认关闭，挂载不过滤且不显示过滤痕迹；各挂载包含/排除正则保留，开启即生效） |
| REQ-INDEX-04 | 索引默认值 | SQLite 二级索引 `sqliteIndexEnabled` 默认关闭（内存 BlockIndex 保留以支撑块引用/反链；需要 SQL 控制台时手动开启） |
| REQ-BUILD-03 | 移动端构建 | `MOBILE_BUILD=easy/vt/core/full` 四条线；Node/Electron 无害替身；core 保留真实 codeFileView 并把 Monaco 静态进包 |
| REQ-EDITOR-03 | CSS 片段与 MyST | CSS 片段右键编辑、MyST 渲染、drawio 原生嵌入路由 |
| REQ-EDITOR-04 | 代码块运行输出 | matplotlib 出图（Agg + 哨兵）、输出图片缩放/高度设置、按笔记同级 `.run-output.json` 持久化与重启恢复 |
| REQ-MSG-02 | 消息与任务提醒 | Obsidian 消息中心、任务提醒双通道、红点与提醒修复 |
| REQ-MSG-03 | 更新提示 | 音频录制 What's new 弹窗默认关闭，保留手动命令与版本记账 |
| REQ-OPS-01 | 运维与维护中心 | 诊断、库巡检、版本冲突、待处理、回收站、安全模式、更新保险、保养、设备对齐、看门狗 |
| REQ-MAINT-01 | 重复文件 | 重复扫描、体积/文件夹/正则筛选、按文件夹折叠、硬链接与性能 |
| REQ-SHELL-01 | Shell Commands | 脚本命令菜单、扩展名过滤、CMD 输出 GBK 解码、docx 内嵌提取脚本 |
| REQ-WORD2MD-01 | word2md 服务 | Word→Markdown 转换服务（文档型 + Tine 大纲、公式、PPT 页面、嵌入提取） |
| REQ-COMMUNITY-01 | 社区插件市场 | 市场页性能、已合并徽标与样式、描述重复修复 |
| REQ-COMMUNITY-02 | 插件社区 | plugin-market 抽为 plugin-community 模块；GitHub 链接旁「克隆/复制模板」、详情信息区文字可选中、评价数据片迁移 |
| REQ-STARTUP-01 | 启动与视图 | 延迟模块启动、鬼图标修复、视图类型去 `my-` 前缀、延迟视图不阻塞打开 |
| REQ-HOST-05 | 模块收编 | 上游插件并入宿主模块的统一规范、清单与适配边界 |
| REQ-HOST-06 | 全局代理 | 宿主 `proxy` 设置、`hostServices.getProxy()` 实时注入、插件社区克隆按仓库注入 git 代理 |
| REQ-EMBED-01 | sync 嵌入 | 独立插件并入宿主模块、CJS 模块声明、`activeLeaf` 补丁描述符兼容 |
| REQ-EMBED-02 | sync 嵌入 | 代码围栏内嵌入语法保留、源笔记以原生 Markdown 视图打开 |
| REQ-FILEPROPS-01 | 文件属性 | 文件属性浏览器与 md-editor 生命周期解耦，按需连接索引内核 |
| REQ-DESIGN-01 | 设计范式 | AutoHideChrome 顶部栏自动收起共享范式与 Abstract Folder 接入 |
| REQ-DELIVERY-04 | 会话交付约定 | 每次写完代码自动验证、部署主库、提交推送；主库/测试库哈希一致 |
| REQ-DELIVERY-05 | 发布记录 | v0.2.19 构建、双库部署、annotated tag 推送；只打 tag 不创建 GitHub Release |
| REQ-DELIVERY-06 | 发布记录 | v0.2.11 正式版构建、主库增量部署、annotated tag 推送；v0.2.11-mobile 首个移动端 prerelease（独立版本线，BRAT 资产） |
| REQ-BUILD-01 | 工程基线 | 统一 pnpm、移除根 npm 锁文件/空 `.npmrc`、构建与部署命令改 pnpm |
| REQ-BUILD-02 | 工程基线（历史） | Yarn 4 Plug'n'Play 迁移：PnP 严格解析、unplug 清单、cm-bundle 类型面、收编 SOP PnP 化；2026-11-24 起被 pnpm 基线取代 |
| REQ-BROWSER-01 | 内置浏览器 | favicon 宿主侧抓取、DOMContentLoaded 安全补发、bad Mojo 三修（原生清单空 marker / SW 垫片 alarms 门控 / 非法 @match 自动修复）与会话级 nativeId |
| REQ-VTREE-07 | 虚拟文档树 | 移动端滚动容器自适应与几何归零降级绘制；git 远端挂载深层子目录相对路径累积与链式展开 |
| REQ-DELIVERY-07 | 发布记录 | v0.2.21 桌面版与 `v0.2.23-mobile-git-save` 移动端组合包发布、双库增量部署与 BRAT 散文件资产 |
| REQ-BROWSER-02 | 内置浏览器 | 菜单单例关闭（宿主 document 兜底 / `<webview>` context-menu 捕获 / 页内左键 console 桥）、隐藏/显示高亮、选区气泡开关、右键常驻标注、扩展数据目录可迁库外、CRX 公钥钉扩展 ID 与旧 ID 存储迁移 |
| REQ-DELIVERY-08 | 发布记录 | v0.2.27 发布（manifest 0.2.26→0.2.27、annotated tag、代理 7897 推送 main+tag、两库 manifest 部署；只打 tag 不建 Release） |

---

## 3. 聚合宿主与工程基线

### REQ-HOST-01 单插件聚合与模块开关

- 仓库只发布一个 Obsidian 插件：根 `manifest.json` 声明插件 ID，`main.js` 作为轻量启动壳，完整实现位于 `bundle.cjs`。
- 设置页按模块展示开关、状态和独立配置；停用模块不应注册命令、视图、监听、状态栏或定时器。
- 已并入的第三方插件保留各自 `NOTICE.md`、许可声明和上游来源；模块 ID 统一使用 `my-` 前缀，避免与独立插件冲突。
- 若用户仍启用独立版上游插件，内置模块通过 `skipWhenPluginEnabled` 等机制主动让位，避免重复命令、重复文件监听和重复视图。
- Templater、CSS Editor 等模块需要从独立版 `data.json` 一次性迁移设置；迁移必须可重复执行且不覆盖用户后续修改。

**验收要点**：

- 只启用本聚合插件时，各模块可按需开关。
- 同时启用上游独立插件时，不出现重复命令、重复视图或重复保存逻辑。
- `main.js`、`bundle.cjs`、`styles.css` 部署版本匹配，不能只覆盖启动壳而遗漏实现包。

### REQ-HOST-02 设置、运行态与外部存储隔离

- 插件设置写入 Obsidian 插件数据目录；设置保存采用原子写入，`loadData()` 返回 `undefined` 或文件损坏时自动恢复，不能导致插件无法启动。
- 全局外部存储根目录可配置，默认 `E:\HOME\Runtime`；各模块统一按 `<外部存储根>\<库名>\<功能目录>` 隔离（如 `E:\HOME\Runtime\BaiduSyncdisk\save-control-versions`、`...\unified-index`、`...\.lan-vault-sync`、`...\.vt`、`...\extensions`、`...\scrolling`），不同 Vault 必须落在不同 `<库名>` 子目录，避免多个库共用索引、回收站、浏览器扩展、版本快照、LAN 配置和同步状态。
- 只需在插件总设置中配置一次“库外存储根目录”，所有模块共享该根；模块级“库外路径”绝对路径覆盖也按 `<配置根>\<库名>\<功能目录>` 追加库名，不能把数据直接写到配置根下的裸目录。
- 旧版本直接落在 `E:\HOME\Runtime` 根目录的单个文件/目录必须清理并迁移到 `<库名>` 子目录；旧共享目录需要自动迁移或兼容读取，迁移前不得直接删除原数据。
- 索引数据库、LAN Sync `.lan-vault-sync`/基线/运行记录、`.vt` 回收站、浏览器扩展目录、Save Control 快照、`scrolling` 状态等运行态全部纳入统一目录策略。

**代表性提交**：`27c984bf6`、`78e814fd6`、`fc6b01a90`、`bec92cd3f`、`eca0e7bd8`、`263708841`、`9f05b81ec`。

### REQ-HOST-03 启动速度与内存控制

- Obsidian 插件加载看门狗只等待启动壳 `onload`；大型 `bundle.cjs` 和样式在启动壳返回后加载，避免阻塞 Obsidian 首屏。
- 非必要编辑器不预加载；无可视 Tine 视图时，在设定时间后释放常驻 iframe。
- Tine Kernel、统一索引 Kernel、同步 Sidecar 等重进程按需启动；用户未使用相关功能时不长期驻留。
- 索引同步、文件扫描、哈希计算、大文件传输和文本解析应异步化、分块化，避免长时间占用主线程。
- 关闭视图、切换 Vault、停用模块或退出插件时，应释放事件监听、定时器、WebSocket、SSE、文件句柄和临时对象。

**验收要点**：

- 冷启动后文件树、设置页和常用命令可尽快响应。
- 打开大库、大文件或多个编辑器时，不应因同步索引和全量扫描冻结 UI。
- 内存优化不能以丢失索引、版本快照、同步基线或用户未保存内容为代价。

### REQ-HOST-04 移动端构建与降级

- 支持移动端精简包：仅包含主插件壳、EasySync 等明确需要的模块，设置页只显示已打包模块。
- 支持移动端完整包：全部模块进入 bundle，桌面专属模块在运行时跳过，不调用不存在的 Node/Electron API。
- 移动端虚拟文档树需要能处理 `FileSystemAdapter.getBasePath()` 不可用的场景，不能因活动文件缺少本地绝对路径而白屏。
- 移动端外部 IDE、本地 Git、PyCharm、VS Code、Docker、本地脚本进程等能力隐藏或给出明确不支持提示。
- 移动端二进制同步、分块上传/下载和共享目录访问需单独验证，不能只复用桌面端路径。
- **移动端专用包（2026-11-23 起）**：独立 `vX.Y.Z-mobile` 版本线与 Release 资产，`isDesktopOnly:false`；`bootModule` 在 `Platform.isMobileApp` 下无条件跳过全部 `desktopOnly` 模块（即使桌面同步来的设置把它们置为开启）；发布与 BRAT 安装口径见第 25 章 REQ-HOST-04（补充）。
- **移动端四条构建线（2026-11-24/25 起，详见第 29 章 REQ-BUILD-03）**：`MOBILE_BUILD=easy`（2.0MB，仅 EasySync）/ `vt`（4.1MB，+虚拟树）/ `core`（11MB，+MD Editor+Code Editor，Monaco 静态进包）/ `full`（42MB，真机闪退弃用）；`src/mobile-node-stub.ts` 提供 electron/fs/path/os/child_process/sqlite 等顶层 import 的无害替身；core 保留真实 `codeFileView` 并把 `lazyMonaco` 别名到 `src/mobile-monaco-static.ts`，不再依赖 `lazy/monaco.js` 懒包。

**代表性提交**：`e89a622a4`、`11be3ab6d`、`8fb105bb1`、`133f04d5a`、`0b36cd98d`、`a1aa2607b`。

---

## 4. 虚拟文档树

### REQ-VTREE-01 树浏览与基础交互

- 虚拟文档树支持库内文件、文件夹、外部挂载目录、挂载头和虚拟子树的统一展示。
- 文件夹优先、文件按当前排序规则排列；展开、折叠、滚动位置、选中行和当前文件高亮在刷新或切换文件后尽量保持。
- 当前打开文件所在行应持续高亮；同一文件存在多个挂载副本时，优先高亮已展开或已加载的副本。
- 最近使用面板采用紧凑单行布局，路径放在名称右侧，避免一条记录占用过高高度。
- 挂载面板工具栏支持自动隐藏：鼠标移到面板顶部时展开，移出后收起；设置项可关闭该行为。
- 树行滚动、同步圆点、未保存圆点、图标和文件重命名不应导致整棵树频繁重绘或滚动位置跳动。

**验收要点**：

- 切换笔记、展开目录、重命名文件、同步状态变化时，滚动位置和展开状态不异常丢失。
- 工具栏收起后不遮挡树内容；展开后按钮可点击，“更多”按钮固定在最右侧且横向溢出时仍可见。
- 移动端无本地绝对路径时面板仍可渲染。

### REQ-VTREE-02 过滤、聚集、标签与原生菜单

- 支持隐藏文件/文件夹的黑名单正则，以及隐藏规则之外的例外白名单正则。
- 支持“聚集”视图：在某个文件或目录上设置运行态聚集目标后，只显示目标所在兄弟组、目标自身和必要祖先链/子树；目标仅保存在运行态，重启清空，可同时设置多个。
- 标签可作为属性使用：右键可添加标签，树行显示标签；旧 `settings.tags` / `fileTags` 作为读侧兜底和配色表，不强制迁移旧数据。
- 库内节点右键菜单应接入 Obsidian 原生文件列表菜单，使核心插件和其他插件注册的文件菜单项可见；库外挂载行继续使用受控的 `file-menu` 转发逻辑。
- 文件/文件夹右键提供 EasySync 同步入口：未同步时显示「同步到 OneDrive」，点击只把精确路径写入设备本地「范围白名单例外」（不改动排除文件夹/黑名单/白名单，也不再写大文件例外）；已在同步范围内（含大小闸门）时显示「已同步 OneDrive」并禁用。
- 虚拟树中的同步状态圆点应只显示一个综合提示，悬浮提示不得与文件名原生 tooltip 重叠。

**代表性提交**：`8efb607c0`、`f2d95d3fe`、`529d8d648`、`9b497f4e3`、`e97bbcdf8`。

### REQ-VTREE-02（补充）右键「同步到 OneDrive」

**需求**

- 虚拟文档树中，库内文件/文件夹（含挂载头代表的目录）右键菜单新增 EasySync 同步入口：当前路径未进入同步范围（被排除文件夹/黑名单/白名单挡住，或超过大小阈值）时显示「同步到 OneDrive」；已进入范围时显示「已同步 OneDrive」并禁用。
- 点击「同步到 OneDrive」只向设备本地 `sync-path-scope-exceptions`（范围白名单例外）追加该路径的精确条目（幂等），由 EasySync 保守同步范围事务保存。不得删除/改写排除文件夹、路径黑名单或白名单，也不得再写 `largeFileExceptions`；成功后提示已加入 OneDrive 同步范围，失败时提示原因（busy/recovery/内部路径等）。
- 库外挂载条目仅在已通过「链接到库」进入 `Mounts/<name>`，或通过「同步到库」记录了库内相对路径时，才针对对应库内路径显示同样的入口；未链接的库外路径没有库内路径可放行，不显示该项。
- 兄弟模块通过宿主 `moduleInstance('easy-sync')` 防御式调用两个公开接口：`isVaultPathSynced(path)`（同时检查范围过滤与大小闸门）与 `includeVaultPathInSync(path)`（只写范围白名单例外）；EasySync 未加载时整项不出现。
- 路径入参需归一化：反斜杠转 `/`、折叠重复斜杠、去首尾斜杠；空路径与 EasySync 内部路径拒绝。

**验收要点**

- 测试库 CDP 实测：被黑名单挡住的文件右键显示「同步到 OneDrive」，真实点击后黑名单原条目保持不变、`pathScopeExceptions` 新增该路径且 `isVaultPathSynced=true`；普通文件显示「已同步 OneDrive」；4 KiB 文件在 1 KiB 临时阈值下，加入例外前 `synced=false/large=true`，加入后 `synced=true/large=false` 且 `largeFileExceptions` 保持为空；设置全部还原。
- 已命中正则例外的路径不重复追加；虚拟树与全仓 typecheck、构建通过。

**代表性提交**：`b498a6d9`、`08a76c2c`、`86841145`（初版删排除条目/写大文件例外的行为已被取代，见第 16 章与 REQ-SYNC-06）。

### REQ-VTREE-03 特殊文件与外部打开

- `.tinelink` 文件使用独立的橙色双环 SVG 图标，不依赖图标主题是否识别该扩展名。
- 右键“打开方式”支持：
  - 用 Obsidian 原生编辑器打开；
  - 用 Monaco 纯代码编辑器打开；
  - 用 VS Code 打开；
  - 用 PyCharm 打开；
  - 用系统默认应用或用户配置的自定义应用打开。
- 文本、代码、Markdown、`.tinelink` 等文件应能在库内代码编辑器中查看，不被强制按富文本或 Tine 页面打开。
- 支持从右键菜单新建 Tine 文档链接文件；链接文件应记录目标页面、位置和必要的编辑器属性。
- 外部 IDE 打开能力仅在桌面端提供；路径含空格、中文或盘符大小写差异时必须作为单个参数传递。

**代表性提交**：`603caddcf`、`9115a191a`、`c159ff32a`、`701fd1ced`、`177bd00e7`、`3a3f43f76`。

---

## 5. 右键菜单、外部 IDE 与差异比较

### REQ-MENU-01 打开方式菜单

- “打开方式”子菜单固定提供 VS Code、PyCharm、Monaco/纯代码和系统默认打开等入口。
- 用户自定义 `openWithApps` 中与内置 VS Code/PyCharm 重复的应用应过滤，避免同一动作出现两次；自定义应用仍需保留。
- 文件和目录均支持 VS Code/PyCharm 打开；目录交给 IDE 作为工作区或文件夹打开。
- VS Code 可执行文件定位顺序：
  1. `VSCODE_CMD` 环境变量或显式配置；
  2. `PATH` 中的 `code` / `code.cmd`；
  3. Windows App Paths 注册表，查询时使用 `%SystemRoot%\System32\reg.exe` 绝对路径，避免 Obsidian 进程 PATH 被裁剪；
  4. 常见安装目录；
  5. 当前存在的 `C:`、`D:`、`E:` 等盘符下常见安装根目录扫描。
- PyCharm 定位支持 `PYCHARM_PATH`、`PYCHARM_EXE`、`PYCHARM_BIN`、`PyCharm`、`PYCHARM_HOME` 等环境变量，再扫描 PATH、常见安装根目录和各盘 JetBrains 安装目录；多个版本同时存在时按版本号选择最新版。
- 启动外部程序使用 detached 进程和 `windowsHide`，不得阻塞 Obsidian；`.cmd` / `.bat` 包装脚本通过 shell 启动并正确引用参数。
- 找不到 IDE 时给出可操作的错误提示，不得抛出未捕获的 `ENOENT`。

### REQ-HIST-01 Git 版本历史与 VS Code 差异

- 文件和文件夹右键均可进入 Git 版本历史；文件夹聚合历史展示该目录下提交，并允许选择具体变更文件。
- 每条提交记录行内直接提供“用 VSCode 打开差异”按钮；展开补丁区域后仍保留相同入口。
- 单文件历史直接比较 `sha^` 与 `sha`；目录聚合历史涉及多个文件时，先弹出提交变更文件选择列表，只有一个文件时直接打开。
- 新增文件、删除文件、提交前不存在的文件在读取指定 revision 时返回空内容，不把 Git 的 128 退出码误判为致命错误。
- VS Code diff 将左右版本写入临时目录，文件名保留原扩展名以获得语法高亮；左右标签使用提交短 hash、时间、文件名或快照名。
- 临时目录位于系统临时目录下的 `obsidian-vscode-diff/<时间戳随机目录>/<左侧标签>/<文件名>` 与右侧目录；超过 7 天的旧目录在下次启动 helper 时清理。
- 原有内置差异视图、补丁查看、复制和导出能力保留；VS Code 入口是新增能力，不替代内置比较。
- Git 可执行文件需支持 PATH、Windows 常见安装路径（如 `D:\programs\Git\cmd\git.exe`）和既有检测逻辑；找不到 Git 时提示安装或配置路径，不得反复输出未处理的 `spawn ... ENOENT`。

**代表性提交**：`6bb5ce5be`、`3a8504f3b`、`6dc9c5d99`、`5723c0e5b`。

### REQ-HIST-02 Save Control 版本历史与 VS Code 差异

- Save Control 支持文件、文件夹和全部文件范围的历史入口；历史面板支持恢复、比较、删除、批量删除和查看快照来源。
- 自动保存写盘时可生成“写盘”版本；相同内容不重复记录，快照数量和保留策略可配置，快照目录、导出目录、预览临时目录和 `.obsidian` 配置不得触发递归版本。
- `DiffModal` 支持两个已选快照比较，以及快照与当前版本比较。
- 差异弹窗提供“用 VSCode 打开差异”按钮；调用方必须传入当前文件名，临时文件保留扩展名，左右标签显示快照名称和时间。
- 移动端不显示依赖本地 VS Code 的按钮；桌面端找不到 VS Code 时显示明确错误。
- 文件夹/全部文件历史需要提供批量删除操作栏，避免只能逐条删除。

**代表性提交**：`ddbbd42cd`、`50d23837b`、`d93575bb1`、`6bb5ce5be`。

### REQ-UI-03 历史弹窗宽度与内容可见性

- Git 历史弹窗的宽度类必须挂到最外层 `.modal` / `modalEl`，不能只挂到 `.modal-content`，否则 Obsidian 外层默认窄宽度会裁切右侧操作按钮。
- 桌面端弹窗宽度建议为 `min(900px, calc(100vw - 32px))`，`.modal-content` 宽度和最大宽度均为 100%。
- 提交文件选择弹窗使用相同外层宽度策略。
- 弹窗在小窗口中应允许内容滚动，操作按钮保持可见，不得被右侧边缘截断。

---

## 6. 状态栏、面包屑与自绘提示

### REQ-UI-01 状态栏提示方向

- 所有插件状态栏提示统一向上弹出；需要箭头时，箭头位置和指向必须与弹出方向一致，不得出现“弹窗在上方但箭头朝下”或方向反转。
- 状态栏图标、保存状态圆点、同步状态圆点和文字提示垂直居中，避免不同模块的状态栏项高度不一致。
- 同步圆点悬浮时只显示一个合并后的状态提示；同一图标不得同时显示原生 `title` 和自绘卡片，造成两个提示重叠。
- 状态栏保存图标可点击，打开未保存文件列表；列表应能定位到对应文件并执行保存或丢弃。
- 运行状态栏和运行情况面板应显示内核、索引、同步等后台任务状态；未握手或未启动时显示单项关闭状态，不展示误导性的运行中信息。

**代表性提交**：`5a632e7b2`、`fe765b25c`、`f2d95d3fe`、`d93575bb1`、`7867f7e0f`、`75c663a53`。

### REQ-UI-02 路径面包屑

- 面包屑中的文字、图标、分隔符和悬浮层尺寸需要紧凑，避免图标和字号明显大于 Obsidian 原生面包屑。
- 面包屑悬浮的同级文件夹/路径浮层应限制最大宽度和最大高度，超长路径可省略或滚动，不能撑出屏幕。
- Tine 编辑器顶部面包屑当前块名称过长时显示省略号，不能把右侧操作按钮挤出视口。
- 原生长标题面包屑支持横向滚动或平移，保证末尾路径可到达；吸顶布局不得遮挡编辑器内容。
- 原生 Markdown 视图（source / reading）中，Ctrl+F 打开的页内查找条不得遮挡吸顶面包屑；查找条是宿主 `prepend` 到当前模式容器的流内元素，不是绝对定位浮层。`.view-content` 改为纵向 flex，面包屑占自然高度、编辑器 `flex:1 1 auto` 且 `min-height:0`，外层不再产生可滚动溢出，查找条始终排在面包屑下方。
- 面包屑中的文件、标题、块层级链接应保持可点击；修饰键点击时遵循既有打开方式约定。
- **下一级入口与分隔箭头合一（2026-10-29）**：有下一级时不再叠加「分隔符 + `▸`」两个元素，由单个 `›`（`.bcn-next`）兼任分隔与下一级入口；「显示下一级图标」开关关闭时不渲染该元素。
- **悬浮弹出延时可配置（2026-10-29）**：悬浮多少毫秒后弹出面板/菜单改为设置项 `hoverDelayMs`（默认 160，0 = 立即），非法值回落 160；桌面端悬浮提示与弹出行为均读取该值。

**代表性提交**：`5723c0e5b`、`b38f1048b`、`2ca6f9163`、`69d847ccb`。

### REQ-UI-04 自绘弹窗与悬浮卡片

- 虚拟文档树的悬浮提示优先使用插件自绘卡片，避免浏览器原生 `title` 延迟、样式不可控和方向错误。
- 自绘弹窗应支持主题色、圆角、阴影、最大宽度和视口边界翻转；靠近屏幕边缘时自动调整位置。
- 公共弹窗组件应统一标题栏、关闭按钮、内容滚动区和可选窗口入口；不同模块不得各自复制一套无法维护的弹窗样式。
- 右键菜单在多窗口、缩放、高 DPI 和屏幕边缘场景下需要进行坐标补偿，不得偏移到鼠标另一侧或超出屏幕。

---

## 7. Save Control 与 Tine 保存链路

### REQ-SAVE-01 自动保存与版本快照

- Save Control 合并自动保存控制和版本历史能力：库外文件、Tine 视图、普通 Markdown 和受支持的代码文件均纳入统一保存状态。
- 自动保存可配置延迟、防抖、暂停/继续和外部存储目录；保存失败时保留未保存状态并提示，不得误显示为已保存。
- 任意文本文件写盘后可生成“写盘”版本；同内容跳过，超过数量上限时只清理自动写盘版本，收藏版本和手动快照保留。
- 版本快照默认落在既有 `.versions(SH)` 目录或按 Vault 隔离的外部存储目录；快照目录本身不得再次触发版本递归。
- 文件、文件夹和全部文件历史支持查看、恢复、比较、删除和批量删除。

### REQ-TINE-02 Tine 手动保存与修改态

- Tine 嵌入式编辑器需要正确上报 dirty 状态；标题栏保存按钮在有未保存修改时显示红点。
- 在 Tine 内按 `Ctrl/Cmd+S` 应触发前端 flush、内核保存和 Save Control 快照链路，而不是只依赖自动保存。
- 切换到 Markdown、属性面板、其他标签页或关闭标签前，应先保存未提交修改；用户选择丢弃时才允许放弃。
- Tine 内核支持 `hold_saves` 时，插件可在用户手动保存前保持自动保存，避免后台防抖保存与 Save Control 版本语义冲突；停止保持或显式保存后恢复自动保存。
- 内核写盘后需要通过文件保存事件、时间戳回声窗口和哈希 LRU 避免重复版本和重复刷新。
- Tine 保存不得因 iframe 长任务或回环网络抖动长时间卡住：`host.wait`/`host.owed`/`host.saveNow` 等可重入 RPC 遇 `Failed to fetch`、`ERR_CONNECTION_TIMED_OUT`、`ERR_NO_BUFFER_SPACE`、Socket 等瞬态网络错误时按退避重试；`document.flush` 最多等待前端 1.5s，超时后直接调用 `host.saveNow` 落盘并轮询 `host.owed` 直到清空，前端 flush 完成后仅刷新 dirty 状态，不阻塞当前保存。
- 仅阅读/滚动/切换软件不得把未修改页面标记为 dirty：Obsidian 嵌入模式（`?host=obsidian`）下跳过 Tine `scrollMemory.ts` 把 `tine.scroll` 写入笔记，只有真实内容编辑或显式保存才写入/标脏。
- 已知收尾项：Tine 保存对接、修改态、`Ctrl+S`、切换/关闭拦截与 Save Control 快照的完整回归仍需按任务 `#112` / `#113` 验收；不能仅以内核 smoke test 代替真实编辑器验证。

**代表性提交**：`d8f1b9977`、`44b6cc7c3`、`4fc5d7a4d`、`603caddcf` 前后的 Tine 集成；Tine fork `8a3475c`（`host.hold` 能力与嵌入模式跳过滚动记忆写入）。

---

## 8. 局域网同步、云同步与文件传输

### REQ-SYNC-01 局域网同步

- 支持同一局域网内设备发现、手动添加对端、连接持久化和设备列表展示；同库设备与局域网全量设备应分开呈现。
- 手机开启热点、电脑连接手机热点时，桌面端应能通过热点网关或最新发现地址找到手机；网络切换后自动重新发现和连接。
- 不可达的手动对端应从候选列表中清理或标记失效，连接超时和 WebSocket 错误需要限流，不能反复刷同一 `ETIMEDOUT` 日志。
- 支持自动连接、实时同步、暂停/恢复、手动同步、同步历史、参与文件树、详细事件和逐文件/逐块进度。
- 同步范围可按文件类型、大小、外部根目录、排除规则和任务配置限制；默认范围需与用户确认过的 `260817` 等规则保持一致。
- 同步删除默认移入插件回收站，可恢复；冲突文件保留双方版本，使用设备后缀或冲突副本，不能静默覆盖。
- 提供“未同步文件”解决页签和统一解决策略；用户可选择保留双方、使用本机版本、使用对端版本或逐个处理。
- 同步状态需明确区分同步中、待同步、冲突、已一致、失败和暂停；失败原因使用中文可读文案，不得与“两侧已一致”同时显示。

**代表性提交**：`49c6f4bd3`、`b290a096f`、`9c37b4c63`、`7498e73a2`、`f06a760a6`、`fe765b25c`、`3bc111d5e`、`184daf4c9`、`324a27c59`。

### REQ-SYNC-02 大文件与移动端传输

- 移动端大文本和二进制文件通过分块传输，避免把完整文件放入 JSON bridge 导致内存峰值或闪退。
- 接收端先写入临时暂存区，完整校验后再移动到 Vault，避免半成品文件覆盖目标。
- 已接收分块、文件哈希和传输进度需要缓存，支持中断后续传或重试。
- 支持把文件或文件夹直接发送给已连接设备；发送前展示目标设备、文件数量、大小和冲突策略。
- 同步过程中可保持屏幕唤醒；手动同步结束或失败后恢复系统默认行为。

**代表性提交**：`9481807b2`、`c330684a8`、`e73bec15c`、`3e3d8c0ea`、`c4475d772`、`8ab5649a9`。

### REQ-SYNC-03 云盘与对象存储

- EasySync 继续提供 OneDrive 双向同步、冲突保护、移动端支持、暂停/继续、配额展示、范围配置和设置/插件同步。
- EasySync 支持库外文件与子目录范围；库内路径加入同步统一通过设备本地「范围白名单例外」（`sync-path-scope-exceptions`）实现——命中即同时越过排除文件夹、黑名单、白名单等范围规则与大小闸门，不再通过删除既有排除条目或写大文件例外实现；EasySync 内部路径与 `.obsidian/plugins/` 范围开关不可被例外绕过。
- EasySync「库外同步根」提供总开关；关闭后所有根暂停参与扫描与计划、云端文件保留。每个根可把同步范围收窄到根内指定文件/子目录，空范围=整根，未选中的云端文件保留。
- 移动端不扫描设备绝对路径；可把云端 `_external/...` 映射到库内文件夹（默认 `external`）参与双向同步，映射关闭时零动作且不删云端。
- 设置页「库外同步根」是整块设置行：必须纵向全宽、内容左对齐，分组标题与行标题不重复；不得沿用宿主两栏 `.setting-item`（控件列会把 `.setting-item-info` 压成 0 宽，长说明折成隐形高列，整块贴右）。
- Sync Engine 提供 S3、R2、MinIO、WebDAV、Google Drive、Dropbox 等兼容后端，支持端到端加密、智能合并、实时/定时同步和冲突处理。
- 不同同步引擎之间不得同时写入同一文件而不做冲突检测；同步基线、运行历史和临时文件按 Vault 隔离。

### REQ-SYNC-06 大文件例外与范围白名单例外

**大文件例外（`sync-large-file-exceptions`）**

- 「大型文件排除」仍以设备本地 `syncMaxFileSizeMb` 为全局阈值（默认 512 MB；预设 8/16/64/256/512/1024 MB，可自定义正整数 MB 或「不限」）；超过阈值的文件不参与同步。
- 新增设备本地「大文件例外」模式列表：条目语法与同步排除的黑/白名单一致——纯文本按路径边界前缀匹配（大小写不敏感，可精确到单文件），`/regex/flags` 对整条 vault 相对路径做正则匹配；保存前校验，坏正则拒绝并提示原因，运行时坏条目按不匹配兜底。
- 大文件例外只豁免大小限制，不改变路径是否参与同步；路径黑名单、白名单、排除文件夹等范围规则仍优先。
- 设置入口：EasySync 设置 →「同步范围」→「大型文件排除」下方「大文件例外」模式行（chips 展示、可逐条移除；回车或「添加」新增）。配置保存在当前设备插件数据中，不跨设备同步。
- 本地上传侧：`LocalScanner` 所有大小闸门（`scanVaultFiles`、`scanIncludePaths`、`inspectFile`、`inspectFileStat`，共 9 处）统一走 `isLargeFile(path, size)`；命中例外即不判为大文件。
- 云端下载侧：`FileDecisionFactsV2.maxFileSizeBytes` 来自 `scanner.getMaxFileSize()`，其 `gatedDownload()` 同样检查例外，避免云端已有的大文件在阈值更低的设备上被下载；被闸门跳过的文件继续以 `SkipLargeFile`（`reason.fileExceedsSizeLimit`）出现在计划/侧栏，超限本地文件不得被误判为本机删除。

**范围白名单例外（`sync-path-scope-exceptions`）**

- 新增设备本地「范围白名单例外」列表，语法同黑/白名单；语义是「命中即放行」：`LocalScanner.isExcluded()` / `isExcludedDirectory()` 在 EasySync 内部路径检查之后最先判断，命中即越过排除文件夹、路径黑名单、路径白名单、其它排除规则与默认文件名排除。
- 目录级必须按「后代可能命中例外」保守放行（普通路径看是否覆盖后代，正则条目保守保留目录，空列表不得触发），否则祖先目录会先被排除文件夹/黑名单剪枝，文件永远走不到例外判断。
- 安全边界：EasySync 自身状态/缓存/日志/恢复副本等内部路径仍然硬排除；`.obsidian/plugins/` 下的插件目录与配置范围开关（`includeOwnPluginCode` / 社区插件代码 / 插件数据选择）不被该例外绕过。
- **一条例外全放行**：`LocalScanner.isLargeFile(path, size)` 同时检查 `pathScopeExceptions`，远端下载 planner 的 `gatedDownload()` 也检查 `pathScopeExceptions`（经 `canonical-plan-v2`、`sync-executor` 7 处调用及 stale-identity 快照透传）。命中范围白名单例外的路径同时越过范围过滤与大小闸门。
- 纳入 `SyncPathSettings` / `ScanConfig` / `FolderSyncScopeSnapshotV1`：设置指纹、范围扩张判定（新增例外视为扩张并走保守事务）、folder scope 快照、诊断报告均包含该列表；保存时同样校验模式语法。
- 虚拟树右键菜单不再写 `largeFileExceptions`，只向本列表补精确路径；独立的大文件例外设置页与既有 `sync-large-file-exceptions` 条目继续生效，仅不再由该菜单新增。

**验收要点**

- easy-sync 单测 56/56：`path-pattern-filter` 23、`file-decision-size-exceptions` 5、`vault-path-inclusion` 7、`local-scanner-patterns` 21；全仓 `pnpm typecheck` 通过、`pnpm build:fast` 成功、virtual-tree 单测 404/404。
- 测试库 CDP 实测：4 KiB 文件在 1 KiB 临时阈值下，加入范围例外前 `synced=false / large=true`，加入后 `synced=true / large=false` 且 `largeFileExceptions` 保持为空；黑名单条目保持原样，设置全部还原。
- 空范围例外列表不改变任何既有排除语义；内部路径与 `.obsidian/plugins/` 路径无法被宽泛正则例外放行。

**设计决策演进（历史边界，保留记录）**

- `b498a6d9` 初版：右键菜单删除命中路径的祖先排除文件夹与匹配黑名单条目，白名单非空未命中时补精确路径，超大文件再补 `largeFileExceptions`。
- 用户质疑「为什么要动前面两条，直接改大文件例外不行吗」后确认：大文件例外只管大小闸门，路径被范围规则挡住时根本走不到大小判断；但删除祖先排除条目会过度扩大范围，因此 `08a76c2c` 新增 `sync-path-scope-exceptions`，命中即放行且不改既有范围配置。
- 用户继续质疑「为什么还要补大文件例外」后，`86841145` 定案：一条范围白名单例外同时越过范围过滤与大小闸门，菜单不再写 `largeFileExceptions`。最终需求以本节为准，旧提交行为仅作历史边界。

**边界/未实现**

- 范围白名单例外暂无设置页管理列表：目前只能通过虚拟树右键菜单写入（幂等去重），可在诊断报告查看条目；删除/编辑需改设备插件数据或后续补设置 UI（见 TODO-SCOPE-EXCEPTION-UI）。
- 例外列表是设备本地配置，不随 EasySync 同步到其它设备；支持 `/正则/flags`，宽泛正则会放行大量路径（含超大文件），属用户显式配置结果；默认菜单只写入单条精确路径。
- 既有 `sync-large-file-exceptions` 历史条目不会自动迁移或清理，继续由大文件闸门识别并生效。

**代表性提交**：`d0820422`、`b498a6d9`、`08a76c2c`、`86841145`（最终构建 `main.js` sha256 `eb76d9cc…`，测试库与主库均已部署，`86841145` 已推送 `origin/main`）。

---

## 9. Tine、块链接与页面属性

### REQ-TINE-01 Tine 嵌入与链接文件

- Tine Outline Editor 作为 Obsidian 内自定义视图运行，支持页面打开、编辑、属性面板、标签页、后退/前进和资源路径解析。
- Tine 中的相对图片、附件和资源路径应按所属页面目录解析，不能错误地按 Vault 根目录解析：`./`、`../`、`/root`（图根/Vault 根）与 `assets/...` 均按页面相对语义解析；缺失资源给出可定位的 `Asset not found: <path>` 错误，不能静默丢图。
- `.tinelink` 是块链接文件：记录目标页面、块位置、属性和打开方式；支持资源管理器双击、虚拟树打开、跨块定位、高亮和失效提示。
- 虚拟文档树中 `.tinelink` 必须显示专属图标；右键“打开方式”提供 Obsidian 内置 Monaco 代码编辑器，并保留 VS Code、PyCharm、系统应用和自定义应用入口。
- 跨块定位需要等待目标页面就位，再按命中行或块 ID 滚动并高亮；超长块应按命中行对齐。
- 链接窗口支持复制绝对路径、新建笔记并复制链接文件、全局热键和托盘入口。
- Tine 标签页切换不得白屏闪烁：新路由加载期间保留上一个已加载页面，不卸载旧页面改显全屏“正在加载页面”；首次加载、切图/换图或加载失败仍显示对应加载/错误态。不得让旧标签页的异步渲染抢占共享编辑器；重复标签页需要去重。
- Tine 标签页图标必须保持视图原生 `getIcon()`（通常为 `list-tree`），Material Icon Theme 与虚拟树 `tabIcon` 不得按 `leaf.view.file` 把 `tine-outline-editor-view` 误贴成 Markdown/主题图标；已误贴时保留/还原原生图标并清除候选标记，反复切换标签图标不得跳变。
- Tine fork 源码、fork 自身 dev 构建产物（`target/`、`dist/`、`node_modules/`）与 `Tine Dev Fast.cmd` 位于 `E:\HOME\Code\tine`（独立 Git 工作树），不放进主仓 `modules/`，避免把嵌套 Git 与大体积构建目录提交进主仓；Obsidian 插件自身的模块源码和构建产物仍保留在 `modules/tine-kernel`、`modules/tine-outline-editor`（含 `target/`、`tools/tine-seen.exe`、`web-dist/`），部署时从插件目录读取，运行时路径不变。

**代表性提交**：`3126872c8`、`5930b2ddc`、`603caddcf`、`61671ff64`、`262c6ea81`、`b5ed3f937`、`46fba6f46`、`99e8373a8`、`177bd00e7`、`b1d4270b3`、`4adcee447`；Tine fork `bd5b262`。

### REQ-TINE-03 页面属性格式

- Tine 页面属性写回 `.md` 时默认使用 Obsidian YAML frontmatter；Tine 设置页和 Obsidian 模块设置页均可配置。
- Tine 编辑器内部仍可使用 `key::` 属性视图，写盘时由 Rust Kernel 或宿主桥接转换为 YAML。
- YAML 标量、空值、flow/block 列表、引号项、`tags`、`aliases`、`cssclasses` 等需要正确转换；嵌套 map、块标量、带注释值和复杂列表不能被无损转换时应保留原文件内容。
- 已有 YAML 头的页面在常驻 Kernel 模式下按文件自身语法处理；新建页面或 Logseq 页面可按 Tine 格式生成。
- 已知边界：`kernelGraph=true` 时 YAML `title:` 与 Tine `title::` 页面身份可能冲突，需要后续统一身份解析。

---

## 10. 索引、内核、搜索与编辑器

### REQ-INDEX-01 常驻索引 Kernel

- 统一索引由 `tine-kernel.exe --index --http` 提供本地 HTTP RPC + SSE 服务，使用同一个 SQLite 存储文件属性、FTS、Dataview 读面和块索引；2026-12-08 已完成 Rust 迁移，`MyKernel.cjs` 及旧 `--stdio` 内核已从构建、部署、客户端和运行路径删除。
- Rust 内核独占统一索引读面/写面：SQLite 表包括 `files`、`blocks`、`blocks_fts`、`props`、`tags`、`links`、`refs`、`page_props`、`eff_refs`、`cards`、`supertags`、`ext_files`、`ext_fts`、`file_props`、`dv_pages`；解析器 `markdown_facts.rs` 负责 Logseq outline、属性/frontmatter、code fence、math、tag、wiki/Markdown 链接、HTML `src/href`、`((uuid))`、`#card`、Canvas；写入含 `sync/rebuild/turbo/upsert/delete/setExt/extSearch/setConfig/vacuum`，读写连接分离。
- Dataview 主路径由 Rust 原生复刻 `CachedMetadata + parsePage`，随主索引同事务写 `dv_pages`（`DV_PARSE_VERSION = "0.5.70"`）；文件属性走 `file_props` 权威表；ext 域按 mtime/size 写 `ext_files/ext_fts` 并支持 30 分钟周期重扫与热切换。
- Tine 的 `WholeGraph`、`PageHost`、全部 `/api/tine.*` op 与事件 SSE 也在同一索引内核进程内，不再启动第二个 Tine 内核；托盘动作直接调用进程内 `IndexWriter`。
- Kernel 仅绑定 `127.0.0.1`，使用随机端口、discovery 文件和 token 认证；discovery 文件按 Vault 和数据库路径生成唯一 slug。
- 客户端启动时先探活，存活则复用，失效才重新拉起；插件卸载或 Obsidian 退出时默认只断开 SSE，不强制杀掉常驻 Kernel。
- 无 SSE 客户端、无请求且无写入任务超过空闲时间后，Kernel 可自动退出；部署后若 discovery 带 `stopping:true`，需要重载或重启 Obsidian 才能恢复自动拉起。
- 索引任务采用惰性队列，支持索引管理面板、进度、重建、暂停和虚拟树右键补索引。
- 运行时数据库、日志和 discovery 文件按 Vault 隔离，避免多 Vault 共用同一 SQLite WAL。

**设计文档**：`docs/kernel-separation-design.md`、`docs/kernel-rust-migration.md`、`docs/unified-index-design.md`。

### REQ-INDEX-02 索引覆盖边界与“全部进内核”评估

- **已在内核的权威内容索引**：统一块/文件/标签/链接/属性/FTS、`file_props`、Dataview `dv_pages`、ext 文件索引与 Tine 图/PageHost；Omnisearch 默认 `useIndexDaemon: true` 时只查内核，不在渲染进程维护 `minisearch`/`documents`。
- **仍在内核外的辅助索引/缓存**：
  - Dataview 在桌面内核不可达或移动端环境回落到上游 worker 解析 + IndexedDB 缓存；
  - Omnisearch 在关闭 daemon 的兼容模式构建本地 MiniSearch + Dexie/IndexedDB；统一模式下 daemon 不在时不会悄悄重建本地索引；
  - AI 图片分析仍使用图片旁 `{name}_{ext}_index.json` sidecar（旧 `*.ai-index.json` 只读兼容），由渲染端 `getAllIndexEntries()` 读取并参与搜索；
  - Text Extractor 的 `.text-extractor.json` 文件级提取缓存尚未进内核；
  - Frontmatter Markdown Links 等模块仍有自己的文件链接缓存；
  - Easy Sync 同步状态、external-rename inode 映射、分词 WASM 缓存、Excalidraw 图片缓存等属于模块运行态/资源缓存，不是内容索引。
- **可行性结论**：桌面端可以把内容类索引（AI 图片索引、Text Extractor 文本、Frontmatter Markdown Links）迁入内核表 + FTS/专用 op，并移除 Omnisearch/MiniSearch 与 Dataview 的桌面回落；但同步状态/UI 缓存不建议强行进内核（增加耦合、RPC 与故障面，无检索收益）。移动端 Obsidian 插件无法加载原生内核，删掉回落会导致移动端不可用，除非改为连接桌面远程内核或另做内嵌内核的独立 App。当前仅完成盘点与方案评估，未实施，见 `TODO-INDEX-MIGRATE`、`TODO-MOBILE-KERNEL`。

### REQ-SEARCH-01 统一搜索与查询

- 统一搜索支持文件名、可读文本、标签、属性、块内容和附件文本提取结果，并按路径权重、修改时间和匹配类型排序。
- Omnisearch、Dataview、Super Useful SQL、文件属性和索引 Kernel 的查询结果应尽量复用同一套文件事实和缓存，避免重复解析。
- 搜索结果支持跳转到文件、行号、块或属性；内核不可用时，Dataview/Omnisearch 仅按其明确回落策略工作（Dataview worker/IndexedDB、非统一模式本地 MiniSearch），桌面默认统一模式不得静默构建第二套索引，应显示错误/空结果状态。
- 大库首次索引、重建和大文件读取不得阻塞输入；任务进度可取消。

### REQ-EDITOR-01 Monaco 与代码文件

- 库外代码、`.tinelink`、CSS、脚本和纯文本文件可使用 Monaco 代码编辑器打开。
- 代码文件默认以混合模式打开：注释区为类思源块编辑器（无大纲圆点、背景对齐 Monaco、行首 `#` 不渲染成标题、动态行号、加/删注释标记自动重切分），库内外代码文件走同一条路；详见第 23 章 REQ-EDITOR-01（补充）。
- Monaco 支持 VS Code 式配置面、字体、换行、缩进、光标、滚动条和主题；滚动条样式可在自定义细条与原生滚动条之间切换。
- 代码链接模块支持符号、函数、方法和 tree-sitter 标签搜索；语言解析器、wasm 和离线资源按模块策略加载。
- 编辑器打开外部文件时应保留绝对路径、编码、换行符和未保存状态；保存后同步回原文件或库内映射文件。
- **代码视图右缘不得有空白带（2026-10-29 用户反馈定案）**：Obsidian 给 `.view-content` 的 12px 左右内边距会让 Monaco 滚动条右侧悬空一条白带；外部代码视图通过 `.view-content.logseq-external-code-view.view-content.…`（双类名提优先级）归零内边距并 `overflow:hidden`，滚动条贴边（VS Code 观感）。外部块视图早有同款处理，新增全出血编辑器视图必须显式归零，不得遗漏。
- **概览标尺关闭（2026-10-29）**：文件视图 `createEditor` 基础选项统一 `overviewRulerLanes: 0` + `hideCursorInOverviewRuler: true` + `overviewRulerBorder: false`（块内 pooled 路径此前已具备），消除标尺边线与 14px 标尺画布叠在滚动条区上的空带；搜索命中仍在正文高亮，不损失功能。
- **Monaco 滑块观感（2026-10-29，注入 `monaco.css`）**：滚动条滑块收窄为圆角细条（`border-radius:4px` + `opacity:.45`，垂直滑块 `left:4px; width:calc(100% - 8px)`），悬停/拖动恢复不透明；轨道本透明，浅色主题下不再呈现「贴边平直灰板」。
- **视图头部「切换为混合模式」按钮移除（2026-10-29）**：ExternalCodeView 头部不再提供混合模式切换按钮及其高亮态（`.logseq-external-hybrid-on`）；混合默认值仍可在设置开启，打开入口的 `state.hybrid` 与布局恢复的持久化 `state` 继续生效，`hybridOverride` 语义不变。
- **滚动条样式设置（2026-11-24，`bf33bf74`）**：设置页「代码编辑器（Monaco）」新增「滚动条样式」（`scrollbarStyle: custom|native`，默认 custom 保留细圆角半透明观感）；native 时 body 挂 `lgp-monaco-native-scrollbar`，`monaco.css` 两条高特异性覆盖撤掉 4px 圆角/0.45 半透明/4px 内缩；`applyScrollbarStyle()` 在模块 onload、首次 `createEditor`、`applyEditorSettings` 三处落地，`disposeMonaco` 摘类；纯样式开关不影响滚动行为，旧 settings.json 缺键回落 custom。

---

## 11. 消息、诊断、更新检查与稳定性

### REQ-MSG-01 消息中心

- 插件 Notice、错误、同步状态、任务提醒和更新提示可记录到 Obsidian 消息中心。
- 消息支持按日期查看、未读标记、全部已读、单条删除和清空；消息中心新消息默认已读的策略由设置控制。
- 重复错误应聚合或限流，避免同一网络错误在状态栏和控制台反复刷屏。

### REQ-DIAG-01 诊断与更新检查

- 运行状态栏和运行面板展示 Kernel、索引、同步、LAN、保存和外部进程状态。
- 诊断信息应包含 Vault 路径、Kernel 版本、端口/discovery 状态、Git 路径、VS Code/PyCharm 路径、最近错误和日志位置；不得输出 token、账号密钥或完整同步内容。
- PDF++、Spaced Repetition 等第三方模块的 GitHub 更新检查遇到 `403`、网络超时或代理错误时，应静默降级为调试日志，不得反复弹出错误或刷状态栏。
- LAN Sync WebSocket 超时、手动对端不可达、Git 可执行文件缺失等错误应给出可操作修复入口，而不是只输出堆栈。

---

## 12. 已收编能力矩阵

以下能力已在 `README.md` 或模块目录中存在，需求文档不重复展开全部上游细节；后续变更时应同步更新本表。

| 能力域 | 代表模块 |
| --- | --- |
| 笔记编辑与增强 | `md-editor`、`tine-outline-editor`、`editing-toolbar`、`fold-anywhere`、`latex-delimiter-renderer`、`myst-reader`、`heading-tools`、`quickadd`、`templater` |
| 文件与属性 | `virtual-tree`、`vault-explorer`、`file-props`、`nested-properties`、`tag-pages`、`attachment-manager`、`custom-attachment-location`、`advanced-rename-and-delete-handler`、`find-unlinked-files` |
| 搜索与数据查询 | `unified-search`、`omnisearch`、`dataview`、`super-useful-sql`、`index-core`、`tine-kernel`、`unified-index` |
| 版本与保存 | `save-control`、`obsidian-git`、`time-machine`、`vault-log`、`trash` |
| 同步与网络 | `lan-vault-sync`、`easy-sync`、`sync-engine`、`livesync`、`sync-embeds` |
| 浏览器与媒体 | `browser`、`media-extended`、`media-journal`、`audio-player`、`audio-recorder`、`music-player`、`tts-reader`、`pdf-plus`、`pdf-studio` |
| 办公与绘图 | `office-suite`、`onlyoffice`、`drawio`、`excalidraw`、`kanban`、`advanced-canvas`、`advanced-tables` |
| 生活与任务 | `life`、`momentum`、`tasks`、`task-center`、`spaced-repetition`、`fleurdict`、`planner` 相关能力 |
| 界面与效率 | `breadcrumb`、`abstract-folder`、`scrolling`、`open-tab-settings`、`ribbon-organizer`、`commander`、`shellcommands`、`style-settings`、`css-editor`、`better-manager`、`config-profiles`、`diagnostics`、`obsidian-messages` |
| 开发与扩展 | `code-editor`、`code-link`、`terminal`、`jupyter`、`llm-hub`、`quickadd`、`plugin-community`、`smart-connections`、`ai-image-analyzer` |

---

## 13. 架构决策与边界

### 13.1 Obsidian 与思源的架构差异

- **Obsidian 是文件驱动的单体前端 + 插件生态**：Markdown 文件是数据源，`metadataCache`、编辑器、插件和大部分索引运行在同一个渲染进程；优点是 Markdown 可移植、Git/外部工具兼容好、第三方插件生态丰富，缺点是大库、多插件和重索引时主渲染进程内存与 CPU 压力集中。
- **思源是块数据驱动的前后端分离架构**：Go Kernel 统一管理块树、SQLite、索引、搜索、事务、存储和同步，Electron 前端主要负责视图；优点是崩溃隔离、事务一致性、块级引用和后台任务更可控，缺点是原生数据模型与普通 Markdown 文件不完全等同，外部工具链和插件生态不如 Obsidian 开放。
- 当前实测中 Obsidian 总内存高于思源，主要差异不是单个窗口，而是 Obsidian 主渲染进程同时承载编辑器、元数据缓存、73 个启用模块、插件缓存和大量 DOM；思源把索引和存储放在独立 Kernel 进程。内存优化应优先做懒加载、进程外移、缓存上限和视图释放，而不是简单关闭功能。

### 13.2 为什么不能在 Obsidian 插件内完整复刻思源

可以复刻思源风格的文档树、面包屑、反链面板、属性卡片、SQL 查询界面和版本历史，但不能在 Obsidian 插件内完整复刻思源内核：

1. Obsidian 的最小数据单位是 Markdown 文本结构，不是带稳定 ID、父子关系和属性表的数据库块。
2. 插件无法接管 Obsidian 核心编辑器的事务、撤销、保存、文件写入和索引生命周期。
3. 块 ID、父子关系、引用和属性若由插件叠加维护，在拆分段落、合并行、拖拽、撤销和外部修改时可能错位。
4. 思源式同步、CRDT、多端一致和事务回滚需要独立 Kernel、存储模型和服务端协议，不是单个 Obsidian 插件进程能完整承担。
5. 桌面端可以外挂本地 Kernel 或 Sidecar，但会形成 Obsidian 文件与 Kernel 数据库两个数据源，需要解决写入冲突、保存时序、移动端不可用和进程生命周期问题。

**结论**：在 Obsidian 中做“思源风格前端和工作流”可行；做“完整思源内核”不适合作为 Obsidian 插件目标。若未来要做完整块数据库、块级事务和独立同步内核，应开发独立应用，Obsidian 只作为可选前端之一。

### 13.3 为什么不把完整 Obsidian 插件生态兼容作为目标

可以做一个 Obsidian API 子集兼容层，支持命令、设置、状态栏、Notice、Modal、文件读写、自定义视图等简单插件；但完整兼容现有社区插件生态成本极高，因为大量插件依赖：

- CodeMirror 6 实例、扩展和编辑器状态；
- `metadataCache` 的内部结构、索引时机和事件顺序；
- WorkspaceLeaf、标签页、DOM 类名和 Obsidian CSS 变量；
- 插件间直接调用，例如 `app.plugins.plugins['dataview']`；
- Electron/Node 模块、文件系统、子进程和原生能力；
- 第三方插件自带的复杂运行时、WASM、网络服务和私有协议。

因此，自研聚合模块应优先把业务逻辑与 Obsidian API 解耦到内部适配器；只有在明确需要复用某个第三方插件时，才按插件逐个适配，不承诺通用兼容宿主。

### 13.4 移动端内核形态与能力边界

- **本插件（Obsidian 社区插件）**：`tine-kernel.exe` 仅桌面端可由 Node 子进程拉起并经 `127.0.0.1` HTTP/SSE 通信；`tine-outline-editor` 模块 `isDesktopOnly: true`，移动端直接跳过整个 Tine 模块。Obsidian 移动端社区插件不能加载原生二进制，无法内嵌 Rust 内核；把内核做成独立 App 也不能稳定解决 iOS 后台/跨 App 服务限制和 Android 权限/保活问题。
- **原生 Tine 移动端**：Tauri 2 应用，`tine-core`/`tine-store` 以 `staticlib/cdylib` 编入 iOS/Android App，Rust 后端与前端在同一 App 进程内通过 Tauri IPC 通信，不是独立 exe，也没有本地 HTTP 常驻内核；`lsdoc-wasm` 仅用于前端解析渲染，不是存储/索引内核。
- **思源移动端**：Go Kernel 经 gomobile 打成 AAR/XCFramework 编入 APK/IPA，在 App 进程内运行，但仍启动本地 HTTP 服务（`127.0.0.1`）供 WebView/局域网伺服访问；桌面端则是 Electron + 独立 `SiYuan-Kernel` 子进程。与原生 Tine 的共同点是移动端内嵌原生核心，差别是 Tauri IPC 进程内调用 vs Go 本地 HTTP B/S 层。
- **思源移动端 `require` 调研（2026-11-24，源码实证 `app/src/plugin/loader.ts` 与 `app/electron/window/windowPreferences.ts`）**：桌面主窗口 `nodeIntegration:true + contextIsolation:false`，`window.require` 为 Node require；Android 仅注入 `JSAndroid` JS 桥、无 require；插件代码以 `(function anonymous(require, module, exports){…})` eval，`require` 形参恒为函数但只识别 `"siyuan"`（返回 `getAPI()`），其余键经 `window.require?.(key)` 返回 undefined —— 移动端 `typeof require === "function"` 恒真（不能据此判 Node），判桌面应查 `typeof window.require === "function"`；`require("fs")` 不抛错而是返回 undefined，解构/调用时才炸，懒包/副作用 require 模式在思源移动端同样不可用。
- **结论**：桌面端继续采用外挂 Rust 内核；移动端只能保留 JS 回落、按需连接桌面内核（尚未实现），或另做内嵌 Rust 内核的独立 App / Fork Obsidian；不能通过“把内核编译成移动 App”直接解决官方 Obsidian 插件移动端问题。

---

## 14. 交付、测试与文档维护

### REQ-DELIVERY-01 固定交付链路

1. 先运行类型检查：

   ```powershell
   node_modules\.bin\tsc.cmd -noEmit -skipLibCheck -incremental -tsBuildInfoFile .cache/tsc-noemit.tsbuildinfo
   ```

2. 按改动范围运行模块测试，例如：

   ```powershell
   node_modules\.bin\vitest.cmd run --root modules/virtual-tree
   ```

3. 生产构建：

   ```powershell
   node esbuild.mjs production
   node scripts/wrap-main.mjs
   ```

4. 部署主库：

   ```powershell
   node scripts/deploy.mjs --vault 'E:\HOME\BaiduSyncdisk' --only main.js,styles.css
   ```

   若 `bundle.cjs` 有变化，必须确保 `main.js` 与 `bundle.cjs` 一起部署；部署后按 Obsidian 实际加载方式重载或重启。

5. 测试优先使用独立测试库 `E:\HOME\Local\logseq-e2e-vault` 和专用虚拟桌面；不得切换用户当前虚拟桌面。涉及窗口、菜单、弹窗、拖拽、滚动条和真实 DOM 的改动，必须在真实 Obsidian 或 CDP 实例中验证可见性、点击区域和边缘截断。
6. 代码改动完成后提交并推送到 `origin/main`；提交信息使用 `feat:`、`fix:`、`docs:`、`refactor:`、`chore:` 等约定式前缀。
7. 若需求、验收口径、架构边界或交付方式发生变化，同步更新本文件；功能提交应在“变更记录”中追加日期、提交和需求编号。

### REQ-DELIVERY-02 不擅自移除既有入口

- 新增命令、快捷键、菜单项、按钮或设置项属于增量能力，不代表移除旧入口。
- 只有用户明确要求“移除 / 删除 / 隐藏 / 迁移”时，才删除或迁移现有按钮、菜单、设置项和功能入口。
- 若确需迁移入口，应保留旧位置或提供明确的旧入口跳转/兼容说明，并在交付说明中告知用户。

### REQ-DELIVERY-03 文档与代码同步

- 新增模块、设置项、外部进程、同步协议、文件格式或用户可见工作流时，更新 `README.md`、模块 README/NOTICE、`docs/` 设计文档和本需求文档。
- 第三方模块的许可、来源、上游提交和本地适配必须保留在模块 `NOTICE.md`。
- 临时诊断脚本、截图、测试 shim 和临时目录不得作为交付物提交；验证完成后清理。

---

## 15. 遗留待办与风险

| 编号 | 事项 | 当前状态 | 验收口径 |
| --- | --- | --- | --- |
| TODO-TINE-SAVE | Tine 保存对接 Obsidian：`Ctrl+S`、修改态、Save Control、切换/关闭拦截 | 初版已落地，任务 `#112` / `#113` 仍待完整回归 | 真实 Tine 视图中修改、保存、切页、关闭、快照和恢复全部符合预期 |
| TODO-PERF-MEM | 插件性能与内存占用优化 | 任务 `#114` 未完成；已做启动懒加载、iframe 释放和 Kernel 按需启动 | 大库索引、多标签、同步和长时间运行后内存/CPU 有可量化改善，且无功能回归 |
| TODO-CRDT-MOBILE | 大文本经 CRDT 同步导致手机 OOM 闪退；`260817` 全量同步 | 任务 `#116` 进行中 | 手机端大文件分块/限流、内存峰值可控，全量同步可完成并可恢复 |
| TODO-TINE-TITLE | `kernelGraph=true` 时 YAML `title:` 与 Tine `title::` 页面身份冲突 | 已知边界 | 统一页面身份解析，避免重命名、属性保存和双链指向不一致 |
| TODO-TINE-FMT-OPT | 常驻内核/桌面端模式下，`tine` 格式选项对已有 YAML 头的页面不生效（内核按文件自身语法保持 YAML） | 已按设计记录；`obsidian`（默认）方向无影响 | 若要把选项变成强制覆盖或在内核模式隐藏该选项，需另行拍板并在内核侧传入格式 |
| TODO-CROSS-MOUNT | 跨挂载父级关系/parent mount（库内两处显示已落地，见 REQ-VTREE-10） | 设计级待用户拍板 | 明确多挂载副本的父级、属性、同步和删除语义后再实现 |
| TODO-MOBILE-FULL | 移动端完整包各模块真机验证 | `v0.2.11-mobile` 已发布（完整包 + 跳过桌面模块），后续 `MOBILE_BUILD` 精简包见第 17 章；仍未逐模块真机验收 | 桌面专属模块正确隐藏，移动端同步、树、编辑器和保存链路通过真机测试 |
| TODO-MOBILE-RELEASE | 移动端包是否取消独立 `mobile` 分支 | 用户已提出「只构建不单独开分支」；可行方案已给出（守卫合回 main、`mobile/manifest.json` 随 main、tag 直接打 main commit），未实施；当前 `v0.2.11-mobile` 基于独立 `mobile` 分支 | 后续移动端包发布不再新开分支，且桌面正式版 manifest/main.js 不受影响 |
| TODO-INDEX-MIGRATE | 将剩余辅助内容索引迁入 Rust 内核（AI 图片索引、Text Extractor、Frontmatter Markdown Links）并清理 Omnisearch/Dataview 桌面回落 | 仅完成盘点与可行性评估，未实施 | 桌面端搜索/索引统一走内核；不迁移 EasySync/UI 状态缓存；移动端明确降级或远程内核策略 |
| TODO-MOBILE-KERNEL | Obsidian 移动端接入原生内核 | 不可由社区插件实现；远程桌面内核/独立 App 方案未拍板未实现 | 不将 exe/原生库塞进移动插件；明确移动端是保留 JS 回落、连接桌面内核还是独立 App |
| TODO-CDP-UI | 当前运行的 Obsidian 未开启 CDP 调试端口时，无法脚本自动验证菜单/弹窗 | 环境限制 | 需要自动化 UI 验证时，以调试端口重启独立测试实例；不得影响用户当前实例 |
| TODO-VTREE-ADAPTER-UPDATE | 库内删除/恢复后依赖未公开 API `app.vault.adapter.update` 触发 Obsidian 索引重扫（Obsidian 不监听文件系统） | 已落地并通过 e2e 验证；未公开 API 可能在 Obsidian 升级后变化，缺失时静默跳过、等重载校正 | 升级 Obsidian 后回归：删除/恢复库内文件应即时反映到文件树、搜索与反链；API 失效时需补公开等价方案或明确提示 |
| TODO-SRCDOC | 控制台警告 `Blocked script execution in 'about:srcdoc' … the 'allow-scripts' permission is not set.` | 未闭环；用户要求全部回滚，当前不处理 | 见下方“排查结论”；复现时先确认是否为新产生日志，再从备份标签恢复探针定位 |
| TODO-SCOPE-EXCEPTION-UI | 范围白名单例外目前没有设置页管理列表 | 仅虚拟树右键菜单可写入，诊断报告列出条目；移除需改配置或后续补 UI | 设置页可查看/移除例外，且不改动既有黑/白名单与排除文件夹 |

**TODO-SRCDOC 排查结论（2026-11-22 – 2026-11-23）**

- 触发时机：出现在所有 `plugin:obsidian-my-obsidian:*` 日志之前，即插件加载前，来源为 Obsidian 核心而非各模块。
- 唯一候选：Obsidian 1.15 的启动快照机制——核心退出时 `ipcRenderer.send("startup-snapshot-save", { html })` 把上一会话整页 DOM 落盘，下次启动回放进 `<iframe id="startup-snapshot" sandbox="allow-same-origin">` 的 `srcdoc`；核心 bundle 中设置 `srcdoc` 的位置仅此一处（论坛 2026-11-16 有同类复现报告）。
- 反证：对真实快照（约 200 万字符）做体检，`on*`/`<script>`/`javascript:`/嵌套 `iframe` 计数均为 0；把同一份快照 HTML 放进独立 Chromium 的同等 sandbox iframe 也无法复现该消息。
- 已回滚的防御性改动（保留于标签 `backup/srcdoc-cleanup-20261123`）：jupyter HTML 输出递归净化、退出前清理全页 `on*`、包装 `startup-snapshot-save` 落盘前清洗、`srcdoc` iframe 创建探针与体检日志。回滚后部署基线为 `1ef90a9b`。
- 后续若复现：先清空控制台观察是否作为新行出现（排除历史日志），再从上述标签恢复探针，取得 `on*` 元素样本或创建栈后再定位；未拿到该证据前不再改动快照相关代码。

---

## 16. 近期变更记录（节选）

| 日期 | 提交 | 需求/变更 |
| --- | --- | --- |
| 2026-11-25 | `499269a1`、`v0.2.20-mobile-easy` | 移动端极简包（仅 EasySync，main.js 2.0MB）：`MOBILE_BUILD=easy`；测试库 6/6 |
| 2026-11-25 | `12437d05`、`v0.2.20-mobile-core` | 移动端核心包（+MD Editor/Code Editor，11MB）：Monaco 静态进包、保留 codeFileView、无 lazy 依赖；测试库 8/8 |
| 2026-11-25 | `62250ab8`、`v0.2.20-mobile-vt` | 移动端精简包（EasySync+虚拟树，4.1MB）：`MOBILE_BUILD=vt`；测试库 7/7 |
| 2026-11-25 | `bf6c4717`、`6cc131ea`、`v0.2.20-mobile` | 移动端整包（42MB，Node/Electron 替身 + desktopOnly 运行时跳过）；真机闪退弃用，转精简线 |
| 2026-11-25 | `da8ebaef` | 图片/视频视图加入定位名单、外部 abs 视图优先：duck.jpg 等图片文件可定位 |
| 2026-11-25 | `6bf103d2` | 恢复的库外标签页定位修复（TExternalFile `file:` 伪路径还原、`lastFileLeaf` 按 activeTime 兜底） |
| 2026-11-25 | `f0308852` | 定位当前文件多挂载候选评分 + `revealPrefer` 可配置（默认已展开路径优先） |
| 2026-11-24 | `4cf87cf1` | 虚拟树新建文件支持无扩展名（Dockerfile/Makefile 勾选、会话记忆） |
| 2026-11-24 | `0d6755d5` | Life 侧边导航面板 `life-nav`：11 项两组、点击主区标签页打开、当前行高亮 |
| 2026-11-24 | `6aa22267` | 标签页 ⋮「打开方式」子菜单空壳修复：`openWithApps` 为空时系统项兜底 |
| 2026-11-24 | `a7fd7b3e` | 标签页 ⋮ 接入文件操作与「打开方式」子菜单（`onPaneMenu` + `addOpenWithSubmenu`） |
| 2026-11-24 | `bf33bf74` | Monaco 滚动条样式设置（`scrollbarStyle` custom/native，body 类 CSS 开关） |
| 2026-11-25 | `f8f7f97d` | 浏览器模块对齐思源崩溃修复：favicon 宿主抓取、DOMContentLoaded 安全补发、bad Mojo 三修、`autoFixScriptMatch` 设置与会话级 nativeId；35 项单测通过 |
| 2026-11-25 | `12600249`（`v0.2.21`） | 发布 v0.2.21：直连推送 origin main + annotated tag，主库/测试库增量部署 sha256 校验一致 |
| 2026-11-25 | `6d441f64` | 虚拟树移动端展开文件夹后下方行消失：滚动容器识别不依赖 data-type、几何归零降级绘制前 400 行 |
| 2026-11-25 | `9d1ba4bc` | 虚拟树 git 远端挂载深层子目录空白：`accumulateGitChildRel` 累积父 rel、异步层链式推进展开 |
| 2026-11-25 | `7caee430` | 移动端 git-save 组合包恢复 breadcrumb 模块、块编辑器 view-content padding 归零；发布 `v0.2.23-mobile-git-save` prerelease |
| 2026-11-25 | `c5225c6b` | md-editor 原文保真：`srcLines`/`srcSig` 块级快路径，未编辑块逐字节保留、不动空格与列表标记；1396 测试通过 |
| 2026-11-28 | `1162b724` | 浏览器模块对齐思源 0.3.14：菜单关闭链（`Menu.hide()` 单例 / `<webview>` context-menu 捕获 / 页内左键 console 桥）、隐藏/显示高亮、`showAnnBubble` 设置、右键常驻标注、`extensionsDir` + `crxKey` 公钥钉 ID + 旧存储迁移；39 单测通过 + 后台虚拟桌面实测 |
| 2026-11-28 | `2d92af5e`（`v0.2.27`） | 发布 v0.2.27：manifest 0.2.26→0.2.27，annotated tag 推送 main+tag（代理 7897），两库 manifest 部署为 0.2.27 |
| 2026-12-20 | `49c6f4bd3` | 手机开启热点时，桌面端可自动发现并连接手机 |
| 2026-12-17 | `b1d4270b3`、`4adcee447` | Tine fork 源码、dev 构建产物与 `Tine Dev Fast.cmd` 迁到 `E:\HOME\Code\tine`；插件模块与插件自身构建产物（kernel target/web-dist/tine-seen.exe）留在 `modules/`，构建引用随迁 |
| 2026-12-16 | `3126872c8`、`5930b2ddc` | Tine 相对路径资源解析覆盖 `./`、`../`、`/root` 与 `assets/`，缺失资源错误可定位 |
| 2026-12-16 | `44b6cc7c3` | Tine 内核 RPC 保活、瞬态网络重试与 `document.flush` 超时直写，修复保存慢/超时 |
| 2026-12-16 | `4fc5d7a4d`（fork `8a3475c`） | Obsidian 嵌入模式滚动记忆不写笔记，切换软件/滚动不再产生脏标记 |
| 2026-12-16 | `ce4de6477` | 修复自绘窗口拖动时变小（原生移动助手编码修复，`SWP_NOSIZE` 保持尺寸） |
| 2026-12-16 | `eca0e7bd8` | Life HOME 新增“最近文件”区块与切回自动刷新 |
| 2026-12-16 | `6dc9c5d99` | 加宽 Git 历史弹窗外层，修复 VS Code 差异按钮被裁切 |
| 2026-12-16 | `3a8504f3b` | Git 历史每条提交行内显示“用 VSCode 打开差异” |
| 2026-12-16 | `a70fa8971` | 右键“打开方式”新增 VS Code、PyCharm |
| 2026-12-16 | `6bb5ce5be` | Git 历史和 Save Control 差异支持 VS Code 并排比较 |
| 2026-12-16 | `5723c0e5b` | 缩小面包屑悬浮层字体/图标，并增强 Windows Git 路径检测 |
| 2026-12-16 | `5a632e7b2` | 统一状态栏提示方向为向上弹出 |
| 2026-12-16 | `b38f1048b`、`2ca6f9163` | Tine/原生面包屑长标题省略号、横向滚动和吸顶修复 |
| 2026-12-16 | `603caddcf` | `.tinelink` 专属图标，打开方式新增 Obsidian Monaco |
| 2026-12-16 | `27c984bf6`、`78e814fd6`、`263708841` | 外部存储根和运行时状态按 Vault 隔离 |
| 2026-12-16 | `9c37b4c63` | 清理不可达手动 LAN 对端并静默重复连接错误 |
| 2026-12-16 | `aa213055c` | PDF++ 更新检查 403 错误静默降级 |
| 2026-12-16 | `b5ed3f937`、`61671ff64`、`262c6ea81` | Tine 标签切换白屏、异步抢占、原生标签图标跳变和链接后退历史修复 |
| 2026-12-15 | `d8f1b9977` | Tine 保存对接 Save Control，支持手动保存保持与内存/性能优化 |
| 2026-12-15 | `f06a760a6`、`1feaa1109` | LAN Sync 面板改标签页，完善实时同步、加密传输、冲突和日志 |
| 2026-12-15 | `955306af3` | 新增语音朗读模块，合并 Edge/系统语音与 AI 摘要 |
| 2026-12-14 | `184daf4c9` | LAN Sync 删除改为移入插件回收站 |
| 2026-12-14 | `fe765b25c`、`3bc111d5e`、`4092b52a6` | 未同步文件解决页签、双方副本保留和统一解决策略 |
| 2026-12-14 | `46fba6f46`、`99e8373a8` | `.tinelink` 跨块定位、高亮和 Tine 全局热键 |
| 2026-12-13 | `9481807b2`、`c330684a8`、`3e3d8c0ea` | 移动端大文本/二进制分块传输、流式接收和哈希缓存 |
| 2026-12-13 | `7498e73a2`、`8ab5649a9` | LAN Sync 暂停/恢复、详细事件和同步时保持屏幕唤醒 |
| 2026-12-13 | `8139ce85c` | LAN Sync 文本差异支持 Git 风格比较并可在 VS Code 打开 |
| 2026-12-13 | `136b7a2a0`、`7867f7e0f` | 惰性索引队列、索引管理面板、运行状态栏和运行面板 |
| 2026-12-13 | `2811cc4d2` | Better Manager 模块和多配置方案切换 |
| 2026-12-12 | `ddbbd42cd`、`50d23837b`、`009fc8d52` | Save Control 文件/文件夹/全部历史、批量删除和全局历史入口 |
| 2026-12-12 | `cc822daa4`、`aa807b409` | 局域网发送文件/文件夹、同步外部文件夹和同步历史 |
| 2026-12-10 | `f54d9e326`、`5c960b5`（Tine fork `2d32a88`） | Tine 页面属性 Obsidian YAML 读写：`pagePropertiesFormat` 设置三处同步；Rust 侧 YAML 头 ⇄ `key::` 前导转换、内核按文件语法读写、新建页属性丢失修复 |
| 2026-12-06 | `5051b40ca`、`556ec6d0f`、`23c42ed39` | 原生编辑器：按 `collapsed::` 懒折叠大纲；大纲代码块紧凑渲染并按层级缩进 |
| 2026-12-06 | `b56b7a988`、`173dc0aff`、`e9e9d654d`、`099d518dc`、`01e1d6114`、`22662b7b2`、`082b76661` | 维护中心「重复」：大小粗筛 + SHA-256、范围/文件夹/黑白名单筛选、按文件夹折叠、硬链接和性能/滚动优化 |
| 2026-12-06 | `36f71273a`、`5459200ae`、`9e06482ce`、`2b80d45b7` | 收编 Style Settings / Editing Toolbar / Blue Topaz（含可选 snippets）；Ribbon 跟随鼠标滚动开关；修复更新集合和 vault-log 设置访问异常 |
| 2026-12-06 | `d69b575cf`、`5c308295b`、`c142aa791` | AutoHideChrome 顶部栏自动收起共享范式、Abstract Folder 空 aliases 回退、file-props 与 md-editor 生命周期解耦 |
| 2026-12-05 | `c562afdc4`、`6e8b38086`、`946962c34`、`a23f25740` | MyST 渲染并入原生编辑器；社区插件市场详情页「✓ 已合并」标记、样式与描述重复修复 |
| 2026-12-05 | `1800cff92`、`52e5cd46c`、`a0c102b35`、`2f8bad95d` | HOME 日历明细点击完成/撤销任务和计划；word2md 转换服务及文档型 Markdown 输出位置修正 |
| 2026-12-04 | `1efcf2160`、`45f9d352f` | Life：习惯系统升级、日面板补齐、任务收件箱/日历议程/时间面板合并 |
| 2026-12-04 | `c24431e66`、`426a503e9`、`b730b2486`、`397156162` | 运维模块（诊断/库巡检/版本冲突/库记录）、移除会议记录、待处理中心、维护中心/回收站/安全模式、数据片治理；库记录拆分为 `vault-log` |
| 2026-12-04 | `2cf3be6f0`、`f7dda787a`、`dda78e2bd` | 点击侧栏图标不自动滚动；Live Preview 围栏代码块折叠；引述块代码块/表格/标题渲染 |
| 2026-12-04 | `0d2c7b989`、`eac893f6b`、`48ddf3b95`、`d517b7202`、`d9494c39d` | HOME 今日概览纳入重复任务；关闭文件清除虚拟树高亮；今日红点与提醒时长；任务提醒双通道；Obsidian 消息中心 |
| 2026-12-03 | `ff17902c0`、`09e3e232e`、`33aa5682e`、`e5cc75c84` | 模块移出 onload 关键路径；启动鬼图标修复；视图类型 `logseq-* → my-* → 去前缀` |
| 2026-12-03 | `b71287b82`、`59d77c7a9`、`cd8956d72`、`b822b25ab`、`af14e2ffb`、`582f3ad26`、`322d7509f`、`fe3fc127a` | 收编 fold-anywhere / excalidraw；菜单滚动提升为宿主设置；移动端 git-save 含 Life/Momentum；忽略 Office 锁文件；Ribbon Organizer 误报修复；社区市场卡顿修复 |
| 2026-12-03 | `6b916666f`、`d65eda945`、`1f30bd839` | 收编 CSS Editor 1.15.0；片段编辑改宿主 Monaco 并修正 deferred 叶子可编辑状态；设置页 CSS 片段右键编辑 |
| 2026-12-02 | `6c07e1fa1`、`8fa75ba2e`、`08cad9576` | 虚拟树合并挂载：两个物理文件夹虚拟合并（后续支持本地/百度网盘与远程 Git 来源） |
| 2026-12-02 | `5080a277c`、`49ed05ea2`、`b39dec19b` | split_out.py 拆分目录脚本；Shell Commands 扩展名过滤与 cmd 中文 GBK 解码；收编 Templater 2.27.0 |
| 2026-12-02 | `b28bb5852`、`f5b4ccd80`、`ea8013b5f` | 收编 Sync Engine 3.4.3（多后端，含 OAuth 凭据的 GDrive 模块移出公开仓库）；spaced-repetition 设置子页修复；合并附件管理器（Attachment Manager）并接入 Commander / Office Suite / OnlyOffice |
| 2026-12-01 | `9bac98315`、`552404548`、`ad5da92f6`、`df6e9456b`、`4978a26e6` | 自绘标题栏：最大化拖动还原、右键按住空白区拖窗、原生 PowerShell 窗口操作（撤销标签标题拖窗）；虚拟树新建文件聚焦；收编 drawio-editor |
| 2026-12-01 | `06eb18cf6`、`1394a8bcb`、`6080937c0`、`94aaceee0`、`a12069cd4`、`c57165f5a`、`41d299a31` | 收编 current-view / FleurDict；新标签页完善与 HOME/未引用面板全宽、图标复用、网页搜索及纯图标按钮 |
| 2026-12-01 | `bdce8cff8`、`29d69406b`、`abe5cc087`、`c056b2a7d` | 模块设置页每次进入重建；按文件夹存放附件规则、优先级（文件夹规则最高）与相对附件链接 |
| 2026-11-30 | `983b14d0b`、`5b13c9021`、`8352534c5` | 代码块运行输出：matplotlib 图转 PNG 哨兵输出；输出图片点击缩放与自动/最大高度设置；按笔记同级 `<笔记>.md.run-output.json` 持久化（重启自动恢复） |
| 2026-11-30 | `24389c336`、`0d74c38d3`、`63a706743` | 自绘标题栏：拖窗固定尺寸偏差 `sizeBias` + 每帧最新鼠标坐标 + 末尾补帧；空白区双击最大化/还原（后续被 12-01 原生 PowerShell 窗口方案取代） |
| 2026-11-30 | `09d0f1e6`、`a9e003d3` | 原生视图查找条不再遮挡吸顶面包屑；EasySync「库外同步根」设置页改为纵向全宽布局，消除左侧/下方大片空白 |
| 2026-11-30 | `59f465087`、`3e32b7c0a`、`8af91dc7e`、`6f302ce21` | 收编 find-unlinked-files v1.11.0：未引用文件标签页面板、库内重叠挂载接入、库外扫描与整树链接索引 |
| 2026-11-30 | `5624b4f0`、`c4082cba`、`537ca072`、`2844a7de` | 自定义文件视图改继承 `FileView` 并同步 `file`/`file-open`；重叠 external mount 的 abs 反查库内 TFile，图片/视频/Office/代码/Notebook 打开后反链/出链指向当前文件 |
| 2026-11-30 | `f9e567b3`、`e2041e9c` | 库记录时间改本地 `HH:mm`；主快照缺失回退今日基线不重置；`refreshHomeViews` 占位视图守卫与单测 |
| 2026-11-30 | `46098172`、`417528b4`、`ba3fc254` | 块索引补齐 Markdown 图片/引用式/HTML/含空格路径与 `.canvas` 节点解析；daemon 异步反链 + metadataCache 文件级合并 |
| 2026-11-29 | `58b49406b`、`c51766b09`、`f6a8c3825`、`2ecefe6ca`、`478bf1c86` | Life 任务面板七件套（重复/提醒/看板/列表/子任务/备注/标签分组筛选）；重复任务日历周期展开与无 due 锚点、提醒键、长历史快进 |
| 2026-11-29 | `f986e397`、`e4926310` | 修复时钟模拟表盘刻度偏转与指针轴心；库记录面板去掉无关计时运行态摘要「⏱ (未运行)」 |
| 2026-11-29 | `3c90a61b9`、`1932be3ac`、`8352534c5` | LMath v2.0.1 并入模块（require 桥、样式合并、源码+main.js 纳入宿主 git）；公式/图像改上下布局并去掉启动提示 |
| 2026-11-29 | `86841145` | 范围白名单例外同时越过大小闸门：本地 `isLargeFile` 与远端下载 `gatedDownload` 均认 `pathScopeExceptions`；虚拟树右键菜单不再写 `largeFileExceptions` |
| 2026-11-29 | `08a76c2c` | 新增设备本地范围白名单例外 `sync-path-scope-exceptions`：扫描器命中即放行（越排除文件夹/黑名单/白名单），目录保守放行；菜单只补该列表，不再删改既有排除条目 |
| 2026-11-29 | `b498a6d9` | 虚拟树文件/文件夹右键新增「同步到 OneDrive」/「已同步 OneDrive」入口（初版曾删除命中排除文件夹/黑名单并写大文件例外，已被 `08a76c2c`/`86841145` 取代，历史边界保留） |
| 2026-11-29 | `d0820422` | EasySync 大文件例外：设备本地路径/正则模式列表，本地上传与云端下载双侧大小闸门同时识别，设置页「同步范围」新增「大文件例外」行 |
| 2026-11-27 | `9b226dff`、`fe3ffa02`、`a3c69983` | 虚拟树回收站：自定义位置对库内删除生效并收编进插件回收站、镜像命名（不经 Obsidian `.trash` 扁平命名）、索引与镜像直接铺在位置根下（不建 `.vt`）并自动迁移旧布局 |
| 2026-11-27 | `f179f595`、`bce891ae` | 虚拟树右键菜单：不随光标自动滚动、滚轮可滚、隐藏滚动条（2026-12-03 `b822b25ab` 提升为宿主「菜单跟随鼠标滚动」，默认关闭即此行为） |
| 2026-11-24 | `363a1b4e`、`bccaabec`、`a2a231e8` | Omnisearch 图片 AI 索引 sidecar 改为同目录 `{名}_{扩展名}_index.json`；搜索命中索引内容时展示/打开图片；统一索引桥按 `md-editor` 取 daemon（旧 `logseq` 回退） |
| 2026-11-24 | `245a015d` | HOME 大日历支持点日期切换、月导航与按日新增/修改文件列表，并提供「显示新增/修改文件」开关 |
| 2026-11-24 | `a2dd9247` | 音频录制 What's new 更新说明弹窗默认关闭，保留「Show what's new」手动命令与版本记账 |
| 2026-11-24 | `33a1d756`、`bfb5a6ca`、`74ce7e25` | 统一 pnpm 工程基线：移除根 `package-lock.json` 与空 `.npmrc`，README/部署提示改 pnpm；发布 v0.2.19（构建、双库部署、tag 推送） |
| 2026-11-23 | `9bcf4f25` | parent 属性挂载改为两处显示：`vaultScanLayer` 不再把带 `parent:` 的笔记从真实目录摘出，原位保留 + 父笔记名下虚拟子行照常；`mountPanel.findNodes` 把子层挂到所有同名行（链式 parent 防空白），定位删去 `revealParentMounted` 改走普通 ancestors；单测 12/12 + 326/326、typecheck/build 绿，主库/测试库部署 |
| 2026-11-23 | `b2179681` | 宿主全局代理（`MyObsidianSettings.proxy`）与 `hostServices.getProxy()` 注入；插件社区克隆以每仓库 `-c http.proxy/-c https.proxy` 走代理，不改全局 git 配置 |
| 2026-11-23 | `a7070e0e` | plugin-market → plugin-community「插件社区」模块：GitHub 链接旁一键克隆与模板复制、详情信息区可选中、评价数据片随迁；修复 store `reviews` 浅拷贝跨实例共享 |
| 2026-11-23 | `4da50a5f` | 设置页文字可选中复制（`.myobsidian-settings-page`），按钮保持不可选 |
| 2026-11-23 | `44d5eb6e`、`fcc592d2`、`c43a92ff` | yarn PnP → pnpm 迁移；node:sqlite ambient 声明修复 5 处 TS2307 并更正 shim 注释；`pnpm build` 全量链复核通过（tsc + esbuild） |
| 2026-11-23 | `83e8406b`（`v0.2.11`） | 发布 v0.2.11：manifest 0.2.10→0.2.11，主库增量部署 main.js/manifest.json/styles.css（sha256 一致），push origin main + tag |
| 2026-11-23 | `d5a946b5`（`v0.2.11-mobile`） | 首个移动端专用包：`mobile/manifest.json`（isDesktopOnly:false，0.2.11-mobile）+ `bootModule` 跳过 desktopOnly 模块；GitHub prerelease 上传三件套，测试库 E2E 6/6 |
| 2026-11-23 | `1ef90a9b` | sync-embeds 并入后的嵌入可用性修复（围栏内嵌入语法保留、源笔记走原生 Markdown 视图、独立版回落 `openFile`）；启动期延迟视图超时不阻塞、占位叶跳过 Obsidian 延迟视图；srcdoc 相关防御性改动按用户要求回滚（标签 `backup/srcdoc-cleanup-20261123`） |
| 2026-11-22 | `a3fb2c30`、`d561c01d` | sync-embeds 收入 `modules/sync-embeds`：补 `type: commonjs` 修复加载失败；`activeLeaf` 补丁兼容 data 描述符 |
| 2026-11-22 | `a012581ae`、`6387063c0`、`d90d87587` | EasySync：侧栏云图标点击回执、V2 审阅弹框去重修复、迁移审阅改用 v3 加入（v2 scope 过期不再死循环） |
| 2026-10-29 | `393edc601` | 代码编辑器右缘空白带定案修复：外部代码视图 `.view-content` 内边距归零（根因 = Obsidian 12px padding，CDP 活体测量定位）、概览标尺三连关（`overviewRulerLanes:0` 等）、`monaco.css` 滑块圆角细条半透明；ExternalCodeView 头部「切换为混合模式」按钮移除（混合默认仍可设置，state.hybrid 持久化不变） |
| 2026-10-28 | `69d847ccb` | 面包屑下一级入口与分隔箭头合并为单个 `›`（兼任分隔与下一级入口，去掉独立 `▸`）；新增悬浮弹出延时设置 `hoverDelayMs`（默认 160ms，0 = 立即） |
| 2026-10-21 | `fec48e274`、`2bee2ba4`、`5a3025665` | 收编 advanced-rename-and-delete-handler v2.3.0 打通 Custom Attachment Location 依赖门禁；ModuleDescriptor manifest 覆盖机制；上游 git 历史嫁接（219 提交血统保留） |
| 2026-10-21 | `fdd31b05` | Yarn 4 Plug'n'Play 工程迁移：PnP 严格解析、unplug 清单、cm-bundle 类型面、依赖统一版本上提根（2026-11-24 起被 pnpm 基线取代，见 REQ-BUILD-01/02） |
| 2026-10-18 | `d0143533` | 混合代码编辑器注释区六项改造：类思源注释区、大纲圆点默认隐藏（悬停淡入）、背景对齐 Monaco、`#` 注释标记不渲染成标题（livePreviewConfig Facet）、动态行号 fileLineOf/noteFileLine、编辑时加/删注释标记自动重切分（Monaco 行⇄注释区双向搬迁）；顺手修 FragmentHost Escape 退出后块内容永久空白（未变更分支补 refreshBlockContent） |
| 2026-10-18 | `e9340622` | 库内外代码文件入口合流：挂载代码文件默认入口 openInCodeDocView 改走 ExternalCodeView 新混合引擎（与库内一致），CodeDocView 退役为仅旧布局恢复；右键「纯代码编辑器」经 state.hybrid:false 覆盖并随 state 持久化 |
| 2026-10-11 | `9fb9d5ad6` | 虚拟文档树四条改造：逐层懒加载 + 视口渲染、`scanExternal` 默认不截断、`mountFilterEnabled` 与 `sqliteIndexEnabled` 默认 false（913 单测全绿） |
| 2026-10-11 | `e8575fc9d`、`279b31033` | 挂载树一律走视口渲染、移除 500 行分流与内层 420px 滚动盒；过滤关闭时隐藏过滤痕迹与文件行类型标注 |
| 2026-10-11 | `5466ef11e` | 修 `tests/e2e/iter2.spec.ts` 末尾多余 `});`，恢复 E2E 套件加载（10 项失败经基线对比确认为预先存在） |
| 2026-10-11 | `382431974` | 旧仓 `CHANGELOG.md` `[Unreleased]` 补记四条改造与挂载面板打磨（旧仓与 CHANGELOG 已退役，以本需求文档为准） |

---

## 17. 2026-11-30 – 2026-12-06 会话需求增补

> 本章依据本会话 2026-11-30 至 2026-12-06 的历史对话（用户请求、助手实现结论与验证记录）整理，覆盖该阶段新增或修复、并经类型检查、单测和隐藏/测试实例验证的需求。用户明确“撤销/回退/关闭/暂停”的内容不作为需求（在对应条目的“边界”中说明）。每条末尾列出代表性提交。

### REQ-UNLINK-01 未引用文件面板（find-unlinked-files）

**需求**

- 虚拟文档树中，库内文件夹、库根、库内挂载头/挂载内子文件夹、库外挂载头、真正的库外文件夹，右键菜单均提供「查找未引用文件（面板）」；remote/云盘等无本地可读路径的挂载不提供入口；形态为库外但磁盘路径在库根内的重叠挂载，按库内相对路径折回库内判定。
- 面板在主区新标签页打开，标题 `未引用 · 文件夹名`，头部显示文件夹路径、文件数与总大小。点击文件名就地展开预览：Markdown/文本/代码显示原文，图片显示缩略图，音频/视频可播放；PDF、Office 等提供「在 Obsidian 中打开」。
- 每行复选框支持多选；工具栏「全选」三态（部分选中显示半选）；「删除选中（N）」经确认弹窗后调用 `fileManager.trashFile`（遵循回收站/永久删除设置），删完自动重扫；大目录按 200 条/批渲染。
- 库内引用判定：`resolvedLinks` + `frontmatterLinks` + Canvas 自解析（file 节点与文本节点内 wiki/Markdown 链接，按 path+mtime 缓存）；忽略规则沿用 find-unlinked-files 模块设置，`.css` 仍按上游口径排除。
- 库外引用判定：维护整棵虚拟文档树的文本链接索引（`md/markdown/mdx/txt/org/canvas`），解析 wiki、Markdown、Canvas file 节点与 org 双括号链接，按「源目录 → 范围根 → basename」解析成绝对路径；索引落盘 `unreferenced-external-links.json`，按 mtime 增量更新，8000 源 / 64MB 预算，超出在状态栏提示「索引已截断」。
- 设置项「库外『查找未引用文件』范围」：当前文件夹 / 父文件夹 / 祖父文件夹（不越过挂载根）/ 整个虚拟文档树（默认）。范围只决定去哪里找引用来源；候选始终是被点文件夹内的文件（含图片/音视频）。
- 库外条目支持展开文本预览、用系统程序打开、复选框多选、三态全选、确认删除；删除按虚拟树「删除方式」走插件回收站或系统回收站，系统回收站不可用时自动回落插件回收站。

**代表性提交**：`59f465087`、`3e32b7c0a`、`8af91dc7e`、`6f302ce21`。

### REQ-ATTACH-01 按文件夹指定附件位置（Custom Attachment Location）

**需求**

- 修复模块设置页「打开一次→返回→再打开点不开」：每次进入模块设置页重新构建二级页，挂载时清空模块 tab 旧 DOM 并重置框架 `renderedItems`，连续 6 轮进出均正常。
- 新增二级页「按文件夹存放附件」：每条规则包含「文件夹」（相对库根，如 `Projects`、`Projects/2026`）与「附件位置模板」（支持原有 token，如 `./assets/{{noteFileName}}`）。规则对文件夹及其所有子文件夹生效；多条匹配时文件夹路径最长者优先；不区分大小写，`\` 和 `/` 视为同一路径；编辑时文件夹留空的规则暂不生效。
- 优先级从高到低：**按文件夹规则 → Collect attachments 专用目录（`collectedAttachmentFolderPath`）→ 全局 `attachmentFolderPath` / Obsidian 自带附件目录**；`Collect attachments` 系列命令同样优先走文件夹规则；专用目录留空时正常走规则。
- 支持按文件夹使用相对附件链接，并提供对应的转换命令。

**代表性提交**：`bdce8cff8`、`29d69406b`、`abe5cc087`、`c056b2a7d`。

### REQ-ATTACH-02 附件管理器（Attachment Manager）

**需求**

- 将 `attachments-library`、`obsidian-binary-file-manager-plugin`、`obsidian-image-context` 三个附件相关插件合并为宿主模块 `attachment-manager`（Attachment Manager）。
- 设置页「元数据笔记放哪里」支持两种模式：
  - **原文件旁边**：`Attachments/Papers/foo.pdf` → `Attachments/Papers/foo.pdf.md`；
  - **专门文件夹**：`Attachments/Papers/foo.pdf` → `Attachments Library/Papers/foo.pdf.md`（镜像原文件子目录）。
- 默认：监控目录 `Attachments`（留空则全库）、专门文件夹 `Attachments Library`、镜像原文件子目录开启、笔记文件名格式 `{{FULLNAME}}`（完整原文件名 + `.md`，即 `foo.pdf.md`）、自动创建/自动删除/修改原文件时更新日期开启；支持 `{{NAME}}`、`{{CDATE:YYYY-MM-DD}}-{{NAME}}` 等格式。
- 合并功能：自动建/删/重命名侧车笔记、PDF 元数据（标题/作者/关键词）、图片 EXIF、回填、未链接二进制扫描、图片/PDF 导入（标签/来源/描述/位置临时选择）、可选 Bases 索引；三条旧插件的自动建笔记逻辑统一到 `SidecarManager`，不重复创建。
- 冷启动 Obsidian 会给已有文件补发 `create` 事件：跳过启动时已存在的附件，避免首次启用全库生成；已有附件用「回填附件元数据笔记」命令处理。

**已知边界**：三个旧插件的 `data.json` 未自动映射到新模块，升级后需在 Attachment Manager 设置页确认一次位置与开关。

**代表性提交**：`ea8013b5f`。

### REQ-WINDOW-01 自绘标题栏与原生窗口操作

**需求**

- 主窗口顶栏空白区支持右键按住移动拖窗：原地右键仍弹自绘窗口菜单，拖动超过 4px 才进入拖窗，拖完不补弹菜单（右键菜单抑制使用 500ms 时间窗，不永久吞下一次右键）。
- 最大化时按住空白区移动超过 4px 先还原为最大化前尺寸，再继续跟手拖动；单击不误还原，双击仍可最大化/还原；缓存最大化前窗口尺寸避免越拖越小。
- 拖动逻辑改为事件驱动同步执行 + 时间戳节流（rAF 仅同帧合并兜底），窗口隐藏时也跟手；还原时纵向坐标按 Windows 行为让标题栏留在鼠标下（`y = 鼠标 y − 鼠标在可见顶栏内的偏移`，钳制 ≥0），不再用最大化前的 `normal.y`。
- Windows 下由隐藏的 PowerShell 助手进程（不闪窗）执行原生窗口操作，绕开 Windows 鼠标捕获把 Electron `unmaximize/setBounds` 排到 `mouseup` 之后的问题：
  - 拖动/菜单「移动」：`SetWindowPos + SWP_NOSIZE`，只移动不改尺寸；
  - 菜单「大小」：原生 `SetWindowPos` 调整尺寸；
  - 双击最大化/还原：`ShowWindow(SW_MAXIMIZE / SW_RESTORE)`；
  - 菜单「最小化」：`ShowWindow(SW_MINIMIZE)`；
  - 菜单「关闭」：`PostMessage(WM_CLOSE)`。
- 原生操作只对主窗口 `id=1` 生效；设置页、新窗口等弹窗完全不接管。原生系统菜单弹窗仍只在主窗口顶栏空白区关闭，自绘菜单保留；拖动全程窗口宽高不得漂移，松手后不再用 Electron `setBounds` 补尺寸；双击第一下零位移不启动原生拖动。
- 修复按住标题栏稍微拖动窗口就变小：原生移动助手脚本改为纯 ASCII 并写 UTF-8 BOM，避免 Windows PowerShell 5.1 按 ANSI 读取无 BOM 中文注释吞掉 `$flags` 行、导致 `SetWindowPos` 收到 flags=0 按传入宽高改尺寸；所有移动分支始终带 `SWP_NOSIZE`，拖动过程与松手后窗口宽高不变。
- 标签标题不接管拖窗：保持 Obsidian 原生点击切标签、拖动排序行为，设置页「最大化时按住标签标题也可拖」的说明一并回退。

**边界（用户明确撤销，不作为需求）**：整条顶栏高度内任意空白兜底拖窗（`7e8a9adc3`）、最大化时标签标题也可拖动窗口（`abdc498a4`，已由 `552404548` 撤销）。

**代表性提交**：`9bac98315`、`ad5da92f6`、`df6e9456b`、`ce4de6477`。

### REQ-VTREE-04 虚拟文档树：新建聚焦、添加附加文件、合并挂载

**需求**

- 新建文件/新建笔记后切换到新建文件的标签并聚焦：覆盖库内挂载「新建文件」、库外挂载「新建文件」、远程挂载「新建文件」、挂载完成后的「新建笔记」、虚拟文件管理器顶部「新建笔记」；`New drawio diagram` 创建 `.drawio` / `.drawio.svg` / `.drawio.png` 后同样切到文件标签（`Create and insert diagram` 保持不抢当前笔记焦点）。
- 文件右键「添加附加文件」：目录不显示，远端挂载不显示（无稳定本地目录）；在源文件同目录创建空 Markdown，命名规则为把源文件名的所有 `.` 换成 `_` 再追加 `_附加.md`（`报告.pdf` → `报告_pdf_附加.md`，已存在依次 `_附加_1.md`、`_附加_2.md`）；创建后自动刷新目录并打开新文件。
- 合并挂载（`merged`）：两个物理文件夹不复制不移动，虚拟树按相对路径叠成一个挂载项。
  - 配置保存 `sources: [来源1, 来源2]`，`path` 仍指向第一来源，兼容旧挂载逻辑；底层数据模型支持 2 个以上来源。
  - 同名目录递归合并；同名文件按来源顺序保留第一个；文件与目录同名时目录优先，被遮盖的条目显示「同名」并可在 tooltip 查看实际路径；根行显示「合并 2 源」，合并目录显示「合并 2」。
  - 节点保留真实 `abs`：第二来源文件可直接打开、重命名、删除、新建；最近打开、目录搜索、定位当前文件、新标签页索引与收藏、全局库外搜索遍历全部来源。
  - 入口：右键「合并挂载两个文件夹…」、挂载列表底部「合并挂载」、挂载头「编辑这个挂载…」进入合并弹窗；弹窗校验空路径、目录不存在、两个来源相同、父子目录互相包含、非法正则；固定两个来源输入框。
  - 合并挂载头不提供仅作用于第一来源的 Git / 同步 / 原生文件菜单入口（改为禁用提示）；根层新建落在第一来源。
- 合并挂载后续扩展支持本地文件夹与百度网盘来源、远程 Git 来源。

**代表性提交**：`6c07e1fa1`、`8fa75ba2e`、`08cad9576`、`df6e9456b`、`4978a26e6`。

### REQ-VTREE-05 当前文档高亮、锁文件忽略与菜单滚动

**需求**

- 设置「始终高亮当前文档」（Virtual Tree 齿轮 →「显示文件修改时间标注」下方，默认开启）：当前文档所在行、文件挂载头保持 `is-current` 高亮，切换文档时跟随；关闭后只保留点击选中与「定位当前文件」的短暂高亮；只切换行类不重绘整棵树，不重置滚动与展开状态；同一文件多个挂载副本时优先高亮已展开/已加载的一份；所在文件夹未展开/未进入虚拟滚动视口时，展开或滚动到它时补上高亮。
- 修复关闭文件后高亮残留：监听 `layout-change` 做 80ms 去抖刷新；`lastFileLeaf()` 只在活动叶子位于侧栏时作为回退，主区切到 HOME 或新标签页后清除高亮；聚焦侧栏时高亮保留。
- Office 临时锁文件忽略：Virtual Tree 设置「隐藏/例外名单 → 忽略 Office 临时锁文件」与 HOME「库记录 → 忽略 Office 临时锁文件」默认开启；`~$...docx`、`.~lock...#` 在新增/修改徽标计算、创建/删除/重命名刷新、库记录扫描与旧快照中均被忽略。
- 「菜单跟随鼠标滚动」提升为宿主全局设置（`设置 → My Obsidian → 全局 → 菜单跟随鼠标滚动`），旧 `modules['virtual-tree'].data.menuFollowMouseScroll=true` 自动迁移到宿主设置并删除旧键；长右键菜单跟随；Ribbon 图标列表跟随由独立开关「Ribbon 图标跟随鼠标滚动」控制（2026-12-06 恢复独立开关），两者互不影响。开关默认关闭时即第 21 章 REQ-VTREE-05（补充）的「不追光标 + 滚轮 + 无滚动条」形态。

**代表性提交**：`39715616`、`eac893f6b`、`582f3ad26`、`b822b25ab`。

### REQ-NEWTAB-01 新标签页与 HOME 全宽布局

**需求**

- 参考 `E:\HOME\Code\siyuan\siyuan-virtual-tree` 的 `start-tab.ts` 完善新标签页：
  - 顶部增加「新建笔记」「刷新索引」按钮；固定按钮在无 `activeFile` 时回退到最近打开的文件。
  - 搜索索引补入固定、收藏、最近打开条目，精确文件名优先；建议尾部增加「在 Obsidian 中搜索」「新建笔记」「网页搜索」，无匹配时不再出现空白下拉。
  - 新增「条目排序」设置：时间倒序 / 名称 / 类型；最近打开最多显示 20 条；分区顺序未写出的项自动补到末尾。
  - 右键菜单：在新标签页打开、右侧分栏、复制路径、文件列表定位、固定/收藏切换、从最近打开中移除。
  - 固定区为竖向卡片；搜索建议为单行名称 + 右侧路径；空状态文案按分区完整铺开；网页搜索 URL 可在设置中修改，留空即关闭该入口；思源专属块内容搜索用 Obsidian 原生全文搜索替代。
- 文件/文件夹图标与虚拟文档树一致：使用 `iconForEntry`（优先 Material/扩展图标主题，无主题时回退 `📄 / 📁`），覆盖列表、搜索建议和固定卡片。
- 顶部「网页搜索」按钮直接使用搜索框关键词，支持 `Ctrl+Enter`；默认模板 Bing。「新建笔记」「网页搜索」按钮去掉文字只保留图标，宽度统一 34px，保留悬浮提示和无障碍标签。
- HOME 与「未引用文件」面板改为真正全宽：去掉 `.view-content` / `.hearth-scroll` 左右留白，用 `max-width: none !important` 覆盖内联 `1600px` 上限，`.fur-panel` 100% 宽并去掉左右外边距；主库 HOME 实际是 Life 的 `life-home` 视图，同样改为 `width: 100%; max-width: none`，并保留左右 16px 内边距（普通宽度与 2200px 宽窗口均无横向溢出）。

**代表性提交**：`6080937c0`、`94aaceee0`、`a12069cd4`、`c57165f5a`、`41d299a31`。

### REQ-UI-05 侧栏图标滚动与点击稳定

**需求**

- 全局设置「点击侧栏图标不自动滚动」（默认开启）：点击左右侧栏顶部标签栏和 Ribbon 图标列表时冻结滚动位置，并在 scroll 事件中同步复位；滚轮滚动或拖拽超过 6px 立即解除冻结；不得出现先跳到顶部再拉回的抖动；关闭后恢复 Obsidian 原生自动滚动。
- 全局设置「Ribbon 图标跟随鼠标滚动」（默认关闭）：开启后左右 Ribbon 图标列表按光标 Y 位置自动滚动；关闭后只响应滚轮；布局变化后自动重新扫描 `.side-dock-actions` / `.side-dock-settings`；移动端不适用；与「点击侧栏图标不自动滚动」互不影响。
- 旧的 Ribbon 悬停跟随逻辑（把 `scrollTop` 算成 0 导致点击后滚到最前）已移除，上面两个开关分别负责点击保护与悬停跟随；「菜单跟随鼠标滚动」保持独立。
- 两个设置项需可被设置搜索索引搜到。

**代表性提交**：`39715616`、`2cf3be6f0`、`9e06482ce`。

### REQ-LIFE-01 Life 模块（习惯、日面板、合并入口与库记录）

**需求**

- **习惯系统**：频率支持每天 / 指定星期（如每周一三五）/ 每周 N 次（连续按周计）；每日目标 1–99（点今日逐次 +1，达标后再点清零，Shift+点击 −1）；今日状态（打卡、进行中、休息、跳过、本周达标、未开始、已归档）各有样式；统计当前连续、历史最长、近 N 天/周完成率、累计达标（跳过日与非安排日不断签、不进分母）；18 周热力图按完成比例 5 档颜色（跳过日斜纹、未开始与未来日期淡化）；里程碑（3/7/14/21/30/60/100/180/365 天；周习惯 2/4/8/12/26/52 周）弹 Notice，当日全部完成弹 🎉；管理操作含展开详情、编辑、今日跳过、归档/恢复、上移/下移、删除二次确认；顶栏分「进行中 / 已归档」；HOME 习惯卡只列今天要做的并显示 `done/total`、emoji 和 `n/target`；每日提醒按频率/跳过/归档统计，大日历不统计归档习惯；旧 `{name,start,logs}` 数据结构自动清洗兼容。
- **日面板补齐**：
  - 代办：全部/未完成筛选与计数；清空已完成、单条删除二次确认；右键重命名；输入框回车连续录入。
  - 计划：全部/今天/未来/过去筛选与计数；备注显示在第二行；「今天 +」快速添加；删除确认；分组标题显示今天/明天/昨天或「月日 · 周几」。
  - 倒数日：`ddayModel` 支持每年重复、闰年 2/29 落到 2/28、置顶排序、按下一次到期日算 D-x；显示「每年 M 月 D 日 · 下次 yyyy-mm-dd」、备注、编辑和删除确认。
  - 记账：修复支出分类横条混入收入的统计 bug；金额统一两位小数；编辑条目、支出/收入分类下拉、删除确认、「本月」跳转与笔数显示；分类横条按占比填充。
  - 时钟：世界时钟内置 14 个常用城市（北京、东京、首尔、新加坡、伦敦、巴黎、纽约、洛杉矶、悉尼等），可增删持久化；显示时分秒、日期、星期、UTC 偏移和「昨天/今天/明天」。
  - 侧栏导航：代办、今日任务、今日习惯、今日计划显示数量徽标，每分钟及切换标签时刷新。
- **合并入口（不动数据模型）**：导航从 11 项收敛为 7 项（习惯 / 任务 / 日历 / 时间 / 倒数日 / 记账 / HOME）。
  - 任务面板顶部新增「任务 / 收件箱」切换，收件箱复用原代办视图的全部能力；任务徽标合并未完成代办；HOME 的「收件箱」卡打开任务页并切到收件箱。
  - 日历顶部新增「月视图 / 议程」切换，议程内嵌原计划视图；日历徽标显示今日未完成计划。
  - 原计时面板改名「时间」，标签为倒计时 / 正计时 / 番茄钟 / 时钟（内嵌原世界时钟）。
  - 倒数日、记账保持独立；库记录从生活导航移出但 HOME 库记录列表与设置仍在；`life-todo` / `life-plans` / `life-clock` / `life-vaultlog` 旧视图类型保留注册，已有 workspace 布局不会开空白标签，但不再出现在命令和 ribbon 菜单里。
- **合并后优化**：
  - 标签切换保持状态（任务/收件箱筛选与输入草稿、议程筛选、时间四标签）。
  - 隐藏标签暂停定时器（离开时钟标签关闭子时钟视图并停 250ms ticker，切回恢复）。
  - 旧 workspace 叶子 `life-todo` / `life-plans` / `life-clock` 就地重定向到合并后目标视图和正确的 state。
  - 抽取 `EmbeddedViewHost` 统一日历议程与时间时钟的 attach/detach/close 生命周期；HOME 收件箱卡改为 `plugin.openTasksInbox()`。
  - 标签补齐 `role="tablist"/"tab"`、`aria-selected` 与左右键/Home/End 键盘操作，增加 focus-visible 样式。
  - `todos` 正式并入 `tasks`：`TaskItem.inbox`、旧数据一次性迁移、id 冲突避让、迁移前备份、幂等写入。
- **库记录独立模块 `vault-log`**：记录引擎、两个视图（`life-vaultlog` 面板、`life-vault-diff` 对比视图）、行内渲染、CM6 装点、设置页、启动逻辑、30s 调度（0 点/每日/周期/退出打点）与手动记录整体迁入；记录与设置归自己的数据片；life 降级为消费方（HOME 通过 `vaultLogApi()` 按需获取，取不到显示「(库记录模块未启用)」）；一次性迁移 `modules.life.data` 的 `vaultLogRecords / vaultLog / vaultLogLast*` 到 `modules['vault-log'].data`；快照文件路径与视图类型串保持不变。
- **HOME 今日概览与日历修复**：今日任务卡不再只判断 `t.due === today`，统一用 `taskOccursOn` 展开重复规则（排除收件箱和已完成），`openTasksDueOn(tasks, key)`；每日摘要「今日到期任务」计数同步修正；今日格红点不再 `visibility: hidden` 并加 1px 白描边；HOME 日历下方明细的任务和计划整行可点击完成/撤销（☐/☑，支持 Enter/空格），重复任务从明细日期推进下一实例。

**代表性提交**：`1efcf2160`、`45f9d352f`、`c24431e66`、`0d2c7b989`、`48ddf3b95`、`d517b7202`、`1800cff92`、`52e5cd46c`。

### REQ-EDITOR-02 原生 Markdown 编辑器增强

**需求**

- **引述块折叠**：连续引述块首行显示折叠指示器，点击整块折叠为 `…`，再次点击展开。
- **引述块表格**：`> | ... |` 用 `MarkdownRenderer` 渲染为阅读视图同款 `<blockquote><table>`；光标进入表格源码范围自动恢复 `> | ... |` 源文本，移开重新渲染；支持嵌套引述与单列表格；跳过引述内代码块里的 `> |`，不误渲染。
- **引述块标题**：`> # 标题` ~ `> ###### 标题` 渲染对应级别字号字重；支持嵌套引述（`> > ### 三级标题`）；非活动行隐藏 `#` 标记与末尾闭合 `#`，光标进入恢复并可直接编辑；代码块内 `> #`、转义 `\#`、无空格 `#标题`、七级 `#######` 不误判；修正前缀字号导致的缩进，使标题与引述正文对齐；Setext 下划线标题未覆盖。
- **引述块代码块**：`quoteCodeBlockExtension` 用 `StateField` 跨行替换围栏区域，通过 `MarkdownRenderer` 渲染成 `<blockquote><pre>`；支持反引号/波浪线、最多 3 个前导空格、`>>` 嵌套引述、引述内空行；光标进入范围恢复 `> ``` ` 源码，离开重新渲染；未闭合围栏、引述提前结束、顶层代码块不误渲染；复制/运行按钮加 `mousedown` 守卫；与引述表格共存；源码模式不生效；渲染态不显示引述代码块折叠箭头（进入源码仍可按原生方式折叠）。
- **Live Preview 代码块折叠**：`findFenceFoldRange` 支持反引号/波浪线围栏、块引用 `> ```ts`、列表内缩进围栏、最多 3 个前导空格；未闭合围栏不折叠，避免吞掉文档后续内容；通过 `editorLivePreviewField` 只在 Live Preview 生效（源码模式与 md-editor 块编辑器不显示）；折叠指示器不被语言徽标遮挡，折叠后显示 `JavaScript …` 占位符，`▶` 运行按钮仍可用，开启行号时避让。
- **collapsed:: 大纲懒折叠**（参考 `E:\HOME\Code\tine\tine` 的块级语义）：
  - 解析列表块、缩进层级、子树范围与 `collapsed:: true`，跳过 frontmatter 与围栏代码，纯函数可测。
  - 向原生 CM6 注册 `foldService`，首次打开大纲型页面且超过 400 行的文件自动提交折叠范围；嵌套折叠范围同时保留，父块展开后子块仍折叠；新增命令「按 collapsed:: 折叠当前大纲」。
  - 实测 `Tine/pages/llm.md` 折叠 66 个有子内容的 `collapsed` 块，滚动高度 `94,497 → 10,213`，只渲染 52 个可见行；阅读视图不走 CM6 折叠，不在本功能范围；`- ---` 横线是 Tine 分割块，与折叠逻辑无关。
- **大纲内代码块渲染**：
  - 紧凑样式：语言栏压为 18px 紧凑栏（保留语言/复制按钮），隐藏列表块缩进/圆点/大段空白，结束围栏行 6px + 透明背景；折叠占位符和激活行编辑行为保留。
  - 缩进：开栅栏行、代码正文、结束围栏行按所属大纲层级整体缩进（0 级 1.9rem，每级 +2.25rem，覆盖 1–6 级）；行级 `margin-left` 必须带 `!important`，因为 Obsidian `app.css` 有 `.markdown-source-view.mod-cm6 .cm-content > * { margin-left: 0 !important }`；激活行恢复原始缩进。

**代表性提交**：`dda78e2bd`、`f7dda787a`、`39715616`、`23c42ed39`、`556ec6d0f`、`5051b40ca`。

### REQ-EDITOR-03 CSS 片段、MyST 与原生嵌入

**需求**

- 设置 → 外观 → CSS 样式代码片段：右键任意片段行出现带铅笔图标的「编辑」，点击后关闭设置窗口并用宿主 Monaco 在新标签打开该 `.css` 片段；监听器绑定 `app.setting.win.document`，Menu 渲染在设置窗口内；只处理 CSS 片段页，行名归一化为 `xxx.css` 后匹配 `app.customCss.snippets`；打开视图为 `md-external-code`、`readOnly=false`。
- 收编 `css-editor` 1.15.0，修复 deferred 叶子先加载再纠正可编辑状态。
- MyST：并入 `myst-reader` 1.0.5，原生 Markdown 的阅读模式与 Live Preview 渲染 MyST，源码模式保持原文；独立版 `myst-reader` 启用时通过 `skipWhenPluginEnabled` 自动让位；35 个测试纳入根测试。
- Drawio：`md-editor` 的 `renderTree.ts` 对 `embedRegistry` 已注册的扩展名（PDF、canvas、Drawio 等）走原生嵌入渲染，不再当作 page-embed 显示 `page not found`；`.md` 页面嵌入保持原逻辑。
- `my-theme.css`（主库 CSS 片段）：窗口按钮隐藏规则收窄到 `html[data-myobsidian-titlebar] .titlebar-button-container.mod-right`，只隐藏主窗口的窗口按钮，设置弹窗/新窗口保留自己的按钮。

**代表性提交**：`6b916666f`、`d65eda945`、`1f30bd839`、`c562afdc4`、`df6e9456b`。

### REQ-MSG-02 任务提醒与 Obsidian 消息中心

**需求**

- 任务提醒：命中提醒时 Notice 显示 20 秒并带提醒时刻（原约 5 秒过短）；应用启动后 1.5 秒补查一次即可触发，不必等满 30 秒。
- 在 `设置 → My Obsidian → Life 齿轮 → 任务提醒` 新增两个开关：
  - **Obsidian 提示**：在 Obsidian 内弹出 20 秒任务提醒；
  - **系统提示**：发送 Windows 系统通知，点击可回到 Obsidian；与 Obsidian 提示互不影响，两者都开时两条都发；两个都关时不发送提醒也不标记「已提醒」，重新开启后当天仍可补提醒。
- 新增 `obsidian-messages` 模块（Obsidian 消息）：
  - 通过 `MutationObserver` 监听 `.notice`，自动记录插件提示、错误、同步状态、任务提醒等 Obsidian 消息，不要求其他插件改代码。
  - 消息中心面板按日期分组、未读圆点、全部已读、单条删除、清空；设置页提供「记录 Obsidian 消息」开关与 200 / 500 / 1000 / 2000 条保留上限。
  - 入口：左侧 Ribbon 的 `message-square` 图标，或命令「打开 Obsidian 消息」；消息仅保存在本地 `data.json`，不记录 Windows 系统通知栏里的外部通知。
- 修复两条启动报错：
  - 维护中心更新保险把 `app.plugins.updates` / `app.customCss.updates` 的空对象当数组遍历 → 同时兼容数组和以 id 为键的对象，空对象返回空列表；
  - Life 每日摘要读 `vl.settings.remindTime`，而 vault-log 设置实际在 `vl.data.settings` → 改为读取 `data.settings`，设置未加载时跳过，`markReminded` 加函数检查。

**代表性提交**：`48ddf3b95`、`d517b7202`、`d9494c39d`、`2b80d45b7`。

### REQ-OPS-01 运维能力与维护中心

**需求**

- 运维基础模块（`c24431e66`）：新增 `diagnostics` 体检、`vault-lint` 库巡检、`time-machine` 版本与冲突中心、`vault-log` 库记录、`triage` 待处理中心；`startModule` 的 `addCommand` 包装层加入集中改名表 `COMMAND_ID_REMAP`，处理 8 组命令 id 冲突（模板类命令统一加前缀，保留原名的一方原有快捷键继续有效），体检面板冲突数清零。
- 移除会议记录模块 `meeting`：个人生活插件不加工作相关功能；仅删除模块及其数据与 13 条样式，会议纪要笔记不删除。
- **待处理中心（triage）**：侧栏入口和命令；集中列出启动失败/加载慢模块、同步冲突副本、库巡检规则级问题；每条支持「处理」（跳对应面板或文件）和「忽略 7/30 天」（按模块数据片持久化）；读库巡检缓存不重复全库扫描；面板可手动「扫描库问题」。
- **启动性能守护（diagnostics）**：体检面板顶部启动瀑布图（宿主 onload + 耗时前 12 个模块，按 150ms / 3000ms 预算标红）；每条带「停用」按钮（确认后写 `enabled=false` 并立即卸载）；companion 不再算独立模块。
- **库巡检修复（vault-lint）**：新增「修复…」弹窗，空笔记、孤立附件移到 `_trash/vault-lint/<时间戳>/files/`，断链按来源目录补建目标笔记；每次写 `undo.json`，「撤销上次修复」可放回文件并删除补建笔记；时间戳毫秒级避免覆盖。
- **同步冲突合并台（time-machine）**：冲突行「合并…」按差异块逐处选「当前/副本」，实时预览最终内容，确认后写回正本，副本归档到 `_trash/time-machine/`；冲突扫描与巡检排除 `_trash/`。
- **回收站管理器 / 安全模式 / 数据片治理与设置快照**：
  - 回收站管理器按来源和时间列出 `_trash` 归档，支持预览、还原原路径、批量清理、保留 N 天后自动清理、显示占用大小；
  - 安全模式 / 启动熔断：上次启动未完成或连续失败时，下次自动跳过非核心模块并弹恢复面板（仅本次安全启动 / 禁用最近出错模块）；安全模式横幅提供「回滚最近快照 / 打开维护中心 / 退出安全模式」；
  - 数据片治理：找出 descriptor 已不存在的孤儿数据片、超大 slice、旧版遗留键；每次启动/迁移前备份 `data.json`，保留最近 N 份并一键回滚。
- **维护中心**（单一入口，内部标签页「概览 / 备份 / 空间 / 同步 / 计划 / 设备与运行」，不新增 Ribbon 图标）：
  - 更新保险：拦截社区插件安装/更新、主题安装、snippets/themes 文件写入，在动作前自动快照；插件更新只备份受影响插件目录；快照保留更新前版本，不被常规修剪删除；安全模式回滚优先选最近的更新前快照。
  - 同步/挂载体检：Git、Sync Engine、冲突副本、LiveSync/EasySync 状态；挂载路径、来源可用数、外接盘/卷离线提示；Sync Engine 超过 24 小时未成功同步标黄；每个同步工具和挂载支持重试、暂停/启用、日志。
  - 空间管家：库/附件/插件数据/快照/回收站/缓存分类统计；大文件、重复附件哈希、零字节、孤立附件；清理前列表预览，执行时进系统回收站。
  - 定期保养：每周/每月、闲置 2 分钟后执行；七项任务可单独开关；新增「恢复演练（每 25 天）」；失败写入报告并进入待处理中心「定期保养失败」。
  - 设备配置对齐：导出配置包；读取另一设备配置包并显示插件版本/启用状态/核心配置/主题 snippets 差异；支持「以本机为准」「按配置包对齐」；应用前自动快照，不把本机未安装的插件写进启用表；虚拟树路径迁移支持 Windows 大小写不敏感。
  - 运行看门狗：长任务、未捕获错误与重复次数、JS 堆峰值/增长、启动耗时、慢模块；只提示并建议禁用，不自动禁用。
  - 边界：Obsidian 本体更新器没有稳定前置钩子，插件/主题/片段为真正“更新前”快照，本体版本变化由启动 8 秒后的基线兜底；所有会改笔记的操作必须先 diff 预览并自动留快照；不自动修改同步文件，冲突由人工确认。

**代表性提交**：`c24431e66`、`426a503e9`、`b730b2486`、`39715616`。

### REQ-MAINT-01 重复文件发现、硬链接与性能

**需求**

- 「维护中心」新增「重复」标签页；命令「维护中心：发现重复文件」直达并扫描；总览页增加「查重复文件」快捷按钮；「空间」页重复附件区块可跳转到该页。
- 扫描：先用文件大小粗筛，再对同尺寸候选做流式 SHA-256，只找出内容完全相同的文件；范围可选「仅附件」或「全部文件」；支持体积下限/上限、限定文件夹（下拉添加标签，留空全库，父目录包含子目录）、白名单正则、黑名单正则（黑名单优先），完整路径不区分大小写；非法正则当场标红并禁止启动扫描；筛选同时作用于「同名文件」列表；`_trash/`、`.trash/` 不参与；单文件超过 2 GB 跳过；扫描显示进度、可随时取消。
- 结果：每组文件标出建议保留的一份（默认修改时间最早），可针对单个文件「保留此份」「移入回收站」；支持「每组保留最早一份」批量清理，清理后内存结果就地更新；支持「同时列出同名文件」。
- 交互：进入「重复」页默认**不自动扫描**，选好范围/体积/名单后点「开始扫描」（有结果后显示「重新扫描」）；结果按「建议保留那份所在文件夹」分组，每个文件夹为可折叠区并显示组数与可省空间；支持全部展开/收起；切换标签页后折叠状态保持；组内文件行显示各自真实目录。
- 硬链接：每组卡片右上角「硬链接」逐个把副本替换为指向保留份的硬链接；同一 inode 记「已是硬链接」跳过；跨磁盘文件自动跳过；先改名备份→建链成功→删备份，失败还原原名；扫描器识别 inode，同物理数据的多条路径只算一份、界面每组只显示代表路径；硬链接清理只从「内容重复」移除不删路径（同名文件列表保留）；确认框明确提示限制（共用数据、同磁盘、百度网盘/OneDrive 等同步盘可能重新上传成多份，主库在百度同步目录需谨慎）。
- 性能：≤ 4MB 文件走内存 `readFile` 后算 SHA-256，大文件流式读取并用 1MB 缓冲；同尺寸组 4 路并发哈希；inode 预筛 32 路并发 `stat`；进度条节流到最多 120ms 一次；不引入哈希缓存（同步盘可能保留原 mtime，过期缓存会误判）。
- 滚动性能：内容重复组和同名文件组默认只渲染前 12 行，其余收进「显示其余 N 份」，点击就地追加剩余行不整页重渲染、保持滚动位置；切走再切回保留展开状态；重新扫描清空展开状态；卡片增加 `contain: layout style`；不使用会导致滚动条跳动的 `content-visibility: auto`。

**代表性提交**：`b56b7a988`、`173dc0aff`、`e9e9d654d`、`099d518dc`、`01e1d6114`、`22662b7b2`、`082b76661`。

### REQ-SHELL-01 Shell Commands 与脚本

**需求**

- 宿主 `src/scriptMenu.ts` 的「脚本命令」子菜单：默认目录 `scripts/obsidian`；文件树右键和编辑器右键都会出现；每次右键动态扫描（新增/改名/删除下一次右键即生效）；`.js/.mjs/.cjs` 在应用内执行，`.py/.ps1/.sh/.bat/.cmd` 走代码运行器，其他文件作为普通文件打开。
- Shell Commands `file-menu` 事件新增 `extensions` 过滤：空数组不过滤，`*` 表示全部，其他按扩展名匹配（自动去点、忽略大小写）；右键菜单在创建菜单项前过滤；事件设置新增「File extensions」输入框（逗号、分号或空白分隔）；过滤只影响右键菜单显示，命令面板执行路径不受影响。
- 修复 cmd 中文输出乱码：Shell 增加 `getOutputEncoding()`，内置 `CMD.EXE` 返回 `gbk`；`ShellCommandExecutor` 对 CMD 的 stdout/stderr 用二进制流 + `TextDecoder` 按 GBK 解码（buffered 与 realtime 均覆盖）；PowerShell 5 / PowerShell Core 仍按 UTF-8；不通过命令前加 `chcp 65001` 的方式规避。
- 脚本 `scripts/extract-embedded-office.ps1`：从 `.docx/.docm` 的 ZIP 结构读取 `word/embeddings/`，按内部文件结构判断是 Word 还是 PowerPoint 并提取，重名自动加 `-1`/`-2`；不依赖 Office、不启动 Word、不改原文件；遇到旧式 OLE `oleObject*.bin` 提示并跳过。
- 主库 Shell Commands 配置命令（不属于仓库代码）：`extract-embedded-office`（`file-menu`，`extensions: ["docx","docm"]`，「提取内嵌 Word/PPT」，脚本移至 `E:\HOME\BaiduSyncdisk\scripts\obsidian\extract-embedded-office.ps1`）；`split_out.py` 右键文件夹命令（以当前文件夹为 `-s`，弹窗填写目标目录、文件名正则、目录名正则、复制/移动，优先 `D:\programs\anaconda3\python.exe`，回退 `python.exe`）。
- 脚本 `scripts/split_out.py`：按正则将源文件夹中的文件/文件夹拆到目标文件夹，保留相对结构，目标只创建命中项所需父目录；`-r` 匹配文件名、`-R` 匹配目录名（命中整目录搬走不再向下递归）；默认复制、`--move` 才移动；清理目标端空子目录（`--move` 时源端变空目录自底向上清理）；支持 `--dry-run`、`-i` 忽略大小写、`-f` 全字符串匹配、`-o` 覆盖、`-k` 保留源端空目录。

**代表性提交**：`49ed05ea2`、`5080a277c`。

### REQ-WORD2MD-01 word2md 转换服务

**需求**

- 新增 `services/word2md`：Word 转 Markdown 的 Python 项目，可复用为 Python 库（`from word2md import convert_file`）和本地 HTTP 服务（`python -m word2md serve --host 127.0.0.1 --port 8765`），支持 JSON、multipart、`application/octet-stream` 三种调用方式；`examples/obsidian-client.ts` 给出 Obsidian 插件调用示例。
- 输出结构：
  - 文档型 Markdown 放在输出根目录（`<outDir>/<文档名>.md`）；Tine 大纲 Markdown 放在 `pages/` 下（`pages/<文档名>（Tine 大纲）.md`）；两者共用同一份 `assets/<文档名>/`，图片相对链接分别为 `assets/...` 与 `../assets/...`；`manifest.json` 记录转换清单。
  - 文档型为普通文档 Markdown；Tine 页使用 `title:: 标题` + bullet 层级，正文、图片、表格、代码挂在对应标题下。
- 内容规则：
  - DOCX 解析、匿名 Word 样式识别、标题/代码/表格/列表/图片；参数列表、加粗正文等非标题内容不得误判为标题；代码块识别语言（如 `python`）。
  - OMML → LaTeX，表格中的公式与独立公式块均保留；解析异常回退字面文本，公式不能消失。
  - 嵌入的 Word/PPT 文件单独提取、递归转换并独立生成页面，嵌入内容也加入对应 Markdown。
  - PPT：内容完整，整页 PNG 图片替代，文字/表格单元格/备注写在图片下方的引述块；`--no-slides` 可在没有 PowerPoint 的机器上只提取 PPT 文字。
- 限制：旧版 `.doc` / `.ppt` 需先另存为 `.docx` / `.pptx`；PPT 整页图片依赖 Windows 上的 Microsoft PowerPoint；复杂 SmartArt、图表细节以整页图片为准。
- 9 个单元测试通过；已用上传文档验证两套 Markdown 生成。

**代表性提交**：`a0c102b35`、`2f8bad95d`。

### REQ-COMMUNITY-01 社区插件市场性能、徽标与去重

**需求**

- 修复社区插件市场页卡顿：11,122 张卡片场景下，「我的标签」区块每次 `empty()` 重建 + MutationObserver 互相触发约每 120ms 一轮循环；改为签名比对，内容不变不再重建 DOM；无标签/评价/旧徽标时跳过全量筛选扫描；空壳填充改用原始下标去掉 `indexOf` 的 O(n²)；空壳检测用 `:has` 只找第一张；只有实际填充过卡片才清理重复。
- 「✓ 已合并」标记：显示在社区插件详情页 GitHub 仓库操作行「克隆」「复制」按钮右侧（未配置克隆位置也显示）；覆盖已收编的上游插件及 `advanced-uri`、`save-control`、`attachment-manager` 等组合来源；克隆/复制保持可用。
- 徽标样式 `.lgp-pc-merged` 改为透明底 + 成功色文字与描边，并加 `white-space: nowrap`；「✓ 已合并」不再被绿色背景吞掉。
- 修复插件描述出现两次：`cleanupShellFill()` 只要卡片带 `data-lgp-mkt-filled` 标记就继续执行（先移除补丁元素组再清标记）；搜索框有内容时 `fillShellCards()` 直接跳过；去重隐藏的副本加 `lgpMktDup` 标记，`applyFilter()` 和计数都跳过。

**代表性提交**：`fe3fc127a`、`6e8b38086`、`946962c34`、`a23f25740`、`36f71273a`。

### REQ-STARTUP-01 启动速度、鬼图标与视图类型命名

**需求**

- 消除启动时 Obsidian 核心提示「插件 “obsidian-my-obsidian” 加载时间过长。禁用」：`onload` 内不启动任何模块，只做宿主登记后立即返回；45 个启用模块全部排入后台队列，在 `onload` resolve 后的下一个宏任务里按原 boot 顺序逐个启动；保留占位叶修复（等 `layoutReady + bootFinished`）、设置页 tab 收集和停用/重载保护；不改核心 Notice，不自动禁用插件。
- 修复启动鬼图标（`lucide-ghost`、裸 view type 写回 `workspace.json`）：核心在 `view-registered` 时跳过 DeferredView；模块全部启动后统一扫描延迟叶，只要类型已由本插件模块注册且状态图标仍是 `lucide-ghost`，就用原 state 重设一次实例化真视图并重算标题/图标；监听 `view-registered` 兜底（覆盖 `onLayoutReady` 才注册的复习面板等）；不改核心，不自动关闭标签。
- 视图类型规范：`logseq-*` → `my-*` → 去掉 `my-` 前缀（16 个）：
  - `md-editor`：`md-external-file`、`md-external-code`、`md-external-block`、`md-code-doc`、`md-todo-panel`、`md-tag-panel`、`md-recent-panel`、`md-flashcard-panel`、`md-content-search`、`md-backlink-panel`、`md-unlinked-mentions-panel`；
  - `virtual-tree`：`vt-image`、`vt-video`、`vt-office`、`vt-mount-panel`、`vt-git-repo-browser`（不用裸 `image`/`video`，避免与 Obsidian 核心视图类型冲突）。
  - 保留旧 `logseq-*` 工厂别名以兼容已有 workspace；内部 key/事件改为主插件全名 `obsidian-my-obsidian.nodePathCache`、`obsidian-my-obsidian:file-props-changed`；主插件名 `obsidian-my-obsidian` 与日志前缀 `[my-obsidian]` 保留。
- 启动顺序：`office-suite → onlyoffice → virtual-tree`；`commander` 排在 `ribbon-organizer` 之前；`templater` 排在 Current View 之前。

**代表性提交**：`ff17902c0`、`09e3e232e`、`33aa5682e`、`e5cc75c84`。

### REQ-HOST-05 上游插件并入模块的统一规范与清单

**需求**

- 每个上游插件收编到 `modules/<id>/`：保留上游源码、构建配置、许可证、`NOTICE.md` 与上游版本来源；运行时通过 require 桥加载预构建 `main.cjs` 或源码直连；根 `src/main.ts` 注册 descriptor（`id`、`manifest.version`、`migrateFrom`、`skipWhenPluginEnabled`、`bootBefore`、`restartOnEnable` 等）；样式通过独立 `scripts/merge-<module>-styles.mjs` 幂等并入根 `styles.css`；更新 `README.md` 模块表与许可表。
- 独立版与内置版冲突保护：独立版仍启用时内置模块自动让位（`skipWhenPluginEnabled`：Templater、myst-reader、fold-anywhere）；主库迁移完独立版 `data.json` 后，独立版目录移入 `.obsidian/plugins-disabled/`（如 current-view），避免双重启用；Sync Engine 与独立 `sync-engine` 不得同时启用。
- 本会话并入的模块与关键适配：
  - `current-view` 1.6.4：源码直连；迁移独立 `data.json`；只作用于原生 `MarkdownView`（被 md-editor 接管的笔记不生效）。
  - `drawio-editor` 0.7.2：预构建 `main.cjs`；支持 ` ```drawio ` 代码块（GraphViewer 渲染 SVG）、`![[x.drawio]]` 原生嵌入、独立 `.drawio` 文件 `drawio-file-view`；离线编辑需安装约 53MB drawio webapp（`offline` 模式），也可切 `online`/自定义 URL；drawio 样式并入根 `styles.css`。
  - `fleurdict` 1.5.11：预构建 `main.cjs`，`migrateFrom: fleurdict`，生词本视图 `fleurdict-wordbook-view`、设置页被宿主接管、歌词/词典查询正常。
  - `sync-engine` 3.4.3：首版源码收编于 modules/sync-engine（去掉上游 `.git`），接入宿主统一设置与数据片；上游 Bun/tsdown 工程以 `dist/main.cjs` 通过 require 桥加载；运行时模块放 `dist/modules/`（S3、WebDAV、GDrive、Dropbox、Encryption、Smart Merge、i18n、rclone-s3-timestamp 等 10 个），`deploy.mjs` 自动部署并保留用户升级的更高版本；新增 `scripts/merge-sync-engine-styles.mjs`；`minAppVersion` 提至 1.13.0。**公开仓库不得提交含第三方 OAuth 凭据的 `modules/sync-engine/dist/modules/gdrive.js`**（推送时被 GitHub 拦截后重写本地提交，`b28bb5852`、`f5b4ccd80`）；`dist/main.cjs` 与 `dist/styles.css` 仍需保留。
  - **Sync Engine 启用状态**：S3 凭据曾填入（Endpoint `https://s3.bitiful.net/`、Region `cn-east-1`、Bucket `obsidian-alvis`，Secret 存 Obsidian 密钥环 `obsidian-alvis-s3-secret`，不写 `data.json`；键前缀隔离到 `sync-engine/` 以免误同步 LiveSync 的 `.jsonl.gz`），随后按用户要求**关闭宿主 sync-engine 开关、清空 remoteFs、不改 LiveSync**，当前不发起同步。
  - `onlyoffice` 1.0.2：桌面专属；`bootBefore` 先于 virtual-tree；`restartOnEnable`；部署 `embedded-editor.html` 与 `assets/Start.*`；本地 Docker 场景 API 地址用 `127.0.0.1:8080`（替换上游 `host.docker.internal`）；修复中文文件名乱码（base64 → `Uint8Array + TextDecoder('utf-8')` 后再 `JSON.parse`）；文档服务器 `onlyoffice/documentserver:latest` 容器实测 DOCX/XLSX 打开与保存回调。
  - `onlyoffice` 只读规则（`设置 → My Obsidian → OnlyOffice 设置`）：只读文件夹（库内相对路径，子目录继承，`.` 表示全库）、只读白名单正则、只读黑名单正则（优先级最高，命中强制可编辑）；路径不区分大小写，非法正则忽略；命中后以 `view` 模式打开并关闭 `edit/fillForms/review/modifyContent/comment`，保留下载、打印、复制；规则仅对之后打开或重新打开的文档生效。
  - `office-suite` 1.4.1：预构建 `main.cjs`；117KB 样式经 `scripts/merge-office-suite-styles.mjs` 幂等合并（不影响后面 OnlyOffice 样式段）；**Office Suite 作为默认点击编辑器**：`.docx → docx-editor-view`、`.xlsx/.csv/.tsv → spreadsheet-editor-view`、`.pptx → pptx-view`、`.pdf → pdf-editor-view`，并按上游设计接管核心 `.pdf`；OnlyOffice 保留为右键「Open with OnlyOffice」。
  - `office-suite` 只读规则（`设置 → My Obsidian → Office Suite → 只读规则`）：同 OnlyOffice 的文件夹 + 白名单正则 + 黑名单正则（黑名单最高优先，`.` 全库，不区分大小写，非法正则忽略）；覆盖 `.docx/.xlsx/.csv/.tsv/.pptx/.pdf`；只读时隐藏工具栏/公式栏/编辑控件、禁止编辑与拖放保存、显示「只读」横幅；打开时计算，改规则需重新打开文件；改后文件 SHA256 不变。
  - `commander` 0.7.1：启动排在 `ribbon-organizer` 前；`migrateFrom: cmdr`；`updateMacroCommands` 前缀适配 `${plugin.manifest.id}:macro-`；已知差异：独立版「Open Commander Settings」命令在宿主会打开聚合设置根页（可从模块齿轮进入 Commander 设置页）。
  - `attachment-manager`：见 REQ-ATTACH-02。
  - `sync-embeds`：源码直连 `modules/sync-embeds`；目录单独声明 `type: commonjs`；`activeLeaf` 补丁按描述符还原以避免 `Invalid property descriptor`；聚合环境适配见 REQ-EMBED-01/02。
  - `templater` 2.27.0：源码直连 + 上游 esbuild `main.js`；`migrateFrom: templater-obsidian`，挂载 `app.plugins.plugins["templater-obsidian"]` 兼容别名；启动排在 Current View 之前；`skipWhenPluginEnabled`。
  - `css-editor` 1.15.0：见 REQ-EDITOR-03。
  - `fold-anywhere` 2.1.1：源码直连；`migrateFrom`、`skipWhenPluginEnabled`；通用 `.button-container` 限定到 `.fold-anywhere-ask-modal`；修复已有其他文件折叠数据但当前文件无保存折叠时启动不自动折叠；自定义折叠图标改 `currentColor` 适配暗色主题；已知限制：`md-editor` 块编辑器每个块是独立 CM 文档，跨块 region 不能整段折叠，原生 Markdown 实时预览完整可用。
  - `excalidraw` 2.29.4：release 预构建 `main.cjs`、样式、manifest 及 tag 源码快照；旧 id 别名只覆盖 `app.plugins.plugins`；214 个设置项、26 个宿主前缀命令；迁移独立版 6MB `data.json`；主库已关闭 `showReleaseNotes`（欢迎/发布说明弹窗）避免启动提示。
  - `myst-reader` 1.0.5：见 REQ-EDITOR-03。
  - `style-settings` 1.0.9、`editing-toolbar` 4.1.15、`blue-topaz` 2026120101.0.2（含可选 CSS snippets，`5459200ae`）：三模块接入并验证；Blue Topaz 支持「安装/更新」「应用」「恢复」，默认不自动安装、不自动切换；Editing Toolbar 在 `md-editor` 块编辑器中拿不到 Obsidian `Editor`，已从默认白名单移除并写入 NOTICE。
- 移动端：Life 与 Momentum 加入 `git-save` 组合包（`MOBILE_BUILD=git-save`），修复裁剪插件误删 Momentum 内部相对导入，Life 的 `openRecordDiffInVscode()` 在移动端回落内置对比标签页（`af14e2ffb`）；移动 manifest 版本仍需单独升版打包 BRAT Release。
- 模块设置页每次进入重建（`bdce8cff8`）；视图类型见 REQ-STARTUP-01；命令 id 冲突见 REQ-OPS-01。

**代表性提交**：`06eb18cf6`、`df6e9456b`、`1394a8bcb`、`b28bb5852`、`ea8013b5f`、`b39dec19b`、`6b916666f`、`b71287b82`、`cd8956d72`、`c562afdc4`、`36f71273a`、`af14e2ffb`。

### REQ-FILEPROPS-01 文件属性浏览器与索引内核解耦

**需求**

- 文件属性浏览器与 md-editor 生命周期解耦，md-editor 关闭时也能正常读写文件属性。
- 新增 `modules/file-props/src/kernel.ts`：按需连接已有 MyKernel，找不到则自行拉起；只走 `propsSet / propsDelete / propsList / propsQuery`，不触发块索引 `turboSync`。
- 新增 `modules/shared/kernelPaths.ts`：file-props 与 md-editor 共用同一套 `dbPath` 计算，避免拉起不同内核。
- `file-props` 不再读取 `md-editor.daemonIndex`；视图、编辑弹窗、标签编辑、虚拟树标签读写改为 `ensureDaemon()` 惰性等待内核；移除「md-editor 模块开启后自动可用」的提示，仅保留桌面端/启动失败的真实错误。

**代表性提交**：`c142aa791`。

### REQ-DESIGN-01 AutoHideChrome 顶部栏自动收起设计范式

**需求**

- Abstract Folder 设置页 `Toolbar & search` 新增 **Auto-hide top bars**（默认关闭）：开启后工具栏与搜索栏作为整体默认收起；鼠标在 host 顶部 `topZonePx`（默认 16px）内停留 `expandDelayMs`（默认 600ms）展开；鼠标位于展开区域 target 内或搜索框等 target 内元素聚焦时保持展开；鼠标移出 target/host 后延迟 `collapseDelayMs`（默认 280ms）收起；关闭开关或销毁时立即展开并移除 `inert`、`aria-hidden` 和收起类。
- 共享实现 `modules/shared/autoHideChrome.ts`（传入 `host` 与 `target` 即可复用，计时器/焦点/边界判断不重复写）；设计文档 `docs/design-patterns/auto-hide-chrome.md` 包含行为契约、接入示例、CSS 约定与验证清单。
- Abstract Folder 显示名回退修复：`aliases: ""`、纯空格、`[""]`、空数组均忽略，继续按 `displayNameOrder` 往后找；库内文件与库外挂载统一逻辑；最终兜底为文件 basename。

**代表性提交**：`d69b575cf`、`5c308295b`。

### REQ-DELIVERY-04 本会话交付约定与已知边界

- 每次写完代码后自动完成类型检查、相关单测、构建、测试库/隐藏桌面验证、主库部署、commit + push，不再逐次询问（用户 2026-12-04 明确要求）。
- 测试统一在独立测试库 `E:\HOME\Local\logseq-e2e-vault` 和隐藏 Win32 桌面（`OBSIDIAN-NOFLASH-TEST` 等）进行，不切换用户当前虚拟桌面；隐藏实例只通过 CDP 验证/截帧；收尾只清理测试实例与临时 fixture。
- 用户明确「部署推送、不发布」时，只做构建、部署、commit、push；不打 tag、不创建 GitHub Release，版本发布需单独确认。
- 已知边界：OnlyOffice 与 Office Suite 各保留一套只读规则，尚未共享宿主级规则；`attachment-manager` 旧三插件配置未自动迁移；`editing-toolbar` 在 md-editor 块编辑器中不可用；`blue-topaz` 最初只收编 `theme.css`/manifest，后续提交 `5459200ae` 补充可选 CSS snippets；Sync Engine GDrive 运行时模块因 OAuth 凭据不入库；Obsidian 本体更新无前置钩子（由启动基线兜底）。

### REQ-UI-02（补充）原生视图吸顶面包屑与页内查找条（2026-11-30）

**需求**

- 原生 Markdown 视图（source / reading）中，Ctrl+F 打开的页内查找条不得遮住吸顶面包屑；面包屑也不得为查找条预留右侧内边距。
- 页内查找条由宿主 `prepend` 到当前模式容器（`.markdown-source-view` / `.markdown-reading-view`），是流内元素，不是绝对定位浮层。
- 根因：原生 `.view-content` 非 flex，面包屑的 29px 高 + 6px margin 让内部 `height:100%` 编辑器产生 35px 可滚动溢出；查找输入聚焦时外层被滚下，sticky 面包屑被查找条覆盖。
- 修法：`.view-content:has(> .bcn-bar.bcn-sticky):has(> .markdown-source-view, > .markdown-reading-view)` 改 `display:flex; flex-direction:column; overflow:hidden`，编辑器子项 `flex:1 1 auto; min-height:0`；规则同步写入 `modules/breadcrumb/styles.css` 与根 `styles.css`。
- 旧规则 `.view-content:has(.document-search-container) > .bcn-bar { padding-right: min(340px, 50%) }` 只处理横向、无法解决纵向覆盖，已删除。

**验收要点**

- 测试库 source / preview / md-editor 三种视图：`viewContent.scrollHeight === clientHeight`，强行 `scrollTop` 仍为 0。
- 打开查找条后 bcn 与 search 的 `getBoundingClientRect` 不重叠，`elementFromPoint` 命中面包屑项。
- `sticky=false` 时不套用 flex（保持原布局）。

**代表性提交**：`09d0f1e6`。

### REQ-SYNC-03（补充）EasySync「库外同步根」设置页整块布局（2026-11-30）

**需求**

- 「同步范围」页的「库外同步根」区块（总开关 + 根列表 + 每根范围 + 添加表单）必须纵向全宽、内容左对齐，不出现左侧或下方大片空白。
- 分组标题「库外同步根」只显示一次；行标题由 CSS 隐藏，避免与分组标题重复。
- 嵌套行与块说明同轴，不再额外缩进；行距收一档；添加表单铺满整行、两个路径输入框等分剩余宽度、添加按钮贴右。
- 不得沿用宿主默认的两栏 `.setting-item`：控件列按内容撑宽会把 `.setting-item-info` 压成 0 宽（1.15.1 实测 0×759px），长说明逐字折行成隐形高列；控件列 `text-align:end` 还会把整块推到右侧。
- 实现：`setting.setClass("easy-sync-external-roots-setting")` + 根 `styles.css` 的 `.easy-sync-external-roots-setting` / `.easy-sync-external-roots` 规则；嵌套行内边距选择器需与宿主 `.setting-group .setting-item:not(.setting-item-heading)` 同强度（0,3,0）。

**验收要点**

- 设置页「同步范围 → 库外同步根」整块行高由 799px 降到约 225px（1.15.1 实测），页面 scrollHeight 由 2092 降到 1519。
- 左对齐无空白，标题只出现一次，输入框随宽度伸缩。
- 桌面与移动端均不出现横向溢出或内容被裁切。

**代表性提交**：`a9e003d3`。

---

## 18. 2026-12-16 – 2026-12-28 会话需求与架构决策增补

> 本章依据 2026-12-16 至 2026-12-28 会话历史对话（用户请求、修复验证与架构问答）整理，对应前文需求编号；讨论中未实施的方案仅记录于第 15 章遗留待办。

### REQ-HOME-01 HOME 最近文件区块

**需求**

- Life 管理的 HOME 区块注册表新增 `recentFiles`（“最近文件”），默认排在“今日库变化”之后、“库记录”之前。
- 旧配置的区段顺序清洗/补齐时，缺失的新区块插入其默认相邻区段旁，保留已有区块的相对顺序，不把新块追加到页面末尾。
- 列表优先读取 md-editor 持久化的最近使用列表（与侧栏最近面板同源，重启后保留）；md-editor 不可用或列表为空时回落到 `workspace.getLastOpenFiles()`；只显示当前仍在库内的文件，点击打开，悬停显示完整路径。
- 提供“刷新”按钮；切换回 HOME 或触发 `file-open` 后延迟 80ms 刷新可见 HOME，确保最近列表拿到最新数据。

**代表性提交**：`eca0e7bd8`。

### REQ-TINE-01/02（补充）资源路径、标签图标与保存稳定性

- 相对资源解析补充：`assets/` 与 `./`、`../`、`/root` 一样按所属页面目录解析；虚拟树 `.tinelink` 专属图标与 Obsidian 内置 Monaco 打开入口已落地（`3126872c8`、`5930b2ddc`、`603caddcf`）。
- 标签页切换：新路由加载期间保留旧页面避免白屏；Tine 标签图标保持原生 `list-tree`，不被 Material Icon Theme / virtual-tree `tabIcon` 误贴成 Markdown 图标（`b5ed3f937`，fork `bd5b262`）。
- 保存：回环 HTTP 瞬态错误退避重试；`document.flush` 最长等待前端 1.5s，超时后直接 `host.saveNow` 落盘并轮询 `host.owed`，避免保存慢/`tine.host.wait` 超时（`44b6cc7c3`）；Obsidian 嵌入模式滚动记忆不写 `tine.scroll`，切换软件/滚动不产生脏标记（`4fc5d7a4d`，fork `8a3475c`）。

### REQ-HOST-02（补充）库外存储根一次配置与 Runtime 清理

- 总设置 `externalStorageRoot` 默认 `E:\HOME\Runtime`，只需配置一次；所有库外模块统一落盘 `<根>\<库名>\<功能目录>`（`save-control-versions`、`unified-index`、`.lan-vault-sync`、`.vt`、`extensions`、`scrolling` 等），模块自身库外路径覆盖同样追加库名。
- 清理 `E:\HOME\Runtime` 根目录遗留的散落单文件，并将旧共享目录迁移到 `<库名>` 子目录或兼容读取（`27c984bf6`、`263708841`、`bec92cd3f`、`fc6b01a90`、`de98347f8`）。

### REQ-WINDOW-01（补充）拖动窗口不改变窗口尺寸

- 修复按住标题栏稍微拖动窗口就变小：原生移动助手脚本在 Windows PowerShell 5.1 下因无 BOM 中文注释吞掉 `$flags` 行，导致 `SetWindowPos` 用 flags=0 按传入宽高改尺寸；脚本改为纯 ASCII + UTF-8 BOM，移动分支始终带 `SWP_NOSIZE`，拖动过程与松手后窗口宽高不变（`ce4de6477`）。

### REQ-INDEX-01/02（补充）索引全量进内核的范围与边界

- 统一索引已由 `tine-kernel.exe --index --http` 独占，`MyKernel.cjs` 已删除；Dataview `dv_pages`、`file_props`、ext 域与 Tine `WholeGraph`/`PageHost` 均在同一 Rust 内核进程内。
- 仍在内核外的为兼容回落与辅助缓存：Dataview worker/IndexedDB、Omnisearch 非统一模式 MiniSearch/Dexie、AI 图片分析 `{name}_{ext}_index.json`（旧 `*.ai-index.json` 兼容）、Text Extractor `.text-extractor.json`、Frontmatter Markdown Links 缓存及同步/UI 状态缓存。
- 全部内容索引进内核在桌面端可行，但移动端 Obsidian 社区插件不能加载原生内核；执行策略见 `TODO-INDEX-MIGRATE` / `TODO-MOBILE-KERNEL`，未拍板前不实施。

### REQ-ARCH-02 移动端内核形态与能力边界

- **Obsidian 插件移动端**：`tine-outline-editor` 标记 `isDesktopOnly: true`，移动端跳过整个 Tine 模块；社区插件不能加载原生二进制，也没有 `tine-kernel.exe`；移动端仅保留 Dataview/Omnisearch 等 JS 回落。
- **原生 Tine 移动端**：Tauri 2，Rust `tine-core`/`tine-store` 以 `staticlib/cdylib` 编入 iOS/Android App，通过 Tauri IPC 在 App 进程内运行，不是独立 exe，也没有本地 HTTP 常驻内核；`lsdoc-wasm` 只做前端解析渲染。
- **思源移动端**：Go Kernel 经 gomobile 打成 AAR/XCFramework 编入 APK/IPA，在 App 进程内运行，但仍启动本地 HTTP 服务供 WebView/局域网伺服访问；桌面端是 Electron + 独立 `SiYuan-Kernel` 子进程。与原生 Tine 的共同点是移动端内嵌原生核心，差别是 Tauri IPC 直连 vs Go 本地 HTTP B/S 层。
- **结论**：桌面端继续外挂 Rust 内核；移动端要离线全内核只能另做内嵌 Rust 内核的独立 App 或 Fork Obsidian；仅把内核做成独立 App 供 Obsidian 连接不足以在 iOS/Android 上稳定解决后台/跨 App/权限问题；远程连接桌面内核是备选方向但尚未实现。


### REQ-TINE-01（补充）Tine fork 外迁与插件构建产物边界（2026-12-17）

**需求**

- 用户要求：Tine fork 源码项目及其构建产物不再放在 `obsidian-my-obsidian/modules/` 下，整体移到 `E:\HOME\Code\tine`；`Tine Dev Fast.cmd` 一并移出。
- 边界更正：只外迁 Tine fork 本体的源码、dev 构建产物（`target/`、`dist/`、`node_modules/`）与 `Tine Dev Fast.cmd`；**Obsidian 插件自身的模块与构建产物保留在主仓 `modules/`**——`modules/tine-kernel` 源码与 `target/`、`modules/tine-kernel/tools/tine-seen.exe`、`modules/tine-outline-editor` 源码与 `web-dist/`，避免破坏插件构建与部署链路。

**实现**

- `modules/tine-upstream` 整体迁到 `E:\HOME\Code\tine`（保留其独立 `.git`、fork 历史与 `Tine Dev Fast.cmd`）；`modules/` 下不再保留 `tine-upstream`。
- 主仓构建引用同步改到新路径：`modules/tine-kernel/Cargo.toml` 的三个 Tine 依赖改为 `../../../../tine/crates/*`；`modules/tine-outline-editor/web/vite.config.ts` 的 `vendorSrc` 与 `mockGraph`/`mock.ts` 匹配改到 `../../../../../tine/src`，Vite `outDir` 仍为模块内 `../web-dist`；`scripts/setup-tine-upstream.ps1` 目标改 `..\..\tine`。`scripts/deploy.mjs`、`scripts/tine-verify.ps1`、内核冒烟/探针脚本指向的 `modules/` 内产物路径保持不变。
- fork 侧适配提交 `a404e5d`：`src/nestedProperties.ts` 桥接改指向 `../../obsidian/obsidian-my-obsidian/modules/nested-properties/src/index`；`Tine Dev Fast.cmd` 首次运行提示改 `E:\HOME\Code\tine`；补 `pnpm-workspace.yaml` 的 `allowBuilds`（esbuild 允许，edgedriver/geckodriver 禁止）并重装依赖，修复迁移后的 pnpm 绝对 junction。
- 根 `.gitignore` 移除 `modules/tine-upstream` 旧忽略条目，保留模块产物（`modules/tine-outline-editor/web-dist/`、`modules/tine-kernel/tools/*.exe`）的忽略规则。

**验收要点**

- `vite build` 成功且输出到 `modules/tine-outline-editor/web-dist/`；`cargo build --release` 成功且产物位于 `modules/tine-kernel/target/release/`。
- `node tests/tine-kernel-smoke.mjs` 6 项通过；根项目 `tsc --noEmit` 通过。
- Obsidian 运行时仍从部署插件目录读取 `tine-kernel.exe`、`tine-seen.exe` 与 `tine-outline-editor/web-dist/`，不依赖 `E:\HOME\Code\tine`；重新构建/部署链路正常。

**边界**

- `E:\HOME\Code\tine` 是独立 fork 工作树，不随主仓提交；主仓只保留 Tine 集成所需源码与插件构建产物。
- `Tine Dev Fast.cmd` 随 fork 位于 `E:\HOME\Code\tine\Tine Dev Fast.cmd`，继续复用 fork 的 `target/debug/tine.exe` 与 `node_modules/vite`。
- 插件构建产物与 Tine fork dev 构建产物归属分开：前者放 `modules/` 下各模块内（部署源），后者随 fork 放 `E:\HOME\Code\tine`；不得把插件 `target/`、`web-dist/`、`tine-seen.exe` 混入 fork 目录。

**代表性提交**：`b1d4270b3`、`4adcee447`；Tine fork `a404e5d`。

---

## 19. 2026-11-22 – 2026-11-23 会话需求与故障处理增补（补记）

> 本章补记 2026-11-22 至 2026-11-23 会话：把独立插件 `sync-embeds` 并入宿主模块，并处理并入后在主库暴露的启动报错；同一窗口还排查了主库 EasySync 同步失败的 V2/V3 协议问题与侧栏云图标点击反馈。该阶段早于第 17、18 章，当时未同步文档，故在此补记。用户明确要求“全撤回”的排查性改动不写成已完成能力，只记入第 15 章 `TODO-SRCDOC`。

### REQ-EMBED-01 sync-embeds 并入宿主模块

**需求**

- 原独立插件 `sync-embeds` 收入 `modules/sync-embeds/`，与其它模块一样由宿主统一加载、统一设置入口；保留上游 `sync` 代码块、嵌入渲染、命令与设置语义，旧文档无需迁移。
- 模块目录单独声明 `type: "commonjs"`：宿主根 `package.json` 为 `type: "module"` 时，CJS 源码会被当 ESM 解析，导致模块加载失败。
- 兼容宿主对 `Workspace.activeLeaf` 的补丁：上游用属性展开加 `get` 重定义描述符，遇到实例上的影子属性会抛 `Invalid property descriptor`；模块改为先读取原描述符（含 `value`/`get`/`set`）再还原，使宿主补丁与模块补丁可共存。

**验收要点**

- 宿主启用后 `sync` 代码块正常渲染：每个 `![[笔记]]` 对应一个嵌入，嵌入内是真实编辑器；在嵌入内编辑会在数秒内写回源笔记（增量落盘），无重复写盘、无光标跳动。
- 模块开关关闭时与并入前行为一致，不残留补丁或监听。

**代表性提交**：`a3fb2c30`、`d561c01d`。

### REQ-EMBED-02 聚合环境下的嵌入适配

**需求**

- 块编辑器静态渲染阶段会把整块文本里的 `![[X]]` 换成 `LGPAGEEMBED` 占位符；该替换必须跳过代码围栏内部（`tokenizePageEmbedsOutsideFences`），否则 `` ```sync `` 处理器收到的源码里已没有嵌入语法，误报 “No embeds found”。
- md-editor 在 `WorkspaceLeaf.setViewState` 上把 `.md` 接管为块编辑器；sync-embeds 需要真正的 `MarkdownView` 整文件 editor 做 reparent。宿主为此提供 `openNativeMarkdownInLeaf()`（经 `bypassingSetViewState` 绕过接管补丁），模块打开源笔记时优先调用它；独立版宿主回落 `openFile`。

**验收要点**

- 测试库 `logseq-e2e-vault`：`host.md` 的 `` ```sync `` 块内 `![[source]]` 渲染出真实 `.cm-editor`，内容为源笔记全文；在嵌入内修改后 4 秒内源文件落盘更新。
- 围栏外的 `![[X]]` 仍按块编辑器原有逻辑渲染为页面嵌入，行为不变；围栏内的代码块语言处理（含非 sync 语言）不受影响。

**代表性提交**：`1ef90a9b`。

### REQ-STARTUP-01（补充）启动期延迟视图与占位叶治理

**需求**

- 可见延迟视图的 `onOpen` 不得长时间 `await`：Obsidian `setLayout` 对可见延迟视图有 10 秒超时，55k 文件库冷启动时 `ensureStateLoaded()` 可能超过它，触发 `Failed to load deferred view Error: Timeout`。easy-sync 详情视图改为“不阻塞打开、状态就绪后补渲染”。
- `repairPlaceholderLeaves` 必须跳过 `leaf.isDeferred`：Obsidian 会自行替换延迟视图，把它们当作坏占位会在启动时强拉十几个后台标签页的真实视图；只修真正的未知视图。

**验收要点**

- 大库冷启动不再出现 deferred view 超时；占位修复日志从 12 条降到仅剩真实未知视图。
- 可见标签（含 `easy-sync-detail`）在状态未就绪时先出现骨架，就绪后自动补内容，不闪空白。

**代表性提交**：`1ef90a9b`。

### REQ-SYNC-04 V2/V3 世代协议：迁移审阅只用 v3 加入

**背景（实测）**

- 主库云端 `应用/EasySync/vaults/<库名>/.easy-sync/` 同时存在 `protocol-v2.json` 与 `protocol-v3.json`，二者同一 `migrationGeneration`、同一 `createdAt`，v3 的 `predecessor.contentSha256` 等于 v2 记录字节摘要（血缘健康）。
- 但 v2 记录写入的 scope 停留在旧文件夹：`vaultFolderId !s9f7531…`、`filesRootId !s3ca6fa…`；本机当前 scope 为 `!sbb9b63c…` / `!s70961b…`（OneDrive 文件夹被还原/重建后 ID 变化）。
- V2 协议对象按设计不可变且 scope 精确比对，迁移审阅（`reviewKind: v2-migration`）每次授权提交前都以 `scope-mismatch` 失败；失败恢复把待审阅 hold 取消（实测 revision 8 → 12、`phase: cancelled`），下次同步重新生成计划 → 再失败，形成“改用新版同步方式”弹窗反复出现的死循环。

**需求**

- 迁移审阅（`v2-migration`）在授权提交前**只用 v3**：读取云端 v2+v3，校验同一 `migrationGeneration`、同一 `createdAt`、`v3.predecessor.contentSha256 === sha256(v2 记录字节)`；通过即以 **V3 binding** 确认 hold 并提交 authority。v2 记录只作为 v3 的前驱字节证据，**不参与 scope 比对**。
- 没有可加入的 v3 时停在协议闸门（`result.v2ProtocolBlocked` / `remoteReadUnavailable`），不回落 v2 加入，也不再反复清理审阅（清理不会修云端对象，只会造成循环）。
- 首次同步 / Remotely Save 采纳 / 云端加入等非迁移路径保持原有精确绑定语义：携带本地 V2 检查点的路径必须精确匹配那份 V2 记录。
- 计划与审阅仍以本机当前 scope 的远端枚举为准；v3 本身不存 scope，只锁世代与前驱字节。
- **“改用新版同步方式”弹窗的触发口径**：仅当 `legacyAutoSyncAllowed && !isV2StateActive && hasPublic113MigrationEvidence(...)` 三条同时成立——本机仍在旧版（public 1.1.3）状态、从未提交 V2 authority、旧状态确有同步证据（旧 remote-state / baseEntries / lastSyncTime / 待处理项 / mutation ledger 任一存在）。它是每台设备一次的协议迁移确认，不是插件更新提示（上游更新检查已在构建期禁用）；迁移成功后不再出现。

**验收要点**

- 主库点“继续升级并同步”：日志出现 `joined the existing scope-free V3 protocol`，hold 确认 → authority 提交 → 进入文件传输；不再出现 `shared V2 sync protocol could not be joined safely` 或“已清理失效的同步升级审阅”。
- 无 v3 且 v2 scope 不匹配时只报协议阻止，审阅保持可继续，不产生取消/重排循环。

**代表性提交**：`d90d87587`（后续 `deab337da` 继续修复迁移死循环并统一模块 id 去 `my-` 前缀）。

### REQ-SYNC-05 V2 激活审阅提示不被「计划未变」去重吞掉

- 触发：V2 激活类审阅的 hold 在 `publishPreview` 之前就已重新暂存，`showPlanAlert` 读到的“上一份计划身份”正是本次身份，比较恒等 → 判定“计划没变” → 弹框永不出现（实测重新暂存 hold rev 8 后侧栏无“同步计划已更新”提示）。
- 需求：`plan.reviewKind` 存在（迁移 / 云端加入 / 首次同步 / RS 采纳）时不做该去重；普通（非 V2）计划保留“字节相同就跳过重复弹框”语义。重新暂存后必须弹“同步计划已更新”并提供“查看计划”入口。
- 代表性提交：`6387063c0`。

### REQ-UI-06 EasySync 侧栏云图标点击回执

- 触发：attention 态（cloud-alert）点击走 `activateSyncView`；面板已展开且可见时 `revealLeaf` / `setActiveLeaf` 不改变画面，读成“点了没反应”（用户 2026-11-22 反馈）。
- 需求：面板已存在时给视图容器 800ms 强调色内描边脉冲（`pulseRibbonEntry`，重复点击重启动画，关闭时清类名与定时器）；`_stateLoaded=false` 的冷启动点击不再静默 return，先 `ensureStateLoaded()` 再按点击本意执行，读取失败弹“同步未能开始”。
- 代表性提交：`a012581ae`。

### REQ-HOST-05（补充）上游 EasySync 基线复核

- 上游 `jiaoyingxing/easy-sync` 最新 release **1.7.1**（2026-11-13 发布），main HEAD `40b0b1dd`（2026-11-13“1.7.1 账号验证故障恢复与界面修正”），其后无新提交；本模块收编同为 1.7.1。
- 2027-01-02 复核方式：下载 main 全量源码逐文件 SHA256 比对，172 个 TS 文件中 159 个逐字节一致；13 个差异全部为本仓改动（路径黑白名单/正则、require 桥与 descriptor 版本钉、更新检查构建期禁用、Graph 元数据分块并发、上述协议与 UI 修复），没有需要合并的上游补丁。

---

## 20. 2026-11-24 会话需求与交付增补

> 本章补记 2026-11-24 会话（2027-01-02 整理）：Omnisearch 图片 AI 索引 sidecar 与搜索反查、HOME 大日历日期切换与文件变化、音频录制更新说明弹窗默认关闭、pnpm 工程基线与 npm 遗留清理，以及 v0.2.19 发布。Omnisearch 改造在真实测试库 `E:\HOME\Local\logseq-e2e-vault` 通过独立 CDP 实例验证；测试设置与 fixture 在收尾时恢复/删除。

### REQ-SEARCH-02 图片 AI 索引 Sidecar 与搜索反查

**需求**

- AI 图片索引文件与图片同目录，文件名固定为 `{图片名}_{扩展名}_index.json`；例如 `test.png` → `test_png_index.json`。新写入不再使用 `test.png.ai-index.json`。
- 旧命名 `*.ai-index.json` 保持只读兼容；插件加载后在后台迁移为新命名，写回新索引时删除同图旧文件，避免同一图片出现两份索引。
- 搜索时从索引文件名还原图片路径并校验文件存在；命中的结果项是图片文件本身（缩略图/图片路径），点击打开图片，不把索引 JSON 当作独立结果展示。
- Omnisearch 统一索引模式（`useIndexDaemon`）下，图片索引内容作为独立搜索域参与匹配：按索引 `text` 关键词命中，结果路径映射为图片；索引文件本身从文件名/内容/ext 域结果中排除。
- 修复统一索引桥的 daemon 查找：模块键优先 `md-editor`、回退旧 `logseq`；此前只查 `logseq`，统一模式取不到 daemon，会落到空本地索引。
- AI Image Analyzer 自身的关键词搜索复用同一份 `getAllIndexEntries()`，索引文件位置即图片位置。

**验收要点**

- 测试库创建 `quantum-banana.png` 与旧命名 `quantum-banana.png.ai-index.json`，插件加载后自动生成 `quantum-banana_png_index.json`，旧文件消失。
- Omnisearch「Vault search」输入索引中的唯一关键词，仅返回图片结果（`ai-index-e2e/quantum-banana.png`），缩略图显示，结果中不出现 `_index.json`；点击后活动文件为图片。
- 旧索引 1539 个文件的迁移映射只读校验：全部可映射、图片均存在、无重名冲突。
- 统一索引桥在 daemon 就绪时走统一路径；daemon 不可用时回退原有本地索引逻辑。

**边界**

- 统一索引模式下只有存在 sidecar 的图片才有 AI 内容可搜；没有索引的图片不会在查询时自动调用 AI 分析。
- 代表性提交：`363a1b4e`、`bccaabec`、`a2a231e8`；随 `74ce7e25` 发布 v0.2.19。

### REQ-LIFE-02 HOME 大日历日期切换与文件变化

**需求**

- HOME「大日历」区块的日期格可点击；点击后切换选中日期并重绘当日明细，选中格高亮；点击前后月填充格时连同月份一起切换。
- 增加月份导航「‹ / yyyy 年 m 月 / › / 今天」；切月时保持选中日的“几号”，超出当月天数收敛到月末。
- 当日明细展示任务/计划（含已完成，已完成带 ✓ 与划线）和文件变化；文件变化来自 Life 库记录：历史日期聚合当天记录，今天使用当前库与启动日基线（`dayBaseline`）的实时 diff。
- 同一天内既新增又修改的文件只按「新增」展示；新增/修改各自去重并按路径排序。
- 设置页「HOME 大日历」提供「显示新增文件」「显示修改文件」两个开关，默认开启；修改后立即刷新 HOME。关闭后对应列表（含空态提示）不渲染。
- 文件条目可点击：新增打开文件；修改复用库记录的修改装订/对比逻辑，并保留「对比」按钮。

**验收要点**

- 测试库点击 `2026-11-20`：明细标题切到该日，选中格 1 个；显示测试任务、已完成任务、计划，以及「新增(1) test/_selb-smoke.md」「修改(1) test/_tableops-smoke.md」。
- 切到 10 月再切回：月份与选中日（20 号）正确恢复。
- 关闭「显示新增文件」后只剩修改项；两个开关都关后「文件变化」整块隐藏。
- 测试数据在验证后恢复，fixture 与探针脚本不进入交付。

**边界**

- 历史文件变化依赖库记录的存在与记录频率，受记录序列上限 200 条约束；删除文件不在当前展示范围。
- 今天实时 diff 依赖启动日基线，无基线时回落当天记录。
- 代表性提交：`245a015d`。

### REQ-MSG-03 音频录制更新说明默认关闭

**需求**

- Advanced Audio Recorder 的「What's new」更新说明弹窗默认不自动弹出（`showReleaseNotes` 默认 `false`）。
- 已有库配置中的 `showReleaseNotes` 置为 `false`；升级后不再因 `lastReleaseNotesVersion` 落后而弹窗。
- 保留命令面板「Show what's new」手动查看全部更新说明；版本记账字段继续更新，避免用户以后打开开关时一次性看到历史全部版本。
- 设置页「Release notes」描述改为“默认关闭，可手动命令查看”。

**验收要点**

- `pnpm run typecheck` 通过；audio-recorder `Settings` 单测通过，新增“默认安静”集成用例；整体 Jest 7370 个用例通过（14 个套件因既有 ESM/`expect-type` 环境问题无法加载，与本改动无关）。
- 主库与测试库 `showReleaseNotes` 均为 `false`；重载插件后不再出现 What's new 弹窗。

**代表性提交**：`a2dd9247`。

### REQ-BUILD-01 pnpm 工程基线与 npm 遗留清理

**需求**

- 工程统一使用 pnpm（`packageManager: pnpm@12.6.0`，依赖以 `pnpm-lock.yaml` 为准）。
- 本基线由 2026-10-21 的 Yarn 4 Plug'n'Play 基线（`fdd31b05`）演进而来：`yarn.lock`、`.yarnrc.yml` 已随本次 pnpm 迁移移除，历史决策边界见第 22 章 REQ-BUILD-02。
- 移除根目录 npm 遗留：`package-lock.json` 与空 `.npmrc`；不删除各模块目录下上游自带的 `.npmrc` 和嵌套 `package-lock.json`（单独开发/上游构建仍可能需要）。
- README 构建命令、`scripts/deploy.mjs` 缺少产物提示统一改为 pnpm；类型检查使用 `pnpm run typecheck`。

**验收要点**

- 删除根 npm 遗留文件后 `pnpm run typecheck` 通过；根目录无 npm CI/脚本依赖被删除文件。
- 模块级 npm 配置保留，根 pnpm 构建不受影响。

**代表性提交**：`33a1d756`、`bfb5a6ca`。

### REQ-DELIVERY-05 v0.2.19 发布记录

- 版本 `0.2.18` → `0.2.19`；`pnpm run build` 通过（tsc 9.1s、esbuild 14.9s，仅既有警告）。
- `main.js` + `manifest.json` 部署到主库 `E:\HOME\BaiduSyncdisk` 与测试库 `E:\HOME\Local\logseq-e2e-vault`。
- 提交 `74ce7e25`，annotated tag `v0.2.19` 推送 `origin`；`main` 推送 `4a308a09..74ce7e25`。
- 该轮只打 tag，未创建 GitHub Release；后续 HOME 大日历与音频默认关闭改动已部署但未单独升版本（`245a015d`、`a2dd9247`）。

---

## 21. 2026-11-27 会话需求与交付增补（补记）

> 本章补记 2026-11-27 会话（2027-01-02 整理）：虚拟文档树「回收站位置」从固定 `<库根>/.trash` 升级为可配置并支持库外目录，库内挂载删除同步收编进插件回收站；随后把右键菜单滚动从「跟随光标」改为「滚轮滚动 + 不显示滚动条」。两项在后续会话中继续演进：回收站默认位置于 2026-12-16 跟随宿主总库外根落到 `<根>\<库名>\.vt`；菜单滚动语义于 2026-12-03 提升为宿主级「菜单跟随鼠标滚动」开关（默认关闭即本章行为）。原始提交 `9b226dff`–`bce891ae`。

### REQ-VTREE-06 回收站位置与删除通道

**需求**

- 设置新增「回收站位置」（虚拟文档树设置）：留空 = 与 Obsidian 共用 `<库根>/.trash`；可填任意绝对路径（含库外，如 `E:\HOME\Runtime\.trash`），也可填库内相对路径。
- 插件回收站条目统一「按原路径镜像 + `index.json`」：库外与库内文件都把绝对路径去掉盘符冒号后逐级铺开（`E:\OUT\docs\a.md` → `<位置>/E/OUT/docs/a.md`）；`index.json` 记录 `origin`（原绝对路径）、回收站内路径、是否目录与删除时间，供管理器一键恢复/彻底删除/清空。
- 自定义位置即根目录：索引与镜像直接放在设置目录下，不再创建 `.vt` 子目录（2026-11-27 用户明确要求）。与 Obsidian 共用 `.trash` 时，插件镜像（盘符顶层目录）与 `index.json` 和 Obsidian 自己的条目同处一根，管理器列出 Obsidian 条目时跳过插件镜像顶层与 `index.json`。
- 删除方式：`plugin` = 移入插件回收站；`system` = 移入系统回收站（`shell.trashItem`）；不提供「直接删除」选项，两种模式都失败时二次确认后才允许永久删除。
- 库内挂载删除（修复用户反馈「回收站设置到外部无效，还是放到了库内 `.trash`」）：
  - 位置留空或等于 `<库根>/.trash` 时保持原有行为，走 `fileManager.trashFile`（尊重库自身的回收站设置）；
  - 配置了自定义位置且删除方式为 `plugin` 时，库内删除也收编到该位置，与库外文件同一套镜像命名，不经过 Obsidian `.trash` 的扁平命名；
  - Obsidian 不监听文件系统：移走文件后显式调用适配器 `update` 触发索引/反链重扫（未公开 API，缺失时由重载校正）；回收站管理器恢复库内条目后同样重扫，恢复的文件立即回到库索引；
  - 自定义位置写入失败时不改走不可恢复路径：条目留在 Obsidian `.trash`（或原文件保持不动），并在提示中说明原因。
- 「清空回收站」只删索引内条目：共用 `.trash` 时连 Obsidian 条目一起清（保留 `index.json`）；自定义位置只动回收站条目并收掉变空的镜像父目录，不影响目录里的其它文件。
- 旧布局自动迁移：`<位置>/.vt/{index.json,external/…}` 在首次访问（管理器/删除/恢复）时合并到 `<位置>/{index.json,镜像}`；新旧索引按 id 去重合并，搬不动的条目原样保留，不覆盖不丢。
- 默认库外位置的后续演进（2026-12-16，`27c984bf6`、`fc6b01a90`）：旧共享 `E:\HOME\Runtime\.vt` 或旧按库默认目录视为「受管默认」，自动迁移并跟随宿主总设置「库外存储根目录」落到 `<根目录>\<库名>\.vt`；用户自定义的绝对路径原样使用，不做重写。

**验收要点**

- 单测：路径解析（留空/绝对/相对）、镜像与恢复、同名二次删除并存、位置不可写时原文件不动、索引同步失败不丢条目、共用 `.trash` 时跳过插件条目、清空保留无关文件、旧 `.vt` 迁移（含与新索引并存）。
- e2e 测试库（`E:\HOME\Local\logseq-e2e-vault`）CDP 实测：配置自定义位置后删除库内文件——文件从 Obsidian 索引消失、`.trash` 无残留、条目落在 `<位置>/E/HOME/Local/logseq-e2e-vault/...`、`index.json` 记录原路径；旧 `.vt` 夹具同时迁移成功；位置留空时行为与原生一致。
- 删除确认弹窗与设置页描述如实显示实际回收站位置；自定义位置时管理器分组显示「库内/库外删除（插件记录）」。

**边界**

- 自定义位置目录会被回收站条目与 `index.json` 直接占用，不应用于存放其它文件（设置页已提示）。
- `system` 模式由操作系统管理，插件无法枚举恢复；库内挂载在位置留空时仍服从 Obsidian 自身的回收站设置，插件「删除方式」只对库外文件与自定义位置的库内删除生效。
- Obsidian 本地 `.trash` 是扁平命名，管理器按 `.trash` 内路径恢复到库根，原相对路径无法还原（Obsidian 未保留该信息）。

**代表性提交**：`9b226dff`、`fe3ffa02`、`a3c69983`；后续演进 `27c984bf6`、`fc6b01a90`。

### REQ-VTREE-05（补充）右键菜单滚动：不追光标、滚轮滚动、无滚动条

**需求**

- 桌面版 Obsidian 在 `Menu.showAtPosition` 里给 `.menu-scroll` 注册 mousemove（光标 Y → `scrollTop`），并在悬停选中时对菜单项 `scrollIntoView({ block: 'nearest' })`；长菜单里表现为「菜单跟着光标自动滚动」，而桌面 `.menu-scroll` 默认 `overflow: hidden`，滚轮反而滚不动。
- 虚拟文档树右键菜单（库内、库外、远端三支，含挂载头菜单）默认不跟随光标：吞掉该 mousemove，并把菜单项与子菜单项的 `scrollIntoView` 置空；滚动只由滚轮负责。
- 滚动容器改为 `overflow-y: auto` + `max-height: calc(100vh - 16px)`，并加 `overscroll-behavior: contain`，滚轮可滚动。
- 不显示滚动条：内联 `scrollbar-width: none` + 一次性注入 `.lgp-menu-wheel-scroll .menu-scroll::-webkit-scrollbar { display: none }`；只作用于插件自己的菜单（带 `lgp-menu-wheel-scroll` 类），移动端底部抽屉菜单不动。
- 2026-12-03 起该行为提升为宿主级全局设置「菜单跟随鼠标滚动」（`b822b25ab`，代码迁至 `src/menuScroll.ts`）：开关默认关闭 = 「不追光标 + 滚轮 + 无滚动条」；开启后恢复 Obsidian 原生跟随并可退出时还原原生样式与监听。虚拟树旧子设置 `menuFollowMouseScroll` 自动迁移到宿主设置并删除旧键。

**验收要点**

- e2e CDP（提交时实测）：挂载头右键菜单 13 项全部打上「无 `scrollIntoView`」补丁；真实鼠标移到菜单底部，`scrollTop` 保持 0；真实滚轮把 `scrollTop` 从 0 滚到 180；`scrollbarWidth` 为 `none`、样式只注入一次；菜单宽度因滚动条消失变窄（224 → 212px）。
- 单测：mousemove 被吞、其它事件照常注册、滚动容器样式、子菜单递归、移动端跳过、样式去重注入；提升宿主设置后补充「关闭→开启可还原原生监听/样式/菜单项滚动」用例。
- 开启宿主「菜单跟随鼠标滚动」后恢复原生跟随；Ribbon 跟随由独立开关控制，两者互不影响。

**边界**

- 只处理菜单容器滚动；菜单项的悬停选中、子菜单展开与点击逻辑保持 Obsidian 原生。
- 移动端菜单是底部抽屉（自带 60vh 限高与滑动），不套用桌面样式。
- 键盘方向键仍可切换选中项，但不会再把选项滚入视野（滚动交给滚轮）。

**代表性提交**：`f179f595`、`bce891ae`；提升宿主设置 `b822b25ab`。

---

## 22. 2026-10-21 会话需求与工程基线增补（补记）

> 本章补记 2026-10-21 会话（2027-01-02 整理）：Advanced Rename and Delete Handler 收编与 Custom Attachment Location 依赖门禁打通，以及 Yarn 4 Plug'n'Play 工程迁移。后者作为工程基线已于 2026-11-24 被 pnpm 取代（见第 20 章 REQ-BUILD-01），但其中的 unplug 判定、类型面处理与收编 SOP 演进是后续工程决策的来源，按维护规则 3 保留历史边界。

### REQ-HOST-05（补充）Advanced Rename and Delete Handler 收编与依赖门禁 manifest 覆盖

**需求**

- 将上游 Advanced Rename and Delete Handler（ARDH）v2.3.0 源码收编进宿主模块 `modules/advanced-rename-and-delete-handler`，平铺收编 + 独立 tsconfig（strictest 内联），上游 5.1.0/1.6.1 类型依赖并入根。
- 打通 Custom Attachment Location（CAL）的依赖门禁：CAL 提示「does nothing until ARDH is installed and enabled」无法在聚合宿主下消失。根因有二——`publishPluginApi` 以 `plugin.manifest.id` 作注册键，而宿主模块描述符缺省沿用宿主 manifest；版本门禁读 `app.plugins.plugins[id].manifest.version`，宿主版本 0.1.0 低于 ARDH 要求的 CAL 12.0.0，构成双向死锁。
- 引入 `ModuleDescriptor.manifest?: Partial<PluginManifest>`：`startModule` 以浅合并 `{ ...this.manifest, ...d.manifest, name: d.name }` 特制模块 manifest。ARDH 描述符覆盖 `id: "advanced-rename-and-delete-handler"`、`version: "2.3.0"`；CAL 描述符补 `version: "16.0.0"`。该机制是后续所有带依赖门禁的收编模块的统一解法。
- 保留上游 git 历史血统：`git bundle create <ref>`（必须 ref 名）导出上游 tag 2.3.0 的 219 个提交，`bundle unbundle` 灌入对象库后以 `merge -s ours --allow-unrelated-histories`（树 = 父①，纯历史嫁接）接入收编提交；已知边界：`git log --follow` 在嫁接提交处断开。

**验收要点**

- CAL 不再弹依赖提示，重命名/删除增强在宿主内生效；ARDH 与 CAL 各自设置页可用。
- 嫁接提交双父结构成立（父② = 上游 tag 2.3.0），NOTICE 记录追溯方式。
- 独立 tsconfig `tsc --noEmit` 通过，模块随宿主构建出包。

**边界**

- ARDH 对旧于 12.0.0 的独立版 CAL 的 BLOCKING 冲突检查按上游语义保留；独立版插件如仍启用由 `skipWhenPluginEnabled` 让位。

**代表性提交**：`fec48e274`、`2bee2ba4`（嫁接）、`5a3025665`（NOTICE）。

### REQ-BUILD-02 Yarn 4 Plug'n'Play 工程基线（已被 pnpm 取代）

**需求**

- 全仓包管理从 npm + 21 处嵌套 `node_modules` 迁移到 Yarn 4 PnP（`nodeLinker: pnp`，`packageManager: yarn@4.18.1`）：依赖统一版本上提根（esbuild ^0.25、TypeScript ^5.9、vitest ^2、@types/node ^22、obsidian ^1.14.4），删除全部 `node_modules`，cache 落 `E:/HOME/Code/.yarn-global` 不进仓。
- 「需要磁盘实目录」的包经 `dependenciesMeta.unplugged` 落盘，判定原则：esbuild 插件期 `readFileSync` 读包内文件（wa-sqlite / vscode-oniguruma 的 wasm、cm-bundle 内联的 13 个 `@codemirror`/`@lezer` 包）；原生模块（node-pty）；deploy 整目录复制（basedpyright 36MB 语言服务）；只取类型的包关闭 postinstall（electron `build: false`）。
- `cm-bundle:` 前缀 import 的类型面：宿主 `src/cm-bundle.d.ts` 对整包做 `export * from` 重导出；`@codemirror/legacy-modes` 的 `mode/*` 子路径经 tsconfig paths 映射到 unplug 实路径（hash 写死，包升级需同步）。
- 收编 SOP 随 PnP 演进：新模块 = 源码并入 + 上游 deps 合并根 + 删上游 `node_modules` 与 vendored `types/**.d.ts`（node10 解析失败会静默兜底到 vendored 声明报假错）。
- 实测坑沉淀：i18next 26 selector 类型在 TS 5.9 下 augment 带 resources 即整体失配（`enableSelector: true` 显式声明 + 回调 `$` 显式标注）；测试读包内资源改 `createRequire(import.meta.url).resolve()`；obsidian ^1.14 typings 的 `View.titleEl` / `PluginSettingTab.plugin` 已 public，子类 `private` 覆写需删除。

**验收要点**

- `yarn typecheck`、多 root vitest（logseq 1066 + abstract-folder 26 + audio-player 19）、`yarn run build` 全链通过；部署主库成功，basedpyright 随 deploy 完整落位。

**边界（已被取代）**

- 2026-11-24 起工程统一 pnpm（REQ-BUILD-01），`yarn.lock` / `.yarnrc.yml` / `.pnp.cjs` 已移除；本章保留的是决策脉络与可迁移经验（unplug 四原则、类型面处理、SOP 演进），其中 yarn 专属命令与路径细节已过时，经验现沉淀于 skill `E:\HOME\Code\.agents\skill\myobsidian-yarn-pnp\SKILL.md`（部分条目随后续演进过时）。

**代表性提交**：`fdd31b05`。

---

## 23. 2026-10-18 会话需求与修复增补（补记）

> 本章补记 2026-10-18 会话（2027-01-02 整理）：混合代码编辑器注释区六项体验改造与库内外代码文件入口合流。两者都落在 logseq 模块的代码文件编辑链路上（features/codeDoc、editor/livePreview、blocks/fragmentEditor、views/hybridCodeEditor、views/ExternalCodeView、views/CodeDocView）。

### REQ-EDITOR-01（补充）混合代码编辑器注释区六项体验改造

**需求**（用户原话拆解）

- 代码混合编辑器注释时使用类思源文档编辑器；默认不显示大纲圆点；编辑器背景和代码编辑器一样；注释行号要正确显示；一个 `#` 号是注释标志，不要渲染成标题；编辑时手动添加或删除注释，编辑器要对应切换。

**实现**

- `toHybridRegions` 纯函数（`features/codeDoc.ts`）：文件切分为 text（注释）/code 区块，挂载与动态重切分共用同一种布局；连续代码行合并为单 code 区。
- `livePreviewConfig` Facet（`editor/livePreview.ts` + `editor/extensions.ts`）：codeComment 块以 `heading:false` 装配 live preview，注释行首 `#` 保持字面；`FragmentHost` 新增 `codeComment` 选项与 `suppressHeadingDecor` 实现（`blocks/renderHost.ts`）。
- 动态行号：`fileLineOf = 区起始行 + 前面各区行数漂移 + 区内偏移`，与保存后文件行号一致，编辑后实时漂移；注释区代码形态行号独立走 `noteFileLine`（不能用 `fileLineOf(anchorOf+n)`——把 note 行并进 Monaco 行序号再查区，跨 text 区必错位）。
- 动态重切分：失焦/片段提交/保存时比对布局（区数/kind/行数）自动重挂；行数守恒故视图状态可恢复；旧区形态按文件位置继承。Monaco 手敲 `# ` → 该行搬进注释区（区合并），注释区删掉 `#` → 行搬回 Monaco。
- styles.css：注释区背景 `--background-primary` 对齐 Monaco；大纲圆点默认 opacity 0、悬停/聚焦淡入 0.5（模块源与宿主根拼接版两处同步）。
- 顺手修复：`FragmentHost.commitViewNow` 未变更分支不补静态渲染——CM destroy 已移除编辑 DOM，Escape 退出后块内容永久空白；对齐 BlockEditorView 的无条件 `refreshBlockContent`。

**验收要点**

- tsc 0、vitest 1019/1019、构建通过；E2E 测试库 12 步 21 断言全过（部署指纹、背景一致 rgb 相同、圆点隐/显、gutter 真实行号与漂移、无标题装饰、右键切代码形态、加标记合并注释区、删标记搬回 Monaco、落盘与编辑器一致）。

**边界**

- 动态重切分只在失焦/提交/保存时触发，不打断正在敲字的编辑器。
- E2E 教训沉淀：无列表标记的连续行解析为**单个多行块**（非兄弟块），块内定位行必须键盘导航（Ctrl+Home/ArrowDown），点击块内容光标落点击点处；触发 Monaco 失焦用 `document.activeElement.blur()`（合并插件自制 tab 系统 view-header 不可见）；此前"首开渲染竞态/leaf 0×0"是动态建 leaf 无尺寸的连锁误诊，保留 workspace.json 恢复布局后几何全正常。

**代表性提交**：`d0143533`。

### REQ-EDITOR-01（补充）库内外代码文件入口合流

**触发**（用户反馈）

- 挂载（库外）代码文件打开的注释区还有大纲圆点等旧表现。

**根因**

- 两条打开入口走不同视图：库内代码文件（registerExtensions）走 `ExternalCodeView` 新混合引擎（六项改造全在这），挂载代码文件默认入口 `openInCodeDocView` 仍走旧混合视图 `CodeDocView`（无 hybridEngine）——体验分裂，非 CSS 失效（真实库 CSS snippet 不覆盖 block-bullet，styles.css 指纹一致）。

**修复**

- `openInCodeDocView` 改开 ExternalCodeView（带 content 预读），与库内代码文件同一条路。
- 右键「纯代码编辑器」入口 state 传 `hybrid:false` → `ExternalCodeView.hybridOverride`（该文件临时覆盖，头部按钮可切回）；`getState` 把覆盖随 state 持久化，布局恢复不退回设置默认值。
- `CodeDocView` 保留 registerView 仅供旧 workspace 布局恢复，不再是打开入口。

**验收要点**

- tsc 0、构建过、E2E 21/21 回归；BaiduSyncdisk 与 logseq-e2e-vault 双库部署。

**边界**

- 后续 2026-10-29（`393edc601`）ExternalCodeView 头部「切换为混合模式」按钮移除，混合默认仍由设置控制、`state.hybrid` 持久化不变（见第 16 章变更记录）。

**代表性提交**：`e9340622`。

---

## 24. 2026-12-10 Tine 页面属性 Obsidian 格式会话增补（补记）

> 本章补记 2026-12-10 会话（2027-01-02 整理）：Tine 页面属性写回 `.md` 的 Obsidian YAML 格式设置开关，以及 Rust 内核/桌面端按文件语法读写 YAML 前导与 `key::` 属性。

### REQ-TINE-03（补充）页面属性格式开关与双端读写

**需求**

- Tine 页面属性写回 `.md` 默认使用 Obsidian YAML frontmatter；Tine 自身设置页与 Obsidian「Tine 大纲编辑器」模块设置页都提供格式开关，设备偏好键 `tineEditor.pagePropertiesFormat`（`obsidian` 默认 / `tine`）。
- 模块侧（`modules/tine-outline-editor/src/properties.ts`）：`mergeProperties(original, saved, format)` 接受格式参数，`tine` 分支走 `preambleLines()`（属性块表达不了的键丢弃）；`normalizePagePropertyFormat()` 归一非法值。
- 宿主侧（`src/bridge.ts`）：`propertiesFormat` 选项，`pageDtoForSubmit`/`writeFile` 按格式折算；删除 `tine.journal-sections` 单行保留 `key::` 的特例，统一写 YAML `tine.journal-sections: true`（宿主 `graph.journalSections` 扫描正则同时认 `::`/`:`；内核 `markdown_facts` 索引 frontmatter 属性）。
- 两处入口同步：Tine 设置页（`tine-upstream/src/pagePropertyFormat.ts`、`Settings.tsx` files 分区、`settingDefinitions.ts`、`settings.ftl` en/zh-CN、`messages.gen.ts` 由 `i18n-gen.mjs` 生成）与插件模块设置页（`src/settings.ts` 下拉）。iframe→宿主走 `editor.prefs.patch`，宿主→iframe 走 `editor.prefs`（像 wideMode 一样回声抑制）。
- Rust 侧读写改用 Obsidian 语法：`crates/tine-core/src/page_properties_yaml.rs` 提供 YAML 头 ⇄ `key::` 前导转换（`preamble`/`fold`/`has_header`/`preamble_pairs`），覆盖标量、空值、flow/block 列表、引号项、`tags/aliases/cssclasses` 列表键；嵌套 map、块标量、带注释值、list of lists 不出现在前导里、原样留在文件；未改动保存字节级不变。
- `tine-store/src/model/obsidian_properties.rs` 在 `page_parse::page_dto` 读（YAML→前导给编辑器）与 `model::prepare_page_content` 写（前导折回原头）两个 DTO 边缘按文件自身语法检测，Logseq 页不动；`tine-core/src/page_header.rs` 的 `page_property_lines`/`header_alias_spellings` 先走转换，使 `(property …)` 查询、页级 tags、`alias:` 在 YAML 页可用。

**验收要点**

- `properties-format-probe.mjs` 20 项通过（含真实点击 Tine 设置页按钮切格式，以及 `tine` 模式矩阵：已有 YAML 头保持 YAML、无头页为 `key::`）；`tine-kernel-props-smoke.mjs` 无头内核 4 项（`tine.page` 断言 `pre_block` 为前导、嵌套 map / 带注释值不混入）；`properties-probe.mjs` 26 项通过，其 metadataCache 断言改为轮询（页面宿主直接写盘，Obsidian 缓存随 watcher 稍后刷新）。
- Rust 单测：`cargo test -p tine-core --lib` 875 通过（`page_properties_yaml` 13 条 + `page_header` 4 条），`cargo test -p tine-store --lib` 1738 通过（`obsidian_properties` 5 条，含真 Store 的 DTO 读 + 保存字节断言：未改动保存字节级不变、改 `status` 后写回原头且嵌套 map / 注释键保留）。
- 内核 release 重编并部署到测试库与主库（sha `286017e4…`）；新建页带 `alias::` 属性不丢（修复 `pre_block_for_disk` 在 `existing=None` 时吞前导的回归：`match existing { Some(has_header) => fold, _ => 原样 }`）。
- 用户最终确认的口径：「读写都用 Obsidian 语法和格式」指**文件与内核**（含桌面端）一律以 Obsidian YAML 读写；Tine 编辑器内部的属性面板/属性行仍用 `key::` 视图（Tine 前端唯一的属性模型），只作为显示与编辑层，写回磁盘仍是 YAML。

**边界/已知**

- 桌面端 Tauri 壳与常驻内核共用同一份 `tine-core`/`tine-store`：YAML 头的读写随内核 release 一并生效，桌面端无需单独实现；`pagePropertiesFormat` 偏好目前只由宿主桥接（TS `file.write` 路径）消费，Rust 写盘按文件自身语法决定。
- 常驻内核模式下已有 YAML 头的页面即使选 `tine` 也保持 YAML（内核按文件语法）；`tine` 只对无头新页/Logseq 页生效（`TODO-TINE-FMT-OPT`）。
- 属性块表达不了的键（嵌套 map、块标量、带注释值、list of lists）不进入编辑器属性视图，原样留在文件里；跨行 flow 列表、YAML 锚点/别名引用、`...` 文档结束符、带 BOM 的文件未做识别。
- Windows 下直接 `node scripts/i18n-gen.mjs` 不执行（`import.meta.url === file://${argv[1]}` 路径不成立），需 `node --input-type=module -e "import('./scripts/i18n-gen.mjs').then(m => m.generate())"` 手动跑。

**代表性提交**：主仓 `f54d9e326`（设置开关与写盘格式）、`5c960b5`（Rust 内核读写），Tine fork `2d32a88`（Rust 内核读写）。

---

## 25. 2026-11-23 插件社区、全局代理、设置复制与移动端包会话增补（补记）

> 本章补记 2026-11-23 会话（2027-01-02 整理）：社区页增强抽出为独立模块 `plugin-community`（GitHub 链接旁克隆/模板复制、评价数据片迁移）、设置页文字可选中复制、宿主全局代理与 `hostServices` 注入、pnpm 全量构建复核、v0.2.11 正式版发布，以及首个移动端专用包 `v0.2.11-mobile` 与 BRAT 安装口径。移动端构建后续演进（`MOBILE_BUILD` 精简包）见第 17 章与仓库 `scripts/mobile-*.mjs`。

### REQ-COMMUNITY-02 插件社区模块：克隆源码与模板复制

**需求**

- 社区页增强由 `plugin-market` 抽出并更名 `plugin-community`（显示名「插件社区」），`git mv` 保留文件历史；首次启动一次性把数据片 `modules['plugin-market']` 迁到 `modules['plugin-community']`，已有评价（reviews）随迁，旧键删除；已有 `plugin-community` 数据不覆盖。
- 社区市场弹窗详情页 GitHub 仓库链接旁新增操作区 `.lgp-pc-actions`（`data-lgp-repo` 记录 `owner/repo`），仅桌面端注入：
  - 「⚙ 克隆」：`git clone https://github.com/<owner>/<repo>.git` 到 `<克隆位置>/<仓库名>`；克隆位置在「插件社区」设置二级页配置；按 `<目录>/.git` 是否存在判定已克隆，已克隆时按钮显示「✓ 已克隆」并禁用；克隆中显示「克隆中…」且防重复点击；失败弹「克隆失败：…」通知，成功后重绘操作区。
  - 「复制」：克隆前禁用；克隆后可用，按模板复制插件目录，模板占位符 `{dir}`（插件目录）、`{repo}`、`{name}`、`{id}`，默认模板 `{dir}`；成功后 Notice「已复制：<dir>」。
- 详情信息区 `.community-modal-meta` 文字可选中（`user-select: text`），不继承 Obsidian 核心的 `user-select: none`。
- 模块设置二级页提供「克隆位置」「复制模板」两项，改动即时写入 `data.json`。
- 修复 `store` 的 `reviews` 浅拷贝跨实例共享（类字段显式 `{ ...DEFAULT, reviews: {} }`），避免测试与实例间污染。

**验收要点**

- 测试库 `E:/HOME/Local/logseq-e2e-vault` 真实 Obsidian（CDP）执行 `tests/e2e/_pc-vault-test.mjs` 6 项全过：插件加载、数据片迁移（1 条评价随迁且旧键消失）、设置页文字可选中、模块二级页设置落库（`cloneDir`/`template`）、社区弹窗注入与真实 `git clone` 成功 + 复制 Notice、详情 `meta` 区 `user-select: text`。
- 克隆产物 `<cloneDir>/<repoName>/.git` 在磁盘实际存在；克隆按钮 title 标注当前代理地址（若有）。

**边界/已知**

- E2E 驱动 `_*.mjs` 按仓库约定为本地探针，不入库。
- 搜索 `hotkeys` 的首张卡片不固定（曾为 pane-relief）；驱动优先点击 Hotkeys++，并从 `.lgp-pc-actions` 的 `data-lgp-repo` 动态推导期望目录，克隆等待上限 240s。

**代表性提交**：`a7070e0e`。

### REQ-UI-07 设置页文字可选中复制

**需求**

- 设置页宿主页、模块二级页与搜索结果容器（`.myobsidian-settings-page`）的文字可选中复制（`user-select: text`），说明文字 `.setting-item-description` 同样可选中。
- 按钮保持不可选（`user-select: none`），不改变点击行为与布局。

**验收要点**

- 测试库打开宿主设置页：`.myobsidian-settings-page` 计算样式 `user-select` 为 `text`，描述节点可选中，宿主介绍段正常渲染。

**代表性提交**：`4da50a5f`。

### REQ-HOST-06 全局代理与宿主服务注入

**需求**

- 宿主设置新增顶层 `proxy`（`MyObsidianSettings.proxy`，默认空字符串 = 直连），宿主设置页提供「代理」字段（placeholder `http://127.0.0.1:7890`），说明支持 http/https/socks5；改动即时保存到 `data.json`。
- `startModule` 向每个模块实例注入 `hostServices: { getProxy(): string }`（实时读取宿主设置，改动即时生效，无需重启模块）；接口 `HostServices` 定义在 `src/settings.ts`，模块经 `inst.hostServices` 读取。
- 插件社区克隆使用 `getProxy()`：有代理时每次克隆以 `-c http.proxy=<proxy> -c https.proxy=<proxy>` 注入 git（只影响本次 clone，不改全局 git 配置）；代理为空时直连；按钮 title 显示代理地址。
- 其他模块不受影响；未使用 `hostServices` 的模块保持原有行为。

**验收要点**

- 测试库宿主页真实填入 `http://127.0.0.1:7897` → `data.json.proxy` 落库；社区弹窗克隆按钮 title 含该代理；真实 `git clone` 经代理成功。

**边界/经验**

- 本机 Windows 上 git 经 7897 代理时 `schannel` 后端曾报 `failed to receive handshake`，命令行 push/clone 需加 `-c http.sslBackend=openssl`；插件侧不写死该参数。
- 本机实测仅 7897 在监听，常见端口 7890/10809/1080 未开；E2E 驱动通过 TCP 探测常见端口自动选代理。

**代表性提交**：`b2179681`。

### REQ-BUILD-01（补充）pnpm 全量构建链复核

**需求**

- pnpm 迁移（`44d5eb6e`：yarn PnP → pnpm@12.6.0，`pnpm-lock.yaml` 为准，pnpm 12 配置落 `pnpm-workspace.yaml`）后，根级 `pnpm build` 全量链（`scripts/build-parallel.mjs`：tsc 增量 ∥ icons→esbuild 并行，覆盖全部模块）必须可跑通，不能只验证 `build:fast` 单趟 esbuild。
- node:sqlite 类型问题以 `typings/node-sqlite.d.ts` ambient 声明兜底，修复 `index-core`/`md-editor` 5 处 TS2307；并在注释中更正根因为真实布局下的类型解析问题（`fcc592d2`）。

**验收要点**

- `pnpm build` exit 0：tsc exit 0、esbuild exit 0；仅既有 40 条 warning（direct-eval、Svelte a11y、sideEffects），无模块缺失或掉队。
- `pnpm typecheck` exit 0；`modules/plugin-community` 测试 9/9 通过。

**代表性提交**：`44d5eb6e`、`c43a92ff`、`fcc592d2`。

### REQ-HOST-04（补充）移动端专用包与桌面模块跳过

**需求**

- 首个移动端专用包基于 v0.2.11：`mobile/manifest.json` 使用同 id `obsidian-my-obsidian`、`isDesktopOnly: false`、版本 `0.2.11-mobile`；根桌面 `manifest.json` 保持 `0.2.11` 与 `isDesktopOnly: true`。
- `bootModule` 增加守卫：当 `Platform.isMobileApp` 且模块 `desktopOnly` 时，无论 `settings.modules[id].enabled` 是否由桌面同步为开启，一律跳过启动（记入 `bootlog`），不调用 Node/Electron API；桌面端 `Platform.isMobileApp` 恒 false，行为不变。
- 移动端包走独立版本线与发布渠道：annotated tag `v0.2.11-mobile`、GitHub prerelease，上传 `main.js`、`manifest.json`、`styles.css` 三个 Release 资产。
- BRAT 移动端安装口径（2027-01-02 核对 BRAT 2.2.0 源码）：BRAT 自身 `isDesktopOnly:false`（minAppVersion 1.11.4），可在移动端插件市场直接安装；Add beta plugin 填仓库 `alvisliu818/obsidian-my-obsidian`，**版本下拉必须明确选择 `v0.2.11-mobile`**——留 `Latest version` 会按 semver 解析到桌面 `v0.2.11`（`0.2.11` > `0.2.11-mobile`），拿到 `isDesktopOnly:true` 的 manifest 导致移动端无法启用。BRAT 从 Release 资产下载三件套。

**验收要点**

- `dist-release/mobile/` 三个资产与 GitHub Release 远端 digest（sha256）一致；`main.js` 含移动端守卫。
- 未做移动端真机逐模块验收（见 TODO-MOBILE-FULL）。

**边界/未实施**

- 当前 `v0.2.11-mobile` 基于从 v0.2.11 切出的独立 `mobile` 分支（提交 `d5a946b5`）。用户随后提出「能否只构建、不单独开分支」；可行方案为守卫合回 main、`mobile/manifest.json` 随 main 维护、tag 直接打 main commit，但截至本记录未实施（见 TODO-MOBILE-RELEASE）。
- 后续演进：仓库已引入 `MOBILE_BUILD` 构建模式（`vt`/`core`/`git-save`/`full` 等裁剪包，见第 17 章与 `scripts/mobile-vt-build-plugin.mjs`、`scripts/mobile-full-node-plugin.mjs`），并发布过 `v0.2.12-mobile`、`v0.2.13-mobile`（精简版只含 EasySync）；移动端 manifest 版本需单独升版。

**代表性提交/标签**：`d5a946b5`、`v0.2.11-mobile`（`17f91771`）。

### REQ-DELIVERY-06 v0.2.11 发布与主库部署

**记录**

- 版本 `0.2.10` → `0.2.11`（只改 `manifest.json`，`package.json` 保持 0.1.0）；提交 `83e8406b chore: 发布 v0.2.11`；annotated tag `v0.2.11`（`ef37878a`）。
- 推送：经本机代理 7897（`-c http.sslBackend=openssl`）推 `origin main`（`867aa914..83e8406b`，9 个提交）及 tag；远端 HEAD/tag 与本地一致。
- 部署：发布前重跑 `pnpm build`（exit 0）；`node scripts/deploy.mjs --vault "E:/HOME/BaiduSyncdisk" --only main.js,manifest.json,styles.css` 增量部署；三文件源/目标 sha256 一致，主库 manifest = 0.2.11。主库 Obsidian 运行时磁盘已更新但需重启加载新版。
- 独立副本 `obsidian/obsidian-ai-image-analyzer` 按约定未动。

**代表性提交/标签**：`83e8406b`、`v0.2.11`（`ef37878a`）。

---

## 26. 2026-11-30 – 2026-12-01 会话需求增补

> 本章补记 2026-11-30 至 2026-12-01 会话（2027-01-02 整理）：`find-unlinked-files` v1.11.0 作为模块并入、图片/视频/Office/代码/Notebook 自定义视图的活动文件修复、库记录本地时间与今日基线保护、块索引对 Markdown 图片/引用式/HTML/Canvas 的解析与反链面板合并。注：2026-12-08 索引内核迁入 Rust 后，链接与 Canvas 解析的实现位置以 REQ-INDEX-01 的 `markdown_facts.rs` 为准，本章保留行为口径与历史基线。

### REQ-VIEW-01 自定义文件视图的活动文件与反链联动

**需求**

- 所有承载库内文件的自定义视图（图片 `logseq-image`、视频 `logseq-video`、Office `logseq-office`、代码 `logseq-external-code`、Jupyter `jupyter-notebook-view`）必须继承 Obsidian `FileView`（`navigation=true`、`allowNoFile=true`），并暴露当前库内文件为 `view.file`。仅继承 `ItemView` 时，即使自定义 `file` 字段，宿主 `getActiveFile()` 仍返回空/旧文件。
- 打开文件、切换上一张/下一张时同步 `file`；同视图内换文件需补发 `file-open`，`setViewState` 路径由宿主发事件，避免重复。视图切到库外文件时 `file=null`。
- 外部挂载（external mount）指向库内子目录时（如主库 `260817` 的重叠挂载），绝对路径 `abs` 落在本库根目录下必须反查为库内 `TFile`；真库外文件仍按库外处理。覆盖 ImageView、VideoView、ExternalCodeView。
- 验收：打开图片/视频/Office/代码/Notebook 后 `getActiveFile()` 与 `view.file` 均指向当前文件，核心反链/出链与 `Linked references` 显示当前文件的引用而非上一份笔记；重叠挂载路径可被识别；库外文件不误报为库内。

**代表性提交**：`5624b4f0`、`c4082cba`、`537ca072`、`2844a7de`。

### REQ-LIFE-03 库记录时间显示与今日基线保护

**需求**

- 库记录 `at` 以 UTC ISO 存储，界面一律按本地时区 `HH:mm` 显示（记录行、摘要行、「今日库变化」基线标签），不得直接截取 UTC 字符串导致 GMT+8 下出现「12 小时制」错觉。
- `recordVaultChanges` 读取主快照失败（缺失/损坏/瞬时错误）时，不得按「首次记录」把当前库写成今日基线；应回退到 `vault-log-day-baseline.json` 做真实 diff，并保留旧基线。
- `refreshHomeViews` 对布局恢复期尚未初始化 `refresh()` 的占位视图做函数守卫；打点写盘成功不得因刷新抛错被误报为失败。
- 验收：构造主快照缺失 + 今日新增文件场景，打点后基线日期保持昨日、新增文件被识别、记录时间显示本地时间；life 单元测试覆盖 `localClockFromIso`。

**边界**：主库 2026-11-30 20:44 的基线已被旧逻辑覆盖，本地无历史副本，只能按当前快照 + 文件 mtime 一次性重建（记录补为 +256 新增 / ~3 修改），非原始精确 diff；后续记录恢复正常。

**代表性提交**：`f9e567b3`、`e2041e9c`。

### REQ-INDEX-03 块索引链接语法与 Canvas 解析

**需求**

- 块索引链接收集在 `[[wiki]]` 之外覆盖：Markdown 内联链接/图片（含未编码空格、嵌套括号、`<...>` 路径与尾部标题）、引用式 `[x][ref]` / `![alt][ref]` 与文件级定义、原始 HTML `img/a/video/audio/source/iframe/embed` 的 `src/href`；外部 URL、同页锚点、`mailto/data/obsidian` 跳过，`file:` / `app://local` 仍按 basename 匹配。
- `.canvas` 是块索引一等文件：`file` 节点贡献目标文件链接，`text` 节点按 Markdown 规则收集链接/标签/块引用，`group` 节点作为文本；损坏 JSON 当空文件；画布坐标与连线不索引。内存 `BlockIndex`、daemon `listMarkdownFiles/statFile`、客户端文件事件均纳入 `.canvas`；页面名归一将 `.md` / `.canvas` 视为同类扩展名（`[[board.canvas]]` 与 `[[board]]` 归一）。
- 派生 facts 语义或文件范围变化必须提升 `SCHEMA_VERSION` 触发整库重算（本会话经历 2→3→4）；`MyKernel.cjs` 必须与 `main.js` 一起部署。
- 反链面板：daemon 模式下块级结果走异步 `daemonIndex.backlinksTo`，再与宿主 `metadataCache.getBacklinksForFile` 的文件级来源按路径去重合并，覆盖 Canvas/图片/附件等非块级来源；异步返回需校验活动文件未切换。
- 验收：`ft-img01.png` 等 Markdown 图片链接、`file (1).png` 未编码空格、引用式链接、HTML `<img>/<a>`、`board.canvas` 引用均在块索引/反链面板出现；49 项索引单测通过。

**注**：2026-12-08 Rust 内核迁移后解析实现位于 `markdown_facts.rs`（REQ-INDEX-01），本节作为 JS 侧历史基线与行为验收口径保留。

**代表性提交**：`46098172`、`417528b4`、`ba3fc254`。

### REQ-UNLINK-01（补充）find-unlinked-files 模块并入

**需求**

- `find-unlinked-files` v1.11.0（Vinzent03，MIT）作为 `modules/find-unlinked-files` 模块并入，源码直连、零修改；`descriptor` 保留 `id=find-unlinked-files`、`manifest.version=1.11.0`、`migrateFrom=find-unlinked-files`（继承独立版 `data.json`），设置页由宿主截获内嵌。
- 保留上游 10 条命令、5 个 TS 源文件及 `NOTICE` 来源许可说明；模块源码纳入宿主严格 tsconfig。
- 验收：typecheck/build 通过；测试库 CDP 实测模块加载、设置页 14 项、10 条命令注册，运行 `find-unlinked-files` 生成输出笔记并清理。面板侧行为见第 17 章 REQ-UNLINK-01。

**代表性提交**：`59f46508`。

---

## 27. 2026-11-25 浏览器崩溃修复、虚拟树/编辑器修复与发布会话增补（补记）

> 本章补记 2026-11-25 会话（2027-01-02 整理）：内置浏览器对齐 `siyuan-plugin-browser` 当日知乎闪退/白屏/bad Mojo 三层修复并发布 v0.2.21；虚拟树移动端绘制窗口与 git 远端深层挂载修复；md-editor 块级原文保真；移动端 git-save 组合包恢复 breadcrumb 并发布 `v0.2.23-mobile-git-save`。

### REQ-BROWSER-01 内置浏览器：崩溃修复与原生扩展加固

**需求**

- 用户要求「Obsidian 版要跟 `siyuan-plugin-browser` 一样，只精简思源特有部分」。浏览器模块 `modules/browser` 对等实现思源 2026-11-25 全部 Chromium/Electron 层修复，只省略思源宿主特有部分（petal 目录、内核 `reloadPlugin` 广播、`syncignore`、`/api/file` 运行态存储；Obsidian `DataStore` 原有 800ms 防抖已等价覆盖）。
- **favicon 宿主侧抓取**：`WebviewController.loadFaviconAsDataUrl` 不再 `webview.executeJavaScript` 注入 guest 页内 `fetch + FileReader` 异步 IIFE（Electron 44 / Chromium 152 上真实页内网络请求回传会令整个宿主进程静默崩溃，无 WER/JS 退出栈）；改为 guest `webContents.session.fetch`（回退 `sessionFromPartition`），6s 超时、512KB 上限、按 `content-type` 生成 `data:<mime>;base64,...`，`page-favicon-updated` 与 `/favicon.ico` 兜底共用。
- **DOMContentLoaded 安全补发**：`cs-runtime.ts` 垫片在宿主注入晚到内容脚本的窗口期内临时拦截 `document.addEventListener`，把本插件脚本登记的 `DOMContentLoaded` 回调收进 `__obDomReadyCbs` 并立即恢复原函数；`extensionHost.injectDocumentEnd` 注入完成后调用 `__obFireDomReady` 直接执行回调。绝不向共享 `document` 派发合成事件（隔离/主世界共享 DOM，知乎 React 引导二次初始化会先显示后白屏）。
- **bad Mojo（reason 123 / unauthorized extension ID）三修**：① 原生扩展清单收敛 `neutralizeManifest`——普通扩展清空 `content_scripts`，带 `userScripts` 权限的扩展改为 `sy-noop-marker.js` 空注入 marker（`<all_urls>`、`document_start`、`all_frames`）完成 `ScriptInjectionTracker` 授权登记，首次改写备份 `manifest.orig.json`；② 新增 `backgroundShim.ts` 落盘 MV3 SW 垫片（版本哈希标记 + 尾标记换版剥离）：`chrome.alarms` 保活先按扩展自身 `manifest.permissions` 门控，无授权扩展不调用原生事件；包装 `chrome.userScripts.register` 把非法 `@match` 收敛为合法写法并记 `__obUsFixLog`；③ 新增设置 `autoFixScriptMatch`（默认 true、即时生效），`main.ts` 镜像注册到暴力猴前做同样收敛，SW 日志与镜像修复由宿主按脚本去重弹 Notice。
- **会话级原生 id**：`DataStore` 读写快照均剔除 `ExtensionRecord.nativeId`（会话重建/插件 reload 会变更，持久化会导致误判「已加载」而不重新 `loadExtension`），并做快照文本去重，内容未变不再写盘。

**验收要点**

- 模块与全仓 `pnpm exec tsc --noEmit --skipLibCheck` 通过；`vitest run --root modules/browser` 35/35 通过；`node esbuild.mjs production` 构建通过；新增 `backgroundShim.test.ts`、`cs-runtime.test.ts` 校验垫片可解析、权限门控、旧垫片剥离与不派发共享 DOM 事件。
- 首次启动会重写已装扩展的 manifest 与 SW 文件并清 SW 缓存重载一次；两库部署 bundle 均含 `__obFireDomReady`、`ob-bg-shim`、`autoFixScriptMatch`、`collectMatchFixLogs`。
- 未做 Obsidian 实机知乎崩溃/白屏复验（思源侧已 12 轮冷启动验证，此侧为架构对等实现）。

**边界/经验**

- TS/JSDoc 块注释里写 `*://**/*` 会因子串 `*/` 提前闭合注释造成大段语法错；注释中改用文字描述，字面量只放字符串或行注释。

**代表性提交**：`f8f7f97d`。

### REQ-VTREE-07 虚拟树：移动端绘制窗口与 git 远端深层挂载

**需求**

- **移动端展开文件夹后下方行消失**（用户实报 Android + git-save 组合包）：`findScrollEl` 不再依赖 `styles.css` 的 `[data-type="file-explorer"] .view-content.logseq-mount-panel` 放开 overflow（移动端 `data-type`/DOM 不同导致规则不命中、找不到滚动祖先、展开不重绘），改为直接认 `contentEl` 自身 + inline `overflow-y:auto`；根 `styles.css` 与移动端 `styles.css` 加不依赖 `data-type` 的兜底规则；`renderRows.paint` 在抽屉开合动画导致几何高度 0 时降级绘制前 400 行（`MOUNT_GEOMETRY_FALLBACK_ROWS`），不再 `band.empty()` 清空。
- **git 远端挂载深层子目录空白**（主库实报 `gitee://.../atguigu/import_process`）：`gitRepoApi.toNode` 的 `rel` 是「直接子名」，而 `MountNode.rel` 契约是「相对挂载根的完整路径」。新增 `accumulateGitChildRel(parentRel, childRel)` 在远端子项落地前累积父 rel；远端层异步返回后链式推进「已展开未加载」子层，修复冷启动 `reloadOpenLayers` 短路。

**验收要点**

- 移动端探针（自包含隔离 profile）：滚动容器识别、滚动重绘、展开后 `文件-00~29` 均绘制、几何归零画 250 行而非清空全过。
- 主库 CDP 只读验证：`import_process` 下 `base.py`/`main_graph.py`/`state.py`/`__init__.py`/`nodes`/`__pycache__` 全渲染；`remoteApi.test.ts` 新增 20 行单测。

**边界/经验**

- 虚拟树「状态树正确但 DOM `rowCount:0`」时，先 `scrollIntoView` 再查 DOM：行可能只是排在视口外（如 `spacerRect.top=1167 > contentH=822`），不要把「虚拟化只画视口」误判成数据没加载。
- 先验证再叠加：曾为追冷启动展开态恢复做过度设计反而破坏正常渲染，回退到最小两处改动即解决。

**代表性提交**：`6d441f64`、`9d1ba4bc`。

### REQ-EDITOR-01（补充）md-editor 原文保真——未编辑块逐字节保留

**需求**

- 用户实报保存自动去 `- `、删空格（Gitee diff 出现大量未编辑行变动），明确要求「不要动原文，真实修改了什么就修改什么」。
- `Block` 增加 `srcLines`（原文行）与 `srcSig`（语义快照 `blockSemanticSig`）；parser 在 `flushRaw`/`flushBare`/list item/soft line/props/fence（含 in-block fence、math、`consumeFenceBody`）各点逐行记录原文（bare 行用未 trim 的 `bareSrcBuf`）。
- `serializeBlock` 快路径：`srcSig` 匹配且 `srcLinesFaithful` 时直接吐 `srcLines`（children 递归），编辑过的块签名变化才走规范化。`srcLinesFaithful` 排除 parser 语义决策块（`TODO x`、`[]todo`、缩进层级错误），避免保真丢语义。`serializeCurrent` 预览覆盖恢复 `savedBare`/`savedMarker`/`savedTask`。

**验收要点**

- 真实文件 `notes/pages/掌柜智库.md` 往返 0 差异（此前 3644 字节中 10+ 行被规范化）；编辑单块仅目标行变动；md-editor 全套 1396 测试通过；新增 5 个 `verbatim-preserve.test.ts` 用例，4 个旧规范化期望用例相应调整（fence 改为原文 8 空格）。

**边界/经验**

- `serialize(parse(x))` 不再恒等于 canonical 形态，验收口径以「未编辑行逐字节保真、编辑行最小化改动」为准。

**代表性提交**：`c5225c6b`。

### REQ-HOST-04（补充）移动端 git-save 组合包：breadcrumb 恢复与块编辑器顶部空白

**需求**

- 用户实报移动端 md editor 顶部大片空白，并指示「breadcrumb 模块加上」。
- 根因两条：`scripts/mobile-vt-build-plugin.mjs` 的 `KEEP_CORE` 不含 `modules/breadcrumb`，`.bcn-bar` 无人渲染而自带 `.block-editor-breadcrumb` 被全局 CSS 隐藏；`.view-content:has(> .block-editor-container)` 只 flex 化未归零 padding，主题上 padding（移动端更大）裸露。
- `KEEP_CORE` 加 `/modules/breadcrumb/`，新增 `ENTRY.crumb` descriptor 并挂进 core/git-save 模块列表（只加 KEEP 不注册不会被 `bootModule` 启动）；根 `styles.css` 与 `modules/md-editor/styles.css` 给块编辑器 `.view-content` 加 `padding:0`（双写类压主题特异性）。

**验收要点**

- `MOBILE_BUILD=git-save node esbuild.mjs production` 产物含 `bcn-bar`/`bcn-item`/`renderLogseqBar`/`id:"breadcrumb"` 与两条 padding 归零规则；tsc 通过。
- 移动端包只产出 `main.js`，样式改动需手动同步进移动端 `styles.css`。

**代表性提交**：`7caee430`。

### REQ-DELIVERY-07 v0.2.21 桌面版与 v0.2.23-mobile-git-save 组合包发布

**记录**

- **v0.2.21**：`manifest.json` 0.2.20 → 0.2.21（`package.json` 恒 0.1.0）；提交 `12600249 chore: 发布 v0.2.21`；annotated tag `v0.2.21`；GitHub 直连推送 `origin main` 与 tag 成功（无需 7897 代理）。构建后 `node scripts/deploy.mjs --vault <库> --only main.js,manifest.json,styles.css` 增量部署至主库 `E:/HOME/BaiduSyncdisk` 与测试库 `E:/HOME/Local/logseq-e2e-vault`，三文件 sha256（`bba3af25`/`76b4a8ef`/`d871cdcc`）回读一致，需重启 Obsidian 加载。
- **v0.2.23-mobile-git-save**：汇总 `6d441f64`（移动端滚动）、`9d1ba4bc`（git 深层挂载）、`7caee430`（breadcrumb + padding）三轮修复，推 `origin/main` HEAD `7caee430`；annotated tag `v0.2.23-mobile-git-save` 与 prerelease 已发布，资产 4 个（zip + `main.js`/`manifest.json`/`styles.css` 散文件供 BRAT）。桌面 manifest `0.2.21` 不动。

**代表性提交/标签**：`12600249`、`v0.2.21`、`7caee430`、`v0.2.23-mobile-git-save`。

---

## 28. 2026-11-29 – 2026-11-30 会话需求增补

> 本章补记 2026-11-29 至 2026-11-30 会话（2027-01-02 整理）：Life 任务面板七件套与重复任务链路、时钟模拟表盘修复与库记录面板摘要清理、LMath 作为模块并入与布局调整、代码块运行输出（matplotlib 出图/缩放/高度设置/同级 sidecar 持久化）、自绘标题栏拖窗尺寸稳定与双击最大化。标题栏 JS 拖窗方案后续于 2026-12-01 被原生 PowerShell 窗口方案取代，本章保留需求演进与历史边界。

### REQ-LIFE-01（补充）任务七件套、重复规则与提醒

**需求**

- 任务面板支持：重复、提醒、看板/列表视图、子任务、备注、标签分组与筛选。
- 数据模型 `TaskItem` 增加可选字段 `status/tags/note/parentId/recurrence/reminder/spawnedId`；`done` 仍是完成唯一权威，`status` 由 `setTaskDone/setTaskStatus` 同步，视图不得直接写。
- 重复规则支持 `freq/interval/until` 以及按周几（`weekdays`，0=周一…6=周日）、按月号（`monthDays`，1–31）、按年月日（`yearDates`）。
- 截止日 `due` 可为空：无 `due` + 有 `recurrence` 时以 `createdAt` 本地日期为锚点；`taskDatesInRange/taskOccursOn` 供大日历、HOME 小日历与明细统一判断某天是否有任务；`taskReminderKey` 供提醒区分“今天是否周期点”，空 `due` 不得导致同日反复提醒。
- 重复任务完成时派生下一实例并用 `spawnedId` 精确记录，撤销完成回收；日历中勾选展开出的周期日时传 `anchorDate`，下一实例从该格日期推进，避免生成过期实例。
- 长历史任务查询使用 `skipRecurrenceCursor` 对 daily/weekly 按整周期快进，避免 2000 次迭代上限导致旧任务日历全空；月/年规则因月末钳制不做算术跳跃。
- 任务分组用 `nextTaskDate` 计算无 `due` 重复任务的下一次日期，任务行显示「下次 MM-DD」徽标，不再永远落到「稍后」。
- 提醒由 `main.ts` 独立 30s ticker 驱动（不受库记录开关影响）；到期弹 Notice 并写 `firedFor`，同周期不重弹。

**验收要点**

- `modules/life/src/taskModel.ts` 纯逻辑单测覆盖：`nextOccurrence`（月末钳制、闰年 2/29、until、周几/月号/年月日指定天）、`completeTask`（派生/回收/`anchorDate`）、`reminderDue/markReminderFired`、`canSetParent` 防环、`deleteTask` 删父提升子、`groupTasks`、`parseTags/collectTags/matchTagFilter`。
- 无 `due` 的「每周五」任务在后续周五格有圆点，周日创建不把当天算周五；长历史每日任务跨年查询仍能命中；无 `due` 21:00 提醒当天只弹一次；大日历与 HOME 小日历结果一致。
- 验证时 `pnpm exec vitest run --root modules/life` 全绿；`pnpm typecheck` 通过；主库/测试库 `main.js` sha256 一致。

**边界**

- 老 `data.json` 通过 `normalizeTask` 逐字段清洗，保持向后兼容；`recurrence` 非法字段丢弃。
- 重复规则铺日历仅用于未完成任务；已完成任务只在 `due` 显示，下一实例是独立记录，避免同周期双计。

**代表性提交**：`58b49406b`、`c51766b09`、`f6a8c3825`、`2ecefe6ca`、`478bf1c86`。

### REQ-LIFE-01（补充）时钟模拟表盘与库记录面板摘要清理

**需求与触发**

- 用户截图反馈：时钟「模拟表盘」数字歪斜、指针甩出表盘；大数字下方的秒数小字为 secdot 设计，不是缺陷。
- 用户询问库记录面板顶部「⏱ (未运行)」含义：该行源自 HOME 计时卡片的 `timerSummary` 运行态摘要（读 `store.settings.timerRun`，无计时或暂停即显示 `(未运行)`），与库记录、索引内核无关，且只随面板重绘更新、不秒级跳动。用户要求移除。

**修复**

- 刻度：`modules/life/src/views/clock.ts` 由 `rotate(i*30-60) translateY(-76)` 改为 `rotate(i*30) translateY(-76) rotate(${-ang}deg)`——去掉 −60° 整体偏转使 12 点回到正上，末尾抵消外层旋转让数字保持正立。
- 指针：根 `styles.css` 的 `.life-clock__hand` 由 `transform-origin: 0 0` 加负 `margin-top`（-48/-70，轴心落在表盘中心上方 48px）改为 `transform-origin: 50% 100%`（指针底边中点即表盘中心）。
- 库记录面板：`modules/life/src/views/vaultlog.ts` 删除 `timerSummary` getter、渲染中的 `runRow` 两行与 `formatDuration` 导入；`.life-home-rec-summary` 为 HOME/记录明细共用样式类，保留不动。

**验收要点**

- 模拟表盘 12/3/6/9 刻度位于正上/右/下/左，数字正立，指针绕表盘中心旋转。
- 库记录面板顶部直接进入日期筛选与「记录库变化」按钮行，不再出现 `⏱ (未运行)`；HOME 计时卡片不受影响。
- life 单测 91/91 通过；`pnpm typecheck` 通过；构建与双库部署 main.js/styles.css sha256 一致。

**代表性提交**：`f986e397`、`e4926310`。

### REQ-EDITOR-04 代码块运行输出：matplotlib 出图、缩放与持久化

**需求**

- Markdown 代码块（logseq 块编辑器与原生编辑器）运行 Python 时，`matplotlib` 图即使子进程为 headless（Agg）也要把图输出到运行结果面板。
- 运行输出图片可点击放大，支持滚轮缩放、拖拽平移、`1:1` 与 Esc/点背景关闭；输出高度支持两种模式：`auto` 自适应内容高度不滚动、`max` 最大高度加数值（默认 320px，80–4000）。
- 运行结果跨重启保留：按来源笔记落同级文件 `<笔记>.md.run-output.json`，不限制条数/大小、不淘汰；重载后不点运行也恢复文本与图片。
- 无 `sourcePath` 的片段渲染不落盘；重复运行/清除/代码指纹变化即删除旧条目。

**实现**

- 新增 `modules/code-editor/src/exec/pythonPlotHook.ts`：代码含 `matplotlib|pyplot|plt.` 时在用户代码前注入引导，强制 `MPLBACKEND=Agg`，替换 `pyplot.show` 为「保存当前所有 figure 为 PNG → stdout 输出 `<<<LGP_IMAGE:data:image/png;base64,...>>>` → close」，并 `atexit` 兜底一次（忘写 `show()` 也能出图）。
- 新增 `exec/runOutput.ts`：`parseRunOutput` / `stripRunImages` 把哨兵解析为文本+图片，`appendRunOutput` 挂载 `<img class="lgp-cb-run__img">`；复制按钮复制去哨兵纯文本；输出缓冲从 200KB 提到 2MB，避免截断大 PNG 的 base64。
- 高度设置落在 `settings.json`：`EditorSettings.runOutputHeightMode:'auto'|'max'`（默认 `max`）与 `runOutputMaxHeight`；`applyRunOutputStyle/refreshRunOutputStyles` 即时刷新已开面板并接入设置页与「重载」按钮。
- 新增 `exec/runOutputCache.ts`：按 `sourcePath` 维护 `<笔记>.md.run-output.json`（`{version:1, entries:{key:{output,exitCode,at,codeHash}}}`），每笔记内存 Map 读一次、`onExit` 写入；logseq 块按代码文本指纹 key，原生按状态键；`ensureState` 从缓存补水恢复面板。
- 图片放大浮层与图片样式写入根 `styles.css`（`.lgp-cb-run__lightbox*` 与 img `cursor:zoom-in`）。
- 修 `md-editor` 的 `enhanceCodeBlocks` 重启恢复冲突：`renderTree.ts` 跳过 `.lgp-cb-run` 内的 `<pre>`（及带 `lgp-cb-run__output` 类的 pre），否则输出会被二次包成代码块并 colorize，图片丢失/文本变 mtk span。

**验收要点**

- `code-editor` 单测（runOutput 解析/高度清洗等）通过；`pnpm typecheck` 0。
- 测试库 CDP：点运行得到 1 张 `img.naturalWidth>0`、无 Agg 警告；auto 模式 `maxHeight:none/overflow:visible/scrollHeight=clientHeight`；max(120) 模式 `maxHeight:120px/scrollHeight>clientHeight`；点图打开浮层、缩放、Esc 关闭。
- 整页 reload 后不点运行，文本+图片自动恢复；`<笔记>.md.run-output.json` 含 `LGP_IMAGE` 哨兵；探针笔记/缓存/设置收尾还原或删除。

**边界**

- 旧全局 `run-output-cache.json` 不再读写；历史缓存不迁移。
- 图片 base64 以 JSON 文本存放，文件体积会明显大于原始 PNG；暂不做压缩/清理。

**代表性提交**：`983b14d0b`、`5b13c9021`、`8352534c5`。

### REQ-HOST-05（补充）LMath 模块并入与纵向布局

**需求**

- LMath（MIT，v2.0.1）作为 `modules/lmath` 模块并入宿主：`descriptor.id="lmath"`、`manifest.version="2.0.1"`、`migrateFrom="lmath"`（继承独立版 `data.json`）、`desktopOnly:false`。
- 宿主通过 `require("../modules/lmath/main.js")` 惰性桥接上游已构建产物（失败仅丢该行，不影响宿主其他模块）；LMath 的 28KB 样式合并进根 `styles.css`。
- LMath 公式与图像改为上下排列，不再左右分栏：`.lmath-container` 纵向 flex、`.lmath-latex` 与 `.lmath-grafica` 各占 100% 宽、图像 `border-left` 改 `border-top`。
- 去掉加载成功 Notice（`LMath loaded successfully!`），避免每次启动打扰。

**实现**

- 新增 `scripts/merge-lmath-styles.mjs`（按 MARKER 幂等切段追加），构建宿主前先在上游构建并合并样式。
- `modules/lmath` 源码 + 已构建 `main.js` 全部随宿主 git 跟踪（不保留嵌套上游 `.git`）；之后 `llm-hub` 仍按旧约定不跟踪。
- LMath 源改动链：`modules/lmath` 内 `npm ci --proxy=http://127.0.0.1:7897 --https-proxy=...` → `npm run build` → `node scripts/merge-lmath-styles.mjs` → 宿主 `node scripts/build-parallel.mjs`；只改宿主 `styles.css` 不算完成。
- 布局：`ui/reparto.ts` 增加 `MODO_VERTICAL=true`，Motor/trig/vector 三分支的 `estrecho` 恒 false；`aplicarCajaPanel` 宽度 50%→100%。

**验收要点**

- 测试库 CDP：模块实例存在、`manifest.version=2.0.1`、设置页被宿主截获、CSS 规则加载；`_graph` 代码块渲染出 `.lmath-container` + canvas。
- 布局探针：`.lmath-container` `flex-direction` 为 column、无 `.lmath-estrecho`、panel 与 graph 均占满容器宽度、panelTop < graphTop、`border-top` 生效、无加载成功 Notice。
- 需重启/重载 Obsidian 生效。

**边界**

- 库外若同时安装独立 LMath，会争抢 `_graph` 等全局代码块名与 Lora 字体幂等，需要卸掉独立版；上游启动 Notice 已去除。
- 上游源码含 `.ttf` dataurl loader 与 mathjs，宿主不能直接 bundle 源码，只能 require 其产物；改 LMath 必须先在子仓构建。

**代表性提交**：`983b14d0b`、`3c90a61b9`、`1932be3ac`、`8352534c5`；Tine 外迁不涉及本节。

### REQ-WINDOW-01（补充）自绘标题栏拖窗与双击最大化（历史方案）

**需求**

- 开启「顶栏右键窗口菜单」后，左键拖拽标签栏空白区移动窗口，不得改变窗口宽高；菜单「移动/大小」支持鼠标跟随调整。
- 拖动要跟手：每帧使用最新鼠标位置、不滞后、不丢末尾位移；空白区双击最大化、再双击还原；标签本体与按钮不接管。
- 拖窗/双击只在主窗口生效，设置页/新窗口弹窗保持原生系统菜单。

**实现**

- `src/windowFrame.ts` 新增一次性 `sizeBias` 标定：Electron/Obsidian 在 DPR 1.5 下 `setBounds/setPosition` 传入宽度 W 后 `getBounds()` 返回 W+1，逐帧回写会每帧 +1px；改用「当前尺寸 - bias」作为固定输入，移动时不再回读宽度。
- `onMove` 合并为一个 mousemove 监听，先写 `lastMouse` 再调度 rAF；`applyMove` 用 `lastMouse` 而非旧事件对象；`onUp` 取消 pending rAF 后同步补调一次，末尾位移不丢；`onDown` 同时 `preventDefault + stopPropagation`，阻止原生拖窗并行改 bounds。
- `onDblClick` 捕获监听复用 `inBlank()`：最小化先还原；已最大化 `unmaximize`，否则 `maximize`。标签/按钮的双击仍交给 Obsidian。

**验收要点**

- 新虚拟桌面 `OBSIDIAN-DRAG-TEST`（`vdesk.py park`，`on_current=false / user_current_unchanged=true`）CDP 实测：连续两次拖窗 `1446×911 → 1446×911`，`dw=dh=0`；位置随鼠标正确移动；双击 `false → true → false`。
- `pnpm typecheck` 0；主库/测试库 `main.js` sha256 一致；主库需重载 Obsidian。

**边界**

- 本 JS 拖窗方案后续于 2026-12-01 `9bac98315` 被原生 PowerShell 窗口操作取代（最大化拖动还原、右键按住空白区拖窗、`SWP_NOSIZE` 等，见第 17 章 REQ-WINDOW-01）；本章保留的是尺寸偏移与跟手问题的历史根因，避免后续重复踩坑。
- 后台虚拟桌面会节流 rAF，e2e 探针需临时将 `requestAnimationFrame` 换成 `setTimeout` 才能覆盖真实前台路径；正式实现不做此替换。

**代表性提交**：`24389c336`、`0d74c38d3`、`63a706743`（后由 `9bac98315` 取代）。

---

## 29. 2026-11-24/25 会话需求与交付增补（补记）

> 本章节补记 2026-11-24 晚间至 2026-11-25 凌晨会话（2027-01-02 整理）：Monaco 滚动条样式设置、
> 标签页 ⋮ 文件操作与「打开方式」子菜单、Life 侧边导航面板、虚拟树新建无扩展名文件、
> 定位当前文件系列修复与移动端四条构建线；另含思源移动端 `require` 源码调研结论。

### REQ-EDITOR-01（补充）Monaco 滚动条样式设置

**需求**

- 设置页「代码编辑器（Monaco）」新增「滚动条样式」：`scrollbarStyle: 'custom' | 'native'`
  （默认 `custom` = 现有细圆角半透明观感；`native` = Monaco 自带默认贴边不透明）。
- 纯 CSS 开关：`native` 时 `document.body` 挂 `lgp-monaco-native-scrollbar`，
  `monaco.css` 追加两条高特异性覆盖（`body.<class> .monaco-scrollable-element > .scrollbar…`）
  撤掉美化规则的 4px 圆角 / 0.45 半透明 / 4px 内缩；不重建编辑器、不影响滚动行为。
- `applyScrollbarStyle()` 在模块 onload、首次 `createEditor`、`applyEditorSettings`（改设置/重载）三处落地，
  `disposeMonaco` 摘类；旧 settings.json 缺键回落 `custom`，非法值同回落；该键不进 `IEditorOptions`。

**验收要点**

- 测试库 CDP 实测：custom 滑块宽 6px、`opacity .45`、`left 4px`；native 14px 满宽贴右缘、`opacity 1`、radius 0；
  下拉切换即时生效并写回 settings.json；单测覆盖清洗/缺键/不进覆盖表。

**代表性提交**：`bf33bf74`。

### REQ-MENU-02 标签页 ⋮ 文件操作与「打开方式」子菜单

**需求**

- 库外文件标签页的 ⋮（`ItemView.onPaneMenu`，非 addAction）接入文件操作。ExternalCodeView 复用
  virtual-tree 的 `buildExternalPaneMenu`（重命名 / 删除 / 复制链接 / 复制绝对路径 / 同步到库 /
  在系统资源管理器中显示 / 用系统默认应用打开 / 在新窗口中打开 + 其他插件 `file-menu` 转发），
  另加「重新从磁盘加载」与 md 文件的混合/纯源码切换（`openWithExtras`）；重命名落盘后把未落盘缓冲
  写到**新路径**并更新视图状态/标题/面包屑。
- 新增 `addOpenWithSubmenu`：子菜单 = 视图应用内路由（`openWithExtras`）→（可选）系统默认应用与文件管理器 →
  `settings.openWithApps` 按 `openWithMatches` 过滤的自定义应用；`buildExternalPaneMenu` 支持
  `openWithExtras` / `extraItems` 两个视图钩子；`PaneMenuHost.openWithApps()` 透出 virtual-tree 同一份配置。
- ExternalBlockView / CodeDocView 的 ⋮ 只给安全项（打开方式子菜单 + 复制绝对路径）：内部编辑器持有 abs
  闭包，改文件身份的重命名/删除仍走面包屑右键完整链路。
- **空配置兜底（`6aa22267`）**：`openWithApps` 为空且视图未加条目时，子菜单以「用系统默认应用打开 /
  在文件管理器中显示」兜底——判空必须在跑完 `openWithExtras` 之后按子菜单实际条目数判断，
  不能只看回调是否存在；否则第三方 file-menu 转发的同名「打开方式」会被 LAST-wins 去重留下点不开的空壳。

**验收要点**

- 测试库 CDP：代码文件 ⋮ 含六类核心文件操作 + 「打开方式」（VS Code/Cursor/Typora/记事本）+ 重新从磁盘加载；
  配置 4 应用时子菜单仅 4 项（顶层系统项不重复）；空配置场景子菜单 2 项系统项可见；另两视图入口不抛异常（8/8）。

**代表性提交**：`a7fd7b3e`、`6aa22267`。

### REQ-LIFE-04 Life 侧边导航面板

**需求**

- 新增 `life-nav` ItemView：常用组（习惯/代办/任务/计划/计时）+ 更多组（HOME/库记录/时钟/倒数日/大日历/记账）
  共 11 项；点击调用 `openPanelInTab(viewType)` 在**主工作区标签页**打开对应面板——只复用主区已开的同类型叶
  （`leaf.getRoot() === workspace.rootSplit`），侧栏里的同类叶不复用，行为与老 `activatePanel`（首开右侧栏）解耦。
- 当前面板对应行随 `active-leaf-change` 高亮；ribbon `life-buoy` 左键开侧栏（`openNavSidebar` 左栏优先）、
  右键保留原面板菜单；新增命令 `open-life-nav`。

**验收要点**

- 测试库 CDP 8/8：命令注册、侧栏单叶、11 项两组、点「计划」「计时」均进主区标签页、重复点击复用同叶、高亮正确。

**代表性提交**：`0d6755d5`。

### REQ-VTREE-08 新建无扩展名文件

**需求**

- 新建文件弹窗（文件名 + 扩展名双输入）新增「无扩展名（Dockerfile、Makefile 等）」勾选：勾选清空并禁用
  扩展名框；手动清空扩展名框自动勾选；取消勾选恢复上次输入。
- 会话内记忆上次选择（模块级 `lastNewFileNoExt`），连续创建同类文件无需反复勾选；
  `newFileLastExt` 设置语义不变（只记非空扩展名），普通文件仍正常带扩展名。

**验收要点**

- 测试库 CDP 8/8：勾选创建 `Dockerfile`/`Makefile` 落盘无后缀、二次打开记住勾选、取消勾选恢复 `.md` 并创建 `notes.md`。

**代表性提交**：`4cf87cf1`。

### REQ-VTREE-09 定位当前文件

**需求**

- **多挂载候选统一评分（`features/revealTarget.ts`）**：同一文件同时命中内置库根与库外挂载
  （主库 `260817/.../STEP1.md` 双份）时，不再「先命中库内就 return」，而是收集全部候选、
  按父目录 loaded/open 评分优先**已展开/已加载**路径，同分按更具体的挂载根兜底；
  纯选择逻辑抽为 `pickRevealTarget` 便于单测。
- **优先策略可配置**：设置页「外部挂载 → 定位当前文件 → 多处命中时优先定位到」
  `revealPrefer: expanded（默认）/ vault / external`，清洗非法值回落 expanded。
- **恢复的库外标签页可定位**：workspace 恢复的 TExternalFile `getActiveFile().path` 是 `file:E:/...` 伪路径，
  旧逻辑拼出 `<库根>/file:E:/...` 全部挂载不命中；`activeAbsPath` 还原真实绝对路径，
  库内相对路径改由 `vaultRelFromAbs(abs)` 反查（验证 TFile 存在），不信任残留 TFile。
- **侧栏抢焦点后仍可定位**：点侧栏工具栏会把 activeLeaf 抢成面板，第二次点定位失效；
  `lastFileLeaf()` 按叶子 `activeTime` 兜底取回最近文件标签页（markdown / block-editor / 外部 abs 视图）。
- **图片/视频可定位**：`logseq-image`/`logseq-video` 加入 `EXTERNAL_ABS_VIEW_TYPES`；
  外部 abs 视图优先，库内候选改由 abs 反查——`getActiveFile()` 残留旧 TFile 不再污染候选。

**验收要点**

- 测试库：多挂载场景三种 `revealPrefer` 分别落到对应挂载行（7/7）；主库临时实例（不主动开文件、仅用恢复标签页）
  三种偏好均高亮 STEP2 文件且行可见；`logseq-image` 视图定位到图片行（主库 duck.jpg 实测）。

**代表性提交**：`f0308852`、`6bf103d2`、`da8ebaef`。

### REQ-BUILD-03 移动端四条构建线

**需求**

- `MOBILE_BUILD` 模式族（`node esbuild.mjs production` 前置环境变量，只产主 bundle、不动 daemon/lazy）：
  - `easy`：仅 EasySync，main.js 2.0MB；
  - `vt`：EasySync + 虚拟树，4.1MB；
  - `core`：EasySync + 虚拟树 + MD Editor + Code Editor，11MB；
  - `full`：全部模块，42MB——**真机闪退，弃用**。
- 产物输出 `dist-release/mobile[-vt|-core]`，manifest 版本 `0.2.20-mobile*`、`isDesktopOnly:false`，
  GitHub prerelease `v0.2.20-mobile` / `-vt` / `-core` / `-easy`。
- 全部模式共用：`src/mobile-node-stub.ts` 无害替身（electron/fs/path/os/child_process/sqlite/events/stream/zlib…）
  解析顶层 import，避免移动端加载时 `require("electron")` 抛错；`bootModule` 跳过 desktopOnly 模块。
- core 两个关键点：
  1. 保留真实 `codeFileView`（库内 `.py` 等扩展名的 CodeMirror 视图），stub 掉会落 empty 占位视图；
  2. 移动端无 Node `require`，`modules/code-editor/src/editor/lazyMonaco` 的全部引用
     （含 `./lazyMonaco` 短路径）别名到 `src/mobile-monaco-static.ts`，Monaco 静态进主 bundle，
     不再依赖 `lazy/monaco.js`；dataview 伪装成裸 `util` 的本地模块仍交回 `dataviewUtilResolver`。

**验收要点**

- 测试库临时安装实测：vt 7/7；core **移除 `lazy` 目录**后 8/8（四模块 booted、挂载面板可开、
  `.py` 走 ExternalCodeView 且 Monaco 实际挂载、monaco.css 注入）；easy 6/6（仅 easy-sync、无挂载面板命令）。

**代表性提交**：`bf6c4717`+`6cc131ea`（full）、`62250ab8`（vt）、`12437d05`（core）、`499269a1`（easy）。

### REQ-ARCH-02（补充）思源移动端 `require` 调研结论

**结论（源码实证：`siyuan/app/src/plugin/loader.ts`、`app/electron/window/windowPreferences.ts`、
`siyuan-android/.../MainActivity.java`）**

- 桌面主窗口 `nodeIntegration:true + contextIsolation:false` → `window.require` 为 Node require，
  桌面插件可以 `require("fs")`、懒加载 sidecar。
- Android 仅注入 `JSAndroid` JS 桥（`addJavascriptInterface`），无 require；iOS WKWebView 同理。
- 插件代码以 `(function anonymous(require, module, exports){…})` eval 执行：`require` 形参恒为函数，
  但只识别 `"siyuan"`（返回 `getAPI()`），其余键 `window.require?.(key)` → undefined。
- 推论：移动端 `typeof require === "function"` **恒真**，不能据此判 Node；判桌面查
  `typeof window.require === "function"`；`require("fs")` 不抛错而是返回 undefined，
  解构/调用时才炸——懒包/副作用 require 模式（如 `lazy/monaco.js`）在思源移动端同样不可用，
  必须静态进主 bundle 或按平台裁剪（与本项目 core 包的 Monaco 静态化同理）。

---


## 30. 2026-11-23 parent 属性挂载两处显示修复补记（补记）

### REQ-VTREE-10 parent 自动挂载与原位两处显示

**触发条件与用户反馈**

- 用户报障：`260817/16_尚硅谷RAG项目评估与优化/尚硅谷人工智能之知识库的评估与优化.md` "在虚拟文档树上看不到了"。
- 文件在磁盘上完好（41KB），头部带 `parent: [[/notes/大模型|大模型]]`，配置 `parentMountEnabled:true`。
- 用户拍板：**parent 自动挂载要有，原位置也要保留**（两处都显示），而非删除 frontmatter 或关闭父级挂载。

**根因**

- `vaultFs.vaultScanLayer` 的目录层对 `plan.floating` 命中的笔记执行 `continue`，把带 `parent:` 的笔记从真实文件夹列表**摘出**，只在父笔记（`notes/大模型.md`）名下作为虚拟子文档显示 → 用户在原目录找不到，误以为文件丢失。

**修复方式**

- `vaultFs.ts`：`vaultScanLayer` 目录层不再摘出 `floating` 笔记，原位保留；TFile 分支照常返回 `plan.childrenOf` 虚拟子行，两行 `rel`/`abs` 相同、指向同一真实文件。`ParentPlan.floating` 语义从"摘出"改为"额外多一处展示"，环成员不生成虚拟挂载但原位一直在。
- `mountPanel.ts`：新增 `findNodes(list, rel)` 返回所有同 `rel` 节点；`loadLayer` 的 vault 分支把子层挂到**全部**匹配行，避免链式 parent（同一笔记既是子又是父、两处各一行）下只有一行展开得出子层；`revealEntry` 删去 `revealParentMounted` 显示父链定位特判与方法，走普通 ancestors 路径落到原位行。
- `vaultParentMount.test.ts`：目录层用例改为"原位保留"，新增"原位行与虚拟子行 `rel`/`abs` 一致"用例。

**验收要点**

- 原位目录与父笔记名下同时能看到该笔记，打开/编辑指向同一真实文件；链式 parent 下两处同名行都能展开子层；"在树中定位"落到原位行。
- `vaultParentMount` 12/12、`virtual-tree` 全模块 326/326、`pnpm typecheck` exit 0、`pnpm build` exit 0；bundle 符号校验 `findNodes` 在、旧 `floating.has(child.path)` 摘出逻辑消失；`main.js`/`styles.css` 部署主库与测试库 sha256 一致（`b8ffb6c5`）。
- 边界：本次仅解决**库内单挂载**的两处显示；跨挂载副本的父级、属性、同步和删除语义仍属 `TODO-CROSS-MOUNT`（设计级待拍板）。
- 部署时主库 Obsidian 正在运行且无 CDP，需重启加载新 bundle；未跑 spawn 实机 e2e（测试库 `_spawn-9259.mjs` 会 `taskkill` 全部 Obsidian 进程，含用户主库），以单测与 bundle 符号校验为准。

**代表性提交**：`9bcf4f25`（main 分支）。

---


## 31. 2026-10-11 虚拟文档树懒加载、不截断与默认开关会话补记（补记）

> 本章补记 2026-10-11 会话（2027-01-02 整理）：用户提出四条需求——「插件默认不用数据库索引、虚拟文档树、不要截断」与「过滤设置可在设置页设置是否启用，默认不启用，即虚拟文档树挂载不过滤」。四条均落在外部挂载虚拟文档树上；当时代码位于 `obsidian-logseq` 仓，2026-10-12 起随模块收编进入本仓 `modules/virtual-tree/`，本节按当前代码路径记录。

### REQ-VTREE-11 外部挂载逐层懒加载、不截断与视口渲染

**需求**

- 打开挂载（尤其是盘符根目录）不得一次性扫描整块盘：`scan()` 只读根层，点击目录时才调用 `loadLayer(mount, rel, state)` 以 `scanExternal(dirAbs, { depth: 0 })` 单层读取、排序并挂到父节点下；`MountState.loaded` 记录已加载层，避免重复读盘（`modules/virtual-tree/src/panels/mountPanel.ts`）。
- 挂载树不截断：`scanExternal` 默认 `limit` / `depth` 由 `4000` / `12` 改为 `Number.POSITIVE_INFINITY`（`modules/virtual-tree/src/features/extFs.ts`）；`limit` / `depth` 参数保留，仅显式传值的调用方仍可能得到 `truncated`。防卡死职责由懒加载接管，因此"不截断"才安全。
- 元信息统计改为「已加载 N 文件 · M 文件夹」，不再报扫描总数——逐层填充时总数不可知，提前报总数会是假数字。
- 视口渲染：初版 `9fb9d5ad6` 为超过 500 行才扁平化 + 占位高度 + 只画可视区，小挂载沿用原全量 DOM；同日 `e8575fc9d` 移除 500 行分流，一律走视口渲染，面板自身滚动重绘，取消内层 420px 滚动盒，挂载头随树一起滚动；行高与 `styles.css` 对齐（当前 `MOUNT_ROW_HEIGHT = 25`、`MOUNT_OVERSCAN = 8`）。

**验收要点**

- 盘符根挂载瞬间打开；展开目录只触发一次 `readdir`，且重复展开不重复读取；超过 4000 条或深于 12 层的挂载不再出现截断提示。
- 树尾空白与内层滚动条消失；过滤关闭时不显示过滤痕迹（`279b31033`：元信息行不再列包含/排除正则，挂载编辑器以提示替代两个正则输入框，正则原样保留；文件行去掉 png / binary / 扩展名等类型标注，已链接 / 空 / 已固定保留）。

### REQ-VTREE-12 挂载过滤默认关闭与设置页开关

**需求**

- 设置页「外部挂载」新增「启用挂载过滤」开关（`mountFilterEnabled`，默认 `false`；`modules/virtual-tree/src/types.ts`、`src/settings/tab.ts`）。
- 关闭时虚拟文档树挂载不过滤、显示全部内容，且不显示过滤痕迹；各挂载自己的包含/排除正则原样保留，开启即生效，无需重填。
- `mountPanel.ts` 过滤判定统一读取 `settings.mountFilterEnabled !== false`：关闭时使用空过滤器，开启后才按各挂载 `include` / `exclude` 编译；切换开关后立即 `refreshMounts()` 并重绘设置页。

**验收要点**

- 默认或缺少键时挂载不过滤，正则输入保留；开关来回切换即时生效且不丢正则；设置清洗缺省回落 `false`。

### REQ-INDEX-04 SQLite 数据库索引默认关闭

**需求**

- `sqliteIndexEnabled` 默认值由 `true` 改为 `false`（`modules/md-editor/src/types.ts`，旧仓同源 `src/types.ts`）。关闭的只是 SQLite 二级索引/缓存，内存 `BlockIndex` 保留——块引用与反链依赖它；需要 SQL 控制台或大库查询时可在设置页手动开启。
- 虚拟树索引补录入口在 `sqliteIndexEnabled === false` 时不再调用 `indexTargetsNow`。

**验收要点**

- 默认启动不额外建立/写 SQLite 索引，块引用、反链、挂载浏览仍正常；开启后索引链路可用。

**验证与交付（历史边界）**

- 同轮 913 个单元测试全绿（58 文件），`tsc` 与构建通过，产物部署测试库 `E:\HOME\Local\logseq-e2e-vault`。
- E2E 套件因 `tests/e2e/iter2.spec.ts` 末尾多余 `});` 导致整个套件解析失败（0 用例），已由 `5466ef11e` 删除多余行修复；全量 E2E 的 10 项失败经 `git revert` 基线对比确认**全部预先存在**，与本轮四条改造无回归。
- 测试库启动过程中曾误开正式库 `E:\HOME\BaiduSyncdisk`：打开哪个库由 `%APPDATA%\obsidian\obsidian.json` 的 `open:true` 决定，命令行参数与 APPDATA 隔离均无效，已有实例时单实例锁导致并发启动失败；正式库产生的 `notes/broken-*.md` 三个文件及 `data.json` / sqlite 改动按用户决定**保留**，未清理。
- 同轮 `382431974` 补记旧仓 `CHANGELOG.md` 的 `[Unreleased]`；旧仓与 `CHANGELOG.md` 已在后续模块收编中退役，需求口径以本文件为准。

**代表性提交**：`9fb9d5ad6`、`279b31033`、`e8575fc9d`、`5466ef11e`、`382431974`（旧 `obsidian-logseq` 仓提交，历史已嫁接至本仓）。

---


## 32. 2026-11-28 浏览器模块对齐思源 0.3.14 与 v0.2.27 发布（补记）

> 本章补记 2026-11-28 会话（2027-01-02 整理）：用户要求「参考 `E:\HOME\Code\siyuan\siyuan-plugin-browser` 新的几个提交，更新浏览器模块」，随后要求「新建虚拟桌面测试，但不要切换过去」与「推送打 tag」。工作落在本仓 `modules/browser/`（思源 `siyuan-plugin-browser` 在 2026-11-28 发布了 0.3.14，本仓浏览器模块是它的 Obsidian 适配版，沿用既有约定「跟思源一样，只精简思源特有部分」）。

### REQ-BROWSER-02 浏览器模块对齐思源 0.3.14：菜单关闭 / 隐藏高亮 / 气泡开关 / 扩展目录与 ID 固化

**需求**

- **移植范围**：对照 `siyuan-plugin-browser` 2026-11-28 的系列提交（`01fe5d0`、`b25adfd`、`dcc08fd`、`1bd4ee8`、`4bb164b`、`9e995c3`、`df226a3`、`162bc8c`、`2d2076a`、`0e96d7b`，对应 0.3.14），在 `modules/browser/src` 做等价实现。思源内核特有的「标注文档来源/创建时间置顶」（`01fe5d0`，源于 kernel `insertBlock` 不带 `previousID` 会插到文档最前的竞态）不移植——Obsidian 侧标注笔记是 `adapter.append` 追加写文件，元信息天然在最前。
- **菜单关闭链**：`browser/contextMenu.ts` 新增插件菜单单例 `trackBrowserMenu(menu)` / `closeActiveBrowserMenu()`（Obsidian 的 `Menu.hide()` 生效，`close()` 已弃用留作兜底）；宿主 `document` 捕获阶段监听 `contextmenu` 与 `pointerdown`（点在菜单 DOM 外才关）兜底；`showWebViewContextMenu`、`BrowserTab.showAnnotationMenu` / `showMenu` 打开新菜单前先关旧菜单并登记。`BrowserTab` 在 `<webview>` 元素上捕获 `context-menu`（Electron 事件）与 `contextmenu`（DOM 事件）——guest 文档的事件不会冒泡到宿主 document；`rebuildWebview` 时解绑旧 webview、绑新 webview，`dispose` 时解绑。
- **页内左键关菜单（Obsidian 适配）**：实测 Obsidian 的 `<webview preload>` **不执行**（`document.documentElement.dataset.obPreloadRan` 为空、`window.__obIpc` / `__obsidianBrowserPreload` 未定义），思源的 preload → `sy-guest-mousedown` IPC 通道照搬无效。实际生效通路：`assets/annotationScript.js` 捕获阶段左键 `mousedown` → `console.log("[ob-guest-mousedown]")` → `WebviewController` 的 `console-message` 监听（模块既有 `[ob-us-request]` GM 通道同款）→ `closeActiveBrowserMenu()`。仅左键发送（对齐思源 `2d2076a`）：右键 `mousedown` 与 Electron `context-menu` 有竞态，会把刚弹出的右键菜单立刻关掉，右键关闭旧菜单交给 webview 的 `context-menu` 链路。`browser/preload.ts` 与 `WebviewController` 的 `obsidian-browser-guest-mousedown` IPC 分支仍保留（preload 恢复执行即可用），当前为休眠路径。
- **隐藏/显示高亮**：页内 CSS 新增 `html.sy-ann-hl-hidden` 规则（`mark.sy-ann-hl` / `.sy-ann-hl-off` 背景透明、`.sy-ann-rect` 隐藏，不动锚点属性、批注小字与标注笔记）；`window.__syAnnSetHlVisible(v)`；`AnnotationController.toggleHighlights(webview, show?)`（`browser/context.ts` 接口同步补声明）；工具栏 ✎ 菜单新增「隐藏高亮 / 显示高亮」，打开菜单时读页面 `document.documentElement.classList.contains('sy-ann-hl-hidden')` 决定文案。
- **选区气泡开关**：`BrowserSettings.showAnnBubble`（默认 `true`，旧配置按 `!== false` 兼容）；`annotationScript.js` `__syAnnInit(items, showInline, showRemove, showBubble)` 第 4 参 + `window.__syAnnSetBubbleVisible(v)`（关掉立即 `hideBubble()`，`mouseup` 跳过弹泡）；`AnnotationController.applyBubbleVisibility(show?)`；`onPageReady` 注入第 4 参；设置页「网页标注」新增「选中文字显示标注气泡」开关，`main.ts` 保存设置时热回刷。
- **页面右键常驻标注**：`contextMenu.ts` 去掉 `if (params.selectionText)` 门禁，始终显示标注项——有选区「标注选中文字」，无选区「标注此页」；`BrowserTab.annotateSelection("")` 无选区时回落 `annotation.create(webview, url, title, {})` 页面级标注；「摘录所选内容」仍只在有选区时显示。
- **扩展数据目录可放库外**：`BrowserSettings.extensionsDir`（默认 `""` = 库内 `.obsidian/plugins/obsidian-browser/extensions`）；`ExtensionHost` 构造注入 `getSettings`，根目录改为 getter（`~` 展开 + `path.resolve`），新增 `extensionsRoot()`；设置页「Chrome 扩展」新增「扩展数据目录」输入框 + 「选择文件夹…」（`utils/electron.ts::pickFolder` 走 `@electron/remote` `dialog.showOpenDialog`）+「应用并迁移」按钮（输入框只暂存，点按钮才写回设置，避免换根中途触发重载）；`ExtensionHost.migrateExtensionsDir(target)` 校验目标不与当前目录互相包含、目标同名项冲突拒绝，`unloadAllNativeExtensions()` 先全卸，逐项 `renameSync` 迁移（EXDEV/EPERM/EACCES 退化 `cpSync` + `rmSync`），失败反向回滚。
- **扩展 ID 固化（manifest.key）**：新增 `extensions/crxKey.ts`：`extractCrx3PublicKey`（CRX3 头偏移 12 起解析 field 2/3 → `AsymmetricKeyProof.public_key` DER）、`extensionIdFromPublicKey`（SHA256 前 16 字节 nibble→a-p）、`generateManifestKey`（无原始 CRX 的旧安装生成 RSA-2048 SPKI 公钥 base64，私钥丢弃）、`injectManifestKey`（写 `manifest.json` 与 `manifest.orig.json`，幂等）。`installFromFiles` 接受 `{crx, edgeId}`：写盘后 `pinCrxKey` 注入公钥并把原始 CRX 存到 `<root>/download/<dir>.crx`；`installFromEdgeAddons` 记录 `ExtensionRecord.edgeId`。
- **换 ID 时的扩展存储迁移**：`ensurePinnedIds(root, oldIds)` 按 `download/<dir>.crx` 取商店公钥（无则生成）→ 计算新 ID → 旧 electron id 与新 ID 不同时 `migrateExtensionStorage(oldId, newId)`：复制 `Partitions/<partition>/Local Extension Settings/<id>` 与 `IndexedDB/chrome-extension_<id>_0.indexeddb.*`（目标已有 >4KB 数据不覆盖，空 LevelDB 几百字节视为空）。`unloadAllNativeExtensions()` 返回 dir→旧 electron id 映射（必须在清 `nativeId` 前抓住，否则搬不了存储）并轮询 `session.getAllExtensions()` 到空（`removeExtension` 同步返回、异步卸载，不等就 `loadExtension` 会复用旧实例、得到路径派生旧 ID）。迁移成功后 `clearNativeRuntime` 清一次运行时，避免新旧 ID 两个实例同挂 session。

**验收要点**

- 模块 `tsc -noEmit -skipLibCheck -p modules/browser/tsconfig.json` 与全仓 `tsc`（`node node_modules/typescript/lib/tsc.js -noEmit -skipLibCheck -incremental -tsBuildInfoFile .cache/tsc-noemit.tsbuildinfo`）通过；`vitest run --root modules/browser` 39/39 通过（新增 `crxKey.test.ts` 4 例：CRX3 公钥提取 + 商店 ID 派生、非 CRX 拒绝、生成 key 为合法 SPKI DER 且不含私钥、inject 幂等）；`node esbuild.mjs production` 通过，产物含 `sy-ann-hl-hidden`、`ob-guest-mousedown`、`__syAnnSetBubbleVisible`、`extensionsDir`、`toggleHighlights`、`migrateExtensionsDir`。
- 测试库实测（隔离 profile + CDP 9259；窗口停在 `OBSIDIAN-DEBUG` 虚拟桌面，`created`/复用均 `on_current=false`、`user_current_unchanged=true`，用户当前桌面未切换；探针 `_probe-browser-sync.mjs`、`_probe-browser-menu2.mjs`、`_probe-browser-extmigrate.mjs`，仓库根 `_*.mjs` 已 gitignore）：`__syAnnSetHlVisible(false/true)` 翻转 `sy-ann-hl-hidden`；关 `showAnnBubble` 后选中文字 + `mouseup` 不出气泡、打开即弹；打开标注菜单后页内左键 `mousedown` → 菜单从 DOM 移除，右键 `button=2` 不关；扩展目录迁出（`E:/HOME/Local/ob-ext-test`）再迁回库内：manifest 出现 `key`、`nativeId` = 公钥派生 ID 且迁回后不变、旧 ID 下的伪造 storage（8KB）已复制到新 ID、迁移后 session 仅剩新 ID；测试后测试库恢复原状（仅原 `Violentmonkey-2.50.0-g1a4` 目录，无 `ob-ext-test` 残留）。
- 部署：`node scripts/deploy.mjs --vault <库> --only main.js` 至测试库 `E:/HOME/Local/logseq-e2e-vault` 与主库 `E:/HOME/BaiduSyncdisk`（main.js 43,477,097 B）；发布时再以 `--only manifest.json` 把两库版本号升到 0.2.27。

**边界/经验**

- Obsidian 侧没有可用的 `<webview preload>` 通道（与思源相反），guest→宿主只能走 `console-message` 桥或宿主 `executeJavaScript`；页内 mousedown 关菜单只对 http/https 页面（`annotationScript` 注入范围）生效，错误页等 `data:` 页没有该脚本。
- `migrateExtensionsDir` 成功路径不自己触发重载，由调用方写设置后 `save()` 触发 `syncNativeExtensionLoads`（此刻旧根已搬空，提前重载会加载失败）；失败回滚路径才自行 `onChange` 重载。
- 原生扩展 ID 在 Obsidian 里由目录绝对路径派生（未打包），这是「搬目录导致暴力猴脚本消失」的根因；钉 key 后 ID 与路径解绑：带 CRX 的安装直接用商店公钥（与商店 ID 一致），无 CRX 的旧安装生成 RSA 公钥（只求稳定）。
- 迁移时「卸载是异步的」与「清 nativeId 前先抓旧 ID」两处都踩过：前者导致首轮迁移后仍以旧 ID 加载，后者导致 storage 根本没迁。

**代表性提交**：`1162b724`。

### REQ-DELIVERY-08 v0.2.27 发布

**记录**

- 版本：`manifest.json` 0.2.26 → **0.2.27**（`package.json` 恒 0.1.0，无 `versions.json` 变更）；提交 `2d92af5e chore: 发布 v0.2.27`；annotated tag `v0.2.27`（消息「浏览器模块对齐思源 0.3.14：菜单关闭 / 隐藏高亮 / 气泡开关 / 扩展目录与 ID 固化」）。
- 推送：远端为 `ssh://git@ssh.github.com:443`；本次走代理 `http://127.0.0.1:7897`（`git -c http.sslBackend=openssl -c http.version=HTTP/1.1 -c http.proxy=... -c https.proxy=... push`）：`3e4a4548..2d92af5e main -> main`、`[new tag] v0.2.27 -> v0.2.27`；`ls-remote` 复核 `refs/heads/main = 2d92af5e`、`refs/tags/v0.2.27 = 3d716cd`（annotated tag 对象）。只打 tag、未建 GitHub Release。
- 部署：`node scripts/deploy.mjs --vault <库> --only manifest.json` 把主库与测试库的 manifest 升到 0.2.27（main.js 仍是本轮验证过的同一份，版本号改动不影响代码，未重新构建）。

**代表性提交/标签**：`2d92af5e`、`v0.2.27`。

---


## 33. 文档维护规则

1. 新增用户可见功能时，在对应需求编号下补充“需求描述”和“验收要点”，并在变更记录表追加提交。
2. 修复用户明确反馈的问题时，记录触发条件、根因、修复方式、验证方式和代表性提交，避免后续回退。
3. 架构决策发生变化时，保留旧决策的适用边界，不直接删除历史结论；例如“不能完整复刻思源内核”与“可以外挂 Kernel 做桌面增强”并不冲突。
4. 需求文档只记录已确认或已落地的能力；讨论中的方案、未拍板的设计和已知风险放入“遗留待办与风险”，不得写成已完成。
5. 若本文件与代码、`README.md` 或模块设计文档冲突，以当前代码和最新用户明确指令为准，并立即修正文档。
