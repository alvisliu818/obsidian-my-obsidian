/**
 * 库记录模块的运行时桥（2026-12-04 库记录从 life 拆出）。
 *
 * life 的 HOME 只是消费方：今日库变化、库记录区块、日历当日文件都要读库记录
 * 的数据和动作。这里按模块 id 懒取实例（不静态 import vault-log 的 main，
 * 免得两个模块的入口互相引用），拿不到就返回 null，调用方降级显示。
 */
import type { App } from 'obsidian';
import type { LineDiff } from '../../vault-log/src/vaultLog';
import type {
	VaultLogData,
	VaultLogRecord,
	VaultLogSettings,
	VaultLogSnapshotFile,
	VaultLogTrigger,
} from '../../vault-log/src/types';

export interface VaultLogChanges {
	added: string[];
	modified: string[];
	deleted: string[];
	renames: Array<{ from: string; to: string }>;
	totalFiles: number;
}

export interface VaultLogApi {
	data: VaultLogData;
	records: VaultLogRecord[];
	settings: VaultLogSettings;
	dayBaseline: VaultLogSnapshotFile | null;
	record(trigger?: VaultLogTrigger): Promise<VaultLogRecord>;
	scheduleSave(): void;
	refreshEditorDiffs(): Promise<void>;
	openModifiedFileWithDiff(path: string): Promise<void>;
	openRecordDiffView(path: string): Promise<void>;
	getRecordDiff(path: string): Promise<LineDiff | null>;
	revertRecordFile(path: string): Promise<boolean>;
	todayChanges(): VaultLogChanges | null;
	filesOnDate(key: string): { added: string[]; modified: string[] } | null;
	markReminded(dateKey: string): void;
	renderSettingsInto(el: HTMLElement, onChange: () => void): void;
	openPanel(): Promise<void>;
}

/** 取库记录模块实例；未启用/未加载返回 null。 */
export function vaultLogApi(app: App): VaultLogApi | null {
	const host = (app as unknown as {
		plugins?: { plugins?: Record<string, { moduleInstance?: (id: string) => unknown } | undefined> };
	}).plugins?.plugins?.['obsidian-my-obsidian'];
	const inst = host?.moduleInstance?.('vault-log') as Partial<VaultLogApi> | undefined;
	if (!inst || typeof inst.record !== 'function' || !inst.data) return null;
	return inst as VaultLogApi;
}
