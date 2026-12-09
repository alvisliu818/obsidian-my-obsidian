/**
 * Word annotation layer for the native ProseMirror docx editor.
 *
 * This mirrors the siyuan-virtual-tree Office annotation UX:
 *   select text -> floating "标注" -> write a note -> colored overlay stays
 *   in the document -> right panel lists / jumps / edits / deletes annotations.
 *
 * Highlights are absolutely positioned overlays, never ProseMirror marks, so
 * saving the .docx cannot include annotation DOM in the document body.
 */
import { Notice } from "obsidian";
import {
  ANNOTATION_COLORS,
  DocxAnnotation,
  DocxAnnotationColor,
  newDocxAnnotationId,
  normalizeAnnotationColor,
} from "./docx-annotation-format";
import { DocxAnnotationStore } from "./docx-annotation-store";

interface DocxAnnotationsOptions {
  store: DocxAnnotationStore;
  /** Flex column that holds the editor and the right annotation panel. */
  host: HTMLElement;
  /** The scrolling editor container; absolute highlight layer lives here. */
  editorHost: HTMLElement;
  /** ProseMirror's content DOM. */
  root: HTMLElement;
  onCountChange?: (count: number) => void;
}

interface SelectionInfo {
  quote: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  rect: DOMRect;
}

function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function norm(value: string): string {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return "";
  }
}

export class DocxAnnotations {
  private readonly store: DocxAnnotationStore;
  private readonly host: HTMLElement;
  private readonly editorHost: HTMLElement;
  private readonly root: HTMLElement;
  private readonly onCountChange?: (count: number) => void;

  private annotations: DocxAnnotation[] = [];
  private panel: HTMLElement;
  private listEl: HTMLElement;
  private countEl: HTMLElement;
  private bubble: HTMLElement;
  private layer: HTMLElement;
  private composer: HTMLElement | null = null;
  private popover: HTMLElement | null = null;
  private pending: SelectionInfo | null = null;
  private panelOpen = false;
  private disposed = false;
  private saving = false;
  private renderTimer = 0;
  private selectionTimer = 0;
  private resizeObserver: ResizeObserver | null = null;

  private readonly onSelectionChange = () => {
    if (this.disposed) return;
    window.clearTimeout(this.selectionTimer);
    this.selectionTimer = window.setTimeout(() => this.refreshSelection(), 30);
  };

  private readonly onDocMouseDown = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (this.composer && !this.composer.contains(target)) this.closeComposer();
    if (this.popover && !this.popover.contains(target)) this.closePopover();
    if (this.bubble && !this.bubble.contains(target)) this.hideBubble();
  };

  private readonly onScroll = () => {
    this.hideBubble();
    this.closePopover();
    this.scheduleRender();
  };

  private readonly onResize = () => this.scheduleRender();
  private readonly onInput = () => this.scheduleRender();

  constructor(options: DocxAnnotationsOptions) {
    this.store = options.store;
    this.host = options.host;
    this.editorHost = options.editorHost;
    this.root = options.root;
    this.onCountChange = options.onCountChange;

    this.panel = document.createElement("aside");
    this.panel.className = "docx-ann-panel docx-ann-panel--hidden";
    this.panel.innerHTML = `
      <div class="docx-ann-panel__head">
        <span class="docx-ann-panel__title">标注 <span class="docx-ann-panel__count">0</span></span>
        <span class="docx-ann-panel__spacer"></span>
        <button class="docx-ann-btn" data-act="doc" title="打开这个文件的标注文档">文档</button>
        <button class="docx-ann-btn" data-act="reload" title="从标注文档重新读取">刷新</button>
        <button class="docx-ann-btn" data-act="close" title="收起标注栏">×</button>
      </div>
      <div class="docx-ann-panel__hint">选中正文文字后点「标注」；批注写进 Obsidian 标注文档，可在文档里直接编辑。</div>
      <div class="docx-ann-panel__list"></div>`;
    this.host.appendChild(this.panel);
    this.listEl = this.panel.querySelector(".docx-ann-panel__list") as HTMLElement;
    this.countEl = this.panel.querySelector(".docx-ann-panel__count") as HTMLElement;
    this.bindPanel();

    this.bubble = document.createElement("div");
    this.bubble.className = "docx-ann-bubble";
    this.bubble.style.display = "none";
    this.bubble.innerHTML = `<button type="button" data-act="create">标注</button>`;
    document.body.appendChild(this.bubble);
    this.bubble.addEventListener("mousedown", (event) => event.preventDefault());
    this.bubble.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const button = (event.target as HTMLElement).closest("[data-act='create']");
      if (!button || !this.pending) return;
      this.openComposer(this.pending, null);
    });

    this.layer = document.createElement("div");
    this.layer.className = "docx-ann-layer";
    this.editorHost.appendChild(this.layer);

    this.root.addEventListener("click", this.onTargetClick, true);
    this.root.addEventListener("mouseup", this.onTargetMouseUp, true);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("mousedown", this.onDocMouseDown, true);
    document.addEventListener("scroll", this.onScroll, true);
    window.addEventListener("resize", this.onResize);
    this.editorHost.addEventListener("input", this.onInput);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.scheduleRender());
      this.resizeObserver.observe(this.editorHost);
      this.resizeObserver.observe(this.root);
    }
  }

  async load(): Promise<void> {
    this.annotations = await this.store.load();
    this.renderAll();
    this.renderPanel();
    this.emitCount();
    if (this.annotations.length) this.openPanel();
  }

  count(): number {
    return this.annotations.length;
  }

  togglePanel(): void {
    if (this.panelOpen) this.closePanel();
    else this.openPanel();
  }

  openPanel(): void {
    this.panelOpen = true;
    this.panel.classList.remove("docx-ann-panel--hidden");
    this.renderPanel();
    window.requestAnimationFrame(() => this.scheduleRender());
  }

  closePanel(): void {
    this.panelOpen = false;
    this.panel.classList.add("docx-ann-panel--hidden");
    window.requestAnimationFrame(() => this.scheduleRender());
  }

  refresh(): void {
    this.scheduleRender();
  }

  dispose(): void {
    this.disposed = true;
    window.clearTimeout(this.renderTimer);
    window.clearTimeout(this.selectionTimer);
    this.root.removeEventListener("click", this.onTargetClick, true);
    this.root.removeEventListener("mouseup", this.onTargetMouseUp, true);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    document.removeEventListener("mousedown", this.onDocMouseDown, true);
    document.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("resize", this.onResize);
    this.editorHost.removeEventListener("input", this.onInput);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.panel.remove();
    this.bubble.remove();
    this.layer.remove();
    this.closeComposer();
    this.closePopover();
  }

  private bindPanel(): void {
    this.panel.addEventListener("click", (event) => {
      const element = event.target as HTMLElement;
      const actionEl = element.closest("[data-act]") as HTMLElement | null;
      if (actionEl) {
        const action = actionEl.dataset.act;
        if (action === "close") {
          this.closePanel();
          return;
        }
        if (action === "doc") {
          void this.store.openNote();
          return;
        }
        if (action === "reload") {
          void this.reloadFromNote();
          return;
        }
        const item = element.closest("[data-id]") as HTMLElement | null;
        const id = item?.dataset.id || "";
        if (action === "jump" && id) this.jumpTo(id);
        else if (action === "edit" && id) this.editById(id);
        else if (action === "delete" && id) this.removeById(id);
        return;
      }
      const item = element.closest("[data-id]") as HTMLElement | null;
      if (item?.dataset.id) this.jumpTo(item.dataset.id);
    });
  }

  private async reloadFromNote(): Promise<void> {
    this.annotations = await this.store.load();
    this.renderAll();
    this.renderPanel();
    this.emitCount();
  }

  private emitCount(): void {
    this.countEl.textContent = String(this.annotations.length);
    this.onCountChange?.(this.annotations.length);
  }

  private renderPanel(): void {
    this.countEl.textContent = String(this.annotations.length);
    if (!this.annotations.length) {
      this.listEl.innerHTML = `<div class="docx-ann-panel__empty">还没有标注。<br>选中文字后点浮出的「标注」。</div>`;
      return;
    }
    const rows = [...this.annotations]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((annotation) => {
        const note = annotation.note.trim();
        return `<div class="docx-ann-item" data-id="${escapeHtml(annotation.id)}">
          <span class="docx-ann-item__dot docx-ann-c-${annotation.color}"></span>
          <div class="docx-ann-item__main">
            <div class="docx-ann-item__quote">“${escapeHtml(annotation.quote)}”</div>
            <div class="docx-ann-item__note${note ? "" : " is-empty"}">${escapeHtml(note || "仅高亮，没有批注文字")}</div>
            <div class="docx-ann-item__meta">${escapeHtml(annotation.label || "正文")} · ${escapeHtml(formatTime(annotation.createdAt))}</div>
          </div>
          <div class="docx-ann-item__ops">
            <button class="docx-ann-btn" data-act="jump" title="定位">定位</button>
            <button class="docx-ann-btn" data-act="edit" title="编辑">编辑</button>
            <button class="docx-ann-btn docx-ann-danger" data-act="delete" title="删除">删除</button>
          </div>
        </div>`;
      })
      .join("");
    this.listEl.innerHTML = rows;
  }

  private refreshSelection(): void {
    if (this.disposed || this.composer || this.popover) return;
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || selection.isCollapsed) {
      this.hideBubble();
      return;
    }
    const range = selection.getRangeAt(0);
    try {
      if (!this.root.contains(range.commonAncestorContainer) || !this.root.contains(range.endContainer)) {
        this.hideBubble();
        return;
      }
    } catch {
      this.hideBubble();
      return;
    }
    const quote = range.toString().trim();
    if (!quote) {
      this.hideBubble();
      return;
    }
    const start = this.offsetOf(range.startContainer, range.startOffset);
    const end = this.offsetOf(range.endContainer, range.endOffset);
    if (start < 0 || end <= start) {
      this.hideBubble();
      return;
    }
    const text = this.textOfRoot();
    const rect = this.rangeRect(range);
    if (!rect || rect.width < 1) {
      this.hideBubble();
      return;
    }
    this.pending = {
      quote,
      prefix: text.slice(Math.max(0, start - 40), start),
      suffix: text.slice(end, Math.min(text.length, end + 40)),
      start,
      end,
      rect,
    };
    this.showBubble(rect);
  }

  private showBubble(rect: DOMRect): void {
    const width = 58;
    const left = clamp(rect.left + rect.width / 2 - width / 2, 8, window.innerWidth - width - 8);
    let top = rect.bottom + 8;
    if (top + 34 > window.innerHeight) top = Math.max(8, rect.top - 38);
    this.bubble.style.left = `${Math.round(left)}px`;
    this.bubble.style.top = `${Math.round(top)}px`;
    this.bubble.style.display = "flex";
  }

  private hideBubble(): void {
    this.bubble.style.display = "none";
    this.pending = null;
  }

  private onTargetClick = (event: MouseEvent): void => {
    if (this.composer || this.popover) return;
    const hit = this.hitTest(event.clientX, event.clientY);
    if (!hit) return;
    event.preventDefault();
    event.stopPropagation();
    this.showPopover(hit);
  };

  private onTargetMouseUp = (event: MouseEvent): void => {
    if (event.button !== 0 || this.composer || this.popover) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const hit = this.hitTest(event.clientX, event.clientY);
    if (!hit) return;
    this.showPopover(hit);
  };

  private hitTest(x: number, y: number): DocxAnnotation | null {
    for (let i = this.annotations.length - 1; i >= 0; i--) {
      const annotation = this.annotations[i];
      const range = this.resolveRange(annotation);
      if (!range) continue;
      for (const rect of Array.from(range.getClientRects())) {
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          return annotation;
        }
      }
    }
    return null;
  }

  private openComposer(info: SelectionInfo, existing: DocxAnnotation | null): void {
    this.closeComposer();
    this.hideBubble();
    this.closePopover();
    const color = existing?.color || "yellow";
    const box = document.createElement("div");
    box.className = "docx-ann-composer";
    box.innerHTML = `
      <div class="docx-ann-composer__head">
        <span>${existing ? "编辑标注" : "新建标注"}</span>
        <button class="docx-ann-btn" data-act="cancel" title="关闭">×</button>
      </div>
      <div class="docx-ann-composer__quote">${escapeHtml(info.quote.length > 160 ? info.quote.slice(0, 160) + "…" : info.quote)}</div>
      <textarea class="docx-ann-composer__note" rows="4" placeholder="写下批注…"></textarea>
      <div class="docx-ann-composer__colors"></div>
      <div class="docx-ann-composer__foot">
        <span class="docx-ann-composer__tip">Ctrl+Enter 保存</span>
        <span class="docx-ann-panel__spacer"></span>
        <button class="docx-ann-btn" data-act="cancel">取消</button>
        <button class="docx-ann-btn docx-ann-primary" data-act="save">保存</button>
      </div>`;
    const textarea = box.querySelector(".docx-ann-composer__note") as HTMLTextAreaElement;
    textarea.value = existing?.note || "";
    const colorsEl = box.querySelector(".docx-ann-composer__colors") as HTMLElement;
    let picked: DocxAnnotationColor = normalizeAnnotationColor(color);
    const paintColors = () => {
      colorsEl.innerHTML = ANNOTATION_COLORS.map(
        (item) =>
          `<button type="button" class="docx-ann-sw docx-ann-sw-${item}${item === picked ? " on" : ""}" data-color="${item}" title="${item}"></button>`,
      ).join("");
    };
    paintColors();
    colorsEl.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest("[data-color]") as HTMLElement | null;
      if (!button) return;
      const next = normalizeAnnotationColor(button.dataset.color);
      picked = next;
      paintColors();
    });
    const position = this.composerPosition(info.rect);
    box.style.left = `${position.left}px`;
    box.style.top = `${position.top}px`;
    box.style.width = "360px";
    document.body.appendChild(box);
    this.composer = box;
    box.addEventListener("mousedown", (event) => event.stopPropagation());
    box.addEventListener("click", (event) => {
      const actionEl = (event.target as HTMLElement).closest("[data-act]") as HTMLElement | null;
      if (!actionEl) return;
      if (actionEl.dataset.act === "cancel") this.closeComposer();
      else if (actionEl.dataset.act === "save") {
        void this.saveComposer(info, existing, textarea.value, picked);
      }
    });
    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeComposer();
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void this.saveComposer(info, existing, textarea.value, picked);
      }
    });
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  private composerPosition(rect: DOMRect): { left: number; top: number } {
    const width = 360;
    const height = 240;
    const left = clamp(rect.left, 8, Math.max(8, window.innerWidth - width - 8));
    let top = rect.bottom + 10;
    if (top + height > window.innerHeight) top = Math.max(8, rect.top - height - 10);
    return { left, top };
  }

  private async saveComposer(
    info: SelectionInfo,
    existing: DocxAnnotation | null,
    note: string,
    color: DocxAnnotationColor,
  ): Promise<void> {
    if (this.saving) return;
    const text = String(note || "").replace(/\r/g, "").trim();
    const now = Date.now();
    const annotation: DocxAnnotation = existing
      ? { ...existing, note: text, color, updatedAt: now }
      : {
          id: newDocxAnnotationId(),
          target: "word",
          quote: info.quote,
          prefix: info.prefix,
          suffix: info.suffix,
          start: info.start,
          end: info.end,
          note: text,
          color,
          createdAt: now,
          updatedAt: now,
          label: "正文",
        };
    try {
      this.saving = true;
      const next = existing
        ? this.annotations.map((item) => (item.id === existing.id ? annotation : item))
        : [...this.annotations, annotation];
      await this.store.save(next);
      this.annotations = next;
      this.closeComposer();
      this.renderAll();
      this.renderPanel();
      this.emitCount();
      this.openPanel();
    } catch (error) {
      new Notice(`标注保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.saving = false;
    }
  }

  private closeComposer(): void {
    if (this.composer) {
      this.composer.remove();
      this.composer = null;
    }
  }

  private showPopover(annotation: DocxAnnotation): void {
    this.closePopover();
    const rect = this.annotationRect(annotation) || this.root.getBoundingClientRect();
    const box = document.createElement("div");
    box.className = "docx-ann-pop";
    box.innerHTML = `
      <div class="docx-ann-pop__head">
        <span class="docx-ann-item__dot docx-ann-c-${annotation.color}"></span>
        <span class="docx-ann-pop__title">正文</span>
        <span class="docx-ann-panel__spacer"></span>
        <button class="docx-ann-btn" data-act="close" title="关闭">×</button>
      </div>
      <div class="docx-ann-pop__quote">${escapeHtml(annotation.quote)}</div>
      <div class="docx-ann-pop__note">${escapeHtml(annotation.note || "仅高亮，没有批注文字")}</div>
      <div class="docx-ann-pop__meta">${escapeHtml(formatTime(annotation.createdAt))}</div>
      <div class="docx-ann-pop__foot">
        <button class="docx-ann-btn" data-act="edit">编辑</button>
        <button class="docx-ann-btn docx-ann-danger" data-act="delete">删除</button>
        <span class="docx-ann-panel__spacer"></span>
        <button class="docx-ann-btn" data-act="close">关闭</button>
      </div>`;
    const width = 330;
    const left = clamp(rect.left, 8, Math.max(8, window.innerWidth - width - 8));
    let top = rect.bottom + 8;
    if (top + 190 > window.innerHeight) top = Math.max(8, rect.top - 190 - 8);
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${width}px`;
    box.addEventListener("mousedown", (event) => event.stopPropagation());
    box.addEventListener("click", (event) => {
      const actionEl = (event.target as HTMLElement).closest("[data-act]") as HTMLElement | null;
      if (!actionEl) return;
      const action = actionEl.dataset.act;
      if (action === "close") this.closePopover();
      else if (action === "edit") this.editById(annotation.id);
      else if (action === "delete") this.removeById(annotation.id);
    });
    document.body.appendChild(box);
    this.popover = box;
  }

  private closePopover(): void {
    if (this.popover) {
      this.popover.remove();
      this.popover = null;
    }
  }

  private annotationRect(annotation: DocxAnnotation): DOMRect | null {
    const range = this.resolveRange(annotation);
    return range ? this.rangeRect(range) : null;
  }

  private editById(id: string): void {
    const annotation = this.annotations.find((item) => item.id === id);
    if (!annotation) return;
    const rect = this.annotationRect(annotation) || this.root.getBoundingClientRect();
    this.openComposer(
      {
        quote: annotation.quote,
        prefix: annotation.prefix,
        suffix: annotation.suffix,
        start: annotation.start || 0,
        end: annotation.end || (annotation.start || 0) + annotation.quote.length,
        rect,
      },
      annotation,
    );
  }

  private removeById(id: string): void {
    const annotation = this.annotations.find((item) => item.id === id);
    if (!annotation) return;
    if (!window.confirm("确定删除这条标注吗？")) return;
    const next = this.annotations.filter((item) => item.id !== id);
    void this.store
      .save(next)
      .then(() => {
        this.annotations = next;
        this.closePopover();
        this.renderAll();
        this.renderPanel();
        this.emitCount();
      })
      .catch((error: unknown) => {
        new Notice(`删除标注失败：${error instanceof Error ? error.message : String(error)}`);
      });
  }

  private jumpTo(id: string): void {
    const annotation = this.annotations.find((item) => item.id === id);
    if (!annotation) return;
    const range = this.resolveRange(annotation);
    try {
      if (range) {
        const element = range.startContainer.parentElement;
        element?.scrollIntoView({ block: "center", behavior: "smooth" });
      } else {
        this.root.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    } catch {
      // Scrolling is best-effort.
    }
    const rect = range ? this.rangeRect(range) : this.root.getBoundingClientRect();
    if (rect) this.showPopover(annotation);
  }

  private scheduleRender(): void {
    if (this.disposed) return;
    window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => this.renderAll(), 80);
  }

  private renderAll(): void {
    this.layer.textContent = "";
    const hostRect = this.editorHost.getBoundingClientRect();
    const rootRect = this.root.getBoundingClientRect();
    const baseX = rootRect.left - hostRect.left + this.editorHost.scrollLeft;
    const baseY = rootRect.top - hostRect.top + this.editorHost.scrollTop;
    for (const annotation of this.annotations) {
      const range = this.resolveRange(annotation);
      if (!range) continue;
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width < 1 || rect.height < 1) continue;
        const mark = document.createElement("div");
        mark.className = `docx-ann-hl docx-ann-c-${annotation.color}`;
        mark.style.left = `${rect.left - rootRect.left + baseX}px`;
        mark.style.top = `${rect.top - rootRect.top + baseY}px`;
        mark.style.width = `${Math.max(1, rect.width)}px`;
        mark.style.height = `${Math.max(1, rect.height)}px`;
        mark.dataset.annId = annotation.id;
        mark.title = annotation.note || annotation.quote;
        this.layer.appendChild(mark);
      }
    }
  }

  private textOfRoot(): string {
    return this.root.textContent || "";
  }

  private offsetOf(container: Node, offset: number): number {
    if (container.nodeType === Node.TEXT_NODE && this.root.contains(container)) {
      let position = 0;
      const walker = document.createTreeWalker(this.root, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => (node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
      });
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (node === container) return position + Math.min(offset, node.nodeValue?.length || 0);
        position += node.nodeValue?.length || 0;
      }
      return -1;
    }
    try {
      const range = document.createRange();
      range.selectNodeContents(this.root);
      range.setEnd(container, offset);
      return range.toString().length;
    } catch {
      return -1;
    }
  }

  private rangeFromOffsets(start: number, end: number): Range | null {
    if (start < 0 || end <= start) return null;
    const walker = document.createTreeWalker(this.root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    let position = 0;
    let startNode: Text | null = null;
    let endNode: Text | null = null;
    let startOffset = 0;
    let endOffset = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const length = node.nodeValue?.length || 0;
      const next = position + length;
      if (!startNode && start >= position && start <= next) {
        startNode = node;
        startOffset = clamp(start - position, 0, length);
      }
      if (startNode && end <= next) {
        endNode = node;
        endOffset = clamp(end - position, 0, length);
        break;
      }
      position = next;
    }
    if (!startNode || !endNode) return null;
    try {
      const range = document.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
      return range;
    } catch {
      return null;
    }
  }

  private resolveRange(annotation: DocxAnnotation): Range | null {
    const text = this.textOfRoot();
    if (!text || !annotation.quote) return null;
    const hit = this.findQuote(text, annotation);
    if (hit) return this.rangeFromOffsets(hit.start, hit.end);
    // Paragraph breaks are not present in textContent, while Range.toString()
    // contains them. If the stored offsets still describe the same quote, they
    // are a reliable anchor even when the whitespace-flexible search misses.
    if (annotation.start !== undefined && annotation.end !== undefined) {
      const slice = text.slice(annotation.start, annotation.end);
      if (slice && norm(slice) === norm(annotation.quote)) {
        return this.rangeFromOffsets(annotation.start, annotation.end);
      }
    }
    return null;
  }

  private findQuote(text: string, annotation: DocxAnnotation): { start: number; end: number } | null {
    const quote = annotation.quote;
    if (!quote) return null;
    const candidates: Array<{ start: number; end: number }> = [];
    let from = 0;
    while (from <= text.length) {
      const index = text.indexOf(quote, from);
      if (index < 0) break;
      candidates.push({ start: index, end: index + quote.length });
      from = index + Math.max(1, quote.length);
    }
    if (!candidates.length) {
      const words = quote.trim().split(/\s+/).filter(Boolean).map(escapeRegExp);
      if (words.length > 1) {
        // Range.toString() contains paragraph breaks that textContent does
        // not, so treat every whitespace run as optional rather than \s+.
        const regex = new RegExp(words.join("\\s*"), "g");
        let match: RegExpExecArray | null;
        while ((match = regex.exec(text))) {
          candidates.push({ start: match.index, end: match.index + match[0].length });
          if (regex.lastIndex === match.index) regex.lastIndex++;
        }
      }
    }
    if (!candidates.length) return null;
    let best = candidates[0];
    let bestScore = -1;
    for (const candidate of candidates) {
      const before = norm(text.slice(Math.max(0, candidate.start - 48), candidate.start));
      const after = norm(text.slice(candidate.end, candidate.end + 48));
      let score = 0;
      if (annotation.prefix && before.endsWith(norm(annotation.prefix).slice(-24))) score += 2;
      if (annotation.suffix && after.startsWith(norm(annotation.suffix).slice(0, 24))) score += 2;
      if (Number.isFinite(annotation.start) && Math.abs((annotation.start || 0) - candidate.start) <= 4) score += 1;
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    return { start: best.start, end: best.end };
  }

  private rangeRect(range: Range): DOMRect {
    const rect = range.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) return rect;
    const rects = range.getClientRects();
    if (rects.length) return rects[rects.length - 1];
    return rect;
  }
}
