/**
 * 绝对路径 → 库内 TFile（仅当它确实落在本库根目录下）。
 *
 * 为什么需要：虚拟树允许把任意磁盘目录挂成 external mount，配置里完全可能
 * 把**库内子目录**再挂一遍（主库 2026-11-30 的 `260817` 就是这种重叠挂载）。
 * 从这种挂载点打开图片/视频时，查看器拿到的是 abs 路径，本身没有 TFile——
 * 但文件其实就在库里，宿主的 getActiveFile()/反链面板应该按库内文件算。
 * 查不到（真库外/移动端无 basePath）就返回 null。
 */
import { TFile, type App } from 'obsidian';

export function vaultFileFromAbs(app: App, abs: string): TFile | null {
  if (!abs) return null;
  try {
    const adapter = app.vault.adapter as unknown as {
      basePath?: string;
      getBasePath?: () => string;
    };
    let base = '';
    try {
      base = typeof adapter.getBasePath === 'function' ? adapter.getBasePath() : adapter.basePath || '';
    } catch {
      base = '';
    }
    const b = base.replace(/\\/g, '/').replace(/\/+$/, '');
    const a = abs.replace(/\\/g, '/');
    if (!b || !a.toLowerCase().startsWith(`${b.toLowerCase()}/`)) return null;
    const rel = a.slice(b.length + 1);
    if (!rel) return null;
    const file = app.vault.getAbstractFileByPath(rel);
    return file instanceof TFile ? file : null;
  } catch {
    return null;
  }
}
