/**
 * The Material Icon Theme bridge.
 *
 * The theme decorates Obsidian's own explorer rows and will NOT touch ours
 * (measured: a row built with its class names and a real vault data-path came
 * back untouched), so we ask it for the SVG instead. What matters here is the
 * degradation: a missing theme, a renamed method, a throw, or an empty result
 * must all fall back to the caller's marker rather than break the tree.
 */

import { describe, expect, it, afterAll } from 'vitest';
import {
  decideIcon,
  hasIconTheme,
  iconSvgFor,
  isTinelinkFileName,
  TINELINK_FILE_SVG,
} from '../src/features/iconTheme';
import { loadIconThemes, clearAllIconThemes } from '../src/extensions/iconThemeLoader';

const SVG = '<svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg>';

/** A fake registry shaped like the real one. */
function appWith(theme: unknown | null): unknown {
  return { plugins: { plugins: theme ? { 'material-icon-theme': theme } : {} } };
}

const opts = (over: Partial<Parameters<typeof decideIcon>[1]> = {}) => ({
  name: 'index.ts',
  isDir: false,
  mountPath: 'D:\\notes',
  rel: 'sub/index.ts',
  fallback: '📄',
  ...over,
});

describe('iconSvgFor — asking the theme for an icon', () => {
  it('returns the svg the theme produced', () => {
    const app = appWith({ getFileIconSvg: () => SVG });
    expect(iconSvgFor(app, 'index.ts')).toBe(SVG);
  });

  it('returns null when the theme is not installed', () => {
    expect(iconSvgFor(appWith(null), 'index.ts')).toBeNull();
    expect(iconSvgFor(null, 'index.ts')).toBeNull();
    expect(iconSvgFor(undefined, 'index.ts')).toBeNull();
  });

  it('returns null when the method is gone — a renamed API is not an error', () => {
    expect(iconSvgFor(appWith({}), 'index.ts')).toBeNull();
  });

  it('survives a theme that throws on an odd path', () => {
    const app = appWith({
      getFileIconSvg: () => {
        throw new Error('boom');
      },
    });
    expect(iconSvgFor(app, 'weird')).toBeNull();
  });

  it('rejects a non-svg result rather than injecting junk into the DOM', () => {
    expect(iconSvgFor(appWith({ getFileIconSvg: () => undefined }), 'a.md')).toBeNull();
    expect(iconSvgFor(appWith({ getFileIconSvg: () => '<div>not an svg</div>' }), 'a.md')).toBeNull();
  });
});

describe('hasIconTheme — the capability check', () => {
  it('is true only when the method is actually callable', () => {
    expect(hasIconTheme(appWith({ getFileIconSvg: () => SVG }))).toBe(true);
    expect(hasIconTheme(appWith({}))).toBe(false);
    expect(hasIconTheme(appWith(null))).toBe(false);
  });

  it('finds the theme through the older internalPlugins registry too', () => {
    const app = { internalPlugins: { plugins: { 'material-icon-theme': { getFileIconSvg: () => SVG } } } };
    expect(hasIconTheme(app)).toBe(true);
  });
});

describe('decideIcon — what the row should show', () => {
  it('uses the theme svg for a file', () => {
    const d = decideIcon(appWith({ getFileIconSvg: () => SVG }), opts());
    expect(d.svg).toBe(SVG);
    expect(d.themed).toBe(true);
  });

  it('asks with the mount-relative path first, so directory-scoped rules apply', () => {
    const asked: string[] = [];
    const app = appWith({
      getFileIconSvg: (p: string) => {
        asked.push(p);
        return p.includes('/') ? SVG : null;
      },
    });
    decideIcon(app, opts());
    expect(asked[0]).toBe('sub/index.ts');
  });

  it('falls back to the caller marker when no theme is installed', () => {
    const d = decideIcon(appWith(null), opts());
    expect(d.svg).toBeNull();
    expect(d.fallback).toBe('📄');
    expect(d.themed).toBe(false);
  });

  it('asks the theme for a folder icon through its three-step lookup', () => {
    // Folders need getFolderIconKey -> getIconSet -> getSvg; asking the file
    // lookup instead would return a FILE glyph for a directory.
    const seen: string[] = [];
    const app = appWith({
      getFolderIconKey: (p: string) => {
        seen.push('key:' + p);
        return 'folder-src';
      },
      getIconSet: (k: string) => {
        seen.push('set:' + k);
        return { dark: SVG, light: SVG };
      },
      getSvg: () => SVG,
    });
    const d = decideIcon(app, opts({ name: 'src', isDir: true, rel: 'src', fallback: '📁' }));
    expect(d.themed).toBe(true);
    expect(d.svg).toBe(SVG);
    // The theme matches folder icons on the NAME.
    expect(seen).toEqual(['key:src', 'set:folder-src']);
  });

  it('passes the collapsed state so an open folder can differ from a closed one', () => {
    const seen: boolean[] = [];
    const app = appWith({
      getFolderIconKey: (_p: string, collapsed: boolean) => {
        seen.push(collapsed);
        return 'k';
      },
      getIconSet: () => ({ dark: SVG, light: SVG }),
      getSvg: () => SVG,
    });
    decideIcon(app, opts({ name: 'sub', isDir: true, rel: 'sub', collapsed: false }));
    decideIcon(app, opts({ name: 'sub', isDir: true, rel: 'sub', collapsed: true }));
    expect(seen).toEqual([false, true]);
  });

  it('falls back to the folder marker when any step of the lookup is missing', () => {
    // A build that drops getIconSet cannot resolve a key, so we must degrade
    // rather than inject a broken icon.
    const partial = appWith({ getFolderIconKey: () => 'k', getSvg: () => SVG });
    const d = decideIcon(partial, opts({ name: 'sub', isDir: true, rel: 'sub', fallback: '📁' }));
    expect(d.svg).toBeNull();
    expect(d.fallback).toBe('📁');
  });

  it('falls back to the folder marker when the theme throws', () => {
    const app = appWith({
      getFolderIconKey: () => {
        throw new Error('boom');
      },
    });
    expect(decideIcon(app, opts({ name: 'sub', isDir: true, rel: 'sub' })).themed).toBe(false);
  });

  it('normalizes backslashes so a Windows-style rel still matches scoped rules', () => {
    const asked: string[] = [];
    const app = appWith({
      getFileIconSvg: (p: string) => {
        asked.push(p);
        return null;
      },
    });
    decideIcon(app, opts({ rel: 'a\\b\\c.md' }));
    expect(asked[0]).toBe('a/b/c.md');
  });
});

describe('decideIcon — .tinelink 专属图标', () => {
  it('不带图标主题时 .tinelink 也得到专用图标（不是 emoji 兜底）', () => {
    const d = decideIcon(appWith(null), opts({ name: 'test.tinelink', rel: 'test.tinelink' }));
    expect(d.themed).toBe(true);
    expect(d.svg).toBe(TINELINK_FILE_SVG);
    expect(d.svg).toContain('data-file-icon="tinelink"');
  });

  it('优先于主题的通用 file 图标，且大小写不敏感', () => {
    const d = decideIcon(
      appWith({ getFileIconSvg: () => SVG }),
      opts({ name: 'My Link.TineLink', rel: 'dir/My Link.TineLink' }),
    );
    expect(d.svg).toBe(TINELINK_FILE_SVG);
    expect(d.svg).not.toBe(SVG);
  });

  it('目录不套用 tinelink 文件图标，普通文件仍走主题', () => {
    const dir = decideIcon(appWith({ getFileIconSvg: () => SVG }), opts({ name: 'a.tinelink', isDir: true }));
    expect(dir.svg).toBeNull();
    const normal = decideIcon(appWith({ getFileIconSvg: () => SVG }), opts());
    expect(normal.svg).toBe(SVG);
    expect(isTinelinkFileName('test.tinelink')).toBe(true);
    expect(isTinelinkFileName('test.tinelink.bak')).toBe(false);
  });
});

describe('decideIcon — extension-market icon theme takes priority', () => {
  // iconThemeLoader 是模块级单例（零依赖，与 Material 插件桥可共存）；
  // 用真实 loader 挂一个激活主题，测完 clearAllIconThemes 还原。
  const EXT_SVG = '<svg id="ext-file"/>';

  afterAll(() => clearAllIconThemes());

  it('returns the extension theme data URI before asking the Material plugin', () => {
    loadIconThemes({
      id: 'tester.icons',
      namespace: 'tester',
      name: 'icons',
      version: '1.0.0',
      displayName: 'Icons',
      description: '',
      enabled: true,
      installedAt: 0,
      contributes: { iconThemes: [{ id: 'icons', label: 'Icons', path: 'icons.json' }] },
      files: { 'icons.json': JSON.stringify({ iconDefinitions: { file: { iconPath: './file.svg' } }, file: 'file' }), 'file.svg': EXT_SVG },
    });
    // 第一个加载的图标主题自动激活（与 loader 行为一致）
    const d = decideIcon(appWith({ getFileIconSvg: () => SVG }), opts({ name: 'whatever.ts' }));
    expect(d.dataUri).toContain(encodeURIComponent(EXT_SVG));
    expect(d.svg).toBeNull(); // 不再走社区插件
    expect(d.themed).toBe(true);
    clearAllIconThemes();
  });

  it('falls through to the Material plugin when the extension theme has no hit', () => {
    clearAllIconThemes(); // 确保扩展侧无激活主题
    const d = decideIcon(appWith({ getFileIconSvg: () => SVG }), opts());
    expect(d.svg).toBe(SVG);
    expect(d.dataUri).toBeUndefined();
  });
});

describe('themeInstance — 合并版宿主模块取图（obsidian-my-obsidian）', () => {
  /** 合并环境：插件表里没有独立主题，主题经宿主 moduleInstance 暴露。 */
  const mergedApp = (theme: unknown, host: unknown = {}) => ({
    plugins: { plugins: { 'obsidian-my-obsidian': { ...host, moduleInstance: (id: string) => (id === 'material-icon-theme' ? theme : undefined) } } },
  });

  it('经宿主 moduleInstance 找到合并版主题并取到 svg', () => {
    const app = mergedApp({ getFileIconSvg: () => SVG });
    expect(iconSvgFor(app, 'index.ts')).toBe(SVG);
    expect(hasIconTheme(app)).toBe(true);
  });

  it('文件夹三步查找在合并版主题上同样走通', () => {
    const app = mergedApp({
      getFolderIconKey: () => 'folder-src',
      getIconSet: (key: string) => ({ dark: key, light: key }),
      getSvg: (set: { dark: string }) => `<svg data-key="${set.dark}"/>`,
    });
    const d = decideIcon(app, opts({ name: 'tools', isDir: true, rel: 'tools' }));
    expect(d.svg).toBe('<svg data-key="folder-src"/>');
    expect(d.themed).toBe(true);
  });

  it('独立社区插件与合并版同时存在时独立版优先', () => {
    const app = {
      plugins: {
        plugins: {
          'material-icon-theme': { getFileIconSvg: () => `${SVG}<!--standalone-->` },
          'obsidian-my-obsidian': { moduleInstance: () => ({ getFileIconSvg: () => `${SVG}<!--merged-->` }) },
        },
      },
    };
    expect(iconSvgFor(app, 'index.ts')).toBe(`${SVG}<!--standalone-->`);
  });

  it('宿主缺 moduleInstance / 模块缺方法时不抛错回退 null', () => {
    expect(iconSvgFor({ plugins: { plugins: { 'obsidian-my-obsidian': {} } } }, 'index.ts')).toBeNull();
    expect(iconSvgFor(mergedApp({}), 'index.ts')).toBeNull();
    expect(iconSvgFor(mergedApp({ getFileIconSvg: () => { throw new Error('boom'); } }), 'x')).toBeNull();
  });
});
