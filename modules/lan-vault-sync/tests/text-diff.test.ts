import { describe, expect, it } from 'vitest';
import { buildTextDiff, computeTextDiff, inlineDiff } from '../src/upstream/ui/text-diff';

describe('git-style text diff', () => {
  it('numbers old and new lines and makes git hunk headers', () => {
    const oldText = 'one\ntwo\nthree\nfour\nfive\n';
    const newText = 'one\nTWO\nthree\nfour\nfive\nsix\n';
    const result = buildTextDiff(oldText, newText);

    expect(result.added).toBe(2);
    expect(result.removed).toBe(1);
    expect(result.hunks.map((hunk) => hunk.header)).toEqual([
      '@@ -1,5 +1,6 @@',
    ]);

    const changed = result.hunks[0].lines.filter((line) => line.type !== 'same');
    expect(changed.map((line) => [line.type, line.oldLine, line.newLine])).toEqual([
      ['remove', 2, undefined],
      ['add', undefined, 2],
      ['add', undefined, 6],
    ]);
  });

  it('splits distant changes into separate hunks with context', () => {
    const oldText = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const newText = oldText
      .replace('line 2', 'changed 2')
      .replace('line 18', 'changed 18');
    const result = buildTextDiff(oldText, newText);
    expect(result.hunks).toHaveLength(2);
    expect(result.hunks[0].header).toBe('@@ -1,5 +1,5 @@');
    expect(result.hunks[1].header).toBe('@@ -15,6 +15,6 @@');
  });

  it('treats an empty file as zero lines', () => {
    expect(computeTextDiff('', 'a\nb')).toEqual([
      { type: 'add', content: 'a', newLine: 1 },
      { type: 'add', content: 'b', newLine: 2 },
    ]);
  });

  it('marks only the changed middle of a removed/added pair', () => {
    expect(inlineDiff('const value = 1;', 'const value = 42;')).toEqual({
      prefix: 'const value = ',
      oldChanged: '1',
      newChanged: '42',
      suffix: ';',
    });
  });
});
