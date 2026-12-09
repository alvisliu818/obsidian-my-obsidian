/**
 * Tine's Git autocommit, managed from the Obsidian module settings.
 *
 * Tine itself commits graph changes after a quiet minute, with a maximum wait
 * between commits, and respects `.gitignore`. The embedded graph lives in the
 * vault repository, so the same policy can run here without asking the Rust
 * kernel to own a git process. Defaults are off. A configured folder scope
 * limits `git status`, `git add` and the commit pathspec to those directories;
 * an empty scope keeps Tine's graph-wide behaviour (every tracked change in the
 * vault) but must be an explicit choice.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";

import type TineOutlinePlugin from "./main";

const QUIET_MS = 60_000;
const DEFAULT_INTERVAL_MINUTES = 10;
const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 1440;
const MAX_BUFFER = 8 * 1024 * 1024;

export interface GitRepoStatus {
	available: boolean;
	repository: boolean;
	branch: string | null;
	head: string | null;
	dirty: boolean;
	/** Normalized vault-relative folders; empty means the whole repository. */
	scope: string[];
	error: string | null;
}

/** Parse the settings text area: one vault-relative folder per line (commas also work). */
export function normalizeGitFolders(input: unknown): string[] {
	const raw = Array.isArray(input) ? input.join("\n") : String(input ?? "");
	const seen = new Set<string>();
	const result: string[] = [];
	for (const line of raw.split(/[\r\n,]+/)) {
		const value = line.trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
		if (!value || value === ".") continue;
		if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) continue;
		if (value.split("/").some((part) => part === "..")) continue;
		const key = value.toLocaleLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(value);
	}
	return result;
}

export interface GitCommitResult extends GitRepoStatus {
	committed: boolean;
	message: string;
}

interface GitOutput {
	stdout: string;
	stderr: string;
}

/** Run one git command at the vault root, with a bounded timeout and no console window. */
function runGit(root: string, args: string[]): Promise<GitOutput> {
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			["-C", root, ...args],
			{
				windowsHide: true,
				timeout: 30_000,
				maxBuffer: MAX_BUFFER,
			},
			(error, stdout, stderr) => {
				if (error) {
					const detail = String(stderr || "").trim() || error.message;
					reject(Object.assign(new Error(detail), { code: (error as { code?: number }).code }));
					return;
				}
				resolve({ stdout: String(stdout), stderr: String(stderr) });
			},
		);
	});
}

function clampInterval(value: number): number {
	if (!Number.isFinite(value)) return DEFAULT_INTERVAL_MINUTES;
	return Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, Math.round(value)));
}

export class GitAutoCommitter {
	private enabled = false;
	private intervalMinutes = DEFAULT_INTERVAL_MINUTES;
	private folders: string[] = [];
	private pagePropertyFiles = false;
	private quietTimer: number | null = null;
	private maxTimer: number | null = null;
	private running = false;
	private disposed = false;

	/** The last status/commit answer, for the settings page to show without another git call. */
	last: GitCommitResult | null = null;

	constructor(private readonly plugin: TineOutlinePlugin) {}

	configure(
		enabled: boolean,
		intervalMinutes: number,
		folders: unknown = [],
		pagePropertyFiles = false,
	): void {
		this.enabled = enabled;
		this.intervalMinutes = clampInterval(intervalMinutes);
		this.folders = normalizeGitFolders(folders);
		this.pagePropertyFiles = pagePropertyFiles === true;
		if (!enabled) {
			this.clearTimers();
			return;
		}
		// A newly enabled policy waits for a real edit; it must not commit the
		// vault just because the checkbox was flipped. The periodic check still
		// starts now, so changes written outside Obsidian's event stream are
		// picked up on the next interval.
		this.clearTimers();
		this.maxTimer = window.setInterval(
			() => void this.commitNow("interval"),
			this.intervalMinutes * 60_000,
		);
	}

	/** Called by the vault events; only a write inside the configured scope can move the quiet timer. */
	noteChange(filePath?: string, pageProperty = false): void {
		if (!this.enabled || this.disposed) return;
		if (
			filePath
			&& this.folders.length > 0
			&& !this.inScope(filePath)
			&& !(this.pagePropertyFiles && pageProperty)
		) return;
		if (this.quietTimer !== null) window.clearTimeout(this.quietTimer);
		this.quietTimer = window.setTimeout(() => {
			this.quietTimer = null;
			void this.commitNow("quiet");
		}, QUIET_MS);
	}

	dispose(): void {
		this.disposed = true;
		this.clearTimers();
	}

	/** Commit now, even if the quiet timer has not fired. */
	async commitNow(reason: "quiet" | "interval" | "manual" = "manual"): Promise<GitCommitResult> {
		if (this.running) {
			return this.last ?? {
				available: true,
				repository: false,
				branch: null,
				head: null,
				dirty: false,
				scope: this.folders,
				error: "已有提交正在进行",
				committed: false,
				message: "已有提交正在进行",
			};
		}
		this.running = true;
		try {
			const status = await this.repoStatus();
			if (!status.repository) {
				this.last = { ...status, committed: false, message: status.error ?? "当前库不是 Git 仓库" };
				return this.last;
			}
			const paths = await this.scopePaths();
			if (paths !== null && paths.length === 0) {
				const message = "自动提交范围内的文件夹都不存在或已移走";
				this.last = { ...status, committed: false, error: message, message };
				return this.last;
			}
			if (!status.dirty) {
				const message = this.folders.length > 0 ? "范围内没有需要提交的更改" : "没有需要提交的更改";
				this.last = { ...status, committed: false, message };
				return this.last;
			}
			const scopeArgs = paths ? ["--", ...paths] : [];
			await runGit(this.root(), ["add", "-A", ...scopeArgs]);
			// `diff --cached --quiet` exits 1 when the index has staged changes;
			// everything else is a real git failure.
			try {
				await runGit(this.root(), ["diff", "--cached", "--quiet", ...scopeArgs]);
				const message = this.folders.length > 0 ? "范围内没有需要提交的更改" : "没有需要提交的更改";
				this.last = { ...status, committed: false, message };
				return this.last;
			} catch (error) {
				if ((error as { code?: number }).code !== 1) throw error;
			}
			const stamp = new Date().toISOString().slice(0, 19).replace("T", " ");
			const label = reason === "manual" ? "manual commit" : "autosave";
			// A pathspec commit records only the configured folders. Anything the
			// user already staged outside the scope stays staged and uncommitted.
			await runGit(this.root(), ["commit", "-m", `Tine ${label}: ${stamp}`, ...scopeArgs]);
			const next = await this.repoStatus();
			this.last = {
				...next,
				committed: true,
				message: `已提交 ${next.head ?? ""}`.trim(),
			};
			return this.last;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.last = {
				available: true,
				repository: false,
				branch: null,
				head: null,
				dirty: false,
				scope: this.folders,
				error: message,
				committed: false,
				message: `提交失败：${message}`,
			};
			return this.last;
		} finally {
			this.running = false;
		}
	}

	async repoStatus(): Promise<GitRepoStatus> {
		const root = this.root();
		const scope = this.folders;
		try {
			await runGit(root, ["rev-parse", "--is-inside-work-tree"]);
		} catch (error) {
			return {
				available: true,
				repository: false,
				branch: null,
				head: null,
				dirty: false,
				scope,
				error: error instanceof Error ? error.message : String(error),
			};
		}
		const branch = (await runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => null))
			?.stdout.trim() || null;
		const head = (await runGit(root, ["rev-parse", "--short", "HEAD"]).catch(() => null))
			?.stdout.trim() || null;
		const paths = await this.scopePaths();
		if (paths !== null && paths.length === 0) {
			return {
				available: true,
				repository: true,
				branch,
				head,
				dirty: false,
				scope,
				error: "自动提交范围内的文件夹都不存在或已移走",
			};
		}
		let dirty = false;
		let error: string | null = null;
		try {
			const porcelain = await runGit(root, [
				"status",
				"--porcelain",
				...(paths ? ["--", ...paths] : []),
			]);
			dirty = porcelain.stdout.trim().length > 0;
		} catch (failure) {
			error = failure instanceof Error ? failure.message : String(failure);
		}
		return {
			available: true,
			repository: true,
			branch,
			head,
			dirty,
			scope,
			error,
		};
	}

	private root(): string {
		return this.plugin.vaultRootPath() ?? "";
	}

	/** Vault-relative pathspecs; null means "no scope" (the whole repository). */
	private async scopePaths(): Promise<string[] | null> {
		if (this.folders.length === 0) return null;
		const root = this.root();
		const paths: string[] = [];
		for (const folder of this.folders) {
			const absolute = join(root, folder);
			if (!existsSync(absolute)) continue;
			const rel = relative(root, absolute).replace(/\\/g, "/");
			if (rel && !rel.startsWith("..")) paths.push(rel);
		}
		// Files explicitly marked `editor: tine` / `editor:: tine` live in Tine
		// even when they sit outside the configured folders, so they join the
		// commit scope. Files already covered by a folder pathspec are skipped.
		if (this.pagePropertyFiles) {
			let extra: string[] = [];
			try {
				extra = await this.plugin.gitPagePropFiles();
			} catch {
				extra = [];
			}
			for (const file of extra) {
				const rel = String(file).replace(/\\/g, "/").replace(/^\.\/+/, "");
				if (!rel || rel.startsWith("..") || !existsSync(join(root, rel))) continue;
				if (paths.some((scope) => rel === scope || rel.startsWith(`${scope}/`))) continue;
				if (!paths.includes(rel)) paths.push(rel);
			}
		}
		return paths;
	}

	private inScope(filePath: string): boolean {
		const normalized = filePath.replace(/\\/g, "/").replace(/^\.\/+/, "");
		return this.folders.some((folder) => normalized === folder || normalized.startsWith(`${folder}/`));
	}

	private clearTimers(): void {
		if (this.quietTimer !== null) {
			window.clearTimeout(this.quietTimer);
			this.quietTimer = null;
		}
		this.clearMaxTimer();
	}

	private clearMaxTimer(): void {
		if (this.maxTimer !== null) {
			window.clearInterval(this.maxTimer);
			this.maxTimer = null;
		}
	}
}
