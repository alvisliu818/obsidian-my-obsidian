/**
 * 代码块输出面板的富文本解析 + 图片缩放。
 *
 * Python 侧的 matplotlib 钩子把 figure 以 `<<<LGP_IMAGE:data:image/png;base64,...>>>`
 * 写进 stdout（见 pythonPlotHook.ts）。这段文本不能直接给用户看，面板要把它
 * 换成 <img>。解析是纯函数，便于单测；DOM 落地单独放一个函数。
 */

import { getEditorSettings } from '../editor/editorSettings';

export type RunOutputPart =
  | { kind: 'text'; text: string }
  | { kind: 'image'; src: string };

/** base64 里只有 A-Za-z0-9+/=，data URI 不会含 '>'，哨兵可以安全闭合。 */
const IMAGE_MARKER_RE = /<<<LGP_IMAGE:(data:image\/[A-Za-z0-9+;/,=.-]+)>>>/g;
const HAS_IMAGE_MARKER = /<<<LGP_IMAGE:data:image\//;

export function parseRunOutput(raw: string): RunOutputPart[] {
  const parts: RunOutputPart[] = [];
  let last = 0;
  IMAGE_MARKER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMAGE_MARKER_RE.exec(raw)) !== null) {
    if (match.index > last) parts.push({ kind: 'text', text: raw.slice(last, match.index) });
    parts.push({ kind: 'image', src: match[1] });
    last = match.index + match[0].length;
  }
  if (last < raw.length) parts.push({ kind: 'text', text: raw.slice(last) });
  return parts;
}

/** 复制输出时使用的纯文本视图：只丢掉图片哨兵，保留前后换行。 */
export function stripRunImages(raw: string): string {
  return parseRunOutput(raw)
    .filter((part): part is Extract<RunOutputPart, { kind: 'text' }> => part.kind === 'text')
    .map((part) => part.text)
    .join('');
}

/** 按设置把输出面板设成「自适应（不滚动）」或「限高（超出滚动）」。 */
export function applyRunOutputStyle(el: HTMLElement): void {
  const s = getEditorSettings();
  if (s.runOutputHeightMode === 'auto') {
    el.style.maxHeight = 'none';
    el.style.overflow = 'visible';
  } else {
    el.style.maxHeight = `${Math.max(80, s.runOutputMaxHeight)}px`;
    el.style.overflow = 'auto';
  }
}

/** 设置改动后即时刷新所有已打开的输出面板（两侧运行面板共用同一 class）。 */
export function refreshRunOutputStyles(): void {
  document.querySelectorAll<HTMLElement>('.lgp-cb-run__output').forEach(applyRunOutputStyle);
}

/** 图片点开后的缩放浮层：滚轮缩放、拖拽平移、Esc / 点背景关闭。 */
function openImageLightbox(src: string): void {
  document.querySelector('.lgp-cb-run__lightbox')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'lgp-cb-run__lightbox';

  const bar = document.createElement('div');
  bar.className = 'lgp-cb-run__lightbox-bar';
  const label = document.createElement('span');
  label.className = 'lgp-cb-run__lightbox-zoom';
  const mkBtn = (text: string, title: string, fn: () => void): HTMLElement => {
    const b = document.createElement('span');
    b.className = 'lgp-cb-run__lightbox-btn';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      fn();
    });
    return b;
  };
  const stage = document.createElement('div');
  stage.className = 'lgp-cb-run__lightbox-stage';
  const img = document.createElement('img');
  img.src = src;
  img.alt = '代码输出图像（放大）';
  stage.appendChild(img);

  let scale = 1;
  let tx = 0;
  let ty = 0;
  const apply = (): void => {
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    label.textContent = `${Math.round(scale * 100)}%`;
  };
  const zoom = (factor: number): void => {
    scale = Math.min(8, Math.max(0.1, scale * factor));
    apply();
  };
  bar.appendChild(mkBtn('−', '缩小', () => zoom(1 / 1.2)));
  bar.appendChild(label);
  bar.appendChild(mkBtn('+', '放大', () => zoom(1.2)));
  bar.appendChild(mkBtn('1:1', '还原', () => { scale = 1; tx = 0; ty = 0; apply(); }));
  bar.appendChild(mkBtn('✕', '关闭', () => overlay.remove()));
  overlay.appendChild(bar);
  overlay.appendChild(stage);
  apply();

  img.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    zoom(ev.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  let drag: { x: number; y: number; tx: number; ty: number } | null = null;
  stage.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0) return;
    drag = { x: ev.clientX, y: ev.clientY, tx, ty };
    ev.preventDefault();
  });
  const onMove = (ev: MouseEvent): void => {
    if (!drag) return;
    tx = drag.tx + ev.clientX - drag.x;
    ty = drag.ty + ev.clientY - drag.y;
    apply();
  };
  const onUp = (): void => { drag = null; };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay || ev.target === stage) overlay.remove();
  });

  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    overlay.remove();
  };
  document.addEventListener('keydown', onKey, true);
  const cleanup = (): void => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.removeEventListener('keydown', onKey, true);
  };
  // overlay.remove() 后由 MutationObserver 兜底摘监听；浮层存活期监听器数量恒为 1。
  const observer = new MutationObserver(() => {
    if (!overlay.isConnected) { cleanup(); observer.disconnect(); }
  });
  observer.observe(document.body, { childList: true });
  document.body.appendChild(overlay);
}

/**
 * 把原始输出写进 .lgp-cb-run__output。没有图片时走 textContent（保留原性能
 * 与用户选择），有图片才重建子树挂 <img>。
 */
export function appendRunOutput(el: HTMLElement, raw: string, emptyText = ''): void {
  applyRunOutputStyle(el);
  if (!HAS_IMAGE_MARKER.test(raw)) {
    el.textContent = raw || emptyText;
    return;
  }
  el.textContent = '';
  let hasContent = false;
  for (const part of parseRunOutput(raw)) {
    if (part.kind === 'text') {
      if (part.text) {
        el.appendChild(document.createTextNode(part.text));
        hasContent = true;
      }
      continue;
    }
    const img = document.createElement('img');
    img.className = 'lgp-cb-run__img';
    img.src = part.src;
    img.alt = '代码输出图像（点击放大）';
    img.title = '点击放大 / 滚轮缩放';
    img.addEventListener('click', () => openImageLightbox(part.src));
    el.appendChild(img);
    hasContent = true;
  }
  if (!hasContent && emptyText) el.textContent = emptyText;
}
