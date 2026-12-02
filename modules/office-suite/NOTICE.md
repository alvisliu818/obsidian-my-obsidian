# Office Suite 模块收编说明

- 上游：<https://github.com/VishalRashmika/office-suite>
- 收编版本：`1.4.1`（commit `ce292fe`，GPL-3.0-or-later，见 `LICENSE`），并在收编快照上增加本地只读规则补丁
- 模块目录：`modules/office-suite/`
- 宿主模块 id：`office-suite`，`migrateFrom: "office-suite"`
- 宿主 manifest 覆盖：`version: "1.4.1"`；`desktopOnly: true`

## 为什么走预构建产物 require 桥

上游 esbuild 已把 `jszip`、`pdf-lib`、`prosemirror-*` 等运行时依赖打进
`main.js`（约 1.08 MB）；宿主自己的 `node_modules` 没有这套依赖，源码直连会
要求宿主再装一套 Office 编辑栈。沿用 drawio / fleurdict / onlyoffice 的判据：

- 类型由模块自己的 `tsconfig.json` 独立校验；
- 运行时把上游 `main.js` 原样复制为 `main.cjs`，由宿主 `require()` 载入；
- `main.cjs` 仍依赖 `obsidian` / `electron`，宿主 esbuild 已按 external 处理。

上游产物已做本地只读补丁，当前 `main.cjs` SHA256：

```text
9F549C2F974D475376A46BCF5C31F6A91C99E0D43E4B366EAD182F1DC620BB42
```

改上游后，在模块目录内 `npm ci && npm run check && npm test && npm run build`，再把
生成的 `main.js` 复制为 `main.cjs`，并重新合并 `styles.css`。

## 宿主适配

- 设置页由宿主截获进「Office Suite」二级页；上游 `loadData()/saveData()` 不改，
  数据片由宿主 `startModule` 注入。独立版 `office-suite` 的 `data.json` 首次启动
  通过 `migrateFrom` 迁入。
- **扩展名优先级**：Office Suite 与 OnlyOffice 都注册 `.docx/.xlsx/.pptx/.pdf`。
  宿主把 Office Suite 排到 OnlyOffice 之前（`bootBefore: "virtual-tree"`；因为
  OnlyOffice 也会提前到 virtual-tree 前，bootBefore 不传递，直接写 virtual-tree
  才能让两轮移动后仍保持 Office Suite 在最前）。OnlyOffice 注册失败后会自动安装
  「Open with OnlyOffice」右键入口，两套编辑器都可达。
- Office Suite 自己会尝试注销核心 `.pdf` 并接管，这是上游行为；PDF 因此进入
  `pdf-editor-view`，不再进入 Obsidian 核心 PDF 视图。OnlyOffice 的 PDF 注册会
  失败并落到右键入口。若不希望接管 PDF，需要另改上游 `src/main.ts` 的注册段。
- 扩展名归属在 boot 时固定，模块开关用 `restartOnEnable: true`：打开/关闭只保存
  状态并提示重启，避免 live reload 留下半接管状态。
- `styles.css`（119,514 字节）已按 marker 并入根 `styles.css`；模块内 `styles.css` 是
  参考副本，实际生效的是根文件。重跑 `node scripts/merge-office-suite-styles.mjs`
  可幂等重建，且不会删除其后的 OnlyOffice 样式段。
- 无 Docker、无外部服务、无运行时附件；`main.cjs` 已包含全部第三方依赖。
- 桌面专属：原生文件解析/二进制写回依赖 Electron 与文件系统，descriptor 标
  `desktopOnly: true`。

## 本地补丁：只读规则

设置键（均为多行字符串，默认空）：

- `readOnlyFolders`：每行一个库内相对文件夹；命中该文件夹或任一子目录即只读；`.` 表示整库。
- `readOnlyWhitelist`：每行一个 JavaScript 正则；匹配文件路径即只读。
- `readOnlyBlacklist`：每行一个 JavaScript 正则；命中优先于文件夹和白名单，强制可编辑。

匹配规则由 `src/settings/office-settings.ts` 的 `isReadOnlyPath()` 实现：路径统一为正斜杠、
去掉首尾斜杠、忽略大小写；非法正则静默忽略。是否只读在文件打开时计算，改动规则后需要
重新打开文件或标签页。

接入范围：

- **DOCX**：不创建工具栏；ProseMirror `editable=false`；拦截 `dispatchTransaction` 的
  `docChanged`、粘贴/拖放；关闭失焦保存；`scheduleSave/saveNow/requestSave` 空转。文本仍可选中复制。
- **XLSX/CSV/TSV**：不创建工具栏和公式栏；网格禁止进入单元格编辑、隐藏行列 resizer；
  sheet 标签禁止重命名/新增；所有变更入口和保存入口前置 guard。
- **PPTX**：隐藏新增/复制/删除/排序/插入文本框/插入形状/保存等控件；舞台禁止元素选择和
  双击文本编辑；侧栏隐藏增删改；备注只读；变更与保存入口 guard。
- **PDF**：隐藏标注、配色、页面旋转/复制/插入/删除、撤销/重做、保存等控件；不再创建
  文本选择操作条；通过 CSS 关闭标注覆盖层指针事件，已有标注可见但不可编辑；页面与保存
  操作 guard。这是 UI 层只读，不是逐页编辑器状态机的完整改造。

只读横幅由 `src/presentation/common/read-only-banner.ts` 提供。逻辑测试在
`scripts/test-readonly-suite.ts`，已接入 `scripts/test-all.ts`。

## 文件说明

- `src/`、`scripts/`、`tsconfig.json`、`esbuild.config.mjs`、`package.json`、
  `package-lock.json`：上游源码/测试/构建快照，供追溯和重建；其中只读规则、设置页和
  四种视图为本地修改。
- `main.cjs`：宿主 require 桥运行时，必须入库（根 `.gitignore` 只忽略 `main.js`）。
- `manifest.json`、`README.md`、`LICENSE`、`versions.json`：上游元数据与许可。
- `styles.css`：上游样式快照，实际由根 `styles.css` 合并生效。
