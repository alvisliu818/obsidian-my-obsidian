# 索引内核迁移到 Rust（tine-kernel）

> 2026-12-08 完成。`MyKernel.cjs` 已从构建、部署、客户端和运行路径删除；
> 统一索引由 `modules/tine-kernel` 的单个 Rust 进程承担，协议仍是 proto 2。

## 1. 架构

```
Obsidian 渲染进程
  ├─ md-editor / file-props / unified-search / dataviewBridge
  │    └─ HttpTransport → tine-kernel.exe --index
  │         └─ 127.0.0.1:<随机端口>  HTTP RPC + SSE
  └─ Tine 视图（同一 HttpTransport /api/tine.*；PageHost 在内核进程内）

tine-kernel.exe --index
  ├─ rusqlite 打开同一个 unified-index .sqlite（WAL、busy_timeout）
  │    ├─ 读面：stats / query（14 个查询名）/ props* / dv*
  │    ├─ 写面：sync / rebuild / turbo / upsert / delete / setExt /
  │    │        extSearch / setConfig / vacuum
  │    └─ Markdown/Canvas 解析：markdown_facts.rs；SQL 物化：index_write.rs
  ├─ Tine Store / WholeGraph / PageHost（tine_runtime.rs）
  ├─ /ping /api/:op /events(SSE) /shutdown
  ├─ discovery（与旧内核同路径、同字段）
  └─ 托盘：打开 Obsidian / 增量索引 / 退出内核 / 退出内核并退出 Obsidian
```

## 2. 已迁移到 Rust

- **SQLite 读面**（`src/index_db.rs`）：直接打开旧 `.db`，不导数据。
  `stats`、`query`（`getById`、`withIds`、`blocksByPath`、`tagsByPath`、
  `allTags`、`backlinksTo`、`refsToBlock`、`allCards`、`supertags`、
  `supertagInstances`、`tasksByMarker`、`fts`、`scan`、`nameSearch`）。
- **写入面**（`src/index_write.rs`）：独立写连接 + `Arc<Mutex<IndexWriter>>`，
  与读连接分离；`sync/rebuild/turbo` 不再阻塞 UI 查询。
  扫描隐藏目录、`.md/.canvas`、2MB 上限、`indexIgnore` 黑白名单/正则；
  FTS5 `blocks_fts/ext_fts`、`eff_refs`、`cards`、`supertags` 物化。
- **解析器**（`src/markdown_facts.rs`）：旧 `fileFacts.ts` 的 Logseq outline、
  `TODO/DOING/DONE`、`key:: value` 块/页属性、frontmatter、软换行、code fence、
  `$$` math、`#tag`、`[[wiki]]`、Markdown 内联/引用式链接、HTML `src/href`、
  `((uuid))`、`#card`、Canvas 节点、`bkeyOf`、UTF-16 code unit FNV-1a。
- **文件属性**（`file_props` 权威表）：`propsSet/Delete/List/Query`。
- **Tine 全量 HTTP**：`TineRuntime` 在索引内核进程内提供 `/api/tine.*`
  （open/page/backlinks/host.* 等全部前端 op），PageHost 事件走 SSE；`TineKernel`
  已删除 `--stdio` 子进程与回落，`main.rs` 的旧 stdio 服务端整体移除。
- **Dataview**：`modules/tine-kernel/src/dataview.rs` 原生复刻
  `CachedMetadata` + `parsePage`，写路径随主索引同事务生成 `dv_pages`；
  `dvPage` 按 `(version, mtime, size)` 校验新鲜度，`dvPages`/`dvPrune`/
  `dvRecreate` 全部走 Rust，不再调用 dataview JS worker。版本戳
  `DV_PARSE_VERSION = "0.5.70"`。`sync` 会为块索引未变但 `dv_pages`
  缺失/过期的存量 md 批量补页（升级后首轮一次性回填，之后按 mtime/size
  增量）。旧 daemon 的行虽然 `version` 相同，但没有 `meta.dv_impl=rust-v1`
  标记，`sync` 会视为 stale 重写；`dvRecreate` 只清旧版本/旧实现的行，
  保留当前 Rust 行，避免 `reinitialize` 把全部页面重新落回 worker。
- **ext 域**：`setExt` 落 `meta.ext_list`、`sync_ext` 按 mtime/size 门控写
  `ext_files/ext_fts`、30 分钟周期重扫、`extFtsEnabled` 热切换。
- **生命周期**：`open`（setConfig exe/注册表 + `obsidian://open?vault=`）、
  `hostQuit`/`exitAll`（SSE `quitApp` 广播）、`close/shutdown`。
- **托盘**：`--index --tray` 复用原生 Shell_NotifyIcon 窗口，动作直接调用
  进程内 `IndexWriter`，不再 spawn 第二个 `--stdio` 内核。
- **HTTP/SSE**：`changed`、`progress`、`hello`；`/shutdown` 供部署换血。
- **客户端**：`HttpTransport` 只 spawn `tine-kernel.exe --index --http`；
  `DaemonClient` / `file-props` 无 Node 回落；`esbuild.mjs` 不再产出
  `MyKernel.cjs`；deploy 清理旧 `MyKernel.cjs/node_modules/traybin` 并部署
  `tine-kernel.exe`；release extras 同步。

## 3. discovery 文件名必须逐字对齐

客户端 `kernelApi.ts#kernelSlug` 的规则：

```
basename 去扩展 → 非 [A-Za-z0-9_.-] 替换为 _ → 去首尾 _
再拼全 dbPath 的 FNV-1a32（8 位 hex）→ kernel-<clean>-<hash8>.json
```

例：`E:/HOME/Runtime/logseq-e2e-vault/unified-index/E__HOME_Local_logseq-e2e-vault-c9833d.sqlite`
→ `kernel-E__HOME_Local_logseq-e2e-vault-c9833d-53aa28c5.json`。

Rust 侧必须用 **UTF-16 code unit** 跑同一个 FNV-1a（路径含中文时与 JS
`charCodeAt` 等价），且保留 `dbPath` 原始分隔符/大小写。

## 4. 复现测试

```powershell
node tests\tine-kernel-smoke.mjs "E:\HOME\Local\logseq-e2e-vault"

E:\HOME\Code\tine\.obsidian-build\tine-kernel-target\release\tine-kernel.exe --index --http `
  --db "E:\HOME\Runtime\logseq-e2e-vault\unified-index\E__HOME_Local_logseq-e2e-vault-c9833d.sqlite" `
  --vault "E:\HOME\Local\logseq-e2e-vault" --idle-exit-ms 0

Invoke-WebRequest "http://127.0.0.1:<port>/api/stats" -Method Post `
  -Headers @{"x-kernel-token"=$token} -ContentType application/json -Body '{}'
```

测试库 Obsidian 只应出现 **一个** `tine-kernel.exe --index`，没有
`MyKernel.cjs` 子进程、没有第二个 `--stdio` 内核。fixture 逐表对拍（旧内核
与 Rust）在 `E:\HOME\Runtime\kernel-rust-fixture`：

- files 2 / blocks 8 / props 4 / tags 3 / links 3 / refs 1 / cards 1；
- `files/blocks/props/tags/links/refs/page_props/eff_refs/cards` 逐行一致；
  `supertags props_json` 仅对象 key 顺序不同，解析端无影响。

测试库全量 `rebuild`：files 321 / blocks 8209 / tags 84 / links 921 / refs 6 /
page_props 26 / effRefs 9213 / cards 0 / supertags 14，`ftsEnabled:true`。
旧库 blocks 8138 不是正确基线：逐文件对拍把 71 个差额定位到 8 个文件，
全部是旧解析器丢块——7 个文件在顶层代码围栏后未 `flushRaw`，把后续正文
吸进围栏只保留首行；`2026-09-26.md` 的列表内 `$$` 被当顶层 raw 块，
吞掉闭合符后的 3 个兄弟列表项。Rust 保留这些正文，聚合
tags/links/refs/page_props 与旧库一致；二次 `sync` 为
`added 0 changed 0 removed 0 unchanged 321`，证明 mtime/size 门控稳定。

Dataview 原生解析对拍：旧 daemon 的 `CachedMetadata + parsePage` 输出为
oracle，Rust `dataview.rs` 逐页比较 frontmatter/headings/sections/listItems/
links/embeds/tags/fields/day 等全部字段。890 个 md 文件（测试库全量 321 +
`.logseq-editor`/ops-backups/node_modules 备份）字段级 **0 差异**。对拍时旧
解析器按 LF 语义运行——它在 CRLF 文件上会漏列表项，Rust 的行为是修正。
`cargo test` 7 passed；`pnpm test:kernel` 19 passed；`pnpm test:index-core`
66 passed。

## 5. 退场清单

- 已删除：仓库根 `MyKernel.cjs`、`modules/tine-kernel/src/index_engine.rs`、
  `modules/unified-search/src/daemon/{daemonMain,kernelTray,dvImport,dvMeta}.ts`
  及对应测试；esbuild daemon bundle、deploy MyKernel/better-sqlite3/traybin
  边车、release extras 的旧内核条目。
- 保留：`daemonClient.ts` 是渲染进程 HTTP 客户端（名字沿用历史），
  `httpServer.ts`/`kernelApi.ts` 是测试与 discovery/URL 纯函数工具。
- 已知限制：旧库 8138 是旧解析器丢正文后的下界，不是块数基线；Rust
  8209 才是完整结果（差异逐文件见 §4）；Dataview 解析已原生化，边缘语义
  近似见 `modules/dataview/NOTICE.md`；`kernelGraph=true` 按路径读页的旧
  限制未修，主库默认 false。
