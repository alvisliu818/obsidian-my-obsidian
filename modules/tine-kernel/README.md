# tine-kernel

Tine 的 Rust 图内核：把 `tine-store` 的 `WholeGraph` 放进一个常驻进程，让 Obsidian 里的 Tine 视图按需取图，而不是每次打开都把整库快照推进 iframe 里重建。

## 上游依赖

图引擎不是自己写的，直接复用 Tine 上游 crate：

| crate | 作用 |
| --- | --- |
| `tine-store` | `WholeGraph`、页面读写、事务 |
| `tine-core` | 文档模型 `PageKind::Journal / Page`、`parse / serialize_with` |
| `tine-graph-features` | `inventory_wire`、`graph_read_wire::{backlinks,unlinked_refs}`、`page_read_wire` |

- 上游仓库：`E:\HOME\Code\tine\tine`
- 版本：`v0.10.0-beta.2`
- commit：`1ea923cec4a43e4aeaec9e15bd8482d5278dbf08`（与 `vendor/tine/UPSTREAM.md` 一致）

不采用的历史方案（留档）：

1. vendor 进仓库（把 `crates/tine-store`、`crates/tine-core`、`crates/tine-graph-features` 复制到 `vendor/`，`Cargo.toml` 改相对路径）；
2. 改成 git submodule 指向上游 commit。

## 构建

```powershell
cd modules/tine-kernel
cargo build --release
# 产物：target/release/tine-kernel.exe
```

产物需要放到 Obsidian 插件目录（与 `main.js`、`manifest.json` 同级），宿主才找得到。

## 运行形态

```
tine-kernel.exe --stdio [--tray]
```

- 没有 `--stdio` 时是「一次性打开库并打印耗时」的探针模式；
- `--stdio` 走行协议，一行一个 JSON 请求、一行一个 JSON 回复；
- `--tray`（Windows）额外起托盘图标：提示文字显示当前服务的库名，右键可用；
- 宿主通过环境变量 `TINE_PARENT_PID` 传入自己的进程号，托盘里的「退出 Obsidian」用它精确关闭宿主。

## 协议

| op | 参数 | 说明 |
| --- | --- | --- |
| `ping` | — | 判活 |
| `open` | `vault`，可选 `appData` | 打开库并建图；同时启动原生 `PageHost`（`appData` 默认 `<vault>/.tine-kernel`），返回 `ms` / `warmMs` / `host` |
| `status` | — | 是否已打开；`host` 表示 PageHost 是否在运行 |
| `meta` | — | 完整 `GraphMeta`（`json` 字段），含全部由 `config.edn` 读出的图配置 |
| `config.set` | `key` + `value`（JSON 任意值）/ 布尔键也接受 `enabled` | 调用 `tine_graph_features::config` 的原生 setter 写 `logseq/config.edn`，返回新 `meta` 与 `result` |
| `resolve` | `name`,`kind` | 解析页面路径 id（PageHost 打开前补 `path`） |
| `backlinks` | `name` | 完整 `RefGroup[]`（`json` 字段） |
| `unlinked` | `name` | 未链接引用 |
| `page` | `name`,`kind` | 单页正文（`PageSource::View`） |
| `inventory` | — | 页面清单 `{rev,entries,unreadable}` |
| `roundtrip` | — | 全库 parse→serialize 往返一致性统计 |
| `write` | — | 引擎对「由文件构建的共享图」会拒绝 |
| `save` / `append` / `reload` | — | 内核自有存储的写入与重读；PageHost 运行时 `reload` 跳过 |
| `host.windowReloaded` | — | 新建 PageHost 会话，返回 `{session,nextId}` |
| `host.open` | `session`,`id`,`path`,`name` | 由 PageHost 打开页面；返回 `Opened` 或 `PageRefusal` |
| `host.submit` | `session`,`id`,`key`,`dto`,`version`,`resolve`,`kinds` | 提交页面；返回 `{ok,refusal}` |
| `host.move` | `session`,`id`,`source`,`receiver`,`kinds` | 跨页移动块 |
| `host.discard` / `host.close` | `session`,`id`,`key` | 丢弃/关闭页面持有 |
| `host.delete` / `host.deleteFile` | 页面名或文件路径 + 期望版本 | 删除页面/文件，走 `tine_graph_features::pages` |
| `host.wait` | `session`,`needs`,`boundMs`,`departure` | 等待发布/离开，返回 revisions、`false`、`{refused}` 或 `null` |
| `host.saveNow` / `host.owed` / `host.draftsRetry` | 见宿主 RPC | 立即保存、欠账查询、草稿重试 |
| `exit` | — | 退出 |

错误统一 `{"ok":false,"error":"..."}`，内部错误用 `Debug` 格式化（`StoreError` 没有 `Display`）。

## PageHost

`open` 成功后，内核在常驻进程里启动 Tine 的 `tine_store::PageHost`（`DraftOwnership::Owned`），
页面缓冲、版本、冲突、草稿、删除和落盘都只有它一个写方。PageHost 的 `appData` 由宿主传入
（插件目录下的 `kernel-data`），`graph_id` 用 vault 真实路径的稳定哈希。

- **mail 事件**：PageHost 的回包与主动推送以一行 `{"event":"page-mail","mail":<PageMail>}`
  从同一 stdout 写出；事件与请求回包共用一把 `Mutex<Stdout>`，不会交错。
- **页面读取**：`host.open` 走 PageHost，页面 DTO 的 `pre_block` 保留磁盘上的 YAML 原文。
- **页面写入**：`host.submit` / `host.move` 直接写 vault 里的 Markdown，宿主不再参与页面写盘。
- **删除**：`host.delete` / `host.deleteFile` 复用 `tine_graph_features::pages` 的期望版本检查。
- **配置**：PageHost 运行时 `config.set` 只把新值补进 `meta_json` 缓存，不重开 `Store`
  （重开会拆掉 PageHost）；`reload` 在 host 运行时直接跳过。

`config.set` 的 `key` 覆盖 Tine 前端 `backend.ts` 的全部图配置写入面：

`favorites`（可带 `page`）、`default_home`、`preferred_workflow`、`timetracking_enabled`、
`show_brackets`、`enable_tooltip`、`doc_mode_enter_for_new_block`、`logical_outdenting`、
`guide_announced`、`preferred_format`（`md` / `org`）、`journal_title_format`、`default_journal_template`、
`default_page_template`、`start_of_week`。

## 托盘菜单

```
状态 | 页面清单(inventory) | 往返检查(roundtrip) | 重载(reload)
—— 分隔线 ——
退出内核 | 退出 Obsidian | 退出 Obsidian 和内核
```

- 前四项用同一份二进制、同一套协议自执行（`--stdio` 起短命子进程，喂 `open` + op + `exit`），所以与 CLI 行为一致；
- 「退出 Obsidian」用 `taskkill /PID <宿主>`，**不带 `/F`**，让宿主自己保存布局；
- 「退出 Obsidian 和内核」在关宿主之后再摘图标并结束内核；
- 看门线程每 10 秒用 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, pid)` 检查宿主，宿主没了就自行退出，避免孤儿进程。

## 宿主侧接线

插件里的两个设置（Tine 大纲编辑器设置页）：

- **图改由常驻 Rust 内核提供（实验）**：`kernelGraph`，打开后 `snapshot` 返回空图，页面/反链/未链接引用/清单改走内核 RPC；
- **内核随 Obsidian 启动**：`kernelAutostart`，打开后在 `onLayoutReady` 后 1.5s 静默拉起内核并打开当前库。

写回走 `Tine iframe → page.* RPC → 内核 host.* → tine_store::PageHost → Vault`：Markdown 页面的
打开、保存、移动、删除、等待和草稿都由内核的 PageHost 执行，宿主不再用 `file.write` 写页面正文。
内核只写 `logseq/config.edn`（图配置）和 PageHost 的 `appData`，不改其它文件。

## 许可

上游 `tine-store` / `tine-core` / `tine-graph-features` 为 **AGPL-3.0**。本仓库分发时若包含这些源码（vendor 或 submodule），整体须遵守 AGPL-3.0：保留版权声明、提供完整对应源码、网络服务用户可获取源码。
