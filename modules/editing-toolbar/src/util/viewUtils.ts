import { View } from 'obsidian';
import type editingToolbarPlugin from 'src/plugin/main';

// 新建工具类文件来统一管理视图相关逻辑
export class ViewUtils {
  // 检查视图类型是否允许显示工具栏
  static isAllowedViewType(view: View | null, allowedTypes?: string[]): boolean {
    if (!view) return false;

    // 获取视图类型
    const viewType = view.getViewType();

    // 尝试获取插件实例。作为独立插件时在 plugins['editing-toolbar']；
    // 2026-12-06 并入 obsidian-my-obsidian 聚合插件后，独立 id 不存在，
    // 改从宿主 moduleInstance('editing-toolbar') 取同一实例。
    const appWithPlugins = window.app as typeof window.app & {
      plugins?: {
        plugins?: Record<string, editingToolbarPlugin | undefined>;
      };
    };
    const host = appWithPlugins?.plugins?.plugins?.['obsidian-my-obsidian'] as
      | (editingToolbarPlugin & { moduleInstance?: (id: string) => editingToolbarPlugin | undefined })
      | undefined;
    const plugin =
      appWithPlugins?.plugins?.plugins?.['editing-toolbar'] ??
      host?.moduleInstance?.('editing-toolbar');
    
    // 如果有插件设置且有视图类型设置，使用用户设置的值
    if (plugin?.settings?.viewTypeSettings && plugin.settings.viewTypeSettings[viewType] !== undefined) {
      return plugin.settings.viewTypeSettings[viewType];
    }

    // 如果没有配置允许的类型,使用默认类型
    const defaultAllowedTypes =
      [
        'markdown',
        'canvas',
        'thino_view',
        'meld-encrypted-view',
      ];
    const types = allowedTypes || defaultAllowedTypes;

    return types.includes(viewType);
  }

  // 检查是否为源码模式
  static isSourceMode(view: View | null): boolean {
    if (!view) return false;
    return view.getMode?.() === 'source';
  }
} 