import type { PrepareOptions } from "./text";
import type { TtsEngine } from "./player";

export interface TtsSettings {
	engine: TtsEngine;
	edgeVoice: string;
	systemVoice: string;
	rate: number;
	volume: number;
	maxSegmentChars: number;
	autoNext: boolean;
	loopItem: boolean;
	includeCode: boolean;
	includeTables: boolean;
	includeLinks: boolean;
	includeFrontmatter: boolean;
	includeComments: boolean;
	apiBaseUrl: string;
	apiKey: string;
	model: string;
	summaryRatio: number;
}

export const DEFAULT_EDGE_VOICE = "zh-CN-XiaoxiaoNeural";
export const SUMMARY_RATIOS = [1, 5, 10, 20, 30, 40, 50] as const;

export const DEFAULT_SETTINGS: TtsSettings = {
	engine: "edge",
	edgeVoice: DEFAULT_EDGE_VOICE,
	systemVoice: "",
	rate: 1,
	volume: 1,
	maxSegmentChars: 420,
	autoNext: true,
	loopItem: false,
	includeCode: false,
	includeTables: false,
	includeLinks: true,
	includeFrontmatter: false,
	includeComments: false,
	apiBaseUrl: "https://api.openai.com/v1",
	apiKey: "",
	model: "gpt-4o-mini",
	summaryRatio: 20,
};

function clamp(value: unknown, fallback: number, min: number, max: number): number {
	const number = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(number)) return fallback;
	return Math.min(max, Math.max(min, number));
}

export function sanitizeSettings(raw: Partial<TtsSettings> | null | undefined): TtsSettings {
	const engine: TtsEngine = raw?.engine === "system" ? "system" : "edge";
	const requestedRatio = raw?.summaryRatio ?? DEFAULT_SETTINGS.summaryRatio;
	const ratio = SUMMARY_RATIOS.includes(requestedRatio as (typeof SUMMARY_RATIOS)[number])
		? requestedRatio
		: DEFAULT_SETTINGS.summaryRatio;
	return {
		engine,
		edgeVoice: typeof raw?.edgeVoice === "string" && raw.edgeVoice.trim() ? raw.edgeVoice : DEFAULT_EDGE_VOICE,
		systemVoice: typeof raw?.systemVoice === "string" ? raw.systemVoice : "",
		rate: clamp(raw?.rate, 1, 0.5, 2),
		volume: clamp(raw?.volume, 1, 0, 1),
		maxSegmentChars: Math.round(clamp(raw?.maxSegmentChars, 420, 120, 1200)),
		autoNext: raw?.autoNext !== false,
		loopItem: raw?.loopItem === true,
		includeCode: raw?.includeCode === true,
		includeTables: raw?.includeTables === true,
		includeLinks: raw?.includeLinks !== false,
		includeFrontmatter: raw?.includeFrontmatter === true,
		includeComments: raw?.includeComments === true,
		apiBaseUrl: typeof raw?.apiBaseUrl === "string" && raw.apiBaseUrl.trim() ? raw.apiBaseUrl.trim() : DEFAULT_SETTINGS.apiBaseUrl,
		apiKey: typeof raw?.apiKey === "string" ? raw.apiKey : "",
		model: typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : DEFAULT_SETTINGS.model,
		summaryRatio: ratio,
	};
}

export function prepareOptions(settings: TtsSettings): PrepareOptions {
	return {
		includeCode: settings.includeCode,
		includeTables: settings.includeTables,
		includeLinks: settings.includeLinks,
		includeFrontmatter: settings.includeFrontmatter,
		includeComments: settings.includeComments,
	};
}