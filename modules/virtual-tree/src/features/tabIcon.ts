/**
 * 编辑器标签页上的主题文件图标(虚拟文档树打开的库外文件)。
 *
 * 树行图标走 iconForEntry;标签页的机制不同:Obsidian 用 view.getIcon() 的
 * lucide id 渲染 tabHeaderInnerIconEl,塞不进自定义 SVG。所以打开外部文件后
 * 直接替换该元素内容——但只在图标主题真给了图标时(否则保留原 lucide 图标)。
 *
 * 标签页头会随布局变化重建/被 setIcon 重设,主题图标会丢:每次 workspace
 * 'layout-change' 对标记过的 leaf 重应用,靠 marker 元素(.lgp-tab-theme-icon)
 * 存在与否判断要不要补——setIcon 重设内容会清掉 marker 元素,重建则是全新
 * 元素,两种丢法都会被下一次重应用接住。
 */
import { setIcon, TFile } from 'obsidian';
import { decideIcon, EXT_ICON_CLASS } from './iconTheme';

/** 标签页图标占位元素类名(marker + 样式钩子)。 */
export const TAB_THEME_ICON_CLASS = 'lgp-tab-theme-icon';

/** Custom file-backed views that own their tab icon; never apply a file icon. */
const PRESERVE_TAB_ICON_VIEW_TYPES = new Set(['tine-outline-editor-view']);

function hasOwnTabIcon(view: unknown): boolean {
  const type = (view as { getViewType?: () => string } | null | undefined)?.getViewType?.();
  return Boolean(type && PRESERVE_TAB_ICON_VIEW_TYPES.has(type));
}

interface TabIconInfo {
  /** 文件全名(含扩展名);主题按末两段目录/文件名规则 + 扩展名匹配。 */
  name: string;
  /** 挂载内相对路径,让主题的目录作用域文件名规则能命中;缺省退回 name。 */
  rel?: string;
}

interface LeafLike {
  __lgTabIconInfo?: TabIconInfo;
  tabHeaderInnerIconEl?: HTMLElement;
  containerEl?: HTMLElement | null;
  /** TextFileView.dirty(原生未保存)/BlockEditorView.externalDirty(库外编辑未落盘)。 */
  view?: { dirty?: boolean; externalDirty?: boolean; getIcon?: () => string; getViewType?: () => string } | null;
}

/**
 * 左右侧栏面板(反向链接/出链/大纲等)的 view 也常带 `file` 指向当前笔记，
 * 但它们不是「文件标签页」，不能套用 markdown 文件图标——否则侧栏第一个
 * 反向链接标签会被画成 markdown 的 M↓ 图标(用户实报)。与 material-icon-theme
 * 的 syncTabIcons 守卫保持一致：只处理主编辑区(.mod-root)里的 leaf。
 */
function isSidebarLeaf(leaf: LeafLike): boolean {
  return Boolean(leaf.containerEl?.closest?.('.mod-right-split, .mod-left-split'));
}

/** 打开外部文件后调用:把这个 leaf 的标签页图标标记为主题图标候选。 */
export function markLeafTabIcon(leaf: unknown, info: TabIconInfo): void {
  (leaf as LeafLike).__lgTabIconInfo = info;
}

/**
 * 全量自动标记(2026-11-21 用户「标签页文件图标应该显示 material 图标」):
 * 凡视图带文件的 leaf(原生 markdown / 块编辑器 / 库内外代码文件等)一律
 * 覆写候选信息——鸭式探测,不 import 其他模块。带文件的叶**每次都覆写**
 * (同叶换文件后旧信息会被自动纠正);视图不带文件的叶清除候选(避免同叶
 * 切到面板后旧文件图标残留)。主题不认识的文件仍保留 Obsidian 原图标。
 */
export function autoMarkFileTabIcons(leaves: unknown[]): void {
  for (const leaf of leaves) {
    const l = leaf as LeafLike & {
      view?: {
        file?: unknown;
        abs?: unknown;
        fileName?: unknown;
        file_path?: unknown;
      } | null;
    };
    const v = l.view;
    // 侧栏面板不算文件标签页：清掉候选标记，避免被贴成当前笔记的 md 图标；
    // Tine 等自带标签图标的视图同理，不能被文件图标覆盖（否则切标签时图标跳变）。
    if (isSidebarLeaf(l as LeafLike) || hasOwnTabIcon(v)) {
      delete l.__lgTabIconInfo;
      continue;
    }
    let info: TabIconInfo | null = null;
    if (v?.file instanceof TFile) {
      info = { name: v.file.name, rel: v.file.path };
    } else if (v && typeof v.fileName === 'string' && v.fileName && typeof v.abs === 'string' && v.abs) {
      // 库外/库内代码文件视图(ExternalCodeView):abs 可能在库外,直接给主题
      info = { name: v.fileName, rel: v.abs };
    } else if (v && typeof v.file_path === 'string' && v.file_path) {
      const name = v.file_path.split(/[\\/]/).pop() ?? v.file_path;
      info = { name, rel: v.file_path };
    }
    if (info) l.__lgTabIconInfo = info;
    else delete l.__lgTabIconInfo;
  }
}

/**
 * 对标记过的 leaf 逐个应用主题图标;主题没给图标(未装主题/不认识的文件)
 * 时不动 Obsidian 原图标。返回实际(重新)应用的数量,供探针断言。
 */
export function applyMarkedTabIcons(app: unknown, leaves: unknown[]): number {
  let applied = 0;
  for (const leaf of leaves) {
    const l = leaf as LeafLike;
    const iconEl = l.tabHeaderInnerIconEl;
    if (!iconEl) continue;
    if (isSidebarLeaf(l) || hasOwnTabIcon(l.view)) {
      // 已被误贴过的侧栏/自带图标视图就地还原成 Obsidian 原生图标(getIcon())。
      if (iconEl.querySelector(`.${TAB_THEME_ICON_CLASS}`)) {
        iconEl.empty();
        const icon = l.view?.getIcon?.();
        setIcon(iconEl, typeof icon === 'string' && icon ? icon : 'file');
      }
      continue;
    }
    const info = l.__lgTabIconInfo;
    if (!info) continue;
    // 视图有未保存改动时 Obsidian 会把图标换成修改标记(铅笔),此时绝不能
    // 重应用主题图标盖掉它——否则"修改图标标记"永远看不见(实测报告)。
    if (l.view?.dirty === true || l.view?.externalDirty === true) continue;
    // marker 元素还在 = 当前 DOM 已是我们的主题图标,跳过
    if (iconEl.querySelector(`.${TAB_THEME_ICON_CLASS}`)) continue;
    const decision = decideIcon(app, {
      name: info.name,
      isDir: false,
      rel: info.rel || info.name,
      fallback: '',
    });
    if (!decision.themed) continue;
    const holder = document.createElement('span');
    holder.className = TAB_THEME_ICON_CLASS;
    if (decision.dataUri) {
      // 扩展市场图标主题:SVG 以 data URI 存储,<img> 渲染(同树行)
      const img = document.createElement('img');
      img.className = EXT_ICON_CLASS;
      img.src = decision.dataUri;
      img.alt = '';
      holder.appendChild(img);
    } else if (decision.svg) {
      holder.innerHTML = decision.svg;
    } else {
      continue;
    }
    iconEl.empty();
    iconEl.appendChild(holder);
    applied++;
  }
  return applied;
}
