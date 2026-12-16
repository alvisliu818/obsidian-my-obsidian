/**
 * Sidecar settings for the manual three-way sync.
 *
 * The upstream real-time engine owns the module's `data.json` slice and
 * rewrites it wholesale; keeping manual tasks in a separate file avoids one
 * engine erasing the other's configuration.
 */

import { normalizePath, type App, type DataAdapter } from "obsidian";
import { getConfigDir } from "./compat";
import {
  parseLanSyncSettings,
  type LanSyncSettings,
} from "./types";

export const MANUAL_SETTINGS_FILE = "lan-sync-settings.json";

export class LanManualSettingsStore {
  private readonly path: string;
  private readonly adapter: DataAdapter;

  constructor(
    private readonly app: App,
    pluginId: string,
    file = MANUAL_SETTINGS_FILE,
    adapter?: DataAdapter,
  ) {
    this.adapter = adapter ?? app.vault.adapter;
    this.path = normalizePath(
      `${getConfigDir(app.vault)}/plugins/${pluginId}/${file}`,
    );
  }

  async load(): Promise<LanSyncSettings | null> {
    const adapter = this.adapter;
    if (!(await adapter.exists(this.path))) return null;
    try {
      const raw = await adapter.read(this.path);
      return parseLanSyncSettings(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async save(settings: LanSyncSettings): Promise<void> {
    const adapter = this.adapter;
    const parent = this.path.slice(0, this.path.lastIndexOf("/"));
    if (parent && !(await adapter.exists(parent))) {
      await adapter.mkdir(parent);
    }
    const temp = `${this.path}.tmp`;
    const text = JSON.stringify(settings, null, 2);
    await adapter.write(temp, text);
    try {
      await adapter.rename(temp, this.path);
    } catch {
      await adapter.write(this.path, text);
      await adapter.remove(temp).catch(() => undefined);
    }
  }
}
