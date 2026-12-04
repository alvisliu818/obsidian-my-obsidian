/**
 * 旧独立面板的布局迁移壳：只负责把已保存的旧叶子替换成合并后的目标视图。
 *
 * 2026-12-04 合并后，life-todo / life-plans / life-clock 不再有独立入口；
 * 旧 workspace.json 仍可能引用这些类型。注册它们并在这里重定向，避免老用户
 * 升级后看到重复的空面板。
 */
import { ItemView, type WorkspaceLeaf } from 'obsidian';

export const VIEW_LIFE_TODO = 'life-todo';

export class LifeLegacyRedirectView extends ItemView {
	constructor(
		leaf: WorkspaceLeaf,
		private legacyType: string,
		private targetType: string,
		private targetState: Record<string, unknown>,
		private title: string,
		private iconName: string,
	) {
		super(leaf);
	}

	getViewType(): string {
		return this.legacyType;
	}

	getDisplayText(): string {
		return this.title;
	}

	getIcon(): string {
		return this.iconName;
	}

	async onOpen(): Promise<void> {
		await this.leaf.setViewState({
			type: this.targetType,
			state: this.targetState,
		});
	}
}
