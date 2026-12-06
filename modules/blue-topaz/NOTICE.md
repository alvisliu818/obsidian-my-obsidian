# Blue Topaz — 第三方来源与修改说明

- 上游：https://github.com/PKM-er/Blue-Topaz_Obsidian-css
- 版本：`2026120101.0.2`（manifest.json）
- 作者：WhyI & Pkmer
- 许可证：MIT（见本目录 `LICENSE`）
- 收编日期：2026-12-06

## 收编内容

这是一个**纯 Obsidian 主题**，不是插件。模块收编：

- `theme.css`（1.65MB，当前主题本体）
- `manifest.json`
- `LICENSE`
- `README.md`（上游说明）
- `Snippets/`（7 个可选 CSS 片段，约 1.77MB；其中
  `【FONT】Consolas-Bookerly.css` 约 1.5MB，字体已内嵌为 data URI）

上游根目录的 `obsidian.css`（3.24MB）是旧版/兼容主题文件，Obsidian 当前只读取
`theme.css`，因此没有收进仓库。`Snippets/` 是可选片段，随模块部署、由用户
按需安装，**不会自动启用**；片段文件名保持上游原文，安装时复制到
`.obsidian/snippets/`，同名文件会被覆盖。

## 本地修改

1. `theme.css` 的 `table-width` class-select 补了 `allowEmpty: false`。上游该
   设置缺这个字段，Style Settings v1.0.9 会把它记成 `MISSING_ALLOW_EMPTY`
   并在设置页顶部显示一条 Error；补上后与主题其他 class-select 一致，错误消失。
2. 没有改主题视觉规则；`theme.css` 其余内容保持上游原文。

## 模块行为

`modules/blue-topaz/src/main.ts` 把主题做成宿主的一个可选模块：

- **默认不安装、不切换主题**。升级聚合插件不会让桌面突然换肤。
- 设置页提供「安装 / 更新主题」「应用主题」「恢复原主题」三个按钮，以及
  「安装 / 更新 Snippets」按钮。
- 命令面板提供 `安装 / 更新 Blue Topaz 主题`、`应用 Blue Topaz 主题`、
  `恢复应用 Blue Topaz 前的主题`、`安装 / 更新 Blue Topaz Snippets`。
- 安装主题时从插件目录 `<插件目录>/blue-topaz/theme.css` 读取（由
  `scripts/deploy.mjs` 部署），写入 `.obsidian/themes/Blue Topaz/theme.css`
  与 `manifest.json`，再调用 `app.customCss.requestReadThemes()` 刷新主题列表。
- 安装主题时会顺带把 `<插件目录>/blue-topaz/Snippets/*.css` 复制到
  `.obsidian/snippets/`，但不会修改 `appearance.json`、不会启用任何片段。
- 应用时记住当前主题名；恢复时切回记下的主题（空字符串 = Obsidian 默认主题）。
- 主题 CSS 与 Snippets 不打进 `main.js`，避免每次启动解析大字符串。

## 部署

```powershell
# 首次安装 / 主题升级：全量部署会带 blue-topaz/（含 Snippets）
node scripts/deploy.mjs --vault "<库路径>"

# 只更新主题与 Snippets 资源
node scripts/deploy.mjs --vault "<库路径>" --only blue-topaz/theme.css,blue-topaz/Snippets
```

主题资源最终位于：

```
<库>/.obsidian/plugins/obsidian-my-obsidian/blue-topaz/theme.css
<库>/.obsidian/plugins/obsidian-my-obsidian/blue-topaz/manifest.json
<库>/.obsidian/plugins/obsidian-my-obsidian/blue-topaz/Snippets/*.css
```

应用后的主题位于：

```
<库>/.obsidian/themes/Blue Topaz/theme.css
<库>/.obsidian/themes/Blue Topaz/manifest.json
```

安装后的 Snippets 位于：

```
<库>/.obsidian/snippets/*.css
```

## Snippets 使用说明

- 片段需要用户手动在「设置 → 外观 → CSS 片段」里启用，模块不会自动开。
- `【Background】default-markdown-page-background.css` 依赖 Style Settings 的
  `Note-Page - Background-Image` 开关，并把值设为 `default` 才会生效。
- `speech bubbles-1.css` 与 `speech bubbles-2.css`、`vertical lines of list-1.css`
  与 `vertical lines of list-2.css` 分别是同一效果的两种样式，建议一次只启用一个。
- `【FONT】Consolas-Bookerly.css` 体积约 1.5MB，字体已内嵌，不会请求网络。
