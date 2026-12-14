/**
 * 「链接到笔记里的块」选择器。
 *
 * 用 Obsidian 自带的模糊搜索弹窗：输入即筛、↑↓ 选、Enter 确认、Esc 取消，
 * 不用自己写键盘逻辑。候选项列表由 `pageBlocks.ts` 纯解析给出。
 */
import { FuzzySuggestModal, type App, type FuzzyMatch } from "obsidian";
import { blockPreview, type PageBlock } from "./pageBlocks";

export class BlockPickerModal extends FuzzySuggestModal<PageBlock> {
	constructor(
		app: App,
		private readonly blocks: PageBlock[],
		private readonly onPick: (block: PageBlock) => void,
	) {
		super(app);
		this.setPlaceholder("选择要链接的块：输入筛选，↑↓ 选择，Enter 生成链接文件（Esc 取消）");
		this.emptyStateText = "这篇笔记里没有可以链接的块";
		this.limit = 120;
	}

	getItems(): PageBlock[] {
		return this.blocks;
	}

	getItemText(block: PageBlock): string {
		return `${block.kind} ${block.text}`;
	}

	renderSuggestion(match: FuzzyMatch<PageBlock>, el: HTMLElement): void {
		el.addClass("tine-blockpick-row");
		el.createDiv({ cls: "tine-blockpick-text", text: blockPreview(match.item.text) });
		el.createDiv({
			cls: "tine-blockpick-meta",
			text: `${match.item.kind} · 第 ${match.item.line} 行 · ${match.item.id}`,
		});
	}

	onChooseItem(block: PageBlock): void {
		this.onPick(block);
	}
}