/**
 * MOBILE_BUILD 精简包裁剪：只保留指定模块，其余模块与宿主 helper 走空 stub。
 *
 * - MOBILE_BUILD=vt  ：宿主壳 + EasySync + Material Icon Theme + 虚拟文档树
 * - MOBILE_BUILD=core：在 vt 基础上再加 MD Editor（块编辑器）+ Code Editor（Monaco）
 * - MOBILE_BUILD=git-save：在 core 基础上再加 Save Control + Life/Momentum 生活面板
 *
 * 与 mobile-full-node-plugin 配合：本插件负责模块裁剪与 descriptors 改写，
 * Node/Electron 内建由那边解析到 src/mobile-node-stub.ts。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const STUB = path.resolve('src/mobile-stub.ts');
const HOST_MAIN = path.resolve('src/main.ts');
const MONACO_STATIC = path.resolve('src/mobile-monaco-static.ts');

const KEEP_EASY = [
  /modules\/easy-sync\//,
  // LAN Vault Sync 的移动端是纯客户端：上游实时引擎用 WebView 原生
  // WebSocket，手动三方引擎走 requestUrl；两者都不监听端口。
  /modules\/lan-vault-sync\//,
  // 宿主共用的纯 Obsidian/纯函数 helper：新建笔记模板与原生大纲折叠。
  // 两者都不依赖 Node/Electron，移动端保留真实实现，避免 main.ts 的静态
  // import 落到空 stub 后丢失模板/折叠行为。
  /modules\/shared\/newNoteTemplate/,
  /modules\/shared\/outlineFold/,
];
// Material Icon Theme 是纯 DOM 模块（无 Node/Electron 依赖），移动端原生文件树与
// 虚拟树都靠它出图标；虚拟树的 iconTheme 桥会经宿主 moduleInstance 取本模块实例，
// 所以只要在构建时保留模块并登记 descriptor 即可生效。
const KEEP_VT = [...KEEP_EASY, /modules\/material-icon-theme\//, /modules\/virtual-tree\//];
// breadcrumb：md editor 笔记顶部的面包屑栏（.bcn-bar）。移动端此前被 stub 掉，
// 而自带 .block-editor-breadcrumb 又被 CSS 隐藏 → 顶部整条空白（2026-11-25 实报）。
const KEEP_CORE = [...KEEP_VT, /modules\/md-editor\//, /modules\/code-editor\//, /modules\/breadcrumb\//];
// Life + Momentum：生活面板及伴生看板（习惯/任务/健身/营养、日历/日程/
// 财务/hello 代码块）。纯 DOM/HTTP 模块，移动端可加载；它依赖 MD Editor 的
// 日记入口与 Code Editor 的 Monaco 对比视图，二者在 core/git-save 均已保留。
const KEEP_LIFE = [/modules\/life\//, /modules\/momentum\//];
// 2026-11-25 用户组合包：EasySync + 虚拟文档树（含 GitHub/Gitee 挂载）+
// MD Editor / Code Editor（挂载文件与库内代码的编辑路由）+ Save Control
// （移动端快照存库内插件目录）+ Life / Momentum 生活面板。
const KEEP_GIT_SAVE = [...KEEP_CORE, ...KEEP_LIFE, /modules\/save-control\//];

// 注意：extensionRegistry 必须保留真实实现——virtual-tree 直接 import 它的
// registerFreeExtensions/takeOverExtensions；stub 掉会让虚拟树加载失败。
const HOST_HELPERS = [
  'dataviewBridge', 'windowFrame',
  'remoteBootstrap', 'atLinkSuggest', 'libraryInitPatch',
  // 索引状态快照是纯类型 + 纯函数，宿主 main.ts 静态 import；stub 掉会
  // 因缺少 emptyIndexSnapshot 导出而构建失败。路径可能无 .ts 后缀。
  'indexRuntime',
];

function shouldStub(spec, keep, helpers) {
  const s = spec.split(path.sep).join('/');
  if (keep.some((re) => re.test(s))) return false;
  // 模块内部的相对导入如 `./modules/cockpit` 不是「模块根」路径，保留真实实现；
  // 否则 Momentum 的 ./modules/* 子模块会被误判成未保留模块而 stub。
  if (s.startsWith('./modules/')) return false;
  // 索引状态快照是纯类型 + 纯函数，宿主 main.ts 静态 import；stub 掉会
  // 因缺少 emptyIndexSnapshot 导出而构建失败。
  if (/\/modules\/shared\/indexRuntime(\.ts)?$/.test(s)) return false;
  if (/\/modules\//.test(s)) return true;
  if (helpers.some((h) => s === `./${h}` || s === h || s.endsWith(`/${h}`) || s.endsWith(`/${h}.ts`))) return true;
  return false;
}

const ENTRY = {
  easy: `\t\t{
\t\t\tid: "easy-sync",
\t\t\tname: "EasySync",
\t\t\tmanifest: { version: "1.7.1" },
\t\t\tmigrateFrom: "easy-sync",
\t\t\tsummary: "双向 OneDrive 同步：冲突保护、移动端支持、可选的设置/插件同步。",
\t\t\tdesktopOnly: false,
\t\t\tcls: EasySyncPlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
  lan: `\t\t{
\t\t\t// MOBILE_BUILD：手机只做客户端，不监听端口；服务端入口在
\t\t\t// Platform.isDesktopApp 下才可用。
\t\t\tid: "lan-vault-sync",
\t\t\tname: "LAN Vault Sync",
\t\t\tmanifest: { version: "0.5.4" },
\t\t\tmigrateFrom: "lan-vault-sync",
\t\t\tskipWhenPluginEnabled: "lan-vault-sync",
\t\t\tsummary: "局域网同步：实时 Yjs CRDT 双向同步（加密传输、版本历史、恢复中心、设备发现/配对），外加手动三方任务同步（手机作客户端、任务配置、计划预览与勾选执行、基线、冲突副本、删除保护）。",
\t\t\tdesktopOnly: false,
\t\t\tcls: LanSyncPlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
  tree: `\t\t{
\t\t\t// MOBILE_BUILD：虚拟文档树保留为移动端模块。
\t\t\tid: "virtual-tree",
\t\t\tname: "Virtual Tree",
\t\t\tsummary: "虚拟文档树：库内/库外挂载、嵌套挂载、新建笔记、图片/视频查看与打开方式菜单。",
\t\t\tdesktopOnly: false,
\t\t\tcls: VirtualTreePlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
  icon: `\t\t{
\t\t\t// MOBILE_BUILD=vt/core/git-save：原生文件树 + 虚拟树的 Material 图标。
\t\t\t// 必须先于虚拟树启动：虚拟树渲染行时经宿主 moduleInstance 取图标实例。
\t\t\tid: "material-icon-theme",
\t\t\tname: "Material Icon Theme",
\t\t\tsummary: "文件浏览器换上 Material Design 图标；虚拟文档树的挂载行也复用同一套图标。上游 GilbertzzzZZ（MIT）。",
\t\t\tdesktopOnly: false,
\t\t\tcls: MaterialIconThemePlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
  md: `\t\t{
\t\t\t// MOBILE_BUILD=core：块编辑器 / 外部文件视图。
\t\t\tid: "md-editor",
\t\t\tname: "MD Editor",
\t\t\tsummary: "块文档 Markdown 编辑器、代码文件视图与虚拟文档树的编辑路由。",
\t\t\tdesktopOnly: false,
\t\t\tcls: LogseqEditorPlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
  code: `\t\t{
\t\t\t// MOBILE_BUILD=core：Monaco 编辑器基建。
\t\t\tid: "code-editor",
\t\t\tname: "Code Editor",
\t\t\tsummary: "Monaco 代码编辑器基建：代码块/代码文件的语法高亮与编辑。",
\t\t\tdesktopOnly: false,
\t\t\tcls: CodeEditorPlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
  crumb: `\t\t{
\t\t\t// MOBILE_BUILD=core/git-save：笔记顶部面包屑栏（.bcn-bar），
\t\t\t// 填掉 md editor 顶部空白（自带 block-editor-breadcrumb 被 CSS 隐藏）。
\t\t\tid: "breadcrumb",
\t\t\tname: "Breadcrumb Nav",
\t\t\tsummary: "笔记顶部的面包屑（文件 › 标题 / 块层级）。",
\t\t\tdesktopOnly: false,
\t\t\tcls: BreadcrumbNavPlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
  life: `\t\t{
\t\t\t// MOBILE_BUILD=git-save：生活面板 + Momentum 伴生看板。
\t\t\t// VSCode diff 等桌面专属入口在模块内按 Platform.isMobileApp 降级，
\t\t\t// 移动端统一走内置对比标签页。
\t\t\tid: "life",
\t\t\tname: "Life",
\t\t\tsummary: "生活面板：时钟、计时、倒数日、代办、任务、习惯打卡、大日历、计划、记账；并入 Momentum（习惯/任务/健身/营养看板、Google Tasks 与 Drive 同步、日历/日程/财务/hello 代码块）。",
\t\t\tdesktopOnly: false,
\t\t\tcls: LifePlugin as unknown as ModuleDescriptor["cls"],
\t\t\tcompanion: {
\t\t\t\tid: "momentum",
\t\t\t\tname: "Momentum",
\t\t\t\tcls: MomentumPlugin as unknown as ModuleDescriptor["cls"],
\t\t\t},
\t\t\tsubPages: [
\t\t\t\t{ id: "momentum", name: "Momentum" },
\t\t\t\t{ id: "inner:worklife-calendar", name: "WorkLife Calendar" },
\t\t\t],
\t\t\tinternalTabIds: ["worklife-calendar"],
\t\t},`,
  save: `\t\t{
\t\t\t// MOBILE_BUILD=git-save：保存控制 + 版本历史（移动端快照存库内插件目录）。
\t\t\tid: "save-control",
\t\t\tname: "Save Control",
\t\t\tsummary: "自动保存节奏控制 + 文件版本历史；移动端快照存库内插件目录。",
\t\t\tdesktopOnly: false,
\t\t\tcls: SaveControlPlugin as unknown as ModuleDescriptor["cls"],
\t\t},`,
};

/** 用源码里的 descriptors 起点/终点标记做整段替换。 */
function cropDescriptors(src, modules) {
  const startMark = '\treadonly descriptors: ModuleDescriptor[] = [';
  const start = src.indexOf(startMark);
  if (start < 0) throw new Error('[mobile] descriptors 起点未找到');
  const end = src.indexOf('\n\t];', start);
  if (end < 0) throw new Error('[mobile] descriptors 终点未找到');
  const kept = `\treadonly descriptors: ModuleDescriptor[] = [\n${modules.join('\n')}`;
  return src.slice(0, start) + kept + src.slice(end);
}

function makePlugin(keep, modules, name, helpers, staticMonaco = false) {
  return () => ({
    name,
    setup(build) {
      build.onResolve({ filter: /modules\/|lazyMonaco|codeFileView|dataviewBridge|windowFrame|remoteBootstrap|atLinkSuggest|libraryInitPatch/ }, (args) => {
        // core：Monaco 懒包改用静态模块（移动端没有 require 懒加载能力）
        if (staticMonaco && /(^|\/)lazyMonaco(\.ts)?$/.test(args.path.split(path.sep).join('/'))) {
          return { path: MONACO_STATIC };
        }
        if (shouldStub(args.path, keep, helpers)) return { path: STUB };
        return undefined;
      });
      build.onLoad({ filter: /main\.ts$/ }, async (args) => {
        if (path.resolve(args.path) !== HOST_MAIN) return undefined;
        const original = await readFile(args.path, 'utf8');
        return { contents: cropDescriptors(original, modules), loader: 'ts' };
      });
    },
  });
}

export const mobileEasyPlugin = makePlugin(
  KEEP_EASY,
  [ENTRY.easy, ENTRY.lan],
  'mobile-easy-sync-only',
  [...HOST_HELPERS, 'codeFileView'],
);

export const mobileVtPlugin = makePlugin(
  KEEP_VT,
  // LAN last: its network engine must never delay the UI modules before it.
  [ENTRY.easy, ENTRY.icon, ENTRY.tree, ENTRY.lan],
  'mobile-vt-easysync-icons-tree',
  [...HOST_HELPERS, 'codeFileView'],
);

export const mobileCorePlugin = makePlugin(
  KEEP_CORE,
  // LAN last: boot the visible panels first, then bring the network up.
  [ENTRY.easy, ENTRY.icon, ENTRY.tree, ENTRY.md, ENTRY.code, ENTRY.crumb, ENTRY.lan],
  'mobile-core-easysync-icons-tree-md-code',
  // core 必须保留真实 codeFileView：它注册库内 .py/.ts 等扩展名的 CodeMirror 视图，
  // stub 掉会导致打开代码文件落到 empty 占位视图。
  HOST_HELPERS,
  true,
);

export const mobileGitSavePlugin = makePlugin(
  KEEP_GIT_SAVE,
  // LAN last: boot the visible panels first, then bring the network up.
  [ENTRY.easy, ENTRY.icon, ENTRY.tree, ENTRY.md, ENTRY.code, ENTRY.crumb, ENTRY.life, ENTRY.save, ENTRY.lan],
  'mobile-git-save-easysync-icons-tree-code-life-savecontrol',
  // 与 core 同：保留真实 codeFileView（库内代码扩展名视图），Monaco 懒包改静态。
  HOST_HELPERS,
  true,
);
