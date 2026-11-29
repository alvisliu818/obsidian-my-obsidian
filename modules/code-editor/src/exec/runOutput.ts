/**
 * 代码块输出面板的富文本解析。
 *
 * Python 侧的 matplotlib 钩子把 figure 以 `<<<LGP_IMAGE:data:image/png;base64,...>>>`
 * 写进 stdout（见 pythonPlotHook.ts）。这段文本不能直接给用户看，面板要把它
 * 换成 <img>。解析是纯函数，便于单测；DOM 落地单独放一个函数。
 */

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

/**
 * 把原始输出写进 .lgp-cb-run__output。没有图片时走 textContent（保留原性能
 * 与用户选择），有图片才重建子树挂 <img>。
 */
export function appendRunOutput(el: HTMLElement, raw: string, emptyText = ''): void {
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
    img.alt = '代码输出图像';
    el.appendChild(img);
    hasContent = true;
  }
  if (!hasContent && emptyText) el.textContent = emptyText;
}
