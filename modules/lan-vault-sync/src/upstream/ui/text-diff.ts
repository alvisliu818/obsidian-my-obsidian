/**
 * Line diff for the LAN sync history, shaped like the unified diff git
 * prints: file headers, `@@ -a,b +c,d @@` hunks and old/new line numbers.
 * No dependency, so it runs in the Obsidian renderer.
 */

export type TextDiffLineType = "add" | "remove" | "same";

export interface TextDiffLine {
  type: TextDiffLineType;
  content: string;
  /** 1-based line number in the old text, when the line exists there. */
  oldLine?: number;
  /** 1-based line number in the new text, when the line exists there. */
  newLine?: number;
}

export interface TextDiffHunk {
  header: string;
  lines: TextDiffLine[];
}

export interface TextDiffResult {
  hunks: TextDiffHunk[];
  added: number;
  removed: number;
  /** Set when the pair is too large to compare line by line in the UI. */
  tooLarge?: boolean;
}

/** Split into lines without inventing one empty line for a trailing newline. */
export function splitTextLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Line-level diff using LCS. The line numbers are assigned afterwards, so a
 * hunk can show both sides exactly as git does.
 */
export function computeTextDiff(oldText: string, newText: string): TextDiffLine[] {
  const oldLines = splitTextLines(oldText);
  const newLines = splitTextLines(newText);
  const n = oldLines.length;
  const m = newLines.length;

  // A very large pair would freeze the renderer; callers show a notice.
  if (n * m > 1_000_000) {
    const result: TextDiffLine[] = [];
    for (let i = 0; i < n; i++) {
      result.push({ type: "remove", content: oldLines[i], oldLine: i + 1 });
    }
    for (let j = 0; j < m; j++) {
      result.push({ type: "add", content: newLines[j], newLine: j + 1 });
    }
    return result;
  }

  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] =
        oldLines[i - 1] === newLines[j - 1]
          ? dp[i - 1][j - 1] + 1
          : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }

  const result: TextDiffLine[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      result.unshift({ type: "same", content: oldLines[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.unshift({ type: "add", content: newLines[j - 1] });
      j--;
    } else {
      result.unshift({ type: "remove", content: oldLines[i - 1] });
      i--;
    }
  }

  let oldNo = 1;
  let newNo = 1;
  for (const line of result) {
    if (line.type !== "add") line.oldLine = oldNo++;
    if (line.type !== "remove") line.newLine = newNo++;
  }
  return result;
}

/** Group changed lines into git-style hunks with a little context. */
export function buildTextDiff(
  oldText: string,
  newText: string,
  context = 3,
): TextDiffResult {
  const oldCount = splitTextLines(oldText).length;
  const newCount = splitTextLines(newText).length;
  if (oldCount * newCount > 1_000_000) {
    return {
      hunks: [],
      added: newCount,
      removed: oldCount,
      tooLarge: true,
    };
  }
  const ops = computeTextDiff(oldText, newText);
  const changeIndexes: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type !== "same") changeIndexes.push(i);
  }
  if (changeIndexes.length === 0) {
    return { hunks: [], added: 0, removed: 0 };
  }

  const groups: Array<{ start: number; end: number }> = [];
  for (const index of changeIndexes) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length, index + context + 1);
    const last = groups[groups.length - 1];
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else {
      groups.push({ start, end });
    }
  }

  let added = 0;
  let removed = 0;
  const hunks: TextDiffHunk[] = [];
  for (const group of groups) {
    const lines = ops.slice(group.start, group.end);
    for (const line of lines) {
      if (line.type === "add") added++;
      if (line.type === "remove") removed++;
    }
    const oldBefore = ops
      .slice(0, group.start)
      .filter((line) => line.oldLine !== undefined).length;
    const newBefore = ops
      .slice(0, group.start)
      .filter((line) => line.newLine !== undefined).length;
    const oldCount = lines.filter((line) => line.oldLine !== undefined).length;
    const newCount = lines.filter((line) => line.newLine !== undefined).length;
    const oldStart = lines.find((line) => line.oldLine !== undefined)?.oldLine ?? oldBefore;
    const newStart = lines.find((line) => line.newLine !== undefined)?.newLine ?? newBefore;
    hunks.push({
      header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      lines,
    });
  }

  return { hunks, added, removed };
}

export interface InlineDiff {
  prefix: string;
  oldChanged: string;
  newChanged: string;
  suffix: string;
}

/**
 * The changed middle of a removed/added pair, so the renderer can highlight
 * only the characters that differ (git's --word-diff style).
 */
export function inlineDiff(oldLine: string, newLine: string): InlineDiff {
  if (oldLine === newLine) {
    return { prefix: oldLine, oldChanged: "", newChanged: "", suffix: "" };
  }
  let prefix = 0;
  const maxPrefix = Math.min(oldLine.length, newLine.length);
  while (prefix < maxPrefix && oldLine[prefix] === newLine[prefix]) prefix++;
  let suffix = 0;
  const maxSuffix = Math.min(oldLine.length, newLine.length) - prefix;
  while (
    suffix < maxSuffix &&
    oldLine[oldLine.length - 1 - suffix] === newLine[newLine.length - 1 - suffix]
  ) {
    suffix++;
  }
  return {
    prefix: oldLine.slice(0, prefix),
    oldChanged: oldLine.slice(prefix, oldLine.length - suffix),
    newChanged: newLine.slice(prefix, newLine.length - suffix),
    suffix: suffix > 0 ? oldLine.slice(oldLine.length - suffix) : "",
  };
}
