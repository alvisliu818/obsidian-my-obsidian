/**
 * 版本与冲突中心的纯逻辑层（2026-12-04）。
 *
 * 三件事：
 *   1. 认出同步工具留下的冲突副本（Dropbox / Syncthing / iCloud / 手动复制）；
 *   2. 把「当前内容」和「某一份历史版本」做行级 diff；
 *   3. 把来自多处（快照 / git / 冲突副本）的候选版本排成一条时间线。
 *
 * 不碰 Obsidian API，好在 vitest 里直接测。
 */

export type VersionSource = "snapshot" | "git" | "conflict";

export interface VersionCandidate {
	/** 全局唯一（source:ref） */
	id: string;
	source: VersionSource;
	/** 列表里显示的一行标题 */
	label: string;
	/** epoch ms；git 用 author date，快照用文件名里的时间 */
	at: number;
	/** 这份版本的正文 */
	content: string;
	/** 补充说明：git 的 commit subject、快照的 reason、冲突的来源 */
	detail: string;
}

export interface ConflictCopy {
	/** 冲突副本路径 */
	path: string;
	/** 它对应的「正本」路径（去掉冲突标记后的名字） */
	originalPath: string;
	/** 哪家的格式 */
	vendor: "dropbox" | "syncthing" | "icloud" | "manual" | "unknown";
	/** 给人看的说明 */
	hint: string;
}

// ---------------------------------------------------------------- 冲突识别

interface ConflictPattern {
	re: RegExp;
	vendor: ConflictCopy["vendor"];
	hint: string;
	/** 从匹配到的副本名还原正本名 */
	restore: (name: string, m: RegExpMatchArray) => string;
}

const PATTERNS: ConflictPattern[] = [
	{
		// Dropbox: 「笔记 (conflicted copy 2026-11-02 12-30-00).md」
		re: /\s*\((?:[^)]*\b)?conflicted copy(?:[^)]*)?\)(?=\.\w+$|$)/i,
		vendor: "dropbox",
		hint: "Dropbox 在两边同时改同一文件时留的副本",
		restore: (name) => name.replace(/\[?\(.*conflicted copy.*\)\]?/i, "").trim(),
	},
	{
		// Syncthing: 「笔记.sync-conflict-20261102-123000-ABCDEF.md」
		re: /\.sync-conflict-\d{8}-\d{6}-[A-Z0-9]+(?=\.\w+$|$)/i,
		vendor: "syncthing",
		hint: "Syncthing 版本冲突副本",
		restore: (name) => name.replace(/\.sync-conflict-\d{8}-\d{6}-[A-Z0-9]+/i, ""),
	},
	{
		// iCloud / macOS: 「笔记 2.md」「笔记 (2).md」只在同目录有同名正本时才算，
		// 由 detectConflictCopies 里的额外判断处理
		re: /\s+\(?(\d)\)?(?=\.\w+$|$)/,
		vendor: "icloud",
		hint: "可能是系统/云盘的编号副本（同目录存在同名正本才算）",
		restore: (name) => name.replace(/\s+\(?\d\)?(?=\.\w+$|$)/, ""),
	},
	{
		// 中文/手动： 「笔记（冲突）.md」「笔记-冲突-20261102.md」「笔记.conflict.md」
		re: /(?:（冲突[^）]*）|\(冲突[^)]*\)|-冲突|\.conflict|\bconflicted\b)/i,
		vendor: "manual",
		hint: "文件名带冲突标记（可能是手动或第三方工具留下）",
		restore: (name) => name.replace(/(?:（冲突[^）]*）|\(冲突[^)]*\)|-冲突[\w-]*|\.conflict|conflicted)/i, ""),
	},
];

/** 从一批路径里找出冲突副本；只报能还原出正本名的那些。 */
export function detectConflictCopies(paths: string[]): ConflictCopy[] {
	const set = new Set(paths);
	const out: ConflictCopy[] = [];
	for (const path of paths) {
		const slash = path.lastIndexOf("/");
		const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
		const name = slash >= 0 ? path.slice(slash + 1) : path;
		const dot = name.lastIndexOf(".");
		const base = dot > 0 ? name.slice(0, dot) : name;
		const ext = dot > 0 ? name.slice(dot) : "";
		for (const p of PATTERNS) {
			const m = base.match(p.re);
			if (!m) continue;
			const restoredBase = p.restore(base, m).trim();
			if (!restoredBase || restoredBase === base) continue;
			const originalPath = `${dir}${restoredBase}${ext}`;
			// 编号副本（笔记 2.md）必须真有一个「笔记.md」在旁边，否则可能本来就是这个名字
			if (p.vendor === "icloud" && !set.has(originalPath)) continue;
			out.push({
				path,
				originalPath,
				vendor: p.vendor,
				hint: p.hint,
			});
			break;
		}
	}
	return out;
}

// ---------------------------------------------------------------- diff

export interface DiffOp {
	type: "same" | "add" | "del";
	text: string;
	/** 原文行号（1 起；add 为 0） */
	oldLine: number;
	/** 新文行号（1 起；del 为 0） */
	newLine: number;
}

const MAX_CELLS = 4_000_000;

/**
 * 行级 diff：经典 LCS 动态规划；超过 400 万格退回「按行集合比对」的粗 diff，
 * 避免大文件把面板卡死。
 */
export function diffLines(before: string, after: string): DiffOp[] {
	const a = before.split(/\r?\n/);
	const b = after.split(/\r?\n/);
	const n = a.length;
	const m = b.length;
	if (n * m > MAX_CELLS) return coarseDiff(a, b);
	// LCS 长度表
	const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
		}
	}
	const ops: DiffOp[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			ops.push({ type: "same", text: a[i], oldLine: i + 1, newLine: j + 1 });
			i++;
			j++;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) {
			ops.push({ type: "del", text: a[i], oldLine: i + 1, newLine: 0 });
			i++;
		} else {
			ops.push({ type: "add", text: b[j], oldLine: 0, newLine: j + 1 });
			j++;
		}
	}
	while (i < n) {
		ops.push({ type: "del", text: a[i], oldLine: i + 1, newLine: 0 });
		i++;
	}
	while (j < m) {
		ops.push({ type: "add", text: b[j], oldLine: 0, newLine: j + 1 });
		j++;
	}
	return ops;
}

function coarseDiff(a: string[], b: string[]): DiffOp[] {
	const counts = new Map<string, number>();
	for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1);
	const ops: DiffOp[] = [];
	const used = new Map<string, number>();
	b.forEach((line, idx) => {
		const left = (counts.get(line) ?? 0) - (used.get(line) ?? 0);
		if (left > 0) {
			used.set(line, (used.get(line) ?? 0) + 1);
			ops.push({ type: "same", text: line, oldLine: idx + 1, newLine: idx + 1 });
		} else {
			ops.push({ type: "add", text: line, oldLine: 0, newLine: idx + 1 });
		}
	});
	a.forEach((line, idx) => {
		const left = (counts.get(line) ?? 0) - (used.get(line) ?? 0);
		if (left > 0) {
			used.set(line, (used.get(line) ?? 0) + 1);
			ops.push({ type: "del", text: line, oldLine: idx + 1, newLine: 0 });
		}
	});
	return ops;
}

export function summarizeDiff(ops: DiffOp[]): { added: number; removed: number; changed: boolean } {
	let added = 0;
	let removed = 0;
	for (const op of ops) {
		if (op.type === "add") added++;
		else if (op.type === "del") removed++;
	}
	return { added, removed, changed: added > 0 || removed > 0 };
}

// ---------------------------------------------------------------- 冲突合并

export type MergeChoice = "left" | "right";

/** 一个可独立选择的合并块：same 原样保留；change 由用户选「当前」还是「副本」。 */
export interface MergeHunk {
	type: "same" | "change";
	/** 当前文件里的行（change 时是删掉的那段） */
	left: string[];
	/** 冲突副本里的行（change 时是加上的那段） */
	right: string[];
}

/**
 * 把「当前文件」与「冲突副本」拆成合并块。
 * left = 当前内容，right = 副本内容；same 块两边相同。
 */
export function buildMergeHunks(current: string, copy: string): MergeHunk[] {
	const ops = diffLines(current, copy);
	const out: MergeHunk[] = [];
	let i = 0;
	while (i < ops.length) {
		if (ops[i].type === "same") {
			const lines: string[] = [];
			while (i < ops.length && ops[i].type === "same") lines.push(ops[i++].text);
			const last = out[out.length - 1];
			if (last && last.type === "same") last.left.push(...lines), last.right.push(...lines);
			else out.push({ type: "same", left: lines, right: [...lines] });
			continue;
		}
		const left: string[] = [];
		const right: string[] = [];
		while (i < ops.length && ops[i].type !== "same") {
			const op = ops[i++];
			if (op.type === "del") left.push(op.text);
			else right.push(op.text);
		}
		out.push({ type: "change", left, right });
	}
	return out;
}

/** 按每块的选择拼出合并结果；choices 长度不足时补 "left"（保守：保留当前）。 */
export function mergeHunks(hunks: MergeHunk[], choices: MergeChoice[]): string {
	const lines: string[] = [];
	hunks.forEach((h, idx) => {
		const pick = h.type === "same" ? "left" : (choices[idx] ?? "left");
		lines.push(...(pick === "right" ? h.right : h.left));
	});
	return lines.join("\n");
}


// ---------------------------------------------------------------- 时间线

/** 排序：时间倒序；同时间快照优先于 git（本地改动更可信）。 */
export function sortTimeline(list: VersionCandidate[]): VersionCandidate[] {
	const rank: Record<VersionSource, number> = { snapshot: 0, conflict: 1, git: 2 };
	return [...list].sort((x, y) => y.at - x.at || rank[x.source] - rank[y.source]);
}

/** 「3 天前」这类相对时间；一周内用相对，超过用日期。 */
export function relativeTime(at: number, now = Date.now()): string {
	if (!at) return "时间未知";
	const delta = now - at;
	if (delta < 0) return "刚刚";
	const min = Math.floor(delta / 60000);
	if (min < 1) return "刚刚";
	if (min < 60) return `${min} 分钟前`;
	const hour = Math.floor(min / 60);
	if (hour < 24) return `${hour} 小时前`;
	const day = Math.floor(hour / 24);
	if (day < 30) return `${day} 天前`;
	const d = new Date(at);
	const pad = (v: number) => String(v).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 本地时间戳 `2026-12-03 10:04`：快照文件名是 ISO UTC，直接露出来不好读。 */
export function localStamp(at: number): string {
	if (!at) return "";
	const d = new Date(at);
	if (Number.isNaN(d.getTime())) return "";
	const pad = (v: number) => String(v).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** git log 的一行（%H%x09%at%x09%s）→ 候选版本。 */
export function parseGitLogLine(line: string): { sha: string; at: number; subject: string } | null {
	const parts = line.split("\t");
	if (parts.length < 3) return null;
	const sha = parts[0].trim();
	const at = Number(parts[1]) * 1000;
	const subject = parts.slice(2).join("\t").trim();
	if (!sha || !Number.isFinite(at)) return null;
	return { sha, at, subject };
}
