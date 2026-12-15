/**
 * 浏览器原生语音合成（Web Speech API）封装。
 * 系统音色、离线可用；不支持音频导出。
 */

export interface SystemSpeakOptions {
	voiceUri?: string;
	rate: number;
	pitch?: number;
	volume: number;
	onBoundary?: (charIndex: number) => void;
}

export function systemTtsSupported(): boolean {
	return typeof window !== "undefined" && "speechSynthesis" in window;
}

export class SystemTts {
	private current: SpeechSynthesisUtterance | null = null;
	private resolveCurrent: (() => void) | null = null;
	private stopped = false;

	async voices(): Promise<SpeechSynthesisVoice[]> {
		if (!systemTtsSupported()) return [];
		const synth = window.speechSynthesis;
		const loaded = synth.getVoices();
		if (loaded.length) return loaded;
		return new Promise((resolve) => {
			let timer = 0;
			const done = (): void => {
				window.clearTimeout(timer);
				synth.removeEventListener("voiceschanged", done);
				resolve(synth.getVoices());
			};
			synth.addEventListener("voiceschanged", done);
			timer = window.setTimeout(done, 1500);
		});
	}

	get speaking(): boolean {
		return systemTtsSupported() && window.speechSynthesis.speaking;
	}

	get paused(): boolean {
		return systemTtsSupported() && window.speechSynthesis.paused;
	}

	speak(text: string, options: SystemSpeakOptions): Promise<void> {
		if (!systemTtsSupported()) return Promise.reject(new Error("当前环境不支持系统语音"));
		const content = text.trim();
		if (!content) return Promise.resolve();

		this.stop();
		this.stopped = false;

		return new Promise<void>((resolve, reject) => {
			const synth = window.speechSynthesis;
			const utterance = new SpeechSynthesisUtterance(content);
			utterance.rate = Math.max(0.5, Math.min(2, options.rate || 1));
			utterance.pitch = Math.max(0, Math.min(2, options.pitch ?? 1));
			utterance.volume = Math.max(0, Math.min(1, options.volume ?? 1));

			const voice = synth
				.getVoices()
				.find((item) => item.voiceURI === options.voiceUri || item.name === options.voiceUri);
			if (voice) utterance.voice = voice;

			this.current = utterance;
			this.resolveCurrent = resolve;

			const finish = (error?: Error): void => {
				if (this.current !== utterance) return;
				this.current = null;
				this.resolveCurrent = null;
				if (error && !this.stopped) reject(error);
				else resolve();
			};

			utterance.onstart = (): void => {
				this.stopped = false;
			};
			utterance.onboundary = (event: SpeechSynthesisEvent): void => {
				options.onBoundary?.(event.charIndex);
			};
			utterance.onend = (): void => finish();
			utterance.onerror = (event: SpeechSynthesisErrorEvent): void => {
				if (this.stopped || event.error === "interrupted" || event.error === "canceled") {
					finish();
					return;
				}
				finish(new Error(`系统语音失败：${event.error || "unknown"}`));
			};

			try {
				synth.speak(utterance);
			} catch (error) {
				finish(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	pause(): void {
		if (!this.speaking || this.paused) return;
		window.speechSynthesis.pause();
	}

	resume(): void {
		if (!this.speaking || !this.paused) return;
		window.speechSynthesis.resume();
	}

	stop(): void {
		if (!systemTtsSupported()) return;
		this.stopped = true;
		try {
			window.speechSynthesis.cancel();
		} catch {
			// ignore
		}
		const resolve = this.resolveCurrent;
		this.current = null;
		this.resolveCurrent = null;
		resolve?.();
	}

	dispose(): void {
		this.stop();
	}
}