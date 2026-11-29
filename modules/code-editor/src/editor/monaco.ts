/**
 * Monaco(开源 VS Code 的编辑器内核)接入层 —— 移植自 siyuan-virtual-tree
 * 的 src/editor/monaco.ts,按 Obsidian 环境适配:
 *   - worker:webpack 插件换成 esbuild 独立打包(monaco-workers/*.js),
 *     运行时经 adapter.getResourcePath 拿 app:// 资源 URL,再用 blob 包装
 *     importScripts(Obsidian 内嵌 Monaco 的成熟做法)。
 *   - 主题:读 Obsidian 的 CSS 变量(--background-primary/--text-normal),
 *     明暗由 body.theme-dark/theme-light 判定。
 *   - TS/JS worker 的语义/语法诊断按 SiYuan 的做法关闭(防深嵌套 minified
 *     代码栈溢出);着色由 Monarch tokenizer 提供,不依赖诊断。
 */

import type * as monacoNs from 'monaco-editor';
import { monaco } from './lazyMonaco';
import { normalizePath, type App } from 'obsidian';
import { registerTmGrammarForMonaco } from '../extensions/monacoGrammarBridge';
import { applyThemeByPreference, appendSemanticRules, getActiveThemeName } from '../extensions/themeLoader';
import {
  buildEditorOptionOverrides,
  buildModelOverrides,
  effectiveFontSize,
  getEditorSettings,
  suggestLineHeightFor,
  type EditorScope,
} from './editorSettings';

let initialized = false;
let getResourcePath: ((rel: string) => string) | null = null;

/** body 上的「滚动条用 Monaco 原生外观」开关类(monaco.css 里 body.<class> 段)。 */
const NATIVE_SCROLLBAR_CLASS = 'lgp-monaco-native-scrollbar';

/** 扩展名 → Monaco language id(与 basic-languages 内置 tokenizer 对齐) */
const LANG_MAP: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.json': 'json',
  '.json5': 'json',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.html': 'html',
  '.htm': 'html',
  '.xml': 'xml',
  '.svg': 'xml',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.py': 'python',
  // .pyi 是 PEP 484 的类型存根,语法与 .py 一致,交给同一个 language id
  // 才能拿到 LSP 的补全/跳转(否则退化成纯文本)
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.sql': 'sql',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.env': 'ini',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.php': 'php',
  '.rb': 'ruby',
  // 下面这些扩展名在库内/库外代码视图的接管清单里(DEFAULT_CODE_EXTENSIONS),
  // 缺了它们会退成 plaintext —— 不但没高亮,连注释区都识别不出来
  // (buildCodeDoc 按这个 id 查注释标记表)。
  '.lua': 'lua',
  '.pl': 'perl',
  '.r': 'r',
  '.jl': 'julia',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.scala': 'scala',
  '.dart': 'dart',
  '.hs': 'haskell',
  '.erl': 'erlang',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.toml': 'toml',
  '.ini': 'ini',
  '.ps1': 'powershell',
  '.bat': 'bat',
  '.cmd': 'bat',
};

/** 围栏语言名(代码块 ```lang)→ Monaco language id */
const FENCE_MAP: Record<string, string> = {
  python: 'python',
  py: 'python',
  py3: 'python',
  javascript: 'javascript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  json5: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  markdown: 'markdown',
  md: 'markdown',
  go: 'go',
  golang: 'go',
  rust: 'rust',
  rs: 'rust',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  hpp: 'cpp',
  cc: 'cpp',
  csharp: 'csharp',
  cs: 'csharp',
  'c#': 'csharp',
  sql: 'sql',
  mysql: 'sql',
  postgresql: 'sql',
  yaml: 'yaml',
  yml: 'yaml',
  env: 'ini',
  dotenv: 'ini',
  shell: 'shell',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  php: 'php',
  ruby: 'ruby',
  rb: 'ruby',
  swift: 'swift',
  dart: 'dart',
  scala: 'scala',
  kotlin: 'kotlin',
  kt: 'kotlin',
  lua: 'lua',
  perl: 'perl',
  pl: 'perl',
  r: 'r',
  julia: 'julia',
  jl: 'julia',
  erlang: 'erlang',
  haskell: 'haskell',
  powershell: 'powershell',
  pwsh: 'powershell',
  ps1: 'powershell',
  diff: 'diff',
  patch: 'diff',
  ini: 'ini',
  toml: 'toml',
};

export function getLanguageByPath(path: string): string {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  return LANG_MAP[ext] || 'plaintext';
}

export function getLanguageByFence(lang: string): string {
  return FENCE_MAP[lang.toLowerCase()] || 'plaintext';
}

// 读取 Obsidian CSS 变量
function readCSSVar(name: string): string {
  return getComputedStyle(document.body).getPropertyValue(name).trim();
}

// 规范化颜色为 Monaco 可接受的 6 位 hex 格式(#222 → #222222)
// Monaco 的 tokenTheme 不接受 3 位 hex 缩写,会抛 "Illegal value for token color"
function normalizeColor(color: string, fallback: string): string {
  if (!color) return fallback;
  const c = color.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  if (/^#[0-9a-f]{3}$/.test(c)) {
    return '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
  }
  if (/^#[0-9a-f]{8}$/.test(c)) return c.slice(0, 7);
  const m = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (m) {
    const r = parseInt(m[1], 10);
    const g = parseInt(m[2], 10);
    const b = parseInt(m[3], 10);
    return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
  }
  return fallback;
}

// Obsidian 当前外观模式(暗色主题 → 1)
export function getCurrentMode(): 0 | 1 {
  return document.body.classList.contains('theme-dark') ? 1 : 0;
}

// worker 标签 → 文件名(Monaco 按 label 请求对应 worker)
const WORKER_FILES: Record<string, string> = {
  typescript: 'ts.worker.js',
  javascript: 'ts.worker.js',
  json: 'json.worker.js',
  css: 'css.worker.js',
  scss: 'css.worker.js',
  less: 'css.worker.js',
  html: 'html.worker.js',
  handlebars: 'html.worker.js',
  razor: 'html.worker.js',
};

/** setupMonaco 需要的插件最小面(Plugin 或其宿主视图都满足)。 */
interface MonacoPluginHost {
  app: App;
  manifest: { dir?: string };
}

let cssInjectStarted = false;

/**
 * 浮层(补全建议 / hover 提示)**必须**留在 `.monaco-editor` 内部,
 * 只靠 `fixedOverflowWidgets: true` 逃逸裁剪。**不要**改回
 * `overflowWidgetsDomNode` 外挂宿主!
 *
 * 两段历史,别只记住后半段:
 *  - 曾经块内代码块上面压着三层裁剪(`.lgp-code-block .monaco-editor` 的
 *    overflow:hidden、`.block-editor-scroller` 的 overflow:auto、
 *    `.workspace-leaf` 的 contain:strict),当时浮层是 absolute 定位,
 *    被裁得"弹出来就消失",于是引入了 body 下的外挂宿主。
 *  - 2026-10 定谳:外挂宿主在本环境(Obsidian 的 Electron/Chromium)触发
 *    渲染器绘制缺陷 —— suggest 列表行的**文字层初始绘制从不被记录**:
 *    行背景/容器照画,DOM 与几何完全正常,文字永远不画,只有对行做 DOM
 *    结构变异(替换 textContent)才会补绘,样式变异全部无效 —— 用户看到的
 *    「补全框弹出但行空白」。把浮层搬回 `.monaco-editor` 内部立即恢复。
 *    且实测 `.workspace-leaf{contain:strict}` **不裁** fixed 后代(浮层画出
 *    leaf 边界仍有内容),overflow:hidden 也裁不掉 fixed —— 外挂宿主的
 *    裁剪理由已不成立,留着只剩绘制缺陷。
 */

/**
 * 初始化 Monaco:worker 路径 + TS 诊断开关 + 主题 + 布局 CSS 注入。
 *
 * 两个资源路径的坑(都实测踩过):
 *  1. `adapter.getResourcePath` 是**库根相对**的——插件文件必须带
 *     `manifest.dir` 前缀,否则解析成 `<vault>/monaco.css`(404)。
 *  2. 即便路径对,`<link rel=stylesheet href="app://…">` 会被 Obsidian 的 CSP
 *     (style-src)拦下——控制台报 "violates … style-src",静默无样式。
 *     fetch 同一 URL 却 200(fetch 走 connect-src,不受 style-src 管),
 *     极具迷惑性。解法:读文件内容注入 `<style>`(内联在 'unsafe-inline' 里)。
 *     worker 的 `new Worker(blob)` 走 worker-src,不受影响,仍用 URL。
 */
export function setupMonaco(plugin: MonacoPluginHost): void {
  const dir = plugin.manifest.dir ?? '';
  const rel = (p: string) => normalizePath(dir ? `${dir}/${p}` : p);
  getResourcePath = (p: string) => plugin.app.vault.adapter.getResourcePath(rel(p));

  injectMonacoCss(plugin, rel('monaco.css'));

  // 一次性初始化。阅读态每个代码块都会建实例、都会走到这里,而 setTheme
  // 会对**所有已建编辑器**重放全部令牌色 —— 重复调用是 O(编辑器数²) 的
  // (几十个代码块的文档直接把主线程拖死),所以必须只做一次。
  // 主题后续变化走 applyTheme / applyCodeThemePreference,不经这里。
  if (initialized) return;
  initialized = true;

  (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
    getWorker(_moduleId: unknown, label: string): Worker {
      const file = WORKER_FILES[label] ?? 'editor.worker.js';
      const url = (getResourcePath as (rel: string) => string)(`monaco-workers/${file}`);
      // app:// 资源 URL 不能直接用于 new Worker(跨源),用 blob 包装 importScripts。
      const blob = new Blob([`importScripts(${JSON.stringify(url)})`], { type: 'text/javascript' });
      return new Worker(URL.createObjectURL(blob));
    },
  };

  configureTypeScriptWorker();
  // 扩展主题已激活时不落内置主题:恢复链(onload → tm 引擎 → restoreAllExtensions
  // → applyCodeThemePreference)是异步的,若它先完成、这里再无条件 applyTheme,
  // 用户选的扩展主题会被内置主题永久覆盖(主库 2026-10-28 实测:首次打开代码
  // 文件即触发,且之后再无重应用点)。activeThemeName 只由扩展主题的
  // safeSetTheme 写入,为 null = 尚无扩展主题,落内置回退是安全默认。
  if (!getActiveThemeName()) applyTheme(getCurrentMode());
}

/**
 * 移动端/BRAT 的内联兜底：MOBILE_BUILD 在构建期把 monaco.css 原文烧进 bundle
 * （esbuild define `__MONACO_CSS_INLINE__`）。BRAT 只下载 main.js/manifest/
 * styles.css，monaco-workers 与 monaco.css 这类附属文件不会随安装落盘——
 * 没有这个兜底，Monaco 会裸奔（.view-line 无样式）。桌面构建不注入此 define，
 * 仍按文件读取（换 monaco.css 无需重新注入）。
 */
declare const __MONACO_CSS_INLINE__: string | undefined;

/** monaco.css 注入(只一次):读内容 → <style> 内联,绕开 CSP 的 style-src。 */
function injectMonacoCss(plugin: MonacoPluginHost, vaultRelPath: string): void {
  if (cssInjectStarted || document.getElementById('logseq-monaco-css')) {
    cssInjectStarted = true;
    return;
  }
  cssInjectStarted = true;
  const inlineCss = typeof __MONACO_CSS_INLINE__ === "string" ? __MONACO_CSS_INLINE__ : "";
  void (async () => {
    let css = "";
    try {
      css = await plugin.app.vault.adapter.read(vaultRelPath);
    } catch (e) {
      if (!inlineCss) {
        console.warn('[obsidian-logseq] 注入 monaco.css 失败:', e);
        cssInjectStarted = false; // 失败允许后续重试
        return;
      }
      css = inlineCss;
    }
    if (document.getElementById('logseq-monaco-css')) return;
    const style = document.createElement('style');
    style.id = 'logseq-monaco-css';
    style.textContent = css;
    document.head.appendChild(style);
  })();
}

// 禁用 TS/JS worker 的语义与语法诊断,避免分析深度嵌套表达式时栈溢出
// (minified 代码等);语法高亮由 Monarch tokenizer 提供,不依赖 worker 诊断
function configureTypeScriptWorker(): void {
  const ts = monaco.languages.typescript as unknown as Record<string, any>;
  const options = {
    target: 99, // ScriptTarget.ESNext
    allowNonTsExtensions: true,
    moduleResolution: 100, // ModuleResolutionKind.NodeJs
    module: 99, // ModuleKind.ESNext
    noEmit: true,
    esModuleInterop: true,
    jsx: 4, // JsxEmit.React
    allowJs: true,
    typeRoots: [] as string[],
  };
  const diag = { noSemanticValidation: true, noSyntaxValidation: true };
  if (ts?.typescriptDefaults) {
    ts.typescriptDefaults.setDiagnosticsOptions(diag);
    ts.typescriptDefaults.setCompilerOptions(options);
  }
  if (ts?.javascriptDefaults) {
    ts.javascriptDefaults.setDiagnosticsOptions(diag);
    ts.javascriptDefaults.setCompilerOptions(options);
  }
}

// 根据 Obsidian 配色定义并切换 Monaco 主题。
//
// token 规则复刻阅读态的配色(见 styles.css 的 `.token.* → --code-*` 映射):
// 阅读(MarkdownRenderer → Prism)与编辑(Monaco)共用同一组 --code-* 变量,
 // 两种状态的代码颜色才一致——此前内置主题 rules 为空,Monaco 落回 vs 基础色
// (字符串绿、关键字蓝),与阅读态(粉关键字/橙字符串)对不上,即用户报告的
// 「代码渲染也不一样」。变量本身随明暗模式变,所以 light/dark 用同一组规则。
// 规则形状对照 Prism 类名 → Obsidian 变量(见 app.css):
//   comment→--code-comment  string→--code-string  keyword→--code-keyword
//   number→--code-value     operator→--code-operator  delimiter→--code-punctuation
//   tag→--code-tag          type.identifier(class-name)→--code-function
//   其余(identifier 等)→--code-normal;attr-name → 正常色(Obsidian 的
//   .token.attr-name 走未定义的 --code-attribute,回退 inherit)。
export function applyTheme(mode: 0 | 1): void {
  const bgFallback = mode === 1 ? '#1e1e1e' : '#ffffff';
  const fgFallback = mode === 1 ? '#d4d4d4' : '#222222';
  const bg = normalizeColor(readCSSVar('--background-primary'), bgFallback);
  const fg = normalizeColor(readCSSVar('--text-normal'), fgFallback);
  const codeFg = normalizeColor(readCSSVar('--code-normal'), fg);
  const c = (name: string, fallback: string): string => normalizeColor(readCSSVar(name), fallback);
  const stringC = c('--code-string', mode === 1 ? '#ce9178' : '#a31515');
  const tagC = c('--code-tag', mode === 1 ? '#569cd6' : '#800000');
  const funcC = c('--code-function', mode === 1 ? '#dcdcaa' : '#795e26');
  const valueC = c('--code-value', mode === 1 ? '#b5cea8' : '#098658');
  const rules: monacoNs.editor.ITokenThemeRule[] = [
    { token: '', foreground: codeFg },
    { token: 'identifier', foreground: codeFg },
    { token: 'comment', foreground: c('--code-comment', mode === 1 ? '#6a9955' : '#237e38') },
    { token: 'string', foreground: stringC },
    { token: 'keyword', foreground: c('--code-keyword', mode === 1 ? '#c586c0' : '#0000ff') },
    { token: 'number', foreground: valueC },
    { token: 'regexp', foreground: c('--code-important', mode === 1 ? '#d16969' : '#811f3f') },
    { token: 'operator', foreground: c('--code-operator', mode === 1 ? '#d4d4d4' : '#333333') },
    { token: 'delimiter', foreground: c('--code-punctuation', mode === 1 ? '#808080' : '#666666') },
    { token: 'tag', foreground: tagC },
    { token: 'metatag', foreground: tagC },
    { token: 'attribute.name', foreground: codeFg },
    { token: 'attribute.value', foreground: stringC },
    { token: 'type.identifier', foreground: funcC },
  ];
  // 语义 token 规则(LSP semanticTokens):不补这层,function/parameter/type
  // 等语义类型在 ThemeTrie 里没有命中规则,全部落进上面的 {token:''} 默认
  // 规则 = 正文色,表现为「语义高亮不生效」(主库 2026-10-28 实测)。扩展主题
  // 走 themeLoader 自己的 appendSemanticRules,这里给内置主题补同层:取色沿用
  // --code-* 变量,函数/类型 → --code-function,readonly 变量 → --code-value,
  // 与阅读态 Prism 的 .token.function/.token.constant 同源。
  appendSemanticRules(
    {
      tokenColors: [
        {
          scope: 'entity.name.function entity.name.function.member support.function',
          settings: { foreground: funcC },
        },
        {
          scope: 'entity.name.type entity.name.type.class support.type support.class',
          settings: { foreground: funcC },
        },
        { scope: 'variable.other.constant', settings: { foreground: valueC } },
      ],
    },
    rules,
  );
  const themeName = mode === 1 ? 'logseq-dark' : 'logseq-light';
  monaco.editor.defineTheme(themeName, {
    base: mode === 1 ? 'vs-dark' : 'vs',
    inherit: true,
    rules,
    colors: {
      'editor.background': bg,
      'editor.foreground': codeFg,
    },
  });
  monaco.editor.setTheme(themeName);
}

/** 当前编辑器应使用的 Monaco 主题名：扩展主题优先，否则内置 Obsidian 配色 */
export function currentMonacoTheme(): string {
  return getActiveThemeName() ?? (getCurrentMode() === 1 ? 'logseq-dark' : 'logseq-light');
}

/**
 * 阅读态静态着色:与编辑器**同一个** Monarch 分词器 + 同一套主题规则
 * (colorize 产出带 mtk 类的 HTML,颜色由主题服务注入的 CSS 决定,明暗切换
 * 自动跟着变)。零编辑器实例 —— 文档里有再多代码块也不驻留 Monaco,
 * 只在聚焦编辑时才建实例(见 codeBlockEdit.mountCodeEditor)。
 *
 * tabSize 与编辑器的默认值对齐(4);返回值末尾会多一个 <br/>(Monaco 逐行
 * 都加),调用方按需剥掉, otherwise 盒子比编辑态高一行。
 */
export function colorizeCode(text: string, languageId: string): Promise<string> {
  return monaco.editor.colorize(text, languageId, { tabSize: 4 });
}

/**
 * 块内代码块关闭括号配对着色(model 级)。编辑器级选项到不了 model ——
 * modelService 按**全局** config 计算 bracketPairColorizationOptions(默认
 * 开着),create 时传的编辑器级选项被忽略,括号一直是 VS Code 的 #0431FA 蓝,
 * 与阅读态(colorize)的 punctuation 灰不一致。样式表里另有按装饰类名的兜底
 * (.lgp-code-block 段的 bracket-highlighting)。
 */
export function disableBlockBracketColorization(
  editor: monacoNs.editor.ICodeEditor,
): void {
  try {
    editor.getModel()?.updateOptions({
      bracketColorizationOptions: {
        enabled: false,
        independentColorPoolPerBracketType: false,
      },
    });
  } catch {
    /* 老版本 monaco 没有该 model 选项时忽略 */
  }
}

/**
 * 按设置偏好应用扩展代码主题（themeLoader 侧 setTheme 是全局的，会覆盖所有编辑器）。
 * 无可用扩展主题（未装/偏好 '__none__'/指定主题已被卸载）时回退内置 Obsidian 配色。
 */
export function applyCodeThemePreference(pref: string): boolean {
  if (applyThemeByPreference(pref, getCurrentMode() === 1)) return true;
  applyTheme(getCurrentMode());
  return false;
}

/** 活跃编辑器 → 作用域(file/block):applyEditorSettings 按作用域重放覆盖表。 */
const editorScopes = new WeakMap<monacoNs.editor.ICodeEditor, EditorScope>();

export interface CreateEditorOptions {
  value: string;
  language: string;
    /** 自动换行（默认 off——代码文件横向滚动） */
  wordWrap?: boolean;
fontSize?: number;
  /** 字体(块内代码块传 var(--font-monospace),与阅读态 pre 同字体) */
  fontFamily?: string;
  /** 行高(px);不传走 Monaco 默认(1.35×fontSize) */
  lineHeight?: number;
  /** 覆盖默认的上下内边距(px);不传 8 / autoHeight?8:24 */
  vPadding?: number;
  /** 行号:代码文件开,块内代码块关(与块宽对齐) */
  lineNumbers?: boolean;
  /** 高度:块内自适应内容(滚动关),文件视图撑满容器 */
  autoHeight?: boolean;
  /** 行号起点(1 基):混合视图的代码段显示真实文件行号 */
  lineNumbersStart?: number;
  /** 自定义行号映射(优先于 lineNumbersStart):Monaco 行号 n → 显示文本 */
  lineNumbersFn?: (n: number) => string;
  /** 代码折叠(默认开) */
  folding?: boolean;
  onSave?: () => void;
  onEscape?: () => void;
  /** 文档身份(file:/// 形式)。给了就把 model 绑定到该 uri —— LSP 按路径定位
   *  文档(补全/悬停/诊断/语义 token),代码文件视图必传;不传走匿名 model
   *  (无 LSP 的场景)。语义与 mountSharedBlockEditor 的 uri 同源。 */
  uri?: string;
  /** 变更明细:混合视图按变更行归属代码区(维护区行数) */
  onChange?: (value: string, changes?: Array<{ range: { startLineNumber: number; endLineNumber: number }; text: string }>) => void;
}

// 创建编辑器实例(两个代码面共用:外部代码文件 / 块内代码块)
/** 块内代码块底部预留的横向滚动条条带(px):与静态阅读态的条高一致,
 *  两态盒子才等高——Monaco 自己的条是浮层不占布局,不预留的话编辑态比
 *  阅读态矮一截。仅 autoHeight(块内)生效;代码文件编辑器整页滚动不受影响。
 *  (用户 2026-11-21 终版:滚动条用 Monaco 自带的,不自绘也不换原生代理。)
 */
const CODE_HSCROLL_STRIP = 10;

export function createEditor(
  container: HTMLElement,
  opts: CreateEditorOptions,
): monacoNs.editor.IStandaloneCodeEditor {
  // 滚动条外观(设置项 = body 类)兜底落地:settings.json 可能被手改后没走
  // 设置页重载,首次建编辑器时也把类对齐一次(幂等,纯 classList)。
  applyScrollbarStyle();
  // 市场扩展的 TM 语法优先:异步注册完成后实时覆盖内置 monarch tokenizer
  void registerTmGrammarForMonaco(opts.language).catch(() => {});
  // 块内模式(lineNumbers:false):折叠槽(lineDecorationsWidth 默认 ~20px)会把
  // 代码整体往右推一格——阅读态没有这条槽,这就是「编辑态比阅读态多一层缩进」
  // 的来源。块内把槽清零,折叠也一并关掉(阅读态同样没有折叠箭头)。
  const blockMode = opts.lineNumbers === false;
  const scope: EditorScope = blockMode ? 'block' : 'file';
  const padTop = opts.vPadding ?? 8;
  const padBottom = opts.vPadding ?? (opts.autoHeight ? 8 : 24);
  const options: monacoNs.editor.IStandaloneEditorConstructionOptions = {
    value: opts.value,
    language: opts.language,
    theme: currentMonacoTheme(),
    fontSize: opts.fontSize ?? 13,
    fontFamily: opts.fontFamily,
    lineHeight: opts.lineHeight,
    // 换行/缩略地图的调用方默认(关);用户设置(settings.json,换行默认开)在
    // 覆盖层统一接管,file 作用域必定覆盖这两个键。
    wordWrap: opts.wordWrap ? 'on' : 'off',
    lineNumbers:
      opts.lineNumbers === false
        ? 'off'
        : opts.lineNumbersFn
          ? opts.lineNumbersFn
          : opts.lineNumbersStart
            ? (n: number) => String(opts.lineNumbersStart! + n - 1)
            : 'on',
    lineDecorationsWidth: blockMode ? 0 : undefined,
    // 括号对着色是 Monaco 特有的,阅读态(colorize)只有一种 punctuation 色。
    // 注意:create 的这个选项**到不了 model**——model 的
    // bracketPairColorizationOptions 在 modelService.createModel 时按**全局**
    // config.editor 计算(默认 enabled:true),编辑器级选项被忽略。曾经块内
    // 传 enabled:false 完全无效,括号一直是 VS Code 的 #0431FA 蓝。真正生效
    // 的是创建后对 model updateOptions(见下)。
    bracketPairColorization: { enabled: !blockMode },
    folding: opts.folding ?? !blockMode,
    minimap: { enabled: false },
    // 浮层(fixedOverflowWidgets)按视口坐标 fixed 定位,contentWidgets.js 只在
    // _fixedOverflowWidgets && allowEditorOverflow 时才用 fixed + 视口坐标;
    // 不开就按编辑器相对坐标 + absolute 定位,会被外层 overflow 裁剪。
    // 刻意**不传** overflowWidgetsDomNode:外挂宿主会触发行文字不绘制的渲染
    // 缺陷(见文件顶部「浮层」注释)。
    fixedOverflowWidgets: true,
    // 补全面板行高:0 会跟编辑器行高走(块内 1.5×字号,行太挤),钉一个
    // 稍宽松的值(28px 起,字号大时随字号放大),列表更透气。
    suggestLineHeight: suggestLineHeightFor(opts.fontSize ?? 13),
    // ---- 补全程显式配置 ----
    // 尤其是 acceptSuggestionOnEnter:'off':Monaco 默认 'on'/smart 会在补全
    // 弹开时抢走 Enter(那是"插入选中项"的语义),而块编辑器的 Enter 是**新建/
    // 提交**。输入半截按 Enter 结果往代码里插了个标识符、块却没提交 —— 这个
    // 冲突此前靠 Esc 兜底掩盖着。
    suggestOnTriggerCharacters: true,
    quickSuggestions: { other: true, comments: false, strings: false },
    wordBasedSuggestions: 'currentDocument',
    suggestSelection: 'first',
    acceptSuggestionOnEnter: 'off',
    acceptSuggestionOnCommitCharacter: true,
    // 补完按 Enter 不应该插入选项(那是快捷键的语义);块提交走键盘层显式
    // 检查 suggestController.model.state === Idle 再放行(见 keyboard 2)。
    hover: { enabled: true, delay: 200 },
    automaticLayout: true,
    scrollBeyondLastLine: !opts.autoHeight,
    // 概览标尺:保留滚动条上的光标位置标记,且与 Obsidian 原生观感一致
    // (2026-11-29 用户两轮反馈:先「少了一点东西」,恢复后「竖条宽一点」)。
    // 2026-10-29 曾整条关掉(lanes=0)以消掉默认 3 lane + border 画出的 14px
    // 空白带;真正碍事的是 border,标尺背景本就透明(minimap 关 + 主题无
    // editorOverviewRulerBackground)。现恢复默认 3 lane + 显示光标 + 无边框:
    // 光标横线走 Full 车道=整条滚动条宽,中间车道装饰(竖条)只占 1/3 宽,
    // 与原生一致;空白带不会回来。搜索命中仍会在正文里高亮,不损失功能。
    overviewRulerLanes: 3,
    hideCursorInOverviewRuler: false,
    overviewRulerBorder: false,
    // 滚动条用 Monaco 自带的(用户 2026-11-21 终版「用 monaco 自带的原生滚动条」
    // ——此前两版(观感仿制/原生代理条带)都被驳回):不传 scrollbar 选项,一切
    // 走 Monaco 默认(需要时浮现、尺寸默认)。仅块内 autoHeight 分支为条带几何
    // 与滚轮透传补充两个功能项,见下方分支。
    smoothScrolling: true,
    cursorBlinking: 'smooth',
    renderWhitespace: 'selection',
    padding: { top: padTop, bottom: padBottom },
    // 语义 token 着色(LSP semanticTokens → 参数名/函数调用等 VS Code 同款颜色)。
    // Monaco standalone 默认关闭,靠编辑器选项写进全局配置激活;没有语义
    // provider 的语言下是纯 no-op(思源侧同款开关,见其 editor/monaco.ts)。
    'semanticHighlighting.enabled': true,
  };
  // ---- 用户编辑器设置覆盖层(settings.json) ----
  // 结构锁死 > 用户设置 > 调用方默认:上面的字面量是"调用方默认",这里整体
  // 覆盖;块内锁死键不在覆盖表里(见 editorSettings.buildEditorOptionOverrides)。
  Object.assign(options, buildEditorOptionOverrides(scope, getEditorSettings()));
  // autoHeight 是结构意图(容器贴内容,滚动无意义),复位掉覆盖层可能给的 true。
  if (opts.autoHeight) {
    options.scrollBeyondLastLine = false;
    // 块内同样不留末列空位(Monaco 默认 scrollBeyondLastColumn:5 会在末列后
    // 留 ~50px 空白,滚到头就是一条空白带——2026-10-24 用户报)。
    options.scrollBeyondLastColumn = 0;
    // 滚轮还给页面:块内编辑器贴内容、自身纵向无溢出,Monaco 默认
    // alwaysConsumeMouseWheel:true 会把滚轮吞掉(页面不动)——关掉后
    // Monaco 滚不动时滚轮透传给外层大纲容器(2026-10-24 用户报)。
    // 横向条尺寸对齐底部条带(CODE_HSCROLL_STRIP),条浮在那 10px 空带里。
    options.scrollbar = { horizontalScrollbarSize: CODE_HSCROLL_STRIP, alwaysConsumeMouseWheel: false };
  }
  // LSP 文档身份:model 绑定到 file:/// uri(applyDoc 同款套路)。同一个 uri
  // 已有存活 model 时复用(视图重挂载),值不同才覆盖。
  if (opts.uri) {
    const target = monaco.Uri.parse(opts.uri);
    let bound = monaco.editor.getModel(target);
    if (!bound || bound.isDisposed()) bound = monaco.editor.createModel(opts.value, opts.language, target);
    else {
      if (bound.getValue() !== opts.value) bound.setValue(opts.value);
      if (bound.getLanguageId() !== opts.language) monaco.editor.setModelLanguage(bound, opts.language);
    }
    options.model = bound;
  }
  // CJK 内容（2026-11-07 用户报）：中文 .txt 的全角标点（，：）被
  // unicodeHighlight 标为「易混淆 ASCII」——中文语境全是误报。默认关歧义
  // 检查,不可见字符仍标（真风险）;调用方显式传 unicodeHighlight 时不覆盖。
  // 快选开关经 lazyMonaco 的配置桥生效（服务 updateValue → 编辑器 updateOptions）。
  options.unicodeHighlight = { ambiguousCharacters: false, ...(options.unicodeHighlight ?? {}) } as never;
  const editor = monaco.editor.create(container, options);
  editorScopes.set(editor, scope);
  // model 级选项(缩进/括号着色)编辑器级到不了,创建后立即套用。
  const modelOverrides = buildModelOverrides(scope, getEditorSettings());
  const model = editor.getModel();
  if (model && Object.keys(modelOverrides).length) model.updateOptions(modelOverrides as never);
  // 块内模式在 MODEL 级关掉括号配对着色(编辑器级选项无效,见上)。
  // 颜色回落到主题规则的 delimiter → --code-punctuation,与阅读态一致。
  // 注意 updateOptions 的入参键名是 bracketColorizationOptions(历史拼写),
  // 只读侧才是 bracketPairColorizationOptions。
  if (blockMode) disableBlockBracketColorization(editor);

  if (opts.autoHeight) {
    const updateHeight = () => {
      // getContentHeight 是 Monaco 自己的内容高度(含内边距,含小数行高)——
      // 比 lineCount×lineHeight 的手工公式稳(公式差 1px 竖向滚动条就现身)。
      container.style.height = `${editor.getContentHeight() + CODE_HSCROLL_STRIP}px`;
    };
    updateHeight();
    editor.onDidChangeModelContent(updateHeight);
    editor.onDidChangeConfiguration(updateHeight);
  }


  if (opts.onSave) {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => opts.onSave?.());
  }
  if (opts.onEscape) {
    editor.addCommand(monaco.KeyCode.Escape, () => opts.onEscape?.());
  }
  if (opts.onChange) {
    const cb = opts.onChange;
    editor.onDidChangeModelContent((e) => {
      const changes = e.changes.map((c) => ({
        range: { startLineNumber: c.range.startLineNumber, endLineNumber: c.range.endLineNumber },
        text: c.text,
      }));
      cb(editor.getValue(), changes);
    });
  }

  installClipboardBridge(container, editor);

  return editor;
}

/**
 * Obsidian/外层会拦截 Ctrl+V/C/X:编辑器持焦时在 capture 阶段接管剪贴板
 * (SiYuan 侧同款修复:拦 keydown 后走 navigator.clipboard + executeEdits)。
 *
 * 抽出来是因为块内代码块的单例也要用同一套逻辑;单例永不 dispose,所以它的
 * listener 只在插件卸载时随 disposeMonaco 一起摘掉,这里统一登记。
 */
const clipboardBridges: Array<{
  editor: monacoNs.editor.IStandaloneCodeEditor;
  handler: (e: KeyboardEvent) => void;
  detach: () => void;
}> = [];

function installClipboardBridge(
  container: HTMLElement,
  editor: monacoNs.editor.IStandaloneCodeEditor,
): void {
  const isEditorFocused = (): boolean => {
    if (editor.hasTextFocus()) return true;
    const active = document.activeElement;
    return !!(active && container.contains(active));
  };
  const doPaste = async (): Promise<void> => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const selection = editor.getSelection();
        if (selection) {
          editor.executeEdits('paste', [{ range: selection, text, forceMoveMarkers: true }]);
          editor.pushUndoStop();
        }
      }
    } catch {
      try { document.execCommand('paste'); } catch { /* 忽略 */ }
    }
  };
  const doCopy = async (cut: boolean): Promise<void> => {
    const selection = editor.getSelection();
    if (!selection || selection.isEmpty()) return;
    const text = editor.getModel()?.getValueInRange(selection) || '';
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      console.warn('[obsidian-logseq] 剪贴板写入失败:', e);
    }
    if (cut) {
      editor.executeEdits('cut', [{ range: selection, text: '', forceMoveMarkers: true }]);
      editor.pushUndoStop();
    }
  };
  const keydownHandler = (e: KeyboardEvent): void => {
    if (!isEditorFocused()) return;
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'v') {
      e.preventDefault();
      e.stopImmediatePropagation();
      void doPaste();
    } else if (key === 'c') {
      e.preventDefault();
      e.stopImmediatePropagation();
      void doCopy(false);
    } else if (key === 'x') {
      e.preventDefault();
      e.stopImmediatePropagation();
      void doCopy(true);
    }
  };
  window.addEventListener('keydown', keydownHandler, true);
  // 外部代码文件 / CodeDoc 的编辑器会随视图关闭而 dispose,监听必须跟着摘,
  // 否则每次开关一个代码页签就多一个指向已死实例的 keydown(它还会去调
  // editor.hasTextFocus())。单例永不 dispose,只有它靠这里的 detach 兜底。
  const detach = (): void => {
    window.removeEventListener('keydown', keydownHandler, true);
    const i = clipboardBridges.findIndex((b) => b.handler === keydownHandler);
    if (i >= 0) clipboardBridges.splice(i, 1);
  };
  editor.onDidDispose(detach);
  clipboardBridges.push({ editor, handler: keydownHandler, detach });
}


// ---------------------------------------------------------------------
// 块内代码块:全局单例(聚焦搬进来,提交搬回池,不销毁)
// ---------------------------------------------------------------------
/**
 * 原来是「聚焦 → createEditor,提交 → dispose」。建一个 Monaco 实例是整个
 * 插件里最贵的一步(初始化 + 布局 + 字体测量),点进每个代码块都要付一遍,
 * 退出还要销毁 —— 反复编辑代码块时这些开销全是白付的。
 *
 * 现在块内代码块共用一个全局实例:
 * - 实例只建一次,停放在 body 下的隐藏「池」里(.lgp-monaco-pool);
 * - 聚焦时把它的容器(root)搬进该块的 .lgp-code-editor-host,提交后搬回池里,
 *   **不销毁** —— 之后点进任何代码块都只是搬 DOM + setValue + layout;
 * - 单例只能服务一个块。分栏里两个视图同时聚焦代码块时,后挂载的一方**抢占**:
 *   先回调上一个占用者的 onPreempt(让它提交并还原 DOM),再搬走容器。
 *   抢占发生在新内容 setValue **之前**,所以上一个块读到的仍是自己的文本。
 *
 * 外部代码文件 / CodeDoc / 混合视图仍是各自独立的实例(它们同时存在且长驻),
 * 只有块内这一条路径走单例。
 */
interface SharedBlockEditor {
  editor: monacoNs.editor.IStandaloneCodeEditor;
  /** Monaco 的容器:在池与目标 host 之间搬移(Monaco 只认这一个节点) */
  root: HTMLElement;
  /** 当前占用者被抢占时的处理;null = 空闲 */
  lease: { onPreempt: (() => void) | null; lease: SharedBlockLease } | null;
  /** Esc 命令只能 addCommand 一次,回调经这个 ctx 每次挂载换 */
  esc: { onEscape?: () => void };
  /** 原子块边界导航(↑首行/↓末行/←偏移0/→文末),回调经这个 ctx 每次挂载换 */
  edge: { onEdgeNav?: (dir: 'up' | 'down' | 'left' | 'right', goalX: number | null) => boolean };
  /** autoHeight 的上下内边距:每次挂载按宿主字号重算 */
  pad: { top: number; bottom: number };
  /**
   * 写入当前块内容并按需切换 model。
   * `uri` 给了就换成带该 uri 的 model(语言服务按路径定位文档,所以块内代码块
   * 用"宿主笔记同目录的虚拟文件"当身份,见 codeBlockEdit);没给就原地 setValue
   * (语言不可能有 LSP,或 LSP 关闭时)。
   */
  applyDoc(value: string, language: string, uri?: string): void;
  /** dispose 当前 model(带 uri 的虚拟文档不可复用,归还时清掉) */
  disposeModel(): void;
  /** 卸载时摘掉滚动监听(单例常驻,只在 disposeMonaco 时调) */
  detachScroll: () => void;
}

let sharedBlock: SharedBlockEditor | null = null;
let sharedPool: HTMLElement | null = null;

/**
 * 停放容器:在屏幕外保持真实尺寸(600×200)。
 * 不用 display:none —— 尺寸为 0 时 Monaco 的内部布局算不出来,搬出后需要更多
 * 次 layout 才稳定;visibility:hidden 既不可见也保留盒模型。
 */
function getSharedPool(): HTMLElement {
  if (sharedPool?.isConnected) return sharedPool;
  const el = document.createElement('div');
  el.className = 'lgp-monaco-pool';
  document.body.appendChild(el);
  sharedPool = el;
  return el;
}

function ensureSharedBlockEditor(): SharedBlockEditor {
  if (sharedBlock) return sharedBlock;
  const root = document.createElement('div');
  root.className = 'lgp-monaco-root';
  getSharedPool().appendChild(root);
  const esc: { onEscape?: () => void } = {};
  const edge: { onEdgeNav?: (dir: 'up' | 'down' | 'left' | 'right', goalX: number | null) => boolean } = {};
  const pad = { top: 8, bottom: 8 };
  const options: monacoNs.editor.IStandaloneEditorConstructionOptions = {
    value: '',
    language: 'plaintext',
    theme: currentMonacoTheme(),
    // 与 createEditor 同款:语义 token 着色开关(块内代码块也接 LSP,见 codeBlockEdit)
    'semanticHighlighting.enabled': true,
    // 块内形态(与 createEditor 的 blockMode 同套参数):无行号、折叠槽清零、
    // 无 minimap、关括号彩虹 —— 都要和阅读态 colorize 的输出对齐。
    lineNumbers: 'off',
    lineDecorationsWidth: 0,
    folding: false,
    minimap: { enabled: false },
    wordWrap: 'off',
    bracketPairColorization: { enabled: false },
    // 块内没有 overview ruler 的消费者(诊断角标只有 LSP markers,阅读态也
    // 不渲染它)——留着会在竖向滚动条右侧占一条空白车道(2026-10-24 用户报)。
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    // 不传 overflowWidgetsDomNode(浮层留编辑器内,见文件顶部注释)
    fixedOverflowWidgets: true,
    suggestLineHeight: suggestLineHeightFor(13),
    automaticLayout: true,
    scrollBeyondLastLine: false,
    // 滚到最右不留 5 列空位(Monaco 默认 scrollBeyondLastColumn:5 会在末列后
    // 留 ~50px 空白,滚到头就是一条空白带——2026-10-24 用户报)
    scrollBeyondLastColumn: 0,
    // 滚轮还给页面(同 createEditor autoHeight 分支的论证);横向滚动条
    // 尺寸与静态阅读态细条一致。滚动条本体用 Monaco 自带(2026-11-21 终版)。
    scrollbar: { horizontalScrollbarSize: CODE_HSCROLL_STRIP, alwaysConsumeMouseWheel: false },
    smoothScrolling: true,
    cursorBlinking: 'smooth',
    renderWhitespace: 'selection',
    padding: { top: pad.top, bottom: pad.bottom },
  };
  // 用户设置覆盖层:block 作用域只含字体/光标/渲染/补全键,上面的锁死键
  // (行号/折叠/minimap/换行/括号色)不在覆盖表里,不会被穿透。
  Object.assign(options, buildEditorOptionOverrides('block', getEditorSettings()));
  // CJK 内容:块内同样关歧义检查（同 createEditor 处注释;快选经配置桥生效）
  options.unicodeHighlight = { ambiguousCharacters: false, ...(options.unicodeHighlight ?? {}) } as never;
  const editor = monaco.editor.create(root, options);
  editorScopes.set(editor, 'block');
  // e2e/诊断句柄(与 codeBlockEdit 的 __lgEditor 同级):页面侧直接调
  // monaco 静态 API(如 setModelMarkers)复现 markers 重建等场景。
  (root as HTMLElement & { __lgMonaco?: unknown }).__lgMonaco = monaco;
  disableBlockBracketColorization(editor);
  editor.addCommand(monaco.KeyCode.Escape, () => esc.onEscape?.());
  // 原子块边界导航(思源 verticalNavigation 原子语义,2026-10-26):↑ 首行 /
  // ↓ 末行 / ← 偏移 0 / → 文档末 → 交由宿主退出代码块;preventDefault 拦下
  // Monaco 自己的光标移动。补全面板打开时箭头归它,不抢。上下方向携带
  // 光标视口 X(goalX),与 CM 跨块导航的列保持同机制。
  editor.onKeyDown((e) => {
    const cb = edge.onEdgeNav;
    if (!cb) return;
    const dir =
      e.keyCode === monaco.KeyCode.UpArrow ? 'up' :
      e.keyCode === monaco.KeyCode.DownArrow ? 'down' :
      e.keyCode === monaco.KeyCode.LeftArrow ? 'left' :
      e.keyCode === monaco.KeyCode.RightArrow ? 'right' : null;
    if (!dir) return;
    if (root.querySelector('.suggest-widget.visible')) return;
    const pos = editor.getPosition();
    const model = editor.getModel();
    if (!pos || !model) return;
    let atEdge = false;
    let goalX: number | null = null;
    if (dir === 'up') atEdge = pos.lineNumber === 1;
    else if (dir === 'down') atEdge = pos.lineNumber === model.getLineCount();
    else if (dir === 'left') atEdge = model.getOffsetAt(pos) === 0;
    else atEdge = model.getOffsetAt(pos) === model.getValueLength();
    if (!atEdge) return;
    if (dir === 'up' || dir === 'down') {
      const svp = editor.getScrolledVisiblePosition(pos);
      const rect = editor.getDomNode()?.getBoundingClientRect();
      if (svp && rect) goalX = svp.left + rect.left;
    }
    if (cb(dir, goalX)) e.preventDefault();
  });
  // 高度自适应容器(块内永远 autoHeight):root 就是被搬来搬去的那个节点,
  // 高度写在它身上,搬进 host 后盒子自然跟着内容长高。
  const updateHeight = (): void => {
    // getContentHeight + 条带:见上方 autoHeight 分支的论证
    root.style.height = `${editor.getContentHeight() + CODE_HSCROLL_STRIP}px`;
  };
  updateHeight();
  editor.onDidChangeModelContent(updateHeight);
  editor.onDidChangeConfiguration(updateHeight);
  installClipboardBridge(root, editor);
  // 滚动即收起补全。块内编辑器的高度贴着内容、自身从不滚动 —— 滚的是外层
  // 大纲容器(.block-editor-scroller),而 fixedOverflowWidgets 让浮层按
  // **视口坐标**定位,Monaco 只在编辑器自己滚动时才重算,外层滚动它感知不到:
  // 实测滚动 240px 后浮层仍停在 687,而代码块底边已到 553,补全框脱锚悬在
  // 半空、与代码脱节(看着就是"跑位/被遮挡")。补全面板里的滚轮被它自己
  // 吃掉,不会误触发这里的收起。
  const onScroll = (ev?: Event): void => {
    // **只认外层容器的滚动**。Monaco 的隐藏 textarea(光标输入区)每次按键都会
    // scrollIntoView,冒出 target=INPUTAREA 的 scroll 事件;它冒泡到 window 就被
    // 这里的 capture 监听抓到,于是刚弹出的补全被自己的 hideSuggestWidget 掐掉
    // (实测:输入一个字符伴随 3 次 TEXTAREA scroll)。补全面板自己的滚轮在
    // body 下的浮层宿主里,不会命中这个条件,浏览候选项不受影响。
    try {
      const t = ev?.target;
      if (t instanceof Element && t.closest('.monaco-editor')) return;
    } catch {
      /* target 取不到就按外层滚动处理 */
    }
    try {
      editor.trigger('lgp-scroll', 'hideSuggestWidget', null);
    } catch {
      /* 无补全时命令不存在,忽略 */
    }
    // hover 浮层(fixed 定位)同样会随外层滚动脱锚;Monaco 没有对应的公开
    // 命令,直接把元素收起来(下次显示时它会自己设回 visible,不会永久隐藏)。
    const dom = editor.getDomNode();
    if (!dom) return;
    for (const el of dom.querySelectorAll<HTMLElement>('.monaco-hover')) {
      if (el.style.visibility !== 'hidden') el.style.visibility = 'hidden';
    }
  };
  // scroll 不冒泡,capture 阶段才能在 window 上收到后代容器的滚动。
  window.addEventListener('scroll', onScroll, true);
  sharedBlock = {
    editor,
    root,
    lease: null,
    esc,
    edge,
    pad,
    applyDoc: (value, language, uri) => {
      const prev = editor.getModel();
      if (!uri) {
        if (prev && prev.isDisposed() === false) {
          // 同一个默认 model 反复用:撤销栈按块独立,每次挂载是新的编辑会话
          editor.setValue(value);
          monaco.editor.setModelLanguage(prev, language);
        } else {
          const m = editor.getModel() ?? monaco.editor.createModel(value, language);
          editor.setModel(m);
        }
        return;
      }
      const target = monaco.Uri.parse(uri);
      const existing = monaco.editor.getModel(target);
      const next = existing && !existing.isDisposed() ? existing : monaco.editor.createModel(value, language, target);
      if (next.getValue() !== value) next.setValue(value);
      editor.setModel(next);
    },
    disposeModel: () => {
      const m = editor.getModel();
      if (!m) return;
      editor.setModel(monaco.editor.createModel('', 'plaintext'));
      try {
        m.dispose();
      } catch {
        /* 已销毁 */
      }
    },
    detachScroll: () => window.removeEventListener('scroll', onScroll, true),
  };
  return sharedBlock;
}

export interface SharedMountOpts {
  value: string;
  language: string;
  /** 带身份标识的虚拟文档路径(file:/// 形式);给了就切到该 model,不给原地 setValue */
  uri?: string;
  fontSize?: number;
  fontFamily?: string;
  lineHeight?: number;
  vPadding?: number;
  onEscape?: () => void;
  /** 被另一个块抢占时的处理(通常是让当前宿主提交编辑) */
  onPreempt?: () => void;
  /** 原子块边界导航:返回 true = 已退出代码块(调用方 preventDefault) */
  onEdgeNav?: (dir: 'up' | 'down' | 'left' | 'right', goalX: number | null) => boolean;
}

/**
 * 一次挂载的租约。只有持有者 `release()` 才真的归还 —— 视图 A 的重渲染路径
 * 清自己的 stale handle 时,不会把已经属于视图 B 的实例搬回池里。
 */
export interface SharedBlockLease {
  editor: monacoNs.editor.IStandaloneCodeEditor;
  release(): void;
}

/** 把单例搬进 `container` 并按块配置。 */
export function mountSharedBlockEditor(
  container: HTMLElement,
  opts: SharedMountOpts,
): SharedBlockLease {
  const s = ensureSharedBlockEditor();
  // 抢占:先让上一个占用者落地(它自己会走 releaseSharedBlockEditor,不会
  // 递归回到这里 —— lease 已经摘掉了)。
  if (s.lease) {
    const prev = s.lease;
    s.lease = null;
    try {
      prev.onPreempt?.();
    } catch (e) {
      console.warn('[obsidian-logseq] 代码块编辑器抢占失败:', e);
    }
  }
  void registerTmGrammarForMonaco(opts.language).catch(() => {});
  container.appendChild(s.root); // 池 → 目标 host
  s.pad.top = opts.vPadding ?? 8;
  s.pad.bottom = opts.vPadding ?? 8;
  s.esc.onEscape = opts.onEscape;
  s.edge.onEdgeNav = opts.onEdgeNav;
  s.editor.updateOptions({
    fontSize: opts.fontSize ?? 13,
    ...(opts.fontFamily ? { fontFamily: opts.fontFamily } : {}),
    ...(opts.lineHeight ? { lineHeight: opts.lineHeight } : {}),
    // 补全面板行高跟字号走(与 createEditor 同一出处,见 suggestLineHeightFor)
    suggestLineHeight: suggestLineHeightFor(opts.fontSize ?? 13),
    padding: { top: s.pad.top, bottom: s.pad.bottom },
  });
  s.applyDoc(opts.value, opts.language, opts.uri);
  const lease: SharedBlockLease = {
    editor: s.editor,
    release: () => {
      // 已被抢占(别的块拿到了租约)→ 这次归还作废,不能把人家的编辑器搬走
      if (sharedBlock?.lease !== s.lease) return;
      s.lease = null; // 归还路径不触发 onPreempt
      s.esc.onEscape = undefined;
      s.edge.onEdgeNav = undefined;
      // 归还时把这块的 model dispose 掉:换了 uri 的 model 不可复用,留着只会
      // 在 monaco.editor.getModel(uri) 里堆积(每个块一个,没人回收)。
      s.disposeModel();
      const pool = getSharedPool();
      if (s.root.parentElement !== pool) pool.appendChild(s.root);
    },
  };
  s.lease = { onPreempt: opts.onPreempt ?? null, lease };
  // 容器换了父节点,尺寸可能变:显式 layout 一次(automaticLayout 的
  // ResizeObserver 也会触发,但那一帧是异步的,首屏会闪一下旧宽度)。
  s.editor.layout();
  return lease;
}

/** 单例是否已被某个块占用(e2e/诊断用)。 */
export function sharedBlockEditorBusy(): boolean {
  return !!sharedBlock?.lease;
}

/**
 * 启动预热:提前把单例建好,省掉「第一次点进代码块」那一下创建成本。
 * 由设置项控制(默认关 —— 启动时多建一个编辑器是有代价的,交给用户决定)。
 */
export function warmUpSharedBlockEditor(plugin: MonacoPluginHost): void {
  setupMonaco(plugin);
  try {
    ensureSharedBlockEditor();
  } catch (e) {
    console.warn('[obsidian-logseq] 预建代码块编辑器失败:', e);
  }
}

// 全局清理(onunload 时调用)
export function disposeMonaco(): void {
  initialized = false;
  // 旧版本曾把浮层宿主(.lgp-monaco-overflow)挂在 body 上:热重载后会留尸体,
  // 这里顺手清掉(新版已不再创建,此清理保留一个版本周期)。
  document.querySelectorAll('.lgp-monaco-overflow').forEach((el) => el.remove());
  for (const b of [...clipboardBridges]) b.detach();
  if (sharedBlock) {
    sharedBlock.detachScroll();
    try {
      sharedBlock.editor.getModel()?.dispose();
    } catch {
      /* ignore */
    }
    try {
      sharedBlock.editor.dispose();
    } catch {
      /* ignore */
    }
    sharedBlock.root.remove();
    sharedBlock = null;
  }
  sharedPool?.remove();
  sharedPool = null;
  // 滚动条样式类是我们挂在 body 上的(设置项):卸载时摘掉,别把门外的
  // Monaco 实例也带上插件的样式。
  document.body.classList.remove(NATIVE_SCROLLBAR_CLASS);
}

/**
 * 右侧滚动条外观(2026-11-24 用户):monaco.css 里那条「细圆角 + 半透明」的
 * 美化规则是无条件全局生效的,设置里要能切回 Monaco 原生默认 ——
 * 用一个 body 级类把覆盖规则打开(monaco.css 里 body.<class> 一段)。
 *
 * 纯 CSS 开关,不碰编辑器实例:改完无需重建编辑器,也不影响滚动行为。
 */
export function applyScrollbarStyle(): void {
  const native = getEditorSettings().scrollbarStyle === 'native';
  document.body.classList.toggle(NATIVE_SCROLLBAR_CLASS, native);
}

/**
 * 用户编辑器设置(settings.json)变化后即时生效:对所有活着的编辑器实例
 * 按作用域重放覆盖表(取代旧的一次性 applyMinimapSetting —— 它全仓零调用,
 * 且只会一个键;这里一条管道覆盖全部用户键)。
 *
 * - 字号哨兵(0)时覆盖表不出 fontSize,各编辑器保持自己的现值 —— 与
 *   createEditor 的「调用方默认」路径完全一致,重开文件/重载后外观不变;
 * - block 作用域:覆盖表只含字体/光标/渲染/补全键,锁死键(行号/折叠/minimap/
 *   换行)不在表里,updateOptions 是部分更新,碰不到它们。
 */
export function applyEditorSettings(): void {
  const s = getEditorSettings();
  // 滚动条外观是 CSS 开关(body 类),与编辑器实例无关,先落它。
  applyScrollbarStyle();
  for (const ed of monaco.editor.getEditors()) {
    const scope = editorScopes.get(ed) ?? 'file';
    ed.updateOptions(buildEditorOptionOverrides(scope, s) as unknown as monacoNs.editor.IEditorOptions);
    // 补全面板行高跟字号联动:在 updateOptions **之后**读字号,用户改了字号
    // 这里拿到的就是新值;哨兵时以编辑器当前字号为基准。
    ed.updateOptions({
      suggestLineHeight: suggestLineHeightFor(
        effectiveFontSize(ed.getOption(monaco.editor.EditorOption.fontSize)),
      ),
    });
    if (scope === 'block') {
      // 块内当前 model 若是挂载时新建的(uri 虚拟文档),model 级的括号配对
      // 默认跟全局 config(开),这里再按一次关 —— 幂等,与创建路径一致。
      disableBlockBracketColorization(ed);
    }
    // model 级选项(缩进/括号着色)编辑器级到不了,单独重放;block 作用域
    // 的 buildModelOverrides 返回空表,块内 model 不动。
    const mo = buildModelOverrides(scope, s);
    if (Object.keys(mo).length) ed.getModel()?.updateOptions(mo as never);
  }
}

export { initialized };
