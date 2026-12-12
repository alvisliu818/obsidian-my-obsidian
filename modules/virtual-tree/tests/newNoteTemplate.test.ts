import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import {
  applyNewNoteTemplate,
  createVaultNoteWithTemplate,
  installCreateAndOpenMarkdownHook,
  renderNewNoteTemplateText,
  sharedNewNoteTemplatePath,
} from '../../shared/newNoteTemplate';

function fileAt(path: string, contents = ''): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const file = Object.assign(new TFile(), {
    path,
    name,
    basename: name.replace(/\.[^.]+$/, ''),
    extension: name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '',
  });
  return file;
}

function fakeApp(
  opts: { sharedTemplate?: string; rendered?: string; tineRoutes?: boolean } = {},
) {
  const tineOpen = vi.fn(async () => undefined);
  const root = Object.assign(new TFolder(), { path: '', name: '', children: [] });
  const files = new Map<string, TFile>();
  const contents = new Map<string, string>();
  const template = fileAt('templates/tp-Tine新建笔记.md');
  template.parent = root;
  files.set(template.path, template);
  contents.set(template.path, '---\neditor: tine\n---\n');

  const vault = {
    configDir: '.obsidian',
    getRoot: () => root,
    getAbstractFileByPath: (path: string) => files.get(path) ?? (path === 'templates' ? root : null),
    createFolder: async (path: string) => {
      const folder = Object.assign(new TFolder(), { path, name: path, children: [] });
      files.set(path, folder as never);
      return folder;
    },
    create: async (path: string, data: string) => {
      const file = fileAt(path, data);
      files.set(path, file);
      contents.set(path, data);
      return file;
    },
    read: async (file: TFile) => contents.get(file.path) ?? '',
    cachedRead: async (file: TFile) => contents.get(file.path) ?? '',
    delete: async (file: TFile) => {
      files.delete(file.path);
      contents.delete(file.path);
    },
    adapter: { rmdir: async () => undefined },
  };

  const templater = {
    write_template_to_file: async (_template: TFile, file: TFile) => {
      contents.set(file.path, opts.rendered ?? '---\neditor: tine\ncreated: 2026-12-10 10:00\n---\n');
    },
  };

  const leaf = { openFile: vi.fn(async () => undefined) };
  const app = {
    vault,
    metadataCache: {
      getCache: () => ({ frontmatter: { editor: 'tine' } }),
    },
    fileManager: {
      createNewMarkdownFile: async (folder: TFolder, baseName?: string) => {
        const path = `${folder.path ? `${folder.path}/` : ''}${baseName ?? 'Untitled'}.md`;
        const file = fileAt(path);
        file.parent = folder;
        files.set(path, file);
        contents.set(path, '');
        return file;
      },
      createAndOpenMarkdownFile: vi.fn(async () => undefined),
    },
    workspace: {
      getActiveFile: () => null,
      getLeaf: () => leaf,
      setActiveLeaf: vi.fn(),
    },
    plugins: {
      plugins: {
        'obsidian-my-obsidian': {
          settings: {
            modules: {
              'virtual-tree': { data: { mountNewNoteTemplate: opts.sharedTemplate ?? '' } },
            },
          },
          moduleInstance: (id: string) =>
            id === 'tine-outline-editor' && opts.tineRoutes
              ? { routesFileToTine: async () => true, openFileIn: tineOpen }
              : null,
        },
        'templater-obsidian': { templater },
      },
    },
  };
  return { app, root, files, contents, templater, tineOpen, leaf };
}

describe('new note template', () => {
  it('uses the virtual-tree template as the shared default', () => {
    const { app } = fakeApp({ sharedTemplate: 'templates/tp-Tine新建笔记.md' });
    expect(sharedNewNoteTemplatePath(app as never)).toBe('templates/tp-Tine新建笔记.md');
  });

  it('renders an explicit template for an external note in a staging TFile', async () => {
    const { app, files } = fakeApp();
    const text = await renderNewNoteTemplateText(app as never, {
      baseName: '库外笔记',
      templatePath: 'templates/tp-Tine新建笔记.md',
    });
    expect(text).toContain('editor: tine');
    // staging note is removed again
    expect(
      [...files.entries()].some(
        ([path, file]) => path.includes('new-note-') && file instanceof TFile,
      ),
    ).toBe(false);
  });

  it('creates and opens a vault note only after applying the template', async () => {
    const { app, contents } = fakeApp({ sharedTemplate: 'templates/tp-Tine新建笔记.md' });
    const file = await createVaultNoteWithTemplate(app as never, {
      folder: app.vault.getRoot(),
      baseName: '新笔记',
      open: false,
    });
    expect(contents.get(file.path)).toContain('editor: tine');
  });

  it('falls back to the shared template when the caller passes no path', async () => {
    const { app } = fakeApp({ sharedTemplate: 'templates/tp-Tine新建笔记.md' });
    const file = await app.fileManager.createNewMarkdownFile(app.vault.getRoot(), '新笔记');
    await applyNewNoteTemplate(app as never, file);
    await expect(app.vault.read(file)).resolves.toContain('editor: tine');
  });

  it('routes createAndOpenMarkdownFile through the shared template', async () => {
    const { app, contents } = fakeApp({
      sharedTemplate: 'templates/tp-Tine新建笔记.md',
    });
    installCreateAndOpenMarkdownHook(app as never);
    installCreateAndOpenMarkdownHook(app as never);
    await app.fileManager.createAndOpenMarkdownFile('', 'tab');
    const note = [...contents.entries()].find(([path]) => path.endsWith('Untitled.md'));
    expect(note?.[1]).toContain('editor: tine');
  });

  it('opens a created note in Tine when its page property routes there', async () => {
    const { app, tineOpen, leaf } = fakeApp({
      sharedTemplate: 'templates/tp-Tine新建笔记.md',
      tineRoutes: true,
    });
    const file = await createVaultNoteWithTemplate(app as never, {
      folder: app.vault.getRoot(),
      baseName: 'Tine 路由笔记',
    });
    expect(tineOpen).toHaveBeenCalledWith(leaf, file);
    expect(leaf.openFile).not.toHaveBeenCalled();
  });
});
