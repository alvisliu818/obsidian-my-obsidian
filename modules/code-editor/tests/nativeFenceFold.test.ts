import { describe, expect, it } from 'vitest';
import { findFenceFoldRange } from '../src/exec/nativeFenceFold';

function makeDoc(text: string) {
	const lines = text.split('\n');
	const entries: { text: string; from: number; to: number; number: number }[] = [];
	let offset = 0;
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i];
		entries.push({ text: t, from: offset, to: offset + t.length, number: i + 1 });
		offset += t.length + 1;
	}
	return {
		lines: entries.length,
		line(n: number) {
			const entry = entries[n - 1];
			if (!entry) throw new RangeError(`line ${n}`);
			return entry;
		},
		lineAt(pos: number) {
			return entries.find((e) => pos >= e.from && pos <= e.to) ?? entries[entries.length - 1];
		},
	};
}

describe('findFenceFoldRange', () => {
	it('folds a backtick fence from opening line end to closing line end', () => {
		const text = ['before', '```js', 'a();', 'b();', '```', 'after'].join('\n');
		const doc = makeDoc(text);
		const range = findFenceFoldRange(doc, doc.line(2).from);
		expect(range).toEqual({ from: doc.line(2).to, to: doc.line(5).to });
	});

	it('folds tilde fences and accepts a longer closing fence', () => {
		const text = ['~~~python', 'print(1)', '~~~~~', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(1).from)).toEqual({
			from: doc.line(1).to,
			to: doc.line(3).to,
		});
	});

	it('does not fold from body or closing lines', () => {
		const text = ['```js', 'a();', '```', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(2).from)).toBeNull();
		expect(findFenceFoldRange(doc, doc.line(3).from)).toBeNull();
	});

	it('does not treat a shorter fence as the closer', () => {
		const text = ['````js', '```', 'still code', '````', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(1).from)).toEqual({
			from: doc.line(1).to,
			to: doc.line(4).to,
		});
	});

	it('supports blockquote fences with matching quote depth', () => {
		const text = ['> ```ts', '> const x = 1;', '> ```', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(1).from)).toEqual({
			from: doc.line(1).to,
			to: doc.line(3).to,
		});
	});

	it('requires the closing quote depth to match', () => {
		const text = ['> > ```ts', '> > x', '> ```', '> > ```', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(1).from)).toEqual({
			from: doc.line(1).to,
			to: doc.line(4).to,
		});
	});

	it('does not fold an unclosed fence', () => {
		const text = ['```js', 'a();', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(1).from)).toBeNull();
	});

	it('ignores four-space indented code blocks', () => {
		const text = ['    ```js', '    a();', '    ```', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(1).from)).toBeNull();
	});

	it('finds the second block after skipping the first one', () => {
		const text = ['```js', 'a();', '```', '', '~~~py', 'b()', '~~~', 'after'].join('\n');
		const doc = makeDoc(text);
		expect(findFenceFoldRange(doc, doc.line(5).from)).toEqual({
			from: doc.line(5).to,
			to: doc.line(7).to,
		});
	});
});
