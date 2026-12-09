# OnlyOffice 模块收编说明

- 上游：<https://github.com/PixeroJan/obsidian-onlyoffice>
- 收编版本：`1.0.2`（manifest id：`onlyoffice`，commit `97e5b23`）
- 模块目录：`modules/onlyoffice/`
- 宿主模块 id：`onlyoffice`，`migrateFrom: "onlyoffice"`
- 上游许可：Unlicense（public domain，`LICENSE`，Copyright 已放弃）

## 为什么走预构建产物 require 桥

`main.cjs` 基于上游 `main.js`，做以下必要适配：

- webview 运行在 Obsidian 宿主（不是 Docker 容器内），`apiScriptUrl` 不能使用只在
  容器网络里生效的 `host.docker.internal`；当设置为 `host.docker.internal` 时改用
  `127.0.0.1`（Docker Desktop 已把 8080 映射到本机），远端服务器地址原样使用。
- 注入配置原先把 `Buffer` 生成的 UTF-8 base64 直接交给 `atob`，得到的是 Latin-1
  字节字符串，中文文件名在 OnlyOffice 标题栏会变成「å°‘...」；现在先用
  `Uint8Array + TextDecoder('utf-8')` 解码再 `JSON.parse`。

- 上游 esbuild 已把 `express`、`jose`、`mime-types` 等运行时依赖打进 bundle；宿主
  `node_modules` 没有这些包，源码直连需要另装一套依赖。
- OnlyOffice 原生批注 UI 由 `editorConfig.customization.comments` 控制；上游默认关闭。
  `.docx` 在开启「Word 持久化标注」时不使用原生 comments，改走本模块的侧车标注；
  `.xlsx/.pptx/.pdf` 仍保留原生批注，是否允许新增由 `document.permissions.comment`
  （只读文件为 false）决定。
- 上游源码 `main.ts` 采用非 strict 的 TS 4.7 配置，直接进入宿主严格 tsc 程序会带出
  `any` 与类型漂移噪音；沿用 drawio/fleurdict 的判据，类型由模块自己的 `tsconfig.json`
  独立校验，运行时通过 require 桥接入。
- `main.cjs` 仍依赖 Obsidian 的 `obsidian` 模块与 Electron/Node 内建模块，宿主 esbuild
  已把它们按 external 处理。

其余逻辑未改。

## Word 持久化标注（宿主新增）

参考 `E:\HOME\Code\siyuan\siyuan-virtual-tree` 的 OnlyOffice 标注实现，补齐
“选区气泡 → 右侧标注栏 → 侧车 Markdown → 重开恢复”链路。参考项目为 AGPL-3.0，
改编的插件资源位于 `annotation-plugin/`，许可全文见同目录
`LICENSE-AGPL-3.0.txt`；其余宿主代码仍按本模块 MIT 许可处理。

- `annotation-plugin/`：右侧面板、选区轮询、隐藏书签、高亮、文档保存；上游脚本中的
  `syfe-onlyoffice-plugin` 消息源改为 `obsidian-onlyoffice-plugin`，文案与端点改为
  Obsidian。`index.html`/`plugin.css`/`plugin.js`/`icon.svg` 由 esbuild 以文本模块
  打进 `main.cjs`，运行时不依赖独立资源目录。
- `annotation-format.ts`：侧车 Markdown 序列化/解析，沿用 `office-annotation:` HTML
  注释、`> 引文` 与 `- 批注：` 结构，头部标记
  `office-annotation-kind: onlyoffice`。
- `annotation-store.ts`：侧车放在 `Office标注/`，文件名为
  `OnlyOffice · <basename>（<源路径 hash8>）.md`；按源文件路径隔离同名文件，提供
  `load/save/ensureNote/openNote`。
- `main.ts`：新增标注会话、token→源文件映射、`/oo-plugin/annotations` 的 GET/POST
  CRUD、`/oo-plugin/save` 文档回写、`/oo-plugin/open` 打开侧车、`/oo-plugin/config.json`
  与静态插件资源；`editorConfig.plugins.pluginsData` 指向本地
  `/oo-plugin/config.json`，固定 GUID 为
  `asc.{6F1D7A64-6C1E-4E2B-9A7D-3C8B5E0F2A11}`。
- `embedded-editor.html`：顶层选区气泡；插件通过
  `window.top.postMessage({source:"obsidian-onlyoffice-plugin", ...})` 上报选区，
  顶层用 `MessagePort` 回传 `create-annotation` / `hide-bubble`；打开文档事件经
  `ipcRenderer.sendToHost('onlyoffice-annotation-host')` 转发宿主。
- 设置项「Word 持久化标注」默认开启；关闭时 `.docx` 回退到原生 comments。
- 参考实现只声明 `EditorsSupport: ["word"]`，本模块同样只对 Word 注入标注插件。

## 只读规则（宿主新增）

设置页提供三项规则，只对之后打开或重新打开的文档生效：

- `只读文件夹`：每行一个库内相对路径，按路径前缀匹配（含子文件夹）；`.` 表示整个库。
- `只读白名单（正则）`：每行一个 JS 正则，匹配库内相对路径即强制只读。
- `只读黑名单（正则）`：每行一个 JS 正则，命中后强制可编辑，优先于文件夹与白名单。

文件夹和白名单是并集；正则按不区分大小写编译，非法正则忽略（开启调试日志时在控制台提示）。
命中后设置 `editorConfig.mode = "view"`，并关闭 `document.permissions.edit` 等编辑权限；下载、打印、复制仍保留。

`main.cjs` SHA256：

```text
A113BE0411427A06B9AFB7508B4EC02FA5B71FA477565C1CE7B3E2F9FE6ABE49
```

改上游源码后，在 `modules/onlyoffice` 内安装依赖并 `npm run build`，再把生成的
`main.js` 复制为 `main.cjs`。

## 宿主适配

- 宿主 `startModule` 给实例注入自己的数据片，`loadData()/saveData()` 仍按上游原样
  调用，所以设置与 `data.json` 继承逻辑不改；首次从独立版 `onlyoffice` 的
  `data.json` 迁移。
- `manifest.dir` 保持宿主真实插件目录：本地 HTML 服务器从该目录读
  `embedded-editor.html`，新建文档时从 `assets/Start.docx / Start.xlsx / Start.pptx`
  取模板。两者由 `scripts/deploy.mjs` 一并部署；漏掉会表现为编辑器空白或新建失败。
- 设置页由宿主截获进「OnlyOffice」二级页，不单独占设置侧栏。
- 上游会尝试把 `.docx / .xlsx / .pptx / .pdf` 映射到自己的视图。Obsidian 核心已占用
  `.pdf`，插件自身对逐个扩展名的失败有 catch，并保留「Open with OnlyOffice」右键
  入口；其余三种由宿主 `bootBefore: "virtual-tree"` 抢在 virtual-tree 的只读 Office
  预览器之前注册（`registerExtensions` 先占者赢），因此正常点击 `.docx/.xlsx/.pptx`
  就进 OnlyOffice。关掉 OnlyOffice 后，virtual-tree 的只读预览器自然接回这些扩展名。
  由于扩展名归属在 boot 时固定，模块开关单独加 `restartOnEnable: true`：关闭或重新
  启用都提示重启，不做有时序缺口的 live reload。不要为了 `.pdf` 改上游注册逻辑。
- virtual-tree 的 `officeViewerEnabled` 仍控制其余 Office 扩展名（docm/dotx/rtf/odt/
  ods/odp 等）的只读预览；OnlyOffice 只接管它支持的 docx/xlsx/pptx。
- 需要本机 Docker 运行 OnlyOffice Document Server（默认 `http://127.0.0.1:8080`），
  端口与 JWT 密钥在模块设置页配置；模块本身只负责拉起本地 HTML/回调服务（动态端口）。
- 桌面专属：`<webview>` 与文件系统适配器在移动端不可用，descriptor 标
  `desktopOnly: true`。

## 文件说明

- `main.ts`、`esbuild.config.mjs`、`package.json`、`tsconfig.json`、`README.md`、
  `GUIDE.md`、`SERVER_SETUP.md` 为上游源码/文档快照，供追溯和以后重建。
- `main.cjs` 是宿主 require 桥的运行时依赖，必须入库（根 `.gitignore` 只忽略
  `main.js`，不忽略 `.cjs`）。
- `embedded-editor.html`、`assets/`、`styles.css` 为运行时附件/样式；样式已并入根
  `styles.css`，模块内副本仅作参考。
- `start-onlyoffice.*`、`remove-onlyoffice.bat` 是上游的 Docker 管理脚本，保留作参考；
  宿主不自动执行。
