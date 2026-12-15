/**
 * OpenAI 兼容接口的“概括后朗读”。
 * 请求与清洗思路参考 Voice Notes（MIT），实现独立编写。
 */
import { requestUrl } from "obsidian";
import { cleanSummary } from "./text";

export interface SummaryOptions {
	apiBaseUrl: string;
	apiKey: string;
	model: string;
	text: string;
	ratio: number;
}

function chatEndpoint(base: string): string {
	const trimmed = base.trim().replace(/\/+$/, "");
	if (!trimmed) return "https://api.openai.com/v1/chat/completions";
	if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
	return `${trimmed}/chat/completions`;
}

function ratioGuide(ratio: number): string {
	const percent = Math.round(ratio * 100);
	if (percent <= 1) return "只保留一句核心结论";
	if (percent <= 5) return "极简要点，只留结论和关键数字";
	if (percent <= 10) return "提炼核心论点与关键数据";
	if (percent <= 20) return "提炼核心内容、关键论据与结论，忽略章节标题";
	if (percent <= 30) return "保留核心内容和关键细节";
	if (percent <= 40) return "较完整地保留主要内容和脉络";
	return "接近半文摘，保留主要细节";
}

export async function summarizeForSpeech(options: SummaryOptions): Promise<string> {
	const text = options.text.trim();
	if (!text) throw new Error("当前没有可概括的正文");
	if (!options.apiBaseUrl.trim()) throw new Error("请先在设置中填写大模型 API 地址");

	const targetChars = Math.max(30, Math.round(text.length * Math.max(0.01, Math.min(0.6, options.ratio))));
	const systemPrompt =
		`你的输出会被直接送进语音合成引擎朗读。请把用户提供的笔记概括为约 ${targetChars} 字以内的摘要（${ratioGuide(options.ratio)}）。` +
		"使用与原文相同的语言，只输出摘要正文，不要标题、列表符号、Markdown、思考过程或“以下是摘要”之类的引导语。" +
		"保留关键结论、数据和必要背景，语气自然、适合口播，像同事当面讲重点。";
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (options.apiKey.trim()) headers.Authorization = `Bearer ${options.apiKey.trim()}`;

	let timer = 0;
	try {
		const response = await Promise.race([
			requestUrl({
				url: chatEndpoint(options.apiBaseUrl),
				method: "POST",
				headers,
				body: JSON.stringify({
					model: options.model.trim() || "gpt-4o-mini",
					messages: [
						{ role: "system", content: systemPrompt },
						{ role: "user", content: `原文：\n${text}\n\n摘要：` },
					],
					temperature: 0.3,
					max_tokens: Math.min(2400, Math.max(400, targetChars * 2)),
				}),
				throw: false,
			}),
			new Promise<never>((_resolve, reject) => {
				timer = window.setTimeout(() => reject(new Error("概括超时，请重试")), 60_000);
			}),
		]);

		if (response.status < 200 || response.status >= 300) {
			throw new Error(`大模型请求失败（${response.status}）：${response.text.slice(0, 240)}`);
		}
		const data = response.json as {
			choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
		};
		const raw = data.choices?.[0]?.message?.content;
		const content = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((part) => part.text ?? "").join("") : "";
		const cleaned = cleanSummary(content);
		if (!cleaned) throw new Error("大模型返回了空摘要");
		return cleaned;
	} finally {
		if (timer) window.clearTimeout(timer);
	}
}