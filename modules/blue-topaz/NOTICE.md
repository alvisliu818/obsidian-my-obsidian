# Blue Topaz — 第三方来源与修改说明

- 上游：https://github.com/PKM-er/Blue-Topaz_Obsidian-css
- 版本：`2026120101.0.2`（manifest.json）
- 作者：WhyI & Pkmer
- 许可证：MIT（见本目录 `LICENSE`）
- 收编日期：2026-12-06

## 收编内容

这是一个**纯 Obsidian 主题**，不是插件。模块只收编运行主题所需的最小集合：

- `theme.css`（1.65MB，当前主题本体）
- `manifest.json`
- `LICENSE`
- `README.md`（上游说明）

上游根目录的 `obsidian.css`（3.24MB）是旧版/兼容主题文件，Obsidian 当前只读取
`theme.css`，因此没有收进仓库；`Snippets/` 是可选片段（含 1.5MB 字体片段），
也不打进主题模块，避免把可选资源当默认行为。需要片段时按上游 README 手动放进
`.obsidian/snippets/`。

## 本地修改

1. `theme.css` 的 `table-width` class-select 补了 `allowEmpty: false`。上游该
   设置缺这个字段，Style Settings v1.0.9 会把它记成 `MISSING_ALLOW_EMPTY`
   并在设置页顶部显示一条 Error；补上后与主题其他 class-select 一致，错误消失。
2. 没有改主题视觉规则；`theme.css` 其余内容保持上游原文。

## 模块行为

`modules/blue-topaz/src/main.ts` 把主题做成宿主的一个可选模块：

- **默认不安装、不切换主题**。升级聚合插件不会让桌面突然换肤。
- 设置页提供「安装 / 更新主题」「应用主题」「恢复原主题」三个按钮。
- 命令面板提供 `安装 / 更新 Blue Topaz 主题`、`应用 Blue Topaz 主题`、
  `恢复应用 Blue Topaz 前的主题`。
- 安装时从插件目录 `<插件目录>/blue-topaz/theme.css` 读取（由
  `scripts/deploy.mjs` 部署），写入 `.obsidian/themes/Blue Topaz/theme.css`
  与 `manifest.json`，再调用 `app.customCss.requestReadThemes()` 刷新主题列表。
- 应用时记住当前主题名；恢复时切回记下的主题（空字符串 = Obsidian 默认主题）。
- 主题 CSS 不打进 `main.js`，避免每次启动解析 1.6MB 字符串。

## 部署

```powershell
# 首次安装 / 主题升级：全量部署会带 blue-topaz/
node scripts/deploy.mjs --vault "<库路径>"

# 只更新主题资源
node scripts/deploy.mjs --vault "<库路径>" --only blue-topaz/theme.css
```

主题资源最终位于：

```
<库>/.obsidian/plugins/obsidian-my-obsidian/blue-topaz/theme.css
<库>/.obsidian/plugins/obsidian-my-obsidian/blue-topaz/manifest.json
```

应用后的主题位于：

```
<库>/.obsidian/themes/Blue Topaz/theme.css
<库>/.obsidian/themes/Blue Topaz/manifest.json
```
