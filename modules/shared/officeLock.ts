/**
 * Office / LibreOffice owner-lock files.
 *
 * They are created and deleted by the document application while a file is
 * open, not by the user: Word/Excel/PowerPoint use `~$<name>.<ext>`, and
 * LibreOffice uses `.~lock.<name>#`. They must not drive tree "新增/修改"
 * state, vault-log diffs, or refresh loops.
 *
 * Pure helper: no obsidian / DOM / fs imports, safe for module unit tests.
 */

/** True for an Office/LibreOffice temporary owner-lock file name. */
export function isOfficeLockFileName(name: string): boolean {
	return /^~\$/.test(name) || /^\.~lock\..+#$/i.test(name);
}

/** True for a vault-relative path whose final segment is an owner-lock file. */
export function isOfficeLockPath(path: string): boolean {
	const name = path.slice(path.lastIndexOf('/') + 1);
	return isOfficeLockFileName(name);
}
