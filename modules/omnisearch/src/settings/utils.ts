import { App, Platform, Plugin } from 'obsidian'
import { settings } from '.'
import { K_DISABLE_OMNISEARCH, RecencyCutoff } from '../globals'

export function htmlDescription(htmlContent: string): DocumentFragment {
  const desc = new DocumentFragment()
  const span = desc.appendChild(document.createElement('span'))

  // Parse HTML string safely using DOMParser
  const parser = new DOMParser()
  const parsed = parser.parseFromString(`<div>${htmlContent}</div>`, 'text/html')

  // Check for parse errors
  if (parsed.body.querySelector('parsererror')) {
    // Fallback to plain text if parsing fails
    span.textContent = htmlContent
    return desc
  }

  // Copy all child nodes from parsed content to span
  const sourceDiv = parsed.body.firstElementChild as HTMLElement
  if (sourceDiv) {
    while (sourceDiv.firstChild) {
      span.appendChild(sourceDiv.firstChild)
    }
  }

  return desc
}

export const needsARestart = `<strong style="color: var(--text-accent)">Needs a restart to fully take effect.</strong>`

export interface WeightingSettings {
  weightBasename: number
  weightDirectory: number
  weightH1: number
  weightH2: number
  weightH3: number
  weightUnmarkedTags: number
}
export function isPluginDisabled(app: App): boolean {
  return app.loadLocalStorage(K_DISABLE_OMNISEARCH) === '1'
}

export async function saveSettings(plugin: Plugin): Promise<void> {
  await plugin.saveData(settings)
}

export function isCacheEnabled(): boolean {
  return !Platform.isIosApp && settings.useCache
}
export interface OmnisearchSettings extends WeightingSettings {
  weightCustomProperties: { name: string; weight: number }[]
  /** Enables caching to speed up indexing */
  useCache: boolean
  /** Respect the "excluded files" Obsidian setting by downranking results ignored files */
  hideExcluded: boolean
  /** Boost more recent files */
  recencyBoost: RecencyCutoff
  /** downrank files in the given folders */
  downrankedFoldersFilters: string[]
  /** Ignore diacritics when indexing files */
  ignoreDiacritics: boolean
  ignoreArabicDiacritics: boolean

  /** Extensions of plain text files to index, in addition to .md */
  indexedFileTypes: string[]
  /** Index files without extension */
  indexFilesWithoutExtension: boolean
  /** 索引所有纯文本文件：除已知二进制扩展名外一律按明文索引（.ts/.json/.yaml/.csv/.log 等） */
  indexAllPlaintext: boolean
  /**
   * 合并统一索引守护进程的命中（合并新增）：logseq 模块拉起的
   * MyKernel（FTS5 trigram）按块级与 ext 域补充 minisearch 没返回的
   * 文件——CJK 子串搜索的主要补强来源。daemon 不在时自动无操作。
   */
  useIndexDaemon: boolean
  /** 路径正则白名单：非空时只有匹配的路径才会被索引。空 = 不限制。 */
  pathWhitelist: string
  /** 路径正则黑名单：匹配的路径不索引，优先于白名单。默认忽略 node_modules。 */
  pathBlacklist: string
  /** Custom title field */
  displayTitle: string
  /** Enable PDF indexing */
  PDFIndexing: boolean
  /** Enable Images indexing */
  imagesIndexing: boolean
  /** Enable Office documents indexing */
  officeIndexing: boolean
  /** Enable image ai indexing */
  aiImageIndexing: boolean

  /** Enable indexing of unknown files */
  unsupportedFilesIndexing: 'yes' | 'no' | 'default'
  /** Activate the small 🔍 button on Obsidian's ribbon */
  ribbonIcon: boolean
  /** Display the small contextual excerpt in search results */
  showExcerpt: boolean
  /** Number of embeds references to display in search results */
  maxEmbeds: number
  /** Render line returns with <br> in excerpts */
  renderLineReturnInExcerpts: boolean
  /** Enable a "create note" button in the Vault Search modal */
  showCreateButton: boolean
  /**
   * Templater template applied to notes created from the Vault Search modal
   * (relative to the vault, e.g. `templates/tp-Tine新建笔记.md`). Empty =
   * follow Templater's folder templates, or create a blank note.
   */
  createNoteTemplate: string
  /** Re-execute the last query when opening Omnisearch */
  showPreviousQueryResults: boolean
  /** Key for the welcome message when Obsidian is updated. A message is only shown once. */
  welcomeMessage: string
  /** If a query returns 0 result, try again with more relax conditions */
  simpleSearch: boolean
  tokenizeUrls: boolean
  highlight: boolean
  splitCamelCase: boolean
  verboseLogging: boolean
  vimLikeNavigationShortcut: boolean
  fuzziness: '0' | '1' | '2'
  httpApiEnabled: boolean
  httpApiPort: string
  httpApiNotice: boolean

  DANGER_httpHost: string | null
  DANGER_forceSaveCache: boolean
}
