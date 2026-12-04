/**
 * 会议记录的纯文本层（2026-12-04）。
 *
 * 录音/转写由 audio-recorder 模块负责，这里只做两件确定性的事：
 *   1. 把各种转写格式（时间戳前缀、说话人前缀、纯文本）解析成统一的行；
 *   2. 从行里挑出「行动项」，并生成一份结构化的会议笔记。
 *
 * 不做摘要生成：那需要模型，交给 LLM Hub；模板里留了「概要」段落让人补，
 * 或者直接用 LLM Hub 的 summarize 命令处理这篇笔记。
 */

export interface TranscriptLine {
	/** HH:MM 或 HH:MM:SS；无时间戳为空 */
	at: string;
	speaker: string;
	text: string;
}

export interface ActionItem {
	text: string;
	owner: string;
	due: string;
}

/** [00:12:34] 张三: 内容 / 00:12 张三：内容 / 张三 00:12: 内容 / 纯文本 */
const LINE_WITH_TS = /^\s*\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*(.*)$/;
const SPEAKER_PREFIX = /^([^：:]{1,12})[：:]\s*(.*)$/;
/** 说话人在前、时间戳在中间：「张三 00:12: 内容」（时间戳后必须跟冒号，避免把普通句子里的时间当分隔） */
const NAME_THEN_TS = /^([^\s:：]{1,12})\s+\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*[:：]\s*(.*)$/;

export function parseTranscript(raw: string): TranscriptLine[] {
	const lines: TranscriptLine[] = [];
	for (const rawLine of raw.split(/\r?\n/)) {
		const line = rawLine.replace(/\s+$/, "");
		if (!line.trim()) continue;
		let at = "";
		let speaker = "";
		let rest = line.trim();
		const nameTime = NAME_THEN_TS.exec(rest);
		if (nameTime) {
			speaker = nameTime[1].trim();
			at = nameTime[2];
			rest = nameTime[3].trim();
		} else {
			const ts = LINE_WITH_TS.exec(rest);
			if (ts) {
				at = ts[1];
				rest = ts[2].trim();
			}
			const sp = SPEAKER_PREFIX.exec(rest);
			// 「待办：xxx」「结论：xxx」这类是段落标签，不是说话人
			const LABEL = /^(?:待办|TODO|行动项|ACTION|NEXT|下一步|备注|结论|决定|议题)$/i;
			if (sp && !/^https?$/.test(sp[1]) && !LABEL.test(sp[1].trim())) {
				speaker = sp[1].trim();
				rest = sp[2].trim();
			}
		}
		if (!rest) continue;
		lines.push({ at, speaker, text: rest });
	}
	return lines;
}

const ACTION_PREFIX =
	/^(?:[-*+]\s*)?(?:\[[ xX]\]\s*)?(?:TODO|待办|行动项|ACTION|NEXT|下一步)\s*[:：]?\s*/i;
const CHECKBOX = /^\s*[-*+]\s*\[[ xX]\]\s*(.+)$/;

/** 从转写文本里抽行动项：`- [ ]` 复选框、TODO/待办/行动项 前缀，或 @某人 开头。 */
export function extractActions(raw: string): ActionItem[] {
	const out: ActionItem[] = [];
	for (const rawLine of raw.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		let body = "";
		const box = CHECKBOX.exec(line);
		if (box) body = box[1].trim();
		else if (ACTION_PREFIX.test(line) && ACTION_PREFIX.exec(line)![0].length > 0) {
			const m = ACTION_PREFIX.exec(line)!;
			// 「TODO」本身不算行动项内容，必须有正文
			if (m[0].replace(/[-*+]\s*/, "").trim().length >= 2) body = line.slice(m[0].length).trim();
		} else if (/^@[\w\u4e00-\u9fa5]+\s/.test(line)) {
			body = line;
		}
		if (!body) continue;
		const ownerMatch = /@([\w\u4e00-\u9fa5.-]+)/.exec(body);
		const owner = ownerMatch ? ownerMatch[1] : "";
		const DUE_PHRASE = /(?:截止|due|by)\s*[:：]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/月]\d{1,2})/i;
		const dueMatch = DUE_PHRASE.exec(body);
		const due = dueMatch ? dueMatch[1] : "";
		// 截止日期单独进 due 字段，正文里不留「截止 2026-12-10」，否则会混进任务标题
		let text = dueMatch ? body.replace(dueMatch[0], " ") : body;
		text = text
			.replace(/@[\w\u4e00-\u9fa5.-]+/g, " ")
			.replace(/[\s,，、;；]+/g, " ")
			.replace(/^\s*[：:]\s*|\s*[：:]\s*$/g, "")
			.trim();
		if (!text) continue;
		out.push({ text, owner, due });
	}
	return out;
}

export interface MeetingNoteInput {
	title: string;
	/** yyyy-mm-dd */
	date: string;
	/** 录音/转写来源的 wiki 链接，如 `[[recordings/xxx.m4a]]` */
	source?: string;
	participants?: string[];
	lines: TranscriptLine[];
	actions: ActionItem[];
	/** 原文附加段落（可选） */
	extra?: string;
}

function yamlString(s: string): string {
	return /[:#\[\]{}]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

/** 生成会议笔记正文（Markdown + frontmatter）。 */
export function buildMeetingNote(input: MeetingNoteInput): string {
	const speakers = [...new Set(input.lines.map((l) => l.speaker).filter(Boolean))];
	const participants = input.participants?.length ? input.participants : speakers;
	const out: string[] = [];
	out.push("---");
	out.push("type: meeting");
	out.push(`date: ${input.date}`);
	if (input.source) out.push(`source: ${yamlString(input.source)}`);
	if (participants.length) out.push(`participants: [${participants.map(yamlString).join(", ")}]`);
	out.push(`lines: ${input.lines.length}`);
	out.push("---");
	out.push("");
	out.push(`# ${input.title}`);
	out.push("");
	out.push("## 概要");
	out.push("");
	out.push(
		`- 时间：${input.date}`,
	);
	if (participants.length) out.push(`- 参与：${participants.join("、")}`);
	out.push(`- 转写行数：${input.lines.length}`);
	out.push("");
	out.push("## 纪要");
	out.push("");
	if (!input.lines.length) {
		out.push("> 还没有转写内容。录音转写完成后，把文本贴到本节的「原始转写」小节再运行「整理会议笔记」。");
	} else {
		for (const line of input.lines) {
			const head = [line.at, line.speaker].filter(Boolean).join(" ");
			out.push(head ? `- **${head}**：${line.text}` : `- ${line.text}`);
		}
	}
	out.push("");
	out.push("## 行动项");
	out.push("");
	if (!input.actions.length) {
		out.push("> 没有识别到行动项。用 `- [ ] 事项 @负责人` 的写法补一条，再运行「行动项写入收件箱」。");
	} else {
		out.push("| 事项 | 负责人 | 截止 |");
		out.push("| --- | --- | --- |");
		for (const a of input.actions) {
			out.push(`| ${a.text.replace(/\|/g, "\\|")} | ${a.owner || "-"} | ${a.due || "-"} |`);
		}
	}
	if (input.extra) {
		out.push("");
		out.push("## 原始转写");
		out.push("");
		out.push(input.extra);
	}
	out.push("");
	return out.join("\n");
}

/** 给 life 收件箱的标题：去掉负责人标记，保留可读文本。 */
export function actionToTaskTitle(a: ActionItem): string {
	return a.owner ? `${a.text}（${a.owner}）` : a.text;
}
