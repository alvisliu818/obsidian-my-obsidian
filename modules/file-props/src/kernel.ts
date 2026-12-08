/**
 * file-props 的内核连接（与 md-editor 模块生命周期解耦）。
 *
 * 背景：文件属性的权威数据一直在 MyKernel 的 SQLite `file_props` 表里，
 * 但旧实现只从宿主 live map 的 `md-editor.daemonIndex` 借客户端——md-editor
 * 模块一关，内核即使能跑也没人拉起，浏览器就报「索引内核未运行」。
 *
 * 现在改成 **按需连接/拉起**：
 *   1. 先用 discovery 探活：本库已有内核（无论谁拉起的）→ 直接复用；
 *   2. 没有内核 → 用与 md-editor 相同的 dbPath 配置 spawn `MyKernel.cjs`；
 *   3. 只走 HTTP transport 的 props* op，不触发块索引 `turboSync`——
 *      文件属性不需要 blocks/fts 表，md-editor 关闭时也不该顺带全量建索引；
 *   4. 桌面端才可用；移动端返回 null，UI 保留降级提示。
 *
 * 配置来源仍是宿主 data.json 里 md-editor 的数据片（`sqliteDbDir` /
 * 索引忽略 / 常驻 / 托盘）——读的是配置，不是模块实例：md-editor 没启动时
 * 这些值也照样在。路径解析与 md-editor 共用 `shared/kernelPaths`，保证
 * 两边算出同一个库文件，不会各自拉起一个内核。
 */

import type { App } from 'obsidian';
import { findNodeExe } from '../../code-editor/src/terminal/ptyClient';
import { normalizeIgnoreConfig, type IndexIgnoreConfig } from '../../shared/indexIgnore';
import { kernelDbPath } from '../../shared/kernelPaths';
import { HttpTransport } from '../../unified-search/src/daemon/httpTransport';
import type { FilePropsRow } from './main';

/** 文件属性需要的全部内核操作 + 连接态。 */
export interface FilePropsDaemon {
	propsSet(path: string, key: string, value: string, isDir?: boolean): Promise<{ ok: true }>;
	propsDelete(path: string, key: string): Promise<{ ok: true }>;
	propsList(path: string): Promise<{ path: string; props: { key: string; value: string; updatedAt: number }[] }>;
	propsQuery(query: {
		key?: string;
		value?: string;
		folder?: string;
		ext?: string;
		path?: string;
		limit?: number;
	}): Promise<{ rows: FilePropsRow[] }>;
	/** 确保内核已连接（幂等；并发调用共享同一次启动）。 */
	ensure(): Promise<void>;
	/** 最近一次启动失败原因（成功后清空）。 */
	readonly lastError: string | null;
}

interface KernelCompatSettings {
	sqliteDbDir?: unknown;
	indexIgnoreBlacklist?: unknown;
	indexIgnoreWhitelist?: unknown;
	kernelResident?: unknown;
	kernelTray?: unknown;
	kernelEngine?: unknown;
}

export interface KernelConnectConfig {
	dbPath: string;
	scriptPath: string;
	engine: 'node' | 'rust';
	vault: string;
	extraArgs: string[];
	ignore: IndexIgnoreConfig;
	resident: boolean;
	tray: boolean;
}

/** 宿主 data.json → md-editor 数据片（模块未启动也有值）。 */
function readKernelCompatSettings(app: App): KernelCompatSettings {
	try {
		const host = (
			app as unknown as {
				plugins?: {
					plugins?: Record<string, { settings?: { modules?: Record<string, { data?: unknown }> } }>;
				};
			}
		).plugins?.plugins?.['obsidian-my-obsidian'];
		const modules = host?.settings?.modules;
		const raw = modules?.['md-editor']?.data ?? modules?.['logseq']?.data;
		return raw && typeof raw === 'object' ? (raw as KernelCompatSettings) : {};
	} catch {
		return {};
	}
}

function vaultBase(app: App): string {
	const adapter = app.vault.adapter as { getBasePath?: () => string };
	return adapter.getBasePath?.() ?? '';
}

function fsExists(path: string): boolean {
	try {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const fs = eval('require')('fs') as { existsSync(p: string): boolean };
		return fs.existsSync(path);
	} catch {
		return false;
	}
}

/** 解析连接参数（导出给单测；不启动任何进程）。 */
export function resolveKernelConnectConfig(app: App, manifestDir: string | undefined): KernelConnectConfig {
	const rawBase = vaultBase(app);
	const base = rawBase.replace(/[\\/]+$/, '');
	if (!base) throw new Error('无法解析当前库的本地路径（vault.adapter.getBasePath 不可用）');
	const dir = String(manifestDir ?? '').replace(/^\/+|\/+$/g, '');
	if (!dir) throw new Error('无法解析插件目录（manifest.dir 缺失）');

	const settings = readKernelCompatSettings(app);
	const ignore = normalizeIgnoreConfig({
		blacklist: settings.indexIgnoreBlacklist,
		whitelist: settings.indexIgnoreWhitelist,
	});
	const tray = settings.kernelTray === true;
	const extraArgs = ['--index-ignore', JSON.stringify(ignore)];
	if (tray) extraArgs.push('--tray', '--idle-exit-ms', '0');
	const rustKernel = `${base}/${dir}/tine-kernel.exe`;
	const useRust = settings.kernelEngine !== 'node' && fsExists(rustKernel);

	return {
		// 与 md-editor 的 vaultSlugOf(base) 用同一个原始 base（不额外 trim），
		// 尾斜杠差异会导致哈希不同 → 各自拉起一个内核。
		dbPath: kernelDbPath(rawBase, settings.sqliteDbDir),
		scriptPath: useRust ? rustKernel : `${base}/${dir}/MyKernel.cjs`,
		engine: useRust ? 'rust' : 'node',
		vault: base,
		extraArgs,
		ignore,
		resident: settings.kernelResident !== false,
		tray,
	};
}

/**
 * 文件属性专用内核客户端：懒连接、props* 直通、失败可重试。
 * 不是 BlockIndexDaemonClient——不预热块索引，也不缓存 blocks。
 */
export class KernelPropsClient implements FilePropsDaemon {
	private transport: HttpTransport | null = null;
	private starting: Promise<void> | null = null;
	private error: string | null = null;
	private retryAt = 0;
	private disposed = false;
	private resident = true;

	constructor(
		private readonly app: App,
		private readonly manifestDir: string | undefined,
	) {}

	get lastError(): string | null {
		return this.error;
	}

	async ensure(): Promise<void> {
		if (this.disposed) throw new Error('文件属性内核客户端已卸载');
		if (this.transport) return;
		if (this.starting) return this.starting;
		if (Date.now() < this.retryAt) throw new Error(this.error ?? '索引内核暂不可用');
		this.starting = this.start().finally(() => {
			this.starting = null;
		});
		return this.starting;
	}

	private async start(): Promise<void> {
		const cfg = resolveKernelConnectConfig(this.app, this.manifestDir);
		this.resident = cfg.resident;
		// 缺 MyKernel.cjs 时直接给可诊断错误，别让 HttpTransport 等 30s 超时。
		try {
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			const fs = eval('require')('fs') as { existsSync(p: string): boolean };
			if (!fs.existsSync(cfg.scriptPath)) throw new Error(`MyKernel.cjs 不存在：${cfg.scriptPath}`);
		} catch (e) {
			this.fail(e);
		}

		const transport = new HttpTransport({
			dbPath: cfg.dbPath,
			scriptPath: cfg.scriptPath,
			engine: cfg.engine,
			vault: cfg.vault,
			extraArgs: cfg.extraArgs,
			obsidianExe: process.execPath,
			findNode: findNodeExe,
			onEvent: () => {
				/* 文件属性不消费索引事件 */
			},
			onExit: () => {
				// 内核退出（崩溃/托盘停机）：丢弃旧 transport，下次 props 调用重连。
				if (this.transport === transport) this.transport = null;
			},
			resident: cfg.resident,
		});
		try {
			await transport.start();
			if (this.disposed) {
				if (cfg.resident) transport.disconnect();
				else await transport.stop().catch(() => {});
				throw new Error('文件属性内核客户端已卸载');
			}
			this.transport = transport;
			this.error = null;
			this.retryAt = 0;
		} catch (e) {
			if (cfg.resident) transport.disconnect();
			else await transport.stop().catch(() => {});
			this.fail(e);
		}
	}

	private fail(e: unknown): never {
		const msg = String((e as { message?: string })?.message ?? e);
		this.error = msg;
		this.retryAt = Date.now() + 5_000;
		this.transport = null;
		throw new Error(msg);
	}

	private async call<T>(op: string, extra: Record<string, unknown>): Promise<T> {
		await this.ensure();
		const transport = this.transport;
		if (!transport) throw new Error(this.error ?? '索引内核未连接');
		try {
			return await transport.call<T>(op, extra);
		} catch (e) {
			// 网络/内核退出：丢弃连接让下一次操作重连；服务端业务错误也一并重试一次。
			if (this.transport === transport) this.transport = null;
			throw e;
		}
	}

	propsSet(path: string, key: string, value: string, isDir = false): Promise<{ ok: true }> {
		return this.call('propsSet', { path, key, value, isDir });
	}

	propsDelete(path: string, key: string): Promise<{ ok: true }> {
		return this.call('propsDelete', { path, key });
	}

	propsList(path: string): Promise<{ path: string; props: { key: string; value: string; updatedAt: number }[] }> {
		return this.call('propsList', { path });
	}

	propsQuery(query: {
		key?: string;
		value?: string;
		folder?: string;
		ext?: string;
		path?: string;
		limit?: number;
	}): Promise<{ rows: FilePropsRow[] }> {
		return this.call('propsQuery', { query });
	}

	/** 模块卸载：常驻内核只断连（下次/其他消费者复用），非常驻才优雅停机。 */
	dispose(): void {
		this.disposed = true;
		const transport = this.transport;
		this.transport = null;
		if (!transport) return;
		if (this.resident) transport.disconnect();
		else void transport.stop().catch(() => {});
	}
}
