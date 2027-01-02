# 统一索引本体设计（M1 + M2）

> 2026-10-23 定稿。来源：白屏落盘二期（worktree 既有 eb1fad8c/62a9a1f5 之后），
> 经思源 kernel（E:\HOME\Code\siyuan\siyuan）与 logseq og master（DB 版 schema + search.cljs）
> 双参照挖掘 + 四轮设计评审收敛。23 条设计决策全部有依据，见文末清单。
>
> **2026-10-23 修订**：消费层从「omnisearch 挂 sqlite 后端」改为**自研 unified-search
> 模块**（omnisearch 模块原样保留、不再动它）。随之固化的实现决策：
> FTS 同步改 items 触发器自动维护（官方 external-content 触发器模式，应用层禁写
> items_fts）；「MATCH 双跑」取消——查询编译器全权转译，用户输入永不直通 MATCH，
> 注入安全由 fast-check 真库执行属性测试兜底；PRAGMA 增补 busy_timeout=3000。
>
> **2026-10-23 二修（M1 收尾）**：schema v2——links 增 `resolve_key` 列 + 未解析
> 部分索引（悬空回查 O(log n)）；删除/覆盖写把目标文件的入链**退回悬空**（留 raw 等
> re-resolve）；存量库升级走 `backfillLinks()`（三步：全量 names → 分块落
> raw+key → resolveAllPending，内容已在库不重读文件，meta 门幂等）。ext 域接入：
> 清单来自 logseq 模块 `listExternalSearchFiles()`（已剔除 vault 根/应用 include-
> exclude），>1MB 头部 1MB，**仅全量扫描时刷新**（无 fs.watch，索引可重建）；
> 索引库默认目录 `E:\HOME\Runtime\<库名>\unified-index`。
>
> **2026-10-23 三修（M2 交付，基准实证驱动）**：
> ① 块级拆分收敛——**推翻 §2 原案「每块一个 item」**：1 文件 = 1 文件级 item
> （整文索引）+ N **带 `id::` 属性行的块**级 item（parent_rowid/ord/block_id）。
> 无 id 块不拆——文件级已索引全文，全量拆块 = 内容双份入 FTS；links/names 只挂
> 文件级（防 backlink: 双计）；blockref（`[[页#^id]]`）解析 target_item=块级、
> target_root=文件级（root 聚合语义），缺块回退文件级。
> ② 降级分词根治——cm-chs-patch 缺席（或不合规）时从「CJK 整块保留」改为
> **内置 bigram**（2 字滑窗步长 1 全偏移覆盖 + 整词），指纹 usc1→usc2。基准实证：
> 整块降级下 ≥2 字中文查询 FTS 必落空，每次搜索跌进 5.8s 全表 LIKE = 主线程
> 冻结（3.4GB 库不可用）。
> ③ LIKE 兜底收窄——仅 ≤2 字中文裸词触发（单字 FTI 不产 token 必漏；≥3 字依赖
> bigram/分词器命中 FTS，不再兜底）；写会话（扫描/flush 进行中）阈值强制 0
> （部分索引必然落空，兜底只会白扫大库）。
> ④ **批量操作纪律（白屏教训）**——node:sqlite 全在渲染主线程：任何批量写
> （回填/全量扫描）必须分批（≤200/批）+ 批间 setTimeout 让步 24ms，巨型单事务
> = 白屏（7 万文件回填单事务冻结 15 分钟实证）；扫描读盘一律 `vault.adapter.read`
> （cachedRead 把内容驻留 TFile 缓存，7.5 万文件 = 3.5GB OOM）。
> ⑤ 重建调度——rebuilding 判定 = vault 已建可索引数 < 待索引数（ext 域不计），
> **续建与首建统一疾速档**（WAL 档续建实测慢 20 倍）；重建期跳过 backfillBlocks
> （upsertFile 自产块 item）；完成时 commitBulk 自带 ANALYZE——**必须
> `analysis_limit=1000` 采样**（全扫模式 3.4GB 库不可用，采样后 13s）。
> ⑥ schema 曾短暂升 v3（lower(path) 表达式索引，链接解析 100 倍），按用户要求
> 整体回退——当前权威版本仍是 **v2**，主库已同步降级。教训：代码回退必须连带
> 库降级，否则 downgrade 路径触发全库重建。
> ⑦ 主库实测（usc2+chs=1 重建后）：files 18055（md/org 5748 + 附件占位 ~12.3k，
> ext 0）、items 18146、links ~48k（resolved ~65%）、VACUUM 后 DB **324MB**
> （重建 drop 遗留 freelist 92%，3.4GB→324MB 收缩 5.5s）。基准数据见
> [unified-index-bench.md](unified-index-bench.md)。

## 0. 一句话

**node:sqlite（Electron 内置 SQLite 3.53.4，FTS5）+ 万物皆 item 模型 + FTS5 external-content
+ 全域 links 双链 + hash 门增量**。JS 堆常驻 0，磁盘 ~300MB，单文件原子事务。

## 1. 实测选型依据（renderer 内探针，_diag-sqlite-probe.mjs）

- Obsidian 1.14.4 = Electron 43.7.7 / Node 24.21.0，`require('node:sqlite')` 直接可用
- SQLite 3.53.4，编译选项含 ENABLE_FTS5；任意路径磁盘库读写重开删全通
- FTS5 unicode61 不切 CJK（2 字子串 0 命中）；trigram 需 ≥3 字 → 分词留应用侧
- 落选：better-sqlite3（ABI 风险）、wa-sqlite/官方 wasm（桌面无磁盘 VFS，三期工程量，
  WASM 税永久）——wa-sqlite 留给未来移动端后端（OPFS VFS 现成、磁盘-backed 非全内存）

## 2. 数据模型

```
file（账本） ──> item（可检索单元）──link──> item（全域双链）
vault logseq/org 文件 → 1 文件级 item（整文索引）+ N 带 `id::` 的块级 item
                         （三修②：无 id 块不拆——原案「每块一个 item」已推翻）
vault 普通 md / ext 文件 → 整文件一个 item（block_id 空、层级平）
附件（M2-1） → files 行 + 占位 item（content=""，t_title=文件名分词）
```

## 3. Schema

```sql
CREATE TABLE files (
  rowid INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,      -- vault 相对 / ext: 绝对
  domain TEXT NOT NULL,           -- 'vault' | 'ext'
  mtime INTEGER, size INTEGER, ext TEXT, title TEXT
);

CREATE TABLE items (
  rowid INTEGER PRIMARY KEY,
  file_rowid INTEGER NOT NULL REFERENCES files(rowid) ON DELETE CASCADE,
  block_id TEXT UNIQUE,           -- logseq ^id；文件级 item 为 NULL
  parent_rowid INTEGER, ord INTEGER,
  content TEXT NOT NULL,          -- 原文
  t_title TEXT, t_headings TEXT, t_tags TEXT, t_content TEXT, -- 分词后文本 = FTS 数据源
  format TEXT NOT NULL,           -- 'md' | 'org'
  content_hash TEXT,              -- item 级变更门（思源 blocks.hash 同款）
  mtime INTEGER                   -- 检索 recency boost 输入
);

-- external-content：FTS 列必须与 items 分词列同名同内容（探针抓过的 bug，勿回退）
CREATE VIRTUAL TABLE items_fts USING fts5(
  t_title, t_headings, t_tags, t_content,
  content='items', content_rowid='rowid',
  tokenize='unicode61', prefix='2,3', detail=full
);

CREATE TABLE links (
  rowid INTEGER PRIMARY KEY,
  src_item INTEGER NOT NULL REFERENCES items(rowid) ON DELETE CASCADE,
  raw TEXT NOT NULL,
  target_path TEXT, target_item INTEGER,
  target_root INTEGER,            -- root 级冗余（思源 refs 表同款，块级聚合免 JOIN）
  anchor TEXT, kind TEXT NOT NULL, -- wiki/md/embed/blockref
  resolved INTEGER NOT NULL
);
CREATE INDEX idx_links_target ON links(target_item);
CREATE INDEX idx_links_tpath ON links(target_path);

-- 名字解析：basename(lower) → item；original 留原文（logseq DB 版双列同款）
CREATE TABLE names (
  name TEXT NOT NULL, original TEXT NOT NULL,
  item_rowid INTEGER NOT NULL, precedence INTEGER NOT NULL  -- vault 0 > ext 1
);
CREATE INDEX idx_names ON names(name, precedence);

-- 同步元数据：mtime 抖动不可靠（同步盘），hash 是真值
CREATE TABLE sync_state (
  path TEXT PRIMARY KEY, content_hash TEXT NOT NULL, indexed_at INTEGER
);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);  -- schema_version/配置指纹/健康指标
```

## 4. 同步语义

1. 权威 = 磁盘文件；库是可重建投影。`foreign_keys=ON`（默认关！漏了级联全失效）
2. 增量单位 = 一个文件 = 一个同步事务（删旧 items+links → 插新）；FTS 由 items 的
   AFTER INSERT/DELETE/UPDATE 触发器同事务自动维护，应用层一律不写 items_fts
3. 变更门 = size → mtime → content_hash（FNV-1a 32bit+len，不引依赖）
4. 改名/新增回查 idx_links_rkey（v2 resolve_key 部分索引，O(log n)）补解析悬空
   链接；删除留 raw 等 re-resolve；blockref 回查块感知（CASE WHEN kind='blockref'
   按 anchor 升级 target_item 到块级，缺块 COALESCE 回退文件级）
5. 配置指纹（分词器可用性/大小写等）：小差异走迁移（logseq retract-attributes 同款），
   大差异全量重建（思源规则）。指纹 usc2：降级分词 = 内置 bigram（三修②）；
   usc1→usc2 重建已实测完成
6. 坏库即删重建（logseq 容错纪律，#7467 先例）：open/prepare 失败 → unlink → 重建
7. **不做备份**（可重建投影，备份是负资产）
8. **批量操作纪律（三修④，白屏教训）**：node:sqlite 全在渲染主线程——批量写
   （backfill/全量扫描）必须分批（≤200/批）+ 批间 setTimeout 让步 24ms；巨型单
   事务 = 主线程冻结白屏。扫描读盘用 `vault.adapter.read`（cachedRead 内存驻留）

## 5. 查询

- 查询编译器全权转译：解析（短语/排除/title:/tag:/path:/ext:/前缀*）→ 分词 →
  引号短语写回（内部引号转义 ""）。用户输入永不直通 MATCH，无双跑
- 前缀 `tok*` 仅 title/tags 列展开（content 前缀噪音大）
- bm25 列权重：title 6.0 > tags 5.0 > headings 4.0 > content 1.0；recency 查询后 JS 组合
- **LIKE 限域兜底**：MATCH 命中数低于阈值且查询含 **≤2 字中文裸词**触发词时
  （三修③收窄：单字 FTI 不产 token 必漏；≥3 字依赖分词器/bigram 命中 FTS——
  大库全表 LIKE 秒级冻结，不进兜底），对 items.content `LIKE` 全部正向原文 AND
  `NOT LIKE` 全部排除原文——兜底结果必须满足完整查询语义（探针实证 unicode61
  中文 2 字子串必漏；logseq DB 版同款策略）。写会话（扫描/flush 进行中）阈值=0
- **backlink:目标**（M2-4）：反链过滤——已解析走 target_item（idx_links_target），
  悬空走 resolve_key（idx_links_rkey）双路，解析不出 item 记 -1
- 搜索历史（modal localStorage `unified-search-history:<vault名>`，≤20 条）；
  snippet 多命中窗口（bestSnippetStart 双指针滑窗）
- 高亮：索引只回命中 token 列表，JS 侧对原文定位
- API 纪律：**列表/命中查询禁取 content 列**（单行可达 1MB），content 按 rowid 单查

## 6. PRAGMA 清单

```sql
PRAGMA foreign_keys=ON;        -- 级联生效前提
PRAGMA journal_mode=WAL;       -- 重建期（首建或续建，判定=已建<待索引）临时切 MEMORY+OFF，
                               -- 完成后切回（快 2-5×；WAL 档续建实测慢 20×，三修⑤）
PRAGMA synchronous=NORMAL;     -- 重建期 OFF
PRAGMA mmap_size=268435456;    -- 读走 OS 页缓存，进程内存更省
PRAGMA cache_size=-8000;       -- 8MB 页缓存上限
PRAGMA temp_store=MEMORY;
PRAGMA analysis_limit=1000;    -- ANALYZE 前必须设：采样统计，全扫模式大库不可用（三修⑤）
PRAGMA auto_vacuum=INCREMENTAL; -- 高频删插防碎片
-- 重建完成 ANALYZE（commitBulk 内置；存量升级路径走 analyze_pending 门补跑）；
-- prepared statements 连接级缓存（logseq 每次 re-prepare 是反例）
```

## 7. 布局与文件名

- 库文件：`<sqliteDbDir>/<vault-slug>.db`（vault 路径 sanitize，多库互不踩；
  sqliteDbDir 默认 `E:\HOME\Runtime\<库名>\unified-index`——专用子目录，不与 Runtime 根混放）
- DB **懒打开**（首次索引/搜索操作才 open，避开启动内存峰——白屏高危窗口让路）
- 健康指标进 meta（item/links 数、上次全建/增量时间、指纹）；`fts5vocab` 白嫖索引自检

## 8. 测试与验收

- vitest node 环境（本机 node 22.14 / SQLite 3.47.2；renderer 3.53.4，均 ≥3.45 全特性可用）
- fast-check 属性测试：任意串 → 编译器不抛 + **MATCH 在真库上必可执行**（注入安全，
  200 runs）；tokenizer/parser 纯函数单测
- 集成 golden：灌库 → 检索断言（中英整词/短语有序/排除/过滤/LIKE 兜底/hash 门/删除）
- 分词缺失降级（cm-chs-patch 缺席 → 内置 bigram：2 字滑窗步长 1 + 整词，三修②）
  保持可查（窗口短语/OR 命中 FTS + 单字 LIKE 兜底）；分词器可用性纳入指纹
  （usc2，缺席与不合规实例同样降级）

## 9. 边界与明确不做

- bigram 冗余列 / path-refs 物化闭包（logseq path-refs）——JOIN 成热点再说
- 多线程并行写（单连接单写者）；备份；routine quick_check（O(db) 太慢，靠坏库重建兜底）
- 移动端：repository 接口预留 WasmSqliteBackend 位（wa-sqlite/官方 wasm + OPFS），本次不实现
- logseq BlockIndex 仍内存权威；unified-search 与 logseq 索引不合体
  （块图 vs 文档倒排、权威 vs 可重建、常驻 vs 磁盘——四维不同）。M2-6 落地形态：
  **不共享 SqliteService**（logseq 用 wa-sqlite WASM 异步面），共享的是
  SqliteRuntimeLike 接口 + 快照文件路径——桌面端 NodeSqliteRuntime 直连同一
  磁盘文件（免镜像导入导出，exportImage 恒空 → persist 短路），移动端降级
  wa-sqlite 快照路线（node:sqlite 惰性 require，移动端永不触达）；
  omnisearch 模块原样保留（minisearch 路径），不挂 sqlite 后端也不删除

## 10. 设计决策全录（四轮评审 23 条）

存储参数 6（foreign_keys/WAL/mmap/cache/auto_vacuum/ANALYZE，修订增补 busy_timeout）；
查询 4（编译器全权转译取代双跑/前缀限定列/bm25 权重/LIKE 兜底完整语义）；构建 3
（疾速首建/FNV hash/prepared 缓存）；API 纪律 2（per-vault 文件名/列表禁取 content）；
同步 4（单文件原子事务/hash 门/悬空补解析/指纹双轨）；运维 3（懒打开/健康指标/
fts5vocab）；验收 1（fast-check 真库执行取代 oracle diff）；容错 1（坏库即删）。
参采思源：hash 门/refs 冗余/指纹重建/readonly；logseq：LIKE 兜底/坏库即删/
独立派生库/original 双列/retract 迁移；共同印证：items 统一模型（思源 blocks、logseq
"page is a special block"）。

## 11. M2 待办（2026-10-23 M1 交付后盘点）

**M2 已全部交付（2026-10-23）**，落地记录：

1. ✅ 附件 files 行（85e8960c 前的 M2-1，占位 item 方案）——附件 embed 解析、
   附件名可搜；实测消解悬空链接大头
2. ✅ 块级拆分（85e8960c）——blocks.ts 解析器（只拆带 `id::` 的块）、
   `[[file#^id]]` 解析到块 item（target_root=文件级）、搜索同文件去重块命中优先、
   modal 块级徽标 + `#^id` 锚点定位、存量库 backfillBlocks（分批让步）
3. ✅ ext 域增量（M2-3）——周期刷新 + 设置 + 手动命令
4. ✅ 反链查询与 UI 深化（M2-4）——`backlink:` 语法（target_item/悬空键双路）、
   搜索历史（localStorage ≤20 条）、snippet 多命中窗口
5. ✅ 大库性能基准（M2-5，eaef434d）——`_diag-us-bench.mjs`，结果与修复见
   [unified-index-bench.md](unified-index-bench.md)：降级分词根治（内置 bigram/
   指纹 usc2）、真分词后 MATCH CJK 6.7ms、LIKE 59ms、backlink 73ms
6. ✅ logseq 快照迁移 node:sqlite（d2e505bc）——SqliteRuntimeLike 抽象 +
   NodeSqliteRuntime 桌面直连（免镜像导入导出），移动端自动降级 wa-sqlite
7. ⬜ **移动端后端**（三期）：wa-sqlite/官方 wasm + OPFS VFS，repository 接口已预留
   WasmSqliteBackend 位。

M2 交付过程的工程教训（白屏/内存/重建调度）与实测数据见
[unified-index-bench.md](unified-index-bench.md) 与 memory/2026-10-23.md。

---

> 上方 ✅/⬜ 即交付权威记录。M1 交付时的原始盘点清单（附件/块级/ext 增量/
> 反链/基准/快照迁移/移动端 7 项原文）已在 M2 中全部转化为上述条目，原文
> 见 git 历史。设计正文的偏差（块级拆分策略、bigram 降级、LIKE 收窄、批量
> 纪律、重建调度、SqliteRuntimeLike 形态）以头部「三修」记录为准——正文
> §2/§4/§5/§6/§8/§9 均已同步更新。
