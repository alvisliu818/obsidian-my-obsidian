# 索引内核迁移到 Rust（tine-kernel）

> 2026-12-08。目标：把 `MyKernel.cjs` 的统一索引能力迁到 `modules/tine-kernel`
> 的 Rust 二进制，最终只保留一个新内核。当前是「读面 + 传输面已迁、写面过渡」
> 的阶段，协议对客户端保持 proto 2 不变。

## 1. 架构

```
Obsidian 渲染进程
  ├─ md-editor / file-props / unified-search
  │    └─ HttpTransport（自动检测 tine-kernel.exe → engine=rust）
  │         └─ 127.0.0.1:<随机端口>  HTTP RPC + SSE
  └─ Tine 视图（同一 HttpTransport /api/tine.*；PageHost 在内核进程内）

tine-kernel.exe --index
  ├─ rusqlite 打开同一个 unified-index .sqlite（WAL、busy_timeout）
  │    ├─ stats / query（14 个查询名）/ props* / dv*  → Rust 原生
  │    └─ sync / rebuild / turbo / upsert / delete / setExt / extSearch
  │         └─ 过渡：stdio 子进程 MyKernel.cjs（Logseq 解析 + 写入）
  ├─ Tine Store / WholeGraph / PageHost（`src/tine_runtime.rs`）
  │    └─ page-mail → 同一个 /events SSE，`tine.*` HTTP RPC
  ├─ /ping /api/:op /events(SSE) /shutdown
  ├─ discovery（与旧内核同路径、同字段）
  └─ 托盘：索引模式暂不建托盘（旧 tray.rs 是 Tine 菜单，套用会另起 --stdio）
```

## 2. 已迁移到 Rust

- **SQLite 读面**（`src/index_db.rs`）：直接用 `rusqlite` 打开旧 `.db`，不导数据。
  - `stats`、`query`：`getById`、`withIds`、`blocksByPath`、`tagsByPath`、
    `allTags`、`backlinksTo`、`refsToBlock`、`allCards`、`supertags`、
    `supertagInstances`、`tasksByMarker`、`fts`、`scan`、`nameSearch`。
  - 返回块形状与旧 `daemonMain.ts` 的 `Queries` 对齐：一次 JOIN 水化
    tags/links/props。
- **文件属性**（`file_props` 权威表）：`propsSet`、`propsDelete`、`propsList`、
  `propsQuery`。
- **Dataview 读面**：`dvPages`、`dvPrune`、`dvRecreate`（只读写 `dv_pages`；
  页面 JSON 的解析仍由旧内核在 sync 时生成）。
- **HTTP/SSE/discovery**（`src/http_index.rs`）：手写 loopback HTTP，不引
  hyper/axum；`X-Kernel-Token` 全端点校验；SSE 连接即发 `hello(proto 2)`，
  广播 `changed`/`progress`/`fts`，15s 心跳。
- **客户端切换**：`HttpTransport` 新增 `engine: 'rust' | 'node'`；`DaemonClient`
  默认 `auto`，插件目录有 `tine-kernel.exe` 就用 Rust，否则回落 `MyKernel.cjs`；
  `file-props` 同步自动检测。
- **单实例收口**（跨模块 bundle）：`globalThis` 级 start 去重 + discovery 同目录
  `.spawn.lock` + 活 pid 不再 spawn；修掉「md-editor 与 file-props 各起一个索引
  内核」的双内核。

## 3. discovery 文件名必须逐字对齐

客户端 `kernelApi.ts#kernelSlug` 的规则：

```
basename 去扩展 → 非 [A-Za-z0-9_.-] 替换为 _ → 去首尾 _
再拼全 dbPath 的 FNV-1a32（8 位 hex）→ kernel-<clean>-<hash8>.json
```

例：`E:/HOME/Runtime/unified-index/E__HOME_Local_logseq-e2e-vault-c9833d.sqlite`
→ `kernel-E__HOME_Local_logseq-e2e-vault-c9833d-53aa28c5.json`。

Rust 侧必须用 **UTF-16 code unit** 跑同一个 FNV-1a（路径含中文时与 JS
`charCodeAt` 等价），且保留 `dbPath` 原始分隔符/大小写。只取文件名会让客户端
读不到 discovery，30 秒后回落 stdio，出现第二个 `MyKernel.cjs`。

## 4. 仍由旧内核子进程承担的 op

`sync`、`rebuild`、`turbo`、`upsert`、`delete`、`setExt`、`extSearch`、
`setConfig` 仍经 `IndexEngine`（`src/index_engine.rs`）转发给隐藏的
`MyKernel.cjs --stdio`。原因：写入依赖 `md-editor/src/index/fileFacts.ts` 的
完整 Logseq 解析与 `sqliteIndex.ts` 的物化逻辑，一次性 Rust 化风险大。子进程
还会在任务管理器可见，这是当前迁移的**未完成项**，不是最终形态。

## 5. 复现测试

```powershell
# 直接起索引内核
modules\tine-kernel\target\release\tine-kernel.exe --index `
  --db "E:\HOME\Runtime\unified-index\E__HOME_Local_logseq-e2e-vault-c9833d.sqlite" `
  --vault "E:\HOME\Local\logseq-e2e-vault" --http --idle-exit-ms 0

# 用 discovery 的端口/token 调
Invoke-WebRequest "http://127.0.0.1:<port>/api/stats" -Method Post `
  -Headers @{"x-kernel-token"=$token} -ContentType application/json -Body '{}'
```

测试库 Obsidian 重启后应只出现 **一个** `tine-kernel.exe --index` + 一个
`node ... MyKernel.cjs`（Rust 的过渡子进程）；Tine 视图不再 spawn 第二个
`tine-kernel.exe --stdio --tray`，它的 PageHost 与 `tine.*` RPC 由同一个索引
内核进程承接（page-mail 走 `/events` SSE）。

## 6. 下一步

1. 按表迁移写入：先 `upsert/delete` 的 SQL 物化，再 `sync` 的文件扫描与
   `fileFacts` 解析；每步与旧内核输出对拍。
2. 迁移 `parseDvPage` 到 Rust，去掉 `dv_pages` 的写依赖。
3. 迁移索引托盘（打开 Obsidian / 增量索引 / 退出内核 / 退出两者），或明确
   只保留 Tine 托盘。
4. ~~收口 Tine `--stdio` PageHost 与 `--index` 两个进程，最终只留一个内核进程。~~
   已完成：Tine 默认走索引内核 HTTP 面，`--stdio` 只作为旧客户端/无 HTTP
   内核时的回落。
5. 删除 `MyKernel.cjs` 子进程与 `index_engine.rs`。
