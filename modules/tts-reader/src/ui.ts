/**
 * 朗读中心标签页与设置页。
 */
import {
	ItemView,
	PluginSettingTab,
	Setting,
	setIcon,
	type App,
	type WorkspaceLeaf,
} from "obsidian";
import type TtsReaderPlugin from "./main";
import { formatEdgeVoiceLabel, type EdgeVoice } from "./edge";
import { formatClock } from "./text";
import { SUMMARY_RATIOS, type TtsSettings } from "./settings";
import type { PlayerSnapshot, QueueItem, ReaderState, TtsEngine } from "./player";

export const VIEW_TTS_READER = "myobs-tts-reader";

const KIND_LABELS: Record<QueueItem["kind"], string> = {
	note: "笔记",
	selection: "选区",
	summary: "AI 摘要",
};

const STATE_LABELS: Record<ReaderState, string> = {
	idle: "未开始",
	loading: "准备中",
	playing: "朗读中",
	paused: "已暂停",
};

function kindLabel(kind: QueueItem["kind"]): string {
	return KIND_LABELS[kind];
}

function countChars(text: string): string {
	return `${text.replace(/\s/g, "").length.toLocaleString()} 字`;
}

export class TtsReaderView extends ItemView {
	private readonly plugin: TtsReaderPlugin;
	private unsubscribe: (() => void) | null = null;
	private previewItem: QueueItem | null = null;
	private edgeVoices: EdgeVoice[] = [];
	private systemVoices: SpeechSynthesisVoice[] = [];
	private lastQueueKey = "";
	private lastItemKey = "";
	private lastSnapshot: PlayerSnapshot | null = null;
	private refreshing = false;
	private refreshTimer = 0;

	private subtitleEl!: HTMLElement;
	private engineSelect!: HTMLSelectElement;
	private voiceSelect!: HTMLSelectElement;
	private rateInput!: HTMLInputElement;
	private rateValue!: HTMLElement;
	private volumeInput!: HTMLInputElement;
	private volumeValue!: HTMLElement;
	private ratioSelect!: HTMLSelectElement;
	private playButton!: HTMLButtonElement;
	private pauseButton!: HTMLButtonElement;
	private stopButton!: HTMLButtonElement;
	private prevButton!: HTMLButtonElement;
	private nextButton!: HTMLButtonElement;
	private prevSegmentButton!: HTMLButtonElement;
	private nextSegmentButton!: HTMLButtonElement;
	private summaryButton!: HTMLButtonElement;
	private exportButton!: HTMLButtonElement;
	private nowTitle!: HTMLElement;
	private nowText!: HTMLElement;
	private nowMeta!: HTMLElement;
	private progressBar!: HTMLElement;
	private timeEl!: HTMLElement;
	private queueCountEl!: HTMLElement;
	private queueListEl!: HTMLElement;
	private transcriptTitle!: HTMLElement;
	private transcriptBadge!: HTMLElement;
	private transcriptMeta!: HTMLElement;
	private transcriptListEl!: HTMLElement;
	private statusEl!: HTMLElement;

	constructor(leaf: WorkspaceLeaf, plugin: TtsReaderPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TTS_READER;
	}

	getDisplayText(): string {
		return "语音朗读";
	}

	getIcon(): string {
		return "audio-lines";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("myobs-tts");
		this.buildShell();
		this.edgeVoices = await this.plugin.getEdgeVoices();
		this.systemVoices = await this.plugin.getSystemVoices();
		this.renderVoiceOptions();
		this.unsubscribe = this.plugin.player.subscribe((snapshot) => this.update(snapshot));
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.schedulePreview()),
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file.path === this.plugin.activeFile()?.path) this.schedulePreview(600);
			}),
		);
		await this.refreshPreview();
	}

	async onClose(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = null;
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
	}

	private schedulePreview(delay = 180): void {
		if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = 0;
			void this.refreshPreview();
		}, delay);
	}

	private async refreshPreview(): Promise<void> {
		if (this.refreshing) return;
		this.refreshing = true;
		try {
			this.previewItem = await this.plugin.activeNoteItem();
			if (this.lastSnapshot) this.update(this.lastSnapshot);
		} finally {
			this.refreshing = false;
		}
	}

	private buildShell(): void {
		const { contentEl } = this;
		contentEl.empty();

		const head = contentEl.createDiv({ cls: "myobs-tts__head" });
		const headText = head.createDiv({ cls: "myobs-tts__head-text" });
		const titleRow = headText.createDiv({ cls: "myobs-tts__title-row" });
		titleRow.createEl("h2", { text: "语音朗读" });
		titleRow.createSpan({ cls: "myobs-tts__badge", text: "朗读中心" });
		this.subtitleEl = headText.createDiv({ cls: "myobs-tts__subtitle", text: "选择一个引擎，朗读当前笔记或选区。" });
		const headActions = head.createDiv({ cls: "myobs-tts__head-actions" });
		const refresh = this.iconButton(headActions, "refresh-cw", "刷新当前笔记", () => void this.refreshPreview());
		refresh.addClass("myobs-tts__head-button");
		const settings = this.iconButton(headActions, "settings", "朗读设置", () => this.plugin.openSettings());
		settings.addClass("myobs-tts__head-button");

		const controls = contentEl.createDiv({ cls: "myobs-tts__controls" });
		const settingsRow = controls.createDiv({ cls: "myobs-tts__settings-row" });

		const engineWrap = this.field(settingsRow, "引擎");
		this.engineSelect = engineWrap.createEl("select", { cls: "dropdown myobs-tts__select" });
		this.engineSelect.createEl("option", { value: "edge", text: "Edge TTS · 在线自然音色" });
		this.engineSelect.createEl("option", { value: "system", text: "系统语音 · 离线可用" });
		this.engineSelect.value = this.plugin.settings.engine;
		this.engineSelect.addEventListener("change", () => {
			void this.plugin.applySettings({ engine: this.engineSelect.value as TtsEngine });
			this.renderVoiceOptions();
		});

		const voiceWrap = this.field(settingsRow, "音色");
		this.voiceSelect = voiceWrap.createEl("select", { cls: "dropdown myobs-tts__select myobs-tts__voice" });
		this.voiceSelect.addEventListener("change", () => {
			const patch: Partial<TtsSettings> =
				this.plugin.settings.engine === "edge"
					? { edgeVoice: this.voiceSelect.value }
					: { systemVoice: this.voiceSelect.value };
			void this.plugin.applySettings(patch);
		});

		const rateWrap = this.field(settingsRow, "语速");
		const rateLine = rateWrap.createDiv({ cls: "myobs-tts__range-line" });
		this.rateInput = rateLine.createEl("input", {
			type: "range",
			cls: "myobs-tts__range",
			attr: { min: "0.5", max: "2", step: "0.05" },
		});
		this.rateInput.value = String(this.plugin.settings.rate);
		this.rateValue = rateLine.createSpan({ cls: "myobs-tts__range-value", text: `${this.plugin.settings.rate.toFixed(2)}×` });
		this.rateInput.addEventListener("input", () => {
			this.rateValue.setText(`${Number(this.rateInput.value).toFixed(2)}×`);
		});
		this.rateInput.addEventListener("change", () => {
			void this.plugin.applySettings({ rate: Number(this.rateInput.value) });
		});

		const volumeWrap = this.field(settingsRow, "音量");
		const volumeLine = volumeWrap.createDiv({ cls: "myobs-tts__range-line" });
		this.volumeInput = volumeLine.createEl("input", {
			type: "range",
			cls: "myobs-tts__range",
			attr: { min: "0", max: "1", step: "0.05" },
		});
		this.volumeInput.value = String(this.plugin.settings.volume);
		this.volumeValue = volumeLine.createSpan({
			cls: "myobs-tts__range-value",
			text: `${Math.round(this.plugin.settings.volume * 100)}%`,
		});
		this.volumeInput.addEventListener("input", () => {
			this.volumeValue.setText(`${Math.round(Number(this.volumeInput.value) * 100)}%`);
		});
		this.volumeInput.addEventListener("change", () => {
			void this.plugin.applySettings({ volume: Number(this.volumeInput.value) });
		});

		const actions = controls.createDiv({ cls: "myobs-tts__actions" });
		this.playButton = actions.createEl("button", { cls: "mod-cta myobs-tts__primary", text: "朗读全文" });
		this.playButton.type = "button";
		this.playButton.addEventListener("click", () => void this.plugin.readCurrentNote());

		const selection = actions.createEl("button", { text: "朗读选区" });
		selection.type = "button";
		selection.addEventListener("click", () => void this.plugin.readSelection());

		const cursor = actions.createEl("button", { text: "从光标" });
		cursor.type = "button";
		cursor.addEventListener("click", () => void this.plugin.readFromCursor());

		const summaryWrap = actions.createDiv({ cls: "myobs-tts__summary-action" });
		this.summaryButton = summaryWrap.createEl("button", { text: "概括后朗读" });
		this.summaryButton.type = "button";
		this.summaryButton.addEventListener("click", () => void this.runSummary());
		this.ratioSelect = summaryWrap.createEl("select", {
			cls: "dropdown myobs-tts__ratio",
			attr: { "aria-label": "摘要比例" },
		});
		for (const ratio of SUMMARY_RATIOS) this.ratioSelect.createEl("option", { value: String(ratio), text: `${ratio}%` });
		this.ratioSelect.value = String(this.plugin.settings.summaryRatio);
		this.ratioSelect.addEventListener("change", () => {
			void this.plugin.applySettings({ summaryRatio: Number(this.ratioSelect.value) });
		});

		const add = actions.createEl("button", { text: "加入队列" });
		add.type = "button";
		add.addEventListener("click", () => void this.plugin.addCurrentToQueue());

		this.exportButton = actions.createEl("button", { text: "导出音频" });
		this.exportButton.type = "button";
		this.exportButton.addEventListener("click", () => void this.exportAudio());

		const transport = actions.createDiv({ cls: "myobs-tts__transport" });
		this.prevButton = this.iconButton(transport, "skip-back", "上一篇", () => this.plugin.player.previousItem());
		this.pauseButton = this.iconButton(transport, "pause", "暂停", () => this.plugin.player.toggle());
		this.stopButton = this.iconButton(transport, "square", "停止", () => this.plugin.player.stop());
		this.nextButton = this.iconButton(transport, "skip-forward", "下一篇", () => this.plugin.player.nextItem());

		const now = contentEl.createDiv({ cls: "myobs-tts__now" });
		const nowHead = now.createDiv({ cls: "myobs-tts__now-head" });
		const nowLeft = nowHead.createDiv({ cls: "myobs-tts__now-left" });
		this.nowTitle = nowLeft.createDiv({ cls: "myobs-tts__now-title", text: "未开始朗读" });
		this.nowMeta = nowLeft.createDiv({ cls: "myobs-tts__now-meta", text: "打开一篇笔记，或按“朗读全文”。" });
		const segmentNav = nowHead.createDiv({ cls: "myobs-tts__segment-nav" });
		this.prevSegmentButton = this.iconButton(segmentNav, "chevron-left", "上一段", () => this.plugin.player.previousSegment());
		this.nextSegmentButton = this.iconButton(segmentNav, "chevron-right", "下一段", () => this.plugin.player.nextSegment());
		this.nowText = now.createDiv({ cls: "myobs-tts__now-text" });
		const progressRow = now.createDiv({ cls: "myobs-tts__progress-row" });
		const track = progressRow.createDiv({ cls: "myobs-tts__progress-track" });
		this.progressBar = track.createDiv({ cls: "myobs-tts__progress-bar" });
		this.timeEl = progressRow.createSpan({ cls: "myobs-tts__time", text: "0:00" });

		const body = contentEl.createDiv({ cls: "myobs-tts__body" });
		const queue = body.createEl("aside", { cls: "myobs-tts__panel myobs-tts__queue" });
		const queueHead = queue.createDiv({ cls: "myobs-tts__panel-head" });
		const queueTitle = queueHead.createDiv({ cls: "myobs-tts__panel-title" });
		queueTitle.createSpan({ text: "播放队列" });
		this.queueCountEl = queueTitle.createSpan({ cls: "myobs-tts__count", text: "0" });
		const clear = queueHead.createEl("button", { cls: "myobs-tts__link-button", text: "清空" });
		clear.type = "button";
		clear.addEventListener("click", () => this.plugin.player.clearQueue());
		this.queueListEl = queue.createDiv({ cls: "myobs-tts__panel-scroll" });

		const transcript = body.createEl("section", { cls: "myobs-tts__panel myobs-tts__transcript" });
		const transcriptHead = transcript.createDiv({ cls: "myobs-tts__panel-head" });
		const transcriptTitleWrap = transcriptHead.createDiv({ cls: "myobs-tts__transcript-title" });
		this.transcriptTitle = transcriptTitleWrap.createSpan({ cls: "myobs-tts__panel-title", text: "朗读文本" });
		this.transcriptBadge = transcriptTitleWrap.createSpan({ cls: "myobs-tts__badge myobs-tts__badge-muted", text: "笔记" });
		this.transcriptMeta = transcriptHead.createSpan({ cls: "myobs-tts__panel-meta", text: "0 段" });
		this.transcriptListEl = transcript.createDiv({ cls: "myobs-tts__panel-scroll myobs-tts__segments" });

		const status = contentEl.createDiv({ cls: "myobs-tts__status" });
		this.statusEl = status.createSpan({ cls: "myobs-tts__status-text", text: "就绪" });
		status.createSpan({ cls: "myobs-tts__status-hint", text: "Edge 在线音色需要网络；系统语音离线可用。" });
	}

	private field(parent: HTMLElement, label: string): HTMLElement {
		const wrap = parent.createDiv({ cls: "myobs-tts__field" });
		wrap.createSpan({ cls: "myobs-tts__field-label", text: label });
		return wrap;
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
		const button = parent.createEl("button", {
			cls: "clickable-icon myobs-tts__icon-button",
			attr: { "aria-label": label, title: label },
		});
		button.type = "button";
		setIcon(button, icon);
		button.addEventListener("click", onClick);
		return button;
	}

	private renderVoiceOptions(): void {
		const engine = this.plugin.settings.engine;
		this.engineSelect.value = engine;
		this.voiceSelect.empty();
		if (engine === "edge") {
			const chinese = this.edgeVoices.filter((voice) => (voice.Locale ?? "").startsWith("zh"));
			const others = this.edgeVoices.filter((voice) => !(voice.Locale ?? "").startsWith("zh"));
			const append = (parent: HTMLElement, voices: EdgeVoice[]): void => {
				for (const voice of voices) {
					const id = voice.ShortName || voice.Name;
					parent.createEl("option", { value: id, text: formatEdgeVoiceLabel(voice) });
				}
			};
			if (chinese.length) {
				const group = this.voiceSelect.createEl("optgroup", { attr: { label: "中文音色" } });
				append(group, chinese);
			}
			if (others.length) {
				const group = this.voiceSelect.createEl("optgroup", { attr: { label: "其他语言" } });
				append(group, others);
			}
			this.voiceSelect.value = this.plugin.settings.edgeVoice;
			if (!this.voiceSelect.value) this.voiceSelect.value = chinese[0]?.ShortName ?? this.edgeVoices[0]?.Name ?? "";
		} else {
			const chinese = this.systemVoices.filter((voice) => /^zh|^cmn/i.test(voice.lang));
			const others = this.systemVoices.filter((voice) => !/^zh|^cmn/i.test(voice.lang));
			const append = (parent: HTMLElement, voices: SpeechSynthesisVoice[]): void => {
				for (const voice of voices) parent.createEl("option", { value: voice.voiceURI, text: `${voice.name} · ${voice.lang}` });
			};
			if (chinese.length) {
				const group = this.voiceSelect.createEl("optgroup", { attr: { label: "中文音色" } });
				append(group, chinese);
			}
			if (others.length) {
				const group = this.voiceSelect.createEl("optgroup", { attr: { label: "其他语言" } });
				append(group, others);
			}
			if (!this.systemVoices.length) {
				this.voiceSelect.createEl("option", { value: "", text: "未检测到系统语音" });
			}
			this.voiceSelect.value = this.plugin.settings.systemVoice;
			if (!this.voiceSelect.value) this.voiceSelect.value = chinese[0]?.voiceURI ?? this.systemVoices[0]?.voiceURI ?? "";
		}
		this.voiceSelect.disabled = engine === "system" && this.systemVoices.length === 0;
	}

	private update(snapshot: PlayerSnapshot): void {
		this.lastSnapshot = snapshot;
		const item = snapshot.queue[snapshot.itemIndex] ?? null;
		const displayItem = item ?? this.previewItem;
		const isPreview = !item && !!displayItem;

		this.subtitleEl.setText(
			displayItem
				? `${displayItem.title} · ${countChars(displayItem.text)} · ${displayItem.segments.length} 段`
				: "选择一个引擎，朗读当前笔记或选区。",
		);

		this.playButton.disabled = !displayItem;
		this.summaryButton.disabled = !displayItem || this.plugin.summaryBusy;
		this.exportButton.disabled = !displayItem || snapshot.engine === "system";
		this.exportButton.title = snapshot.engine === "system" ? "系统语音不支持导出，请切换 Edge TTS" : "导出当前笔记的 MP3";

		const loading = snapshot.state === "loading";
		const playing = snapshot.state === "playing";
		const paused = snapshot.state === "paused";
		this.pauseButton.disabled = snapshot.state === "idle" || loading;
		this.stopButton.disabled = snapshot.state === "idle";
		this.prevButton.disabled = snapshot.itemIndex <= 0;
		this.nextButton.disabled = snapshot.itemIndex >= snapshot.queue.length - 1;
		this.prevSegmentButton.disabled = !item;
		this.nextSegmentButton.disabled = !item;
		setIcon(this.pauseButton, paused ? "play" : "pause");
		this.pauseButton.setAttribute("aria-label", paused ? "继续" : "暂停");
		this.pauseButton.title = paused ? "继续" : "暂停";

		this.nowTitle.setText(displayItem?.title ?? "未开始朗读");
		this.nowText.setText(
			item && snapshot.segmentText
				? snapshot.segmentText.slice(0, 240)
				: displayItem
					? "按“朗读全文”开始；也可以先加入队列。"
					: "打开一篇 Markdown 笔记，或按“朗读全文”。",
		);
		this.nowMeta.setText(
			item
				? `${STATE_LABELS[snapshot.state]} · 第 ${snapshot.segmentIndex + 1} / ${snapshot.segmentCount} 段${isPreview ? " · 预览" : ""}`
				: displayItem
					? `预览 · ${displayItem.segments.length} 段`
					: "等待选择内容",
		);

		const totalSegments = displayItem?.segments.length || 0;
		const overall = totalSegments
			? ((item ? snapshot.segmentIndex + snapshot.segmentProgress : 0) / totalSegments) * 100
			: 0;
		this.progressBar.style.width = `${Math.max(0, Math.min(100, overall))}%`;
		this.timeEl.setText(
			item && snapshot.duration > 0
				? `${formatClock(snapshot.currentTime)} / ${formatClock(snapshot.duration)}`
				: formatClock(snapshot.currentTime),
		);

		if (snapshot.error) {
			this.statusEl.setText(snapshot.error);
			this.statusEl.addClass("is-error");
		} else {
			this.statusEl.removeClass("is-error");
			this.statusEl.setText(
				paused
					? "已暂停"
					: playing
						? `正在朗读第 ${snapshot.segmentIndex + 1} 段`
						: loading
							? "正在准备语音…"
							: "就绪",
			);
		}

		this.renderQueue(snapshot);
		this.renderTranscript(displayItem, snapshot, isPreview);
	}

	private renderQueue(snapshot: PlayerSnapshot): void {
		this.queueCountEl.setText(String(snapshot.queue.length));
		const key = `${snapshot.itemIndex}|${snapshot.queue.map((item) => `${item.id}:${item.title}`).join("|")}`;
		if (key === this.lastQueueKey) return;
		this.lastQueueKey = key;
		this.queueListEl.empty();

		if (!snapshot.queue.length) {
			this.queueListEl.createDiv({
				cls: "myobs-tts__empty",
				text: "队列为空。把当前笔记加入队列后，可以连续朗读多篇。",
			});
			return;
		}

		snapshot.queue.forEach((item, index) => {
			const row = this.queueListEl.createDiv({
				cls: `myobs-tts__queue-item${index === snapshot.itemIndex ? " is-current" : ""}`,
			});
			const icon = row.createDiv({ cls: "myobs-tts__queue-icon" });
			setIcon(icon, item.kind === "summary" ? "sparkles" : "file-text");
			const body = row.createDiv({ cls: "myobs-tts__queue-body" });
			body.createDiv({ cls: "myobs-tts__queue-title", text: item.title });
			body.createDiv({
				cls: "myobs-tts__queue-meta",
				text: `${kindLabel(item.kind)} · ${item.segments.length} 段 · ${countChars(item.text)}`,
			});
			const remove = row.createEl("button", {
				cls: "clickable-icon myobs-tts__queue-remove",
				attr: { "aria-label": "移出队列", title: "移出队列" },
			});
			remove.type = "button";
			setIcon(remove, "x");
			remove.addEventListener("click", (event) => {
				event.stopPropagation();
				this.plugin.player.removeFromQueue(item.id);
			});
			row.addEventListener("click", () => void this.plugin.player.playItem(index));
		});
	}

	private renderTranscript(item: QueueItem | null, snapshot: PlayerSnapshot, isPreview: boolean): void {
		const key = item ? `${item.id}:${item.segments.length}:${item.title}:${isPreview ? "preview" : "queue"}` : "empty";
		const changed = key !== this.lastItemKey;
		if (changed) {
			this.lastItemKey = key;
			this.transcriptListEl.empty();
			if (!item) {
				this.transcriptTitle.setText("朗读文本");
				this.transcriptBadge.setText("笔记");
				this.transcriptMeta.setText("0 段");
				this.transcriptListEl.createDiv({ cls: "myobs-tts__empty", text: "打开一篇 Markdown 笔记后，这里会显示分段文本。" });
				return;
			}
			this.transcriptTitle.setText(item.title);
			this.transcriptBadge.setText(isPreview ? "预览" : kindLabel(item.kind));
			this.transcriptMeta.setText(`${item.segments.length} 段 · ${countChars(item.text)}`);
			item.segments.forEach((segment, index) => {
				const row = this.transcriptListEl.createDiv({ cls: "myobs-tts__segment" });
				row.dataset.index = String(index);
				row.createSpan({ cls: "myobs-tts__segment-index", text: String(index + 1) });
				row.createSpan({ cls: "myobs-tts__segment-text", text: segment });
				row.addEventListener("click", () => {
					if (isPreview) {
						void this.plugin.readCurrentNote(index);
						return;
					}
					this.plugin.player.seekSegment(index);
				});
			});
		}

		if (!item) return;
		const activeIndex = isPreview ? -1 : snapshot.segmentIndex;
		const rows = this.transcriptListEl.querySelectorAll<HTMLElement>(".myobs-tts__segment");
		rows.forEach((row, index) => {
			const active = index === activeIndex;
			row.toggleClass("is-active", active);
			if (active) row.scrollIntoView({ block: "nearest" });
		});
	}

	private async runSummary(): Promise<void> {
		if (this.plugin.summaryBusy) return;
		this.summaryButton.disabled = true;
		this.summaryButton.setText("概括中…");
		try {
			await this.plugin.summarizeCurrent();
		} finally {
			this.summaryButton.setText("概括后朗读");
			this.summaryButton.disabled = false;
		}
	}

	private async exportAudio(): Promise<void> {
		this.exportButton.disabled = true;
		this.exportButton.setText("导出中…");
		try {
			await this.plugin.exportCurrent((done, total) => {
				this.statusEl.setText(`正在合成音频 ${done}/${total}`);
			});
		} finally {
			this.exportButton.setText("导出音频");
			this.exportButton.disabled = this.plugin.settings.engine === "system";
		}
	}
}

export class TtsReaderSettingTab extends PluginSettingTab {
	plugin: TtsReaderPlugin;

	constructor(app: App, plugin: TtsReaderPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("myobs-tts-settings");
		containerEl.createEl("h2", { text: "语音朗读" });
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text: "Edge TTS 免费、音色自然；系统语音离线可用。AI 摘要会调用你配置的 OpenAI 兼容接口。",
		});

		new Setting(containerEl).setName("朗读").setHeading();

		new Setting(containerEl)
			.setName("默认引擎")
			.setDesc("Edge TTS 需要联网；系统语音使用设备自带音色。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("edge", "Edge TTS（在线）")
					.addOption("system", "系统语音（离线）")
					.setValue(this.plugin.settings.engine)
					.onChange(async (value) => {
						await this.plugin.applySettings({ engine: value as TtsEngine });
						this.display();
					}),
			);

		const edgeSetting = new Setting(containerEl)
			.setName("Edge 音色")
			.setDesc("正在加载音色列表…")
			.addDropdown((dropdown) => {
				dropdown.addOption(this.plugin.settings.edgeVoice, this.plugin.settings.edgeVoice);
				dropdown.setValue(this.plugin.settings.edgeVoice).onChange(async (value) => {
					await this.plugin.applySettings({ edgeVoice: value });
				});
			});
		void this.plugin.getEdgeVoices().then((voices) => {
			if (!edgeSetting.settingEl.isConnected) return;
			edgeSetting.setDesc(`共 ${voices.length} 个音色；中文音色排在前面。`);
			const select = edgeSetting.controlEl.querySelector<HTMLSelectElement>("select");
			if (!select) return;
			select.empty();
			const chinese = voices.filter((voice) => (voice.Locale ?? "").startsWith("zh"));
			const others = voices.filter((voice) => !(voice.Locale ?? "").startsWith("zh"));
			const append = (parent: HTMLElement, list: EdgeVoice[]): void => {
				for (const voice of list) {
					const id = voice.ShortName || voice.Name;
					parent.createEl("option", { value: id, text: formatEdgeVoiceLabel(voice) });
				}
			};
			if (chinese.length) append(select.createEl("optgroup", { attr: { label: "中文音色" } }), chinese);
			if (others.length) append(select.createEl("optgroup", { attr: { label: "其他语言" } }), others);
			select.value = this.plugin.settings.edgeVoice;
		});

		const systemSetting = new Setting(containerEl)
			.setName("系统音色")
			.setDesc("正在读取系统语音…")
			.addDropdown((dropdown) => {
				dropdown.addOption("", "自动选择中文音色");
				dropdown.setValue(this.plugin.settings.systemVoice).onChange(async (value) => {
					await this.plugin.applySettings({ systemVoice: value });
				});
			});
		void this.plugin.getSystemVoices().then((voices) => {
			if (!systemSetting.settingEl.isConnected) return;
			systemSetting.setDesc(voices.length ? `共 ${voices.length} 个系统音色。` : "当前环境没有检测到系统语音。");
			const select = systemSetting.controlEl.querySelector<HTMLSelectElement>("select");
			if (!select) return;
			select.empty();
			select.createEl("option", { value: "", text: "自动选择中文音色" });
			for (const voice of voices) {
				select.createEl("option", { value: voice.voiceURI, text: `${voice.name} · ${voice.lang}` });
			}
			select.value = this.plugin.settings.systemVoice;
		});

		new Setting(containerEl)
			.setName("语速")
			.setDesc("0.5× 到 2.0×；调整后从下一段开始生效。")
			.addSlider((slider) =>
				slider
					.setLimits(0.5, 2, 0.05)
					.setValue(this.plugin.settings.rate)
					.setDynamicTooltip()
					.onChange(async (value) => {
						await this.plugin.applySettings({ rate: value });
					}),
			);

		new Setting(containerEl)
			.setName("音量")
			.addSlider((slider) =>
				slider
					.setLimits(0, 1, 0.05)
					.setValue(this.plugin.settings.volume)
					.setDynamicTooltip()
					.onChange(async (value) => {
						await this.plugin.applySettings({ volume: value });
					}),
			);

		new Setting(containerEl)
			.setName("分段长度")
			.setDesc("每段最多多少个字符，越小首段出声越快，但请求次数更多。")
			.addText((text) =>
				text
					.setValue(String(this.plugin.settings.maxSegmentChars))
					.setPlaceholder("420")
					.onChange(async (value) => {
						const number = Number(value);
						if (!Number.isFinite(number)) return;
						await this.plugin.applySettings({ maxSegmentChars: Math.round(number) });
					}),
			);

		new Setting(containerEl)
			.setName("读完自动下一篇")
			.setDesc("队列中还有内容时继续朗读。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoNext).onChange(async (value) => {
					await this.plugin.applySettings({ autoNext: value });
				}),
			);

		new Setting(containerEl)
			.setName("循环当前笔记")
			.setDesc("读完最后一段后从第一段重新开始。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.loopItem).onChange(async (value) => {
					await this.plugin.applySettings({ loopItem: value });
				}),
			);

		new Setting(containerEl).setName("文本清洗").setHeading();

		const toggles: Array<[keyof TtsSettings, string, string]> = [
			["includeCode", "朗读代码块", "默认跳过 ``` 代码块，避免朗读大量符号。"],
			["includeTables", "朗读表格", "默认跳过 Markdown 表格；开启后按单元格朗读。"],
			["includeLinks", "保留链接文字", "关闭后会连链接文字一起删除，只读正文。"],
			["includeFrontmatter", "朗读属性", "默认跳过 frontmatter；开启后会读属性值。"],
			["includeComments", "朗读注释", "默认跳过 %% %% 与 HTML 注释。"],
		];
		for (const [key, name, description] of toggles) {
			new Setting(containerEl)
				.setName(name)
				.setDesc(description)
				.addToggle((toggle) =>
					toggle.setValue(Boolean(this.plugin.settings[key])).onChange(async (value) => {
						await this.plugin.applySettings({ [key]: value } as Partial<TtsSettings>);
					}),
				);
		}

		new Setting(containerEl).setName("AI 摘要").setHeading();
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text: "支持 OpenAI、DeepSeek、通义、智谱、Ollama 等 OpenAI 兼容接口。API Key 留空时不会发送 Authorization 头，适合本地服务。",
		});

		new Setting(containerEl)
			.setName("API 地址")
			.setDesc("例如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1")
			.addText((text) =>
				text
					.setValue(this.plugin.settings.apiBaseUrl)
					.setPlaceholder("https://api.openai.com/v1")
					.onChange(async (value) => {
						await this.plugin.applySettings({ apiBaseUrl: value.trim() });
					}),
			);

		new Setting(containerEl)
			.setName("API Key")
			.setDesc("只保存在当前库的插件数据里。")
			.addText((text) => {
				text
					.setValue(this.plugin.settings.apiKey)
					.setPlaceholder("sk-…")
					.onChange(async (value) => {
						await this.plugin.applySettings({ apiKey: value.trim() });
					});
				text.inputEl.type = "password";
			});

		new Setting(containerEl)
			.setName("模型")
			.addText((text) =>
				text
					.setValue(this.plugin.settings.model)
					.setPlaceholder("gpt-4o-mini")
					.onChange(async (value) => {
						await this.plugin.applySettings({ model: value.trim() });
					}),
			);

		new Setting(containerEl)
			.setName("默认摘要比例")
			.setDesc("越大保留的细节越多，朗读时间也越长。")
			.addDropdown((dropdown) => {
				for (const ratio of SUMMARY_RATIOS) dropdown.addOption(String(ratio), `${ratio}%`);
				dropdown.setValue(String(this.plugin.settings.summaryRatio)).onChange(async (value) => {
					await this.plugin.applySettings({ summaryRatio: Number(value) });
				});
			});
	}
}