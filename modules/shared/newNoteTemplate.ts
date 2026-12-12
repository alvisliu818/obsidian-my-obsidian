import { App, normalizePath, TFile, TFolder, type PaneType, type WorkspaceLeaf } from 'obsidian';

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
 * One template path shared by every new-note entry point. The virtual-tree
 * setting is the canonical value; Omnisearch's own setting is only a legacy
 * fallback. Explicit per-call paths still win.
 */
export function sharedNewNoteTemplatePath(app: App): string {
  const host = (
    app as unknown as {
      plugins?: {
        plugins?: Record<
          string,
          { settings?: { modules?: Record<string, { data?: Record<string, unknown> }> } }
        >;
      };
    }
  ).plugins?.plugins?.["obsidian-my-obsidian"];
  const modules = host?.settings?.modules;
  const virtual = modules?.["virtual-tree"]?.data?.mountNewNoteTemplate;
  const omni = modules?.["omnisearch"]?.data?.createNoteTemplate;
  return (typeof virtual === "string" && virtual.trim()) ||
    (typeof omni === "string" && omni.trim()) ||
    "";
}

/**
 * Resolve the template a newly created note should receive.
 *
 * An explicit path wins; otherwise the shared path is used, then the
 * Templater folder-template lookup, so this follows the user's normal
 * Templater configuration. An empty result means "leave the note blank".
 */
export function resolveNewNoteTemplate(
  app: App,
  file: TFile,
  explicit?: string,
): string {
  const configured = (explicit ?? "").trim() || sharedNewNoteTemplatePath(app);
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
  options: { waitForMetadata?: boolean } = {},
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
    if (options.waitForMetadata !== false) {
      await waitForMetadataCache(app, file, hasFrontmatter);
    }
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

/** Resolve Obsidian's configured new-file folder (current/folder/root). */
export function resolveNewFileFolder(app: App): TFolder {
  const vault = app.vault as typeof app.vault & {
    getConfig?: (key: string) => unknown;
  };
  const location = String(vault.getConfig?.("newFileLocation") ?? "root");
  if (location === "current") {
    const parent = app.workspace.getActiveFile()?.parent;
    if (parent instanceof TFolder) return parent;
  } else if (location === "folder") {
    const path = String(vault.getConfig?.("newFileFolderPath") ?? "");
    const folder = app.vault.getAbstractFileByPath(path);
    if (folder instanceof TFolder) return folder;
  }
  return app.vault.getRoot();
}

/**
 * Open `file` in Tine when its `editor` page property or the Tine folder rule
 * claims it. New-note callers use this instead of a plain `openFile` so the
 * first open after writing `editor: tine` cannot fall back to the native
 * editor while the metadata cache is still catching up.
 */
export async function openInTineIfRouted(
  app: App,
  leaf: WorkspaceLeaf,
  file: TFile,
): Promise<boolean> {
  const host = (
    app as unknown as {
      plugins?: {
        plugins?: Record<
          string,
          {
            moduleInstance?: (id: string) => {
              routesFileToTine?: (file: TFile) => Promise<boolean>;
              openFileIn?: (leaf: WorkspaceLeaf, file: TFile) => Promise<void>;
            } | null;
          }
        >;
      };
    }
  ).plugins?.plugins?.["obsidian-my-obsidian"];
  const tine = host?.moduleInstance?.("tine-outline-editor");
  if (
    typeof tine?.routesFileToTine !== "function" ||
    typeof tine.openFileIn !== "function"
  ) {
    return false;
  }
  try {
    if (!(await tine.routesFileToTine(file))) return false;
    await tine.openFileIn(leaf, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Create one vault note, apply the same explicit-or-folder template used by
 * the other new-note entry points, then open it. `createNewMarkdownFile`
 * creates without opening, which keeps the blank note from reaching the Tine
 * router before its frontmatter exists.
 */
export async function createVaultNoteWithTemplate(
  app: App,
  options: {
    folder?: TFolder;
    baseName?: string;
    templatePath?: string;
    newLeaf?: boolean | "tab" | "split" | "window";
    /** Open the created note immediately (default true). */
    open?: boolean;
    /** Focus the leaf after opening. */
    activate?: boolean;
  } = {},
): Promise<TFile> {
  const folder = options.folder ?? resolveNewFileFolder(app);
  const file = await app.fileManager.createNewMarkdownFile(
    folder,
    options.baseName,
  );
  await applyNewNoteTemplate(app, file, options.templatePath);
  if (options.open !== false) {
    const leaf = app.workspace.getLeaf(options.newLeaf ?? "tab");
    if (!(await openInTineIfRouted(app, leaf, file))) {
      await leaf.openFile(file);
    }
    if (options.activate) {
      app.workspace.setActiveLeaf(leaf, { focus: true });
    }
  }
  return file;
}

const CREATE_AND_OPEN_HOOK = Symbol.for(
  "obsidian-my-obsidian.new-note-template-hook",
);

/**
 * Route Obsidian's own "create markdown file and open it" API through the
 * shared template. This is the path used by the native new-note command and
 * by plugins that do not know about this repository's helper.
 */
export function installCreateAndOpenMarkdownHook(app: App): void {
  const fileManager = app.fileManager as typeof app.fileManager & {
    [CREATE_AND_OPEN_HOOK]?: boolean;
  };
  if (fileManager[CREATE_AND_OPEN_HOOK]) return;
  const original = fileManager.createAndOpenMarkdownFile.bind(fileManager);
  try {
    fileManager.createAndOpenMarkdownFile = (async (
      path: string,
      newLeaf: PaneType,
    ) => {
      const target = path
        ? app.vault.getAbstractFileByPath(path.replace(/\/+$/, ""))
        : null;
      if (target instanceof TFolder) {
        await createVaultNoteWithTemplate(app, {
          folder: target,
          templatePath: sharedNewNoteTemplatePath(app),
          newLeaf,
          activate: true,
        });
        return;
      }
      // Keep core's folder/current/root resolution and naming behavior.
      await createVaultNoteWithTemplate(app, {
        templatePath: sharedNewNoteTemplatePath(app),
        newLeaf,
        activate: true,
      });
    }) as unknown as typeof fileManager.createAndOpenMarkdownFile;
    fileManager[CREATE_AND_OPEN_HOOK] = true;
  } catch (error) {
    console.warn(
      "[new-note-template] could not hook createAndOpenMarkdownFile",
      error,
    );
    fileManager.createAndOpenMarkdownFile = original;
  }
}

/**
 * Render an explicit Templater template without a target `TFile` in the vault.
 *
 * Templater's write path needs a real `TFile`, so external note creation
 * renders into a short-lived hidden vault note with the final basename, reads
 * the output, and deletes the staging note. Folder-template fallback cannot be
 * resolved for a folder outside the vault, so an empty explicit path returns
 * null (the caller still creates a blank external file).
 */
export async function renderNewNoteTemplateText(
  app: App,
  options: { baseName: string; templatePath?: string },
): Promise<string | null> {
  const explicit =
    (options.templatePath ?? "").trim() || sharedNewNoteTemplatePath(app);
  if (!explicit) return null;
  const template = app.vault.getAbstractFileByPath(normalizePath(explicit));
  if (!(template instanceof TFile)) {
    console.warn(`[new-note-template] template not found: ${explicit}`);
    return null;
  }
  const templater = templaterCore(app);
  if (!templater?.write_template_to_file) return null;

  const configDir = (
    app.vault as unknown as { configDir?: string }
  ).configDir || ".obsidian";
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const safeName = options.baseName
    .replace(/[\\/:*?"<>|#^[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "Untitled";
  const candidates = [
    normalizePath(`${configDir}/plugins/obsidian-my-obsidian/tmp/new-note-${token}`),
    normalizePath(`.vt-new-note-${token}`),
    // Obsidian's vault API hides dot folders, so both paths above can return
    // null from `createFolder`/`create` on a fresh vault. A normal-name
    // staging folder is the last resort; it is removed in `finally`.
    normalizePath(`__tine_new_note_staging__`),
  ];

  for (const folderPath of candidates) {
    let tempFile: TFile | null = null;
    try {
      if (!app.vault.getAbstractFileByPath(folderPath)) {
        await app.vault.createFolder(folderPath);
      }
      tempFile = await app.vault.create(
        normalizePath(`${folderPath}/${token}-${safeName}.md`),
        "",
      );
      await applyNewNoteTemplate(app, tempFile, explicit, {
        waitForMetadata: false,
      });
      return await app.vault.read(tempFile);
    } catch (error) {
      console.warn(
        `[new-note-template] external staging failed in ${folderPath}`,
        error,
      );
    } finally {
      if (tempFile) {
        try {
          await app.vault.delete(tempFile, true);
        } catch {
          /* staging cleanup only */
        }
      }
      try {
        await app.vault.adapter.rmdir(folderPath, true);
      } catch {
        /* staging cleanup only */
      }
    }
  }
  return null;
}
