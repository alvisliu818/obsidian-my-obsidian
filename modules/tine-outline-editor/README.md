# Tine 大纲编辑器（Obsidian 模块）

把上游 Tine 0.10 的整块大纲编辑器原样搬进 Obsidian：SolidJS 前端跑在隔离 iframe 里，页面读写
由常驻 Rust 内核的 `tine_store::PageHost` 直接落到当前 Vault 的 `.md` 文件，YAML frontmatter 原样保留。

## 手动打开

- 命令「用 Tine 大纲编辑器打开当前文件」（`open-current-in-tine-outline`）
- 命令「在新标签页用 Tine 大纲编辑器打开…」（`open-in-tine-outline`）
- 左侧功能区 `list-tree` 图标、文件右键菜单「用 Tine 大纲编辑器打开」

## 让普通打开直接进 Tine（可选）

默认不接管任何 Markdown。两种方式按需开启，页面属性优先于文件夹清单：

1. **页面属性** — 写在 YAML frontmatter（属性面板）或文件顶部的 Logseq 属性块：

   ```markdown
   ---
   editor: tine
   ---
   ```

   ```markdown
   editor:: tine
   title:: 任意
   ```

   取值：`tine` 进 Tine；`logseq` / `native` 走回原来的编辑器（`native` 也可在文件夹里给单篇
   笔记开例外）。键值大小写不敏感。
2. **文件夹清单** — 插件设置 → Tine 大纲编辑器 → 「这些文件夹里的 Markdown 用 Tine 打开」，
   每行一个库内文件夹（也接受逗号分隔）。清单里的 `.md`（含子目录）打开时直接进 Tine。

只作用于主编辑区的新打开；侧栏、已经打开的标签页不强制转换。启动时恢复的 Markdown 标签页会按
同一套规则转换一次。

### 新建笔记也直接进 Tine

Templater 的「文件创建时触发」默认关闭，而且它的创建回调有约 300 ms 延迟；只靠全局触发会让
新建笔记先以 Markdown 打开。插件在**创建后、打开前**显式调用 Templater 的
`write_template_to_file`，等 metadata cache 解析出 frontmatter 后再打开：

- 虚拟文档树：设置 → 外部挂载 → 「新建笔记模板」，填库内相对路径，例如
  `templates/tp-Tine新建笔记.md`。所有新建笔记入口共用它：挂载面板右键「新建笔记…」、
  新建文件时扩展名为 md/markdown、新标签页顶部按钮与搜索建议、文件浏览器顶部按钮与
  文件夹右键；库外目录会先在库内临时渲染模板，再写入目标文件。
- Omnisearch：设置 → Omnisearch → 「Create note template」，填同一个路径。Create note
  按钮和 Shift+Enter 创建都走它；留空则跟随虚拟文档树的共享模板。
- Hearth、Abstract Folder、Find Unlinked Files、Better Markdown Links 以及 Obsidian
  原生 `createAndOpenMarkdownFile` 也走同一模板。

模板本身只需带 `editor: tine`（可另加日期字段），路径留空则回退到 Templater 的文件夹模板。

## 退出 Tine

- 视图右上角 `file-text` 按钮
- 命令「用 Obsidian 编辑器打开当前文件（退出 Tine）」（`open-current-as-markdown`）

退出走一次性放行，不会被路由规则弹回 Tine。

## 双中括号链接指向虚拟文档树

Tine 自己只认「页面」（也就是库里的 `.md`）。开启「双中括号链接也指向虚拟文档树的库外文件」后，
`[[...]]` 还能补全、渲染、打开虚拟文档树里的**所有文件**：

- **库内非 Markdown**：pdf、图片、csv、代码等（`app.vault.getFiles()` 里除 `.md` 之外的全部文件）
- **库外挂载**：`virtual-tree` 模块里已启用的本地挂载（`kind` 为空或 `external`、未禁用、非 `vault`
  / `merged` 类型）。远端挂载（`github://`、`gitee://`、`bdpan://`、onedrive、imap、weblink、action）
  不扫描。

库内 Markdown 不进索引，仍由 Tine 当页面处理——这是刻意的：它得继续走 Tine 自己的页面渲染和写回。

**补全**：`[[` 弹出的候选里会出现文件名，最多 8 条，不会挤掉 Tine 自己的页面候选。两种拼写都收：
`[[report.pdf]]`（真实文件名）和 `[[report]]`（去扩展名，Obsidian 习惯）。`#` 标签补全不受影响。

**渲染**：命中的链接保持 `a.page-ref` 外形（点击区域、括号、历史行为都不变），换成链接色，库外文件
尾部加一个 `↗`。Tine 认不出的链接仍是它原来的灰色虚线样式。

**打开**：

| 目标 | 落点 |
| --- | --- |
| 库内 Markdown | Tine 页面（不接管） |
| 库内非 md | Obsidian 自己的文件视图（图片、pdf、csv 预览） |
| 库外 md | `virtual-tree` 的打开链路，跟随 md-editor 的「库外 Markdown 打开方式」设置 |
| 库外非 md | `virtual-tree` 的打开链路，进 Obsidian 文件视图 |

Cmd/Ctrl+点击、中键会在新标签页打开。

**限制**

- 重名只保留一条：库内优先，其次按挂载顺序。`[[挂载名/相对路径/文件.pdf]]` 也能解析，但补全里
  只显示一次。
- `![[...]]` 嵌入不处理（`cleanLinkName` 会去掉前导 `!`，按普通链接对待）。
- 索引在宿主持有 20 秒缓存；新建/删除/重命名文件会立刻推送刷新，库外挂载新增文件最多等 20 秒。

索引实现见 `src/linkIndex.ts`（纯函数 + 挂载扫描，有单测），运行时见 `src/treeLinks.ts`，
前端接管逻辑见 `web/src/treeLinks.ts`。

## 块链接文件（`.tinelink`）

磁盘上的一个小文件，内容指向某个 Tine 页/块；在 Obsidian 里打开它就跳到那一页，并把
「这个链接文件在哪」登记到目标页属性。做法照思源的 `siyuan-virtual-tree`（那边是 `.syfe` +
`custom-syfe-link-paths`），只是链接文件本来就在库内，不需要外部启动器。

**生成**：命令「Tine：为当前页生成块链接文件（.tinelink）」，或文件树右键 →「生成块链接文件」；
要链到某一页里的某个块，用命令「Tine：链接到当前页里的某个块…」或文件树右键 →「链接到笔记里的块…」，
会弹出块列表（输入筛选、↑↓ 选择、Enter 生成、Esc 取消），标题/列表/引用/段落都算块。
默认落在笔记旁边的同名文件（`260817/00/索引.md` → `260817/00/索引.tinelink`），已存在就覆盖；
带块时文件名是 `<页名>--<块 id>.tinelink`（`索引--para-1.tinelink`）。

**入口三条**（桌面端）：

| 入口 | 位置 |
| --- | --- |
| Obsidian 命令 | 见上；默认键位 `Mod+Shift+L`（整页）、`Mod+Shift+K`（选块） |
| 文件树右键 | 「生成块链接文件」「链接到笔记里的块…」 |
| 系统全局 | 内核托盘菜单两项；全局热键默认 `Ctrl+Alt+L` / `Ctrl+Alt+K`，**两项分别开关、分别改键**（见下） |

内核托盘这两项不写文件，只把 `obsidian://tine-block-link?action=create|pick-block[&page=…]` 交给
Obsidian，由插件决定落点（`page` 指定的页，否则当前活动的 md 页）。全局热键注册在托盘窗口线程，插件设置
「内核全局快捷键」里两个独立开关和两个组合键经 `tine.hotkeys` op 投递到那个线程真正注册/注销——
HTTP 线程直接 `UnregisterHotKey` 不会生效（系统要求注销与注册同线程）。

**分别开关**：设置页是两行，每行一个开关 + 一个组合键输入框：
「生成文档链接文件」（`globalHotkeyLinkEnabled`）和「链接到笔记里的块」（`globalHotkeyLinkBlockEnabled`）。
关掉一项只注销这一项，另一项继续生效；输入框会变灰但保留组合键。旧版只有一个总开关
（`globalHotkeys`），升级时两项都继承旧值，下一次保存后改写为两个新字段。

**改组合键**：写法 `Ctrl+Alt+L`（修饰键 Ctrl / Alt / Shift / Win，按键可以是字母、数字、
F1–F24、方向键、Space/Enter/Esc 等）；停手 800ms 或按 Enter / 光标离开就生效，写错会回退到默认并提示。
下面那行状态直接读内核回报：`生成文档链接文件：Ctrl+Alt+L 已生效 · 链接到块：Ctrl+Alt+K 已生效`；
关闭的项显示「已关闭」，被别的软件占用时显示「未生效 — 已被其它程序（或本程序另一个实例）占用」。

**内核日志流**：命令「Tine：打开内核日志流」（默认 `Mod+Shift+J`）开一个侧栏视图，把内核 SSE 事件
（`page-mail` 等）和 `kernel-selftest.log` 尾部合在一列里滚动显示，可暂停/继续、清空显示、直接打开日志
文件；状态徽标显示「内核运行中/未启动 · 已暂停」。

生成动作在常驻内核里：内核在跑时走 `tine.linkfile.create`（`{page, path?, block?, text?, title?, record?}`），
和思源托盘脚本一样属于后台服务能力，别的前端/脚本也能直接调；内核没起来（移动端、还没开过 Tine）
时由插件用 vault API 写同样的内容，两条路产物一致。批量核对位置走 `tine.linkfile.verify`。

**文件内容**（INI 风格，CRLF）：

```ini
[TineBlockLink]
page=260817/00/索引.md
block=para-1
blocktext=第一段正文
title=索引
url=obsidian://tine-block?file=260817%2F00%2F%E7%B4%A2%E5%BC%95.md&block=para-1
created=1797235943847
```

`page=` 是库内相对路径，也可以是 `[[笔记]]` 那种文件名；`block=` 指向页内块（优先用行尾 `^id`，没有就按
`行号:文本` 生成稳定的 `t-xxxxxxxx`），`blocktext=` 是生成时的块文本，仅供提示用；`url=` 只在没有
`page=` 时兜底；整个文件直接写成 `[[笔记#^块]]` 也认。

**登记进属性**：打开链接文件时，把该文件在库内的相对路径写进目标页：

```yaml
tine-link-paths:
  - 260817/00/索引.tinelink
tine-link-updated: 2026-12-14 16:12:25
```

最近的在前、同值去重、最多 20 条。目标页正开在 Tine 里时会先 flush 再写，写完让前端接管新头部，
避免 Tine 下一次落盘用旧 frontmatter 覆盖掉这条记录。

**失效通知**：属性里的位置在库内查不到（链接文件被删/被搬走）就算失效——启动 6 秒后核一遍、
打开这篇笔记时提醒一次、也可以手动跑命令「Tine：检查块链接文件是否还在」。库外绝对路径桌面端
查磁盘，移动端标「无法检查」，不误报。

**管理面板**：「Tine：块链接文件位置管理面板」列出所有登记过的笔记、状态（全部存在 / n/m 失效）、
最近登记时间，可按「全部 / 仅失效 / 仅正常」筛选、搜索；点开一行看每条路径，悬停或点击在资源管理器
里定位（桌面端），并能「移除记录」把某条从属性里删掉。

实现：纯格式在 `src/blockLinkFormat.ts`（构建/解析/合并，有单测），库内读写与存在性检查在
`src/blockLinkFiles.ts`，视图在 `src/blockLinkView.ts`，面板在 `src/blockLinkPanel.ts`，
块收集与选择器在 `src/pageBlocks.ts` / `src/blockPickerModal.ts`，内核日志流在 `src/kernelLogView.ts`。

**限制**：跳转目标到「页」+ 记录块 id；Tine 前端跑在 loopback 跨源 iframe 里，宿主既拿不到 iframe 内的
`[data-block-id]` 也没法让它滚动，所以打开块链接文件只打开页并提示「链接指向块「…」」；`.tinelink` 要在
局域网同步的两端都放行（`allowedExtensions` 里加 `tinelink`），否则另一端会把它当失效。

## 页面属性与 YAML frontmatter 双向同步

Tine 的页面属性模型是 Logseq 那种 `key:: value` 前导行，Obsidian 的属性面板、搜索、标签和
Abstract Folder 读的却是 YAML frontmatter。开启「页面属性与 YAML frontmatter 双向同步」（默认开）后，
两边是同一份数据：

- **进 Tine**：打开笔记时把 frontmatter 逐行翻成 `key:: value` 塞进 preamble。`title` 会变成页面
  标题，其余每个键渲染成一条 `.page-properties` 行；`parent: "[[父页面]]"` 仍是可点的链接。
- **回 Obsidian**：Tine 保存时以**原 header 为骨架**逐行改写，不重新序列化整个 YAML。所以在 Tine
  里改的值、删掉的键、新加的键都会落回 frontmatter，而键序、注释和未改动的键一律原样保留。
- **类型**：数字仍是数字，布尔仍是布尔，`[a, b]` / `- a` 两种列表都还是列表。新键若叫
  `tags` / `aliases` / `cssclasses` 且值含逗号，写成 `[a, b]`，Obsidian 才认成标签。
- **复杂值**：嵌套 map（`cover:` 下一层）、块标量（`|` / `>`）、列表 map、带行内注释的值、锚点
  不再被隐藏，而是在 Tine 属性行里显示成带 `YAML` 标记的原始片段；点片段后的「编辑」可直接改整段
  YAML，保存时替换这条键的原始行。不改就原字节写回。所有顶层键因此都能在 Tine 里看到和编辑。
- **保存前校验**：原始片段编辑点「保存」时先检查第一行键名、嵌套缩进和 Tab，再交给 Obsidian 自己的
  `parseYaml` 做完整语法解析（`Flow sequence ... end with a ]` 这类错误会带行列号返回）。任一步不合格
  就红字提示并留在编辑状态，不会把坏 YAML 写进文件；宿主没有 `parseYaml` 时退回轻量检查。
- **列表项逗号**：列表项本身含逗号时（如 `aliases: ["a,b", c]`），Tine 里显示成 `"a,b", c`，
  保存时按引号解析回一个项，不再被逗号拆成两项。
- **空 header / BOM / CRLF**：`---` 与 `---` 之间为空、文件带 UTF-8 BOM、或 header 使用 CRLF 的
  笔记都能识别；空 header 不会因为一次保存消失，CRLF 会保留（BOM 在重写 header 时丢弃）。
- **`tine.*` 隐藏**：以 `tine.` 开头的键不下发到编辑器，属于本模块自己的元数据。
- **属性类型徽标**：打开 Tine 时读 `.obsidian/types.json`，在页面属性行末尾显示 `text` / `number` /
  `checkbox` / `date` / `list` / `tags` / `aliases` / `multitext` 的只读徽标；没声明类型的键不显示。
  Tine 不修改 `types.json`，类型仍由 Obsidian 属性面板管理。
- **没有 header 的笔记**在 Tine 里加属性会新建 frontmatter；属性全删光则整个 header 一并去掉。

需要直接改整块 YAML 时，用命令 **“Tine：编辑当前页 YAML frontmatter（完整 YAML）”**（文件右键菜单
里也有“编辑 YAML frontmatter”）。属性面板右下角的 **“完整 YAML”** 按钮也打开同一个编辑器。
它打开一个文本框，读写的正是文件顶部那段 YAML，缩进、块标量、锚点和注释都按原文保存。

因为写回的就是 YAML，Obsidian 自己的属性面板、搜索、`tags`、以及 **Abstract Folder** 的
`parent` / `children` 父子树都无需额外适配——它读的 `metadataCache.frontmatter` 与
`frontmatterLinks` 就是 Tine 刚写下的内容。探针里对 `_tine-props-*/vault-props.md` 断言过：
改完 `status` 后 `metadataCache` 立刻是新值，`frontmatterLinks` 带 `parent → 父页面`，
Abstract Folder 的 `graph.parentToChildren` 里也真的出现了这条边。

关掉这个开关则回到旧行为：frontmatter 原样保留在文件顶部，Tine 只负责正文块。

### 写入格式：Obsidian（YAML）还是 Tine（`key::`）

属性在 Tine 编辑器里**永远显示成 `key:: value` 属性行**（Tine 的前端只认这个模型）；
开关只决定它写进 `.md` 文件的语法：

| 选项 | 文件里长什么样 | Obsidian 侧 |
| --- | --- | --- |
| `obsidian`（默认） | `---` / `title: x` / `---` 的 YAML frontmatter | 属性面板、搜索、标签、Dataview、Abstract Folder 全部可读 |
| `tine` | 文件顶部的 `title:: x` 属性行，空行后接正文 | 只当正文文字，没有属性 |

两个入口改的是同一份值：

- **Tine 设置页**（Tine 编辑器里 设置 → 文件 → 页面属性格式），
- **本模块设置页**（插件设置 → Tine 大纲编辑器 → 页面属性写入格式）。

值存在插件 `data.json` 的 `tineEditor.pagePropertiesFormat`（`obsidian` / `tine`）；Tine
设置页的改动经 `editor.prefs.patch` 回到宿主落库，插件设置页的改动经 `editor.prefs` 推给
正在运行的编辑器，两边不需要重开视图。切换在**下一次保存**时生效。

`tine` 格式是纯 Logseq 前导，没有语法承载原始 YAML 片段。嵌套对象、块标量、带行内注释的值
不会还原成嵌套结构；它们会以 `{"yaml":"..."}` 的普通属性文本保留，切回 `obsidian` 后也只能
当字符串读。要保留结构请使用默认的 `obsidian` 格式。`tine.journal-sections` 标记在两种格式下都落盘（YAML 里是
`tine.journal-sections: true`），今天日记下方的区域仍然找得到它——宿主的
`graph.journalSections` 扫描对 `:` 和 `::` 都认。

映射实现在 `src/properties.ts`（纯函数 + `tests/properties.test.ts`）；
两套格式的实机验证见 `tests/properties-format-probe.mjs`（Tine 里改属性 → 默认写 YAML →
在 Tine 设置页切成 `tine` → 再改一次写成 `key::` → 切回 → 又变回 YAML）。

## 内核与桌面端也认 Obsidian 的页面属性

Rust 侧（`tine-store` 的 `PageHost`，常驻内核与独立桌面端共用）原来只认 `key::` 前导，
YAML frontmatter 在它眼里就是页首散文。现在按**文件自身语法**识别（`crates/tine-core/src/
page_properties_yaml.rs` + `crates/tine-store/src/model/obsidian_properties.rs`）：

- **读**：`.md` 开头是 `---` 围栏时，把这行头翻成 Tine 的 `key::` 前导交给编辑器与 DTO。
  简单标量/列表照常；嵌套 map、块标量、列表 map、锚点和带注释的值用
  `{"yaml":"..."}` 包装成一条属性行，不再被过滤。编辑器、属性面板、页级 tags、
  `tine.journal-sections` 标记因此都能用。
- **写**：编辑器保存的前导折回文件里**原来那个头**，逐行合并——未改动的键保留原字节（引号、
  block list、注释、嵌套 map 都不动），改过的复杂键用片段里的原始 YAML 行替换，删掉的键去掉，
  新键追加。没改属性的一次保存**字节级不变**（`model::obsidian_properties` 的集成用例对真
  Store 断言过）。
- **查询与别名**：`page_header::page_property_lines` / `page_alias_spellings` 也走同一份转换，
  所以 `(property …)` 查询和 `alias:` 解析在 YAML 页面上一样能用。
- **不改格式**：没有 `---` 头的 Logseq 页面完全照旧；Org 页面不参与。

边界：`tine` 选项在**常驻内核/桌面端**里只是"新页面与无头页面的写法"，已有 YAML 头的页面
会被内核按文件语法保持成 YAML（TS 侧的 `file.write` 路径不走内核，仍按选项转换）。
测试：`cargo test -p tine-core --lib page_properties_yaml`、`cargo test -p tine-store --lib
obsidian_properties`。

映射实现在 `src/properties.ts`（纯函数 + `tests/properties.test.ts`）。

## 页面写入由内核 PageHost 负责

浏览器 mock 会预载一个内存图；`graph.ts` 的 `loadGraphPath` 因此走「already current」早退，
不会绑定 Tine 的 document host。`web/src/main.tsx` 在 `firstLoadDone()` 后显式调用
`bindHost()`；`pageSwitch` 的 `page.ready` 等绑定完成后才发，宿主不会在绑定前送来第一页。
Tine 的文档层接管页面后：

- `web/src/pageHostRemote.ts` 覆盖 `backend()` 的同名 page 方法，全部转成宿主 `page.*` RPC；
- 宿主 `bridge.ts` 再转给内核的 `host.*`，由 `tine_store::PageHost` 执行
  open / submit / move / discard / close / delete / wait / save_now / owed / drafts_retry；
- 内核的 `page-mail` 事件经宿主转成 `page.mail` 推回 iframe；`onPageMail` 也从事件总线订阅，
  不再走 mock 的即时回调；
- 下行 mail 的 `pre_block` 是磁盘 YAML 原文，宿主在边界把它换成 Tine 的 `key::` preamble；
  上行提交时再按原 header 骨架折回 YAML，未改动的属性保留原排版。

页面正文因此只有内核 PageHost 一个写方；宿主的 `file.write` 只服务附件/非页面资源。

## 保存：对接 Obsidian save-control（修改态 / Ctrl+S）

默认开启内核 `PageHost` 的 **manual-save hold**（`tine.host.hold`）：Tine 里的编辑提交后只进
PageHost 内存，不再 400ms 自动写盘。什么时候写盘由宿主 / save-control 决定：

- **修改态**：`TineOutlineView` 暴露 save-control 的鸭子探针（`isDirty` / `save` / `vaultFile` /
  `abs` / `configureAutoSave` / `discardPendingChanges`；视图类型加入 `EXTERNAL_VIEW_TYPES`）。
  有未落盘页时，save-control 的状态栏待保存计数、标签页未保存圆点、关闭/退出三选一提示都照常生效；
  视图标题栏的保存按钮同时亮红点，命令面板也有「Tine：保存当前笔记（Ctrl+S）」。
- **Ctrl+S 才保存（手动模式）**：焦点在 Tine 编辑器里时 keydown 只到 iframe，前端 `saveBridge`
  在捕获阶段拦住 Mod+S，调 `flushAll()`（立即发送 400ms 防抖里的输入 → `host.saveNow` 让
  PageHost 跳过 hold 落盘并等发布完成）。Obsidian 热键路径走 save-control 对
  `editor:save-file` 的包装 → `view.save()`；标题栏保存按钮、`openAsMarkdown` / 属性面板 /
  `reopenAsMarkdown` 切换前也会先 `saveAll()`，避免新编辑器读到旧磁盘内容。
- **自动保存节奏归 save-control**：`configureAutoSave({enabled, delayMs})` 由 save-control 的
  `externalScheduler` 每 500ms 下发；开启时宿主按 `delayMs` 定时 `saveAll()`，关闭（手动模式）
  就只标脏、等 Ctrl+S / 保存并关闭。没有 save-control 时默认手动保存。
- **不保存并关闭 / 不保存并退出**：`discardPendingChanges()` 调内核 `host.discard` 丢掉 PageHost
  内存缓冲（不写盘），但共用同一个单调请求 id（`kernelSeq`），否则会被 PageHost 的
  `last_admitted` 拒绝。
- **写盘后对接**：内核写盘后宿主更新自己的 mtime/size 戳并开 4s 回声抑制窗口（避免
  vault `modify` 触发自己重载）；显式调用 save-control 的 `onVaultFileSaved(file, previous)`
  记带「写盘前」基线的写盘版本；Obsidian 的 metadataCache 仍由 vault watcher 更新。
- **性能 / 内存**：
  - `preloadEditor` 默认关闭、内核按需拉起（只有 `kernelAutostart` 显式开才随启动），
    关掉最后一个 Tine 标签页会释放 iframe；开启预加载才常驻共享帧。
  - 不再把整库 Markdown 文本缓存进 JS（删掉 `snapshotCaches` 与快照 Promise 常驻），
    冷启动快照用完即释放。
  - `timing.log` 改为 1.5s/32 行批量异步追加（原来每个 RPC 同步 `appendFileSync`）；
  - 块级 git 归因改异步 `spawn` + 文本哈希 LRU（原来每次悬停同步 `execFileSync`）；
  - `graph.journalSections` 结果短缓存 5s；
  - 内核 `host.wait` 不再持有 runtime 互斥锁（长等待不会阻塞 submit/saveNow/owed），
    hold 期间也不再为 held 页反复唤醒 driver。

## 设置

模块设置页（插件设置里每个模块右侧的齿轮）：

- 文件夹清单文本框，输入后 0.5 秒防抖保存
- 「预加载并常驻 Tine 编辑器」开关（默认关；关时按需创建、关标签即释放内存）
- 「双中括号链接也指向虚拟文档树的库外文件」开关（默认开）
- 「页面属性与 YAML frontmatter 双向同步」开关（默认开）
- 「页面属性写入格式」下拉：Obsidian — YAML frontmatter（默认）/ Tine — `key::` 属性块
- 「Tine 编辑器」一节：拼写检查与语言、粘贴视频链接自动嵌入、悬浮预览延迟、补全后补空格、
  复制去掉 `collapsed::`、点击块引用缩放（默认值与 Tine 桌面端一致）

全部写进宿主 `data.json` 的 `modules["tine-outline-editor"].data`（`folders` / `linkMounts` /
`syncProperties` / `tineEditor`）。

编辑器偏好属于「设备级」设置，Tine 桌面端存在自己的配置里；iframe 里的那份存储（浏览器 mock）
活不过重启，所以持久的一侧放在插件数据里：新建 iframe 时随 `?prefs=` 下发，设置页改动则通过
`editor.prefs` 事件实时推给正在运行的编辑器，由前端调用 Tine 自己的 setter 生效——无需重开视图。

「逻辑取消缩进」「引用悬浮预览」不在这份设备数据里：它们属于图的 `GraphMeta`，Tine 原生写在
`logseq/config.edn`（`tine_graph_features::config`）。插件设置页的这两个开关直接调常驻内核的
`config.set`，由内核写盘并重开图，回传的新 meta 同时更新 iframe（`graph.meta` 事件）——
和 Tine 自带设置页操作的是同一份值。

内核的 `config.set` 覆盖 Tine 前端 `backend.ts` 的**全部**图配置 setter，而不只是这两个开关：
收藏与收藏页、默认主页、默认工作流（now/todo）、时间追踪、显示方括号、悬浮提示、文档模式回车、
逻辑取消缩进、引导已读、首选格式（md/org）、日记标题格式、日记/普通页模板、每周起始日。参数以
JSON 值直传（布尔 / 字符串 / 数组 / null / 数字），分别落到 `tine_graph_features::config` 对应的
原生 setter；每次写完重开 `Store`，把新的 `GraphMeta` 回给调用方并广播给 iframe。

## 结构

- `src/main.ts` — 视图注册、命令、`setViewState` 路由补丁（与 `md-editor` 的补丁叠加，本模块最后
  安装、先决策）
- `src/routing.ts` — 纯函数：解析页面属性、文件夹匹配、最终判定（有单测 `tests/routing.test.ts`）
- `src/view.ts` — iframe 宿主（`FileView`，因此 `workspace.getActiveFile()` 在 Tine 里也指向当前笔记）
- `src/bridge.ts` — RPC 协议、Vault 快照、frontmatter 保留、mtime 冲突检测、附件读写、`links.*`
- `src/kernel.ts` — 常驻索引内核 HTTP 客户端：`/api/tine.*` 请求、SSE `page-mail` 等事件分派
- `src/kernelRegistry.ts` — 内核事件总线（`onKernelEvent` / `emitKernelEvent`）
- `src/linkIndex.ts` — `[[...]]` 目标索引：库内非 md + 库外本地挂载，名字归一化、别名、优先解析
- `src/properties.ts` — YAML frontmatter ⇄ Tine 页面属性行级映射（纯函数，有单测）
- `src/treeLinks.ts` — 索引缓存、DTO 下发、点击打开（Obsidian 权威解析 → 自建索引 → virtual-tree）
- `src/server.ts` — 127.0.0.1 回环静态服务（带 token）
- `web/` — 前端壳（Vite，`--mode mock`）+ 把 `mockGraph` 换成 `graphRemote`
  - `web/src/treeLinks.ts` — `[[` 补全合并、`a.page-ref` 点击拦截与着色、索引刷新
  - `web/src/graphCore.ts` — 把内核 `GraphMeta` 灌进 `graphMeta()` 信号，并把 Tine 前端的
    全部图配置 setter（收藏、主页、工作流、时间追踪、方括号、悬浮提示、文档模式、逻辑取消缩进、
    引导、格式、日记标题格式、模板、每周起始日）改写成内核 `config.set`
  - `web/src/pageHostRemote.ts` — 把 Tine `backend()` 的 page 方法整体换成宿主 `page.*` RPC，
    `onPageMail` 订阅内核事件；启动时显式 `bindHost()` 让 document host 接管页面
- `../../../../tine/`（E:\HOME\Code\tine）— Tine fork 工作树（AGPL-3.0，见 `NOTICE.md` 与 `UPSTREAM.md`）：包含
  编辑器前端、Rust core、Tauri 桌面壳和脚本，可独立构建桌面端；插件只使用
  其中的 `src/` 作为 Vite 运行时源码。该目录自带 `.git`，被主仓 `.gitignore` 排除，
  不随主仓分发。

## 独立桌面端开发

`Tine Dev.cmd` 已移除，需要编译 Rust 或调试桌面壳时，直接在源码根运行 Tauri：

```powershell
cd E:\HOME\Code\tine
pnpm install --frozen-lockfile
node_modules\.bin\tauri.cmd dev --config src-tauri\tauri.dev.conf.json
```

桌面端构建需要 Node.js 22.13+、pnpm 12.6+、Rust/Cargo 和 WebView2。首次启动会编译 Rust 依赖，之后走
`../../../../tine/target` 的增量缓存。关闭 `tauri dev` 的控制台窗口会结束本次开发服务。

### 最快启动：前端热更新，不编译 Rust

日常只改前端时，双击源码根 `E:\HOME\Code\tine\Tine Dev Fast.cmd`。

- 直接复用 `../../../../tine/target/debug/tine.exe`，不再调用 `cargo`；
- 只启动 Vite（5181），源码改动即时热更新；
- 关闭 Tine 窗口后自动停掉本次启动的 Vite；关闭启动器控制台（或 Ctrl+C）时 Tine 也一并关闭。

两个方向都不留后台进程：启动器用 Windows Job Object（`KILL_ON_JOB_CLOSE`）把 Vite 和 Tine 绑成一组，
控制台被关掉时内核回收 Job 句柄，组内进程随之终止；Tine 正常退出时启动器关闭句柄并释放 Vite。

首次使用前仍需安装依赖并编译一次 debug 二进制：

```powershell
cd E:\HOME\Code\tine
pnpm install --frozen-lockfile
node_modules\.bin\tauri.cmd dev --config src-tauri\tauri.dev.conf.json
```

编译完成后关闭 `tauri dev`，再双击 Fast 脚本。之后改了 Rust 代码，重复上面的 `tauri dev` 重新编译，
然后继续用 Fast 脚本。只检查环境不启动窗口：

```powershell
E:\HOME\Code\tine\Tine Dev Fast.cmd --check
```

## 测试

```powershell
npx vitest run tests/routing.test.ts          # 路由纯函数
npx vitest run tests/linkIndex.test.ts        # 链接索引：归一化、别名、优先解析、挂载扫描
npx vitest run tests/properties.test.ts       # YAML ⇄ 页面属性行：类型、注释、嵌套、增删键
pwsh -File tests/obsidian-test-desktop.ps1 -Open
node tests/routing-probe.mjs                  # 页面属性 / 文件夹 / 退出命令
node tests/links-probe.mjs                    # 索引 / 补全 / 渲染 / 点击四条链路（CDP）
node tests/properties-probe.mjs               # 属性读、属性改、metadataCache、Abstract Folder 边
node tests/properties-format-probe.mjs        # YAML / key:: 两种写入格式 + Tine 设置页开关
node tests/obsidian-probe.mjs --command       # 编辑器渲染 + 真实编辑 + Ctrl+S 写回
node tests/save-control-probe.mjs --reload    # 修改态/save-control 探针/Ctrl+S 落盘/view.save/discard（15 项）
node tests/tine-kernel-hold-smoke.mjs         # 无头内核 hold：提交不落盘 → saveNow 落盘，host.wait 不挡 saveNow
```

探针的 CDP 端口默认按各自脚本里的值（路由/属性/链接类 9261，格式探针 9260）；用
`TINE_PROBE_CDP=http://127.0.0.1:9260` 可以统一指向同一个测试实例。

`links-probe.mjs` 会在测试库里造夹具（`_tine-links/` 下的 csv、png、md）和临时库外挂载，跑完自己
清理。它需要在**获得焦点的窗口**里跑：Chromium 报 `document.hidden` 时 Tine 会虚拟化掉所有块，
一条 `a.page-ref` 都拿不到，探针因此先发 `Emulation.setFocusEmulationEnabled`。

`properties-probe.mjs` 同理，夹具是每次运行唯一的 `_tine-props-<时间戳>/`（`vault-props.md` +
`父页面.md`），跑完删掉；改属性走的是真实点击与键盘：点 `.prop-value` 把 header 物化成块，
再点进 `status::` 那一行改值，最后编辑正文块触发保存。

测试库 `E:\HOME\Local\logseq-e2e-vault`，专用虚拟桌面，CDP 端口 9261。
