import { msg } from "./i18n";
// Device-local page-properties format (persisted in tine-settings.json via the
// generic app_string backend). Read once at startup by
// initPagePropertyFormat(); the signal drives the Settings field and the host
// embed that writes the Markdown file.
//
// Tine's editor always shows a page's properties as `key:: value` lines (its
// Logseq model). This preference only decides the syntax the FILE keeps:
//   obsidian  YAML frontmatter (`---` / `key: value` / `---`), what Obsidian's
//             property panel, search, tags and Dataview read. Default.
//   tine      the Logseq/Tine preamble (`key:: value` lines at the top).
import { createSignal } from "solid-js";
import { backend } from "./backend";
import { writePreference, seedPreference, preferenceRevision, preferenceReadCurrent } from "./preferenceWrites";
import { pushToast } from "./toasts";

const KEY = "page_properties_format";

/** The two syntaxes a page's properties can be written in. */
export type PagePropertyFormat = "obsidian" | "tine";

export const DEFAULT_PAGE_PROPERTY_FORMAT: PagePropertyFormat = "obsidian";

/** Anything but an explicit `tine` is the Obsidian format. */
export function normalizePagePropertyFormat(value: unknown): PagePropertyFormat {
  return value === "tine" ? "tine" : "obsidian";
}

const [format, setFormatSig] = createSignal<PagePropertyFormat>(DEFAULT_PAGE_PROPERTY_FORMAT);

/** Reactive: the syntax page properties are written to the Markdown file in. */
export const pagePropertyFormat = format;

/** Apply this device-local choice immediately and queue a settings write.
 * Failure restores the last confirmed value and toasts; return does not
 * confirm persistence. O(1) plus write. */
export function setPagePropertyFormat(next: PagePropertyFormat): void {
  const value = normalizePagePropertyFormat(next);
  writePreference(format, setFormatSig, value, (chosen) => backend().setAppString(KEY, chosen), msg("toast-save-page-properties-format-failed"));
}

/** Load the device choice at startup (default = the Obsidian format); a read
 * failure toasts and resolves, and a later user write wins. */
export async function initPagePropertyFormat(): Promise<void> {
  const revision = preferenceRevision(format);
  try {
    const value = await backend().getAppString(KEY, DEFAULT_PAGE_PROPERTY_FORMAT);
    if (preferenceReadCurrent(format, revision)) {
      setFormatSig(normalizePagePropertyFormat(value));
      seedPreference(format);
    }
  } catch {
    pushToast(msg("settings-could-not-load-page-properties-format"), "error");
  }
}
