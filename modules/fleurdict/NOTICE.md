# FleurDict 模块收编说明

- 上游：<https://github.com/gibsonchan-5/fleurdict>
- 收编版本：`1.5.11`（manifest id：`fleurdict`）
- 源码快照 commit：`1f23d0b45d4acc3a139d8e71d7f4f7c31c7852f7`
- 模块目录：`modules/fleurdict/`
- 宿主模块 id：`fleurdict`，`migrateFrom: "fleurdict"`
- 上游许可：MIT（`LICENSE`，Copyright (c) 2026 gibsonchan5）

## 为什么走预构建产物 require 桥

`main.cjs` 是上游 `src/main.ts` 经上游 esbuild 构建后的 CJS 产物（原 `main.js` 改名为 `.cjs`，强制按 CommonJS 解析），宿主通过 `require("../modules/fleurdict/main.cjs")` 接入：

- 上游的构建入口、CodeMirror external、CSS 处理与宿主根 esbuild 配置并不完全相同；直接让 `src/` 进宿主 tsc 还会触发宿主更严格的 `noUnusedLocals` / `noUnusedParameters` 规则。
- 因此按 `drawio` / `lmath` 的先例：模块保留上游源码和预构建产物，宿主只桥接产物；改上游源码后，在 `modules/fleurdict` 内执行 `npm run build`，再把生成的 `main.js` 复制为 `main.cjs`，最后重建宿主。

预构建 `main.cjs` SHA256：

```text
ACB64883374415D02532C27A4B00382C54E653EEC3214DFE3DC7D2D10147461F
```

## 宿主适配

- 宿主通过 `startModule` 给实例注入自己的数据片，上游 `loadData()/saveData()` 仍按原样调用；`manifest.dir` 保持宿主真实插件目录，密钥默认走 Obsidian `SecretStorage`，不写入模块数据片。
- 设置页由宿主截获进「FleurDict」二级页；数据片首次从独立版 `fleurdict` 的 `data.json` 继承。
- 上游 `styles.css` 原样并入根 `styles.css` 末尾（模块内保留参考副本）；选择器全部是 `.fleurdict-*` / `body.fleurdict-dragging`，未加宿主作用域，和上游一致。
- 视图类型 `fleurdict-wordbook-view`、`fleurdict-ai-sidebar` 由模块注册，宿主不额外代理。

## 文件说明

- `src/`、`docs/`、`README.md`、`CHANGELOG.md`、`DEPLOYMENT.md`、`package.json`、`tsconfig.json`、`esbuild.config.mjs` 等为上游源码/文档快照，供追溯和以后重新构建。
- `main.cjs` 是上游预构建产物（原 `main.js` 改名以强制 CommonJS 解析），宿主 require 桥的运行时依赖，必须入库。
- `styles.css` 是上游样式参考副本；实际生效的是根 `styles.css` 末尾追加的同内容段落。
