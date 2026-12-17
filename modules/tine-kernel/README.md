# tine-kernel

Tine 的 Rust 图内核：把 `tine-store` 的 `WholeGraph` 放进常驻索引内核，让 Obsidian 里的 Tine 视图按需取图。Tine 的全部 RPC 都走同一个进程的 HTTP 面，旧的 `--stdio` 行协议已删除。

## 上游依赖

图引擎不是自己写的，直接复用 Tine 上游 crate：

| crate | 作用 |
| --- | --- |
| `tine-store` | `WholeGraph`、页面读写、事务 |
| `tine-core` | 文档模型 `PageKind::Journal / Page`、`parse / serialize_with` |
| `tine-graph-features` | `inventory_wire`、`graph_read_wire::{backlinks,unlinked_refs}`、`page_read_wire` |

- 上游仓库：`E:\HOME\Code\tine`（fork：`ssh://git@github.com/alvisliu818/tine.git`）
- 版本：`v0.10.0-beta.2`
- 源码基线：`ec5b6c7943bf7f3ef6a59643b45762eefa1c08b4`；fork 本地同步提交 `ea83447`（含 Obsidian iframe 的 5 个集成补丁）
- 源码在仓外 `E:\HOME\Code\tine`，不随主仓提交；`tine-kernel` 通过相对路径直接引用

### Windows 大小写补丁

`E:\HOME\Code\tine` 的源码已经包含该修复（`same_canonical_path`）；Windows 上目录名大小写不敏感：图根存在 `Logseq` 时，Tine 对配置目录 `logseq` 的 canonical 校验会误判为逃逸图根，打开/保存图谱时报 `logseq directory escapes graph root: "logseq"`。修复让 canonical 比较在 Windows 上折叠大小写并忽略尾部斜杠；Linux/macOS 仍按字节精确比较。

`patches/0001-windows-managed-dir-case.patch` 保留为历史补丁；如果以后同步到不含该修复的上游基线，再应用它：

```powershell
cd modules/tine-kernel
git -C ../../../../tine apply ../tine-kernel/patches/0001-windows-managed-dir-case.patch
cargo build --release
```

不采用的历史方案（留档）：

1. vendor 进仓库（把 `crates/tine-store`、`crates/tine-core`、`crates/tine-graph-features` 复制到 `vendor/`，`Cargo.toml` 改相对路径）；
2. 改成 git submodule 指向上游 commit。

## 构建

```powershell
cd modules/tine-kernel
cargo build --release
# 产物：E:\HOME\Code\tine\.obsidian-build\tine-kernel-target\release\tine-kernel.exe
```

产物需要放到 Obsidian 插件目录（与 `main.js`、`manifest.json` 同级），宿主才找得到。

## 运行形态

```
tine-kernel.exe <graph-dir> [--keep]                 一次性打开库并打印耗时

tine-kernel.exe --index --db <file> --vault <dir> --http [--tray] [--obsidian-exe <path>]
```

- `--index` 常驻索引内核：HTTP RPC + SSE，`TineRuntime` 与索引写面同进程；
- `--tray`（Windows）额外起托盘，菜单见下；
- `--obsidian-exe` 供托盘「打开 Obsidian」使用；
- 不再接受 `--stdio`，Tine 客户端与索引客户端都只连 HTTP。

## HTTP 协议

| 端点 / op | 说明 |
| --- | --- |
| `GET /ping` | 判活，返回 proto 2 / pid / vault / dbPath |
| `GET /events` | SSE：`hello`、`changed`、`progress`、`page-mail`、`quitApp` |
| `POST /shutdown` | 优雅停机；部署换血用 |
| `POST /api/:op` | 请求/应答，统一 `{ok,data}` 或 `{ok:false,error}` |

Tine 客户端使用 `tine.` 前缀：

| op | 参数 | 说明 |
| --- | --- | --- |
| `tine.ping` | — | Tine 协议探针，返回 `protocol:1` |
| `tine.open` | `vault`，可选 `appData` | 打开库并建图；同时启动原生 `PageHost`（`appData` 默认 `<vault>/.tine-kernel`） |
| `tine.status` / `tine.meta` | — | 开库状态 / 完整 `GraphMeta` |
| `tine.config.set` | `key` + `value`（JSON 任意值）/ 布尔键也接受 `enabled` | 调 `tine_graph_features::config` 原生 setter 写 `logseq/config.edn`，返回新 `meta` |
| `tine.resolve` / `tine.page` | `name`,`kind` | 解析页面 id / 单页正文（`PageSource::View`） |
| `tine.backlinks` / `tine.unlinked` | `name` | 完整反链组 / 未链接引用 |
| `tine.inventory` | — | 页面清单 `{rev,entries,unreadable}` |
| `tine.reload` | — | 重开图；PageHost 在跑时跳过 |
| `tine.host.windowReloaded` | — | 新建 PageHost 会话，返回 `{session,nextId}` |
| `tine.host.open` | `session`,`id`,`path`,`name` | 由 PageHost 打开页面；返回 `Opened` 或 `PageRefusal` |
| `tine.host.submit` | `session`,`id`,`key`,`dto`,`version`,`resolve`,`kinds` | 提交页面；返回 `{ok,refusal}` |
| `tine.host.move` | `session`,`id`,`source`,`receiver`,`kinds` | 跨页移动块 |
| `tine.host.discard` / `tine.host.close` | `session`,`id`,`key` | 丢弃/关闭页面持有 |
| `tine.host.delete` / `tine.host.deleteFile` | 页面名或文件路径 + 期望版本 | 删除页面/文件，走 `tine_graph_features::pages` |
| `tine.host.wait` | `session`,`needs`,`boundMs`,`departure` | 等待发布/离开，返回 revisions、`false`、`{refused}` 或 `null`（在 runtime 锁外执行，长等待不阻塞其它 op） |
| `tine.host.hold` | `hold`（布尔，默认 true） | 手动保存 hold：开启时脏页只留在 PageHost 内存不自动落盘，`host.saveNow`（显式保存/barrier）与宿主停止仍会写盘 |
| `tine.host.saveNow` / `tine.host.owed` / `tine.host.draftsRetry` | 见宿主 RPC | 立即保存、欠账查询、草稿重试 |
| `tine.close` | — | 释放图与 PageHost |
| `tine.linkfile.create` | `page`，可选 `path`/`block`/`text`/`title`/`record` | 后台侧生成 `.tinelink`（默认落点是目标页旁边的同名文件）；`block` 指定块时文件名带 `--<块 id>`，`text` 写进 `blocktext=` 方便前端提示；`record:true` 顺手把位置写进页面属性 `tine-link-paths`（保留其它键与注释） |
| `tine.linkfile.verify` | `paths`（库内相对路径或绝对路径） | 批量核对位置是否还在，返回 `{checked, missing}` |
| `tine.hotkeys` | `enabled`（总闸，可选）、`linkEnabled` / `linkBlockEnabled`（两个独立开关，可选）、`link`/`linkBlock`（`Ctrl+Alt+L` 这种写法） | 分别开关并改组合键：解析后存配置，再把消息投给托盘窗口线程重新注册（注销必须与注册同线程）；回 `{ok, enabled, linkEnabled, linkBlockEnabled, trayReady, link:{accel,registered,error}, linkBlock:{…}}`，被占用时 `error` 写明原因 |

索引面 op（`sync`、`rebuild`、`turbo`、`upsert`、`delete`、`query`、`stats`、`props*`、`extSearch` 等）见 `docs/kernel-rust-migration.md`。

## PageHost

`tine.open` 成功后，内核在常驻进程里启动 Tine 的 `tine_store::PageHost`（`DraftOwnership::Owned`），
页面缓冲、版本、冲突、草稿、删除和落盘都只有它一个写方。PageHost 的 `appData` 由宿主传入
（插件目录下的 `kernel-data`），`graph_id` 用 vault 真实路径的稳定哈希。

- **mail 事件**：PageHost 的回包与主动推送以 SSE `page-mail` 广播，不再写 stdout；
- **页面读取**：`host.open` 走 PageHost，页面 DTO 的 `pre_block` 保留磁盘上的 YAML 原文；
  `tine.pageByPath` 按物理路径读 DTO，同名 basename / 同名 `title` 时不会落到另一个 owner；
- **页面写入**：`host.submit` / `host.move` 直接写 vault 里的 Markdown，宿主不再参与页面写盘；
- **删除**：`host.delete` / `host.deleteFile` 复用 `tine_graph_features::pages` 的期望版本检查；
- **配置**：PageHost 运行时 `config.set` 只把新值补进 `meta_json` 缓存，不重开 `Store`
  （重开会拆掉 PageHost）；`reload` 在 host 运行时直接跳过。

`config.set` 的 `key` 覆盖 Tine 前端 `backend.ts` 的全部图配置写入面：

`favorites`（可带 `page`）、`default_home`、`preferred_workflow`、`timetracking_enabled`、
`show_brackets`、`enable_tooltip`、`doc_mode_enter_for_new_block`、`logical_outdenting`、
`guide_announced`、`preferred_format`（`md` / `org`）、`journal_title_format`、`default_journal_template`、
`default_page_template`、`start_of_week`。

## 托盘菜单（`--index --tray`）

```
打开 Obsidian | 增量索引
生成文档链接文件        Ctrl+Alt+L
链接到笔记里的块…       Ctrl+Alt+K
—— 分隔线 ——
退出内核 | 退出内核并退出 Obsidian
```

- 菜单右侧的加速键是**当前配置**（插件设置里改了就跟着变；某一项关掉时只把那一项显示「未启用」，另一项仍显示组合键）；
- 动作直接在进程内锁 `IndexWriter`：打开走注册表/`obsidian://open`，增量索引 `sync()` 后广播 `changed`；
- 两项链接动作不自己写文件，只把 `obsidian://tine-block-link?op=create|pick-block` 交给前台 Obsidian，
  由插件决定落点（当前 md 或最近页面）并写 `.tinelink`；
- 全局热键用 `MOD_CONTROL|MOD_ALT|MOD_NOREPEAT` 注册在托盘窗口线程上；两个子开关分别决定是否注册对应项，组合键由插件设置决定，
  改一次就「注销旧的 + 注册新的」，格式错或组合键被别的程序占用会在返回值里说明；
- 「退出内核」直接结束进程；「退出内核并退出 Obsidian」先广播 `quitApp`，10 秒后退出；
- 托盘提示显示 `索引内核 · 库名`。

## 宿主侧接线

插件里的设置（Tine 大纲编辑器设置页）：

- **图改由常驻 Rust 内核提供**：`kernelGraph`，页面/反链/未链接引用/清单走 HTTP RPC；
- **内核随 Obsidian 启动**：`kernelAutostart`，打开后在 `onLayoutReady` 后静默拉起内核并打开当前库。

写回走 `Tine iframe → page.* RPC → 内核 host.* → tine_store::PageHost → Vault`：Markdown 页面的
打开、保存、移动、删除、等待和草稿都由内核的 PageHost 执行，宿主不再用 `file.write` 写页面正文。
内核只写 `logseq/config.edn`（图配置）和 PageHost 的 `appData`，不改其它文件。

## 许可

上游 `tine-store` / `tine-core` / `tine-graph-features` 为 **AGPL-3.0**。本仓库分发时若包含这些源码（vendor 或 submodule），整体须遵守 AGPL-3.0：保留版权声明、提供完整对应源码、网络服务用户可获取源码。
