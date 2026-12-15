/**
 * 朗读播放器：统一管理 Edge TTS 音频与系统语音，负责队列、分段、
 * 暂停/继续、进度和导出。UI 只订阅快照，不直接操作音频对象。
 */
import { synthesizeAll, synthesizeEdge } from "./edge";
import { SystemTts } from "./system";
import type { TtsSettings } from "./settings";

export type TtsEngine = "edge" | "system";
export type ReaderState = "idle" | "loading" | "playing" | "paused";

export interface QueueItem {
	id: string;
	title: string;
	path?: string;
	text: string;
	segments: string[];
	kind: "note" | "selection" | "summary";
	summaryRatio?: number;
}

export interface PlayerSnapshot {
	state: ReaderState;
	engine: TtsEngine;
	queue: QueueItem[];
	itemIndex: number;
	itemCount: number;
	itemTitle: string;
	segmentIndex: number;
	segmentCount: number;
	segmentText: string;
	segmentProgress: number;
	currentTime: number;
	duration: number;
	error: string;
}

type Listener = (snapshot: PlayerSnapshot) => void;

export class ReaderPlayer {
	private settings: TtsSettings;
	private queue: QueueItem[] = [];
	private itemIndex = 0;
	private segmentIndex = 0;
	private state: ReaderState = "idle";
	private error = "";
	private segmentProgress = 0;
	private currentTime = 0;
	private duration = 0;
	private audio: HTMLAudioElement | null = null;
	private audioUrl = "";
	private abort: AbortController | null = null;
	private exportAbort: AbortController | null = null;
	private token = 0;
	private readonly system = new SystemTts();
	private readonly listeners = new Set<Listener>();

	constructor(settings: TtsSettings) {
		this.settings = settings;
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		listener(this.snapshot());
		return () => this.listeners.delete(listener);
	}

	snapshot(): PlayerSnapshot {
		const item = this.currentItem;
		const segments = item?.segments ?? [];
		return {
			state: this.state,
			engine: this.settings.engine,
			queue: this.queue,
			itemIndex: this.itemIndex,
			itemCount: this.queue.length,
			itemTitle: item?.title ?? "",
			segmentIndex: segments.length ? Math.min(this.segmentIndex, segments.length - 1) : 0,
			segmentCount: segments.length,
			segmentText: segments[this.segmentIndex] ?? "",
			segmentProgress: this.segmentProgress,
			currentTime: this.currentTime,
			duration: this.duration,
			error: this.error,
		};
	}

	get currentItem(): QueueItem | null {
		return this.queue[this.itemIndex] ?? null;
	}

	get playing(): boolean {
		return this.state === "playing" || this.state === "loading";
	}

	updateSettings(settings: TtsSettings): void {
		const engineChanged = settings.engine !== this.settings.engine;
		this.settings = settings;
		if (this.audio) this.audio.volume = Math.max(0, Math.min(1, settings.volume));
		if (engineChanged) {
			this.stop();
			this.emit();
		}
	}

	replaceQueue(items: QueueItem[], autoplay = true): void {
		this.stopInternal();
		this.queue = items.slice();
		this.itemIndex = 0;
		this.segmentIndex = 0;
		this.error = "";
		if (!this.queue.length) {
			this.state = "idle";
			this.emit();
			return;
		}
		this.itemIndex = 0;
		if (autoplay) void this.playSegment(0);
		else this.emit();
	}

	addToQueue(item: QueueItem, playIfIdle = false): void {
		if (this.queue.some((existing) => existing.id === item.id)) return;
		this.queue.push(item);
		if (playIfIdle && this.state === "idle") {
			this.itemIndex = this.queue.length - 1;
			void this.playSegment(0);
		} else {
			this.emit();
		}
	}

	removeFromQueue(id: string): void {
		const index = this.queue.findIndex((item) => item.id === id);
		if (index < 0) return;
		const wasCurrent = index === this.itemIndex;
		if (wasCurrent) this.stopInternal();
		this.queue.splice(index, 1);
		if (this.queue.length === 0) {
			this.itemIndex = 0;
			this.segmentIndex = 0;
			this.state = "idle";
		} else if (index < this.itemIndex) {
			this.itemIndex--;
		} else if (wasCurrent) {
			this.itemIndex = Math.min(index, this.queue.length - 1);
			this.segmentIndex = 0;
			this.state = "idle";
		}
		this.emit();
	}

	clearQueue(): void {
		this.stopInternal();
		this.queue = [];
		this.itemIndex = 0;
		this.segmentIndex = 0;
		this.state = "idle";
		this.error = "";
		this.emit();
	}

	playQueue(items?: QueueItem[], startIndex = 0): void {
		if (items) this.queue = items.slice();
		if (!this.queue.length) return;
		this.itemIndex = Math.max(0, Math.min(startIndex, this.queue.length - 1));
		void this.playItem(this.itemIndex);
	}

	async playItem(index: number, startSegment = 0): Promise<void> {
		if (!this.queue[index]) return;
		this.stopInternal();
		this.itemIndex = index;
		this.segmentIndex = Math.max(0, startSegment);
		this.error = "";
		await this.playSegment(this.segmentIndex);
	}

	async playSegment(index: number): Promise<void> {
		const item = this.currentItem;
		if (!item) {
			this.stop();
			return;
		}
		if (index >= item.segments.length) {
			this.finishItem();
			return;
		}

		const token = ++this.token;
		this.stopAudio();
		this.system.stop();
		this.abort?.abort();
		this.abort = null;
		this.segmentIndex = index;
		this.segmentProgress = 0;
		this.currentTime = 0;
		this.duration = 0;
		this.error = "";
		this.state = "loading";
		this.emit();

		if (this.settings.engine === "system") {
			try {
				this.state = "playing";
				this.emit();
				await this.system.speak(item.segments[index] as string, {
					voiceUri: this.settings.systemVoice || undefined,
					rate: this.settings.rate,
					volume: this.settings.volume,
					onBoundary: (charIndex) => {
						if (token !== this.token) return;
						const segment = item.segments[index] as string;
						this.segmentProgress = segment.length ? Math.min(1, charIndex / segment.length) : 0;
						this.emit();
					},
				});
				if (token !== this.token) return;
				this.handleSegmentEnded(token);
			} catch (error) {
				if (token !== this.token) return;
				this.fail(error);
			}
			return;
		}

		const controller = new AbortController();
		this.abort = controller;
		try {
			const audioData = await synthesizeEdge(item.segments[index] as string, this.edgeOptions(), controller.signal);
			if (token !== this.token) return;
			if (!audioData.byteLength) throw new Error("语音合成返回了空音频");
			const audio = this.ensureAudio();
			this.revokeAudioUrl();
			this.audioUrl = URL.createObjectURL(new Blob([audioData], { type: "audio/mpeg" }));
			audio.src = this.audioUrl;
			audio.volume = Math.max(0, Math.min(1, this.settings.volume));
			await audio.play();
			if (token !== this.token) return;
			this.state = "playing";
			this.emit();
		} catch (error) {
			if (token !== this.token) return;
			if (error instanceof DOMException && error.name === "AbortError") return;
			this.fail(error);
		}
	}

	pause(): void {
		if (this.state !== "playing") return;
		if (this.settings.engine === "system") this.system.pause();
		else this.audio?.pause();
		this.state = "paused";
		this.emit();
	}

	resume(): void {
		if (this.state !== "paused") return;
		if (this.settings.engine === "system") this.system.resume();
		else {
			const audio = this.audio;
			if (audio) void audio.play().catch((error: unknown) => this.fail(error));
		}
		this.state = "playing";
		this.emit();
	}

	toggle(): void {
		if (this.state === "playing") this.pause();
		else if (this.state === "paused") this.resume();
		else if (this.queue.length) void this.playItem(this.itemIndex, this.segmentIndex);
	}

	stop(): void {
		this.stopInternal();
		this.state = "idle";
		this.emit();
	}

	nextItem(): void {
		if (this.itemIndex + 1 >= this.queue.length) return;
		void this.playItem(this.itemIndex + 1);
	}

	previousItem(): void {
		if (this.itemIndex <= 0) return;
		void this.playItem(this.itemIndex - 1);
	}

	nextSegment(): void {
		const item = this.currentItem;
		if (!item) return;
		if (this.segmentIndex + 1 < item.segments.length) void this.playSegment(this.segmentIndex + 1);
		else this.finishItem();
	}

	previousSegment(): void {
		if (!this.currentItem) return;
		void this.playSegment(Math.max(0, this.segmentIndex - 1));
	}

	seekSegment(index: number): void {
		if (!this.currentItem) return;
		void this.playSegment(index);
	}

	systemVoices(): Promise<SpeechSynthesisVoice[]> {
		return this.system.voices();
	}

	async exportCurrentAudio(onProgress?: (done: number, total: number) => void): Promise<Blob> {
		const item = this.currentItem;
		if (!item) throw new Error("请先选择要导出的笔记");
		if (this.settings.engine === "system") throw new Error("系统语音不支持导出，请切换到 Edge TTS");
		this.exportAbort?.abort();
		const controller = new AbortController();
		this.exportAbort = controller;
		try {
			const buffer = await synthesizeAll(item.segments, this.edgeOptions(), onProgress, controller.signal);
			return new Blob([buffer], { type: "audio/mpeg" });
		} finally {
			if (this.exportAbort === controller) this.exportAbort = null;
		}
	}

	private edgeOptions(): { voice: string; rate: number } {
		return {
			voice: this.settings.edgeVoice || "zh-CN-XiaoxiaoNeural",
			rate: Math.max(-50, Math.min(100, Math.round((this.settings.rate - 1) * 100))),
		};
	}

	private ensureAudio(): HTMLAudioElement {
		if (this.audio) return this.audio;
		const audio = new Audio();
		audio.preload = "auto";
		audio.addEventListener("timeupdate", () => {
			this.currentTime = audio.currentTime || 0;
			this.duration = Number.isFinite(audio.duration) ? audio.duration : 0;
			this.segmentProgress = this.duration > 0 ? Math.min(1, this.currentTime / this.duration) : 0;
			this.emit();
		});
		audio.addEventListener("loadedmetadata", () => {
			this.duration = Number.isFinite(audio.duration) ? audio.duration : 0;
			this.emit();
		});
		audio.addEventListener("ended", () => {
			const token = this.token;
			this.currentTime = this.duration;
			this.segmentProgress = 1;
			this.handleSegmentEnded(token);
		});
		audio.addEventListener("error", () => {
			if (!audio.getAttribute("src") || this.state === "idle") return;
			this.fail(new Error("音频播放失败"));
		});
		this.audio = audio;
		return audio;
	}

	private handleSegmentEnded(token: number): void {
		if (token !== this.token) return;
		const item = this.currentItem;
		if (!item) return;
		if (this.segmentIndex + 1 < item.segments.length) {
			void this.playSegment(this.segmentIndex + 1);
			return;
		}
		this.finishItem();
	}

	private finishItem(): void {
		if (this.settings.loopItem) {
			void this.playSegment(0);
			return;
		}
		if (this.settings.autoNext && this.itemIndex + 1 < this.queue.length) {
			void this.playItem(this.itemIndex + 1);
			return;
		}
		this.stopInternal();
		this.state = "idle";
		this.segmentProgress = 1;
		this.emit();
	}

	private fail(error: unknown): void {
		const message = error instanceof Error ? error.message : String(error);
		this.stopInternal();
		this.state = "idle";
		this.error = message;
		this.emit();
	}

	private stopInternal(): void {
		this.state = "idle";
		this.token++;
		this.abort?.abort();
		this.abort = null;
		this.exportAbort?.abort();
		this.exportAbort = null;
		this.system.stop();
		this.stopAudio();
		this.currentTime = 0;
		this.duration = 0;
		this.segmentProgress = 0;
	}

	private stopAudio(): void {
		if (!this.audio) return;
		this.audio.pause();
		this.audio.removeAttribute("src");
		this.audio.load();
		this.revokeAudioUrl();
	}

	private revokeAudioUrl(): void {
		if (!this.audioUrl) return;
		URL.revokeObjectURL(this.audioUrl);
		this.audioUrl = "";
	}

	private emit(): void {
		const snapshot = this.snapshot();
		for (const listener of this.listeners) listener(snapshot);
	}

	dispose(): void {
		this.stopInternal();
		this.system.dispose();
		this.listeners.clear();
		if (this.audio) {
			this.audio.src = "";
			this.audio = null;
		}
	}
}