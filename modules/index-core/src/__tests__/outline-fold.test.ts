import { describe, expect, it } from 'vitest';
import {
	AUTO_FOLD_MIN_LINES,
	buildOutlineIndex,
	initialCollapsedRanges,
	outlineFoldRangeAt,
	type OutlineDoc,
} from '../../../shared/outlineFold';

function makeDoc(lines: string[]): OutlineDoc {
	const starts: number[] = [];
	let offset = 0;
	for (const line of lines) {
		starts.push(offset);
		offset += line.length + 1;
	}
	return {
		lines: lines.length,
		line(n: number) {
			const text = lines[n - 1] ?? '';
			return { text, from: starts[n - 1] ?? 0, to: (starts[n - 1] ?? 0) + text.length };
		},
	};
}

describe('outlineFold', () => {
	it('folds a collapsed root through its last descendant', () => {
		const doc = makeDoc([
			'- root',
			'  collapsed:: true',
			'  - child',
			'    body',
			'- sibling',
		]);
		const index = buildOutlineIndex(doc);
		const root = outlineFoldRangeAt(index, doc.line(1).from);
		expect(root).toEqual({ from: doc.line(1).to, to: doc.line(4).to });
		expect(outlineFoldRangeAt(index, doc.line(5).from)).toBeNull();
		expect(index.collapsedRanges).toEqual([root]);
	});

	it('keeps nested collapsed ranges so inner state survives an outer unfold', () => {
		const doc = makeDoc([
			'- root',
			'  collapsed:: true',
			'  - child',
			'    collapsed:: true',
			'    body',
		]);
		const index = buildOutlineIndex(doc);
		expect(index.collapsedRanges).toContainEqual({ from: doc.line(1).to, to: doc.line(5).to });
		expect(index.collapsedRanges).toContainEqual({ from: doc.line(3).to, to: doc.line(5).to });
	});

	it('treats tabs and spaces as nesting and finds sibling boundaries', () => {
		const doc = makeDoc([
			'- a',
			'\t- a1',
			'\t\t- a1x',
			'    - a2',
			'- b',
		]);
		const index = buildOutlineIndex(doc);
		expect(outlineFoldRangeAt(index, doc.line(1).from)).toEqual({
			from: doc.line(1).to,
			to: doc.line(4).to,
		});
		expect(outlineFoldRangeAt(index, doc.line(2).from)).toEqual({
			from: doc.line(2).to,
			to: doc.line(3).to,
		});
	});

	it('ignores list-like lines inside fenced code and frontmatter', () => {
		const doc = makeDoc([
			'---',
			'- not-a-node',
			'---',
			'```md',
			'- code',
			'  - nested',
			'```',
			'- real',
			'  - child',
		]);
		const index = buildOutlineIndex(doc);
		expect(index.nodeCount).toBe(2);
		expect(outlineFoldRangeAt(index, doc.line(8).from)).toEqual({
			from: doc.line(8).to,
			to: doc.line(9).to,
		});
	});

	it('does not let an unclosed indented fence swallow later outline blocks', () => {
		const doc = makeDoc([
			'- root',
			'    ```',
			'  - still-outline',
			'    collapsed:: true',
			'    - child',
		]);
		const index = buildOutlineIndex(doc);
		expect(index.nodeCount).toBe(3);
		expect(index.collapsedRanges).toContainEqual({
			from: doc.line(3).to,
			to: doc.line(5).to,
		});
	});

	it('does not fold a leaf list item', () => {
		const doc = makeDoc(['- only', '- second']);
		const index = buildOutlineIndex(doc);
		expect(index.foldByLineStart.size).toBe(0);
	});

	it('gates automatic folding by outline ratio and file size', () => {
		const small = buildOutlineIndex(makeDoc(['- a', '  - b', '- c']));
		expect(small.isOutline).toBe(false);
		expect(initialCollapsedRanges(small)).toEqual([]);

		const lines: string[] = [];
		for (let i = 0; i < AUTO_FOLD_MIN_LINES + 5; i++) lines.push(`- item ${i}`);
		lines[0] = '- root';
		lines[1] = '  collapsed:: true';
		lines.push('  - child');
		const large = buildOutlineIndex(makeDoc(lines));
		expect(large.isOutline).toBe(true);
		expect(initialCollapsedRanges(large)).toHaveLength(1);
	});

	it('does not treat a prose document with a few bullets as an outline', () => {
		const lines = Array.from({ length: 200 }, (_, i) => `paragraph ${i}`);
		lines.push('- bullet');
		lines.push('  - child');
		const index = buildOutlineIndex(makeDoc(lines));
		expect(index.isOutline).toBe(false);
		expect(index.collapsedRanges).toEqual([]);
	});
});
