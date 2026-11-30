/**
 * Folder-scoped link styling: notes in these folders link attachments with a path relative to the note.
 *
 * The list is deliberately separate from the folder attachment storage rules: a folder may want relative
 * links without wanting a different attachment destination, and one that already has a storage rule should
 * not be forced to repeat it just to change link formatting. Matching follows the same folder-subtree
 * semantics as the storage rules: the named folder and every folder below it match, case-insensitively,
 * with `/` and `\` interchangeable.
 */

import { normalizeFolderAttachmentRulePath } from './folder-attachment-rules.ts';

/**
 * Tells whether a note's folder opts into relative attachment links.
 *
 * Empty entries are ignored so a row being typed into the settings page does not start affecting links.
 *
 * @param folderPaths - The configured folder paths.
 * @param noteFolderPath - The note's folder, `''` for the vault root.
 * @returns Whether the note's folder, or one of its parents, is configured.
 */
export function isNoteInRelativeAttachmentLinkFolder(
  folderPaths: readonly string[],
  noteFolderPath: string,
): boolean {
  const normalizedNoteFolderPath = normalizeFolderAttachmentRulePath(noteFolderPath).toLowerCase();

  return folderPaths.some((folderPath) => {
    const normalizedFolderPath = normalizeFolderAttachmentRulePath(folderPath).toLowerCase();
    return normalizedFolderPath !== ''
      && (normalizedNoteFolderPath === normalizedFolderPath || normalizedNoteFolderPath.startsWith(`${normalizedFolderPath}/`));
  });
}
