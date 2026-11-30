/**
 * A note-folder rule for where attachments go.
 *
 * `folderPath` is a vault-relative folder (`''` for the vault root is deliberately NOT supported: a rule
 * with no folder would silently shadow every other rule). A note in that folder, or in any folder below
 * it, uses `attachmentFolderPath` instead of the global template. The template supports the same tokens as
 * the global one and is resolved relative to the note's folder.
 */
export interface FolderAttachmentRule {
  attachmentFolderPath: string;
  folderPath: string;
}

/** What a newly added rule starts with, matching the plugin's global default. */
export const DEFAULT_FOLDER_ATTACHMENT_RULE_TEMPLATE = './assets/{{noteFileName}}';

/**
 * Normalizes a folder path typed into a rule.
 *
 * Slashes and backslashes are interchangeable for a user who pasted a Windows path out of a file manager,
 * repeated separators collapse, and a leading or trailing slash is dropped so `Projects` and
 * `/Projects/` name the same folder. `.` and `./` mean the vault root, which has no usable rule and
 * normalizes to the empty string.
 *
 * @param path - The folder path as typed.
 * @returns The vault-relative folder path, `''` for the vault root.
 */
export function normalizeFolderAttachmentRulePath(path: string): string {
  const normalized = path.trim().replaceAll('\\', '/').replaceAll(/\/+/gu, '/').replaceAll(/^\/|\/$/gu, '');
  return normalized === '.' ? '' : normalized;
}

/**
 * Finds the rule governing a note, by longest matching folder.
 *
 * A rule applies to the named folder and everything below it, so a note in `Projects/2026/Notes` matches
 * `Projects` and `Projects/2026`. When both match, the longer folder wins: the more specific rule is the
 * one the user wrote for that subtree. Equal-length duplicates keep the earlier rule.
 *
 * Matching is case-insensitive, like the vault path lists elsewhere in this plugin, because a vault that
 * has passed through Windows, macOS and a sync client can hold two spellings of one folder.
 *
 * @param rules - The configured rules.
 * @param noteFolderPath - The note's folder, `''` for the vault root.
 * @returns The winning rule, or `undefined` when none applies.
 */
export function findFolderAttachmentRule(
  rules: readonly FolderAttachmentRule[],
  noteFolderPath: string,
): FolderAttachmentRule | undefined {
  const normalizedNoteFolderPath = normalizeFolderAttachmentRulePath(noteFolderPath).toLowerCase();
  let bestRule: FolderAttachmentRule | undefined;
  let bestFolderLength = -1;

  for (const rule of rules) {
    const folderPath = normalizeFolderAttachmentRulePath(rule.folderPath).toLowerCase();
    if (folderPath === '' || rule.attachmentFolderPath.trim() === '') {
      continue;
    }

    const isInFolder = normalizedNoteFolderPath === folderPath || normalizedNoteFolderPath.startsWith(`${folderPath}/`);
    if (isInFolder && folderPath.length > bestFolderLength) {
      bestRule = rule;
      bestFolderLength = folderPath.length;
    }
  }

  return bestRule;
}
