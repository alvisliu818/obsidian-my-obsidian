# pdf2md

把 PDF 转成 Obsidian 可用的 Markdown，同时提供**可复用 Python API**和**本地 HTTP 服务**，供 Obsidian 插件或其它桌面工具调用。

项目路径：`services/pdf2md`。运行时依赖 `PyMuPDF` 和 `PyMuPDF4LLM`；不复制、不修改原始 PDF。

## 输出结构

默认按 PDF 目录自动拆章：

```text
out/
├─ index.md                         # 总目录与来源信息
├─ chapters/
│  ├─ 00-前置内容.md
│  ├─ 01-LLM 架构与优化方法.md
│  └─ ...
├─ assets/
│  └─ 智能体AI 漫游指南/
│     ├─ images/                    # 从 PDF 提取的插图
│     │  └─ page-0039-05.png
│     ├─ pages/                     # 无文本层的扫描页回退图
│     │  └─ page-0038.png
│     └─ regions/                   # 识别存疑区域的原页裁剪图
│        └─ page-0005-table-01.png
└─ manifest.json
```

没有可用目录时，或者 `split: "none"` 时，输出单篇 `<标题>.md`：

```text
out/
├─ 报告.md
├─ assets/报告/images/...
└─ manifest.json
```

- Markdown 使用 YAML frontmatter 记录 `title/source/pdf_pages/pages`。
- 页面之间保留 `<!-- pdf-page: N -->` 注释，方便回溯原文；不想要时用 `--no-page-markers`。
- 图片用相对链接，章节页使用 `../assets/...`，整个输出目录移动后不会断链。
- 图片按 SHA1 去重；同名不同内容自动加 `-2`。

## 支持的能力

- 提取 PDF 文本层，按自带目录校正标题层级；`Part/Chapter` 标签不会抢占标题层级。
- 自动去除页眉、页脚和重复页码；中文段落的硬换行会重新接回。
- 表格按 PyMuPDF4LLM 的 Markdown 表格输出。
- 插图提取到 `assets/.../images`；没有文本的扫描页自动保存整页 PNG 并给出 warning。
- 代码高亮块（`<mark>`）归一为 fenced code block；PDF 中代码的缩进/跨页仍可能不完美。
- **识别存疑区域保留原文 + 附原页截图**：表格被拆散、代码被压平、公式乱码时，抽取出的文字一字不改地留在正文里，紧跟一条 `> [!note] 识别存疑` callout 和该区域的原页裁剪图，方便对照核对。
- 页码范围转换，例如 `--pages 1-20,25`。
- 按目录级别自动拆章；每个章节是独立 Markdown 笔记。
- 服务端 JSON、multipart、二进制三种上传方式；也支持直接传本地绝对路径。
- library API `convert_file` / `convert_bytes`，服务只是薄封装。

实测附件《智能体 AI 漫游指南》599 页整本转换（`--no-layout`，开启存疑截图）：自动拆出 31 个章节笔记，提取 393 张插图、17 张整页图、815 处存疑区域（表格 90 / 代码 503 / 公式 218 / 乱码 4），正文约 110 万字符，输出目录约 39 MB，耗时 7 分钟出头。PDF 目录页的表格和复杂代码会被提取器压平，这是当前解析器的边界，不是输出结构问题。

## 识别存疑：保留文字 + 附截图

提取器把表格压成流水句、把代码压成一行时，Markdown 本身已经看不出结构。这个能力不做"猜测修正"，只做两件事：**原文照留**、**附上原页截图**。

判定不看已经失真的 Markdown，而是回到 PDF 的页面几何（`page.get_text("dict")` 的 block / line / span）：

- **表格**：同一块里出现 ≥3 个等宽行首锚点且被多行复用；也覆盖"一行一个文本块"的表格（相邻块行首对齐即合并为一个区域）。
- **代码**：等宽字体字符占比 ≥50% 且字符数够多。
- **公式**：数学符号密集，或上下标字符占比偏高。
- **乱码**：`\ufffd`、`∼` 一类替换字符出现 ≥3 次。

每页最多 3 个区域，相邻同类型区域会合并成一张图；区域面积超过页面 70% 时直接复用整页 PNG（`assets/.../pages/`），不再单独裁剪。章节页里的图片链接用 `../assets/...`。

正文里长这样：

```markdown
> [!note] 识别存疑 · 表格
> 表格被按单元格拆散，Markdown 行列可能错位。上方文字按提取原样保留，未做修正；下面是该区域的原页截图，可对照核对。

![第 5 页 · 表格](../assets/智能体AI 漫游指南/regions/page-0005-table-01.png)
```

- callout 插在对应段落之后，不会切进代码围栏；段落里找不到锚点时追加到页尾，截图不会丢。
- `index.md` 末尾有 `## 识别存疑` 汇总，按页列出类型与数量，例如 `- 第 5 页：表格 ×2`。
- `manifest.json` 有根级 `suspects`（`page`、`kind`、`reason`、`rect`、`image`），`stats.regions` 是总数，`warnings` 里追加一条汇总。
- `--no-suspect-shots`、HTTP 的 `suspectShots: false` / `X-Suspect-Shots: false` 可以关掉；`image-mode: none` 时自动不生成。

## 安装

要求 Python 3.10+。推荐使用 `uv`：

```powershell
cd services\pdf2md
uv venv .venv
uv pip install -e .
```

或者：

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -e .
```

`PyMuPDF` 是 AGPL-3.0 或商业双许可；本仓库的聚合插件是 GPL-3.0。这里的转换器作为**独立本地服务**运行，不把 PyMuPDF 静态打包进 Obsidian 插件；如果要把服务随产品分发，需要自行确认 AGPL 义务或购买 Artifex 商业许可。

## 命令行

转换整本 PDF：

```powershell
.venv\Scripts\python.exe -m pdf2md convert "E:\docs\book.pdf" -o "E:\vault\pdf2md-out\book"
```

只转指定页，并强制单篇输出：

```powershell
.venv\Scripts\python.exe -m pdf2md convert "E:\docs\book.pdf" -o out\book `
  --pages 1-40 --split none --image-mode extract
```

扫描件整页图片：

```powershell
.venv\Scripts\python.exe -m pdf2md convert "E:\docs\scanned.pdf" -o out\scanned --image-mode page
```

常用参数：

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--title` | 自动识别 | 覆盖文档标题 |
| `--pages` | 全部 | 1-based 页码范围，如 `1-20,25` |
| `--split` | `auto` | `auto` 有二级目录就拆章；`none` 单篇；`chapter` 强制拆章 |
| `--image-mode` | `extract` | `extract` 提取插图；`page` 每页整页 PNG；`none` 不输出图片 |
| `--chapter-level` | `2` | 按目录第几级拆章 |
| `--no-layout` | 不关闭（默认用 layout） | 使用更快的旧版解析引擎；大文件可优先用它 |
| `--ocr` | 关闭 | 需要已安装 OCR 后端；未安装时会 warning |
| `--no-page-markers` | 关闭 | 不写 `<!-- pdf-page: N -->` |
| `--no-frontmatter` | 关闭 | 不写 YAML frontmatter |
| `--no-suspect-shots` | 关闭 | 不生成识别存疑区域的 callout 与截图 |

启动服务：

```powershell
.venv\Scripts\python.exe -m pdf2md serve --host 127.0.0.1 --port 8766 --out-dir "E:\vault\pdf2md-out"
```

服务默认只绑定 `127.0.0.1`，不要改成 `0.0.0.0` 暴露到局域网；它没有鉴权，设计前提是本机插件调用。

健康检查：

```powershell
Invoke-RestMethod http://127.0.0.1:8766/health
```

## HTTP API

### `POST /convert`（JSON，本地路径）

```json
{
  "path": "E:\\docs\\book.pdf",
  "outDir": "E:\\vault\\pdf2md-out\\book",
  "title": "可选标题",
  "pages": "1-40",
  "split": "auto",
  "imageMode": "extract",
  "layout": true,
  "ocr": false,
  "suspectShots": true
}
```

### `POST /convert`（multipart 上传）

字段：

- `file`：`.pdf`
- `outDir`：输出根目录（可选；相对路径按服务启动目录/`--out-dir` 解析）
- `title`
- `pages`
- `split`
- `imageMode`
- `layout`
- `ocr`
- `suspectShots`

```powershell
curl.exe -X POST http://127.0.0.1:8766/convert `
  -F "file=@E:\docs\book.pdf" `
  -F "outDir=E:\vault\pdf2md-out\book" `
  -F "pages=1-40"
```

### `POST /convert`（二进制）

请求头 `X-Filename`、`X-Out-Dir`、`X-Title`、`X-Pages`、`X-Split`、`X-Image-Mode`、`X-Layout`、`X-Ocr`、`X-Suspect-Shots`，请求体为 PDF 字节。适合 Obsidian `requestUrl` 的 `ArrayBuffer`。

响应统一为：

```json
{
  "ok": true,
  "service": "pdf2md",
  "source": "book.pdf",
  "title": "智能体AI 漫游指南",
  "root": "E:\\vault\\pdf2md-out\\book",
  "index": "index.md",
  "documents": [
    {
      "title": "LLM 架构与优化方法",
      "path": "chapters/01-LLM 架构与优化方法.md",
      "kind": "chapter",
      "pageStart": 39,
      "pageEnd": 56
    }
  ],
  "assets": [{ "path": "assets/.../images/page-0039-05.png", "size": 20616, "kind": "images" }],
  "suspects": [
    {
      "page": 5,
      "kind": "table",
      "reason": "表格被按单元格拆散，Markdown 行列可能错位。",
      "rect": [58.2, 366.3, 537.1, 793.1],
      "image": "assets/.../regions/page-0005-table-01.png"
    }
  ],
  "warnings": [],
  "stats": {
    "pageCount": 599,
    "selectedPages": 18,
    "documents": 2,
    "images": 6,
    "pageImages": 1,
    "regions": 1,
    "characters": 9829
  }
}
```

`index` 在拆章模式下是 `index.md`；单篇模式下是那篇 Markdown。失败响应为 `{"ok": false, "error": "..."}`。

## Obsidian 插件调用

把 `examples/obsidian-client.ts` 复制进插件源码后按实际相对路径导入：

```ts
import { convertVaultPdf } from "./pdf2md/examples/obsidian-client";

const result = await convertVaultPdf(app.vault, file, "pdf2md-out", {
  pages: "1-40",
  split: "auto",
});
console.log(result.documents);
```

桌面端用 `FileSystemAdapter.getBasePath()` 把库内文件转成绝对路径，服务端直接读；移动端用 `convertVaultPdfByUpload` 传字节，不要求共享文件系统。

需要"不要截图"时传 `{ suspectShots: false }`；需要提示用户有哪些存疑区域时读 `result.suspects`，每项带页码、类型、原因和裁剪图路径。

## 作为库复用

```python
from pdf2md import Pdf2MdOptions, convert_file, convert_bytes

result = convert_file(
    "book.pdf",
    "out/book",
    options=Pdf2MdOptions(pages="1-40", split="auto", image_mode="extract"),
)
print(result.documents[0].path)

data = open("book.pdf", "rb").read()
result = convert_bytes(
    data,
    "book.pdf",
    "out/book",
    options=Pdf2MdOptions(split="none"),
)
```

`convert_bytes` 不依赖路径；适合把转换器嵌进任务队列、桌面服务或测试。输出目录由调用方决定。

## 实现说明

- `converter.py`：编排、标题识别、页码范围、拆章、manifest、存疑区域截图与 callout。
- `markdown.py`：页眉页脚清理、目录标题提升、标题层级校正、代码块归一、中文换行修复、存疑块按锚点插入。
- `quality.py`：基于页面几何判定表格/代码/公式/乱码区域，合并相邻块并给出裁剪坐标。
- `toc.py`：PDF outline、页码解析、章节边界。
- `assets.py`：`assets/<slug>/{images,pages,regions}` 布局、SHA1 去重、相对链接。
- `server.py` / `cli.py`：本地服务和命令行入口。

PDF 没有 HTML/DOM 那样的结构。这个项目的目标是**保留可检索文本、标题层级、图片和表格**，不承诺复杂多栏排版、公式完美转 LaTeX 或代码缩进逐字符还原。需要更强版面还原时，优先使用 `image-mode: page` 保存整页图，再用视觉模型校对；识别存疑截图是介于两者之间的兜底——文字照留，存疑处附图。

## 测试

```powershell
cd services\pdf2md
.venv\Scripts\python.exe -m unittest discover -s tests -v
```

测试会现场生成小型 PDF，不依赖外部 fixture。
