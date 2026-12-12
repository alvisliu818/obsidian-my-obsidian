# Nested Properties

Tine 的嵌套 YAML 属性编辑模块。它把一条复杂 frontmatter 属性（对象、数组、对象数组）解析成树，提供：

- 逐层展开/收起；
- 标量就地编辑，保留 string / number / boolean / null / date 类型；
- 对象增删键、数组增删项、数组项上下移动；
- 一键序列化回 `key:\n  child: value` 形式的 YAML 片段。

这是从 Michael Naumov 的 [Nested Properties](https://github.com/mnaoumov/obsidian-nested-properties)（MIT）中抽取、改写出的纯数据层，不包含其 Obsidian 属性面板的 DOM patch。Tine 通过 `src/components/NestedPropertyModal.tsx` 使用本模块；宿主插件通过 `modules/tine-upstream/src/nestedProperties.ts` 单一入口引用它。

## 文件

- `src/types.ts` — 节点、路径、解析结果类型。
- `src/value.ts` — 类型判断、树构建、摘要、标量解析。
- `src/path.ts` — 不可变路径读写、增删、数组移动。
- `src/yaml.ts` — 一条属性片段的 YAML 解析与序列化。
- `tests/nested-properties.test.ts` — 13 个单元测试。

## 约定

- 只处理 Tine 已经包装成 `{"yaml":"..."}` 的复杂属性；普通标量属性仍走 Tine 原有属性行。
- 树形保存会重写该顶层键的 YAML，原片段里的注释和特殊排版不保留；需要逐字保留时使用“原文”编辑器。
- 解析日期使用 js-yaml 默认 schema，日期值按 `YYYY-MM-DD` 或 ISO 时间写回。
