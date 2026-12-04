/** 内嵌 ItemView 的挂载/分离/关闭壳：合并面板复用同一套生命周期。 */
import type { ItemView } from 'obsidian';

export class EmbeddedViewHost {
	private view: ItemView | null = null;

	constructor(
		private readonly factory: () => ItemView,
		private readonly className: string,
	) {}

	/** 首次调用创建并 onOpen；之后只把同一份 contentEl 重新挂到新宿主。 */
	attach(parent: HTMLElement): ItemView {
		if (!this.view) {
			this.view = this.factory();
			void (this.view as unknown as { onOpen(): Promise<void> }).onOpen();
			this.view.contentEl.addClass(this.className);
		}
		parent.appendChild(this.view.contentEl);
		return this.view;
	}

	/** 只从 DOM 摘下，保留视图内部筛选/滚动等瞬态状态。 */
	detach(): void {
		this.view?.contentEl.remove();
	}

	/** 真正销毁：父视图关闭或需要停掉子视图定时器时调用。 */
	close(): void {
		if (!this.view) return;
		void (this.view as unknown as { onClose(): Promise<void> }).onClose();
		this.view.contentEl.remove();
		this.view = null;
	}
}
