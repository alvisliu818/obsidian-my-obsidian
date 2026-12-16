/**
 * My Obsidian — one plugin hosting several of the author's add-ons.
 *
 * Each module is the ORIGINAL plugin class, unmodified: it still calls
 * `this.loadData()` / `this.saveData()` and still thinks it owns its data.json.
 * What makes four of them coexist is two things done here:
 *
 *  1. every instance gets its own slice of our single data.json (its `loadData`
 *     returns `settings.modules[id].data`, its `saveData` writes it back), and
 *  2. it is handed the host's manifest, so `manifest.dir` points at the one
 *     real plugin folder — sidecar files (wasm, preload scripts) land in the
 *     same place they did before.
 *
 * That is the whole trick. No module had to be rewritten to become a module.
 */
import { Notice, Platform, Plugin, TFile } from "obsidian";
import type { App, EventRef, PluginManifest } from "obsidian";
import {
	DEFAULT_SETTINGS,
	MyObsidianSettingTab,
	defaultModuleState,
	type ModuleDescriptor,
	type ModuleState,
	type MyObsidianSettings,
	type SubPluginLike,
	type HostServices,
} from "./settings";
import {
	installMenuScrollController,
	refreshRibbonScrollFollow,
	setMenuFollowMouseScroll,
	setRibbonFollowMouseScroll,
	setSidebarClickKeepScroll,
	stopRibbonScrollFollow,
	stopSidebarClickGuard,
} from "./menuScroll";
import {
	captureRibbonOrder,
	installRibbonDedupe,
	normalizeRibbon,
	refreshRibbonIcons,
	scheduleRibbonDedupe,
	startRibbonIconWatch,
	stopRibbonIconWatch,
	sweepRibbonDuplicates,
} from "./ribbonDedupe";
import { ScreenWakeService } from "./screenWake";
import { dedupeSingletonWorkspaceLeaves } from "./workspaceDedupe";
import type {
	DataPreview,
	DiagnosticsConflict,
	DiagnosticsSnapshot,
	ModuleDiagnosticRow,
	RuntimeSnapshot,
	SettingsSnapshotInfo,
} from "./diagnosticsTypes";
import { emptyIndexSnapshot, type IndexJobResult, type IndexRuntimeSnapshot } from "../modules/shared/indexRuntime";
import { getExternalStorageRoot, setExternalStorageRoot } from "../modules/shared/vaultRuntime";
import type {
	ConfigProfileModuleInfo,
	ConfigProfileSnapshot,
} from "../modules/shared/configProfiles";
import { COMMUNITY_PREBUILT_MODULES } from "./communityPrebuilt";
import {
	formatRuntimeBytes,
	formatRuntimeCount,
	formatRuntimeDuration,
	formatRuntimePercent,
} from "./runtimeStatus";

import VirtualTreePlugin from "../modules/virtual-tree/src/main";
import CodeEditorPlugin from "../modules/code-editor/src/main";
import LogseqEditorPlugin from "../modules/md-editor/src/main";
import { ExternalCodeView, VIEW_TYPE_EXTERNAL_CODE } from "../modules/md-editor/src/views/ExternalCodeView";
import BrowserPlugin from "../modules/browser/src/main";
import JupyterNotebookPlugin from "../modules/jupyter/src/main";
import BreadcrumbNavPlugin from "../modules/breadcrumb/src/main";
import LifePlugin from "../modules/life/src/main";
import DocAssistPlugin from "../modules/doc-assist/src/main";
import MaterialIconThemePlugin from "../modules/material-icon-theme/src/main";
import TraceTimePlugin from "../modules/tracetime/src/main";
import AIImageAnalyzerPlugin from "../modules/ai-image-analyzer/src/main";
// omnisearch 的两个可选依赖插件收编（2026-10-31，各自 NOTICE 有出处与适配
// 记录）。必须在 omnisearch descriptor **之前**登记：boot 顺序即数组顺序，
// omnisearch 的设置页/索引期会读它们的实例与 api。
import CMChsPatchPlugin from "../modules/cm-chs-patch/src/chsp-main";
import TextExtractorPlugin from "../modules/text-extractor/plugin/src/main";
import OmnisearchPlugin from "../modules/omnisearch/src/main";
import ObsidianGitPlugin from "../modules/obsidian-git/src/main";
import SaveControlPlugin from "../modules/save-control/src/main";
import OpenTabSettingsPlugin from "../modules/open-tab-settings/src/main";
// current-view v1.6.4（Lucas Ostmann，MIT，2026-12-01 并入）：按文件夹/文件
// 模式/标签/frontmatter 自动切换阅读、实时预览与源码视图；源码 9 个 TS 文件、
// 零第三方运行依赖，宿主严格配置下走源码直连。独立版 data.json 由
// migrateFrom 首次继承，适配溯源见 modules/current-view/NOTICE.md。
import CurrentViewPlugin from "../modules/current-view/src/main";
// Blue Topaz 主题（WhyI & Pkmer，MIT，2026-12-06 并入）：纯主题资源，不是
// 插件；模块只提供本地安装/应用/恢复，默认不改用户主题。见
// modules/blue-topaz/NOTICE.md。
import BlueTopazPlugin from "../modules/blue-topaz/src/main";
import { installCreateAndOpenMarkdownHook } from "../modules/shared/newNoteTemplate";
import AttachmentManagerPlugin from "../modules/attachment-manager/src/main";
import AudioRecorderPlugin from "../modules/audio-recorder/src/main";
import MediaJournalPlugin from "../modules/media-journal/src/main";
import MusicPlayerPlugin from "../modules/music-player/src/main";
import AudioPlayerPlugin from "../modules/audio-player/src/main";
import ScrollingPlugin from "../modules/scrolling/src/core/main";
import RibbonOrganizerPlugin from "../modules/ribbon-organizer/src/main";
const SRPlugin = (
	require("../modules/spaced-repetition/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
import AbstractFolderPlugin from "../modules/abstract-folder/main";
import MomentumPlugin from "../modules/momentum/src/main";
import HearthPlugin from "../modules/hearth/src/main";
// latex-delimiter-renderer v1.0.4（Andreas Burger，MIT）：只有两个文件，且在
// 宿主严格配置（strict + noUnusedLocals）下零错误 → 按收编判据走**源码直连**，
// 不需要 require 桥。它是 `\(…\)` / `\[…\]` 公式渲染的正主，见模块内 NOTICE。
import LatexDelimiterRendererPlugin from "../modules/latex-delimiter-renderer/src/main";
// myst-reader v1.0.5（yoav-palti，MIT，2026-12-05 并入）：原生 Markdown 的
// 阅读模式 + Live Preview 支持 MyST 指令；源码直连（只依赖 Obsidian 导出的
// CM6，宿主构建已 external）。源码/样式/许可见 modules/myst-reader。
import MySTReaderPlugin from "../modules/myst-reader/src/main";
// Fold Anywhere v2.1.1（Boninall，MIT，2026-12-03 并入）：源码直连。上游
// 只依赖 Obsidian 导出的 CM6（@codemirror/* 在宿主构建里全部 external），
// 另有 monkey-around（仓内已有依赖）；适配见模块 NOTICE。
import FoldAnywherePlugin from "../modules/fold-anywhere/src/foldAnyWhereIndex";
// 自研统一索引搜索（modules/index-core 的消费层）：node:sqlite 磁盘索引，
// 与 omnisearch（minisearch/内存）平行，桌面端专用（node:sqlite 需要 Electron）。
import UnifiedSearchPlugin from "../modules/unified-search/src/main";
// code-link v1.0.4（observerw，MIT）：源码只做了相对导入改写（宿主 src/* 别名
// 已被 obsidian-git 占用）即通过宿主严格配置 → 源码直连，无需 require 桥；
// tree-sitter 核心 wasm 构建期内嵌（见模块 NOTICE 与根 esbuild.mjs）。
import CodeLinkPlugin from "../modules/code-link/src/main";
// find-unlinked-files v1.11.0（Vinzent03，MIT，2026-11-30 并入）：源码直连
//（5 个 TS 文件、零第三方运行依赖、零 CSS，宿主严格配置零错误）；上游
// README/manifest 原样随模块收录，适配与溯源见 modules/find-unlinked-files/NOTICE。
import FindOrphanedFilesPlugin from "../modules/find-unlinked-files/src/main";
// 2026-12-04 自建模块（源码在 modules/<id>，与宿主一起打成单个 main.js）
import DiagnosticsPlugin from "../modules/diagnostics/src/main";
import BetterManagerPlugin from "../modules/better-manager/src/main";
import ConfigProfilesPlugin from "../modules/config-profiles/src/main";
import VaultLintPlugin from "../modules/vault-lint/src/main";
import TagPagesPlugin from "../modules/tag-pages/src/main";
import NoteInsightsPlugin from "../modules/note-insights/src/main";
import TtsReaderPlugin from "../modules/tts-reader/src/main";
import HeadingToolsPlugin from "../modules/heading-tools/src/main";
import TaskCenterPlugin from "../modules/task-center/src/main";
// PDF Studio（2026-12-13 自建）：把 PDF++ 链接、PDF 标注汇总、原生批注导出和
// PDF 转 Markdown 收进一个模块；PDF 渲染仍由 office-suite 的 pdf-editor-view
// 负责，本模块只做索引、桥接和转换。
import PdfStudioPlugin from "../modules/pdf-studio/src/main";
import TimeMachinePlugin from "../modules/time-machine/src/main";
import VaultLogPlugin from "../modules/vault-log/src/main";
import TriagePlugin from "../modules/triage/src/main";
import TrashPlugin from "../modules/trash/src/main";
import MaintenancePlugin from "../modules/maintenance/src/main";
import ObsidianMessagesPlugin from "../modules/obsidian-messages/src/main";
// Tine 大纲编辑器（2026-12-07 自建）：上游 Tine 0.10 的完整 SolidJS 页面/块
// 编辑器跑在独立 iframe 里，图的读写经 RPC 落到当前 Vault；默认只手动打开，
// 需要时可按页面属性（editor: tine）或文件夹清单接管 Markdown 打开。
import TineOutlinePlugin from "../modules/tine-outline-editor/src/main";
// plugin-community（自研，2026-11-23 自 plugin-market 抽出更名）：社区插件页
// 增强——详情顶部区可选中复制（核心 user-select:none 传导）、备注/标签评价、
// 按标签筛选、GitHub 链接旁一键克隆插件源码（克隆后按模板复制插件目录）。
import PluginCommunityPlugin from "../modules/plugin-community/src/main";
// file-props（自研,2026-11-22）：任意文件/文件夹的自定义属性——权威数据在
// daemon 库 file_props 表（全量重建不清），右键编辑 + 属性浏览器筛选查看。
import FilePropsPlugin from "../modules/file-props/src/main";
// Super Useful SQL v0.2.1（serena-sheng,MIT）：上游只发布构建产物（无源码
// 目录,见 modules/super-useful-sql/NOTICE.md）——require 桥取 Plugin 子类。
// 产物内 require('obsidian')/require('node:sqlite') 均为 esbuild external。
const SuperUsefulSqlPlugin = require("../modules/super-useful-sql/main.cjs") as unknown as new (
	app: unknown,
	manifest: unknown,
) => SubPluginLike;
// LLM Hub v0.39.5（takeshy，MIT）：源码随主仓跟踪在 modules/llm-hub（不再嵌套
// 独立 .git；main.js 作为宿主 require 桥的运行时产物一并入库）。
//
// 与其它模块不同,这里取的是上游**已构建产物** main.js,不是源码直连：上游构建
// 链有一整套前置无法在宿主 esbuild 里等价复现——buildChatStyles() 生成 chat-ui
// 样式、process-shim.js 注入、`src/*` baseUrl 裸导入（与宿主 tsconfig/esbuild 给
// obsidian-git 占用的同名别名正面冲突）、langfuse 兼容补丁、@google/genai 走
// /web 变体。复刻它等于长期维护第二份构建配置，所以沿用 super-useful-sql 的
// require 桥先例：**改 llm-hub 源码后必须先在 modules/llm-hub 里 `npm run build`**，
// 再构建宿主。
//
// try/catch 是必需的：esbuild 给 CJS 桥的初始化是惰性的（require 时才执行），
// 上游产物一旦在顶层抛错只丢 llm-hub 这一行（设置页看不到它，控制台有原因），
// 不会把宿主 main.js 的加载一起带走。
let LlmHubPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const llmHubEntry = require("../modules/llm-hub/main.js") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	LlmHubPlugin = llmHubEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] llm-hub: 预构建产物载入失败（先在 modules/llm-hub 里 npm run build）",
		e,
	);
}
// Sync Engine v3.4.3（Hēsperus，MIT，2026-12-02 并入）：S3 / WebDAV / GDrive /
// Dropbox 同步 + 端到端加密 + 智能合并。上游是 Bun + Turbo + tsdown 的独立
// 插件工程（Solid/UnoCSS、自研 SynthKernel），源码直连宿主的 esbuild/tsc 会
// 与别名和严格类型检查冲突，因此沿用 llm-hub/lmath 的 **预构建产物 + require
// 桥**：改上游源码后先在 modules/sync-engine 内用 Bun 1.4.4 重新 build，再构建
// 宿主。产物是 CJS，`module.exports` 直接是 Plugin 子类（没有 default 包装）。
// 后端模块（s3/encryption/...）是运行时按 magic bytes 发现并加载的独立 .js，
// 随 dist/modules 一起部署到插件目录的 modules/，不进入宿主 bundle。
// 宿主 esbuild 的 .js 解析会受上游 package.json 的 `"type": "module"` 影响，
// 把 CJS 产物当成 ESM（commonjs-variable-in-esm 告警），所以产物落盘为
// `dist/main.cjs`，由宿主按扩展名直接走 CJS。
let SyncEnginePlugin: ModuleDescriptor["cls"] | null = null;
try {
	const syncEngineEntry = require("../modules/sync-engine/dist/main.cjs") as
		| (new (app: unknown, manifest: unknown) => SubPluginLike)
		| {
				default: new (app: unknown, manifest: unknown) => SubPluginLike;
		  };
	SyncEnginePlugin = (typeof syncEngineEntry === "function"
		? syncEngineEntry
		: syncEngineEntry.default) as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] sync-engine: 预构建产物载入失败（先在 modules/sync-engine 内构建 dist/main.js 并复制为 main.cjs）",
		e,
	);
}
// LMath v2.0.1（Lenin，MIT）：整仓嵌套在 modules/lmath，不保留上游 .git，
// 源码与构建产物全部随宿主 git 跟踪（main.js 由 .gitignore 白名单放行）。
// 与 llm-hub 同款取上游**已构建产物** main.js：mathjs 依赖打进包、.ttf 字体靠
// 上游 esbuild 的 dataurl loader 内嵌，源码直连会让宿主的 CSS loader 直接编译失败。
// 改 lmath 源码后必须先在 modules/lmath 里 `npm run build`，再构建宿主。
let LMathPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const lmathEntry = require("../modules/lmath/main.js") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	LMathPlugin = lmathEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] lmath: 预构建产物载入失败（先在 modules/lmath 里 npm run build）",
		e,
	);
}
// Templater v2.27.0（SilentVoid，AGPL-3.0-only，2026-12-02 并入）：模板引擎
// （`<% … %>` 变量/函数/JS、模板文件夹、模板热键、启动模板、文件夹/正则模板、
// 用户脚本与系统命令）。上游 esbuild 带 esbuild-plugin-toml、rusty_engine wasm
// 内嵌、GitHub 版 @codemirror/language 与 `src/*` baseUrl 裸导入，宿主无法等价
// 复现；沿用 lmath/drawio 的预构建产物 + require 桥。改源码后先在
// modules/templater 内 `pnpm run build`，再构建宿主。产物是 CJS，导出为
// `{ default: Plugin 子类 }`。许可证与适配见 modules/templater/NOTICE.md。
let TemplaterPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const templaterEntry = require("../modules/templater/main.js") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	TemplaterPlugin = templaterEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] templater: 预构建产物载入失败（先在 modules/templater 里 pnpm run build）",
		e,
	);
}
// CSS Editor v1.15.0（Zachatoo，MIT，2026-12-02 并入）：CSS 片段管理
// （创建/快速切换/删除/启停）。上游编辑器部分是 CodeMirror 视图；宿主版
// 已删掉该视图，片段统一交给 md-editor 的 ExternalCodeView（Monaco）打开。
// 上游源码用 `src/*` baseUrl 裸导入 + svg text loader，因此保留其模块内
// esbuild 配置，走预构建 main.js + require 桥。产物 CJS 导出 `{ default }`。
// 许可证与适配见 modules/css-editor/NOTICE.md。
let CssEditorPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const cssEditorEntry = require("../modules/css-editor/main.js") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	CssEditorPlugin = cssEditorEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] css-editor: 预构建产物载入失败（先在 modules/css-editor 里 npm run build）",
		e,
	);
}
// Style Settings v1.0.9（mgmeyers，GPL-3.0，2026-12-06 并入）：解析主题 /
// 片段 / 插件 CSS 里的 `@settings` 注释，渲染成可持久化的变量控件。上游
// esbuild 把 CSS 与 Pickr 打进 main.css，宿主走预构建 main.js + require 桥；
// 许可证与依赖替换见 modules/style-settings/NOTICE.md。
let StyleSettingsPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const styleSettingsEntry = require("../modules/style-settings/main.js") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	StyleSettingsPlugin = styleSettingsEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] style-settings: 预构建产物载入失败（先在 modules/style-settings 里 node esbuild.config.mjs production）",
		e,
	);
}
// Editing Toolbar v4.1.15（Cuman，MPL-2.0，2026-12-06 并入）：Word 风格编辑
// 工具栏、自定义命令、格式刷与 AI 助手。上游 Rollup 预构建把 CodeMirror
// 扩展与 Sortable/Pickr 打进 main.js；样式是独立的 styles.css，已由
// scripts/merge-editing-toolbar-styles.mjs 合并进根 styles.css。
// 许可证与 Pickr 依赖替换见 modules/editing-toolbar/NOTICE.md。
let EditingToolbarPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const editingToolbarEntry = require("../modules/editing-toolbar/main.js") as
		| (new (app: unknown, manifest: unknown) => SubPluginLike)
		| { default: new (app: unknown, manifest: unknown) => SubPluginLike };
	const editingToolbarCtor =
		typeof editingToolbarEntry === "function" ? editingToolbarEntry : editingToolbarEntry.default;
	EditingToolbarPlugin = editingToolbarCtor as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] editing-toolbar: 预构建产物载入失败（先在 modules/editing-toolbar 里 npm run build）",
		e,
	);
}
// Drawio v0.7.2（doge-liang，MIT，2026-12-01 并入）：代码块 / `![[x.drawio]]`
// 嵌入 / 独立 `.drawio` 文件三种入口；预览用上游内嵌的 GraphViewer（离线），
// 编辑器可选独立安装的 offline webapp、在线 diagrams.net 或自定义地址。
// 上游自己的 esbuild 有 `.txt` loader、viewer 消毒与 dynamic-import 降级，
// 因此走 release 预构建 main.cjs 的 require 桥（同 lmath/llm-hub）；离线
// webapp 不随仓库提交，设置页一键安装到宿主插件目录，见 modules/drawio/NOTICE.md。
let DrawioPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const drawioEntry = require("../modules/drawio/main.cjs") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	DrawioPlugin = drawioEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] drawio: 预构建产物载入失败（检查 modules/drawio/main.cjs 是否存在）",
		e,
	);
}
// Excalidraw 2.29.4（Zsolt Viczian，AGPL-3.0，2026-12-03 并入）：官方 release
// 预构建 main.cjs 的 require 桥（入口直接导出 Plugin 类，不是 { default }）。
// release 自带 React 19 运行时，顶层只 require obsidian/@codemirror/@lezer，
// 与宿主 external 对齐；改上游后重建并替换 main.cjs/合并 styles.css，见
// modules/excalidraw/NOTICE.md。
let ExcalidrawPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const excalidrawEntry = require("../modules/excalidraw/main.cjs") as
		| (new (app: unknown, manifest: unknown) => SubPluginLike)
		| { default: new (app: unknown, manifest: unknown) => SubPluginLike };
	const excalidrawCtor = typeof excalidrawEntry === "function"
		? excalidrawEntry
		: excalidrawEntry.default;
	ExcalidrawPlugin = excalidrawCtor as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] excalidraw: 预构建产物载入失败（检查 modules/excalidraw/main.cjs 是否存在）",
		e,
	);
}
// FleurDict v1.5.11（gibsonchan5，MIT，2026-12-01 并入）：划词查词、PDF 双击/
// 右键查词、AI 翻译与详解、生词本、SM-2 闪卡复习。模块带源码与上游预构建
// main.cjs，沿用 drawio 的 require 桥；改上游源码后需在 modules/fleurdict 内
// npm run build，再把 main.js 复制为 main.cjs。密钥默认走 Obsidian SecretStorage。
let FleurDictPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const fleurdictEntry = require("../modules/fleurdict/main.cjs") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	FleurDictPlugin = fleurdictEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] fleurdict: 预构建产物载入失败（检查 modules/fleurdict/main.cjs 是否存在）",
		e,
	);
}
// OnlyOffice 1.0.2（PixeroJan，Unlicense，2026-12-02 并入）：用本机 Docker 里的
// OnlyOffice Document Server 编辑 DOCX/XLSX/PPTX/PDF；本地 HTML 服务提供
// embedded-editor.html，回调服务接收保存。上游 esbuild 已把 express/jose/
// mime-types 打进 bundle，宿主没有这些依赖，因此走预构建 main.cjs 的 require
// 桥（同 drawio/fleurdict）；运行时附件由 deploy.mjs 一并部署。
let OnlyOfficePlugin: ModuleDescriptor["cls"] | null = null;
try {
	const onlyOfficeEntry = require("../modules/onlyoffice/main.cjs") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	OnlyOfficePlugin = onlyOfficeEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] onlyoffice: 预构建产物载入失败（检查 modules/onlyoffice/main.cjs 是否存在）",
		e,
	);
}
// Office Suite 1.4.1（VishalRashmika，GPL-3.0-or-later，2026-12-02 并入）：原生
// DOCX/XLSX/PPTX/PDF/CSV/TSV WYSIWYG 编辑，不依赖 Docker/外部服务。上游
// esbuild 已把 jszip/pdf-lib/prosemirror 等依赖打进 bundle，宿主没有这些包，
// 因此同样走预构建 main.cjs 的 require 桥；运行时不需要额外附件。
let OfficeSuitePlugin: ModuleDescriptor["cls"] | null = null;
try {
	const officeSuiteEntry = require("../modules/office-suite/main.cjs") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	OfficeSuitePlugin = officeSuiteEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] office-suite: 预构建产物载入失败（检查 modules/office-suite/main.cjs 是否存在）",
		e,
	);
}
// Commander v0.7.1（jsmorabito & phibr0，MIT，2026-12-02 并入）：用按钮/菜单/
// 状态栏/页面头部等可视化编辑器整理 Obsidian 界面，支持图标、隐藏项、宏与
// 启动宏。上游是 Preact + SCSS + Tailwind + `src/*` baseUrl 别名的独立构建链，
// 且 `src/*` 别名会与宿主 obsidian-git 的别名冲突；因此沿用 drawio/fleurdict
// 的预构建 main.cjs require 桥。改上游源码后先在 modules/commander 内构建，
// 再复制 main.js 为 main.cjs 并合并 styles.css，见 modules/commander/NOTICE.md。
let CommanderPlugin: ModuleDescriptor["cls"] | null = null;
try {
	const commanderEntry = require("../modules/commander/main.cjs") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	};
	CommanderPlugin = commanderEntry.default as unknown as ModuleDescriptor["cls"];
} catch (e) {
	console.error(
		"[my-obsidian] commander: 预构建产物载入失败（检查 modules/commander/main.cjs 是否存在）",
		e,
	);
}
// Advanced URI v2.2.1（Vinzent03，MIT）：require 桥（见 modules/advanced-uri/NOTICE）。
// 上游 tsconfig 非 strict 且其构建不过 tsc，直连会在宿主严格配置下爆 175 处
// 类型噪音（obsidian 类型版本漂移 + strictNullChecks）——同 media-extended/
// CAL 的判据：类型由模块自带 tsconfig（obsidian@1.13.1，已修 6 处上游遗留
// 瑕疵后零错误）独立校验，运行时照常打进 bundle。
const AdvancedURIPlugin = (
	require("../modules/advanced-uri/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// media-extended v3 自带 obsidian@1.5.7 类型与自己的 "@/..." 别名（与
// music-player 的 @/ 同名冲突），经 require 桥接进 bundle：不进宿主 tsc
// 程序（类型由模块自带 tsconfig 独立校验），运行时打包不受影响。
const MediaExtendedPlugin = (
	require("../modules/media-extended/apps/app/src/mx-main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// custom-attachment-location v16 体量大（147 文件 / 约 2.8 万行），在宿主
// strict 配置下有 1673 处类型错误（多为隐式 any、上游自带 .ts 扩展名导入与类型
// 差异），按收编判据走 require 桥：不进宿主 tsc 程序，类型由模块自带 tsconfig
// 独立校验，运行时照常打进 bundle。
const CustomAttachmentLocationPlugin = (
	require("../modules/custom-attachment-location/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// advanced-rename-and-delete-handler v2.3：custom-attachment-location v12+
// 声明的伴生依赖（附件跟随重命名/删除的真正执行者）。同款 require 桥；
// descriptor 里的 manifest 覆盖（id 用模块自己的 my- 前缀值、version 特制成上游值）是 CAL 门禁能
// 打开的关键，见 modules/advanced-rename-and-delete-handler/NOTICE。
const AdvancedRenameAndDeleteHandlerPlugin = (
	require("../modules/advanced-rename-and-delete-handler/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// vault-explorer v1.47.4（DecafDev，MIT）：同款 require 桥——它的源码用 `src/...`
// 非相对导入（上游 baseUrl 约定），而宿主 tsconfig 的 `src/*` 别名已被 obsidian-git
// 占用，不能让它进宿主 tsc 程序；类型由模块自带 tsconfig 独立校验，运行时照常
// 打进 bundle（.svelte 组件由根 esbuild 的 svelte 插件编译）。
const VaultExplorerPlugin = (
	require("../modules/vault-explorer/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// obsidian-terminal v3.28.0（polyipseity，AGPL-3.0）：require 桥接**源码**。
// 它依赖 vendor 子库 @polyipseity/obsidian-plugin-library（钉 b6eb90c5，随仓
// 收进 modules/terminal/vendor），esbuild 从 TS 源码直接打包——含库里的
// Svelte 5 组件/runes 模块与 .py 文本模块，适配见根 esbuild.mjs 的 terminal
// 插件与模块 NOTICE。不进宿主 tsc 程序：上游钉 @polyipseity/obsidian ~1.8.7
// 的 obsidian 类型，与宿主 1.14.4 漂移。
const TerminalPlugin = (
	require("../modules/terminal/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// frontmatter-markdown-links v3.1.0（mnaoumov，MIT）：同款 require 桥——
// 上游 import 全带 .ts 扩展名、obsidian-lib 区间 ^5（根 PnP 5.1.0 兼容），
// 但按 mnaoumov 系收编判据不进宿主 tsc 程序（模块自带 tsconfig 独立校验）。
// 见 modules/frontmatter-markdown-links/NOTICE.md。
const FrontmatterMarkdownLinksPlugin = (
	require("../modules/frontmatter-markdown-links/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// external-rename-handler v4.1.0（mnaoumov，MIT）：同款 require 桥。桌面端
// 专属（chokidar ^6 监听外部改动，已补进根 deps）。它的 20 个 obsidian-lib
// 子路径里 5.1.0 缺失的 2 个已由 FML 的 vendor+alias 覆盖，零新增 vendored。
// 见 modules/external-rename-handler/NOTICE.md。
const ExternalRenameHandlerPlugin = (
	require("../modules/external-rename-handler/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// obsidian-shellcommands v1.0.2（Taitava / Jarkko Linnanvirta，GPL-3.0，现由
// david-shepard 维护）：require 桥（同 livesync 模式——上游 171 文件 2.45 万行
// 只开 noImplicitAny，不进根 strict typecheck）。两个 GitHub 依赖（ansi_up /
// autocompleter 的 Taitava fork）源码 vendor 在模块 vendor/，esbuild alias 指入。
// 见 modules/shellcommands/NOTICE.md。
const ShellCommandsPlugin = (
	require("../modules/shellcommands/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// better-markdown-links v6.4.0（mnaoumov，MIT）：同款 require 桥。43 个 lib
// 子路径中 5.1.0 缺失的 3 个里 2 个由 FML vendor 覆盖，新增 2 个（undo 批量
// 操作命令 + bulk 提交组件）按依赖闭包 BFS vendored 进模块 vendor/（36 文件）。
// 5.0.0 起 handler 经 rename-delete-handover 让给 ARDH 生态——它是 conflict
// 检查表的最后一条，收编后表整体退役。见 modules/better-markdown-links/NOTICE.md。
// obsidian-livesync v1.0.44（vrtmrz，MIT）：本仓收编体量之最（453 源文件 /
// 6.8MB，58 个 svelte 组件）——require 桥。上游用 @/ 路径别名与 octagonal-
// wheels 等，esbuild 侧由 lib10Resolver 同款的 livesyncResolver 插件处理
// （importer 限定 livesync）。数据安全注意：主库独立版活跃同步中，切换
// 流程见 modules/livesync/NOTICE.md。
const LiveSyncPlugin = (
	require("../modules/livesync/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
const BetterMarkdownLinksPlugin = (
	require("../modules/better-markdown-links/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// easy-sync v1.7.1（jiaoyingxing，MIT）：双向 OneDrive 同步（冲突保护/移动端/
// 设置与插件同步），本仓收编体量第二（172 文件 / 13.9 万行，sync-executor 单文件
// 3.4 万行）——require 桥：上游自有 tsconfig（strict + ES2020）与自身测试/文档
// 工具链，不进宿主 tsc 程序；类型由模块自带 tsconfig 独立校验，运行时照常打进
// bundle。全部相对导入，无需 alias/resolver；上游 24h 更新检查经
// __EASY_SYNC_UPDATE_CHECK_DISABLED__ 构建期禁用。内部存储/IndexedDB 命名空间
// 随宿主 manifest.id（.obsidian/plugins/<宿主 id>/ 下），云端布局按仓库名不受
// 影响。黑/白名单/正则路径过滤为本仓功能增强，见 modules/easy-sync/NOTICE.md。
const EasySyncPlugin = (
	require("../modules/easy-sync/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// Lan Vault Sync（2026-12-11 并入）：上游实时 Yjs 引擎 + 本仓手动三方任务同步，
// 同一个模块、同一个开关；不进入 EasySync 的 OneDrive 状态机。
const LanSyncPlugin = (
	require("../modules/lan-vault-sync/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
// sync-embeds v2.0.3（uthvah，MIT）：上游是 6 个纯 CJS JS 文件（module.exports
// = class），无 TS/类型声明，走 require 桥不进宿主 tsc；唯一外部依赖
// monkey-around 根已具备。见 modules/sync-embeds/NOTICE.md。
const SyncEmbedsPlugin = require("../modules/sync-embeds/src/main") as new (
	app: unknown,
	manifest: unknown,
) => SubPluginLike;
// dataview v0.5.70（blacksmithgu，MIT）：本仓收编体量又一级（69 文件，DQL 引擎
// + Preact 渲染 + 索引 worker）——require 桥：上游自有 tsconfig（部分 strict +
// baseUrl 裸导入 + jsxFactory h），不进宿主 tsc 程序。baseUrl 裸导入与
// web-worker 导入由根 esbuild.mjs 的模块级插件处理；解析/缓存由
// dataviewBridge 上收 daemon（见 src/dataviewBridge.ts 与模块 NOTICE）。
const DataviewPlugin = (
	require("../modules/dataview/src/main") as {
		default: new (app: unknown, manifest: unknown) => SubPluginLike;
	}
).default;
import { DEFAULT_CODE_EXTENSIONS } from "./codeFileView";
// dataview 索引归一桥：原型垫片接管解析/缓存两条链（daemon 优先，上游回落）。
import { installDataviewIndexBridge, uninstallDataviewIndexBridge } from "./dataviewBridge";
import { registerFreeExtensions } from "./extensionRegistry";
// 原生 markdown 编辑器（实时预览/源码模式）+ 阅读模式的代码块「▶ 运行」。
// 执行层与库内代码文件共用 exec/runner（真子进程 + 临时文件，stdin 可用）。
import { registerNativeCodeBlockRun } from "../modules/code-editor/src/exec/nativeCodeBlockRun";
import { registerNativeCodeBlockFold } from "./codeBlockFold";
import { registerNativeOutlineFold } from "./outlineFold";
import { setExitAllHandler, setupTitlebarWindowMenu } from "./windowFrame";
import { registerRuntimeBootstrap } from "./remoteBootstrap";
import { langFromExt } from "../modules/code-editor/src/exec/runner";
// 原生 Markdown 编辑器的 @ 检索：文件名模糊匹配 + omnisearch 全文兜底，
// 回车插入 obsidian://open 链接（见 atLinkSuggest.ts 文件头）。
import { registerAtLinkSuggest } from "./atLinkSuggest";
// 「脚本命令」右键子菜单：动态读取 scripts/obsidian 下所有文件作为命令
// （用户 2026-12-02；目录可在设置里改，见 scriptMenu.ts 文件头）。
import { registerScriptMenu } from "./scriptMenu";

/**
 * Reached through a require bridge rather than imported, because the bridge's
 * own module explains why: `@mnaoumov/obsidian-lib`'s typings contain a
 * `declare global` that widens Obsidian's `App`, and importing them here breaks
 * unrelated modules. The bridge must ALSO use import internally — the package
 * is dual-published and `require` would resolve to the CJS build, a SECOND
 * module instance with its own singleton, so patching it would do nothing.
 */
const { allowReentrantLibraryInit } = require("./libraryInitPatch") as {
	allowReentrantLibraryInit: () => void;
};

// 懒加载分包的 obsidian 桥：懒包（lazy/*.js）经裸 require 加载，没有插件
// 加载器的模块映射——主 bundle 启动时把 API 挂到全局供 src/obsidian-shim.ts
// （懒包构建的 alias 目标）读取。
(globalThis as { __lgpObsidianApi?: unknown }).__lgpObsidianApi = require('obsidian');

/**
 * 命令 id 去重表(2026-12-04):所有模块共用宿主插件 id,Obsidian 的命令表
 * 以 id 为键——同名命令后者覆盖前者,命令面板只剩一条、快捷键也落在错的那个
 * 上(体检面板把这类撞车列为冲突)。这里按模块列出要改名的那一份:表里没列的
 * 模块继续用原 id(通常是用户更常绑快捷键的一方),所以已有绑定不受影响。
 *
 * 改动这里之前先跑一次体检:新增的撞车会以「模块 A / 模块 B」形式报出来,
 * 决定「谁保留原名」后把另一方的 id 写成 `<模块简称>-<原 id>`。
 */
const COMMAND_ID_REMAP: Record<string, Record<string, string>> = {
	// 查找:md-editor 的编辑器内查找保留原名,browser 的网页查找改名
	browser: { "find-in-page": "browser-find-in-page" },
	// 插入链接:md-editor 保留,Excalidraw 的改名
	excalidraw: { "insert-link": "excalidraw-insert-link" },
	// 只读切换:md-editor 保留,Advanced Canvas 的改名
	"advanced-canvas": { "toggle-readonly": "advanced-canvas-toggle-readonly" },
	// 发布说明:audio-recorder 保留,Smart Connections 的改名
	"smart-connections": { "show-release-notes": "smart-connections-show-release-notes" },
	// 缩放:browser 的网页缩放保留,PDF++ 的 PDF 缩放改名
	"pdf-plus": { "zoom-in": "pdf-plus-zoom-in", "zoom-out": "pdf-plus-zoom-out" },
	// 开始同步:EasySync 面向用户、保留原名;sync-engine 的内核命令改名
	"sync-engine": { "start-sync": "sync-engine-start-sync" },
	// 删除空文件夹:ARDH 的保留,Find Unlinked Files 的改名
	"find-unlinked-files": { "delete-empty-folders": "find-unlinked-delete-empty-folders" },
	// 打开面板:vault-explorer 保留;SQL 视图与 momentum 的通用 "open" 改名
	"super-useful-sql": { open: "super-useful-sql-open" },
	momentum: { open: "momentum-open" },
	// 模板类命令(解锁笔记/示例库/报 bug):几个插件各带一份同样的样板命令,
	// 谁都没有资格独占原名,全部加模块前缀。
	"advanced-rename-and-delete-handler": {
		"unlock-active-note": "ardh-unlock-active-note",
		"open-demo-vault": "ardh-open-demo-vault",
	},
	"frontmatter-markdown-links": {
		"unlock-active-note": "fml-unlock-active-note",
		"open-demo-vault": "fml-open-demo-vault",
		"report-bug": "fml-report-bug",
	},
	"external-rename-handler": {
		"unlock-active-note": "erh-unlock-active-note",
		"open-demo-vault": "erh-open-demo-vault",
		"report-bug": "erh-report-bug",
	},
	"better-markdown-links": {
		"unlock-active-note": "bml-unlock-active-note",
		"open-demo-vault": "bml-open-demo-vault",
		"report-bug": "bml-report-bug",
	},
	"custom-attachment-location": {
		"unlock-active-note": "cal-unlock-active-note",
		"open-demo-vault": "cal-open-demo-vault",
	},
};

/**
 * 安全模式下仍加载的模块（2026-12-04）。
 *
 * 只保留「打开库、读笔记、看体检、修回收站」的最小面；主题/同步/编辑器增强
 * 全跳过，避免坏模块把启动再次拖死。诊断、待处理、回收站必须留下，否则安全
 * 模式里没有出口。
 */
const SAFE_MODE_MODULES = new Set([
	"virtual-tree",
	"code-editor",
	"md-editor",
	"breadcrumb",
	"file-props",
	"current-view",
	"diagnostics",
	"triage",
	"trash",
	"maintenance",
]);

export default class MyObsidianPlugin extends Plugin {
	settings: MyObsidianSettings = DEFAULT_SETTINGS;

	/** Loaded modules, by id. */
	private readonly live = new Map<string, SubPluginLike>();
	/** 模块自己的设置页（addSettingTab 被截获），由宿主设置页内嵌渲染。 */
	private readonly capturedTabs = new Map<string, unknown>();
	/** 宿主设置页实例；收尾清扫 pluginTabs 时必须排除它。 */
	private hostSettingTab?: MyObsidianSettingTab;
	/** 新 tab 截获后的宿主页去抖重渲染（onload 垫片安装时赋值;见 intercept）。 */
	private scheduleSettingTabRefresh?: () => void;

	/**
	 * 启动分包：onload 立即返回，所有模块在下一个宏任务里按原 boot 顺序
	 * 启动。Obsidian 的 PluginManager 在 enablePlugin 后 3s 仍未看到 onload
	 * resolve 就会弹「插件加载时间过长」——本插件 60+ 模块串行启动（主库
	 * 55k 文件、8MB 设置）会越过这条线；主库上单个首屏模块也可能超过剩余
	 * 预算。因此 onload 不再同步启动任何模块，避免把模块耗时算进核心计时。
	 */
	private bootStartedAt = 0;
	/** 状态栏运行时采样：CPU 用 Electron 的增量口径，库规模 30 秒缓存一次。 */
	private runtimeVaultCache = { at: 0, files: 0, markdown: 0 };
	private runtimeCpuSample: { at: number; user: number; system: number } | null = null;
	private runtimeCpuPercent: number | null = null;
	/** 状态栏常驻项（宿主级，模块启动前就可显示；模块卸载不受影响）。 */
	private runtimeStatusBarEl: HTMLElement | null = null;
	private bootRemaining: ModuleDescriptor[] = [];
	private bootDraining = false;
	private bootFinished = false;
	private bootGeneration = 0;
	/** 安全模式：本次启动只加载核心模块。 */
	private safeMode = false;
	private safeModeReason = "";
	/** 安全模式本次实际跳过的模块（体检面板逐行标注）。 */
	private readonly safeModeSkipped = new Set<string>();
	/** 按库隔离的 localStorage 键：主库/测试库互不影响。 */
	private bootAttemptKey = "";
	private safeModeKey = "";
	/** loadSettings 重建 modules 前抓到的、没有 descriptor 的旧数据片。 */
	private orphanData: Record<string, unknown> = {};
	/** 孤儿数据片是否已全部落盘；失败时保留在 data.json，避免清理即丢。 */
	private orphanArchiveOk = true;
	private layoutReady = false;
	/** 屏幕常亮（桌面用 powerSaveBlocker，移动端用 wake lock）。 */
	private screenWake: ScreenWakeService | null = null;
	/** 同步活跃度轮询：局域网/OneDrive 实际传输时自动常亮。 */
	private syncWakeTimer = 0;
	private placeholderRepairDone = false;
	private unloading = false;
	/** 正在 onload 的模块；设置页 enableModule 与后台队列不能重复启动同一模块。 */
	private readonly booting = new Set<string>();
	/** 收编模块注册过的视图类型（用于启动后修延迟叶的 ghost 头部）。 */
	private readonly moduleViewTypes = new Set<string>();
	/** 视图类型 → 注册它的模块（体检面板查重复注册；同一类型被两个模块注册必冲突）。 */
	private readonly moduleViewTypesById = new Map<string, string[]>();
	/** 命令 id → 注册它的模块（单插件 id 下命令同命名空间，重复即静默覆盖）。 */
	private readonly moduleCommandsById = new Map<string, string[]>();
	/** 模块启动失败的错误摘要（体检面板显示，不必翻控制台）。 */
	private readonly moduleBootErrors = new Map<string, string>();
	/** 延迟叶修复的合并计时器（视图晚注册时补扫一次）。 */
	private deferredRepairTimer = 0;

	readonly descriptors: ModuleDescriptor[] = [
		{
			// 自研(2026-12-04)：记录 Obsidian 的 Notice 弹窗。放最前是为了在
			// 其他模块启动时尽早挂上 DOM 观察器；它只读 DOM、不改其他模块。
			id: "obsidian-messages",
			name: "Obsidian 消息",
			summary:
				"记录 Obsidian 内的 Notice 弹窗（插件提示、错误、同步状态、任务提醒等），提供消息中心：按日期查看、未读标记、全部已读、单条删除与清空。",
			desktopOnly: false,
			cls: ObsidianMessagesPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 自研(2026-10-27 自 logseq 模块拆出,拆分前是该模块的挂载面):
			// 挂载面板/库外文件系统(extFs)/库外文件打开路由/图片·视频·Office
			// 查看器/系统「打开方式」。引导顺序必须在 md-editor（旧名 logseq）之前——它的
			// onload 通过 virtualTreeOf() 找到它登记库外编辑 opener(见 virtual-tree
			// 的 openers.ts);它被单独关闭时库外文件回落系统打开,库内编辑不受影响。
			id: "virtual-tree",
			name: "Virtual Tree",
			summary:
				"虚拟文档树：把库内文件/文件夹与库外文件夹挂进侧栏（挂载树/嵌套挂载/新建笔记/链接进库），库内库外图片、视频与 Office 文件的应用内查看器，以及库外文件的打开路由与系统「打开方式」菜单。",
			desktopOnly: true,
			cls: VirtualTreePlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 自研(2026-10-27 自 logseq 模块拆出):Monaco 编辑器基建 + LSP 宿主 +
			// 代码执行器 + 扩展贡献桥(语法/主题/片段)。惰性初始化——首次
			// createEditor 才落 monaco 真资源,首次 openLspDocument 才 spawn
			// LSP 子进程(常驻内存大头,拆分动机);onunload 释放两者。视图
			// (ExternalCodeView/hybridCodeEditor/CodeDocView)留 md-editor,经静态
			// import 使用本模块(上层→底层)。
			id: "code-editor",
			name: "Code Editor",
			summary: "Monaco 代码编辑器基建：代码块/代码文件的语法高亮与编辑（含混合模式所需的编辑器内核）、LSP 诊断补全（pyright 等）、代码执行器，以及 VSCode 扩展的主题/片段/语法贡献注册。",
			desktopOnly: true,
			cls: CodeEditorPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			id: "md-editor",
			// The id other modules look this one up by (jupyter reads
			// `pythonEnvs` off it, breadcrumb reads its mount list). 2026-11-07
			// 由 logseq 改名——数据片迁移见 loadSettings。
			name: "MD Editor",
			summary: "块文档 Markdown 编辑器：折叠、缩放、块引用、任务、SQLite 索引，以及库外文件的虚拟文档树。",
			desktopOnly: true,
			cls: LogseqEditorPlugin as unknown as ModuleDescriptor["cls"],
		},
		// browser 模块源文件缺失（待恢复）——暂移除

		{
			id: "jupyter",
			name: "Jupyter Notebook",
			summary: "在库里查看、编辑并运行 .ipynb，自带常驻 Python 内核。",
			desktopOnly: true,
			cls: JupyterNotebookPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			id: "breadcrumb",
			name: "Breadcrumb Nav",
			summary: "笔记顶部的面包屑（文件 › 标题 / 块层级），支持悬浮查看同级与逐级下钻。",
			desktopOnly: false,
			cls: BreadcrumbNavPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 自研(2026-11-19)：生活面板——倒计时/正计时/时钟/任务（含收件箱）/习惯/大日历/倒数日/计划/记账。
			// 全部落模块数据片；计时运行态墙钟法跨重启,模块内 1s 哨兵到点提醒。
			// 2026-11-21 momentum 并入本模块(companion 伴生启停,数据片嵌在
			// data.momentum,设置页走 subPages 齿轮)——上游 jnagase + atinss(均 MIT,
			// 见 modules/momentum/NOTICE)。
			id: "life",
			name: "Life",
			summary:
				"生活面板：时钟、计时（倒计时/正计时/番茄钟）、倒数日、任务收件箱、习惯打卡、大日历/议程、记账；并入 Momentum（习惯/任务/健身/营养看板、Google Tasks 与 Drive 同步、日历/日程/财务/hello 代码块）。",
			desktopOnly: false,
			cls: LifePlugin as unknown as ModuleDescriptor["cls"],
			companion: {
				id: "momentum",
				name: "Momentum",
				cls: MomentumPlugin as unknown as ModuleDescriptor["cls"],
			},
			subPages: [
				{ id: "momentum", name: "Momentum" },
				// WorkLife Calendar 的设置 tab 由垫片以稳定键 inner:<tabId> 收编,
				// 这里作为 Life 的附属页直达(不再落「其他」区)。
				{ id: "inner:worklife-calendar", name: "WorkLife Calendar" },
			],
			internalTabIds: ["worklife-calendar"],
		},
		{
			id: "doc-assist",
			name: "Doc Assist",
			summary:
				"文档加工流水线：剪藏清洗（多余空行 / 行尾空白 / 列表前缀 / AI 报告残留）、中英文加空格与标点互转、列表段落整理、断尾求真删区间。",
			desktopOnly: true,
			cls: DocAssistPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			id: "material-icon-theme",
			// Same id before and after the merge: this module is a THIRD-PARTY
			// plugin (GilbertzzzZZ, MIT) kept whole, not our own code, so the
			// alias has to be its real upstream id.
			name: "Material Icon Theme",
			summary:
				"文件浏览器换上 Material Design 图标：按文件名 / 扩展名 / 文件夹名匹配，含 Obsidian 专有的 canvas、base。上游 GilbertzzzZZ（MIT）。",
			desktopOnly: false,
			cls: MaterialIconThemePlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			id: "tracetime",
			// Third-party too (QuincySx, MIT), kept as the user's own fork of it.
			name: "TraceTime",
			summary:
				"在每个段落旁显示它最后一次被编辑的时间，编辑器与阅读模式都有；记录存在本地，不联网。上游 QuincySx（MIT）。",
			desktopOnly: false,
			cls: TraceTimePlugin as unknown as ModuleDescriptor["cls"],
		},
		// LLM Hub（2026-11-24 并入）：顺序必须在 ai-image-analyzer **之前**——后者的
		// "llm-hub" provider 通过 ConnectBackend 拿模型与生成能力，后端先就位就不必
		// 依赖 CONNECT_READY 补拉。产物载入失败时这里整段展开为空，设置页不出现
		// 这一行（控制台有原因），其余模块照常。
		...(LlmHubPlugin
			? [
					{
						id: "llm-hub",
						name: "LLM Hub",
						summary:
							"AI 助手：多模型对话（Gemini / OpenAI / Anthropic / OpenRouter / Grok / 本地 LLM / CLI 后端）、工作流自动化、RAG 语义检索、技能与斜杠命令；并向本插件的 AI image analyzer 提供模型。上游 takeshy（MIT）。",
						desktopOnly: true,
						// 上游读 manifest.version 做设置迁移/显示，须保持上游值。
						manifest: { version: "0.39.5" },
						// 曾作为独立插件装在库里的话，首次启动继承它的 data.json（API key 等）。
						migrateFrom: "llm-hub",
						cls: LlmHubPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// Sync Engine v3.4.3（Hēsperus，MIT，2026-12-02 并入）：S3 / WebDAV /
		// GDrive / Dropbox 同步、端到端加密、智能合并。产物载入失败时整段消失，
		// 其余模块照常；曾装独立版 sync-engine 时继承它的 data.json 与已有配置。
		...(SyncEnginePlugin
			? [
					{
						id: "sync-engine",
						name: "Sync Engine",
						summary:
							"多后端同步：S3（含 R2/MinIO 等兼容存储）、WebDAV、Google Drive、Dropbox；端到端加密、智能合并、实时/定时同步与冲突处理。上游 Hēsperus（MIT）。",
						desktopOnly: false,
						// 上游用 manifest.version 做模块兼容判断与设置版本语义，保持 3.4.3。
						manifest: { version: "3.4.3" },
						// 曾作为独立插件装在库里的话，首次启动继承它的 data.json。
						migrateFrom: "sync-engine",
						cls: SyncEnginePlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// LMath v2.0.1（2026-11-29 并入）：六个交互数学代码块
		// （_graph / _system / _derivate / _integral / _trig / _vector）。
		// 产物载入失败时整段消失，其余模块照常；曾装独立版时继承它的 settings。
		...(LMathPlugin
			? [
					{
						id: "lmath",
						name: "LMath",
						summary:
							"交互数学代码块：函数/参数/极坐标曲线、方程组与交点、符号导数、定积分、单位圆与向量记号；支持参数滑块与 KaTeX 面板。上游 Lenin（MIT）。",
						desktopOnly: false,
						manifest: { version: "2.0.1" },
						migrateFrom: "lmath",
						cls: LMathPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// Drawio v0.7.2（doge-liang，MIT，2026-12-01 并入）：预览在桌面/移动端
		// 都可用，编辑仅桌面端；离线 webapp 可选安装。产物载入失败时整段消失，
		// 其余模块照常；曾装独立版 drawio-editor 时继承它的 data.json。
		...(DrawioPlugin
			? [
					{
						id: "drawio-editor",
						name: "Drawio",
						summary:
							"在笔记里嵌入、预览与编辑 draw.io 图：```drawio 代码块、![[x.drawio]] 嵌入、独立 .drawio 文件三种入口；预览用内嵌 GraphViewer 离线渲染。编辑需桌面端，可选本地离线编辑器（设置页一键安装）、在线 diagrams.net 或自定义地址。上游 doge-liang（MIT）。",
						desktopOnly: false,
						manifest: { version: "0.7.2" },
						migrateFrom: "drawio-editor",
						cls: DrawioPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// Excalidraw 2.29.4（Zsolt Viczian，AGPL-3.0，2026-12-03 并入）：官方
		// release 预构建产物；.excalidraw 独立文件、.excalidraw.md、代码块/嵌入
		// 与脚本引擎由上游自己处理。注册 view/扩展名与 WorkspaceLeaf 原型补丁，
		// 热切换不保证幂等，开关需重启；独立版仍启用时让位，停用后迁移设置。
		...(ExcalidrawPlugin
			? [
					{
						id: "excalidraw",
						name: "Excalidraw",
						summary:
							"手绘白板与 Excalidraw 绘图：独立 .excalidraw 文件、.excalidraw.md 笔记与代码块/嵌入渲染，画笔、形状、文本、图片、框架、脚本引擎与库；设置从独立版 obsidian-excalidraw-plugin 迁入。上游 Zsolt Viczian（AGPL-3.0）。",
						desktopOnly: false,
						manifest: { version: "2.29.4" },
						migrateFrom: "obsidian-excalidraw-plugin",
						skipWhenPluginEnabled: "obsidian-excalidraw-plugin",
						restartOnEnable: true,
						cls: ExcalidrawPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// FleurDict v1.5.11（gibsonchan5，MIT，2026-12-01 并入）：划词查词、
		// PDF 双重入口、AI 翻译/详解、生词本与 SM-2 闪卡。产物载入失败时整段
		// 消失，其余模块照常；曾装独立版 fleurdict 时继承它的 data.json。
		...(FleurDictPlugin
			? [
					{
						id: "fleurdict",
						name: "FleurDict",
						summary:
							"英语词典与生词本：双击/划词查词、PDF 双击与右键查词、AI 翻译与详解、生词本管理、SM-2 闪卡复习；支持本地/在线词典与欧路同步。上游 gibsonchan5（MIT）。",
						desktopOnly: false,
						manifest: { version: "1.5.11" },
						migrateFrom: "fleurdict",
						cls: FleurDictPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// Office Suite 1.4.1（VishalRashmika，GPL-3.0-or-later，2026-12-02 并入）：
		// 原生 WYSIWYG 编辑 DOCX/XLSX/PPTX/PDF/CSV/TSV，无 Docker、无外部服务。
		// 与 OnlyOffice 扩展名重叠：本模块作为默认点击编辑器先启动并抢先注册，
		// OnlyOffice 注册失败时会自动安装「Open with OnlyOffice」右键入口，
		// 两套编辑器都保留可达路径。扩展名归属在 boot 时固定，开关需重启。
		...(OfficeSuitePlugin
			? [
					{
						id: "office-suite",
						name: "Office Suite",
						summary:
							"原生 WYSIWYG 编辑 DOCX/XLSX/PPTX/PDF 与 CSV/TSV：Word 富文本、表格公式、幻灯片放映、PDF 标注/高亮/手写、防抖自动保存；纯本地、不依赖 Docker。默认接管 Office 扩展名，OnlyOffice 通过右键菜单并存。上游 VishalRashmika（GPL-3.0-or-later）。",
						desktopOnly: true,
						manifest: { version: "1.4.1" },
						migrateFrom: "office-suite",
						// 与 OnlyOffice 都抢 .docx/.xlsx/.pptx/.pdf，且 OnlyOffice 自己还会
						// 提前到 virtual-tree 之前；bootBefore 不传递，所以这里直接写
						// virtual-tree，确保两轮移动后 Office Suite 仍在最前、OnlyOffice
						// 紧随其后，先占者归 Office Suite。
						bootBefore: "virtual-tree",
						restartOnEnable: true,
						cls: OfficeSuitePlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// OnlyOffice 1.0.2（PixeroJan，Unlicense，2026-12-02 并入）：通过本机
		// Docker Document Server 编辑 DOCX/XLSX/PPTX/PDF；桌面专属（webview +
		// 文件系统适配器）。产物载入失败时整段消失，其余模块照常；曾装独立版
		// onlyoffice 时继承它的 data.json。
		...(OnlyOfficePlugin
			? [
					{
						id: "onlyoffice",
						name: "OnlyOffice",
						summary:
							"用本机 Docker 中的 OnlyOffice Document Server 编辑 DOCX/XLSX/PPTX/PDF：多文档标签页、自动保存回调、新建文档模板、JWT 鉴权、本地 HTML/回调服务；支持按文件夹与黑白名单正则设置只读；端口与密钥可在设置页配置。启用/关闭后需重启 Obsidian 才接管/释放 Office 扩展名。上游 PixeroJan（Unlicense）。",
						desktopOnly: true,
						manifest: { version: "1.0.2" },
						migrateFrom: "onlyoffice",
						// virtual-tree 的只读 Office 预览器也会抢 .docx/.xlsx/.pptx；
						// Office Suite 已排在最前，OnlyOffice 通常注册失败并落到右键
						// 入口；保留 bootBefore 让 Office Suite 关闭时它仍能优先接管。
						bootBefore: "virtual-tree",
						// 已带旧扩展名的引导下热加载无法抢回 .docx，开关只保存状态。
						restartOnEnable: true,
						cls: OnlyOfficePlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		{
			// GPL-3.0: merging it in is what switched the whole repo to GPL-3.
			// Kept whole, upstream is Swaggeroo.
			id: "ai-image-analyzer",
			name: "AI image analyzer",
			summary:
				"用 AI 给图片生成关键词：Gemini / Ollama 等接口，支持批量分析、按关键词反查图片，结果缓存本地。上游 Swaggeroo（GPL-3.0）。",
			desktopOnly: true,
			cls: AIImageAnalyzerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			id: "obsidian-git",
			// Third-party (Vinzent03, MIT). Upstream natively supports split
			// git layouts: settings.gitDir is injected as GIT_DIR/GIT_WORK_TREE
			// env into simple-git (desktop) and as gitdir: into isomorphic-git
			// (mobile). The user's vault then keeps zero .git traces.
			name: "Git",
			summary:
				"库内 git 集成：自动备份/定时 pull、源管理视图、行作者标注、差异比对。支持分离布局（设置里填 gitDir 即可让仓库数据放 vault 之外）。上游 Vinzent03（MIT）。",
			desktopOnly: false,
			cls: ObsidianGitPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// omnisearch 的分词依赖（AidenLx，MIT），2026-10-31 收编——顺序在
			// omnisearch 之前。上游要手动导入 jieba wasm，这里构建期内嵌
			// （见模块 NOTICE）；编辑器中文分词与 omnisearch 分词共用一份实例。
			id: "chs-patch",
			name: "Chs Patch",
			// PluginSettingTab 按 manifest.id 建键：不覆盖会与宿主设置页撞车
			// （同 CAL/ARDH 的先例）。
			manifest: { version: "1.14.0" },
			migrateFrom: "cm-chs-patch",
			summary:
				"编辑器中文分词：双击选词、w/e/b 词移动等按词边界工作；并作为 Omnisearch 的中文分词引擎（内置结巴分词组件，免手动导入）。上游 AidenLx（MIT）。",
			desktopOnly: false,
			cls: CMChsPatchPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// omnisearch 的文本提取依赖（scambier，GPL-3），2026-10-31 收编——
			// 顺序在 omnisearch 之前。PDF/图片 OCR/Office 提取，Omnisearch 的
			// PDFIndexing/imagesIndexing/officeIndexing 靠它才可用。
			id: "text-extractor",
			name: "Text Extractor",
			manifest: { version: "0.7.0" },
			migrateFrom: "text-extractor",
			summary:
				"从图片（OCR）、PDF 与 Office 文档提取文本：供 Omnisearch 索引其内容，另有右键菜单提取、提取到剪贴板/新笔记与系统原生 OCR 开关。上游 scambier（GPL-3）+ 本地增强。",
			desktopOnly: false,
			cls: TextExtractorPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// GPL-3 as well — upstream Simon Cambier. Its Svelte components build
			// through the same esbuild (see the svelte plugin in esbuild.mjs).
			id: "omnisearch",
			name: "Omnisearch",
			summary:
				"库内全文搜索引擎：拼音容错、按路径/标签/区块过滤、文件内搜索与 API。上游 Simon Cambier（GPL-3）。",
			desktopOnly: false,
			cls: OmnisearchPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 两个上游 MIT 插件的合并（见 modules/save-control/NOTICE.md）。库外
			// 文件支持桌面端走 Node fs；移动端快照改存库内插件目录（vault adapter），
			// 库内笔记的自动保存与版本历史在移动端同样可用。
			id: "save-control",
			name: "Save Control",
			summary:
				"自动保存节奏控制 + 文件版本历史（save-history 与 autosave-control 合并）：延迟落盘、状态栏待保存指示、标签页未保存圆点与关闭提示；虚拟文档树挂载的库外文件同样支持。上游 Sevoni（MIT）+ mihasm（MIT）。",
			desktopOnly: false,
			cls: SaveControlPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (jesse-r-s-hines, MIT), kept whole.
			id: "open-tab-settings",
			name: "Open Tab Settings",
			summary:
				"标签页打开方式定制：默认新标签页/新窗口打开、防止重复标签页、新标签页分组摆放，可按来源（文件列表/搜索/反链等）分别设置。上游 jesse-r-s-hines（MIT）。",
			desktopOnly: false,
			cls: OpenTabSettingsPlugin as unknown as ModuleDescriptor["cls"],
		},
		// Templater v2.27.0（SilentVoid，AGPL-3.0-only，2026-12-02 并入）：
		// 顺序在 current-view **之前**——Current View 的文件创建事件会查
		// app.plugins.plugins["templater-obsidian"] 来判断是否等待模板执行；
		// 兼容别名由 startModule 在 Templater onload 后挂上，必须先生效。
		// 产物载入失败时整段消失，其余模块照常；曾装独立版时继承 data.json。
		...(TemplaterPlugin
			? [
					{
						id: "templater",
						name: "Templater",
						summary:
							"模板引擎：类 Handlebars 的 `<% … %>` 语法插入变量、函数结果与 JavaScript；模板文件夹、模板热键、启动模板、按文件夹/正则自动套用、用户脚本、系统命令、语法高亮与编辑器补全。上游 SilentVoid（AGPL-3.0-only）。",
						desktopOnly: false,
						// 上游用 manifest.version 做设置迁移/显示，保持 2.27.0。
						manifest: { version: "2.27.0" },
						// 曾作为独立插件装过时，首次启动继承 templater-obsidian 的 data.json。
						migrateFrom: "templater-obsidian",
						// 独立版仍启用时让位：Templater 的 file-open/create 监听和
						// 命令注册都不能安全地双开，否则模板会执行两次。
						skipWhenPluginEnabled: "templater-obsidian",
						cls: TemplaterPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// CSS Editor v1.15.0（Zachatoo，MIT，2026-12-02 并入）：只保留
		// 片段管理，编辑器复用 md-editor 的 ExternalCodeView（Monaco）。
		// 不注册上游 CssEditorView/CodeMirror 扩展，因此没有自己的视图类型；
		// 删除/启停命令按当前活动编辑器反推片段。曾装独立版时继承 data.json；
		// 独立版仍启用则让位，避免命令和视图重复。
		...(CssEditorPlugin
			? [
					{
						id: "css-editor",
						name: "CSS Editor",
						summary:
							"CSS 片段管理：创建、快速切换、删除、启用/停用 `.obsidian/snippets` 下的 CSS 片段；编辑统一使用宿主 Code Editor（Monaco），支持 CSS 语法高亮、补全与诊断。上游 Zachatoo（MIT）。",
						desktopOnly: true,
						manifest: { version: "1.15.0" },
						migrateFrom: "css-editor",
						skipWhenPluginEnabled: "css-editor",
						cls: CssEditorPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// Style Settings v1.0.9（mgmeyers，GPL-3.0，2026-12-06 并入）：把主题 /
		// 片段 / 插件 CSS 里的 `@settings` 注释渲染成控件。独立版仍启用时让位，
		// 避免两个实例重复解析 CSS、重复挂 DOM；曾装独立版时继承 data.json。
		...(StyleSettingsPlugin
			? [
					{
						id: "style-settings",
						name: "Style Settings",
						summary:
							"主题 / 片段 / 插件 CSS 的可视化设置：解析 `@settings` 注释，生成颜色、开关、下拉、数值等控件，改动写回 CSS 变量并持久化；支持导入/导出配置。上游 mgmeyers（GPL-3.0）。",
						desktopOnly: false,
						manifest: { version: "1.0.9" },
						migrateFrom: "obsidian-style-settings",
						skipWhenPluginEnabled: "obsidian-style-settings",
						cls: StyleSettingsPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		// Editing Toolbar v4.1.15（Cuman，MPL-2.0，2026-12-06 并入）：固定 /
		// 跟随 / 移动端工具栏、自定义命令、格式刷、颜色选择与 AI 编辑。独立版
		// 仍启用时让位，避免两套工具栏同时挂载；曾装独立版时继承 data.json。
		...(EditingToolbarPlugin
			? [
					{
						id: "editing-toolbar",
						name: "Editing Toolbar",
						summary:
							"Word 风格编辑工具栏：固定 / 跟随 / 移动端三种位置，内置标题、加粗、颜色、列表、引用、代码块等命令，可自定义按钮与命令，带格式刷、颜色选择器和 AI 编辑助手。上游 Cuman（MPL-2.0）。",
						desktopOnly: false,
						manifest: { version: "4.1.15" },
						migrateFrom: "editing-toolbar",
						skipWhenPluginEnabled: "editing-toolbar",
						cls: EditingToolbarPlugin,
					} satisfies ModuleDescriptor,
				]
			: []),
		{
			// 纯主题（WhyI & Pkmer，MIT，2026-12-06 并入）：不是插件，不给
			// 独立版让位；默认只登记模块，不安装、不切主题。主题资源在
			// modules/blue-topaz/theme.css，部署到插件目录 blue-topaz/ 后由
			// 模块按需写入 .obsidian/themes/Blue Topaz/。
			id: "blue-topaz",
			name: "Blue Topaz 主题",
			summary:
				"Blue Topaz 主题的可选安装与管理：把本地 theme.css 安装到 .obsidian/themes/Blue Topaz/，按需应用或恢复原主题；默认不安装、不切换，不会在升级聚合插件时突然换肤。上游 WhyI & Pkmer（MIT）。",
			desktopOnly: false,
			manifest: { version: "2026120101.0.2" },
			cls: BlueTopazPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Lucas Ostmann, MIT, 2026-12-01 并入)：上游完整源码
			// 直连，见 modules/current-view/NOTICE.md；settings tab 由宿主截获。
			id: "current-view",
			name: "Current View",
			summary:
				"按文件夹、文件模式、标签与 frontmatter 自动切换原生 Markdown 视图的阅读/实时预览/源码模式；文件管理器与 Notebook Navigator 显示锁定状态，右键可锁定或解锁，支持 Templater 新建文件延迟判定。上游 Lucas Ostmann（MIT）。",
			desktopOnly: false,
			manifest: { version: "1.6.4" },
			migrateFrom: "current-view",
			cls: CurrentViewPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Anatol Khmialeuski, MIT), kept whole — see
			// modules/audio-recorder/NOTICE.
			id: "audio-recorder",
			name: "Audio Recorder",
			summary:
				"库内录音与语音转写：多轨（麦克风+系统声）录音、带书签/章节/波形的高级播放器、格式转换、降噪清理与说话人分离转写（Whisper / Deepgram / Gemini / 本地 whisper.cpp）。上游 Anatol Khmialeuski（MIT）。",
			desktopOnly: false,
			cls: AudioRecorderPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Alaxanalax10, 0-BSD), kept whole — see
			// modules/media-journal/NOTICE. Desktop-only like its own
			// manifest: screen capture needs getDisplayMedia.
			id: "media-journal",
			name: "Media Recorder",
			summary:
				"侧栏里的录像/录屏/录音机：三档画质、画中画预览、计时与暂停续录，录完的 .webm 存进库并可自动嵌入当前笔记（或指定笔记）；嵌入后的视频能拖拽改宽度并写回原文。上游 Alaxanalax10（0-BSD）。",
			desktopOnly: true,
			cls: MediaJournalPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (TracingOrigins / Kevin, MIT), kept whole — see
			// modules/music-player/NOTICE. React UI builds through the same
			// esbuild (tsx loader + node-shim overrides for its mobile polyfills).
			id: "music-player",
			// Same id before and after the merge: keeps the real upstream id
			// alive in the plugin table (same precedent as material-icon-theme).
			name: "Music Player",
			summary:
				"侧栏音乐播放器：扫描库内音频按艺术家/专辑整理，歌词滚动与卡拉OK逐字、播放队列与收藏、封面自动匹配，库外文件不支持。上游 TracingOrigins（MIT）。",
			desktopOnly: false,
			cls: MusicPlayerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (AidenLx / PKM-er, MIT), absorbed at the v3 line —
			// see modules/media-extended/NOTICE. 4.x is closed-source; v3
			// (3.2.6) is the last open build. Desktop-only per its manifest.
			id: "media-extended",
			name: "Media Extended",
			summary:
				"库内媒体播放增强：本地/YouTube/B站视频与音频的嵌入式播放器、时间戳链接与截图、媒体笔记工作流。上游 AidenLx（MIT；v3 3.2.6 为最后的开源版本）。",
			desktopOnly: true,
			cls: MediaExtendedPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Three third-party plugins merged into one module — see
			// modules/audio-player/NOTICE. media-marker (MIT, Blontern) is the
			// base; audio-timestamp-player (0BSD, ITNQ18) contributed explicit
			// multi-recording bindings, the cross-view floating player and
			// source-mode link clicks; timestamp-player (MIT, Len Zhou) needed
			// no code — its speaker/section features are covered by the base.
			id: "audio-player",
			// All three upstream ids stay resolvable in the plugin table
			// (first use of legacyIds — their data.json files are NOT migrated).
			name: "Audio Player",
			summary:
				"转录文稿时间戳点击即播：自定义播放器（进度/音量/倍速/字幕/画中画/全屏）、贴边媒体、字幕歌词、快捷键、循环区间、时间戳插入；同笔记多录音可用 %%audio-id%% 显式绑定，播放跨视图切换存活（悬浮播放器）。上游 blontern（MIT）+ ITNQ18（0BSD）+ zhoulianglen（MIT）。",
			desktopOnly: false,
			cls: AudioPlayerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (mnaoumov, MIT), kept whole — see
			// modules/advanced-rename-and-delete-handler/NOTICE. Wired through
			// a require bridge like custom-attachment-location (upstream imports
			// with .ts extensions; obsidian-lib range ^4.2.1 vs root 5.1.0).
			//
			// It is custom-attachment-location v12+'s declared companion: CAL's
			// dependency gate consumes its API through watchPluginApi keyed by this
			// module's own my- 前缀 id, and version-gates it through the plugin
			// table. Hence the manifest override — publishPluginApi registers
			// under plugin.manifest.id, so `id` must equal the id CAL watches
			// for (the same my- string on both sides), and
			// `version` must satisfy CAL's minPluginVersion 2.2.0 (host is 0.1.0).
			// Listed BEFORE custom-attachment-location: provider first.
			id: "advanced-rename-and-delete-handler",
			name: "Advanced Rename and Delete Handler",
			summary:
				"全库统一接管重命名/删除：更新链接、移动附件文件与文件夹、清理删除残留（空文件夹处理、挽救路径解析）。默认所有开关关闭，装上不改变现有行为；开启后 custom-attachment-location 的「附件跟随重命名」也由它完成。上游 mnaoumov（MIT）。",
			desktopOnly: false,
			manifest: { version: "2.3.0" },
			cls: AdvancedRenameAndDeleteHandlerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 2026-12-02 用户要求：把 attachments-library、Binary File Manager、
			// PixNote（image-context）三个侧车/元数据插件合并为一个附件管理模块。
			// 三者的自动建笔记逻辑统一到 SidecarManager，避免同时启用时重复建 note；
			// 位置支持「原文件旁边 / 专门文件夹」，默认文件名 {{FULLNAME}}（foo.pdf.md）。
			id: "attachment-manager",
			name: "Attachment Manager",
			summary:
				"合并 Attachments Library、Binary File Manager、PixNote：监听二进制文件并生成元数据笔记，可选原文件旁边或专门文件夹、默认完整原文件名前缀；支持 PDF/EXIF、回填、导入、模板正文与未链接扫描。上游 José Compadre Junior / qawatake / Sofiabytes（MIT）。",
			desktopOnly: false,
			manifest: { version: "1.0.0" },
			cls: AttachmentManagerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (RainCat1998 / mnaoumov, MIT), kept whole — see
			// modules/custom-attachment-location/NOTICE. Large surface (147
			// files / ~28k lines, 1673 errors under the host's strict config):
			// wired through a require bridge, so it is type-checked by its own
			// tsconfig instead of joining the host tsc program.
			//
			// manifest.version is overridden to the upstream 16.0.0: ARDH
			// declares a BLOCKING conflict against obsidian-custom-attachment-
			// location <12.0.0 (old versions owned a rename handler of their
			// own) and reads the version off the alias-table instance — with
			// the host's 0.1.0 it would read the co-bundled CAL as an OLD CAL,
			// block itself, and dead-lock the CAL gate that depends on it.
			//
			// manifest.id MUST also be overridden — 2026-10-30 起用模块自己的 my- 前缀
			// id，不再借用上游 id，避免与真上游插件在插件表/命令空间里重名。Obsidian's
			// PluginSettingTab takes its id from `plugin.manifest.id`, so
			// leaving it as the host's gave CAL a settings tab literally called
			// "obsidian-my-obsidian" — the same id as the host's own tab, which
			// Obsidian indexes by id. One of the two vanished from the settings
			// sidebar, and `openTabById` (the button the core Files-and-links
			// patch uses) could only ever reach the host's. Same reason ARDH
			// overrides its id above. `dir` deliberately stays the host's: CAL
			// writes its sidecar files next to the real plugin folder.
			id: "custom-attachment-location",
			name: "Custom Attachment Location",
			summary:
				"自定义附件存放位置：用 {{noteFileName}}、{{date:format}} 等变量拼出目标路径，支持笔记子文件夹/同名文件夹归档、粘贴即自动归位、批量收集与清理未使用附件、重命名删除时同步更新链接。上游 RainCat1998 + mnaoumov（MIT）。",
			desktopOnly: false,
			// CAL 的 generateMarkdownLink 补丁要包在 BML 的补丁外层：BML 直接返回库生成结果、
			// 不调用原方法，先注册会被绕过。只调整启动顺序，设置列表仍按 descriptors 原顺序。
			bootAfter: "better-markdown-links",
			manifest: { version: "16.0.0" },
			cls: CustomAttachmentLocationPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (mnaoumov, MIT), kept whole — see
			// modules/frontmatter-markdown-links/NOTICE.md. Same require
			// bridge as CAL/ARDH. 3.0.0 起 rename/delete handler 让给 ARDH
			// 生态（RENAME_DELETE_HANDLER_OWNERS 曾防它的旧版），收编后该条目
			// 已从 conflict 表移除。
			// id 保持上游值存活在插件表（同 music-player/material-icon-theme
			// 先例）；migrateFrom 一次性迁移独立版 data.json；version 保持
			// 上游 3.1.0 语义。
			id: "frontmatter-markdown-links",
			name: "Frontmatter Markdown Links",
			summary:
				"让 properties 面板里的 frontmatter markdown 链接可点：解析 [[wiki]] 与 [](<md>) 链接、多值属性逐段渲染、Bases 表格同样生效、不合法 frontmatter 可整库开关。上游 mnaoumov（MIT）。",
			desktopOnly: false,
			manifest: { version: "3.1.0" },
			migrateFrom: "frontmatter-markdown-links",
			cls: FrontmatterMarkdownLinksPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (mnaoumov, MIT), kept whole — see
			// modules/external-rename-handler/NOTICE.md. Same require bridge;
			// desktop-only（chokidar 文件监听）。4.0.0 起 handler 让给 ARDH
			// 生态，收编后 conflict 表条目已删。
			id: "external-rename-handler",
			name: "External Rename Handler",
			summary:
				"把文件重命名交给外部工具完成：监听磁盘改动（chokidar）识别库外重命名/移动，自动更新库内链接与附件跟随，支持 inode 追踪与文件夹 mtime 探测。上游 mnaoumov（MIT）。仅桌面端。",
			desktopOnly: true,
			manifest: { version: "4.1.0" },
			migrateFrom: "external-rename-handler",
			cls: ExternalRenameHandlerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (mnaoumov, MIT), kept whole — see
			// modules/better-markdown-links/NOTICE.md. Same require bridge.
			// 5.0.0 起 handler 让给 ARDH 生态（rename-delete-handover），是
			// RENAME_DELETE_HANDLER_OWNERS 检查表的最后一条——收编后表退役。
			id: "better-markdown-links",
			name: "Better Markdown Links",
			summary:
				"Markdown 链接增强：相对路径链接、链接路径批量转换（整库/文件夹/文件/选区，可撤销）、GitHub 标题锚点、严格相对链接、frontmatter wikilink 风格、自动转换。上游 mnaoumov（MIT）。",
			desktopOnly: false,
			manifest: { version: "6.4.0" },
			migrateFrom: "better-markdown-links",
			cls: BetterMarkdownLinksPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Self-hosted LiveSync v1.0.44（vrtmrz, MIT）——同步插件,数据安全
			// 敏感:上游 id 存活(migrateFrom 迁主库 170 键配置),S3+E2EE 周期
			// 同步语义保持。切换流程见 modules/livesync/NOTICE.md。
			id: "obsidian-livesync",
			name: "LiveSync",
			summary:
				"自托管实时同步：S3/CouchDB/远端适配器 + 端到端加密 + 增量块同步，支持配置同步与插件同步。收编后设置经迁移继承独立版。上游 vrtmrz（MIT）。",
			desktopOnly: false,
			manifest: { version: "1.0.44" },
			migrateFrom: "obsidian-livesync",
			cls: LiveSyncPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (omeyenburg / Oskar Meyenburg, MIT), kept whole — see
			// modules/scrolling/NOTICE. Upstream history (369 commits) was grafted
			// into this repo, so `git log --follow modules/scrolling` still works.
			id: "scrolling",
			name: "Scrolling",
			summary:
				"滚动与导航增强：光标居中（typewriter 模式）、记住并恢复滚动/光标位置、代码块不换行横向滚动、行内 MathJax 与文件树横向滚动、置顶/置底按钮与快捷命令、阅读模式 Vim 式快捷键、滚动条显隐策略、正文最大行宽。上游 omeyenburg（MIT）。",
			desktopOnly: false,
			cls: ScrollingPlugin as unknown as ModuleDescriptor["cls"],
		},
		// Commander v0.7.1（jsmorabito & phibr0，MIT，2026-12-02 并入）：可视化
		// 整理 ribbon、编辑器菜单、文件菜单、状态栏、页面头部、文件树与空状态，
		// 支持隐藏菜单项、图标映射、间距、宏与启动宏。必须排在 ribbon-organizer
		// 之前启动，让后者在 layout-ready 收集 ribbon 时已能看到 Commander 的
		// 自定义按钮；设置列表仍按 descriptors 顺序显示在主设置页。
		...(CommanderPlugin
				? [
						{
							id: "commander",
							name: "Commander",
							summary:
								"可视化整理 Obsidian 界面：ribbon、编辑器/文件右键菜单、状态栏、页面头部、文件树与空状态均可添加命令、换图标、改名和隐藏；支持宏、启动宏、图标映射与工具栏间距。上游 jsmorabito & phibr0（MIT）。",
							desktopOnly: false,
							manifest: { version: "0.7.1" },
							// 独立版 id 为 cmdr；首次启动且数据片为空时继承其 data.json。
							migrateFrom: "cmdr",
							cls: CommanderPlugin,
						} satisfies ModuleDescriptor,
					]
				: []),
		{
			// Third-party (xooooooooox / X.O., MIT), kept whole — see
			// modules/ribbon-organizer/NOTICE.md.
			id: "ribbon-organizer",
			name: "Ribbon and Status Bar Organizer",
			summary:
				"侧栏图标与状态栏整理器：ribbon 图标分组（组开关/组内快捷命令菜单/拖拽排序）、隐藏杂项图标、状态栏元素分组与显隐规则。上游 xooooooooox（MIT）。",
			desktopOnly: false,
			cls: RibbonOrganizerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			id: "browser",
			name: "Browser",
			summary:
				"库内的多标签浏览器：地址栏、书签、历史、下载、网页剪藏与 Chrome 扩展支持。",
			desktopOnly: true,
			cls: BrowserPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Stephen Mwangi / st3v3nmw, MIT), kept whole — see
			// modules/spaced-repetition/NOTICE.md.
			id: "spaced-repetition",
			name: "Spaced Repetition",
			summary:
				"间隔重复记忆：在笔记内用分隔符划卡组，按 FSRS 算法排期复习（正面/背面/填空），.deck 面板管理队列、键盘快捷评审、正排/倒排/随机多模式、图表统计、多语言 UI。上游 st3v3nmw（MIT）。",
			desktopOnly: false,
			cls: SRPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Taitava / Jarkko Linnanvirta, GPL-3.0; maintained by
			// david-shepard), kept whole — see modules/shellcommands/NOTICE.md.
			// 桌面专属：shell 执行依赖本机 shell 与 child_process。
			id: "shellcommands",
			name: "Shell Commands",
			summary:
				"自定义 shell 命令：预定义本机命令并绑快捷键/命令面板/URI（obsidian://shell-commands）执行，支持文件/变量插值、多 shell 配置、输出通道（浮层/状态栏/终端缓冲/当前文件）、执行前确认、别名、定时与事件自动化、提示框输入。上游 Taitava（GPL-3.0）。",
			desktopOnly: true,
			cls: ShellCommandsPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Erfan Rahmani, GPL-3.0), kept whole — see
			// modules/abstract-folder/NOTICE. Upstream history (161 commits) was
			// grafted into this repo, so `git log --follow
			// modules/abstract-folder` still works.
			id: "abstract-folder",
			name: "Abstract Folder",
			summary:
				"动态虚拟文件夹：按父级关系把散落各处的笔记聚成虚拟文件夹，树形/列式两种版式、拖拽整理、文件夹结构生成与转换（冲突消解、分组管理）、图标与配色自定义。上游 Erfan Rahmani（GPL-3.0）。",
			desktopOnly: true,
			cls: AbstractFolderPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 库首页（ondreu/Hearth，MIT）——搜索/仪表盘/启动器三合一。
			id: "hearth",
			name: "Hearth",
			summary:
				"库首页：全局搜索与快速切换器、仪表盘卡片（日记/任务/看板/日历/RSS 阅读/天气/书签/最近文件/画册/启动器/集成 Dataview 等）、工作区布局与壁纸外观，移动端可用。上游 ondreu/Hearth（MIT）。",
			desktopOnly: false,
			cls: HearthPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (DecafDev, MIT), kept whole — see
			// modules/vault-explorer/NOTICE. Wired through a require bridge like
			// media-extended: its `src/...` imports rely on the upstream baseUrl
			// convention and the host tsconfig's `src/*` alias already points at
			// obsidian-git.
			id: "vault-explorer",
			name: "Vault Explorer",
			// manifest.version MUST be the upstream value: the module saves
			// manifest.version into its own data as pluginVersion, and on every
			// later boot preformMigrations() runs the whole 0.3.3 -> 1.46 chain
			// whenever isVersionLessThan(loadedVersion, to) is true — with the
			// host's 0.1.0 that mangles DEFAULT_SETTINGS into a shape whose
			// search filter has { isEnabled: true, value: undefined }, and the
			// view dies on its first effect (e.toLowerCase crash, empty view).
			// Same reason ARDH/CAL override their id/version.
			manifest: { version: "1.47.4" },
			summary:
				"可视化库浏览器：以 frontmatter 属性与文件元数据过滤、排序，网格/列表/表格/动态（feed）四种版式展示，自定义过滤器可保存复用，卡片支持封面图与正文预览。上游 DecafDev（MIT）。",
			desktopOnly: true,
			cls: VaultExplorerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Andreas Burger, MIT), kept whole — see
			// modules/latex-delimiter-renderer/LICENSE. Straight `import`, no
			// require bridge: it compiles clean under the host tsconfig.
			id: "latex-delimiter-renderer",
			name: "LaTeX Delimiters",
			// `id` MUST be part of the override — a copy without it keeps the
			// HOST's id, and anything keyed on manifest.id (setting tabs,
			// cross-plugin lookups) would then collide with the host.
			manifest: { version: "1.0.4" },
			summary:
				"渲染标准 LaTeX 公式分隔符：行内 \\(…\\) 与独立 \\[...\\]，不改动笔记源文件。原生编辑器的实时预览与阅读模式、logseq 块编辑器（含库外文件）均可；公式里的下标不会把强调漏进正文。上游 Andreas Burger（MIT）。",
			desktopOnly: false,
			cls: LatexDelimiterRendererPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (yoav-palti, MIT), kept whole — see
			// modules/myst-reader/NOTICE.md and modules/myst-reader/LICENSE.
			// 原生 Markdown 的阅读模式 + Live Preview；不新增视图/命令。
			// 独立版仍启用时让位，避免两套 editor extension/postprocessor 叠加。
			id: "myst-reader",
			name: "MyST Reader",
			manifest: { version: "1.0.5" },
			summary:
				"原生 Markdown 阅读模式与实时预览渲染 MyST：admonition/dropdown、math 与 label、figure/image、code、list-table/table、rubric、epigraph/pull-quote、sandboxed raw HTML；不改源文件，源码模式仍显示原文。上游 yoav-palti（MIT）。",
			desktopOnly: false,
			skipWhenPluginEnabled: "myst-reader",
			cls: MySTReaderPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Boninall, MIT, 2026-12-03 并入): source-direct —
			// upstream only needs Obsidian's exported CM6 (host externalizes
			// @codemirror/*), plus monkey-around already in the repo.
			// Standalone data.json is inherited once; if the standalone plugin
			// is still enabled, the merged module yields to it.
			id: "fold-anywhere",
			name: "Fold Anywhere",
			summary:
				"在任意位置用成对标记折叠文本：选区折叠、起止标记、按行折叠，支持自动折叠、右键菜单与命令；标记在实时预览里显示为可点击图标。上游 Boninall（MIT）。",
			desktopOnly: false,
			manifest: { version: "2.1.1" },
			migrateFrom: "fold-anywhere",
			skipWhenPluginEnabled: "fold-anywhere",
			cls: FoldAnywherePlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 自研（无上游）：索引本体在 modules/index-core，本模块只是它的
			// Obsidian 消费层。设计见 docs/unified-index-design.md。
			id: "unified-search",
			name: "Unified Search",
			summary:
				"统一索引搜索：node:sqlite（FTS5）磁盘索引，JS 堆零驻留；短语/排除/title:/tag:/path:/ext: 过滤与前缀语法，中文可选接入 cm-chs-patch 分词（缺席自动降级+LIKE 兜底）。库内 md/org，桌面端专用；与 Omnisearch 互不影响，可二选一启用。",
			desktopOnly: true,
			cls: UnifiedSearchPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// dataview v0.5.70（blacksmithgu，MIT，2026-11-23 用户指定并入）：
			// 本仓收编体量又一级（69 文件，DQL 引擎 + Preact 渲染 + 索引 worker）。
			// 解析归一（用户选定 B 方案）：解析与缓存全部上收 daemon——
			// dvImport（dvMeta 形状 + dataview 自家 parsePage）→ dv_pages 表，
			// 渲染端经 dataviewBridge 取数，worker/IndexedDB 仅作回落。见
			// modules/dataview/NOTICE.md 与 src/dataviewBridge.ts。
			// manifest.version 必须与 daemon 侧 DV_PARSE_VERSION 一致（快照行
			// 按 version+mtime 判新鲜；漂移会自愈为逐文件重解析）。
			id: "dataview",
			name: "Dataview",
			manifest: { version: "0.5.70" },
			migrateFrom: "dataview",
			summary:
				"DQL 查询与 dataviewjs 代码块、内联字段渲染（TABLE/LIST/TASK/CALENDAR），页面数据由统一索引守护进程解析缓存（dv_pages 表），本端零解析零私有存储；daemon 缺席时自动回落上游自解析。上游 blacksmithgu（MIT）。",
			desktopOnly: false,
			cls: DataviewPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (observerw, MIT), kept whole — see modules/code-link/NOTICE.
			// 独立版运行时从 CDN 拉 tree-sitter.wasm，聚合版构建期内嵌（同
			// wa-sqlite/jieba 先例）；语言级 wasm 仍按上游设计运行时下载。
			// manifest.id 覆盖同 latex-delimiter-renderer：设置页/命令命名空间隔离。
			id: "code-link",
			name: "Code Link",
			summary:
				"笔记里链接代码文件：像链接笔记一样引用代码文件并悬停/嵌入预览，可按符号（类/函数/方法）创建链接，标签搜索由 tree-sitter 提供。上游 observerw（MIT）。",
			desktopOnly: false,
			manifest: { version: "1.0.4" },
			migrateFrom: "code-link",
			cls: CodeLinkPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 自研：社区插件页增强（2026-11-04 需求；2026-11-23 自 plugin-market
			// 抽出更名）——详情顶部区可选中复制、备注/标签评价与筛选、GitHub
			// 链接旁一键克隆插件源码（克隆后按模板复制插件目录）。不 patch 核心
			// 类，纯 DOM 观察 + 注入；克隆仅桌面端。
			id: "plugin-community",
			name: "Plugin Community",
			summary:
				"社区插件市场页增强：详情页信息可选中复制；插件可写备注与标签（绑定插件 id 持久化）、按标签筛选列表；GitHub 链接旁一键克隆插件源码到指定目录，克隆后可按模板复制插件目录。",
			desktopOnly: false,
			cls: PluginCommunityPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 自研：用户自定义文件属性（2026-11-22 用户需求）——任意文件/文件夹
			// 的 key/value 属性，权威数据存 daemon 库 file_props 表（全量重建不清）；
			// 文件管理器右键编辑 + 属性浏览器按属性/值/文件夹/扩展名/路径筛选。
			// daemon（md-editor 模块）不在时只读不可用——桌面端专用。
			id: "file-props",
			name: "File Props",
			summary:
				"给任意文件和文件夹添加自定义属性（key/value），存索引守护进程 SQLite，全量重建不清空；文件管理器右键编辑，属性浏览器按属性名/属性值/文件夹/文件类型/路径筛选查看。",
			desktopOnly: true,
			cls: FilePropsPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Super Useful SQL v0.2.1（serena-sheng,MIT,2026-11-22 用户指定并入）：
			// 上游仅发布产物（main.js 未压缩、无源码目录）,require 桥整包接入。
			// 只读查询库外 SQLite(node:sqlite 直读磁盘,query_only+authorizer),
			// 数据片仅存数据库别名与查询历史。
			id: "super-useful-sql",
			name: "Super Useful SQL",
			manifest: { version: "0.2.1" },
			summary:
				"侧边栏 SQL 面板,查询库外任意 SQLite 数据库（只读强制,node:sqlite 直读磁盘不进内存,支持多库注册/跨库 JOIN/数据字典/导出 Markdown）。查询历史存模块数据片。",
			desktopOnly: true,
			cls: SuperUsefulSqlPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Third-party (Vinzent03, MIT), kept whole — see
			// modules/advanced-uri/NOTICE. Source-direct: only friction was the
			// stripMD/uuid dependencies (inlined) and one `src/main` alias import
			// (rewritten relative). Protocol handlers (obsidian://advanced-uri,
			// adv-uri) register globally by handler name, so URI semantics are
			// identical to the standalone plugin.
			id: "advanced-uri",
			name: "Advanced URI",
			manifest: { version: "2.2.1" },
			migrateFrom: "obsidian-advanced-uri",
			summary:
				"Obsidian URI 增强：obsidian://advanced-uri / adv-uri 打开或新建文件并定位标题/块/行列、写入追加前置内容、执行命令、搜索替换、打开设置页、存取工作区、canvas 节点与视口、插件启停、UID/日记/剪贴板参数，配套各类 Copy URI 命令与 x-success/x-error 回调。上游 Vinzent03（MIT）。",
			desktopOnly: false,
			cls: AdvancedURIPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// obsidian-terminal v3.28.0（polyipseity，AGPL-3.0）：控制台/shell/终端
			// 集成。xterm.js v6 多渲染器（webgl/canvas/dom），Windows 集成配置走
			// ConPTY（需要 Python 3.9+，运行时自检并安装依赖，见其 win32-doctor）。
			// manifest.id/version 覆盖同 ARDH/CAL 先例：设置页命名空间隔离，
			// 版本保持上游值（其内部语义读 manifest.version）。
			id: "terminal",
			name: "Terminal",
			manifest: { version: "3.28.0" },
			migrateFrom: "terminal",
			summary:
				"库内终端：在编辑器/悬浮窗里开 PowerShell、CMD 或自定义 shell 会话（xterm.js），支持默认/选择/集成/外部四种配置，右键文件夹与终端互跳，Windows 走 ConPTY/Windows-PTY。上游 polyipseity（AGPL-3.0）。",
			desktopOnly: false,
			cls: TerminalPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// easy-sync v1.7.1（jiaoyingxing，MIT）：双向 OneDrive 同步插件，
			// require 桥收编（见 modules/easy-sync/NOTICE 与上方 require 处注释）。
			// version 保持上游值（模块的代际判定读 manifest.version）；
			// migrateFrom 指向独立版 easy-sync——老用户 data.json 自动迁入模块片。
			// 同步排除在本仓扩展了黑名单/白名单/正则模式（NOTICE 功能增强节）。
			id: "easy-sync",
			name: "EasySync",
			manifest: { version: "1.7.1" },
			migrateFrom: "easy-sync",
			summary:
				"双向 OneDrive 同步：冲突保护、移动端支持、可选的设置/插件同步；同步计划先预览再执行，中断可恢复。同步排除支持文件夹与黑名单/白名单/正则模式。上游 jiaoyingxing（MIT）。",
			desktopOnly: false,
			cls: EasySyncPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Lan Vault Sync 0.5.4（senjanson，MIT）：上游实时局域网同步（Yjs CRDT、
			// AES-GCM、版本历史、恢复中心、设备互连），并入本仓后再挂上早先的
			// 手动三方任务同步（HTTP 服务端/客户端、共享根、计划勾选、冲突副本）。
			// 两者同一个模块、同一个开关；手动任务用独立 sidecar 配置。
			id: "lan-vault-sync",
			name: "LAN Vault Sync",
			manifest: { version: "0.5.4" },
			migrateFrom: "lan-vault-sync",
			skipWhenPluginEnabled: "lan-vault-sync",
			summary:
				"局域网同步：实时 Yjs CRDT 双向同步（加密传输、版本历史、恢复中心、设备发现/配对），外加手动三方任务同步（桌面 HTTP 服务端、手机客户端、共享根、计划预览与勾选执行、基线、冲突副本、删除保护）。",
			desktopOnly: false,
			cls: LanSyncPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// sync-embeds v2.0.3（uthvah，MIT）：把静态嵌入变成双向实时同步块，
			// 6 个纯 CJS JS 文件走 require 桥（见 NOTICE）。version 保持上游值；
			// migrateFrom 指向独立版 sync-embeds——老用户 data.json 自动迁入模块片。
			id: "sync-embeds",
			name: "Sync Embeds",
			manifest: { version: "2.0.3" },
			migrateFrom: "sync-embeds",
			summary:
				"双向实时同步嵌入：在 ![[笔记]] 或 ![[笔记#标题]] 嵌入处直接编辑源笔记，改动即时写回；完整快捷键、动态日期路径、视口限制与标题层级保护。上游 uthvah（MIT）。",
			desktopOnly: false,
			cls: SyncEmbedsPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// find-unlinked-files v1.11.0（Vinzent03，MIT，2026-11-30 并入）：
			// 源码直连（见 modules/find-unlinked-files/NOTICE）。id 与 version
			// 保持上游值：前者让 10 条命令与设置迁移可读，后者仅作溯源（上游
			// 代码不读 version）。曾单独装过本插件时，其 data.json 里的忽略
			// 规则/输出文件名由 migrateFrom 一次性迁入本模块数据片。
			id: "find-unlinked-files",
			name: "Find Orphaned Files",
			manifest: { version: "1.11.0" },
			migrateFrom: "find-unlinked-files",
			summary:
				"孤立文件与断链清理：扫描全库列出无反链的孤立文件、指向不存在文件的断链、空文件与空文件夹并输出为笔记；支持按扩展名批量删除/归档、按断链创建笔记，忽略规则（文件/目录/标签/扩展名）与输出文件名可配。上游 Vinzent03（MIT）。",
			desktopOnly: false,
			cls: FindOrphanedFilesPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Better Manager（2026-12-13 自建，参考 Better Plugins Manager）：
			// 外部社区插件的分组、标签、备注、别名、批量启停。上游 1.2.x 的
			// data.json/延迟启动与单插件 id 冲突，这里按相同使用目标重写。
			id: "better-manager",
			name: "Better Manager",
			manifest: { version: "1.0.0" },
			summary:
				"插件管理器：外部社区插件的分组、标签、备注、自定义显示名、搜索筛选、批量启用/停用；ribbon 图标或命令「打开插件管理器」进入。",
			desktopOnly: false,
			cls: BetterManagerPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 配置方案（2026-12-13 自建）：方案文件在插件目录 config-profiles/，
			// 不写进 data.json；切换时由宿主 configApply 整套替换。
			id: "config-profiles",
			name: "配置方案",
			manifest: { version: "1.0.0" },
			summary:
				"多套插件配置切换：把「启动哪些模块 + 每个模块的具体设置」保存成命名方案，面板里一键切换、覆盖、复制、重命名、删除、导入导出；应用后可直接重载 Obsidian。",
			desktopOnly: false,
			cls: ConfigProfilesPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 模块体检与数据中心（2026-12-04 自建，2026-12-13 加运行情况）：
			// 把宿主的模块表、启动错误、视图/命令注册冲突、数据片和实时内存/CPU
			// 暴露成一个面板；状态栏常驻显示运行模块数与 RSS，点击回到面板。
			// 并提供逐模块的导出/导入/预演/重置/重载。宿主侧取数 API 见类里的
			// diagnosticsSnapshot / runtimeSnapshot 等。
			id: "diagnostics",
			name: "Runtime & Module Diagnostics",
			manifest: { version: "0.1.0" },
			summary:
				"运行情况与模块体检：状态栏常驻显示已运行模块数与 RSS，面板展示内存、CPU、启动耗时、库规模、模块启动状态、注册冲突与数据体积；支持复制摘要、导出报告、重载异常模块、打开设置/开发者工具、安全模式，以及按模块导出/导入 JSON（带键级预演）、重置数据、单独重载模块。",
			desktopOnly: false,
			cls: DiagnosticsPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 库巡检（2026-12-04 自建）：七条规则的纯函数实现 + 面板。
			id: "vault-lint",
			name: "Vault Lint",
			manifest: { version: "0.1.0" },
			summary:
				"库巡检：按断链、重名笔记、空笔记、陈旧笔记、缺 frontmatter 字段、标签大小写不一致、孤立附件七条规则扫全库，按规则分组列出并一键导出 Markdown 报告；阈值与必需字段可配。",
			desktopOnly: false,
			cls: VaultLintPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 标签页面与标签管理（2026-12-12 自建）：把 Tag to Page、Tag Wrangler、
			// TagFolder、Tags Overview、Colored Tags、Tag Group Manager、Quick Tagger
			// 的能力收进一个模块；标签页是普通 Markdown + aliases + tag-page 代码块。
			id: "tag-pages",
			name: "Tag Pages",
			manifest: { version: "0.1.0" },
			summary:
				"标签页面与标签管理：点击 #标签 打开或创建同名 Markdown 页面（Logseq 式），标签页内用 tag-page 代码块列出引用与子标签；标签中心提供标签树、重命名/合并、颜色/分组、快速打标签。",
			desktopOnly: false,
			cls: TagPagesPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 笔记速览（2026-12-13 自建）：参考 Sidebar Highlights and Tasks、
			// HiNote、Highlight-Extractor、Block View，把高亮/加粗/代码块/
			// 引述/带标签行收进同一侧栏，分类切换并可回跳原文。
			id: "note-insights",
			name: "Note Insights",
			manifest: { version: "0.1.0" },
			summary:
				"笔记速览侧栏：从当前笔记、当前文件夹或全库抽取高亮、加粗、代码块、引述块和带 #标签 的行；按分类切换、搜索筛选、复制，点击回到原文行。",
			desktopOnly: false,
			cls: NoteInsightsPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 语音朗读（2026-12-15 自建）：把 Edge TTS、Apkcore TTS、
			// Text to Speech、Voice Notes 合并为一个朗读中心；Edge/系统双引擎、
			// 队列、分段高亮、暂停继续、MP3 导出和 AI 概括后朗读。
			id: "tts-reader",
			name: "TTS Reader",
			manifest: { version: "0.1.0" },
			summary:
				"语音朗读中心：Edge TTS 与系统语音双引擎，音色/语速、播放队列、分段高亮、暂停继续、MP3 导出；支持 OpenAI 兼容接口概括后朗读。",
			desktopOnly: false,
			cls: TtsReaderPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 标题拆分与合并（2026-12-12 自建）：Advanced Note Composer、Split by
			// Heading、Power Merge Notes、Note Refactor 的能力合成一个模块。
			id: "heading-tools",
			name: "Heading Tools",
			manifest: { version: "0.1.0" },
			summary:
				"标题拆分与合并：按 H1-H6 拆分当前笔记并生成索引（子笔记继承 frontmatter）；多选笔记按顺序拼接或按同名标题合并；文件夹树合并；展开 [[笔记#标题]]。",
			desktopOnly: false,
			cls: HeadingToolsPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 任务中心（2026-12-13 自建）：在已有 Tasks 语法之上补 Task Board/
			// TaskNotes/Day Planner/Task Marker/Reminder 的常用能力。bootAfter
			// 确保 Tasks 先注册查询语言与命令，任务中心只读写普通 checkbox。
			id: "task-center",
			name: "Task Center",
			manifest: { version: "0.1.0" },
			summary:
				"任务中心：兼容 Tasks 语法，提供收件箱/今天/即将/看板/日历/已完成视图；快速新建、勾选完成、看板拖拽改状态、右键改日期/优先级、到期提醒。",
			desktopOnly: false,
			bootAfter: "tasks",
			cls: TaskCenterPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// PDF Studio（2026-12-13 自建）：PDF++ 的链接/选区语法、PDF 标注
			// 中心、原生批注导出、PDF 转 Markdown 合并为一个模块。PDF 渲染由
			// office-suite 的 pdf-editor-view 负责，所以排在它后面启动，只做
			// 索引与桥接，不重复实现 PDF 编辑器。
			id: "pdf-studio",
			name: "PDF Studio",
			manifest: { version: "0.1.0" },
			summary:
				"PDF 标注中心：解析 PDF++ 风格的 [[paper.pdf#page=3&selection=…]] 链接，按 PDF 聚合全库标注并可回跳来源行；复制选区引用、恢复选区高亮、导出原生批注、把当前 PDF 逐页转成 Markdown、生成全库/单 PDF 标注报告。",
			desktopOnly: false,
			bootAfter: "office-suite",
			cls: PdfStudioPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 版本与冲突中心（2026-12-04 自建）：合并 save-control 快照、git 历史
			// 和同步工具留下的冲突副本。
			id: "time-machine",
			name: "Time Machine",
			manifest: { version: "0.1.0" },
			summary:
				"版本与冲突中心：把 save-control 的自动快照和 git 提交历史排成同一张时间线，选中即与当前内容做行级 diff 并可恢复（恢复前自动留快照）；另识别 Dropbox/Syncthing/iCloud/手动的冲突副本。",
			desktopOnly: true,
			cls: TimeMachinePlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 库记录（2026-12-04 从 life 拆出）：原 LifePlugin 里的签名快照、打点
			// 调度、库记录面板、修改对比/撤回整体搬来，视图类型与 sidecar 路径不变。
			id: "vault-log",
			name: "Vault Log",
			manifest: { version: "0.1.0" },
			summary:
				"库记录：全库文件签名快照与增删改（含重命名识别）记录，支持 0 点/每日时间点/固定周期/退出时自动打点；库记录面板可逐条展开明细，修改的文件能在编辑器里看行级对比并撤回（git HEAD 或上次记录时点做基线）。",
			desktopOnly: false,
			cls: VaultLogPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 待处理中心（2026-12-04 自建）：把各模块产出的「需要人看一眼」聚合起来。
			id: "triage",
			name: "Triage Inbox",
			manifest: { version: "0.1.0" },
			summary:
				"待处理中心：汇总启动失败/加载慢的模块、同步冲突副本、库巡检的规则级问题；每条可跳到对应面板或文件处理，也可按 7/30 天忽略。只聚合，不复制各模块的能力。",
			desktopOnly: false,
			cls: TriagePlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 回收站（2026-12-04 自建）：巡检修复/冲突合并的归档都落在 _trash。
			id: "trash",
			name: "Trash",
			manifest: { version: "0.1.0" },
			summary:
				"回收站：列出 _trash 下的巡检修复与冲突合并归档，显示占用；支持预览原文件、按 undo.json 还原到原路径、删除，以及按保留天数清理过期归档。",
			desktopOnly: false,
			cls: TrashPlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// 维护中心（2026-12-04 自建）：更新保险、同步体检、空间、计划、设备与看门狗。
			// 安全模式必须加载：插件更新把 Obsidian 拖垮时，回滚入口就在这里。
			id: "maintenance",
			name: "维护中心",
			manifest: { version: "0.1.0" },
			summary:
				"维护中心：更新前配置/插件快照、校验与恢复演练、回滚；虚拟树挂载与 Git/Sync Engine 同步体检；库空间与重复附件扫描；每周/每月保养计划；配置包导出与挂载路径迁移；长任务、报错与内存看门狗。",
			desktopOnly: true,
			cls: MaintenancePlugin as unknown as ModuleDescriptor["cls"],
		},
		{
			// Tine 大纲编辑器（2026-12-07）：vendor/tine 原样收录上游 0.10 的
			// SolidJS 前端（1089 个文件），只在 mockGraph 这一个边界换成 Vault
			// 快照 + 写回 RPC。视图是独立 iframe + 127.0.0.1 静态服务，样式与
			// DOM 完全隔离；路由是可选加入的（页面属性 editor: tine / 文件夹
			// 清单），不注册扩展、不抢全库 .md 默认视图。
			id: "tine-outline-editor",
			name: "Tine 大纲编辑器",
			manifest: { version: "0.1.1" },
			summary:
				"把 Tine 0.10 的整块大纲编辑器原样搬进 Obsidian：块级 Markdown 编辑、折叠/缩放、属性、引用与反链、查询、搜索、多面板与命令面板都复用上游实现；前端跑在隔离 iframe 中，页面读写直接落在当前 Vault 文件上。可按页面属性 editor: tine 或文件夹清单让普通打开直接进 Tine。",
			desktopOnly: true,
			cls: TineOutlinePlugin as unknown as ModuleDescriptor["cls"],
		},
		// 社区预构建模块（2026-12-12）：QuickAdd、Meta Bind、PDF++、Tasks、
		// Linter、Smart Connections、Advanced Tables、Hover Editor、Kanban、
		// Advanced Canvas。Release main.js 落在各模块 main.cjs，载入失败的
		// 模块整段消失，其余模块照常。
		...COMMUNITY_PREBUILT_MODULES,
	];

	/**
	 * Obsidian 的 3s「插件加载时间过长」计时从读取 main.js 一直算到 onload
	 * resolve。63MB main.js 的读取/解析已占掉大半预算，下面这些设置读取、
	 * 设置页构造与模块排队必须让出这一轮，否则主库每次启动都会越线。
	 * 先同步登记熔断标记，再把真正的宿主 onload 放到下一个宏任务。
	 */
	onload(): void {
		const hostOnloadT0 = performance.now();
		this.initBootGuard();
		// 块链接协议必须在宿主启动时就存在：Tine 模块可能还在后台启动队列里，
		// 而资源管理器双击 .tinelink 随时会打进来。真正的处理在模块里。
		this.registerObsidianProtocolHandler("tine-block-link", (params) => {
			void this.forwardTineBlockLink(params);
		});
		this.ensureTinelinkAssociation();
		(window as unknown as { __hostOnloadStartMs?: number }).__hostOnloadStartMs =
			Math.round(hostOnloadT0);
		window.setTimeout(() => {
			if (this.unloading) return;
			void this.onloadDeferred(hostOnloadT0).catch((e) => {
				console.error("[my-obsidian] deferred onload failed", e);
			});
		}, 0);
	}

	private async onloadDeferred(hostOnloadT0: number): Promise<void> {
		// FML/ERH 的账本后端开关:index-core 的 plugin-kv shim 检测此标记,
		// true 时它们的 LocalDataStore 走本机 sqlite(Runtime/<库名>/unified-index/
		// plugin-kv.sqlite),否则回退原 IDB。桌面端恒开(shim 自检 node:sqlite)。
		(window as unknown as { __myKvBackend?: boolean }).__myKvBackend = true;
		// Must precede every module load: the mnaoumov modules call these during
		// their own onload, and the second one to arrive used to throw.
		allowReentrantLibraryInit();
		// Ribbon 去重补丁必须在任何模块 onload 之前装好：模块重复注册同一图标时
		// 复用已有条目，而不是再 push 一条「鬼图标」。
		installRibbonDedupe(this.app);
		// 单例侧栏 / HOME 标签的早扫：不能等 55k 文件库全部模块启动完
		// （bootFinished 可能几十秒），否则用户启动后先看到两个相同的
		// Momentum 靶心、两个 HOME。视图类型在 workspace.json 里已经存在，
		// 这里不依赖模块注册，layout-ready 就先收一遍，再补几轮晚恢复的叶。
		this.app.workspace.onLayoutReady(() => {
			const sweep = (): void => {
				if (!this.unloading) dedupeSingletonWorkspaceLeaves(this.app);
			};
			sweep();
			for (const delay of [1000, 3000, 8000]) {
				window.setTimeout(sweep, delay);
			}
		});
		// 启动洪峰治理（2026-11-05 内存优化）：55k 文件库启动期构建
		// metadata/索引/模块结构的瞬时分配会把 renderer RSS 推到 ~3GB 高水位
		// （实测峰值 3008MB@69s），V8 保留页不主动还给 OS，稳定态实测仅 ~1.4GB。
		// layoutReady + 60s（索引 daemon 收敛后）主动 expose-gc 一轮拉回水位。
		this.app.workspace.onLayoutReady(() => {
			window.setTimeout(() => {
				if (this.unloading) return;
				try {
					// eslint-disable-next-line @typescript-eslint/no-require-imports
					const v8 = require('v8') as { setFlagsFromString: (f: string) => void };
					v8.setFlagsFromString('--expose_gc');
					(globalThis as { gc?: () => void }).gc?.();
					console.debug('[my-obsidian] boot GC done');
				} catch (err) {
					console.warn('[my-obsidian] boot GC failed', err);
				}
				// 周期性空闲 GC：livesync 活跃同步等后台工作在 renderer 持续分配，
				// V8 只在堆压力下回收、RSS 高水位不还页（实测启动 GC 后 60s 内
				// 又爬回 +1.2GB）。每 5 分钟检查一次，用户空闲 ≥ 60s 才执行——
				// 交互期零停顿，空闲期把高水位拉回稳定态。
				let lastActivity = Date.now();
				const mark = (): void => {
					lastActivity = Date.now();
				};
				window.addEventListener('pointerdown', mark, { capture: true, passive: true });
				window.addEventListener('keydown', mark, { capture: true, passive: true });
				window.addEventListener('wheel', mark, { capture: true, passive: true });
				this.register(() => {
					window.removeEventListener('pointerdown', mark, { capture: true });
					window.removeEventListener('keydown', mark, { capture: true });
					window.removeEventListener('wheel', mark, { capture: true });
				});
				const idleGc = (): void => {
					if (Date.now() - lastActivity < 60_000) return;
					try {
						(globalThis as { gc?: () => void }).gc?.();
						console.debug('[my-obsidian] idle GC done');
					} catch (err) {
						console.warn('[my-obsidian] idle GC failed', err);
					}
				};
				const idleGcTimer = window.setInterval(idleGc, 5 * 60_000);
				this.register(() => window.clearInterval(idleGcTimer));
			}, 60_000);
		});
		await this.loadSettings();
		this.initScreenWake();
		// 状态栏贴窗口底边，所有提示统一朝上；item 可能在模块里直接用
		// aria-label 而不是 setTooltip，这里统一补 data-tooltip-position。
		this.setupStatusBarTooltipDirection();
		// 状态栏不依赖 diagnostics 模块：模块排在后台队列末尾，等它 onload
		// 才挂状态栏会让用户长时间看不到运行状态。
		this.setupRuntimeStatusBar();
		// Native Obsidian "new note" and other plugins that use
		// fileManager.createAndOpenMarkdownFile get the same template.
		installCreateAndOpenMarkdownHook(this.app);
		const hostTab = new MyObsidianSettingTab(this.app, this, {
			settings: this.settings,
			descriptors: this.descriptors,
			save: () => this.saveSettings(),
			reload: (id) => this.enableModule(id),
			capturedTabs: this.capturedTabs,
			setScreenAwakeStartup: (value: boolean) => {
				if (value) this.screenWake?.hold("startup");
				else this.screenWake?.release("startup");
			},
			applyExternalStorageRoot: () => this.applyExternalStorageRoot(),
		});
		this.hostSettingTab = hostTab;
		this.addSettingTab(hostTab);
		// 内层子插件实例（momentum 的 WorkLife、audio-player 的内嵌上游等）会
		// 用自己创建的 Plugin 实例调 addSettingTab——它们不在 startModule 的
		// 捕获范围内，且其 manifest.id 已统一成宿主 id，直接注册会与宿主标签
		// 撞 id（Obsidian 按 id 索引，其中一个会从侧栏消失）。垫片把这类
		// 「宿主 id 但非宿主标签」的注册截进 capturedTabs（inner: 前缀键），
		// 由设置页末尾的「其他」区渲染。
		const settingApi = this.app.setting as unknown as {
			addTab?: (tab: unknown) => void;
			addSettingTab?: (tab: unknown) => void;
		};
		if (settingApi) {
			const hostId = this.manifest.id;
			// 宿主页是静态渲染（display() 一次性铺完）,而 tab 注册是动态的——
			// 内层实例（momentum 的 WorkLife 等）在启动中后段才注册,用户在
			// 启动窗口期打开设置就终身停在缺行的页面上（实测:1.5s 开=42 条,
			// 2.5s 开=43 条）。截获到新 tab 就去抖重渲染在显示中的宿主页。
			let tabRefreshTimer = 0;
			const scheduleTabRefresh = (): void => {
				if (tabRefreshTimer) window.clearTimeout(tabRefreshTimer);
				tabRefreshTimer = window.setTimeout(() => {
					tabRefreshTimer = 0;
					hostTab.refreshIfVisible();
				}, 300);
			};
			this.scheduleSettingTabRefresh = scheduleTabRefresh;
			// 统一拦截逻辑:①宿主 id 的冒名 tab(1.14 语义)②内层实例的 tab
			// (组件树判定 + descriptor 声明的 internalTabIds,如 momentum 的
			// WorkLife 报 worklife-calendar)——都截进 capturedTabs 的
			// inner: 键,由宿主设置页「其他」区渲染。其余放行原生注册。
			const intercept = (tab: unknown): boolean => {
				const t = tab as { id?: string; plugin?: unknown };
				if (t?.id === hostId && tab !== hostTab) {
					this.capturedTabs.set(
						`inner:${this.capturedTabs.size}:${t.id ?? "unknown"}`,
						tab,
					);
					scheduleTabRefresh();
					return true;
				}
				const internalIds = this.collectInternalTabIds();
				if (
					(t?.id && internalIds.has(t.id)) ||
					(t?.plugin && this.isInternalPluginInstance(t.plugin))
				) {
					// 稳定键(2026-11-21 WorkLife Calendar 并入 life):内部 tab 按
					// tab id 建键——descriptor.subPages 用同一键直达;同 id 重复
					// 注册(模块重载)直接覆盖,不再 inner:0/1/2 累积。
					this.capturedTabs.set(`inner:${t.id ?? `anon${this.capturedTabs.size}`}`, tab);
					scheduleTabRefresh();
					return true;
				}
				return false;
			};
			// 1.14:setting.addTab;1.15:setting.addSettingTab——两代 API 双挂
			if (typeof settingApi.addTab === "function") {
				const origAddTab = settingApi.addTab.bind(settingApi);
				settingApi.addTab = (tab: unknown) => {
					if (intercept(tab)) return;
					origAddTab(tab);
				};
			}
			if (typeof settingApi.addSettingTab === "function") {
				const origAddSettingTab = settingApi.addSettingTab.bind(settingApi);
				settingApi.addSettingTab = (tab: unknown) => {
					if (intercept(tab)) return;
					origAddSettingTab(tab);
				};
			}
		}
		// 占位叶修复要在 onload 里先登记：布局就绪可能早于后台模块启动完成，
		// 真正换真视图的时机由 bootFinished + layoutReady 两个条件共同决定。
		this.registerPlaceholderRepair();
		this.watchLateViewRegistrations();
		// 顶栏右键窗口菜单(用户 2026-11-21 终版):开=接管 spacer 弹自定义简版
		// 菜单;关(默认)=完全放手,主窗口 drag 区原生完整系统菜单/拖窗免费回归。
		setupTitlebarWindowMenu(this, this.settings.suppressTitlebarMenu === true);
		// 顶栏「关闭 Obsidian 和内核」：md-editor 持有内核客户端，走 exitAll op
		// （广播 quitApp → 宿主退出 → 内核等断连后停机）。模块未启用时退化为只退宿主。
		// 同时挂命令面板——原生 Windows 系统菜单无法从网页代码加项，设置里
		// 「顶栏右键窗口菜单」关着时仍可从命令面板执行同一动作。
		setExitAllHandler(() => this.closeHostAndKernel());
		this.addCommand({
			id: "close-obsidian-and-kernel",
			name: "关闭 Obsidian 和内核",
			callback: () => this.closeHostAndKernel(),
		});
		// 关键路径不启动任何模块：核心 3s 计时包含 63MB main.js 的读取/执行，
		// 主库上把虚拟树/Office 等模块的同步 onload 塞进来就可能再次越线。全部
		// 模块在 onload resolve 后的下一个宏任务里按原 boot 顺序启动。
		this.bootModulesWithBudget();
		this.scheduleSettingTabRefresh?.();
		(window as unknown as { __hostOnloadMs?: number }).__hostOnloadMs = Math.round(
			performance.now() - hostOnloadT0,
		);
		// 后台启动完成时由 finishBoot() 调 onModulesBooted()。
	}

	/**
	 * 不在 onload 内启动模块：把全部模块排进后台队列后立即返回。队列用
	 * setTimeout(0) 等宿主 onload 先 resolve；否则 async 函数会同步执行到
	 * 第一个模块 onload 的同步段，又吃回核心的 3s 预算。
	 */
	/**
	 * 启动熔断（2026-12-04）。
	 *
	 * `boot-attempt` 在启动开始时写入、`finishBoot()` 收尾时删除。下次启动若还
	 * 能看到它，说明上次没走完（崩溃/卡死/强杀），本次自动进安全模式，只加载
	 * `SAFE_MODE_MODULES`。键按库 basePath 隔离，测试库的熔断不会污染主库。
	 *
	 * 安全模式本身也持久化在 localStorage（不写 data.json）：用户点「退出安全
	 * 模式」后重载即恢复；否则即使重启仍保持安全模式。
	 */
	private initBootGuard(): void {
		const adapter = this.app.vault.adapter as unknown as { getBasePath?: () => string };
		const scope = adapter.getBasePath?.() ?? this.app.vault.getName();
		this.bootAttemptKey = `myobs:boot-attempt:${scope}`;
		this.safeModeKey = `myobs:safe-mode:${scope}`;
		let attempt: { at?: number; clean?: boolean } | null = null;
		let manualKey: string | null = null;
		try {
			attempt = JSON.parse(window.localStorage.getItem(this.bootAttemptKey) ?? "null") as {
				at?: number;
				clean?: boolean;
			} | null;
			manualKey = window.localStorage.getItem(this.safeModeKey);
		} catch {
			/* 隐私模式/存储禁用：不熔断 */
		}
		if (manualKey) {
			this.safeMode = true;
			this.safeModeReason = manualKey === "1" ? "已手动开启" : manualKey;
		} else if (attempt && typeof attempt.at === "number" && !attempt.clean) {
			this.safeMode = true;
			this.safeModeReason = "上次启动未完成";
			try {
				window.localStorage.setItem(this.safeModeKey, this.safeModeReason);
			} catch {
				/* ignore */
			}
		}
		try {
			window.localStorage.setItem(
				this.bootAttemptKey,
				JSON.stringify({ at: Date.now(), version: this.manifest.version }),
			);
		} catch {
			/* ignore */
		}
		this.addCommand({
			id: "enter-safe-mode",
			name: "以安全模式重启",
			callback: () => void this.setSafeMode(true),
		});
		this.addCommand({
			id: "exit-safe-mode",
			name: "退出安全模式并重载",
			callback: () => void this.setSafeMode(false),
		});
		if (this.safeMode) {
			this.app.workspace.onLayoutReady(() => {
				const notice = new Notice(
					`安全模式：仅加载核心模块（${this.safeModeReason || "手动"}）。` +
						"可以退出并重载，或回滚到最近一次配置快照。",
					0,
				);
				const bar = notice.noticeEl.createDiv({ cls: "myobs-safe-actions" });
				const rollback = bar.createEl("button", { text: "回滚最近快照" });
				rollback.addEventListener("click", () => {
					void (async () => {
						rollback.disabled = true;
						try {
							const name = await this.rollbackLatestMaintenanceBackup();
							new Notice(name ? `已回滚到 ${name}；请重启 Obsidian` : "维护中心还没有可用快照");
						} catch (e) {
							new Notice(`回滚失败：${(e as Error).message}`);
						} finally {
							rollback.disabled = false;
						}
					})();
				});
				const open = bar.createEl("button", { text: "打开维护中心" });
				open.addEventListener("click", () => {
					this.app.commands.executeCommandById("obsidian-my-obsidian:open-maintenance");
					notice.hide();
				});
				const exit = bar.createEl("button", { text: "退出安全模式" });
				exit.addEventListener("click", () => void this.setSafeMode(false));
			});
		}
	}

	/** 正常卸载标记：onunload 在重载/退出时都会跑，崩溃不会。 */
	private markCleanExit(): void {
		if (!this.bootAttemptKey) return;
		try {
			const raw = window.localStorage.getItem(this.bootAttemptKey);
			const obj = raw ? (JSON.parse(raw) as Record<string, unknown>) : { at: Date.now() };
			obj.clean = true;
			window.localStorage.setItem(this.bootAttemptKey, JSON.stringify(obj));
		} catch {
			/* ignore */
		}
	}

	/** 体检面板/命令面板共用：写开关后重载，让新状态在干净启动里生效。 */
	async setSafeMode(enabled: boolean): Promise<void> {
		try {
			if (enabled) {
				window.localStorage.setItem(this.safeModeKey, "已手动开启");
			} else {
				window.localStorage.removeItem(this.safeModeKey);
				// 退出安全模式 = 明确要求下一次完整启动。boot-attempt 若还留着
				// 「未完成」，重载后会立刻再次熔断，用户看到的就是「点了退出还是
				// 启动失败」——webview reload 不保证走 onunload 写 clean 标记。
				window.localStorage.removeItem(this.bootAttemptKey);
			}
		} catch (e) {
			new Notice(`无法写入安全模式开关：${(e as Error).message}`);
			return;
		}
		window.setTimeout(() => window.location.reload(), 300);
	}

	private bootModulesWithBudget(): void {
		const descriptors = this.getBootDescriptors();
		this.bootStartedAt = performance.now();
		if (descriptors.length === 0) {
			this.finishBoot();
			return;
		}
		this.bootRemaining = descriptors.slice();
		(window as unknown as { __bootDeferred?: string[] }).__bootDeferred =
			this.bootRemaining.map((d) => d.id);
		console.info(
			`[my-obsidian] 0/${descriptors.length} modules booted inline, ` +
				`${this.bootRemaining.length} deferred to background`,
		);
		const generation = this.bootGeneration;
		window.setTimeout(() => {
			void this.drainBootQueue(generation).catch((e) => {
				console.error(`[my-obsidian] background module boot failed`, e);
			});
		}, 0);
	}

	/**
	 * Boot one module without letting a single stuck module stall every module
	 * behind it (a missing panel usually means the queue never reached it).
	 * Mobile gets a shorter leash: its visible panels should appear quickly,
	 * while a network module may still be settling in the background.
	 */
	private async bootModuleWithinBudget(d: ModuleDescriptor): Promise<void> {
		const limit = Platform.isMobileApp ? 20_000 : 60_000;
		let timer = 0;
		const timeout = new Promise<void>((resolve) => {
			timer = window.setTimeout(() => {
				console.warn(`[my-obsidian] ${d.id}: boot exceeded ${limit}ms; continuing`);
				const bootlog = ((window as unknown as { __bootlog?: string[] }).__bootlog ??= []);
				bootlog.push(`${d.id}: timeout after ${limit}ms`);
				resolve();
			}, limit);
		});
		try {
			await Promise.race([this.bootModule(d), timeout]);
		} finally {
			if (timer) window.clearTimeout(timer);
		}
	}

	/** 后台按原顺序启动剩余模块，每个之间让出一次事件循环，保证界面能绘制。 */
	private async drainBootQueue(generation: number): Promise<void> {
		if (this.bootDraining) return;
		this.bootDraining = true;
		try {
			while (this.bootRemaining.length > 0) {
				if (this.unloading || generation !== this.bootGeneration) return;
				const d = this.bootRemaining[0];
				await this.bootModuleWithinBudget(d);
				this.bootRemaining.shift();
				await this.yieldBootTurn();
			}
			if (!this.unloading && generation === this.bootGeneration) this.finishBoot();
		} finally {
			this.bootDraining = false;
		}
	}

	/**
	 * 让出主线程一轮。用 setTimeout 而非 requestAnimationFrame：后台实例/隐藏
	 * 桌面里的 rAF 可能被节流，会让启动队列卡住；0ms 定时器在 Obsidian 的
	 * renderer 里足以让浏览器插入一次绘制。
	 */
	private yieldBootTurn(): Promise<void> {
		return new Promise<void>((resolve) => {
			window.setTimeout(resolve, 0);
		});
	}

	/** 全部模块启动完成后只跑一次收尾。 */
	private finishBoot(): void {
		if (this.bootFinished) return;
		this.bootFinished = true;
		this.bootRemaining = [];
		try {
			if (this.bootAttemptKey) window.localStorage.removeItem(this.bootAttemptKey);
		} catch {
			/* ignore */
		}
		(window as unknown as { __bootFinishedMs?: number }).__bootFinishedMs = Math.round(
			performance.now() - this.bootStartedAt,
		);
		console.info(
			`[my-obsidian] module boot complete in ${Math.round(
				performance.now() - this.bootStartedAt,
			)}ms`,
		);
		if (this.unloading) return;
		this.onModulesBooted();
	}

	/**
	 * 占位叶修复的登记与触发。Obsidian 恢复 workspace 与插件注册视图是竞态：
	 * 视图晚注册时 Obsidian 会先建一个占位叶。这里必须等到「布局就绪 + 全部
	 * 模块已启动」两个条件都满足后再扫描，否则会把仍在后台队列里的视图
	 * 误判成永久占位。
	 */
	private registerPlaceholderRepair(): void {
		this.app.workspace.onLayoutReady(() => {
			this.layoutReady = true;
			this.maybeRepairPlaceholders();
		});
	}

	private maybeRepairPlaceholders(): void {
		if (this.placeholderRepairDone || !this.layoutReady || !this.bootFinished) return;
		if (this.unloading) return;
		this.placeholderRepairDone = true;
		this.repairPlaceholderLeaves();
		void this.repairDeferredLeaves().catch((e: unknown) => {
			console.warn("[my-obsidian] deferred leaf repair failed", e);
		});
	}

	/**
	 * 延迟叶(lucide-ghost)修复。
	 *
	 * 布局恢复早于模块注册视图时，Obsidian 只给**后台**标签建 DeferredView：
	 * 标题是裸 view type、图标是 lucide-ghost；核心在 view-registered 时刻
	 * 刻意跳过 DeferredView 不刷新，而 getViewState() 又把这套占位值写回
	 * workspace.json —— 于是每次启动侧栏都留一个鬼图标，直到用户点它。
	 *
	 * 模块全部启动后，凡「类型已由收编模块注册 + 状态图标仍是 lucide-ghost」
	 * 的延迟叶，按原 state 重设一次：此时工厂已就位，setViewState 会实例化
	 * 真视图并重算标题/图标，下一次保存即覆盖占位值。成本按叶计（实测每叶
	 * 2–11ms），逐个 await 避免一次性建太多视图卡住主线程。
	 */
	private async repairDeferredLeaves(): Promise<void> {
		if (this.unloading) return;
		// 单例叶去重先跑：Momentum 侧栏 / HOME 这类视图只该有一片。模块自己的
		// getLeavesOfType() 看不见 deferred 叶，会在启动时再建一片；这里每轮补修
		// 都顺手收掉，避免侧栏出现两个相同图标、主区出现两个 HOME。
		dedupeSingletonWorkspaceLeaves(this.app);
		const registry = (
			this.app as unknown as {
				viewRegistry?: { getViewCreatorByType?: (type: string) => unknown };
			}
		).viewRegistry;
		const getViewCreatorByType = registry?.getViewCreatorByType;
		if (typeof getViewCreatorByType !== "function") return;
		// 先清理同类型的重复延迟叶：模块如果只在 getLeavesOfType() 里查重，
		// 延迟叶不算数，于是每次启动都再建一个，几年下来同一类型堆出好几片，
		// 表现在侧栏就是「多个一模一样的图标」。同类型只留一片（优先留已经
		// 正常实例化的），其余延迟副本直接关掉。
		const groups = new Map<string, Array<{ leaf: { isDeferred?: boolean; detach?: () => unknown }; deferred: boolean }>>();
		this.app.workspace.iterateAllLeaves((leaf) => {
			const candidate = leaf as unknown as { isDeferred?: boolean; getViewState?: () => { type?: string; icon?: string } };
			let type: string | undefined;
			let icon: string | undefined;
			try {
				const viewState = candidate.getViewState?.() ?? {};
				type = viewState.type;
				icon = viewState.icon;
			} catch {
				return;
			}
			// 只清「幽灵」延迟叶；search/outline 这类核心视图的延迟叶图标正常，
			// 同类型多开是用户自己的布局，不能误关。
			if (!type || icon !== "lucide-ghost" || !getViewCreatorByType.call(registry, type)) return;
			const entry = { leaf: candidate, deferred: candidate.isDeferred === true };
			const list = groups.get(type) ?? [];
			list.push(entry);
			groups.set(type, list);
		});
		for (const list of groups.values()) {
			const deferredLeaves = list.filter((entry) => entry.deferred);
			if (deferredLeaves.length === 0) continue;
			const hasRealLeaf = list.some((entry) => !entry.deferred);
			const keep = hasRealLeaf ? null : deferredLeaves[0];
			for (const entry of deferredLeaves) {
				if (entry === keep) continue;
				try {
					entry.leaf.detach?.();
				} catch (e) {
					console.warn("[my-obsidian] failed to close duplicate deferred leaf", e);
				}
			}
		}
		const targets: Array<{
			leaf: {
				isDeferred?: boolean;
				getViewState?: () => { type?: string; state?: Record<string, unknown>; icon?: string };
				setViewState: (state: { type: string; state?: Record<string, unknown> }) => Promise<void>;
			};
			type: string;
			state: Record<string, unknown>;
		}> = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			const candidate = leaf as unknown as (typeof targets)[number]["leaf"];
			if (candidate.isDeferred !== true) return;
			let viewState: { type?: string; state?: Record<string, unknown>; icon?: string } = {};
			try {
				viewState = candidate.getViewState?.() ?? {};
			} catch {
				return;
			}
			const type = viewState.type;
			if (!type || viewState.icon !== "lucide-ghost") return;
			if (!registry) return;
			if (!getViewCreatorByType.call(registry, type)) return;
			targets.push({ leaf: candidate, type, state: viewState.state ?? {} });
		});
		if (targets.length === 0) return;
		console.info(`[my-obsidian] resolving ${targets.length} deferred leaf(s)`);
		const startedAt = performance.now();
		let resolved = 0;
		for (const target of targets) {
			if (this.unloading) return;
			// 同一类型可能有多片叶；前一次 setViewState 后它们已不是延迟态，
			// 这里按实例逐个确认，避免重复重建。
			if (target.leaf.isDeferred !== true) continue;
			try {
				await target.leaf.setViewState({ type: target.type, state: target.state });
				resolved++;
				console.info(`[my-obsidian] deferred leaf resolved: ${target.type}`);
			} catch (e) {
				console.warn(`[my-obsidian] deferred leaf repair failed for ${target.type}`, e);
			}
		}
		(
			window as unknown as {
				__deferredLeafRepair?: { found: number; resolved: number; ms: number };
			}
		).__deferredLeafRepair = {
			found: targets.length,
			resolved,
			ms: Math.round(performance.now() - startedAt),
		};
	}

	/**
	 * 视图晚注册兜底：模块可能把 registerView 放进自己的 onLayoutReady（如
	 * spaced-repetition 的复习面板），也可能在设置页被临时启用。这类注册晚于
	 * 启动收尾扫描，命中时补扫一次即可；boot 完成前一律交给
	 * maybeRepairPlaceholders 统一处理，避免在布局恢复中途建视图。
	 */
	private watchLateViewRegistrations(): void {
		const registry = (
			this.app as unknown as {
				viewRegistry?: { on?: (name: string, cb: (type: string) => void) => EventRef };
			}
		).viewRegistry;
		if (typeof registry?.on !== "function") return;
		this.registerEvent(
			registry.on("view-registered", (type: string) => {
				if (!this.moduleViewTypes.has(type)) return;
				this.scheduleDeferredLeafRepair();
			}),
		);
	}

	private scheduleDeferredLeafRepair(): void {
		if (!this.bootFinished || this.unloading || this.deferredRepairTimer !== 0) return;
		this.deferredRepairTimer = window.setTimeout(() => {
			this.deferredRepairTimer = 0;
			void this.repairDeferredLeaves().catch((e: unknown) => {
				console.warn("[my-obsidian] deferred leaf repair failed", e);
			});
		}, 100);
	}

	/**
	 * 屏幕常亮（2026-12-13 用户需求）：命令 / 启动设置 / 同步期间自动常亮。
	 * 桌面端用 Electron powerSaveBlocker；移动端依次尝试 Capacitor KeepAwake、
	 * Screen Wake Lock，最后用 1x1 静音视频兜底（部分 WebView 没有 Wake Lock）。
	 * 按理由持有，手动、启动、同步三者互不覆盖。
	 */
	private initScreenWake(): void {
		if (this.screenWake) return;
		const wake = new ScreenWakeService();
		this.screenWake = wake;
		if (this.settings.keepScreenAwakeOnStartup === true) wake.hold("startup");
		this.register(() => wake.dispose());
		this.addCommand({
			id: "screen-wake-on",
			name: "屏幕常亮：开启",
			callback: () => {
				wake.hold("manual");
				new Notice("屏幕常亮已开启");
			},
		});
		this.addCommand({
			id: "screen-wake-off",
			name: "屏幕常亮：关闭",
			callback: () => {
				wake.release("manual");
				new Notice("屏幕常亮已关闭");
			},
		});
		this.addCommand({
			id: "screen-wake-toggle",
			name: "屏幕常亮：切换",
			callback: () => {
				if (wake.has("manual")) {
					wake.release("manual");
					new Notice("屏幕常亮已关闭");
				} else {
					wake.hold("manual");
					new Notice("屏幕常亮已开启");
				}
			},
		});
		this.syncWakeTimer = window.setInterval(() => this.refreshSyncWake(), 2000);
		this.register(() => {
			if (this.syncWakeTimer) window.clearInterval(this.syncWakeTimer);
			this.syncWakeTimer = 0;
		});
		window.setTimeout(() => this.refreshSyncWake(), 1500);
	}

	/** 局域网 / OneDrive 等同步实际传输时自动持有「sync」常亮理由。 */
	private refreshSyncWake(): void {
		const wake = this.screenWake;
		if (!wake) return;
		if (this.settings.keepScreenAwakeDuringSync === false) {
			wake.release("sync");
			return;
		}
		let active = false;
		try {
			const lan = this.moduleInstance("lan-vault-sync") as unknown as {
				isActivelySyncing?: () => boolean;
				isRunning?: () => boolean;
			};
			if (lan?.isActivelySyncing?.() === true || lan?.isRunning?.() === true) active = true;
			const easy = this.moduleInstance("easy-sync") as unknown as {
				syncExecutor?: { isRunning?: boolean; hasSideActionsInFlight?: boolean };
			};
			const executor = easy?.syncExecutor;
			if (executor?.isRunning === true || executor?.hasSideActionsInFlight === true) active = true;
		} catch {
			/* 模块尚未启动或结构变化：本轮按空闲处理 */
		}
		if (active) wake.hold("sync");
		else wake.release("sync");
	}

	/**
	 * 模块全部启动后的宿主收尾：所有模块都在 onload resolve 之后的后台队列里
	 * 启动，因此这里总是在核心判定结束后执行。
	 */
	private onModulesBooted(): void {
		if (this.unloading) return;
		// 菜单跟随鼠标滚动 + Ribbon 图标跟随滚动 + 侧栏点击保位（2026-12-06
		// 恢复 Ribbon 独立开关，默认关闭）。Menu 补丁放在所有模块的 Menu patch
		// 之后安装，卸载时只还原自己这一层；Ribbon 的真实滚动容器是
		// .side-dock-actions/.side-dock-settings，布局变化后要重新扫描。
		this.register(installMenuScrollController());
		setMenuFollowMouseScroll(this.settings.menuFollowMouseScroll === true);
		setRibbonFollowMouseScroll(this.settings.ribbonFollowMouseScroll === true);
		this.registerEvent(this.app.workspace.on("layout-change", () => refreshRibbonScrollFollow()));
		this.app.workspace.onLayoutReady(() => {
			if (!this.unloading) refreshRibbonScrollFollow();
		});
		this.register(stopRibbonScrollFollow);
		// Ribbon 鬼图标清扫：启动收尾先扫一次，布局变化后再延迟扫一次（合并同轮
		// 多次触发）；模块晚注册的图标也能被后续几轮兜住。
		sweepRibbonDuplicates(this.app);
		// 启动时恢复的侧栏标签若是延迟叶（视图类型尚未注册），Obsidian 会给它们
		// 画一个「幽灵」占位图标，点一下标签才重建视图。模块是异步逐个启动的，
		// 所以启动后再持续补修 90 秒（每 3 秒一轮），注册一个就修一个。
		const repairGhostLeaves = (): void => {
			void this.repairDeferredLeaves().catch((e: unknown) => {
				console.warn("[my-obsidian] deferred leaf repair failed", e);
			});
		};
		window.setTimeout(() => {
			if (!this.unloading) repairGhostLeaves();
		}, 1000);
		let ghostRepairTicks = 0;
		const ghostRepairTimer = window.setInterval(() => {
			ghostRepairTicks += 1;
			if (this.unloading || ghostRepairTicks > 30) {
				window.clearInterval(ghostRepairTimer);
				return;
			}
			repairGhostLeaves();
		}, 3000);
		this.register(() => window.clearInterval(ghostRepairTimer));
		// 模块晚启动时新建的标签会触发 layout-change，顺手补修一次，避免
		// 「启动 90 秒后才建出来的标签」继续挂着幽灵图标。
		this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleDeferredLeafRepair()));
		// 空白图标（按钮先注册、自定义图标后注册）在启动后 60 秒内每秒补画一次。
		startRibbonIconWatch(this.app);
		this.registerEvent(
			this.app.workspace.on("layout-change", () => scheduleRibbonDedupe(this.app)),
		);
		this.app.workspace.onLayoutReady(() => {
			if (this.unloading) return;
			scheduleRibbonDedupe(this.app, 500);
			// 模块全部启动之后再定型一次：去重 + 按上次存档恢复顺序（用户拖拽过
			// 的排列也会被记录下来，下次启动不再因加载顺序不同而乱跳）。
			scheduleRibbonDedupe(this.app, 2000);
			window.setTimeout(() => {
				if (!this.unloading) normalizeRibbon(this.app);
			}, 2600);
			// 自定义图标（addIcon）可能比 Ribbon 按钮晚注册，最后再补画一次空白图标。
			window.setTimeout(() => {
				if (!this.unloading) refreshRibbonIcons(this.app);
			}, 6000);
		});
		setSidebarClickKeepScroll(this.settings.sidebarClickKeepScroll !== false);
		this.register(stopSidebarClickGuard);
		// 兜底清扫：内层实例若经 addTab 之外的路径把「宿主 id」标签塞进
		// pluginTabs（构造期注册等），这里统一摘除收编——否则与宿主标签撞 id，
		// openTabById 可能命中空壳导致设置页显示为空。hostTab 自己也是宿主
		// id（且在垫片装上之前注册，必然已在 pluginTabs 里），必须排除，
		// 否则清扫会把宿主标签一并摘走，宿主设置页从侧栏消失（实测踩坑：
		// 症状是 openTabById 无命中、宿主页 totalSections: 0）。
		{
			const tabs = (
				this.app as unknown as {
					setting?: { pluginTabs?: Array<Record<string, unknown>> };
				}
			).setting?.pluginTabs;
			if (Array.isArray(tabs)) {
				for (let i = tabs.length - 1; i >= 0; i--) {
					const t = tabs[i] as { id?: string };
					if (t?.id === this.manifest.id && t !== this.hostSettingTab) {
						this.capturedTabs.set(
							`inner:${this.capturedTabs.size}:${t.id ?? "unknown"}`,
							t,
						);
						tabs.splice(i, 1);
					}
				}
			}
		}
		// 启动完成:此刻起不会再有新的 descriptor 行,但内层 tab 可能仍会迟到
		// 注册（垫片去抖兜住）。启动收尾先刷一遍在显示中的宿主页——用户在
		// 启动窗口期打开设置的话,页面停在缺行状态直到重开（实测 1.5s 开=42
		// 条,启动完应为 43 条）。
		this.scheduleSettingTabRefresh?.();
		this.registerCodeFiles();
		// 文件树 / 编辑器右键「脚本命令」：每次展开时扫描库内脚本目录，
		// 不缓存文件清单——新增/改名/删除下一次右键即生效。
		registerScriptMenu(this);
		// 库内代码块运行（原生编辑器 + 阅读模式）：执行层要 spawn 子进程，桌面端专属
		if (Platform.isDesktopApp) registerNativeCodeBlockRun(this);
		// 原生 Live Preview 的围栏代码块折叠（foldService 只给范围，UI 走 Obsidian 核心）
		registerNativeCodeBlockFold(this);
		// 原生 Markdown 大纲：按 collapsed:: 惰性折叠大页面（源码/Live Preview）
		registerNativeOutlineFold(this);
		registerAtLinkSuggest(this);
		// BRAT/市场裸装(只装三件套)时自动下载运行附属(Terminal 先例模式)
		registerRuntimeBootstrap(this);
		this.maybeRepairPlaceholders();
	}

	// ------------------------------------------------------------------
	// 宿主自己的功能：库内代码文件
	// ------------------------------------------------------------------

	/**
	 * Take over the code extensions Obsidian has no view for, and add a
	 * "run the current file" command.
	 *
	 * The extension list is a setting, not a constant: the point is that these
	 * files currently open as an empty placeholder, so claiming them costs
	 * nothing — but a user who wants `.json` handled by something else can drop
	 * it from the setting. Markdown files are never in the list: they have a
	 * perfectly good native editor.
	 *
	 * The default list is the mount-side TEXT_MOUNT_EXTENSIONS minus
	 * md/markdown/canvas, i.e. in-vault code files and mounted (out-of-vault)
	 * code files get exactly the same coverage — and the same editor.
	 *
	 * An empty setting falls back to the default list (the settings UI promises
	 * "leave empty to use the default", so [] must not mean "nothing"). A saved
	 * non-empty list survives restarts: loadSettings() restores top-level keys
	 * from raw (that used to silently drop them — see the comment there).
	 */
	private registerCodeFiles(): void {
		const configured = this.settings.codeFileExtensions;
		const exts = (
			configured && configured.length > 0 ? configured : DEFAULT_CODE_EXTENSIONS
		).filter((e) => !!e && !/^(md|markdown|canvas)$/i.test(e));
		// 库内代码文件与库外用**同一个编辑器**(用户要求):logseq 模块已在自己的
		// onload 里 registerView(VIEW_TYPE_EXTERNAL_CODE),宿主只把扩展名映射过去
		// —— Obsidian 打开 .py 时按该 type 建视图,setState 会带上 {file}(库内
		// 相对路径),ExternalCodeView.setState 已兼容并解析为真实路径。
		// 因此宿主不再注册自己的 CodeFileView(旧整台 CM 方案)。
		//
		// 必须走 registerFreeExtensions:Obsidian 的 registerExtensions 是整批
		// 原子的,只要有一个扩展名已被占用(核心的图片/pdf/md、office 模块先行
		// 注册的 csv、或库外别的插件)就整体抛异常 —— 那会打死 onload,样式全毁。
		// 详见 extensionRegistry.ts 的文件头。
		registerFreeExtensions(this, exts, VIEW_TYPE_EXTERNAL_CODE, "code files");

		this.addCommand({
			id: "run-code-file",
			name: "运行当前代码文件",
			checkCallback: (checking) => {
				// 代码文件统一在 ExternalCodeView(混合编辑)里打开;getActiveViewOfType
				// 对双参构造的类报类型错,直接遍历叶子找当前活动的一个。
				const active = this.app.workspace.activeLeaf?.view;
				const ext =
					active instanceof ExternalCodeView ? active : null;
				if (!ext?.abs) return false;
				if (!checking) void ext.runCurrentFile();
				return true;
			},
		});

		// 文件浏览器右键「运行代码文件」:banner 可被用户关掉,活动视图命令也
		// 要求文件已打开 —— 右键入口保证可运行扩展名(py/js/sh/ps1…)任何时候
		// 都有运行通道。行为 = 打开到 ExternalCodeView(库内/库外同一编辑器)
		// 并自动触发 ▶ 运行,输出落在视图底部的运行输出区。
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile)) return;
				if (!langFromExt(file.name)) return;
				menu.addItem((item) => {
					item
						.setTitle("运行代码文件")
						.setIcon("play")
						.onClick(async () => {
							const leaf = this.app.workspace.getLeaf("tab");
							await leaf.openFile(file);
							// 等视图挂载完成(挂载会 empty 重建内容,过早触发会把
							// 输出区一起抹掉);挂载完成标志 = host 容器出现在 DOM。
							for (let i = 0; i < 20; i++) {
								if (leaf.view instanceof ExternalCodeView && leaf.view.contentEl.querySelector(".logseq-external-code-host")) break;
								await new Promise((r) => setTimeout(r, 150));
							}
							const view = leaf.view;
							if (view instanceof ExternalCodeView) await view.runCurrentFile();
						});
				});
			}),
		);
	}

	/** Which modules actually came up. Used by the e2e probe and handy in the
	 *  console when a feature looks missing. */
	loadedModuleIds(): string[] {
		return Array.from(this.live.keys());
	}

	/**
	 * 单一插件 id 时代的跨模块实例访问。旧的插件表别名已移除：
	 * 兄弟模块一律经由宿主实例查找——
	 *   `app.plugins.plugins["obsidian-my-obsidian"]?.moduleInstance("md-editor")`
	 * 外部第三方插件的 id（dataview/iconize/tasknotes…）不受影响。
	 */
	moduleInstance(id: string): SubPluginLike | undefined {
		return this.live.get(id);
	}

	// ---------------------------------------------------------------- 索引管理
	// 运行情况面板属于 diagnostics 模块，索引实现在 md-editor 模块；宿主做
	// 一层窄接口转发，避免 diagnostics 直接依赖 md-editor 的私有字段。

	private indexModule(): {
		indexRuntimeSnapshot?: () => Promise<IndexRuntimeSnapshot>;
		setLazyIndexEnabled?: (enabled: boolean) => Promise<void>;
		setLazyIndexPaused?: (paused: boolean) => void;
		clearLazyIndexQueue?: () => void;
		indexTargetsNow?: (paths: string[], recursive?: boolean, silent?: boolean) => Promise<IndexJobResult>;
		indexAllMarkdownNow?: () => Promise<IndexJobResult>;
	} | null {
		const module = this.live.get("md-editor") as
			| {
					indexRuntimeSnapshot?: () => Promise<IndexRuntimeSnapshot>;
					setLazyIndexEnabled?: (enabled: boolean) => Promise<void>;
					setLazyIndexPaused?: (paused: boolean) => void;
					clearLazyIndexQueue?: () => void;
					indexTargetsNow?: (paths: string[], recursive?: boolean, silent?: boolean) => Promise<IndexJobResult>;
					indexAllMarkdownNow?: () => Promise<IndexJobResult>;
			  }
			| undefined;
		return module && typeof module.indexRuntimeSnapshot === "function" ? module : null;
	}

	async indexRuntime(): Promise<IndexRuntimeSnapshot> {
		const module = this.indexModule();
		if (!module?.indexRuntimeSnapshot) return emptyIndexSnapshot();
		return module.indexRuntimeSnapshot();
	}

	async indexSetLazy(enabled: boolean): Promise<boolean> {
		const module = this.indexModule();
		if (!module?.setLazyIndexEnabled) return false;
		await module.setLazyIndexEnabled(enabled);
		return true;
	}

	async indexSetPaused(paused: boolean): Promise<boolean> {
		const module = this.indexModule();
		if (!module?.setLazyIndexPaused) return false;
		module.setLazyIndexPaused(paused);
		return true;
	}

	async indexClearQueue(): Promise<boolean> {
		const module = this.indexModule();
		if (!module?.clearLazyIndexQueue) return false;
		module.clearLazyIndexQueue();
		return true;
	}

	async indexPaths(paths: string[], recursive = true): Promise<IndexJobResult> {
		const module = this.indexModule();
		if (!module?.indexTargetsNow) throw new Error("索引模块未运行");
		return module.indexTargetsNow(paths, recursive);
	}

	async indexAllMarkdown(): Promise<IndexJobResult> {
		const module = this.indexModule();
		if (!module?.indexAllMarkdownNow) throw new Error("索引模块未运行");
		return module.indexAllMarkdownNow();
	}

	// ------------------------------------------------------------ 配置方案
	// 方案文件与面板在 config-profiles 模块；宿主只负责「整份配置快照」和
	// 「整份配置落盘」两个原子动作，避免模块直接摸 settings 私有字段。

	/** 当前整份插件配置（不含 config-profiles 自己的数据）。 */
	configSnapshot(): ConfigProfileSnapshot {
		const host = { ...(this.settings as unknown as Record<string, unknown>) };
		delete host.modules;
		const modules: ConfigProfileSnapshot["modules"] = {};
		for (const descriptor of this.descriptors) {
			if (descriptor.id === "config-profiles") continue;
			const state = this.settings.modules[descriptor.id];
			modules[descriptor.id] = {
				enabled: state?.enabled === true,
				data: MyObsidianPlugin.cloneJson(state?.data ?? {}),
			};
		}
		return { host, modules };
	}

	/** 模块目录 + 当前状态，配置面板的「启动哪些模块」列表用。 */
	configModules(): ConfigProfileModuleInfo[] {
		return this.descriptors.map((descriptor) => {
			const state = this.settings.modules[descriptor.id];
			return {
				id: descriptor.id,
				name: descriptor.name,
				summary: descriptor.summary,
				desktopOnly: descriptor.desktopOnly,
				enabled: state?.enabled === true,
				state: this.moduleRuntimeState(descriptor, state?.enabled === true),
				dataBytes: MyObsidianPlugin.dataBytesOf(state?.data),
				running: this.live.has(descriptor.id),
			};
		});
	}

	/**
	 * 用方案替换整份插件配置。
	 *
	 * `config-profiles` 自己的数据片始终保留当前值：否则切换到旧方案时，
	 * 「当前方案」指针、面板偏好会被旧快照一起覆盖。写入后不主动重载模块，
	 * 调用方决定是立即 `reloadApp()` 还是下次启动生效。
	 */
	async configApply(snapshot: ConfigProfileSnapshot): Promise<{
		ok: boolean;
		changed: string[];
		enabled: number;
		total: number;
		error?: string;
	}> {
		if (!snapshot || typeof snapshot !== "object" || !snapshot.modules) {
			return { ok: false, changed: [], enabled: 0, total: 0, error: "方案缺少 modules" };
		}
		await this.createSettingsSnapshot("before-config-profile").catch(() => {});
		const keepProfiles = this.settings.modules["config-profiles"];
		const previous = this.settings.modules;
		const host = { ...(snapshot.host ?? {}) };
		delete (host as { modules?: unknown }).modules;
		const next = Object.assign({}, DEFAULT_SETTINGS, host, { modules: {} }) as MyObsidianSettings;
		const changed: string[] = [];
		let enabled = 0;
		for (const descriptor of this.descriptors) {
			const incoming = snapshot.modules[descriptor.id];
			const current = previous[descriptor.id];
			const fallback = defaultModuleState(descriptor.desktopOnly);
			const state = incoming
				? {
						enabled: incoming.enabled === true,
						data: MyObsidianPlugin.cloneJson(incoming.data ?? {}),
					}
				: current ?? fallback;
			if (descriptor.id === "config-profiles" && keepProfiles) {
				next.modules[descriptor.id] = keepProfiles;
			} else {
				next.modules[descriptor.id] = state;
			}
			if (state.enabled) enabled++;
			if (
				descriptor.id !== "config-profiles" &&
				(!current ||
					current.enabled !== state.enabled ||
					MyObsidianPlugin.stableJson(current.data) !== MyObsidianPlugin.stableJson(state.data))
			) {
				changed.push(descriptor.id);
			}
		}
		this.settings = next;
		await this.saveSettings();
		this.scheduleSettingTabRefresh?.();
		return {
			ok: true,
			changed,
			enabled,
			total: this.descriptors.length,
		};
	}

	/** 修改单个模块的启停并立即落盘；停用会卸载，启用会走正常 boot。 */
	async configSetModuleEnabled(id: string, enabled: boolean): Promise<boolean> {
		const descriptor = this.descriptors.find((item) => item.id === id);
		const state = this.settings.modules[id];
		if (!descriptor || !state) return false;
		if (state.enabled === enabled) return true;
		state.enabled = enabled;
		await this.saveSettings();
		if (!enabled) {
			await this.disableModule(id);
		} else {
			await this.bootModule(descriptor);
		}
		return true;
	}

	/** 应用方案后的整应用重载；命令面板里没有 app:reload 时退回 location。 */
	configReloadApp(): void {
		const commands = (this.app as unknown as {
			commands?: { executeCommandById?: (id: string) => unknown };
		}).commands;
		try {
			if (commands?.executeCommandById?.("app:reload")) return;
		} catch {
			/* 命令不存在，走 location */
		}
		window.setTimeout(() => window.location.reload(), 50);
	}

	private static cloneJson<T>(value: T): T {
		if (value === undefined) return value;
		try {
			return JSON.parse(JSON.stringify(value)) as T;
		} catch {
			return value;
		}
	}

	/** 键顺序无关的 JSON 指纹，比较方案前后是否真的变了。 */
	private static stableJson(value: unknown): string {
		const walk = (input: unknown): unknown => {
			if (Array.isArray(input)) return input.map(walk);
			if (input && typeof input === "object") {
				const out: Record<string, unknown> = {};
				for (const key of Object.keys(input as Record<string, unknown>).sort()) {
					out[key] = walk((input as Record<string, unknown>)[key]);
				}
				return out;
			}
			return input;
		};
		try {
			return JSON.stringify(walk(value)) ?? "";
		} catch {
			return "";
		}
	}

	// ---------------------------------------------------------------- 模块体检
	// 2026-12-04：53 个模块共用一套 Obsidian 内部方法，出问题时只能翻控制台。
	// 这三个方法把「谁在跑、跑了多久、注册了什么、数据多大、有没有撞车」做成
	// 一张表交给 modules/diagnostics 渲染；同样的数据探针也能直接读。

	/** 数据片 JSON 的 UTF-8 字节数（data.json 增量的近似值）。 */
	private static readonly byteEncoder = new TextEncoder();

	private static dataBytesOf(data: unknown): number {
		if (data === undefined) return 0;
		try {
			return MyObsidianPlugin.byteEncoder.encode(JSON.stringify(data) ?? "").length;
		} catch {
			return 0;
		}
	}

	private static dataKeyCount(data: unknown): number {
		return data && typeof data === "object" && !Array.isArray(data)
			? Object.keys(data as object).length
			: 0;
	}

	private moduleRuntimeState(d: ModuleDescriptor, enabled: boolean): ModuleDiagnosticRow["state"] {
		if (!enabled) return "disabled";
		if (this.safeMode && !SAFE_MODE_MODULES.has(d.id)) return "safe-skip";
		if (this.moduleBootErrors.has(d.id)) return "failed";
		if (this.live.has(d.id)) return "live";
		if (this.booting.has(d.id)) return "booting";
		if (d.desktopOnly && Platform.isMobileApp) return "mobile-skip";
		if (d.skipWhenPluginEnabled && this.isPluginEnabledInVault(d.skipWhenPluginEnabled))
			return "standalone";
		return "pending";
	}

	/** 体检快照：渲染面板/探针断言共用。 */
	diagnosticsSnapshot(): DiagnosticsSnapshot {
		const rows: ModuleDiagnosticRow[] = [];
		let totalBytes = 0;
		let enabledCount = 0;
		this.descriptors.forEach((d, index) => {
			const state = this.settings.modules[d.id];
			const enabled = state?.enabled === true;
		 if (enabled) enabledCount++;
			const bytes = MyObsidianPlugin.dataBytesOf(state?.data);
			totalBytes += bytes;
			rows.push({
				id: d.id,
				name: d.name,
				enabled,
				state: this.moduleRuntimeState(d, enabled),
				initMs: this.moduleInitMs[d.id] ?? null,
				dataBytes: bytes,
				dataKeys: MyObsidianPlugin.dataKeyCount(state?.data),
				viewTypes: [...(this.moduleViewTypesById.get(d.id) ?? [])],
				commands: [...(this.moduleCommandsById.get(d.id) ?? [])],
				hasSettingsTab: this.capturedTabs.has(d.id),
				subPages: (d.subPages ?? []).map((s) => s.name),
				order: index,
				desktopOnly: d.desktopOnly,
				error: this.moduleBootErrors.get(d.id),
				standaloneId: d.skipWhenPluginEnabled,
			});
		});
		// 撞车检测：同一视图类型/命令 id 被两个模块注册（单插件 id 下后者覆盖前者）。
		const conflicts: DiagnosticsConflict[] = [];
		const ownersOf = (map: Map<string, string[]>): Map<string, string[]> => {
			const owners = new Map<string, string[]>();
			for (const [moduleId, keys] of map) {
				for (const key of keys) {
					const list = owners.get(key) ?? [];
					list.push(moduleId);
					owners.set(key, list);
				}
			}
			return owners;
		};
		for (const [type, modules] of ownersOf(this.moduleViewTypesById)) {
			if (modules.length > 1) conflicts.push({ kind: "view", key: type, modules });
		}
		for (const [command, modules] of ownersOf(this.moduleCommandsById)) {
			if (modules.length > 1) conflicts.push({ kind: "command", key: command, modules });
		}
		return {
			pluginId: this.manifest.id,
			version: this.manifest.version,
			hostOnloadMs:
				(window as unknown as { __hostOnloadMs?: number }).__hostOnloadMs ?? null,
			// 只数描述符对应的实例；companion（如 life 的 momentum）不是独立模块，
			// 否则会出现「运行 67 · 共 66」。
			live: this.descriptors.filter((d) => this.live.has(d.id)).length,
			enabled: enabledCount,
			total: this.descriptors.length,
			dataBytes: totalBytes,
			rows,
			conflicts,
			bootFinished: this.bootFinished,
			safeMode: this.safeMode,
			safeModeReason: this.safeModeReason || undefined,
			safeModeSkipped: this.safeModeSkipped.size,
			orphanSlices: Object.entries(this.orphanData).map(([id, data]) => ({
				id,
				bytes: MyObsidianPlugin.dataBytesOf(data),
				keys: MyObsidianPlugin.dataKeyCount(data),
			})),		};
	}

	/**
	 * 状态栏统一提示方向（2026-12-16）。
	 *
	 * 状态栏贴着窗口底边，提示气泡应统一向上开口。Obsidian 默认按
	 * data-tooltip-position 定位；部分模块只写了 aria-label（或旧的
	 * aria-label-position），气泡被挤到上方后箭头仍朝上，方向就反了。
	 * 这里对状态栏内所有带 aria-label 的元素及状态栏项强制标记 top，
	 * 并持续监听动态添加的状态栏项和后续补上的 aria-label。
	 */
	private setupStatusBarTooltipDirection(): void {
		const apply = (el: Element): void => {
			if (el.getAttribute("data-tooltip-position") !== "top") {
				el.setAttribute("data-tooltip-position", "top");
			}
		};
		const applyTree = (root: ParentNode): void => {
			if (root instanceof Element && root.matches(".status-bar-item, [aria-label]")) {
				apply(root);
			}
			root.querySelectorAll?.(".status-bar-item, [aria-label]").forEach(apply);
		};
		const observers: MutationObserver[] = [];
		const bound = new WeakSet<Element>();
		const bindBar = (bar: Element): void => {
			if (bound.has(bar)) return;
			bound.add(bar);
			applyTree(bar);
			const observer = new MutationObserver((records) => {
				for (const record of records) {
					if (record.type === "attributes") {
						if (record.target instanceof Element) apply(record.target);
						continue;
					}
					record.addedNodes.forEach((node) => {
						if (node instanceof Element) applyTree(node);
					});
				}
			});
			observer.observe(bar, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ["aria-label", "data-tooltip-position"],
			});
			observers.push(observer);
		};
		const bindAll = (): void => {
			document.querySelectorAll(".status-bar").forEach(bindBar);
		};
		bindAll();
		this.app.workspace.onLayoutReady(bindAll);
		this.register(() => {
			for (const observer of observers) observer.disconnect();
		});
	}

	/**
	 * 宿主级状态栏（2026-12-13）。
	 *
	 * 在模块启动前就挂上，避免「诊断模块排在 88 个模块最后、状态栏要等
	 * 一分钟才出现」。3 秒轮询只读 runtimeSnapshot，不碰模块数据片。
	 */
	private setupRuntimeStatusBar(): void {
		if (!Platform.isDesktopApp) return;
		const el = this.addStatusBarItem();
		el.addClass("myobs-runtime-status");
		el.setAttribute("role", "button");
		el.setAttribute("tabindex", "0");
		el.setAttribute("aria-label", "插件运行情况");
		el.setAttribute("data-tooltip-position", "top");
		el.setText("插件 启动中");
		this.runtimeStatusBarEl = el;
		this.registerDomEvent(el, "click", () => this.openRuntimePanel());
		this.registerDomEvent(el, "keydown", (ev: KeyboardEvent) => {
			if (ev.key !== "Enter" && ev.key !== " ") return;
			ev.preventDefault();
			this.openRuntimePanel();
		});
		this.registerInterval(window.setInterval(() => this.refreshRuntimeStatusBar(), 3000));
		this.app.workspace.onLayoutReady(() => this.refreshRuntimeStatusBar());
		this.refreshRuntimeStatusBar();
	}

	private openRuntimePanel(): void {
		const commandId = `${this.manifest.id}:open-module-diagnostics`;
		const commands = (this.app as unknown as {
			commands?: {
				commands?: Record<string, unknown>;
				executeCommandById?: (id: string) => unknown;
			};
		}).commands;
		if (commands?.commands?.[commandId] && typeof commands.executeCommandById === "function") {
			commands.executeCommandById(commandId);
			return;
		}
		new Notice("运行面板正在加载，请稍后再试");
	}

	private refreshRuntimeStatusBar(): void {
		const el = this.runtimeStatusBarEl;
		if (!el) return;
		let snapshot: RuntimeSnapshot;
		try {
			snapshot = this.runtimeSnapshot();
		} catch (error) {
			el.removeClass("is-ok", "is-warn", "is-bad");
			el.addClass("is-warn");
			el.setText("插件 状态读取失败");
			el.title = error instanceof Error ? error.message : String(error);
			return;
		}
		const level =
			snapshot.failed > 0 || snapshot.memory.rssBytes >= 4 * 1024 ** 3
				? "bad"
				: snapshot.safeMode || !snapshot.bootFinished || snapshot.memory.rssBytes >= 2.5 * 1024 ** 3
					? "warn"
					: "ok";
		el.removeClass("is-ok", "is-warn", "is-bad");
		el.addClass(`is-${level}`);
		const parts: string[] = [];
		if (!snapshot.bootFinished && snapshot.live < snapshot.enabled) {
			parts.push(`启动中 ${snapshot.live}/${snapshot.enabled}`);
		} else {
			parts.push(`插件 ${snapshot.live}/${snapshot.enabled}`);
		}
		if (snapshot.failed > 0) parts.push(`${snapshot.failed} 异常`);
		if (snapshot.safeMode) parts.push("安全模式");
		if (snapshot.memory.rssBytes > 0) parts.push(formatRuntimeBytes(snapshot.memory.rssBytes));
		el.setText(parts.join(" · "));
		el.title = [
			`运行 ${snapshot.live}/${snapshot.enabled}（共 ${snapshot.total}） · 失败 ${snapshot.failed}`,
			`内存 RSS ${formatRuntimeBytes(snapshot.memory.rssBytes)} · JS 堆 ${formatRuntimeBytes(snapshot.memory.jsHeapUsedBytes ?? 0)}`,
			`CPU ${formatRuntimePercent(snapshot.cpuPercent)}`,
			`宿主 onload ${snapshot.hostOnloadMs === null ? "—" : `${snapshot.hostOnloadMs} ms`} · 已运行 ${formatRuntimeDuration(snapshot.uptimeMs)}`,
			`库 ${formatRuntimeCount(snapshot.vaultFiles)} 文件 · ${formatRuntimeCount(snapshot.vaultMarkdown)} Markdown`,
			"点击打开运行情况面板",
		].join("\n");
	}

	/**
	 * 状态栏的轻量运行时快照（2026-12-13）。
	 *
	 * 不遍历模块数据片，不 JSON.stringify data.json；只读宿主计数、进程内存
	 * 和每 30 秒缓存一次的库规模。状态栏 3 秒轮询、面板打开时共用。
	 */
	runtimeSnapshot(): RuntimeSnapshot {
		const now = Date.now();
		const proc = (() => {
			const g = globalThis as unknown as {
				process?: {
					memoryUsage?: () => {
						rss: number;
						heapTotal: number;
						heapUsed: number;
						external: number;
						arrayBuffers?: number;
					};
					getCPUUsage?: () => { percentCPUUsage: number };
					cpuUsage?: () => { user: number; system: number };
				};
			};
			if (g.process) return g.process;
			try {
				return (window as unknown as {
					require?: (name: string) => unknown;
				}).require?.("node:process") as typeof g.process;
			} catch {
				return undefined;
			}
		})();
		const perfMem = (performance as unknown as {
			memory?: { usedJSHeapSize: number; totalJSHeapSize: number };
		}).memory;
		let memory: RuntimeSnapshot["memory"] = {
			rssBytes: 0,
			heapTotalBytes: 0,
			heapUsedBytes: 0,
			externalBytes: 0,
			arrayBuffersBytes: 0,
			jsHeapUsedBytes: perfMem?.usedJSHeapSize,
			jsHeapTotalBytes: perfMem?.totalJSHeapSize,
		};
		try {
			const usage = proc?.memoryUsage?.();
			if (usage) {
				memory = {
					rssBytes: usage.rss,
					heapTotalBytes: usage.heapTotal,
					heapUsedBytes: usage.heapUsed,
					externalBytes: usage.external,
					arrayBuffersBytes: usage.arrayBuffers ?? 0,
					jsHeapUsedBytes: perfMem?.usedJSHeapSize,
					jsHeapTotalBytes: perfMem?.totalJSHeapSize,
				};
			}
		} catch {
			/* 进程接口不可用：保留 0，面板显示「—」 */
		}

		let cpuPercent: number | null = null;
		try {
			if (typeof proc?.getCPUUsage === "function") {
				const usage = proc.getCPUUsage();
				if (Number.isFinite(usage.percentCPUUsage)) {
					cpuPercent = Math.max(0, usage.percentCPUUsage);
					this.runtimeCpuPercent = cpuPercent;
				}
			} else if (typeof proc?.cpuUsage === "function") {
				const usage = proc.cpuUsage();
				const at = performance.now();
				const prev = this.runtimeCpuSample;
				if (prev) {
					const elapsedMs = at - prev.at;
					const deltaUs = usage.user - prev.user + (usage.system - prev.system);
					if (elapsedMs >= 100) {
						cpuPercent = Math.max(0, (deltaUs / 1000 / elapsedMs) * 100);
						this.runtimeCpuPercent = cpuPercent;
					}
				}
				this.runtimeCpuSample = { at, user: usage.user, system: usage.system };
			} else {
				cpuPercent = this.runtimeCpuPercent;
			}
		} catch {
			cpuPercent = this.runtimeCpuPercent;
		}

		if (this.layoutReady && now - this.runtimeVaultCache.at >= 30_000) {
			try {
				const files = this.app.vault.getFiles();
				let markdown = 0;
				for (const file of files) if (file.extension === "md") markdown++;
				this.runtimeVaultCache = { at: now, files: files.length, markdown };
			} catch {
				/* 库尚未就绪：沿用上一次的值 */
			}
		}

		let live = 0;
		let enabled = 0;
		let failed = 0;
		for (const descriptor of this.descriptors) {
			if (this.settings.modules[descriptor.id]?.enabled !== true) continue;
			enabled++;
			if (this.live.has(descriptor.id)) live++;
			else if (this.moduleBootErrors.has(descriptor.id)) failed++;
		}
		return {
			at: now,
			version: this.manifest.version,
			uptimeMs: this.bootStartedAt ? Math.max(0, performance.now() - this.bootStartedAt) : 0,
			hostOnloadMs: (window as unknown as { __hostOnloadMs?: number }).__hostOnloadMs ?? null,
			live,
			enabled,
			total: this.descriptors.length,
			failed,
			pending: Math.max(0, enabled - live - failed),
			safeMode: this.safeMode,
			bootFinished: this.bootFinished,
			cpuPercent,
			memory,
			vaultFiles: this.runtimeVaultCache.files,
			vaultMarkdown: this.runtimeVaultCache.markdown,
			vaultScannedAt: this.runtimeVaultCache.at,
		};
	}

	/** 诊断面板的「开发者工具」按钮：Obsidian 未暴露 remote 时返回 false。 */
	openDeveloperTools(): boolean {
		try {
			const electron = (window as unknown as {
				require?: (name: string) => {
					remote?: {
						getCurrentWindow?: () => {
							webContents?: { openDevTools?: (options?: { mode?: string }) => void };
						};
					};
				};
			}).require?.("electron");
			const win = electron?.remote?.getCurrentWindow?.();
			if (typeof win?.webContents?.openDevTools === "function") {
				win.webContents.openDevTools({ mode: "detach" });
				return true;
			}
		} catch {
			/* 无 remote 或调用失败 */
		}
		return false;
	}

	/** 孤儿数据片：没有 descriptor，但 data.json 里还有整块数据。 */
	orphanSlices(): Array<{ id: string; data: unknown; bytes: number; keys: number }> {
		return Object.entries(this.orphanData).map(([id, data]) => ({
			id,
			data,
			bytes: MyObsidianPlugin.dataBytesOf(data),
			keys: MyObsidianPlugin.dataKeyCount(data),
		}));
	}

	exportOrphanSlice(id: string): string | null {
		if (!(id in this.orphanData)) return null;
		try {
			return JSON.stringify(this.orphanData[id], null, 2);
		} catch {
			return null;
		}
	}

	/** 删除内存里的孤儿数据；下次 saveSettings 后 data.json 也不会再保留。 */
	async purgeOrphanSlice(id: string): Promise<boolean> {
		if (!(id in this.orphanData)) return false;
		delete this.orphanData[id];
		// 归档失败时孤儿被临时塞回 settings.modules，清理时要一并摘掉。
		delete this.settings.modules[id];
		await this.saveSettings();
		return true;
	}

	/** 读某模块的数据片（体检面板导出用）。 */
	moduleDataSlice(id: string): unknown {
		return this.settings.modules[id]?.data ?? {};
	}

	/** 写某模块的数据片并落盘；reload 为 true 时卸载再启动一次。 */
	async setModuleData(id: string, data: unknown, reload = false): Promise<boolean> {
		const state = this.settings.modules[id];
		if (!state) return false;
		state.data = data;
		await this.saveSettings();
		if (reload) await this.reloadModule(id);
		return true;
	}

	/**
	 * 导入前的预演：只解析与比对，不写盘。
	 * 比较的是顶层键——模块数据片是一层 JSON 对象，键级差异足够判断影响面。
	 */
	previewModuleData(id: string, text: string): DataPreview {
		const before = this.settings.modules[id]?.data ?? {};
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch (e) {
			return {
				ok: false,
				error: `JSON 解析失败：${(e as Error).message}`,
				addedKeys: [],
				removedKeys: [],
				typeChangedKeys: [],
				oldBytes: MyObsidianPlugin.dataBytesOf(before),
				newBytes: 0,
			};
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return {
				ok: false,
				error: "顶层必须是 JSON 对象",
				addedKeys: [],
				removedKeys: [],
				typeChangedKeys: [],
				oldBytes: MyObsidianPlugin.dataBytesOf(before),
				newBytes: 0,
			};
		}
		const a = (before && typeof before === "object" ? before : {}) as Record<string, unknown>;
		const b = parsed as Record<string, unknown>;
		const addedKeys = Object.keys(b).filter((k) => !(k in a));
		const removedKeys = Object.keys(a).filter((k) => !(k in b));
		const typeChangedKeys = Object.keys(b).filter(
			(k) => k in a && (Array.isArray(a[k]) !== Array.isArray(b[k]) || typeof a[k] !== typeof b[k]),
		);
		return {
			ok: true,
			addedKeys,
			removedKeys,
			typeChangedKeys,
			oldBytes: MyObsidianPlugin.dataBytesOf(before),
			newBytes: MyObsidianPlugin.dataBytesOf(b),
		};
	}

	/**
	 * Drop a view type left behind by a previous plugin instance.
	 *
	 * A BRAT update runs the OLD bundle's onunload before loading the new one.
	 * Old versions only called module.onunload and left their view types in the
	 * app registry, so the first boot of the fixed bundle would still hit
	 * "Attempting to register an existing view type". Only called for types this
	 * host instance has not registered yet, so real duplicates inside one boot
	 * still fail loudly.
	 */
	private dropStaleViewType(type: string): void {
		try {
			const registry = (this.app as unknown as {
				viewRegistry?: {
					viewByType?: Map<string, unknown>;
					getViewCreatorByType?: (t: string) => unknown;
					unregisterView?: (t: string) => void;
				};
			}).viewRegistry;
			if (!registry) return;
			const exists = registry.viewByType?.has?.(type) ?? !!registry.getViewCreatorByType?.(type);
			if (!exists) return;
			console.warn(
				`[my-obsidian] stale view type "${type}" from a previous instance; unregistering before re-register`,
			);
			registry.unregisterView?.(type);
		} catch (e) {
			console.warn(`[my-obsidian] failed to drop stale view type ${type}`, e);
		}
	}

	/**
	 * Fully tear down one module instance.
	 *
	 * Modules are started with `onload()` directly, never `Plugin.load()`, so
	 * their `_loaded` stays false. Obsidian's `Component.unload()` returns early
	 * on `!_loaded`, which means every `registerView`/`addCommand`/`registerEvent`
	 * cleanup stays behind. Reloading the plugin in the same session (BRAT
	 * "update" does disablePlugin + enablePlugin) then re-registers a view type
	 * that is still taken and the module dies with "Attempting to register an
	 * existing view type". Restarting Obsidian only helps because the registry
	 * is new. Drain children and cleanup callbacks ourselves, then run onunload
	 * once and await it.
	 */
	private async unloadModuleInstance(inst: SubPluginLike, label: string): Promise<void> {
		const p = inst as unknown as {
			_loaded?: boolean;
			_children?: Array<{ unload?: () => void }>;
			_events?: Array<() => void>;
			onunload?: () => unknown;
		};
		p._loaded = false;
		const children = p._children;
		if (Array.isArray(children)) {
			while (children.length > 0) {
				try {
					children.pop()?.unload?.();
				} catch (e) {
					console.error(`[my-obsidian] ${label} child unload failed`, e);
				}
			}
		}
		const events = p._events;
		if (Array.isArray(events)) {
			while (events.length > 0) {
				try {
					events.pop()?.();
				} catch (e) {
					console.error(`[my-obsidian] ${label} cleanup callback failed`, e);
				}
			}
		}
		try {
			await p.onunload?.();
		} catch (e) {
			console.error(`[my-obsidian] ${label} onunload failed`, e);
		}
	}

	/**
	 * 真正卸载一个模块再启动它。
	 *
	 * 只给「数据被替换/重置」用：模块自己的注册（视图/命令/事件）在卸载时由
	 * 上面的 unloadModuleInstance 回收，重新 onload 会再注册一遍；视图若还
	 * 开着，会变成没有视图实例的叶（面板里提示用户重开）。
	 */
	async reloadModule(id: string): Promise<void> {
		const d = this.descriptors.find((x) => x.id === id);
		if (!d) return;
		const inst = this.live.get(id);
		if (inst) {
			await this.unloadModuleInstance(inst, id);
			this.live.delete(id);
			this.capturedTabs.delete(id);
			this.moduleBootErrors.delete(id);
		}
		await this.bootModule(d);
	}

	/** 体检面板用：停用一个模块（落盘 + 立即卸载；下次启动不再加载）。 */
	async disableModule(id: string): Promise<boolean> {
		const state = this.settings.modules[id];
		if (!state) return false;
		state.enabled = false;
		await this.saveSettings();
		const inst = this.live.get(id);
		if (inst) {
			await this.unloadModuleInstance(inst, id);
			this.live.delete(id);
			this.capturedTabs.delete(id);
			this.moduleBootErrors.delete(id);
		}
		this.scheduleSettingTabRefresh?.();
		return true;
	}

	/** 关闭 Obsidian 和内核（顶栏菜单项 + 命令面板共用）。 */
	private shutdownStarted = false;

	private closeHostAndKernel(): void {
		if (this.shutdownStarted) return;
		this.shutdownStarted = true;
		void this.shutdownHostAndKernel().catch((error) => {
			console.error("[my-obsidian] shutdown failed", error);
			this.quitHostFallback();
		});
	}

	/**
	 * 退出前确保某个模块已加载：后台启动队列可能还没轮到 vault-log,
	 * 直接 moduleInstance() 会是 undefined,库记录就漏了。这里优先单独启动
	 * 该模块并最多等几秒;安全模式/已停用/启动失败则返回 undefined。
	 */
	private async moduleForShutdown(id: string, timeoutMs = 6000): Promise<SubPluginLike | undefined> {
		return this.ensureModuleInstance(id, timeoutMs);
	}

	/** 把 `.tinelink` 关联到插件目录里的 `tine-link.exe`（HKCU，不需要管理员）。 */
	private ensureTinelinkAssociation(): void {
		if (!Platform.isDesktopApp) return;
		try {
			const req = (window as unknown as { require?: (id: string) => unknown }).require;
			if (typeof req !== "function") return;
			const fs = req("fs") as { existsSync?: (path: string) => boolean };
			const child = req("child_process") as {
				execFile?: (
					file: string,
					args: string[],
					options: { windowsHide: boolean },
					callback: (error: Error | null) => void,
				) => void;
			};
			const execFile = child.execFile;
			if (typeof fs.existsSync !== "function" || typeof execFile !== "function") return;
			const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? "";
			if (!base) return;
			const dir = this.manifest.dir
				? `${base}/${this.manifest.dir}`.replace(/\\/g, "/")
				: `${base.replace(/\\/g, "/")}/.obsidian/plugins/${this.manifest.id}`;
			const exe = `${dir}/tine-link.exe`;
			if (!fs.existsSync(exe)) return;
			const exeWin = exe.replace(/\//g, "\\");
			const icoPath = `${dir}/tinelink.ico`;
			const iconWin = fs.existsSync(icoPath) ? icoPath.replace(/\//g, "\\") : `${exeWin},0`;
			const run = (args: string[]): void => {
				execFile("reg.exe", args, { windowsHide: true }, () => {});
			};
			run(["ADD", "HKCU\\Software\\Classes\\.tinelink", "/ve", "/d", "TineBlockLink", "/f"]);
			run(["ADD", "HKCU\\Software\\Classes\\TineBlockLink", "/ve", "/d", "Tine 文档链接", "/f"]);
			run([
				"ADD",
				"HKCU\\Software\\Classes\\TineBlockLink\\DefaultIcon",
				"/ve",
				"/d",
				`"${iconWin}"`,
				"/f",
			]);
			// 部分 Windows 版本只读扩展名自己的 DefaultIcon，不跟 ProgID；
			// 两处都写，库外旧文件也能拿到橙色链环图标。
			run([
				"ADD",
				"HKCU\\Software\\Classes\\.tinelink\\DefaultIcon",
				"/ve",
				"/d",
				`"${iconWin}"`,
				"/f",
			]);
			run([
				"ADD",
				"HKCU\\Software\\Classes\\TineBlockLink\\shell\\open\\command",
				"/ve",
				"/d",
				`"${exeWin}" "%1"`,
				"/f",
			]);
			// 资源管理器右键「新建」：用插件目录里的空白模板生成 `.tinelink`。
			// 模板只留坐标字段；`editor: tine` 属于目标笔记的页面属性。
			const templateWin = `${dir}/tinelink-template.tinelink`.replace(/\//g, "\\");
			if (fs.existsSync(`${dir}/tinelink-template.tinelink`)) {
				run([
					"ADD",
					"HKCU\\Software\\Classes\\.tinelink\\ShellNew",
					"/v",
					"FileName",
					"/d",
					templateWin,
					"/f",
				]);
				run([
					"ADD",
					"HKCU\\Software\\Classes\\.tinelink\\ShellNew",
					"/v",
					"ItemName",
					"/d",
					"Tine 块链接",
					"/f",
				]);
			}
			// 启动器内用 SHChangeNotify 广播关联变化：已经存在的库外文件
			// （例如 Pictures 里的）也会重新向 shell 要图标，不必重启资源管理器。
			// 等上面的 reg.exe 写完再广播，避免首次安装时读到旧关联。
			window.setTimeout(() => {
				execFile(exe, ["--refresh-icon"], { windowsHide: true }, () => {});
			}, 800);
		} catch {
			/* 关联失败不影响插件本身 */
		}
	}

	/** 宿主级协议处理器：模块可能还在后台启动队列里，先按需把它拉起来。 */
	private async forwardTineBlockLink(params: Record<string, string>): Promise<void> {
		try {
			const inst = await this.ensureModuleInstance("tine-outline-editor", 15000);
			const handler = (inst as { handleBlockLinkProtocol?: (p: Record<string, string>) => Promise<void> })
				?.handleBlockLinkProtocol;
			if (!handler) {
				new Notice("Tine 模块未启用，无法打开块链接文件", 6000);
				return;
			}
			await handler.call(inst, params);
		} catch (error) {
			console.error("[my-obsidian] tine block link failed", error);
			new Notice(`打开块链接文件失败：${String(error)}`, 8000);
		}
	}

	/**
	 * 跨模块定位：把绝对路径交给虚拟文档树展开并高亮。
	 * 虚拟树模块按需启动；没启用/不在任何挂载里返回 false。
	 */
	async locatePathInVirtualTree(abs: string): Promise<boolean> {
		const target = String(abs ?? "").trim();
		if (!target) return false;
		const inst = (await this.ensureModuleInstance("virtual-tree", 8_000)) as
			| (SubPluginLike & { locatePathInVirtualTree?: (path: string) => Promise<boolean> })
			| undefined;
		if (typeof inst?.locatePathInVirtualTree !== "function") return false;
		try {
			return (await inst.locatePathInVirtualTree(target)) === true;
		} catch {
			return false;
		}
	}

	/**
	 * 按需启动并等待一个模块（后台启动队列可能还没轮到它）。
	 * 安全模式/已停用/启动失败返回 undefined。
	 */
	private async ensureModuleInstance(id: string, timeoutMs = 6000): Promise<SubPluginLike | undefined> {
		const live = this.moduleInstance(id);
		if (live) return live;
		const d = this.descriptors.find((x) => x.id === id);
		if (!d || !this.settings.modules[id]?.enabled) return undefined;
		if (this.safeMode && !SAFE_MODE_MODULES.has(id)) return undefined;
		const queued = this.bootRemaining.findIndex((x) => x.id === id);
		if (queued >= 0) this.bootRemaining.splice(queued, 1);
		void this.bootModule(d);
		const until = Date.now() + timeoutMs;
		while (Date.now() < until) {
			const inst = this.moduleInstance(id);
			if (inst) return inst;
			if (this.moduleBootErrors.has(id)) return undefined;
			await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
		}
		return this.moduleInstance(id);
	}

	private async shutdownHostAndKernel(): Promise<void> {
		// 这是正常退出路径,先落 clean 标记;否则下次启动熔断会误判
		// 「上次启动未完成」进安全模式,库记录等模块全被跳过(2026-12-12 实报)。
		this.markCleanExit();
		// 先把库记录落盘再退。菜单最终走 remote.app.quit()/window.close(),
		// 实测不会触发 workspace 'quit',异步打点会在退出时被丢掉
		// (2026-12-12 实报:关闭 Obsidian 和内核后库记录没有打点)。
		const noticeTimer = window.setTimeout(
			() => new Notice("正在记录库变化并退出…"),
			800,
		);
		try {
			const vaultLog = (await this.moduleForShutdown("vault-log")) as
				| { recordBeforeQuit?: () => Promise<void> }
				| undefined;
			try {
				await vaultLog?.recordBeforeQuit?.();
			} catch (error) {
				console.warn("[my-obsidian] failed to record vault log before quit", error);
			}
		} finally {
			window.clearTimeout(noticeTimer);
		}
		// 再停 Tine 的常驻内核：宿主 quit 时插件 onunload 不保证执行，
		// 只退窗口会留下内核进程和托盘图标。
		const tine = this.moduleInstance("tine-outline-editor") as
			| { stopKernelNow?: () => void }
			| undefined;
		try {
			tine?.stopKernelNow?.();
		} catch (error) {
			console.error("[my-obsidian] failed to stop the tine kernel", error);
		}
		const md = this.moduleInstance("md-editor") as
			| (SubPluginLike & { closeHostAndKernel?: () => Promise<void> })
			| undefined;
		if (md?.closeHostAndKernel) await md.closeHostAndKernel();
		else this.quitHostFallback();
	}

	/** md-editor 未启用时的退出兜底：只退宿主（内核本就不在或不受管）。 */
	private quitHostFallback(): void {
		try {
			const electron = (window as unknown as {
				require?: (m: string) => { remote?: { app?: { quit?: () => void } } };
			}).require?.('electron');
			if (typeof electron?.remote?.app?.quit === 'function') {
				electron.remote.app.quit();
				return;
			}
		} catch {
			/* 无 electron/remote → 关窗 */
		}
		try {
			window.close();
		} catch {
			/* 保持运行 */
		}
	}

	onunload(): void {
		stopRibbonIconWatch();
		// 退出/重载前把当前 Ribbon 顺序写进本地存档，下次启动据此恢复。
		try {
			captureRibbonOrder(this.app);
		} catch {
			/* ignore */
		}
		// 状态栏先摘掉，避免卸载过程中 3 秒定时器继续写 DOM。
		this.runtimeStatusBarEl?.remove();
		this.runtimeStatusBarEl = null;
		// 正常退出/重载：给启动标记补 clean。崩溃/强杀不会走到这里，下次启动
		// 的 boot-attempt 仍是无 clean 的脏标记，initBootGuard 据此熔断。
		this.markCleanExit();
		// 后台启动队列必须立刻失效：正在 onload 的模块无法中断，但之后不能再
		// 把新实例挂进 live（startModule 会在 onload 返回后检查此标记）。
		this.unloading = true;
		this.bootGeneration++;
		this.bootRemaining = [];
		if (this.deferredRepairTimer !== 0) {
			window.clearTimeout(this.deferredRepairTimer);
			this.deferredRepairTimer = 0;
		}
		// dataview 收编（2026-11-23）：摘原型垫片与 plugins 表别名。
		if (this.live.has("dataview")) {
			uninstallDataviewIndexBridge();
			const pluginsMap = (this.app as App).plugins?.plugins as Record<string, unknown> | undefined;
			if (pluginsMap && "dataview" in pluginsMap) delete pluginsMap["dataview"];
		}
		if (this.live.has("templater")) {
			const pluginsMap = (this.app as App).plugins?.plugins as Record<string, unknown> | undefined;
			// 只在键仍指向本模块实例时摘除；独立版 templater-obsidian 的实例不能误删。
			if (pluginsMap && pluginsMap["templater-obsidian"] === this.live.get("templater")) {
				delete pluginsMap["templater-obsidian"];
			}
		}
		// Excalidraw 2.29.4：只在兼容别名仍指向本模块实例时摘除，独立版实例不误删。
		if (this.live.has("excalidraw")) {
			const pluginsMap = (this.app as App).plugins?.plugins as Record<string, unknown> | undefined;
			if (pluginsMap && pluginsMap["obsidian-excalidraw-plugin"] === this.live.get("excalidraw")) {
				delete pluginsMap["obsidian-excalidraw-plugin"];
			}
		}
		// 通用兼容别名：只摘仍指向本模块实例的键，独立版实例不误删。
		{
			const pluginsMap = (this.app as App).plugins?.plugins as
				| Record<string, unknown>
				| undefined;
			if (pluginsMap) {
				for (const d of this.descriptors) {
					const inst = this.live.get(d.id);
					if (!inst) continue;
					for (const alias of d.compatIds ?? []) {
						if (pluginsMap[alias] === inst) delete pluginsMap[alias];
					}
				}
			}
		}
		for (const [id, inst] of this.live) {
			// 同步部分（children/_events/onunload 的前半段）必须在 enablePlugin
			// 之前跑完：BRAT 更新就是 disable → enable，视图类型晚一步释放就会
			// 撞 "Attempting to register an existing view type"。
			void this.unloadModuleInstance(inst, id);
		}
		this.live.clear();
	}

	// ------------------------------------------------------------------

	async loadSettings(): Promise<void> {
		let raw: Partial<MyObsidianSettings> | null = null;
		try {
			raw = (await this.loadData()) as Partial<MyObsidianSettings> | null;
			// Obsidian 的 loadData 在部分版本会把 JSON 解析失败吞成 null。文件明明
			// 存在且非空却读成空设置，绝不能当新库继续跑——否则下一次保存会用默认
			// 设置覆盖掉用户全部模块数据。
			if ((!raw || typeof raw !== "object" || !raw.modules) && this.settingsFileLooksNonEmpty()) {
				throw new Error("data.json 存在但解析结果为空");
			}
		} catch (e) {
			const recovered = await this.recoverSettingsFromBackup(e);
			if (!recovered) throw e;
			raw = recovered;
		}
		await this.maybeDailySettingsSnapshot(raw);
		// 一次性键名迁移(2026-11-03 模块更名):旧键 doc-tree 数据片改键 virtual-tree。
		// 这里必须保留字面的旧键——老 data.json 里可能还有它,改名不等于删兼容。
		// 老键只要存在且新键空就整个搬过去;两键都在时以新键为准(不覆盖)。
		const rawModules = raw?.modules as Record<string, unknown> | undefined;
		if (rawModules && rawModules["doc-tree"] && !rawModules["virtual-tree"]) {
			rawModules["virtual-tree"] = rawModules["doc-tree"];
			delete rawModules["doc-tree"];
		}
		// 一次性键名迁移(2026-11-07 模块更名):logseq 数据片改键 md-editor。
		// 同款规则:老键存在且新键空才搬,两键都在以新键为准。
		if (rawModules && rawModules["logseq"] && !rawModules["md-editor"]) {
			rawModules["md-editor"] = rawModules["logseq"];
			delete rawModules["logseq"];
		}
		// 一次性键名迁移(2026-11-23 模块更名):plugin-market 数据片改键
		// plugin-community(社区页增强抽成「Plugin Community」模块)。同款规则。
		if (rawModules && rawModules["plugin-market"] && !rawModules["plugin-community"]) {
			rawModules["plugin-community"] = rawModules["plugin-market"];
			delete rawModules["plugin-market"];
		}
		// 一次性合并迁移(2026-11-21 momentum 并入 life):旧 momentum 独立数据片
		// 整体嵌进 life.data.momentum 子键——settings.modules 重建只认 descriptors,
		// momentum 键删除后不迁移即被整片丢弃(习惯/Drive/worklife 数据全没)。
		// life 片里已有 momentum 子键则以新为准(只跑一次);momentum 的 enabled
		// 开关废弃(随 life 启停)。
		if (rawModules && rawModules["momentum"]) {
			const lifeState = (rawModules["life"] ?? {}) as Record<string, unknown>;
			const lifeData = (lifeState.data && typeof lifeState.data === "object"
				? lifeState.data
				: {}) as Record<string, unknown>;
			if (!lifeData.momentum) {
				const momState = rawModules["momentum"] as { data?: unknown } | undefined;
				lifeData.momentum =
					momState && typeof momState === "object" && "data" in momState
						? (momState.data ?? {})
						: (momState ?? {});
			}
			lifeState.data = lifeData;
			rawModules["life"] = lifeState;
			delete rawModules["momentum"];
		}
		// 一次性拆分迁移(2026-12-04 库记录从 life 拆成 vault-log 模块):记录序列
		// 与那组设置原本在 life.data 里(vaultLogRecords / vaultLog / vaultLogLast*),
		// 现在归 vault-log 自己的数据片。life 的 sanitize 已经不再认这些键,不搬
		// 就等于整段丢掉——所以搬完必须从 life 片里删掉(否则 life 下次 flush 又
		// 原样写回,vault-log 里会一直是一份旧副本)。vault-log 片里已有 records
		// 则以新为准(只跑一次)。
		if (rawModules && rawModules["life"]) {
			const lifeState = rawModules["life"] as { data?: Record<string, unknown> };
			const lifeData = lifeState?.data;
			if (lifeData && typeof lifeData === "object" && "vaultLogRecords" in lifeData) {
				const vlState = (rawModules["vault-log"] ?? {}) as { data?: Record<string, unknown> };
				const vlData = (vlState.data && typeof vlState.data === "object"
					? vlState.data
					: {}) as Record<string, unknown>;
				if (!Array.isArray(vlData.records)) {
					vlData.records = Array.isArray(lifeData.vaultLogRecords) ? lifeData.vaultLogRecords : [];
					vlData.settings = lifeData.vaultLog ?? {};
					vlData.lastDailyDate = lifeData.vaultLogLastDailyDate ?? "";
					vlData.lastMidnightDate = lifeData.vaultLogLastMidnightDate ?? "";
					vlData.lastPeriodAt = lifeData.vaultLogLastPeriodAt ?? 0;
					vlData.lastRemindDate = lifeData.vaultLogLastRemindDate ?? "";
					vlState.data = vlData;
					rawModules["vault-log"] = vlState;
				}
				for (const k of [
					"vaultLogRecords",
					"vaultLog",
					"vaultLogLastDailyDate",
					"vaultLogLastMidnightDate",
					"vaultLogLastPeriodAt",
					"vaultLogLastRemindDate",
				]) {
					delete lifeData[k];
				}
			}
		}
		// 数据片治理（2026-12-04）：settings.modules 只按 descriptors 重建，旧模块
		// 改名/删除后留在 data.json 里的整片数据会在下一次 saveSettings 静默消失。
		// 重建前先抓出来，并落到 _trash/plugin-data/（巡检/冲突归档同一层），
		// 体检面板还能导出/确认清理。
		this.orphanData = {};
		if (rawModules) {
			const known = new Set(this.descriptors.map((d) => d.id));
			for (const [id, state] of Object.entries(rawModules)) {
				if (known.has(id)) continue;
				const data =
					state && typeof state === "object" && "data" in (state as object)
						? (state as { data?: unknown }).data
						: state;
				if (!data || typeof data !== "object") continue;
				if (Object.keys(data as object).length === 0) continue;
				this.orphanData[id] = data;
			}
		}
		if (Object.keys(this.orphanData).length > 0) {
			this.orphanArchiveOk = await this.archiveOrphanData();
		} else {
			this.orphanArchiveOk = true;
		}
		// 顶层键(codeFileExtensions/suppressTitlebarMenu 等)必须从 raw 恢复——
		// 曾经只重建 modules,顶层键重启即丢:开关/扩展名清单改完重启就回默认
		// (2026-11-21 用户报「开关关了」实测 data.json 里连键都没有,即被此吞)。
		// modules 单独重建,raw.modules 的其余形状不盲合。
		this.settings = Object.assign({}, DEFAULT_SETTINGS, raw ?? {}, { modules: {} });
		this.applyExternalStorageRoot();
		for (const d of this.descriptors) {
			this.settings.modules[d.id] = Object.assign(
				defaultModuleState(d.desktopOnly),
				raw?.modules?.[d.id],
			);
		}
		// 归档失败时把孤儿数据片原样塞回 modules：它们没有 descriptor，不会被
		// 启动，但后续任何一次 saveSettings 都不会把数据写丢；下次启动重试归档。
		if (!this.orphanArchiveOk) {
			for (const [id, data] of Object.entries(this.orphanData)) {
				this.settings.modules[id] = Object.assign(defaultModuleState(false), { data });
			}
		}
		await this.migrateVirtualTreeSettings();
		await this.migrateMenuFollowMouseScroll(raw);
		await this.migrateStandaloneSettings();
		// 孤儿已经落到 _trash；这次落盘把 data.json 里的死数据片清掉，避免每次
		// 启动重复归档。归档失败时保留，等下次重试。
		if (this.orphanArchiveOk && Object.keys(this.orphanData).length > 0) await this.saveSettings();
		this.applyExternalStorageRoot();
	}

	// ------------------------------------------------------------ 设置快照 / 孤儿数据

	private settingsBackupDir(): string {
		const dir = this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
		return `${dir}/backups`;
	}

	private static stamp(): string {
		return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
	}

	private async ensureFolder(dir: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const parts = dir.split("/").filter(Boolean);
		let cur = "";
		for (const part of parts) {
			cur = cur ? `${cur}/${part}` : part;
			if (!(await adapter.exists(cur))) {
				try {
					await adapter.mkdir(cur);
				} catch {
					/* 并发/已存在 */
				}
			}
		}
	}

	/**
	 * 没有 descriptor 的旧数据片先落盘再清理。路径与巡检/合并归档同层：
	 * `_trash/plugin-data/<stamp>/<id>.json`，回收站管理器能一起列出。
	 */
	private async archiveOrphanData(): Promise<boolean> {
		const ids = Object.keys(this.orphanData);
		if (!ids.length) return true;
		const dir = `_trash/plugin-data/${MyObsidianPlugin.stamp()}`;
		let ok = true;
		try {
			await this.ensureFolder(dir);
			for (const id of ids) {
				const safe = id.replace(/[^\w.-]+/g, "_");
				try {
					await this.app.vault.adapter.write(
						`${dir}/${safe}.json`,
						JSON.stringify(this.orphanData[id], null, 2),
					);
				} catch (e) {
					ok = false;
					console.warn(`[my-obsidian] 归档孤儿数据片失败：${id}`, e);
				}
			}
		} catch (e) {
			ok = false;
			console.warn("[my-obsidian] 归档孤儿数据片失败", e);
		}
		return ok;
	}

	/** 每日一次自动快照；手动快照也可以从体检面板触发。 */
	private async maybeDailySettingsSnapshot(raw: unknown): Promise<void> {
		if (!raw || typeof raw !== "object") return;
		try {
			const list = await this.listSettingsSnapshots();
			if (list.length && Date.now() - list[0].mtime < 24 * 60 * 60 * 1000) return;
			await this.createSettingsSnapshot("boot");
		} catch (e) {
			console.warn("[my-obsidian] 自动设置快照失败", e);
		}
	}

	async createSettingsSnapshot(reason = "manual"): Promise<string | null> {
		try {
			const raw = await this.loadData();
			if (!raw || typeof raw !== "object") return null;
			const dir = this.settingsBackupDir();
			await this.ensureFolder(dir);
			const name = `data-${MyObsidianPlugin.stamp()}-${reason.replace(/[^\w-]+/g, "_")}.json`;
			await this.app.vault.adapter.write(`${dir}/${name}`, JSON.stringify(raw, null, 2));
			await this.pruneSettingsSnapshots(10);
			return name;
		} catch (e) {
			console.warn("[my-obsidian] 创建设置快照失败", e);
			return null;
		}
	}

	async listSettingsSnapshots(): Promise<SettingsSnapshotInfo[]> {
		const dir = this.settingsBackupDir();
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(dir))) return [];
		let files: string[] = [];
		try {
			files = (await adapter.list(dir)).files ?? [];
		} catch {
			return [];
		}
		const out: SettingsSnapshotInfo[] = [];
		for (const path of files) {
			const name = path.split("/").pop() ?? path;
			if (!name.endsWith(".json")) continue;
			try {
				const st = await adapter.stat(path);
				out.push({ name, bytes: st?.size ?? 0, mtime: st?.mtime ?? 0 });
			} catch {
				/* ignore */
			}
		}
		return out.sort((a, b) => b.mtime - a.mtime);
	}

	private async pruneSettingsSnapshots(keep: number): Promise<void> {
		const list = await this.listSettingsSnapshots();
		for (const old of list.slice(Math.max(1, keep))) {
			await this.app.vault.adapter.remove(`${this.settingsBackupDir()}/${old.name}`).catch(() => {});
		}
	}

	/**
	 * 恢复快照：先校验 JSON，再交给 saveData 覆盖 data.json；调用方负责 reload。
	 * 只接受 backups 目录里的单层文件名，防路径穿越。
	 */
	async restoreSettingsSnapshot(name: string): Promise<boolean> {
		if (!name || name.includes("/") || name.includes("\\") || !name.endsWith(".json")) return false;
		const path = `${this.settingsBackupDir()}/${name}`;
		try {
			const text = await this.app.vault.adapter.read(path);
			const parsed = JSON.parse(text) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
			// 覆盖前先留一份当前状态，恢复错了还有退路。
			await this.createSettingsSnapshot("before-restore").catch(() => {});
			await this.saveData(parsed);
			return true;
		} catch (e) {
			console.warn("[my-obsidian] 恢复设置快照失败", e);
			return false;
		}
	}

	/**
	 * 安全模式横幅的「回滚上次更新」入口。真正的备份/恢复在 maintenance 模块；
	 * 宿主只做转发，避免安全模式里还需要用户自己找面板。
	 */
	async rollbackLatestMaintenanceBackup(): Promise<string | null> {
		const inst = this.live.get("maintenance") as
			| {
					rollbackBeforeUpdate?: () => Promise<{ name?: string } | null>;
					rollbackLatest?: () => Promise<{ name?: string } | null>;
			  }
			| undefined;
		if (!inst) return null;
		const snap = inst.rollbackBeforeUpdate
			? await inst.rollbackBeforeUpdate()
			: await inst.rollbackLatest?.();
		return snap?.name ?? null;
	}

	/**
	 * 一次性设置迁移：收编前作为独立插件装在库里的模块（descriptor 的
	 * migrateFrom），在其数据片为空且旧 data.json 仍存在时导入一次——合并
	 * 版首次启动即继承原独立版的设置。导入后随 saveSettings 落盘，此后以
	 * 数据片为准（删掉旧插件的 data.json 即可跳过迁移）。
	 */
	private async migrateStandaloneSettings(): Promise<void> {
		let touched = false;
		for (const d of this.descriptors) {
			const standalone = d.migrateFrom;
			if (!standalone) continue;
			const state = this.settings.modules[d.id];
			if (
				!state ||
				(state.data &&
					typeof state.data === "object" &&
					Object.keys(state.data as object).length > 0)
			) {
				continue;
			}
			try {
				const path = `${this.app.vault.configDir}/plugins/${standalone}/data.json`;
				if (!(await this.app.vault.adapter.exists(path))) continue;
				const parsed = JSON.parse(await this.app.vault.adapter.read(path)) as unknown;
				if (parsed && typeof parsed === "object") {
					state.data = parsed;
					touched = true;
					console.debug(`[my-obsidian] ${d.id}: migrated settings from ${standalone}`);
				}
			} catch (e) {
				console.warn(`[my-obsidian] ${d.id}: settings migration from ${standalone} failed`, e);
			}
		}
		if (touched) await this.saveSettings();
	}

	/**
	 * 一次性 guarded 迁移(2026-10-27 模块拆分):virtual-tree 拆出时,挂载/查看器/
	 * 打开方式这批设置键从 logseq 的 data 片迁到 virtual-tree 的 data 片。
	 *
	 * guarded 的含义:virtual-tree 片里已经有同名键(拆分后保存过)就**不覆盖**——
	 * 以拆分后的新值为准;logseq 片里的旧键无论如何都删掉(本模块的读方已
	 * 随拆分搬走,留着只是死重)。迁完立刻落盘,保证只跑一次。
	 */
	private async migrateVirtualTreeSettings(): Promise<void> {
		const MOUNT_KEYS = [
			"mountFilterEnabled",
			"mountLinkEnabled",
			"mountShowLoadedCount",
			"mountDragMode",
			"mountTreeOrder",
			"mountPickDir",
			"mountNewNotePath",
			"externalMounts",
			"externalSplitView",
			"externalMarkdownEditor",
			"officeViewerEnabled",
			"imageViewerTakeOver",
			"videoPlayerTakeOver",
			"openWithApps",
		];
		// 数据片键 2026-11-07 随模块改名 logseq → md-editor;老键兜底读
		// （loadSettings 的搬键迁移若因时序未落盘,这里仍能拿到旧片）。
		const lgData = (this.settings.modules["md-editor"] ?? this.settings.modules["logseq"])
			?.data as Record<string, unknown> | undefined;
		const dtState = this.settings.modules["virtual-tree"];
		if (!lgData || !dtState) return;
		const target = (dtState.data ?? {}) as Record<string, unknown>;
		let touched = false;
		for (const k of MOUNT_KEYS) {
			if (lgData[k] === undefined) continue;
			if (target[k] === undefined) {
				target[k] = lgData[k];
				touched = true;
			}
			delete lgData[k];
		}
		if (!touched) return;
		dtState.data = target;
		await this.saveSettings();
	}

	/**
	 * 把宿主级「库外存储根目录」同步到共享路径解析器。模块都通过
	 * vaultRuntimeRoot() 派生默认路径；宿主设置在模块 onload 之前已应用，
	 * 修改设置后重启 Obsidian 即可让所有模块按新根目录落盘。
	 */
	applyExternalStorageRoot(): void {
		setExternalStorageRoot(this.settings.externalStorageRoot);
	}

	async saveSettings(): Promise<void> {
		// 1.9MB 的 data.json 直接覆盖写，进程在中途退出就会留下半截 JSON，
		// 下次启动 Obsidian 连插件都加载不了（2026-12-13 实测）。先写临时文件、
		// fsync，再 rename 覆盖；rename 是原子的，旧文件要么完整保留，要么被
		// 完整新文件替换。Node 不可用（移动端）时才退回 Obsidian 的 saveData。
		const json = JSON.stringify(this.settings, null, 2);
		if (this.writeSettingsAtomically(json)) return;
		await this.saveData(this.settings);
	}

	/** 桌面端插件目录；拿不到 basePath（移动端）时返回 null。 */
	private settingsDir(): string | null {
		try {
			const base = (this.app.vault.adapter as unknown as { getBasePath?: () => string }).getBasePath?.();
			if (!base) return null;
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const path = require("node:path") as typeof import("node:path");
			return path.join(base, this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`);
		} catch {
			return null;
		}
	}

	/** 原子写 data.json；返回 false 表示 Node/重命名不可用，调用方自行回退。 */
	private writeSettingsAtomically(json: string): boolean {
		const dir = this.settingsDir();
		if (!dir) return false;
		let tmp = "";
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const fs = require("node:fs") as typeof import("node:fs");
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const path = require("node:path") as typeof import("node:path");
			fs.mkdirSync(dir, { recursive: true });
			const target = path.join(dir, "data.json");
			tmp = path.join(dir, `data.json.tmp-${process.pid}-${Date.now()}`);
			const fd = fs.openSync(tmp, "w");
			try {
				fs.writeFileSync(fd, json, "utf8");
				fs.fsyncSync(fd);
			} finally {
				fs.closeSync(fd);
			}
			fs.renameSync(tmp, target);
			return true;
		} catch (e) {
			console.error("[my-obsidian] atomic settings write failed", e);
			try {
				if (tmp) {
					// eslint-disable-next-line @typescript-eslint/no-require-imports
					const fs = require("node:fs") as typeof import("node:fs");
					fs.unlinkSync(tmp);
				}
			} catch {
				/* 临时文件可能已经被 rename */
			}
			return false;
		}
	}

	/** data.json 存在且明显有内容（用于识别「解析失败被吞成 null」）。 */
	private settingsFileLooksNonEmpty(): boolean {
		const dir = this.settingsDir();
		if (!dir) return false;
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const fs = require("node:fs") as typeof import("node:fs");
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const path = require("node:path") as typeof import("node:path");
			const target = path.join(dir, "data.json");
			return fs.existsSync(target) && fs.statSync(target).size > 4096;
		} catch {
			return false;
		}
	}

	/**
	 * data.json 损坏时的最后一道自救：从最近的可解析备份恢复，并把坏文件
	 * 改名留档。备份候选包括每次启动快照、before-* 迁移快照和 .bak。
	 * 必须在 loadData() 抛错/返回空时调用，不能让插件带着默认设置启动——
	 * 否则第一次 saveSettings 就把用户 90 多个模块的数据全部覆盖。
	 */
	private async recoverSettingsFromBackup(cause: unknown): Promise<Partial<MyObsidianSettings> | null> {
		const dir = this.settingsDir();
		if (!dir) return null;
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const fs = require("node:fs") as typeof import("node:fs");
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const path = require("node:path") as typeof import("node:path");
			const candidates: Array<{ file: string; name: string; at: number; size: number }> = [];
			const addDir = (sub: string): void => {
				const folder = path.join(dir, sub);
				if (!fs.existsSync(folder)) return;
				for (const name of fs.readdirSync(folder)) {
					if (!name.endsWith(".json")) continue;
					if (name === "data.json" || name.startsWith("data.json.tmp-")) continue;
					if (name.startsWith("data.corrupt-")) continue;
					if (!/^data[.\-]/.test(name)) continue;
					const file = path.join(folder, name);
					try {
						const st = fs.statSync(file);
						if (st.size < 4096) continue;
						candidates.push({ file, name: sub ? `${sub}/${name}` : name, at: st.mtimeMs, size: st.size });
					} catch {
						/* 跳过不可读候选 */
					}
				}
			};
			addDir("backups");
			addDir("");
			candidates.sort((a, b) => b.at - a.at);
			for (const candidate of candidates.slice(0, 24)) {
				let parsed: Partial<MyObsidianSettings> | null = null;
				try {
					parsed = JSON.parse(fs.readFileSync(candidate.file, "utf8")) as Partial<MyObsidianSettings>;
				} catch {
					continue;
				}
				const modules = parsed?.modules;
				if (!modules || typeof modules !== "object" || Object.keys(modules).length < 5) continue;
				const target = path.join(dir, "data.json");
				try {
					if (fs.existsSync(target) && fs.statSync(target).size > 0) {
						const stamp = new Date().toISOString().replace(/[:.]/g, "-");
						let corrupt = path.join(dir, `data.corrupt-${stamp}.json`);
						let n = 1;
						while (fs.existsSync(corrupt)) corrupt = path.join(dir, `data.corrupt-${stamp}-${n++}.json`);
						fs.renameSync(target, corrupt);
						console.error(`[my-obsidian] corrupt data.json archived to ${corrupt}`);
					}
					fs.writeFileSync(target, JSON.stringify(parsed, null, 2), "utf8");
				} catch (e) {
					console.error("[my-obsidian] failed to install recovered settings", e);
					return null;
				}
				console.error(
					`[my-obsidian] data.json unreadable (${String(cause)}); recovered from ${candidate.name} ` +
						`(${Math.round(candidate.size / 1024)}KB)`,
				);
				new Notice(`设置文件损坏，已从 ${candidate.name} 自动恢复。`, 12000);
				return parsed;
			}
		} catch (e) {
			console.error("[my-obsidian] settings recovery failed", e);
		}
		return null;
	}

	/**
	 * 一次性迁移（2026-12-03）：Virtual Tree 子设置 `menuFollowMouseScroll`
	 * 提升为宿主级 `settings.menuFollowMouseScroll`。老库里的 true 不能因为
	 * 设置搬家而回落到默认 false；宿主已有同名字段时以宿主为准，只清掉旧键。
	 */
	private async migrateMenuFollowMouseScroll(
		raw: Partial<MyObsidianSettings> | null,
	): Promise<void> {
		const hadHostValue =
			raw !== null && Object.prototype.hasOwnProperty.call(raw, "menuFollowMouseScroll");
		const legacyData = (raw?.modules?.["virtual-tree"] as ModuleState | undefined)?.data;
		if (!legacyData || typeof legacyData !== "object") return;
		const bag = legacyData as Record<string, unknown>;
		if (!Object.prototype.hasOwnProperty.call(bag, "menuFollowMouseScroll")) return;
		if (!hadHostValue) {
			this.settings.menuFollowMouseScroll = bag.menuFollowMouseScroll === true;
		}
		delete bag.menuFollowMouseScroll;
		await this.saveSettings();
	}

	/** 汇总所有 descriptor 声明的内层 tab id（垫片判定用） */
	private collectInternalTabIds(): Set<string> {
		const ids = new Set<string>();
		for (const d of this.descriptors) {
			for (const id of d.internalTabIds ?? []) ids.add(id);
		}
		return ids;
	}

	/**
	 * 判定 candidate 是否属于本插件的模块实例树（模块实例本身，或其
	 * Component 树内的内层子插件实例——如 momentum 的 WorkLife）。
	 * 用于垫片拦截内层实例的设置 tab。
	 */
	private isInternalPluginInstance(candidate: unknown): boolean {
		if (!candidate || typeof candidate !== "object") return false;
		for (const inst of this.live.values()) {
			if (inst === candidate) return true;
			if (this.inInstanceTree(inst, candidate, 0)) return true;
		}
		return false;
	}

	private inInstanceTree(
		root: unknown,
		target: unknown,
		depth: number
	): boolean {
		if (depth > 6) return false;
		const children = (root as { _children?: unknown[] })._children;
		if (!Array.isArray(children)) return false;
		for (const child of children) {
			if (child === target) return true;
			if (this.inInstanceTree(child, target, depth + 1)) return true;
		}
		return false;
	}

	/**
	 * Boot order with `bootAfter` dependencies applied. Settings keep using
	 * `descriptors` directly, so a patch-order tweak never reshuffles the
	 * settings list.
	 */
	private getBootDescriptors(): ModuleDescriptor[] {
		const order = [...this.descriptors];
		// bootBefore 先应用：把「应拥有扩展名」的模块提到预览模块之前，
		// 运行时 registerExtensions 才是它先占。设置列表仍按 descriptors 原序。
		for (const d of this.descriptors) {
			if (!d.bootBefore) continue;
			const index = order.indexOf(d);
			const target = order.findIndex((x) => x.id === d.bootBefore);
			if (index === -1 || target === -1 || index < target) continue;
			order.splice(index, 1);
			const newTarget = order.findIndex((x) => x.id === d.bootBefore);
			order.splice(newTarget, 0, d);
		}
		for (const d of this.descriptors) {
			if (!d.bootAfter) continue;
			const index = order.indexOf(d);
			if (index === -1) continue;
			const target = order.findIndex((x) => x.id === d.bootAfter);
			if (target === -1 || index > target) continue;
			order.splice(index, 1);
			const newTarget = order.findIndex((x) => x.id === d.bootAfter);
			order.splice(newTarget + 1, 0, d);
		}
		return order;
	}

	/** Boot a module if its switch is on. A failing module must not take the
	 *  others down with it — one broken feature should not brick the plugin. */
	private async bootModule(d: ModuleDescriptor): Promise<void> {
		const bootlog = ((window as unknown as { __bootlog?: string[] }).__bootlog ??= []);
		const state = this.settings.modules[d.id];
		if (!state?.enabled) {
			console.debug(`[my-obsidian] ${d.id}: disabled, skip`);
			bootlog.push(`${d.id}: disabled`);
			return;
		}
		if (this.safeMode && !SAFE_MODE_MODULES.has(d.id)) {
			this.safeModeSkipped.add(d.id);
			console.info(`[my-obsidian] ${d.id}: safe mode, skip`);
			bootlog.push(`${d.id}: safe-mode skip`);
			return;
		}
		// 独立版让位（2026-12-02 templater 并入）：合并版与独立版同时 onload
		// 会重复注册命令/文件监听（模板执行两次），但自动停用用户插件是破坏性
		// 操作。这里只检查库的 community-plugins.json，若独立版仍启用就跳过本
		// 模块，等用户停用它并重启后由合并版接管。dataview 等未声明此字段的
		// 模块行为不变。
		if (
			d.skipWhenPluginEnabled &&
			this.isPluginEnabledInVault(d.skipWhenPluginEnabled)
		) {
			console.info(
				`[my-obsidian] ${d.id}: standalone "${d.skipWhenPluginEnabled}" is enabled, skip merged module`,
			);
			bootlog.push(`${d.id}: skipped (standalone ${d.skipWhenPluginEnabled} enabled)`);
			return;
		}
		// 移动端整包：桌面专用模块（Electron/Node/pty 等）即使从桌面同步来
		// 的 settings 里是开的也一律跳过；桌面端 Platform.isMobileApp 恒 false，
		// 行为完全不变。
		if (d.desktopOnly && Platform.isMobileApp) {
			console.debug(`[my-obsidian] ${d.id}: desktop-only, skip on mobile`);
			bootlog.push(`${d.id}: desktop-only on mobile`);
			return;
		}
		if (this.live.has(d.id) || this.booting.has(d.id)) return;
		this.booting.add(d.id);
		try {
			console.debug(`[my-obsidian] booting ${d.id}...`);
			bootlog.push(`${d.id}: booting`);
			const inst = await this.startModule(d, state);
			if (!inst) {
				bootlog.push(`${d.id}: aborted (host unloaded)`);
				return;
			}
			console.debug(`[my-obsidian] booted ${d.id}`);
			bootlog.push(`${d.id}: booted`);
		} catch (e) {
			console.error(`[my-obsidian] ${d.id} failed to load`, e);
			this.moduleBootErrors.set(d.id, String((e as Error)?.message ?? e));
			new Notice(`「${d.name}」载入失败，其余功能不受影响（详情见控制台）`);
		} finally {
			this.booting.delete(d.id);
		}
	}

	/**
	 * Whether a third-party plugin id is listed in `<configDir>/community-plugins.json`.
	 *
	 * 优先读配置文件而不是 `app.plugins.enabledPlugins`：后者在 Obsidian 不同
	 * 版本/加载阶段形状不一致，且独立版可能尚未实例化；配置文件才是「用户
	 * 勾选了它」的持久事实。移动端没有 Node fs，退回插件表探测。
	 */
	private isPluginEnabledInVault(id: string): boolean {
		try {
			if (Platform.isDesktopApp) {
				const fs = require("node:fs") as typeof import("node:fs");
				const path = require("node:path") as typeof import("node:path");
				const adapter = this.app.vault.adapter as unknown as {
					getBasePath?: () => string;
				};
				const base = adapter.getBasePath?.();
				if (base) {
					const configPath = path.join(
						base,
						this.app.vault.configDir,
						"community-plugins.json",
					);
					const raw = fs.readFileSync(configPath, "utf8");
					const list = JSON.parse(raw) as unknown;
					if (Array.isArray(list)) return list.includes(id);
				}
			}
			const plugins = (this.app as unknown as {
				plugins?: {
					enabledPlugins?: unknown;
					plugins?: Record<string, unknown>;
				};
			}).plugins;
			if (plugins?.enabledPlugins instanceof Set) {
				return plugins.enabledPlugins.has(id);
			}
			if (Array.isArray(plugins?.enabledPlugins)) {
				return plugins.enabledPlugins.includes(id);
			}
			return !!plugins?.plugins?.[id];
		} catch (e) {
			console.warn(`[my-obsidian] 检查独立插件 ${id} 启用状态失败`, e);
			return false;
		}
	}

	/** Turn a module on at runtime (the settings toggle). */
	async enableModule(id: string): Promise<void> {
		const d = this.descriptors.find((x) => x.id === id);
		const state = this.settings.modules[id];
		if (!d || !state) return;
		await this.bootModule(d);
	}

	/**
	 * Instantiate a sub-plugin and run its onload with its own data slice.
	 *
	 * Two small lies make four plugins behave as one:
	 *
	 *  - `loadData`/`saveData` are shadowed on the instance, so the module sees
	 *    only its own slice of the one data.json (shadowing the instance, not
	 *    the prototype, keeps the swap scoped to this module).
	 *  - the manifest is a SHALLOW COPY with `name` replaced. `id` and `dir`
	 *    must stay the host's (单一插件 id 策略：d.manifest 只允许覆盖
	 *    `version` 这类语义字段，`id` 覆盖已随别名机制一并移除): logseq builds
	 *    its extension-store path from `manifest.id` and writes sidecar files
	 *    under `manifest.dir`, so changing either would point outside the real
	 *    plugin folder.
	 *  - 模块自己的 addSettingTab 被截获进 capturedTabs：单 id 下模块设置页
	 *    若照常全局注册会全部撞成宿主一个键，改由宿主设置页内嵌渲染。
	 */
	/** 逐模块 onload 耗时（启动性能观测，2026-11-06）。 */
	readonly moduleInitMs: Record<string, number> = {};

	private async startModule(d: ModuleDescriptor, state: ModuleState): Promise<SubPluginLike | null> {
		const manifest = { ...this.manifest, ...d.manifest, name: d.name } as PluginManifest;
		const inst = new d.cls(this.app as App, manifest);
		const host = this;
		// 记录模块注册的视图类型：启动后要用它判断哪些延迟叶可以修（见
		// repairDeferredLeaves）。只旁观，不改变 registerView 的语义。
		const registerViewOfModule = (
			inst as unknown as { registerView?: (type: string, creator: unknown) => void }
		).registerView;
		if (typeof registerViewOfModule === "function") {
			(inst as unknown as { registerView: (type: string, creator: unknown) => void }).registerView = (
				type: string,
				creator: unknown,
			) => {
				const firstInThisBoot = !host.moduleViewTypes.has(type);
				host.moduleViewTypes.add(type);
				const byModule = host.moduleViewTypesById.get(d.id) ?? [];
				if (!byModule.includes(type)) byModule.push(type);
				host.moduleViewTypesById.set(d.id, byModule);
				// 旧版 bundle 卸载时不会回收视图类型；升级后的第一次启动由这里
				// 清掉遗留项，否则 BRAT 更新后仍然只能重启 Obsidian。
				if (firstInThisBoot) host.dropStaleViewType(type);
				// Smart Connections 3.0.80 的 ConnectionsView 在 workspace 恢复
				// 标签页时会先于 SmartEnv.load() 完成触发 render_view()，此时
				// env.smart_sources 还不存在，上游会直接 `this.env.smart_sources.get`
				// 抛 TypeError。这里只给该视图加一个「等 env 就绪再首次渲染」的
				// 门闩；后续 normal render 原样透传，不改变上游语义。
				let finalCreator = creator;
				if (
					d.id === "smart-connections" &&
					type === "smart-connections-view" &&
					typeof creator === "function"
				) {
					const createView = creator as (leaf: unknown) => unknown;
					finalCreator = (leaf: unknown) => {
						const view = createView(leaf) as {
							plugin?: { env?: { smart_sources?: unknown } };
							render_view?: (...args: unknown[]) => unknown;
							__scEnvGate?: boolean;
						};
						if (view && !view.__scEnvGate && typeof view.render_view === "function") {
							view.__scEnvGate = true;
							const originalRender = view.render_view;
							let pendingArgs: unknown[] | null = null;
							let retryTimer: number | null = null;
							view.render_view = (...args: unknown[]) => {
								if (view.plugin?.env?.smart_sources) {
									return originalRender.apply(view, args);
								}
								pendingArgs = args;
								const tryRender = (): void => {
									if (!view.plugin?.env?.smart_sources) {
										retryTimer = window.setTimeout(tryRender, 500);
										return;
									}
									retryTimer = null;
									const nextArgs = pendingArgs ?? [];
									pendingArgs = null;
									void originalRender.apply(view, nextArgs);
								};
								if (retryTimer === null) retryTimer = window.setTimeout(tryRender, 500);
								return undefined;
							};
						}
						return view;
					};
				}
				registerViewOfModule.call(inst, type, finalCreator);
			};
		}
		// 命令注册同理：所有模块共用一个插件 id，`addCommand` 的 id 撞车会被
		// Obsidian 静默覆盖（后者胜），体检面板据此报冲突。
		const registerCommandOfModule = (
			inst as unknown as { addCommand?: (command: { id: string }) => unknown }
		).addCommand;
		if (typeof registerCommandOfModule === "function") {
			(inst as unknown as { addCommand: (command: { id: string }) => unknown }).addCommand = (
				command: { id: string },
			) => {
				const renamed = command?.id ? COMMAND_ID_REMAP[d.id]?.[command.id] : undefined;
				const finalCommand = renamed ? { ...command, id: renamed } : command;
				const finalId = finalCommand?.id;
				const byModule = host.moduleCommandsById.get(d.id) ?? [];
				if (finalId && !byModule.includes(finalId)) byModule.push(finalId);
				host.moduleCommandsById.set(d.id, byModule);
				return registerCommandOfModule.call(inst, finalCommand);
			};
		}
		inst.loadData = async (): Promise<unknown> => state.data ?? {};
		inst.saveData = async (data: unknown): Promise<void> => {
			state.data = data;
			await host.saveSettings();
		};
		(inst as { addSettingTab?: (tab: unknown) => void }).addSettingTab = (
			tab: unknown,
		) => {
			host.capturedTabs.set(d.id, tab);
		};
		// 全局服务注入（2026-11-23）：模块经 inst.hostServices 读取宿主级设置
		//（实时 getter——宿主设置改动即时生效，无需重启模块）。
		(inst as unknown as { hostServices?: HostServices }).hostServices = {
			getProxy: () => this.settings.proxy ?? "",
			getMenuFollowMouseScroll: () => this.settings.menuFollowMouseScroll === true,
			getExternalStorageRoot: () => getExternalStorageRoot(),
		};
		// Excalidraw 2.29.4：上游多处（MonkeyPatchManager 的 setViewState 重定向、
		// ExcalidrawAutomate、MarkdownPostProcessor）用 Component._loaded 判断
		// 插件是否加载完成；宿主绕过 Plugin.load() 直接 onload，默认 false。
		// 只为本模块置位，避免改变其它模块的 Component.addChild 语义。
		if (d.id === "excalidraw") {
			(inst as unknown as { _loaded?: boolean })._loaded = true;
		}
		// Smart Connections 3.0.80：SmartEnv.load() 直接读
		// `app.workspace.protocolHandlers.has(...)`，但 Obsidian 1.15 的
		// workspace 没有暴露这个内部 Map（独立版同样会在这里抛
		// "reading 'has'" 并让 env 停在 init）。补一个空 Map 只影响这次
		// 重复注册判断；真正的协议处理器仍走 registerObsidianProtocolHandler。
		if (d.id === "smart-connections") {
			const ws = this.app.workspace as unknown as { protocolHandlers?: Map<string, unknown> };
			if (!ws.protocolHandlers) ws.protocolHandlers = new Map();
		}
		// 启动性能观测（2026-11-06）：逐模块 onload 耗时——「界面出现慢」的
		// 分段定位。全量在 host.moduleInitMs（探针可读），≥150ms 打 console.info
		// dataview 收编（2026-11-23）：原型垫片必须在模块 onload（FullIndex 构造）
		// 之前装好；版本取 descriptor 的 manifest.version（dvPage 落库盖章用）。
		if (d.id === "dataview") {
			installDataviewIndexBridge(this.app as App, String(d.manifest?.version ?? ""));
		}
		const modT0 = performance.now();
		try {
			await inst.onload();
		} catch (e) {
			// 半启动的模块也会留下视图/命令/事件注册；不清掉，热重载时下一次
			// registerView 同样会撞已存在的视图类型。
			await this.unloadModuleInstance(inst, d.id);
			throw e;
		}
		const modMs = Math.round(performance.now() - modT0);
		this.moduleInitMs[d.id] = modMs;
		(window as unknown as { __moduleInitMs?: Record<string, number> }).__moduleInitMs =
			this.moduleInitMs;
		if (modMs >= 150) console.info(`[my-obsidian] ${d.id} onload ${modMs}ms`);
		// 模块可能在这一轮里重复注册 ribbon（热重载 / 二次 onload）；启动完一个
		// 就顺手扫一遍，避免「鬼图标」被用户先看到。
		scheduleRibbonDedupe(this.app, 0);
		// 后台启动期间插件被停用：onload 可能刚返回（无法中断），不要再把实例
		// 挂进 live / 注册兼容别名，否则 onunload 已经扫过的实例会重新泄漏。
		if (this.unloading) {
			await this.unloadModuleInstance(inst, d.id);
			return null;
		}
		// 1.15：Component.addChild 改为「父 _loaded 时才立即 load 子，否则挂
		// 起」。宿主绕过 Plugin.load() 直接 onload（模块数据片遮蔽发生在
		// onload 前），实例 _loaded 恒为 false → 构造期经 Promise.then 再
		// addChild 的子组件（polyipseity 库的 LambdaComponent 模式，terminal
		// 设置页的 UI widget 注册全靠它）永远挂起——设置页二级页空白（实测
		// 手动 tab.onLoad() 后内容即出）。此处补载 children，恢复 1.14 的
		// 无条件 load 语义；已 load 的跳过，无重复风险。
		const children = (inst as { _children?: Array<{ _loaded?: boolean; load(): unknown }> })
			._children;
		if (Array.isArray(children)) {
			for (const child of children) {
				if (!child._loaded) {
					try {
						child.load();
					} catch (e) {
						console.error(`[my-obsidian] ${d.id} child load failed`, e);
					}
				}
			}
		}
		this.live.set(d.id, inst);
		// 通用兼容别名：社区模块收编后仍保留上游插件 id。外部插件/用户脚本
		// 经常直接查 `app.plugins.plugins["obsidian-tasks-plugin"]`；独立版仍
		// 启用时键已存在（模块也被 skip），这里不覆盖。
		const compatPluginsMap = (this.app as App).plugins?.plugins as
			| Record<string, unknown>
			| undefined;
		if (compatPluginsMap) {
			for (const alias of d.compatIds ?? []) {
				if (alias in compatPluginsMap) continue;
				Object.defineProperty(compatPluginsMap, alias, {
					get: () => this.live.get(d.id),
					configurable: true,
					enumerable: false,
				});
			}
		}
		// Excalidraw 2.29.4：上游内部与脚本生态按旧插件 id 查实例；宿主单 id
		// 下保留只读兼容别名，指向本模块实例。独立版仍启用时模块被 skip，
		// 不会覆盖 app.plugins.plugins 里独立版自己的键。
		if (d.id === "excalidraw") {
			const pluginsMap = (this.app as App).plugins?.plugins as
				| Record<string, unknown>
				| undefined;
			if (pluginsMap && !("obsidian-excalidraw-plugin" in pluginsMap)) {
				Object.defineProperty(pluginsMap, "obsidian-excalidraw-plugin", {
					get: () => this.live.get("excalidraw"),
					configurable: true,
					enumerable: false,
				});
			}
		}
		// dataview 收编（2026-11-23）：第三方 id 兼容别名——外部插件（hearth 卡片、
		// tasknotes 等）与用户 dataviewjs 经 app.plugins.plugins.dataview.api 的
		// 查找路径保持不变；独立版 dataview 仍启用时键已存在，不覆盖。onunload 摘除。
		if (d.id === "dataview") {
			const pluginsMap = (this.app as App).plugins?.plugins as Record<string, unknown> | undefined;
			if (pluginsMap && !("dataview" in pluginsMap)) {
				Object.defineProperty(pluginsMap, "dataview", {
					get: () => this.live.get("dataview"),
					configurable: true,
					enumerable: false,
				});
			}
		}
		// Templater 收编（2026-12-02）：兼容别名保留上游 id `templater-obsidian`。
		// Current View 的「新建文件等待模板执行」会查这个键；用户模板里常见的
		// `tp.app.plugins.plugins["templater-obsidian"]` 也照旧可用。独立版仍启用
		// 时键已存在，不覆盖；onunload 只摘自己挂的那个。
		if (d.id === "templater") {
			const pluginsMap = (this.app as App).plugins?.plugins as Record<string, unknown> | undefined;
			if (pluginsMap && !("templater-obsidian" in pluginsMap)) {
				Object.defineProperty(pluginsMap, "templater-obsidian", {
					get: () => this.live.get("templater"),
					configurable: true,
					enumerable: false,
				});
			}
		}
		// 伴生子插件(momentum 并入 life,2026-11-21):同宿主 manifest,数据片嵌在
		// 本模块 data.<id> 子键(迁移自旧独立 modules.<id> 片);设置 tab 截进
		// capturedTabs 的 <id> 键(设置行 subPages 齿轮直达);实例进 live——
		// moduleInstance('<id>') 跨模块查询与内层 tab 垫片判定都靠它。
		if (d.companion) await this.startCompanion(d, state);
		return inst;
	}

	/** 启动一个伴生子插件(见 startModule 尾注)。 */
	private async startCompanion(d: ModuleDescriptor, state: ModuleState): Promise<void> {
		const c = d.companion!;
		const manifest = { ...this.manifest, name: c.name } as PluginManifest;
		const inst = new c.cls(this.app as App, manifest);
		const host = this;
		const slice = (): Record<string, unknown> =>
			state.data && typeof state.data === "object"
				? (state.data as Record<string, unknown>)
				: {};
		inst.loadData = async (): Promise<unknown> => slice()[c.id] ?? {};
		inst.saveData = async (data: unknown): Promise<void> => {
			const next = slice();
			next[c.id] = data;
			state.data = next;
			await host.saveSettings();
		};
		(inst as { addSettingTab?: (tab: unknown) => void }).addSettingTab = (tab: unknown) => {
			host.capturedTabs.set(c.id, tab);
		};
		const t0 = performance.now();
		try {
			await inst.onload();
		} catch (e) {
			console.error(`[my-obsidian] companion ${c.id} onload failed`, e);
			await this.unloadModuleInstance(inst, c.id);
			new Notice(`伴生模块 ${c.name} 启动失败，其他功能不受影响（见控制台）`);
			return;
		}
		this.moduleInitMs[c.id] = Math.round(performance.now() - t0);
		if (this.unloading) {
			await this.unloadModuleInstance(inst, c.id);
			return;
		}
		this.live.set(c.id, inst);
	}

	/**
	 * 占位叶换真(2026-11-20 用户报「测试库无法手动选择打开」)。
	 *
	 * 根因:Obsidian 恢复 workspace 与插件加载是**竞态**——恢复遇到尚未
	 * registerView 的 viewType 时,用内部通用占位视图把叶子建出来(构造里
	 * 赋 `this.viewType`,state 原样挂在 view 上):标签在、界面空白,点击
	 * 无反应,此后没有任何机制把它换回真视图。懒注册视图(md-editor 代码
	 * 视图、life HOME 等)重启后必然中招。
	 *
	 * 修复:布局恢复完成后(onLayoutReady;若已 ready 则立即回调)扫描全部
	 * 叶子,凡命中占位签名(`view.hasOwnProperty('viewType')`——实测占位
	 * 构造赋 own viewType,真实视图经 getViewType() 原型方法返回,无 own
	 * 字段),用原 state 重 setViewState——Obsidian 会查已注册的工厂实例化
	 * 真视图,走正常 onOpen → setState → mount 链路。幂等:换真后签名消失。
	 *
	 * 2026-11-23 修正:必须跳过 `leaf.isDeferred`。延迟视图(rI)是 Obsidian
	 * 自己的占位,插入/点击时会自行 rerender 成真视图,不是坏占位;旧实现
	 * 把两者一并当占位强拉,启动时一次把 12 个后台标签页的真视图全建出来
	 * (实测),与 Obsidian 的延迟加载竞争、拖慢首屏。只有未知视图(sI,
	 * 「This pane doesn't look like anything to me」)才需要修。
	 */
	private repairPlaceholderLeaves(): void {
		try {
			const fixes: Array<Promise<void>> = [];
			this.app.workspace.iterateAllLeaves((leaf) => {
				if ((leaf as unknown as { isDeferred?: boolean }).isDeferred) return;
				const view = leaf.view as unknown as { getViewType?: () => string; getState?: () => Record<string, unknown> };
				const type = view?.getViewType?.();
				if (!type || !Object.prototype.hasOwnProperty.call(view, 'viewType')) return;
				const state = typeof view.getState === 'function' ? (view.getState() ?? {}) : {};
				fixes.push(
					leaf
						.setViewState({ type, state })
						.then(() => console.info(`[my-obsidian] placeholder leaf repaired: ${type}`))
						.catch((err: unknown) => console.warn(`[my-obsidian] placeholder leaf repair failed for ${type}`, err)),
				);
			});
			if (fixes.length) {
				console.info(`[my-obsidian] repairing ${fixes.length} placeholder leaf(s)`);
				void Promise.all(fixes);
			}
		} catch (e) {
			console.warn('[my-obsidian] placeholder leaf scan failed', e);
		}
	}
}
