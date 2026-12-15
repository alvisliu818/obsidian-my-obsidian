/**
 * Edge TTS 客户端。
 *
 * 协议参数与音频帧解析参考 Apkcore TTS（0BSD）：
 * https://github.com/apkcore/apkcore-tts-plugin
 *
 * 桌面端用 Node 的 ws 建连：Edge 的 WebSocket 会拒绝 Obsidian 的 app:// Origin，
 * 浏览器 WebSocket 拿不到 101，只能退回 ws（它不发 Origin）。
 * 移动端没有 Node，仍走 WebView 原生 WebSocket；若被拒绝，UI 会提示改用系统语音。
 */
import { Platform, requestUrl } from "obsidian";

const EDGE_TTS_URL =
	"wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const VOICE_LIST_URL = `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`;
// msedge-tts 2.1.1 使用的版本串；旧版 1-143.0.3650.75 现在会被 403。
const SEC_MS_GEC_VERSION = "2-143.0.3650.96";
const WINDOWS_EPOCH_OFFSET = 11644473600;
const SEC_MS_GEC_INTERVAL = 300;
const FILE_TIME_TICK_MULTIPLIER = 10_000_000;
const CONNECT_TIMEOUT = 20_000;
const MESSAGE_TIMEOUT = 60_000;
const EDGE_COPYRIGHT = "Copyright (C) Microsoft Corporation. All rights reserved.";
const EDGE_WS_HEADERS = {
	"User-Agent":
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
	Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
};
const SWAP_FIRST_WORD = { swappedWord: 0xef0569fb, swappedSum: 0x76f50f34, swappedProduct: 0xc3efea97 };
const SWAP_SECOND_WORD = { swappedWord: 0xc31713db, swappedSum: 0x1881ce3c, swappedProduct: 0x35bd1ec9 };
const MIX_FIRST_WORD = [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83];
const MIX_SECOND_WORD = [0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69];

export interface EdgeSynthesisOptions {
	voice: string;
	/** -50 到 +100，0 为正常语速。 */
	rate: number;
	/** -50 到 +50 Hz。 */
	pitch?: number;
}

export interface EdgeVoice {
	Name: string;
	ShortName?: string;
	Gender?: string;
	Locale?: string;
	FriendlyName?: string;
	SuggestedCodec?: string;
	Status?: string;
	VoiceTag?: {
		ContentCategories?: string[];
		VoicePersonalities?: string[];
	};
}

const VOICE_LABELS: Record<string, string> = {
	"zh-CN-XiaoxiaoNeural": "晓晓 · 女声 · 活泼",
	"zh-CN-YunxiNeural": "云希 · 男声 · 年轻",
	"zh-CN-YunyangNeural": "云扬 · 男声 · 新闻",
	"zh-CN-XiaoyiNeural": "晓伊 · 女声 · 温柔",
	"zh-CN-YunjianNeural": "云健 · 男声 · 运动",
	"zh-CN-XiaochenNeural": "晓辰 · 女声 · 自然",
	"zh-CN-XiaohanNeural": "晓涵 · 女声 · 知性",
	"zh-CN-XiaomengNeural": "晓梦 · 女声 · 可爱",
	"zh-CN-XiaomoNeural": "晓墨 · 女声 · 冷静",
	"zh-CN-XiaoqiuNeural": "晓秋 · 女声 · 温和",
	"zh-CN-XiaoruiNeural": "晓睿 · 女声 · 成熟",
	"zh-CN-XiaoshuangNeural": "晓双 · 女声 · 童声",
	"zh-CN-XiaoxuanNeural": "晓萱 · 女声 · 自信",
	"zh-CN-XiaoyanNeural": "晓颜 · 女声 · 甜美",
	"zh-CN-XiaozhenNeural": "晓臻 · 女声 · 端庄",
	"zh-CN-YunfengNeural": "云枫 · 男声 · 成熟",
	"zh-CN-YunhaoNeural": "云皓 · 男声 · 广告",
	"zh-CN-YunxiaNeural": "云夏 · 男声 · 活泼",
	"zh-CN-YunyeNeural": "云野 · 男声 · 稳重",
	"zh-CN-YunzeNeural": "云泽 · 男声 · 老年",
	"zh-TW-HsiaoChenNeural": "曉臻 · 女声 · 台湾",
	"zh-TW-HsiaoYuNeural": "曉雨 · 女声 · 台湾",
	"zh-TW-YunJheNeural": "雲哲 · 男声 · 台湾",
	"zh-HK-HiuMaanNeural": "曉曼 · 女声 · 粤语",
	"zh-HK-HiuGaaiNeural": "曉佳 · 女声 · 粤语",
	"zh-HK-WanLungNeural": "雲龍 · 男声 · 粤语",
};

export const FALLBACK_EDGE_VOICES: EdgeVoice[] = Object.keys(VOICE_LABELS)
	.filter((id) => id.startsWith("zh-"))
	.map((id) => ({
		Name: id,
		ShortName: id,
		Gender: id.includes("Yun") || id.includes("WanLung") || id.includes("YunJhe") ? "Male" : "Female",
		Locale: id.split("-").slice(0, 2).join("-"),
		FriendlyName: VOICE_LABELS[id],
	}));

let voiceCache: { at: number; voices: EdgeVoice[] } | null = null;

export function formatEdgeVoiceLabel(voice: EdgeVoice): string {
	const id = voice.ShortName || voice.Name;
	const friendly = VOICE_LABELS[id] ?? id;
	const locale = voice.Locale && !friendly.includes(voice.Locale) ? ` · ${voice.Locale}` : "";
	return `${friendly}${locale}`;
}

export async function fetchEdgeVoices(force = false): Promise<EdgeVoice[]> {
	if (!force && voiceCache && Date.now() - voiceCache.at < 24 * 60 * 60 * 1000) {
		return voiceCache.voices;
	}
	try {
		const response = await requestUrl({
			url: VOICE_LIST_URL,
			method: "GET",
			headers: {
				Accept: "application/json",
				"User-Agent":
					"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
			},
			throw: false,
		});
		if (response.status !== 200) throw new Error(`语音列表请求失败：${response.status}`);
		const list = response.json as EdgeVoice[];
		if (!Array.isArray(list) || list.length === 0) throw new Error("语音列表为空");
		const voices = list.filter((voice) => voice && (voice.ShortName || voice.Name));
		voiceCache = { at: Date.now(), voices };
		return voices;
	} catch {
		return voiceCache?.voices?.length ? voiceCache.voices : FALLBACK_EDGE_VOICES;
	}
}

function escapeXml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function formatTimestamp(): string {
	return new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
}

function generateUuid(): string {
	if (typeof crypto !== "undefined" && crypto.randomUUID) {
		return crypto.randomUUID().replace(/-/g, "");
	}
	return "xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx".replace(/[xy]/g, (char) => {
		const random = (Math.random() * 16) | 0;
		const value = char === "x" ? random : (random & 0x3) | 0x8;
		return value.toString(16);
	});
}

function toUpperHex(bytes: Uint8Array): string {
	return Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("")
		.toUpperCase();
}

function swapHalves(value: number): number {
	return ((value << 16) | (value >>> 16)) >>> 0;
}

function swapTerm(
	word: number,
	key: number,
	multipliers: { swappedWord: number; swappedSum: number; swappedProduct: number },
): number {
	const sum = Math.imul(word, key) + Math.imul(swapHalves(word), multipliers.swappedWord);
	const product = Math.imul(swapHalves(sum), multipliers.swappedSum) >>> 0;
	return (Math.imul(swapHalves(product), multipliers.swappedProduct) + product) >>> 0;
}

function swapAndMultiply(value: number, multipliers: number[]): number {
	let result = value;
	for (const multiplier of multipliers) {
		result = Math.imul(swapHalves(result), multiplier) >>> 0;
	}
	return result;
}

function cs64(message: Uint8Array, digest: Uint8Array): Uint8Array {
	const digestView = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
	const firstKey = (digestView.getUint32(0, true) | 1) >>> 0;
	const secondKey = (digestView.getUint32(4, true) | 1) >>> 0;
	const padded = new Uint8Array(Math.ceil(message.length / 8) * 8);
	padded.set(message);
	const words = new DataView(padded.buffer);
	let swapSum = 0;
	let lastSwap = 0;
	let mix = 0;
	let mixSum = 0;
	for (let offset = 0; offset < padded.length; offset += 8) {
		const firstWord = words.getUint32(offset, true);
		const secondWord = words.getUint32(offset + 4, true);
		const firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST_WORD);
		lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND_WORD);
		swapSum = (swapSum + firstSwap + lastSwap) >>> 0;
		mix = swapAndMultiply(Math.imul(mix + firstWord, firstKey), MIX_FIRST_WORD);
		mixSum = (mixSum + mix) >>> 0;
		mix = swapAndMultiply(Math.imul(mix + secondWord, secondKey), MIX_SECOND_WORD);
		mixSum = (mixSum + mix) >>> 0;
	}
	const checksum = new Uint8Array(8);
	const checksumView = new DataView(checksum.buffer);
	checksumView.setUint32(0, lastSwap ^ mix, true);
	checksumView.setUint32(4, swapSum ^ mixSum, true);
	return checksum;
}

async function generateSecMsGec(): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const windowsEpoch = now + WINDOWS_EPOCH_OFFSET;
	const rounded = Math.floor(windowsEpoch / SEC_MS_GEC_INTERVAL) * SEC_MS_GEC_INTERVAL;
	const ticks = rounded * FILE_TIME_TICK_MULTIPLIER;
	if (!globalThis.crypto?.subtle) throw new Error("当前环境不支持 SHA-256 签名");
	const message = new TextEncoder().encode(`${EDGE_COPYRIGHT}${ticks}${TRUSTED_CLIENT_TOKEN}`);
	const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", message));
	return `${toUpperHex(cs64(message, digest))}-${toUpperHex(digest)}`;
}

function buildSsml(text: string, options: EdgeSynthesisOptions): string {
	const voice = options.voice || "zh-CN-XiaoxiaoNeural";
	const rate = Math.max(-50, Math.min(100, Math.round(options.rate)));
	const pitch = Math.max(-50, Math.min(50, Math.round(options.pitch ?? 0)));
	const rateText = `${rate >= 0 ? "+" : ""}${rate}%`;
	const pitchText = `${pitch >= 0 ? "+" : ""}${pitch}Hz`;
	return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>
  <voice name='${escapeXml(voice)}'>
    <prosody pitch='${pitchText}' rate='${rateText}' volume='+0%'>${escapeXml(text)}</prosody>
  </voice>
</speak>`;
}

function parseAudioFrame(buffer: ArrayBuffer): ArrayBuffer | null {
	if (buffer.byteLength < 2) return null;
	const view = new DataView(buffer);
	const headerLength = view.getUint16(0, false);
	if (headerLength <= 0 || headerLength + 2 > buffer.byteLength) return null;
	const header = new TextDecoder().decode(new Uint8Array(buffer, 2, headerLength));
	if (!header.includes("Path:audio") || !header.includes("Content-Type:audio/mpeg")) return null;
	return buffer.slice(2 + headerLength);
}

interface EdgeSocketHandlers {
	onOpen: () => void;
	onText: (text: string) => void;
	onBinary: (buffer: ArrayBuffer) => void;
	onError: (error: Error) => void;
	onClose: (code: number, reason: string) => void;
}

interface EdgeSocket {
	send: (text: string) => void;
	close: () => void;
}

type NodeWs = import("ws").WebSocket;
type NodeWsCtor = typeof import("ws").WebSocket;

let nodeWsCtorPromise: Promise<NodeWsCtor | null> | null = null;

function loadNodeWsCtor(): Promise<NodeWsCtor | null> {
	if (!Platform.isDesktopApp) return Promise.resolve(null);
	nodeWsCtorPromise ??= import("ws").then(
		(module) => {
			const namespace = module as unknown as Record<string, unknown>;
			const direct = typeof namespace.WebSocket === "function" ? namespace : null;
			const fallback = namespace.default as Record<string, unknown> | undefined;
			const resolved = direct ?? (fallback && typeof fallback.WebSocket === "function" ? fallback : null);
			if (!resolved) throw new Error("ws 模块不可用");
			return resolved.WebSocket as NodeWsCtor;
		},
		() => null,
	);
	return nodeWsCtorPromise;
}

function toArrayBuffer(data: unknown): ArrayBuffer | null {
	if (data instanceof ArrayBuffer) return data;
	if (ArrayBuffer.isView(data)) {
		return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
	}
	if (Array.isArray(data)) {
		const parts = data.map((part) => toArrayBuffer(part)).filter((part): part is ArrayBuffer => !!part);
		const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
		const merged = new Uint8Array(total);
		let offset = 0;
		for (const part of parts) {
			merged.set(new Uint8Array(part), offset);
			offset += part.byteLength;
		}
		return merged.buffer;
	}
	return null;
}

function openBrowserSocket(url: string, handlers: EdgeSocketHandlers): EdgeSocket {
	const socket = new WebSocket(url);
	socket.binaryType = "arraybuffer";
	socket.addEventListener("open", () => handlers.onOpen());
	socket.addEventListener("message", (event: MessageEvent) => {
		if (typeof event.data === "string") handlers.onText(event.data);
		else {
			const buffer = toArrayBuffer(event.data);
			if (buffer) handlers.onBinary(buffer);
		}
	});
	socket.addEventListener("error", () => handlers.onError(new Error("Edge 语音连接失败")));
	socket.addEventListener("close", (event: CloseEvent) => handlers.onClose(event.code, event.reason));
	return {
		send: (text) => socket.send(text),
		close: () => {
			try {
				socket.close(1000);
			} catch {
				// ignore
			}
		},
	};
}

function openNodeSocket(ctor: NodeWsCtor, url: string, handlers: EdgeSocketHandlers): EdgeSocket {
	const socket: NodeWs = new ctor(url, { headers: EDGE_WS_HEADERS });
	socket.on("open", () => handlers.onOpen());
	socket.on("message", (data: unknown, isBinary: boolean) => {
		if (!isBinary) {
			if (typeof data === "string") {
				handlers.onText(data);
			} else {
				const buffer = toArrayBuffer(data);
				if (buffer) handlers.onText(new TextDecoder().decode(new Uint8Array(buffer)));
			}
			return;
		}
		const buffer = toArrayBuffer(data);
		if (buffer) handlers.onBinary(buffer);
	});
	socket.on("error", (error: Error) => handlers.onError(error));
	socket.on("close", (code: number, reason: unknown) =>
		handlers.onClose(code, reason instanceof Uint8Array ? new TextDecoder().decode(reason) : String(reason ?? "")),
	);
	return {
		send: (text) => socket.send(text),
		close: () => {
			try {
				socket.close(1000);
			} catch {
				// ignore
			}
		},
	};
}

/**
 * 合成一段文本为 MP3。
 */
export function synthesizeEdge(
	text: string,
	options: EdgeSynthesisOptions,
	signal?: AbortSignal,
): Promise<ArrayBuffer> {
	const content = text.trim();
	if (!content) return Promise.resolve(new ArrayBuffer(0));

	return new Promise<ArrayBuffer>((resolve, reject) => {
		let settled = false;
		let socket: EdgeSocket | null = null;
		let connectTimer: number | null = null;
		let messageTimer: number | null = null;
		const chunks: ArrayBuffer[] = [];

		const cleanup = (): void => {
			if (connectTimer !== null) window.clearTimeout(connectTimer);
			if (messageTimer !== null) window.clearTimeout(messageTimer);
			connectTimer = null;
			messageTimer = null;
			signal?.removeEventListener("abort", onAbort);
		};

		const finish = (error?: Error): void => {
			if (settled) return;
			settled = true;
			cleanup();
			socket?.close();
			socket = null;
			if (error) reject(error);
			else {
				const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
				const merged = new Uint8Array(total);
				let offset = 0;
				for (const chunk of chunks) {
					merged.set(new Uint8Array(chunk), offset);
					offset += chunk.byteLength;
				}
				resolve(merged.buffer);
			}
		};

		const onAbort = (): void => {
			finish(new DOMException("朗读已取消", "AbortError"));
		};

		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort);

		const handlers: EdgeSocketHandlers = {
			onOpen: () => {
				if (settled || !socket) return;
				if (connectTimer !== null) window.clearTimeout(connectTimer);
				connectTimer = null;

				const config = JSON.stringify({
					context: {
						synthesis: {
							audio: {
								metadataoptions: {
									sentenceBoundaryEnabled: "false",
									wordBoundaryEnabled: "false",
								},
								outputFormat: "audio-24khz-48kbitrate-mono-mp3",
							},
						},
					},
				});
				socket.send(
					`X-Timestamp:${formatTimestamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${config}`,
				);

				const ssml = buildSsml(content, options);
				socket.send(
					`X-RequestId:${generateUuid()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${formatTimestamp()}Z\r\nPath:ssml\r\n\r\n${ssml}`,
				);

				messageTimer = window.setTimeout(() => {
					finish(new Error("等待 Edge 语音数据超时"));
				}, MESSAGE_TIMEOUT);
			},
			onText: (message) => {
				if (settled) return;
				if (!message.includes("Path:turn.end")) return;
				if (chunks.length === 0) finish(new Error("Edge 没有返回音频数据"));
				else finish();
			},
			onBinary: (buffer) => {
				if (settled) return;
				const audio = parseAudioFrame(buffer);
				if (audio && audio.byteLength > 0) chunks.push(audio);
			},
			onError: (error) => {
				finish(error.message ? error : new Error("Edge 语音连接失败"));
			},
			onClose: (code, reason) => {
				if (settled) return;
				finish(new Error(`Edge 语音连接关闭：${code} ${reason}`.trim()));
			},
		};

		void (async () => {
			try {
				const connectionId = generateUuid();
				const secMsGec = await generateSecMsGec();
				if (settled) return;
				const params = new URLSearchParams({
					TrustedClientToken: TRUSTED_CLIENT_TOKEN,
					ConnectionId: connectionId,
					"Sec-MS-GEC": secMsGec,
					"Sec-MS-GEC-Version": SEC_MS_GEC_VERSION,
				});
				const url = `${EDGE_TTS_URL}?${params.toString()}`;

				connectTimer = window.setTimeout(() => {
					finish(new Error("连接 Edge 语音服务超时"));
				}, CONNECT_TIMEOUT);

				const ctor = await loadNodeWsCtor();
				if (settled) return;
				socket = ctor ? openNodeSocket(ctor, url, handlers) : openBrowserSocket(url, handlers);
			} catch (error) {
				finish(error instanceof Error ? error : new Error(String(error)));
			}
		})();
	});
}

export async function synthesizeAll(
	segments: string[],
	options: EdgeSynthesisOptions,
	onProgress?: (done: number, total: number) => void,
	signal?: AbortSignal,
): Promise<ArrayBuffer> {
	const parts: ArrayBuffer[] = [];
	for (let index = 0; index < segments.length; index++) {
		if (signal?.aborted) throw new DOMException("导出已取消", "AbortError");
		const part = await synthesizeEdge(segments[index] as string, options, signal);
		if (part.byteLength > 0) parts.push(part);
		onProgress?.(index + 1, segments.length);
	}
	const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		merged.set(new Uint8Array(part), offset);
		offset += part.byteLength;
	}
	return merged.buffer;
}