# Tine 大纲编辑器（Obsidian 模块）

把上游 Tine 0.10 的整块大纲编辑器原样搬进 Obsidian：SolidJS 前端跑在隔离 iframe 里，页面读写
通过 RPC 直接落到当前 Vault 的 `.md` 文件，YAML frontmatter 原样保留。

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

## 退出 Tine

- 视图右上角 `file-text` 按钮
- 命令「用 Obsidian 编辑器打开当前文件（退出 Tine）」（`open-current-as-markdown`）

退出走一次性放行，不会被路由规则弹回 Tine。

## 设置

模块设置页（插件设置里每个模块右侧的齿轮）只有一个文件夹清单文本框，输入后 0.5 秒防抖保存到
宿主 `data.json` 的 `modules["tine-outline-editor"].data.folders`。

## 结构

- `src/main.ts` — 视图注册、命令、`setViewState` 路由补丁（与 `md-editor` 的补丁叠加，本模块最后
  安装、先决策）
- `src/routing.ts` — 纯函数：解析页面属性、文件夹匹配、最终判定（有单测 `tests/routing.test.ts`）
- `src/view.ts` — iframe 宿主（`FileView`，因此 `workspace.getActiveFile()` 在 Tine 里也指向当前笔记）
- `src/bridge.ts` — RPC 协议、Vault 快照、frontmatter 保留、mtime 冲突检测、附件读写
- `src/server.ts` — 127.0.0.1 回环静态服务（带 token）
- `web/` — 前端壳（Vite，`--mode mock`）+ 把 `mockGraph` 换成 `graphRemote`
- `vendor/tine/` — 上游源码快照（AGPL-3.0，见 `NOTICE.md`）

## 测试

```powershell
npx vitest run tests/routing.test.ts          # 路由纯函数
pwsh -File tests/obsidian-test-desktop.ps1 -Open
node tests/routing-probe.mjs                  # 页面属性 / 文件夹 / 退出命令
node tests/obsidian-probe.mjs --command       # 编辑器渲染 + 真实编辑 + Ctrl+S 写回
```

测试库 `E:\HOME\Local\logseq-e2e-vault`，专用虚拟桌面，CDP 端口 9261。
