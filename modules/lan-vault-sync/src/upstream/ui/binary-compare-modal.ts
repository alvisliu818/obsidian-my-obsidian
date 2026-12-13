import { App, Modal } from "obsidian";
import { addStrings, formatDateTime, t } from "../i18n";

export interface BinaryCompareSide {
  label: string;
  bytes: Uint8Array | null;
  size?: number;
  mtime?: number;
  error?: string;
}

export interface BinaryCompareOptions {
  path: string;
  local: BinaryCompareSide;
  peer: BinaryCompareSide;
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"]);

/** Side-by-side preview for files a text diff cannot show. */
export class BinaryCompareModal extends Modal {
  private urls: string[] = [];

  constructor(
    app: App,
    private readonly opts: BinaryCompareOptions,
  ) {
    super(app);
    this.modalEl.addClass("lan-binary-compare-modal");
  }

  onOpen(): void {
    this.titleEl.setText(t("compare.binaryTitle"));
    const content = this.contentEl;
    content.empty();
    content.createEl("code", { text: this.opts.path, cls: "lan-binary-compare-path" });

    const ext = this.opts.path.split(".").pop()?.toLowerCase() ?? "";
    const isImage = IMAGE_EXTENSIONS.has(ext);
    const grid = content.createDiv({ cls: "lan-binary-compare-grid" });
    this._renderSide(grid, this.opts.local, isImage);
    this._renderSide(grid, this.opts.peer, isImage);

    if (!isImage) {
      content.createEl("p", {
        text: t("compare.noPreview"),
        cls: "lan-sync-muted",
      });
    }

    const actions = content.createDiv({ cls: "lan-unsynced-actions" });
    const close = actions.createEl("button", { text: t("common.close") });
    close.onclick = () => this.close();
  }

  onClose(): void {
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
    this.contentEl.empty();
  }

  private _renderSide(parent: HTMLElement, side: BinaryCompareSide, isImage: boolean): void {
    const box = parent.createDiv({ cls: "lan-binary-compare-side" });
    box.createEl("h5", { text: side.label });
    if (side.bytes) {
      if (isImage) {
        const url = URL.createObjectURL(new Blob([side.bytes]));
        this.urls.push(url);
        const img = box.createEl("img", { cls: "lan-binary-compare-image" });
        img.src = url;
        img.alt = side.label;
      }
      box.createEl("div", {
        text: t("compare.size", { size: formatSize(side.size ?? side.bytes.byteLength) }),
        cls: "lan-sync-muted",
      });
      if (side.mtime) {
        box.createEl("div", {
          text: t("compare.time", { time: formatDateTime(side.mtime) }),
          cls: "lan-sync-muted",
        });
      }
    } else {
      box.createEl("p", {
        text: side.error ?? t("compare.unavailable"),
        cls: "lan-sync-state-error",
      });
    }
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

addStrings("en", {
  "compare.binaryTitle": "Compare copies",
  "compare.local": "This device",
  "compare.peer": "Peer copy",
  "compare.size": "Size: {size}",
  "compare.time": "Modified: {time}",
  "compare.unavailable": "The copy could not be fetched.",
  "compare.noPreview": "This file type has no preview here; compare the sizes and times above, or open it locally.",
});

addStrings("zh", {
  "compare.binaryTitle": "对比两个版本",
  "compare.local": "本机",
  "compare.peer": "对端版本",
  "compare.size": "大小：{size}",
  "compare.time": "修改时间：{time}",
  "compare.unavailable": "没有取到这一份文件。",
  "compare.noPreview": "这种文件类型无法在这里预览；请对比上方的大小和修改时间，或在本机打开。",
});
