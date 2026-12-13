/**
 * 屏幕常亮（2026-12-13 用户需求）。
 *
 * 桌面端优先用 Electron 的 powerSaveBlocker（prevent-display-sleep），
 * 它在窗口最小化/页面隐藏时仍然有效；移动端或拿不到 remote 时退回
 * 浏览器的 Screen Wake Lock API。调用方按“理由”持有/释放（manual、
 * startup、sync），只要还有一个理由就不释放，避免两个同步任务互相
 * 把对方的常亮关掉。
 */
import { Platform } from "obsidian";

type ElectronPowerSaveBlocker = {
	start: (type: "prevent-app-suspension" | "prevent-display-sleep") => number;
	stop: (id: number) => void;
	isStarted: (id: number) => boolean;
};

type WakeLockSentinelLike = {
	release: () => Promise<void>;
	addEventListener?: (name: string, cb: () => void) => void;
};

export class ScreenWakeService {
	private readonly reasons = new Set<string>();
	private blockerId: number | null = null;
	private sentinel: WakeLockSentinelLike | null = null;
	private visibilityHook: (() => void) | null = null;

	constructor() {
		this.visibilityHook = () => {
			if (document.visibilityState === "visible" && this.reasons.size > 0) {
				void this.acquire();
			}
		};
		document.addEventListener("visibilitychange", this.visibilityHook);
	}

	get active(): boolean {
		return this.reasons.size > 0;
	}

	has(reason: string): boolean {
		return this.reasons.has(reason);
	}

	/** 持有一条常亮理由；重复调用无副作用。 */
	hold(reason: string): void {
		const wasEmpty = this.reasons.size === 0;
		this.reasons.add(reason);
		if (wasEmpty) void this.acquire();
	}

	/** 释放一条理由；最后一条释放后才真正允许息屏。 */
	release(reason: string): void {
		if (!this.reasons.delete(reason)) return;
		if (this.reasons.size === 0) this.releaseHardware();
	}

	dispose(): void {
		this.reasons.clear();
		this.releaseHardware();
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

	private async acquire(): Promise<void> {
		const blocker = this.powerSaveBlocker();
		if (blocker) {
			try {
				if (this.blockerId === null || !blocker.isStarted(this.blockerId)) {
					this.blockerId = blocker.start("prevent-display-sleep");
				}
				return;
			} catch {
				this.blockerId = null;
			}
		}
		if (this.sentinel) return;
		try {
			const wakeLock = (navigator as unknown as {
				wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
			}).wakeLock;
			if (!wakeLock) return;
			const sentinel = await wakeLock.request("screen");
			this.sentinel = sentinel;
			sentinel.addEventListener?.("release", () => {
				if (this.sentinel === sentinel) this.sentinel = null;
			});
		} catch {
			// 页面不可见/系统拒绝时不强求；可见后 visibilitychange 会重试。
			this.sentinel = null;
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
	}
}
