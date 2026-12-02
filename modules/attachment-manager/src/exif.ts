import moment from "moment";
import { load } from "exifreader";

type TagRecord = Record<string, { value?: unknown; description?: string } | undefined>;

const FLASH: Record<number, string> = {
	0: "未闪光",
	1: "闪光",
	5: "闪光，未检测到回光",
	7: "闪光，检测到回光",
	8: "未闪光，自动模式",
	9: "闪光，自动模式",
	16: "未闪光，强制闪光模式",
	24: "未闪光，不支持自动闪光",
};

function tag(tags: TagRecord, key: string): { value?: unknown; description?: string } | undefined {
	return tags[key];
}

function text(value: unknown): string {
	if (value == null) return "";
	if (Array.isArray(value)) return value.map((v) => text(v)).join(" ");
	if (typeof value === "object") {
		const record = value as { value?: unknown; description?: string };
		if (typeof record.description === "string") return record.description;
		if (record.value !== undefined) return text(record.value);
		return "";
	}
	return String(value).trim();
}

function ratio(value: unknown): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (Array.isArray(value) && value.length >= 2) {
		const numerator = Number(value[0]);
		const denominator = Number(value[1]);
		if (Number.isFinite(numerator) && Number.isFinite(denominator) && denominator !== 0) {
			return numerator / denominator;
		}
	}
	return null;
}

function number(value: unknown): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (Array.isArray(value) && value.length >= 2) return ratio(value);
	if (Array.isArray(value) && value.length === 1) return number(value[0]);
	const parsed = Number(text(value));
	return Number.isFinite(parsed) ? parsed : null;
}

function dms(value: unknown, ref: unknown): number | null {
	if (!Array.isArray(value)) return null;
	const parts = value.map((v) => number(v));
	if (parts.length < 3 || parts.some((v) => v === null)) return null;
	const [degrees, minutes, seconds] = parts as [number, number, number];
	const sign = text(ref).toUpperCase();
	const magnitude = degrees + minutes / 60 + seconds / 3600;
	return sign === "S" || sign === "W" ? -magnitude : magnitude;
}

function dateValues(value: unknown): { date: string; datetime: string } | null {
	const raw = text(value);
	if (!raw) return null;
	const parsed = moment(raw, ["YYYY:MM:DD HH:mm:ss", "YYYY-MM-DD HH:mm:ss", moment.ISO_8601], true);
	if (!parsed.isValid()) return null;
	return {
		date: parsed.format("YYYY-MM-DD"),
		datetime: parsed.format("YYYY-MM-DDTHH:mm:ssZ"),
	};
}

/**
 * 从图片二进制读 EXIF，返回可平铺进 frontmatter 的字段。
 * 只抽取用户勾选的组；失败返回空对象。
 */
export async function extractExif(
	data: ArrayBuffer,
	groups: Record<string, boolean>,
): Promise<Record<string, unknown>> {
	try {
		const tags = load(data) as unknown as TagRecord;
		const result: Record<string, unknown> = {};

		if (groups.date) {
			const created = dateValues(tag(tags, "DateTimeOriginal")?.value);
			if (created) Object.assign(result, created);
		}

		if (groups.location) {
			const latitude = dms(tag(tags, "GPSLatitude")?.value, tag(tags, "GPSLatitudeRef")?.value);
			const longitude = dms(tag(tags, "GPSLongitude")?.value, tag(tags, "GPSLongitudeRef")?.value);
			if (latitude !== null && longitude !== null) {
				result.latitude = latitude;
				result.longitude = longitude;
				result.location = `${latitude}, ${longitude}`;
			}
			const altitude = number(tag(tags, "GPSAltitude")?.value);
			const altitudeRef = number(tag(tags, "GPSAltitudeRef")?.value);
			if (altitude !== null) {
				result.altitude = altitudeRef === 1 ? -altitude : altitude;
			}
		}

		if (groups.captions) {
			const title = text(tag(tags, "XPTitle")?.value) || text(tag(tags, "ImageDescription")?.value);
			if (title) result.title = title;
			const description = text(tag(tags, "ImageDescription")?.value);
			if (description) result.description = description;
			const tagsList = tag(tags, "TagsList")?.value;
			if (Array.isArray(tagsList)) {
				const values = tagsList.map((item) => text(item)).filter(Boolean);
				if (values.length) result.tags = values;
			}
		}

		if (groups.camera) {
			const make = text(tag(tags, "Make")?.value);
			const model = text(tag(tags, "Model")?.value);
			if (make) result.cameraMake = make;
			if (model) result.cameraModel = model;
			const iso = number(tag(tags, "ISOSpeedRatings")?.value);
			if (iso !== null) result.iso = iso;
			const aperture = ratio(tag(tags, "FNumber")?.value);
			if (aperture !== null) result.aperture = aperture;
			const shutter = ratio(tag(tags, "ExposureTime")?.value);
			if (shutter !== null) result.shutterSpeed = shutter;
			const focal = ratio(tag(tags, "FocalLength")?.value);
			if (focal !== null) result.focalLength = focal;
			const flash = tag(tags, "Flash");
			const flashCode = number(flash?.value);
			if (flashCode !== null) result.flash = FLASH[flashCode] ?? flash?.description ?? String(flashCode);
			const white = tag(tags, "WhiteBalance");
			const whiteText = white?.description ?? text(white?.value);
			if (whiteText) result.whiteBalance = whiteText;
		}

		if (groups["image-details"]) {
			const artist = text(tag(tags, "Artist")?.value);
			const copyright = text(tag(tags, "Copyright")?.value);
			if (artist) result.artist = artist;
			if (copyright) result.copyright = copyright;
		}

		return result;
	} catch (error) {
		console.warn("[attachment-manager] EXIF extraction failed", error);
		return {};
	}
}
