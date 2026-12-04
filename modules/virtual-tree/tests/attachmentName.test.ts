import { describe, expect, it } from 'vitest';
import { attachmentBaseName, attachmentPrefix, pickAttachmentName } from '../src/features/attachmentName';

describe('attachmentName', () => {
	it('turns every dot in the source name into _ and appends _附加', () => {
		expect(attachmentPrefix('报告.pdf')).toBe('报告_pdf_附加');
		expect(attachmentBaseName('报告.pdf')).toBe('报告_pdf_附加.md');
		expect(attachmentBaseName('a.b.pdf')).toBe('a_b_pdf_附加.md');
		expect(attachmentBaseName('README')).toBe('README_附加.md');
		expect(attachmentBaseName('.gitignore')).toBe('_gitignore_附加.md');
	});

	it('prefers the plain name, then starts numbering at _1', () => {
		expect(pickAttachmentName('报告.pdf', () => false)).toBe('报告_pdf_附加.md');
		expect(pickAttachmentName('报告.pdf', (n) => n === '报告_pdf_附加.md')).toBe(
			'报告_pdf_附加_1.md',
		);
		expect(
			pickAttachmentName(
				'报告.pdf',
				(n) => n === '报告_pdf_附加.md' || n === '报告_pdf_附加_1.md',
			),
		).toBe('报告_pdf_附加_2.md');
	});

	it('treats the source markdown file itself as an existing collision', () => {
		const existing = new Set(['笔记_md_附加.md', '笔记_md_附加_1.md']);
		expect(pickAttachmentName('笔记.md', (n) => existing.has(n))).toBe('笔记_md_附加_2.md');
	});

	it('falls back to a timestamped name after a pathological run', () => {
		const name = pickAttachmentName('a.pdf', () => true);
		expect(name).toMatch(/^a_pdf_附加_\d+\.md$/);
		expect(name).not.toBe('a_pdf_附加.md');
	});
});
