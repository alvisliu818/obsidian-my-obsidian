/**
 * 语音朗读（TTS Reader）模块。
 *
 * 把 Edge TTS、Apkcore TTS、Text to Speech、Voice Notes 四个插件的常用能力
 * 合并成一个“朗读中心”：Edge/系统双引擎、音色与语速、播放队列、分段高亮、
 * 暂停继续、MP3 导出、AI 概括后朗读。
 */
import { MarkdownView, Notice, Plugin, TFile, type WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, prepareOptions, sanitizeSettings, type TtsSettings } from "./settings";
import { prepareSpeechText, sanitizeFileName, splitSegments } from "./text";
import { fetchEdgeVoices, type EdgeVoice } from "./edge";
import { ReaderPlayer, type PlayerSnapshot, type QueueItem } from "./player";
import { summarizeForSpeech } from "./summary";
import { TtsReaderSettingTab, TtsReaderView, VIEW_TTS_READER } from "./ui";

function hashText(text: string): string {
	let hash = 0x811c9dc5;
	const sample = text.slice(0, 4000);
	for (let index = 0; index < sample.length; index++) {
		hash ^= sample.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export default class TtsReaderPlugin extends Plugin {
	settings: TtsSettings = { ...DEFAULT_SETTINGS };
	player = new ReaderPlayer(this.settings);
	summaryBusy = false;
	private statusBarEl: HTMLElement | null = null;
	private lastStatus = "";
	private edgeVoicePromise: Promise<EdgeVoice[]> | null = null;
	private lastMarkdownView: MarkdownView | null = null;

	async onload(): Promise<void> {
		this.settings = sanitizeSettings((await this.loadData()) as Partial<TtsSettings> | null);
		this.player = new ReaderPlayer(this.settings);
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (view?.file) this.lastMarkdownView = view;
			}),
		);
		this.addSettingTab(new TtsReaderSettingTab(this.app, this));
		this.registerView(VIEW_TTS_READER, (leaf: WorkspaceLeaf) => new TtsReaderView(leaf, this));

		this.addRibbonIcon("audio-lines", "语音朗读", () => void this.open());
		this.addCommand({ id: "open-reader", name: "打开语音朗读", callback: () => void this.open() });
		this.addCommand({ id: "read-note", name: "朗读当前笔记", callback: () => void this.readCurrentNote() });
		this.addCommand({ id: "read-selection", name: "朗读选中文字", callback: () => void this.readSelection() });
		this.addCommand({ id: "toggle-pause", name: "暂停 / 继续朗读", callback: () => this.player.toggle() });
		this.addCommand({ id: "stop", name: "停止朗读", callback: () => this.player.stop() });
		this.addCommand({ id: "summarize", name: "概括后朗读当前笔记", callback: () => void this.summarizeCurrent() });
		this.addCommand({ id: "add-queue", name: "加入朗读队列", callback: () => void this.addCurrentToQueue() });

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("myobs-tts-status");
		this.statusBarEl.setAttribute("aria-label", "语音朗读");
		this.statusBarEl.setAttribute("data-tooltip-position", "top");
		this.statusBarEl.addEventListener("click", () => void this.open());
		this.register(() => this.statusBarEl?.remove());
		this.player.subscribe((snapshot) => this.updateStatusBar(snapshot));
	}

	async onunload(): Promise<void> {
		this.player.dispose();
		this.app.workspace.detachLeavesOfType(VIEW_TTS_READER);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async applySettings(patch: Partial<TtsSettings>): Promise<void> {
		this.settings = sanitizeSettings({ ...this.settings, ...patch });
		this.player.updateSettings(this.settings);
		await this.saveSettings();
	}

	openSettings(): void {
		const setting = (this.app as unknown as {
			setting?: { open: () => void; openTabById: (id: string) => void };
		}).setting;
		setting?.open();
		setting?.openTabById(this.manifest.id);
	}

	async open(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TTS_READER)[0];
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TTS_READER, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	activeMarkdownView(): MarkdownView | null {
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active?.file) {
			this.lastMarkdownView = active;
			return active;
		}
		const remembered = this.lastMarkdownView;
		if (remembered?.file && this.app.vault.getAbstractFileByPath(remembered.file.path) instanceof TFile) {
			return remembered;
		}
		return null;
	}

	activeFile(): TFile | null {
		const active = this.app.workspace.getActiveFile();
		if (active instanceof TFile && active.extension === "md") {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (view?.file) this.lastMarkdownView = view;
			return active;
		}
		const remembered = this.lastMarkdownView?.file;
		return remembered && this.app.vault.getAbstractFileByPath(remembered.path) instanceof TFile ? remembered : null;
	}

	async activeNoteItem(): Promise<QueueItem | null> {
		const file = this.activeFile();
		if (!file) return null;
		try {
			const text = await this.app.vault.cachedRead(file);
			return this.buildItem(file, text, "note");
		} catch {
			return null;
		}
	}

	buildItem(
		file: TFile | null,
		rawText: string,
		kind: QueueItem["kind"],
		options: { title?: string; summaryRatio?: number } = {},
	): QueueItem | null {
		const prepared = prepareSpeechText(rawText, prepareOptions(this.settings));
		const segments = splitSegments(prepared, this.settings.maxSegmentChars);
		if (!segments.length) return null;
		const baseTitle = file?.basename ?? "未命名";
		const suffix =
			kind === "selection"
				? " · 选区"
				: kind === "summary"
					? ` · 摘要 ${options.summaryRatio ?? this.settings.summaryRatio}%`
					: "";
		const title = options.title ?? `${baseTitle}${suffix}`;
		const path = file?.path ?? "";
		return {
			id: `${path}|${kind}|${hashText(prepared)}`,
			title,
			path: path || undefined,
			text: prepared,
			segments,
			kind,
			summaryRatio: options.summaryRatio,
		};
	}

	async readCurrentNote(startSegment = 0): Promise<void> {
		await this.open();
		const item = await this.activeNoteItem();
		if (!item) {
			new Notice("当前没有打开可朗读的 Markdown 笔记");
			return;
		}
		this.player.replaceQueue([item], false);
		await this.player.playItem(0, startSegment);
	}

	async readSelection(): Promise<void> {
		const view = this.activeMarkdownView();
		if (!view) {
			new Notice("当前没有打开 Markdown 笔记");
			return;
		}
		const selection = view.editor.getSelection();
		if (!selection.trim()) {
			new Notice("请先选中要朗读的文字");
			return;
		}
		const item = this.buildItem(view.file, selection, "selection");
		if (!item) {
			new Notice("选中的内容没有可朗读的文字");
			return;
		}
		await this.open();
		this.player.replaceQueue([item], false);
		await this.player.playItem(0, 0);
	}

	async readFromCursor(): Promise<void> {
		const view = this.activeMarkdownView();
		if (!view) {
			new Notice("当前没有打开 Markdown 笔记");
			return;
		}
		const editor = view.editor;
		const file = view.file;
		if (!file) {
			new Notice("当前笔记还没有保存到磁盘");
			return;
		}
		const offset = editor.posToOffset(editor.getCursor());
		const text = editor.getValue().slice(offset);
		if (!text.trim()) {
			new Notice("光标后面没有可朗读的文字");
			return;
		}
		const item = this.buildItem(file, text, "selection", { title: `${file.basename} · 从光标` });
		if (!item) {
			new Notice("光标后面没有可朗读的文字");
			return;
		}
		await this.open();
		this.player.replaceQueue([item], false);
		await this.player.playItem(0, 0);
	}

	async addCurrentToQueue(): Promise<void> {
		const item = await this.activeNoteItem();
		if (!item) {
			new Notice("当前没有打开可朗读的 Markdown 笔记");
			return;
		}
		this.player.addToQueue(item, false);
		new Notice(`已加入朗读队列：${item.title}`);
	}

	async summarizeCurrent(): Promise<void> {
		if (this.summaryBusy) return;
		this.summaryBusy = true;
		try {
			const source = this.player.currentItem ?? (await this.activeNoteItem());
			if (!source) {
				new Notice("当前没有可概括的内容");
				return;
			}
			if (source.kind === "summary") {
				new Notice("当前内容已经是摘要");
				return;
			}
			new Notice("正在概括，请稍候…");
			const summary = await summarizeForSpeech({
				apiBaseUrl: this.settings.apiBaseUrl,
				apiKey: this.settings.apiKey,
				model: this.settings.model,
				text: source.text,
				ratio: this.settings.summaryRatio / 100,
			});
			const file = source.path ? this.app.vault.getAbstractFileByPath(source.path) : null;
			const item = this.buildItem(file instanceof TFile ? file : null, summary, "summary", {
				title: `${source.title} · 摘要 ${this.settings.summaryRatio}%`,
				summaryRatio: this.settings.summaryRatio,
			});
			if (!item) {
				new Notice("摘要为空，未生成朗读内容");
				return;
			}
			this.player.addToQueue(item, false);
			const index = this.player.snapshot().queue.findIndex((entry) => entry.id === item.id);
			this.player.playQueue(undefined, index >= 0 ? index : 0);
			new Notice("已生成摘要并开始朗读");
		} catch (error) {
			new Notice(`概括失败：${errorMessage(error)}`);
		} finally {
			this.summaryBusy = false;
		}
	}

	async exportCurrent(onProgress?: (done: number, total: number) => void): Promise<void> {
		try {
			let item = this.player.currentItem;
			if (!item) {
				item = await this.activeNoteItem();
				if (item) this.player.replaceQueue([item], false);
			}
			if (!item) {
				new Notice("请先打开或选择一篇笔记");
				return;
			}
			if (this.settings.engine === "system") {
				new Notice("系统语音不支持导出，请切换到 Edge TTS");
				return;
			}
			new Notice(`正在合成《${item.title}》…`);
			const blob = await this.player.exportCurrentAudio(onProgress);
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = `${sanitizeFileName(item.title)}.mp3`;
			document.body.appendChild(anchor);
			anchor.click();
			anchor.remove();
			window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
			new Notice("音频已导出");
		} catch (error) {
			new Notice(`导出失败：${errorMessage(error)}`);
		}
	}

	async getEdgeVoices(): Promise<EdgeVoice[]> {
		this.edgeVoicePromise ??= fetchEdgeVoices();
		return this.edgeVoicePromise;
	}

	async getSystemVoices(): Promise<SpeechSynthesisVoice[]> {
		return this.player.systemVoices();
	}

	private updateStatusBar(snapshot: PlayerSnapshot): void {
		if (!this.statusBarEl) return;
		const text =
			snapshot.state === "playing"
				? `朗读中 ${snapshot.segmentIndex + 1}/${snapshot.segmentCount}`
				: snapshot.state === "paused"
					? "朗读已暂停"
					: snapshot.state === "loading"
						? "朗读准备中…"
						: "语音朗读";
		if (text === this.lastStatus) return;
		this.lastStatus = text;
		this.statusBarEl.setText(text);
		this.statusBarEl.toggleClass("is-playing", snapshot.state === "playing");
	}
}