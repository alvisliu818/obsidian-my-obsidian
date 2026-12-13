/**
 * YAML property keys that Tine's `key:: value` grammar cannot spell.
 *
 * The Obsidian bridge gives such a key a reversible alias
 * (`__yaml_key__` + the UTF-8 bytes in hex) and carries the original YAML as
 * the property's raw fragment. The page-properties panel decodes the alias
 * back to the YAML key for its label; edits keep using the alias internally.
 *
 * Keep the prefix and encoding in sync with the bridge's `properties.ts`.
 */
const YAML_KEY_ALIAS = "__yaml_key__";

export function decodeYamlKeyAlias(key: string): string | null {
	if (!key.startsWith(YAML_KEY_ALIAS)) return null;
	const hex = key.slice(YAML_KEY_ALIAS.length);
	if (!hex || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}
