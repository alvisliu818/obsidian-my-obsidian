# word2md

把 Word / PowerPoint 转成 Obsidian 可用的 Markdown，同时提供**普通文档页**和 **Tine/Logseq 大纲页**，并可作为本地 HTTP 服务被 Obsidian 插件调用。

项目路径：`services/word2md`。运行时只用 Python 标准库；PPT 整页图片依赖 Windows 上的 Microsoft PowerPoint COM。

## 输出结构

```text
out/
├─ 尚硅谷大模型技术之大GPU基础.md      # 文档型，放在 pages 外面
├─ pages/
│  └─ 尚硅谷大模型技术之大GPU基础（Tine 大纲）.md
├─ assets/
│  └─ 尚硅谷大模型技术之GPU基础/
│     ├─ images/
│     │  ├─ image1.png
│     │  └─ ...
│     ├─ embeds/                 # 嵌入对象单独提取
│     │  └─ oleObject1/
│     │     ├─ object.docx
│     │     └─ ...
│     └─ slides/                 # PPT 整页 PNG
│        └─ Start/
│           └─ slide-01.png
└─ manifest.json
```

- 文档页：放在输出根目录（`pages/` 外面），标题为 `# H1`，Word 的“一级标题/二级标题”顺延为 `##`/`###`；段落、表格、公式、代码块、图片按正常 Markdown 排版。
- Tine 页：放在 `pages/` 下，首行 `title:: 标题`，标题变成 bullet 层级，正文/图片/表格/代码成为当前标题下的子 bullet；可直接被 Tine / Logseq 读取。
- 文档页图片使用 `assets/...` 相对链接；Tine 页在 `pages/` 下，使用 `../assets/...`。两种页面共用同一份 assets，整体移动输出目录不会断链。
- 同一内容按 SHA1 去重；同名不同内容自动加 `-2`。

## 支持的能力

- `.docx` / `.docm` / `.pptx` / `.pptm`。
- **公式**：OMML → LaTeX，输出 `$...$` 或 `$$...$$`；解析异常时回退为字面文本，不会整段消失。
- **代码块**：识别 Word 代码样式、等宽字体、段落底纹和代码语法，自动补 ` ```python ` 等语言标记；保留代码中的空行。
- **标题判定**：只认显式标题样式/文档主标题，不按“加粗/字号大”猜标题；参数列表等伪标题保持普通段落。
- **表格**：转 Markdown 表格，单元格里的公式保留为 LaTeX。
- **嵌入对象**：从 OOXML 里提取 `oleObject*.bin` / `embeddings/*.docx` / `*.pptx`；嵌入 Word 递归生成独立的 Markdown 页面，嵌入 PPT 递归导出图片和文字。
- **PPT**：每页导出整页 PNG，图片下方用 `>` 引述块写该页全部文字、表格单元格和备注；保证“图 + 文字”都不丢。
- **图片**：DOCX 内 `a:blip`、VML `v:imagedata` 都会提取到 `assets/.../images/`。
- **服务复用**：`convert_file` / `convert_bytes` 是纯函数式 API；`word2md serve` 提供 HTTP 接口。

## 安装与运行

要求 Python 3.10+。在仓库根目录：

```powershell
cd services\word2md
python -m word2md convert "E:\path\report.docx" -o "E:\path\out"
```

安装为命令（可选）：

```powershell
cd services\word2md
pip install -e .
word2md convert "E:\path\report.docx" -o "E:\path\out"
```

启动服务：

```powershell
cd services\word2md
python -m word2md serve --host 127.0.0.1 --port 8765 --out-dir "E:\path\obsidian-vault\word2md-out"
```

健康检查：

```powershell
Invoke-RestMethod http://127.0.0.1:8765/health
```

## HTTP API

### `POST /convert`（JSON，本地路径）

```json
{
  "path": "E:\\docs\\report.docx",
  "outDir": "E:\\vault\\word2md-out\\report",
  "title": "可选标题",
  "renderSlides": true
}
```

### `POST /convert`（multipart 上传）

字段：

- `file`：`.docx/.pptx` 文件
- `outDir`：输出根目录（可选；相对路径按服务启动目录/`--out-dir` 解析）
- `title`：可选
- `renderSlides`：`true/false`

```powershell
curl.exe -X POST http://127.0.0.1:8765/convert `
  -F "file=@E:\docs\report.docx" `
  -F "outDir=E:\vault\word2md-out\report"
```

### `POST /convert`（二进制）

请求头 `X-Filename`、`X-Out-Dir`、`X-Title`、`X-Render-Slides`，请求体为文件字节。适合 Obsidian `requestUrl` 的 `ArrayBuffer`。

响应统一为：

```json
{
  "ok": true,
  "source": "report.docx",
  "title": "报告",
  "root": "E:\\vault\\word2md-out\\report",
  "pages": [
    {
      "title": "报告",
      "kind": "document",
      "embedded": false,
      "document": "报告.md",
      "outline": "pages/报告（Tine 大纲）.md"
    }
  ],
  "assets": [],
  "warnings": []
}
```

## Obsidian 插件调用示例

桌面端插件可以通过 `FileSystemAdapter.getBasePath()` 取库的绝对路径，再把绝对路径交给本地服务。这样不需要在插件里处理 multipart 边界。

```ts
import { FileSystemAdapter, requestUrl, TFile, Vault } from "obsidian";

export async function convertWithWord2Md(vault: Vault, file: TFile, outDirRel: string) {
  const adapter = vault.adapter as FileSystemAdapter;
  const base = adapter.getBasePath();
  const source = `${base}/${file.path}`;
  const outDir = `${base}/${outDirRel}`;

  const res = await requestUrl({
    url: "http://127.0.0.1:8765/convert",
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify({ path: source, outDir, renderSlides: true }),
  });
  if (!res.json?.ok) throw new Error(res.json?.error ?? "word2md 转换失败");
  return res.json as {
    ok: true;
    pages: Array<{ document: string; outline: string; title: string }>;
    warnings: string[];
  };
}
```

移动端无法访问桌面绝对路径时，使用 multipart 或 `application/octet-stream` 上传；服务端会写到 `outDir`。

## 作为库复用

```python
from word2md import convert_file, convert_bytes

result = convert_file("report.docx", "out", title="自定义标题")
print(result.pages[0].document_path)

data = open("slides.pptx", "rb").read()
result = convert_bytes(data, "slides.pptx", "out", render_slides=True)
```

## PPT 的前置条件

- Windows + 已安装 Microsoft PowerPoint（`POWERPNT.EXE`）。
- 服务通过 `render_pptx.ps1` 调用 PowerPoint COM：`Presentations.Open(..., WithWindow=false)`，按 1600px 宽等比导出 PNG。
- 如果机器没有 PowerPoint，可用 `--no-slides` 只提取 PPT 文字/表格/备注；或把 PPT 另存为 PDF 后自行渲染。
- 若 PowerPoint 已在运行，脚本只关闭自己打开的演示文稿，不会退出用户已有的 PowerPoint。

## 已知边界

- `.doc` / `.ppt` 旧二进制格式不支持；请先在 Office 中另存为 `.docx` / `.pptx`。
- PPT 的动画、切换效果、SmartArt 内部文字、图表完整数据系列未逐项还原；整页图片保证视觉完整，文字引述覆盖普通文本框、表格和备注。
- PPT 图表目前提取标题、系列名、分类和值；复杂图表以整页图片为准。
- OLE 解析是只读 CFB 实现，覆盖常见的 `Package` / `Contents` / `Ole10Native` 流；异常的第三方嵌入对象会保留原文件并给出 warning。
- 输出目录中的同名页面会按 `（文档）` / `（嵌入）` 自动避让；重复转换同一路径会覆盖上次生成的同名页面。

## 测试

```powershell
cd services\word2md
python -m unittest discover -s tests -v
```

PPT 渲染测试需要 PowerPoint，默认跳过；设置 `WORD2MD_TEST_PPT=1` 并提供 `WORD2MD_TEST_PPTX` 路径可启用。

## 设计说明

`word2md` 不使用 HTML 中间层（mammoth 等），而是直接解析 OOXML：

- `docx.py`：段落、样式、编号、表格、图片、OLE、代码块。
- `omml.py`：OMML → LaTeX。
- `pptx.py`：幻灯片顺序、文本/表格/备注、PowerPoint 导出。
- `assets.py`：输出根目录 + `pages/` + `assets/` 布局、SHA1 去重、相对链接。
- `model.py`：统一 block 模型 + 文档型/Tine 型两套 renderer。
- `converter.py`：编排、嵌入递归、页面命名、manifest。
- `server.py` / `cli.py`：服务与命令行入口。

这样做的好处是同一份解析结果可以稳定产出两种 Markdown，并且公式、嵌入对象、PPT 图片不会在 HTML 往返中丢失。
