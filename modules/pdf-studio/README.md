# PDF Studio

PDF 标注中心，随 `obsidian-my-obsidian` 宿主一起加载。它不重复实现 PDF 渲染器，
而是复用 `office-suite` 的 `pdf-editor-view`，补上 PDF++ 风格的链接索引、选区
引用、批注导出和 PDF 转 Markdown。

## 功能

- **全库 PDF 标注索引**：扫描 Markdown 里的 `[[paper.pdf#page=3&selection=…]]`、
  Markdown 链接和嵌入链接，按 PDF 分组，显示页码、颜色、引文、评论和来源行。
- **范围切换**：全库 / 当前 PDF / 当前笔记，搜索过滤，按 PDF 折叠。
- **回跳**：点条目回来源笔记对应行；点页码在 PDF 编辑器里滚到对应页。
- **复制选区引用**：从 PDF 当前选区生成 callout / 引用 / 纯链接三种格式。
- **恢复选区高亮**：打开带 `selection=` 的深链时，在 PDF 页面上短暂画出选区。
- **原生批注导出**：把 PDF 里的高亮/下划线/便签格式化成可回跳的 callout 块。
- **PDF 转 Markdown**：用 pdf.js 逐页提取文本，失败时回退到 `text-extractor`。
- **标注报告**：生成全库或单 PDF 的标注报告。

## 命令

- `PDF Studio：打开标注中心`
- `PDF Studio：查看当前 PDF 的标注`
- `PDF Studio：复制当前 PDF 选区引用`
- `PDF Studio：提取当前 PDF 为 Markdown`
- `PDF Studio：选择 PDF 并提取文本`
- `PDF Studio：导出当前 PDF 原生批注`
- `PDF Studio：插入当前 PDF 原生批注`
- `PDF Studio：生成全库 PDF 标注报告`
- `PDF Studio：生成当前 PDF 标注报告`
- `PDF Studio：刷新`
- `PDF Studio：复制当前页链接`

## 设置

- `maxFiles`：最多扫描多少篇 Markdown（默认 2000）
- `maxAnnotations`：最多收录多少条标注（默认 5000）
- `includeEmbeds`：是否收录 `![[paper.pdf]]` 嵌入
- `reportFolder` / `extractFolder`：报告与文本输出目录
- `includePageHeadings`：文本提取是否保留 `## 第 N 页` 标题
- `selectionFormat`：复制选区的格式（callout / quote / link）
- `selectionColor`：没有读取到 PDF 当前颜色时使用的默认颜色
- `restoreSelection`：是否恢复 `selection=` 深链的短暂高亮

## 兼容

- PDF 渲染、原生批注读写依赖 `office-suite` 的 `pdf-editor-view`。
- 侧栏索引与文本提取不依赖 Node API；PDF 编辑器本身在移动端是否可用由
  `office-suite` 决定。
- `src/main.ts` 会包一层 `WorkspaceLeaf.openFile`，从 `eState.subpath` 拿到
  真正的 `#page=…&selection=…`，因为 Obsidian 不把它放进 `getViewState().state`。

## 测试

```powershell
npx vitest run --root modules/pdf-studio --reporter=dot
```

纯函数单测覆盖链接解析/构建、选区坐标、Markdown 文本生成。
