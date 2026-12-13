/**
 * 屏幕常亮（2026-12-13 用户需求）。
 *
 * 桌面端优先用 Electron 的 powerSaveBlocker（prevent-display-sleep），
 * 它在窗口最小化/页面隐藏时仍然有效。移动端依次尝试：
 *   1. Capacitor 的 KeepAwake 插件（如果宿主内置）；
 *   2. 浏览器 Screen Wake Lock API；
 *   3. 1x1 静音 MP4 循环播放兜底（部分 Android WebView / iOS WKWebView
 *      不暴露 Wake Lock，但会把“正在播放媒体”视为不休眠）。
 * 调用方按“理由”持有/释放（manual、startup、sync），只要还有一个理由
 * 就不释放，避免两个同步任务互相把对方的常亮关掉。
 */
import { Platform } from "obsidian";
import { WAKE_VIDEO_MP4 } from "./screenWakeVideo";

type ElectronPowerSaveBlocker = {
	start: (type: "prevent-app-suspension" | "prevent-display-sleep") => number;
	stop: (id: number) => void;
	isStarted: (id: number) => boolean;
};

type WakeLockSentinelLike = {
	release: () => Promise<void>;
	addEventListener?: (name: "release", cb: () => void) => void;
};

type WakeLockLike = {
	request: (type: "screen") => Promise<WakeLockSentinelLike>;
};

type KeepAwakePlugin = {
	keepAwake: () => Promise<unknown>;
	allowSleep?: () => Promise<unknown>;
	isSupported?: () => Promise<{ isSupported?: boolean }>;
};

export type ScreenWakeMode = "desktop" | "native" | "wake-lock" | "video" | "none";

export class ScreenWakeService {
	private readonly reasons = new Set<string>();
	private blockerId: number | null = null;
	private sentinel: WakeLockSentinelLike | null = null;
	private nativeHeld = false;
	private nativePlugin: KeepAwakePlugin | null = null;
	private nativeUnsupported = false;
	private video: HTMLVideoElement | null = null;
	private videoPromise: Promise<boolean> | null = null;
	private gestureHook: (() => void) | null = null;
	private visibilityHook: (() => void) | null = null;
	private acquireFlight: Promise<void> | null = null;
	private currentMode: ScreenWakeMode = "none";
	private disposed = false;

	constructor() {
		this.visibilityHook = () => {
			if (this.disposed) return;
			if (document.visibilityState === "visible") {
				void this.acquire();
			} else if (!Platform.isDesktopApp) {
				// 移动端进入后台没必要让屏幕/解码器继续工作；可见后重新申请。
				this.releaseHardware();
			}
		};
		document.addEventListener("visibilitychange", this.visibilityHook);
	}

	get active(): boolean {
		return this.reasons.size > 0;
	}

	get mode(): ScreenWakeMode {
		return this.currentMode;
	}

	get modeLabel(): string {
		switch (this.currentMode) {
			case "desktop":
				return "桌面防休眠";
			case "native":
				return "Capacitor KeepAwake";
			case "wake-lock":
				return "Screen Wake Lock";
			case "video":
				return "静音视频兜底";
			default:
				return "当前环境不支持";
		}
	}

	has(reason: string): boolean {
		return this.reasons.has(reason);
	}

	/** 持有一条常亮理由；重复调用无副作用。 */
	hold(reason: string): void {
		if (this.disposed) return;
		const wasEmpty = this.reasons.size === 0;
		this.reasons.add(reason);
		// 首次持有，或上次申请失败（且不在等待用户手势）时重试。
		if (wasEmpty || (this.currentMode === "none" && !this.gestureHook)) {
			void this.acquire();
		}
	}

	/** 释放一条理由；最后一条释放后才真正允许息屏。 */
	release(reason: string): void {
		if (!this.reasons.delete(reason)) return;
		if (this.reasons.size === 0) this.releaseHardware();
	}

	dispose(): void {
		this.disposed = true;
		this.reasons.clear();
		this.releaseHardware();
		this.removeGestureHook();
		if (this.visibilityHook) {
			document.removeEventListener("visibilitychange", this.visibilityHook);
			this.visibilityHook = null;
		}
	}

	private powerSaveBlocker(): ElectronPowerSaveBlocker | null {
		if (!Platform.isDesktopApp) return null;
		try {
			const req = (window as unknown as { require?: (id: string) => unknown }).require;
			const electron = req?.("electron") as { remote?: { powerSaveBlocker?: ElectronPowerSaveBlocker } } | undefined;
			const blocker = electron?.remote?.powerSaveBlocker;
			return blocker ?? null;
		} catch {
			return null;
		}
	}

	private keepAwakePlugin(): KeepAwakePlugin | null {
		if (this.nativeUnsupported) return null;
		try {
			const capacitor = (window as unknown as {
				Capacitor?: { Plugins?: { KeepAwake?: KeepAwakePlugin } };
			}).Capacitor;
			const plugin = capacitor?.Plugins?.KeepAwake;
			if (plugin && typeof plugin.keepAwake === "function") return plugin;
		} catch {
			/* 宿主没有 Capacitor 插件注册表 */
		}
		this.nativeUnsupported = true;
		return null;
	}

	private acquire(): Promise<void> {
		if (this.disposed || this.reasons.size === 0) return Promise.resolve();
		if (this.acquireFlight) return this.acquireFlight;
		const flight = this.acquireNow().finally(() => {
			if (this.acquireFlight === flight) this.acquireFlight = null;
		});
		this.acquireFlight = flight;
		return flight;
	}

	private async acquireNow(): Promise<void> {
		if (this.disposed || this.reasons.size === 0) return;

		const blocker = this.powerSaveBlocker();
		if (blocker) {
			try {
				if (this.blockerId === null || !blocker.isStarted(this.blockerId)) {
					this.blockerId = blocker.start("prevent-display-sleep");
				}
				this.currentMode = "desktop";
				return;
			} catch {
				this.blockerId = null;
			}
		}

		if (!Platform.isDesktopApp) {
			if (this.nativeHeld) {
				this.currentMode = "native";
				return;
			}
			if (await this.tryNative()) return;
			if (this.disposed || this.reasons.size === 0) {
				this.releaseHardware();
				return;
			}
		}

		if (await this.tryWakeLock()) return;
		if (this.disposed || this.reasons.size === 0) {
			this.releaseHardware();
			return;
		}
		if (await this.tryVideo()) return;
		this.currentMode = "none";
	}

	private async tryNative(): Promise<boolean> {
		const plugin = this.keepAwakePlugin();
		if (!plugin) return false;
		try {
			if (plugin.isSupported) {
				const supported = await plugin.isSupported();
				if (supported?.isSupported === false) {
					this.nativeUnsupported = true;
					return false;
				}
			}
			await plugin.keepAwake();
			if (this.disposed || this.reasons.size === 0) {
				void plugin.allowSleep?.().catch(() => undefined);
				return false;
			}
			this.nativePlugin = plugin;
			this.nativeHeld = true;
			this.currentMode = "native";
			return true;
		} catch {
			// 插件存在但未在当前 App 注册时，调用会抛 "not implemented"。
			this.nativeUnsupported = true;
			return false;
		}
	}

	private async tryWakeLock(): Promise<boolean> {
		if (this.sentinel) {
			this.currentMode = "wake-lock";
			return true;
		}
		if (document.visibilityState !== "visible") return false;
		const wakeLock = (navigator as unknown as { wakeLock?: WakeLockLike }).wakeLock;
		if (!wakeLock) return false;
		try {
			const sentinel = await wakeLock.request("screen");
			if (this.disposed || this.reasons.size === 0) {
				void sentinel.release().catch(() => undefined);
				return false;
			}
			this.sentinel = sentinel;
			sentinel.addEventListener?.("release", () => {
				if (this.sentinel === sentinel) this.sentinel = null;
			});
			this.currentMode = "wake-lock";
			return true;
		} catch {
			return false;
		}
	}

	private tryVideo(): Promise<boolean> {
		// 桌面端已经有 Electron blocker；只有移动端 WebView 才需要视频兜底。
		if (Platform.isDesktopApp) return Promise.resolve(false);
		if (this.videoPromise) return this.videoPromise;
		this.videoPromise = this.startVideo().finally(() => {
			this.videoPromise = null;
		});
		return this.videoPromise;
	}

	private async startVideo(): Promise<boolean> {
		if (!document.body) {
			this.installGestureHook();
			return false;
		}
		let video = this.video;
		if (!video) {
			video = this.createVideo();
			this.video = video;
			document.body.appendChild(video);
		}
		try {
			const playing = video.play();
			if (playing && typeof playing.then === "function") await playing;
			if (this.disposed || this.reasons.size === 0) {
				this.stopVideo();
				return false;
			}
			this.removeGestureHook();
			this.currentMode = "video";
			return true;
		} catch {
			// iOS/Android 在无用户手势时可能拒绝自动播放；等第一次触摸再试。
			this.installGestureHook();
			return false;
		}
	}

	private createVideo(): HTMLVideoElement {
		const video = document.createElement("video");
		video.src = WAKE_VIDEO_MP4;
		video.loop = true;
		// 不能 muted：Chrome 会把“无音频的后台视频”当成 video-only 媒体，
		// 为省电主动暂停；这段 MP4 自带静音音轨，保持音轨存在但音量为 0。
		video.muted = false;
		video.volume = 0;
		video.playsInline = true;
		video.autoplay = false;
		video.controls = false;
		video.preload = "auto";
		video.tabIndex = -1;
		video.setAttribute("aria-hidden", "true");
		video.setAttribute("playsinline", "");
		// 必须保持 1px 的渲染占位；display:none 会让部分 WebView 暂停视频。
		video.style.cssText =
			"position:fixed;left:-1px;top:-1px;width:1px;height:1px;opacity:0;pointer-events:none;";
		try {
			video.disablePictureInPicture = true;
		} catch {
			/* 老 WebView 没有该属性 */
		}
		return video;
	}

	private stopVideo(): void {
		const video = this.video;
		this.video = null;
		if (!video) return;
		try {
			video.pause();
		} catch {
			/* ignore */
		}
		video.remove();
	}

	private installGestureHook(): void {
		if (this.gestureHook || Platform.isDesktopApp) return;
		const hook = (): void => {
			if (this.disposed || this.reasons.size === 0) {
				this.removeGestureHook();
				return;
			}
			void this.acquire();
		};
		this.gestureHook = hook;
		document.addEventListener("pointerdown", hook, { capture: true, passive: true });
		document.addEventListener("touchstart", hook, { capture: true, passive: true });
	}

	private removeGestureHook(): void {
		const hook = this.gestureHook;
		this.gestureHook = null;
		if (!hook) return;
		document.removeEventListener("pointerdown", hook, { capture: true });
		document.removeEventListener("touchstart", hook, { capture: true });
	}

	private releaseNative(): void {
		const plugin = this.nativePlugin;
		this.nativePlugin = null;
		if (!this.nativeHeld) return;
		this.nativeHeld = false;
		if (plugin?.allowSleep) {
			void plugin.allowSleep().catch(() => undefined);
		}
	}

	private releaseHardware(): void {
		if (this.blockerId !== null) {
			try {
				this.powerSaveBlocker()?.stop(this.blockerId);
			} catch {
				/* ignore */
			}
			this.blockerId = null;
		}
		const sentinel = this.sentinel;
		this.sentinel = null;
		if (sentinel) void sentinel.release().catch(() => undefined);
		this.releaseNative();
		this.stopVideo();
		if (this.reasons.size === 0) this.removeGestureHook();
		this.currentMode = "none";
	}
}
