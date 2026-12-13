/**
 * True when Tine runs inside the Obsidian plugin's iframe.
 *
 * The bridge adds `?host=obsidian` to the frame URL. In that embed the vault is
 * Obsidian's (there is no Tine config.edn / favorites file), so desktop-only
 * rename follow-ups must not surface their “config.edn unchanged” warning.
 */
export function isObsidianEmbed(): boolean {
	try {
		return new URLSearchParams(window.location.search).get("host") === "obsidian";
	} catch {
		return false;
	}
}
