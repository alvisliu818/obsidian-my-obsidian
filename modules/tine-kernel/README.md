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
| `open` | `vault` | 打开库并建图，返回 `ms` / `warmMs` |
| `status` | — | 是否已打开 |
| `meta` | — | 完整 `GraphMeta`（`json` 字段），含全部由 `config.edn` 读出的图配置 |
| `config.set` | `key` + `value`（JSON 任意值）/ 布尔键也接受 `enabled` | 调用 `tine_graph_features::config` 的原生 setter 写 `logseq/config.edn`，重开库后返回新 `meta` 与 `result` |
| `backlinks` | `name` | 完整 `RefGroup[]`（`json` 字段） |
| `unlinked` | `name` | 未链接引用 |
| `page` | `name`,`kind` | 单页正文（`PageSource::View`） |
| `inventory` | — | 页面清单 `{rev,entries,unreadable}` |
| `roundtrip` | — | 全库 parse→serialize 往返一致性统计 |
| `write` | — | 引擎对「由文件构建的共享图」会拒绝 |
| `save` / `append` / `reload` | — | 内核自有存储的写入与重读 |
| `exit` | — | 退出 |

错误统一 `{"ok":false,"error":"..."}`，内部错误用 `Debug` 格式化（`StoreError` 没有 `Display`）。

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

写回仍是 `Tine 前端 → file.write → vault.modify`，宿主是唯一落盘方；写完会调内核 `reload`，让反链和清单立刻跟上。内核不直接改 Markdown 文件；它只写 `logseq/config.edn`（图配置）并重开自己的 `Store`。

## 许可

上游 `tine-store` / `tine-core` / `tine-graph-features` 为 **AGPL-3.0**。本仓库分发时若包含这些源码（vendor 或 submodule），整体须遵守 AGPL-3.0：保留版权声明、提供完整对应源码、网络服务用户可获取源码。
