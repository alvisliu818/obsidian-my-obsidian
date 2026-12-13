# obsidian-my-obsidian

把几个自用 Obsidian 插件合成一个：一个 manifest、一个 `main.js` 启动壳，设置里可单独开关每个子功能。

设置页按功能把 90 个模块归并成 10 个模块组（界面、文件、链接与元数据、编辑、笔记/任务、办公/PDF/白板、媒体、搜索/AI、同步/版本/维护、开发/系统）。每组一把总开关，齿轮进入组内模块列表，仍可单独启停；模块代码、数据片、命令和兼容 id 都不变。

## 已并入的子功能

| 子功能 | 来源插件 | 说明 |
| --- | --- | --- |
| Logseq Editor | obsidian-logseq | Logseq 式块大纲编辑器（桌面端） |
| Browser | obsidian-browser | 多标签 webview 浏览器、书签、历史、下载、剪藏 |
| Jupyter Notebook | obsidian-jupyter-notebook | 在库内查看/编辑/运行 .ipynb |
| Breadcrumb Nav | obsidian-breadcrumb-nav | 笔记顶部面包屑（文件 › 标题/块层级） |
| Doc Assist | obsidian-doc-assist | 文档加工流水线：剪藏清洗、关键内容筛选、中英空格/标点、删区间 |
| Material Icon Theme | obsidian-material-icon-theme | 文件浏览器 Material Design 图标（第三方） |
| TraceTime | obsidian-tracetime | 段落旁显示最后编辑时间（第三方，fork 维护） |
| AI image analyzer | ai-image-analyzer | 用 AI 给图片生成关键词并反查（第三方） |
| Omnisearch | obsidian-omnisearch | 库内全文搜索引擎（第三方） |
| Chs Patch | cm-chs-patch | 编辑器中文分词，兼作 Omnisearch 分词引擎（第三方） |
| Text Extractor | obsidian-text-extractor | 图片 OCR / PDF / Office 文本提取，兼作 Omnisearch 提取引擎（第三方） |
| Save Control | save-history + autosave-control | 库外文件的自动保存、版本快照、未保存圆点与关闭提示（两 MIT 插件合并） |
| Git | obsidian-git | 库内 git 集成：自动备份、源管理视图、行作者标注（第三方，支持分离布局） |
| Vault Explorer | obsidian-vault-explorer | frontmatter 可视化库浏览器：网格/列表/表格/动态四种版式、属性过滤与自定义过滤器（第三方） |
| LaTeX Delimiters | latex-delimiter-renderer | 渲染 `\(…\)` / `\[…\]` 公式而不改源文件：原生编辑器（实时预览/阅读模式）、logseq 块编辑器、内嵌、闪卡、库外文件（第三方） |
| MyST Reader | myst-reader | 原生 Markdown 阅读模式与实时预览渲染 MyST 指令：admonition/dropdown、math/label、figure/image、code、list-table/table、rubric、epigraph、sandboxed raw HTML；不改源文件，源码模式显示原文（第三方，源码直连） |
| Fold Anywhere | fold-anywhere | 用成对标记（默认 `%% REGION %%` / `%% ENDREGION %%`）或按行标记折叠任意文本：选区折叠、右键菜单、命令、打开时自动折叠；原生编辑器显示可点击图标（第三方，源码直连） |
| Code Link | obsidian-code-link | 笔记里链接代码文件：悬停/嵌入预览、按符号（类/函数/方法）链接、tree-sitter 标签搜索（第三方） |
| Current View | current-view | 按文件夹/文件模式/标签/frontmatter 自动切换原生 Markdown 的阅读、实时预览、源码视图，右键锁定（第三方，源码直连） |
| Templater | templater-obsidian | 模板引擎：类 Handlebars 的 `<% … %>` 语法、模板文件夹/热键、启动模板、按文件夹/正则自动套用、用户脚本与系统命令、语法高亮与补全（第三方，预构建产物接入） |
| CSS Editor | css-editor | CSS 片段管理：创建、快速切换、删除、启用/停用 `.obsidian/snippets` 下的 CSS 片段；编辑统一使用宿主 Code Editor（Monaco）（第三方，预构建产物接入） |
| Attachment Manager | attachments-library + obsidian-binary-file-manager + pixnote | 监听二进制文件并生成 metadata note：可放原文件旁边或专门文件夹，默认完整原文件名前缀（`foo.pdf` → `foo.pdf.md`），支持 PDF/EXIF、回填、导入、模板正文、未链接扫描与 Bases 索引（三插件合并） |
| Commander | obsidian-commander | 可视化整理 ribbon、编辑器/文件右键菜单、状态栏、页面头部、文件树与空状态：添加命令、换图标、改名、隐藏；支持宏与启动宏（第三方，预构建产物接入） |
| Drawio | obsidian-drawio | 代码块 / 嵌入 / 独立 .drawio 文件的 draw.io 图预览与编辑；预览离线，编辑需桌面端，离线编辑器可选安装（第三方，预构建产物接入） |
| Excalidraw | obsidian-excalidraw-plugin | 手绘白板与 Excalidraw 绘图：独立 `.excalidraw` 文件、`.excalidraw.md` 笔记、代码块/嵌入渲染，画笔、形状、文本、图片、框架、脚本引擎与库；设置从独立版迁入（第三方，预构建产物接入） |
| FleurDict | fleurdict | 划词/PDF 查词、AI 翻译与详解、生词本、SM-2 闪卡复习；支持本地/在线词典与欧路同步（第三方，预构建产物接入） |
| Office Suite | office-suite | 原生 WYSIWYG 编辑 DOCX/XLSX/PPTX/PDF 与 CSV/TSV：Word 富文本、表格公式、幻灯片放映、PDF 标注/高亮/手写、防抖自动保存；支持按文件夹及黑白名单正则设置只读；纯本地、不依赖 Docker。默认接管 Office 扩展名（第三方，预构建产物接入） |
| OnlyOffice | obsidian-onlyoffice | 用本机 Docker 中的 OnlyOffice Document Server 编辑 DOCX/XLSX/PPTX/PDF；多文档、自动保存回调、新建模板、JWT 鉴权；支持按文件夹及黑白名单正则设置只读；Docker 启动步骤见 `modules/onlyoffice/SERVER_SETUP.md`（第三方，预构建产物接入） |
| EasySync | easy-sync | 双向 OneDrive 同步：冲突保护、移动端支持、设置/插件同步；同步排除扩展了黑名单/白名单/正则模式（第三方，源码快照收编） |
| Sync Engine | sync-engine | S3（含 R2/MinIO 等兼容存储）/ WebDAV / GDrive / Dropbox 同步，端到端加密、智能合并、实时/定时同步与冲突处理；后端模块在设置页按需启用（第三方，预构建产物接入） |
| Obsidian 消息 | 自研 | 记录 Obsidian 内的 Notice 弹窗（插件提示、错误、同步状态、任务提醒等），提供按日期查看、未读标记、全部已读、单条删除与清空的消息中心。 |

> 2026-10-30 起，各模块自己的插件 id 统一加 `my-` 前缀（如 `md-editor`），
> 不再与来源插件的上游 id 重名；下表「来源插件」列保持写上游原 id。

历史用 `git subtree` 挂在 `modules/<子功能>/` 下，各插件原来的提交都能追溯。

> Templater 若仍以独立插件 `templater-obsidian` 启用，内置模块会按
> `skipWhenPluginEnabled` 主动让位，避免命令/文件监听重复；停用独立版并重启后，
> 内置模块自动接管，设置从独立版 `data.json` 一次性迁入。

> CSS Editor 若仍以独立插件 `css-editor` 启用，内置模块同样按
> `skipWhenPluginEnabled` 让位，避免命令与视图重复。

## 宿主自研：脚本命令右键菜单

文件树与编辑器的右键菜单里会多出「脚本命令 (N)」子菜单，实时列出库根
`scripts/obsidian/` 下的所有文件（含子目录，按相对路径显示），每个文件就是一个可点击命令；
新增、改名、删除文件后下一次右键即生效。目录可在设置页「脚本菜单目录」中修改。

- `.js` / `.mjs` / `.cjs` 在 Obsidian 渲染进程内执行，兼容 QuickAdd 的
  `module.exports = async ({ app, quickAddApi }) => { … }` 写法；也接受 `.default` / `.run`。
- `.ps1`、`.py`、`.bat` / `.cmd`、`.sh` / `.bash` 在桌面端交给后台子进程，完成后用 Notice
  显示退出码与最后 800 字符输出；移动端不执行外部脚本，只打开文件。
- 其他文件（如 `.md`）作为普通标签页打开。

> 脚本会以库的权限运行，只放可信文件；`.js` 的 `new Function` 执行等同于插件代码，
> 请勿让不可信来源写入该目录。

## 许可：GPL-3.0（并入 AGPL 模块后整体按 AGPL-3.0 对待）

**本仓库以 GPL-3.0 为基础**（根 `LICENSE`）。

原因：并入了两个 GPL-3 的第三方插件（AI image analyzer、Omnisearch）。
GPL-3 是强 copyleft——衍生作品必须整体以 GPL-3 分发，这不是可选项。

此外，`terminal`（AGPL-3.0-or-later）、`templater`（AGPL-3.0-only）与
`excalidraw`（AGPL-3.0）也是强 copyleft；与 GPL-3 组合后，聚合作品对外分发时
应按 AGPL-3.0 对待。
本仓库为个人库内使用、不对外分发（见各模块 NOTICE）。

各第三方模块**自己的许可声明仍然保留**，各自的版权与义务不因合并而消失：

| 模块 | 原作者 | 许可 | 上游 |
| --- | --- | --- | --- |
| Material Icon Theme | GilbertzzzZZ | MIT | https://github.com/gilbertzzzzz/obsidian-material-icon-theme |
| TraceTime | QuincySx | MIT | https://github.com/QuincySx/obsidian-tracetime |
| AI image analyzer | Swaggeroo | GPL-3.0 | 见 `modules/ai-image-analyzer/README.md` |
| Omnisearch | Simon Cambier | GPL-3 | https://github.com/scambier/obsidian-omnisearch |
| Chs Patch | AidenLx | MIT | https://github.com/AidenLx/cm-chs-patch |
| Text Extractor | Simon Cambier | GPL-3 | https://github.com/scambier/obsidian-text-extractor |
| Save Control（save-history） | Sevoni | MIT | 见 `modules/save-control/NOTICE.md` |
| Save Control（autosave-control） | mihasm | MIT | 见 `modules/save-control/NOTICE.md` |
| Git | Vinzent03 | MIT | https://github.com/Vinzent03/obsidian-git |
| Vault Explorer | DecafDev | MIT | https://github.com/decaf-dev/obsidian-vault-explorer |
| LaTeX Delimiters | Andreas Burger | MIT | https://github.com/BurgerAndreas/latex-delimiter-renderer |
| MyST Reader | yoav-palti | MIT | https://github.com/yoav-palti/myst-reader |
| Fold Anywhere | Boninall (Quorafind) | MIT | https://github.com/Quorafind/Obsidian-Fold-Anywhere |
| Code Link | observerw | MIT | https://github.com/observerw/obsidian-code-link |
| Current View | Lucas Ostmann | MIT | https://github.com/luceast/obsidian-current-view |
| Templater | SilentVoid / Zachatoo | AGPL-3.0-only | https://github.com/SilentVoid13/Templater |
| CSS Editor | Zachatoo | MIT | https://github.com/Zachatoo/obsidian-css-editor |
| Attachment Manager | José Compadre Junior / qawatake / Sofiabytes | MIT（依赖 `pdf-lib` MIT、`exifreader` MPL-2.0） | https://github.com/compadrejunior/attachments-library |
| Commander | jsmorabito & phibr0 | MIT | https://github.com/phibr0/obsidian-commander |
| Drawio | doge-liang | MIT；内置 draw.io viewer/stencil 为 Apache-2.0 | https://github.com/doge-liang/obsidian-drawio |
| Excalidraw | Zsolt Viczian | AGPL-3.0（上游 package.json 写 MIT，与 LICENSE 冲突，按 AGPL 处理） | https://github.com/zsviczian/obsidian-excalidraw-plugin |
| FleurDict | gibsonchan5 | MIT | https://github.com/gibsonchan-5/fleurdict |
| Office Suite | VishalRashmika | GPL-3.0-or-later | https://github.com/VishalRashmika/office-suite |
| OnlyOffice | PixeroJan | Unlicense（public domain） | https://github.com/PixeroJan/obsidian-onlyoffice |
| EasySync | Jiao Yingxing | MIT | https://github.com/jiaoyingxing/easy-sync |
| Sync Engine | Hēsperus | MIT | https://github.com/hesprs/sync-engine |

- **Material Icon Theme** 另外打包了 Material Icon Theme 的图标美术资源（来源
  `material-icon-theme` npm 包），其许可声明见
  `modules/material-icon-theme/NOTICE`（© Material Extensions，MIT）。
- **Save Control** 由两个 MIT 插件合并而成（save-history 为基座 +
  autosave-control 的延迟落盘控制器），两上游的版本、作者与 subtree 历史
  见 `modules/save-control/NOTICE.md`。
- **Chs Patch** 与 **Text Extractor** 为源码快照收编（上游 git 当时不可达，
  未能 subtree 拼接历史），出处/版本/适配见各自 `NOTICE.md`：前者构建期内嵌
  jieba wasm（免手动导入组件），后者的 `obsidian-text-extract` 核心库以
  `file:` 依赖接入（wasm 已内嵌其 dist）。
- **Code Link** 的 tree-sitter 核心 wasm 同样构建期内嵌（独立版运行时从 CDN
  拉，内嵌后 glue/wasm 同版本且离线可用），语言级解析器仍按上游设计运行时
  下载；出处/版本/适配见 `modules/code-link/NOTICE.md`。
- **MyST Reader** 以源码直连方式并入，只注册原生 Markdown 的编辑器扩展与阅读模式
  postprocessor，不新增视图或命令；若独立插件 `myst-reader` 仍启用，合并模块会
  主动让位，避免重复渲染。详见 `modules/myst-reader/NOTICE.md`。
- **CSS Editor** 是做了功能性改动的第三方模块：删除上游的 CodeMirror
  编辑视图/扩展，CSS 片段改由宿主 `md-editor` 的 `ExternalCodeView`（Monaco）
  打开；详见 `modules/css-editor/NOTICE.md`。
- **Excalidraw** 为宿主单插件 id 做了三处定向适配（裁剪命令前缀、长按实例
  查找、脚本卸载命令 id），并在宿主侧补 `_loaded` 与旧 id 兼容别名；详见
  `modules/excalidraw/NOTICE.md`。
- 除 CSS Editor 与 Excalidraw 外，这些第三方模块的源码未作功能性修改，仅为主仓的构建与装载方式做了适配；
  如需同步上游更新，可在各自目录用 `git subtree pull`。

## 索引内核

统一索引已迁到 Rust 常驻内核 `modules/tine-kernel`（`tine-kernel.exe --index`）：
HTTP RPC + SSE + discovery、SQLite 查询/文件属性/Dataview 读面由 Rust 原生处理，
Logseq 解析与索引写入暂由隐藏的 `MyKernel.cjs` 子进程过渡。协议、discovery
文件名规则、已迁移范围与剩余项见 `docs/kernel-rust-migration.md`。

## 构建

项目使用 pnpm（`packageManager: pnpm@12.6.0`，依赖以 `pnpm-lock.yaml` 为准）。

```sh
pnpm install
pnpm run build      # 先生成图标数据，再类型检查，最后打包
```

`pnpm run build` 比一般的 Obsidian 插件多两步：

1. **Material Icon Theme 的图标数据**（`modules/material-icon-theme/src/icon-data.ts`，
   约 2MB 内联 SVG）由 `scripts/build-icons.mjs` 从 `material-icon-theme` npm 包
   生成，未入库——这一步由 `pnpm run build:icons` 完成。
2. **Omnisearch 的 Svelte 组件**由主仓 esbuild 里的 `esbuild-svelte` 插件编译
   （`css: 'injected'`，与上游配置一致）；它依赖的 dexie 在打包时由
   `dexie-patch` 插件套用上游的补丁（移除 dual-package-hazard 检查，见
   `modules/omnisearch/patches/dexie.patch`），因为 pnpm 的补丁格式与
   patch-package 不兼容。
3. **Chs Patch 的 jieba wasm** 在构建期读 `jieba-wasm` 包（unplugged）算
   版本/sha256 并以 base64 内嵌进 main.js——上游要用户手动导入组件，合并后
   装上即用；上游 pnpm 补丁（去 wasm 胶水的隐式 URL 兜底）移植为
   `jiebaPatchPlugin`。Text Extractor 的语言多选组件（LangSelector）经根
   svelte5 工具链编译，`svelte-multiselect` 直引组件源文件（v11，svelte5
   原生）。
4. **启动分包**：`scripts/wrap-main.mjs` 把完整 bundle 改名为 `bundle.cjs`，
   并把 `main.js` 换成 3KB 的启动壳；Obsidian 的插件加载看门狗只等到启动壳
   的 onload 返回，63MB 实现和 3.3MB `styles.css` 都在计时结束后再加载。
   部署时 `main.js` 与 `bundle.cjs` 必须一起复制（`scripts/deploy.mjs` 已处理）。
