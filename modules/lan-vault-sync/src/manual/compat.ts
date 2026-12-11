/** Minimal host compatibility helpers for the standalone LAN sync module. */

import type { Vault } from "obsidian";

const DEFAULT_CONFIG_DIR = ".obsidian";

export function getConfigDir(vault: Pick<Vault, "configDir">): string {
  return vault.configDir || DEFAULT_CONFIG_DIR;
}
