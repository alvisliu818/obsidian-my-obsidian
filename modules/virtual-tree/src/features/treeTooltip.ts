/**
 * 虚拟文档树自绘 tooltip。
 *
 * Obsidian 的 `aria-label` tooltip 是黑框，浏览器原生 `title` 在 Windows 上
 * 又是白框；两者同时出现时一层压一层（用户 2026-12-15 实报截图）。这里在
 * 树面板内统一收口：
 *  - 组件的 `title` / `aria-label` 转成 `data-vt-tip`；
 *  - 悬浮由插件自己画的固定定位框显示，不再让宿主/浏览器弹原生提示。
 *
 * 无障碍名称尽量保留：纯图标元素移除 `aria-label` 后补一个视觉隐藏文本；
 * 本身有可见文字的元素直接以文字作为名称。
 */

const TIP_ATTR = "data-vt-tip";
const SR_CLASS = "vt-sr-only";
const SHOW_DELAY = 70;

function isElement(node: EventTarget | Node | null): node is Element {
  return !!node && (node as Element).nodeType === 1;
}

/** 给没有可见文字的图标补一个读屏名称，替代被移除的 `aria-label`。 */
function addScreenReaderText(el: HTMLElement, text: string): void {
  if (el.textContent?.trim()) return;
  const sr = document.createElement("span");
  sr.className = SR_CLASS;
  sr.textContent = text;
  el.appendChild(sr);
}

export class TreeTooltip {
  private readonly root: HTMLElement;
  private readonly tip: HTMLDivElement;
  private readonly observer: MutationObserver;
  private active: HTMLElement | null = null;
  private timer: number | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.tip = document.createElement("div");
    this.tip.className = "vault-tree-tooltip";
    this.tip.setAttribute("role", "tooltip");
    document.body.appendChild(this.tip);

    this.observer = new MutationObserver((mutations) => this.onMutations(mutations));
    this.observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["title", "aria-label"],
    });

    root.addEventListener("pointerover", this.onPointerOver, true);
    root.addEventListener("pointerout", this.onPointerOut, true);
    root.addEventListener("pointerdown", this.onPointerDown, true);
    root.addEventListener("scroll", this.onScroll, true);
    window.addEventListener("blur", this.onViewportChange);
    window.addEventListener("resize", this.onViewportChange);
    this.convert(root);
  }

  /** 把一棵子树里所有原生提示属性收成自绘提示。 */
  convert(root: HTMLElement): void {
    this.adopt(root);
    root.querySelectorAll<HTMLElement>("[title], [aria-label]").forEach((el) => this.adopt(el));
  }

  destroy(): void {
    this.observer.disconnect();
    this.root.removeEventListener("pointerover", this.onPointerOver, true);
    this.root.removeEventListener("pointerout", this.onPointerOut, true);
    this.root.removeEventListener("pointerdown", this.onPointerDown, true);
    this.root.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("blur", this.onViewportChange);
    window.removeEventListener("resize", this.onViewportChange);
    this.hide();
    this.tip.remove();
  }

  private onMutations(mutations: MutationRecord[]): void {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (isElement(mutation.target)) this.adopt(mutation.target as HTMLElement);
        continue;
      }
      mutation.addedNodes.forEach((node) => {
        if (!isElement(node)) return;
        const el = node as HTMLElement;
        this.adopt(el);
        el.querySelectorAll<HTMLElement>("[title], [aria-label]").forEach((child) => this.adopt(child));
      });
    }
  }

  private adopt(el: HTMLElement): void {
    if (el === this.tip) return;
    const hasTip = el.hasAttribute(TIP_ATTR);
    const title = el.getAttribute("title");
    const aria = el.getAttribute("aria-label");
    if (!hasTip) {
      const text = (title ?? aria ?? "").trim();
      if (!text) return;
      el.setAttribute(TIP_ATTR, text);
    }
    // 只要留一个原生提示属性，宿主或浏览器就会再画一层框。
    if (title !== null) el.removeAttribute("title");
    if (aria !== null) {
      el.removeAttribute("aria-label");
      // 纯图标按钮被摘掉 aria-label 后仍需读屏名称。
      if (!/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
        addScreenReaderText(el, el.getAttribute(TIP_ATTR) ?? "");
      }
    }
  }

  private anchorFrom(target: EventTarget | null): HTMLElement | null {
    if (!isElement(target)) return null;
    const el = (target as Element).closest<HTMLElement>(`[${TIP_ATTR}]`);
    if (!el || el === this.tip || !this.root.contains(el)) return null;
    return el;
  }

  private readonly onPointerOver = (ev: PointerEvent): void => {
    const el = this.anchorFrom(ev.target);
    if (!el) return;
    this.adopt(el);
    const text = (el.getAttribute(TIP_ATTR) ?? "").trim();
    if (!text) return;
    if (el === this.active && this.tip.classList.contains("is-visible")) return;
    this.active = el;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      if (this.active !== el) return;
      this.place(el, text);
    }, SHOW_DELAY);
  };

  private readonly onPointerOut = (ev: PointerEvent): void => {
    if (!this.active) return;
    const related = ev.relatedTarget as Node | null;
    if (related && this.active.contains(related)) return;
    this.hide();
  };

  private readonly onPointerDown = (): void => this.hide();
  private readonly onScroll = (): void => this.hide();
  private readonly onViewportChange = (): void => this.hide();

  private place(anchor: HTMLElement, text: string): void {
    if (!anchor.isConnected) return;
    this.tip.textContent = text;
    this.tip.classList.remove("is-visible");
    this.tip.style.visibility = "hidden";
    this.tip.style.display = "block";

    const rect = anchor.getBoundingClientRect();
    const tipRect = this.tip.getBoundingClientRect();
    const margin = 8;
    const gap = 7;
    let top = rect.top - tipRect.height - gap;
    if (top < margin) top = rect.bottom + gap;
    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));

    this.tip.style.left = `${Math.round(left)}px`;
    this.tip.style.top = `${Math.round(top)}px`;
    this.tip.style.visibility = "visible";
    // 强制一次布局让透明度过渡有起点；后台窗口的 rAF 可能被暂停，
    // 不能把「显示」只押在 requestAnimationFrame 上。
    void this.tip.offsetWidth;
    this.tip.style.opacity = "1";
    if (this.active === anchor) this.tip.classList.add("is-visible");
  }

  private hide(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.active = null;
    this.tip.classList.remove("is-visible");
    this.tip.style.opacity = "0";
    this.tip.style.visibility = "hidden";
    this.tip.style.display = "none";
  }
}