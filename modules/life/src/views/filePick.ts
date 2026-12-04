/**
 * 选文件的小弹窗（2026-12-04）。
 *
 * life 里的导入入口（.ics / .csv）都只需要「从库里挑一个已存在的文件」，
 * 不值得为它引 FuzzySuggestModal 的样式；这里给一个带筛选的朴素列表。
 */
import { App, Modal, TFile } from 'obsidian';

export function pickVaultFile(
	app: App,
	extensions: string[],
	title: string,
	onPick: (file: TFile) => void,
): void {
	const files = app.vault.getFiles().filter((f) => extensions.includes(f.extension.toLowerCase()));
	new PickModal(app, title, files, onPick).open();
}

class PickModal extends Modal {
	private filter = '';

	constructor(
		app: App,
		private title: string,
		private files: TFile[],
		private onPick: (file: TFile) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass('life-file-pick');
		contentEl.createEl('h2', { text: this.title });
		if (!this.files.length) {
			contentEl.createDiv({ cls: 'life-empty', text: '库里没有这种格式的文件，先把文件放进库再导入。' });
			return;
		}
		const input = contentEl.createEl('input', { type: 'text', cls: 'life-file-pick__filter' });
		input.placeholder = '按路径筛选';
		const list = contentEl.createDiv({ cls: 'life-file-pick__list' });
		const draw = () => {
			list.empty();
			const items = this.files
				.filter((f) => !this.filter || f.path.toLowerCase().includes(this.filter))
				.sort((a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0))
				.slice(0, 60);
			for (const f of items) {
				const row = list.createDiv({ cls: 'life-file-pick__row' });
				row.createSpan({ cls: 'life-file-pick__path', text: f.path });
				row.createSpan({ cls: 'life-file-pick__size', text: `${Math.round((f.stat?.size ?? 0) / 1024)} KB` });
				row.addEventListener('click', () => {
					this.close();
					this.onPick(f);
				});
			}
		};
		input.addEventListener('input', () => {
			this.filter = input.value.trim().toLowerCase();
			draw();
		});
		draw();
		window.setTimeout(() => input.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
