import { App, normalizePath, TFile, TFolder } from 'obsidian';

/**
 * The small surface of Templater's core that a creator needs.  Both the
 * bundled module and the standalone `templater-obsidian` plugin expose it as
 * `<plugin>.templater`; using the plugin table keeps this helper free of a
 * static dependency on the Templater bundle.
 */
interface TemplaterCore {
  get_new_file_template_for_folder?: (
    folder: TFolder,
    extension?: string,
  ) => string | undefined;
  write_template_to_file?: (template: TFile, file: TFile) => Promise<void>;
}

function templaterCore(app: App): TemplaterCore | null {
  const plugins = (
    app as unknown as {
      plugins?: { plugins?: Record<string, { templater?: TemplaterCore }> };
    }
  ).plugins?.plugins;
  // `templater-obsidian` is the upstream-compatible id.  The merged plugin
  // installs it as a getter alias after Templater's onload; independent
  // installs own the same key directly.  `templater` covers the merged id.
  const host = plugins?.['templater-obsidian'] ?? plugins?.['templater'];
  return host?.templater ?? null;
}

/**
 * Resolve the template a newly created note should receive.
 *
 * An explicit path wins; otherwise the Templater folder-template lookup is
 * used, so this follows the user's normal Templater configuration.  An empty
 * result means "leave the note blank".
 */
export function resolveNewNoteTemplate(
  app: App,
  file: TFile,
  explicit?: string,
): string {
  const configured = (explicit ?? '').trim();
  if (configured) return normalizePath(configured);

  const templater = templaterCore(app);
  if (templater?.get_new_file_template_for_folder && file.parent instanceof TFolder) {
    return templater.get_new_file_template_for_folder(file.parent, file.extension) ?? '';
  }
  return '';
}

/**
 * Apply a Templater template to a note that has already been created, before
 * the caller opens it.  This avoids the 300 ms creation-listener race and
 * makes `editor: tine` available to the view router on the first open.
 */
export async function applyNewNoteTemplate(
  app: App,
  file: TFile,
  explicit?: string,
): Promise<boolean> {
  const templater = templaterCore(app);
  if (!templater?.write_template_to_file) return false;

  const templatePath = resolveNewNoteTemplate(app, file, explicit);
  if (!templatePath) return false;

  const template = app.vault.getAbstractFileByPath(templatePath);
  if (!(template instanceof TFile)) {
    console.warn(`[new-note-template] template not found: ${templatePath}`);
    return false;
  }

  try {
    await templater.write_template_to_file(template, file);
    // `vault.create("")` can leave an empty file in the metadata cache.  The
    // write above is a separate modify, and Obsidian parses its frontmatter
    // asynchronously; opening before that finishes makes the Tine router see
    // no `editor` property and fall back to a Markdown view.  Wait for the
    // parsed cache (only when the template actually starts with YAML).
    const text = await app.vault.cachedRead(file);
    const hasFrontmatter = /^\uFEFF?---\r?\n/.test(text);
    await waitForMetadataCache(app, file, hasFrontmatter);
    return true;
  } catch (error) {
    console.error(`[new-note-template] failed to apply ${templatePath} to ${file.path}`, error);
    return false;
  }
}

/**
 * Give Obsidian's metadata worker a beat to publish the new file's cache.
 * A missing cache is normal for an empty note; callers only pay this wait
 * when a template with frontmatter was written.
 */
async function waitForMetadataCache(
  app: App,
  file: TFile,
  requireFrontmatter: boolean,
): Promise<void> {
  const deadline = Date.now() + 600;
  while (Date.now() < deadline) {
    const cache = app.metadataCache.getCache(file.path);
    if (cache && (!requireFrontmatter || cache.frontmatter)) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}
