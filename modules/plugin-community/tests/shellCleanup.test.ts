// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { cleanupShellFill } from '../src/community';

function card(name: string, author = 'alice'): string {
	return `<div class="community-item tappable">
		<div class="community-item-name">${name}</div>
		<div class="community-item-author">作者：${author}</div>
	</div>`;
}

describe('社区市场补壳收敛', () => {
	it('核心在同一张卡里补上内容后，移除补丁那份，只留核心一份', () => {
		const modal = document.createElement('div');
		modal.innerHTML = `<div class="community-item tappable" data-lgp-mkt-filled="1">
			<div data-lgp-mkt-shell-el="1">
				<div class="community-item-name">Anything as Markdown</div>
				<div class="community-item-author">作者：sec-ml</div>
				<div class="community-item-description">补丁描述</div>
			</div>
			<div class="community-item-name">Anything as Markdown</div>
			<div class="community-item-author">作者：sec-ml</div>
			<div class="community-item-description">核心描述</div>
		</div>`;

		cleanupShellFill(modal);

		const target = modal.querySelector<HTMLElement>('.community-item.tappable')!;
		expect(target.querySelectorAll('.community-item-name')).toHaveLength(1);
		expect(target.querySelectorAll('.community-item-description')).toHaveLength(1);
		expect(target.querySelector('[data-lgp-mkt-shell-el="1"]')).toBeNull();
		expect(target.dataset.lgpMktFilled).toBeUndefined();
	});

	it('补丁卡与核心真卡并存时隐藏补丁卡，且筛选不能把它放出来', () => {
		const modal = document.createElement('div');
		modal.innerHTML = card('Anything as Markdown', 'sec-ml') +
			`<div class="community-item tappable" data-lgp-mkt-filled="1">
				<div data-lgp-mkt-shell-el="1">
					<div class="community-item-name">Anything as Markdown</div>
					<div class="community-item-author">作者：sec-ml</div>
				</div>
				<div class="community-item-name">Anything as Markdown</div>
				<div class="community-item-author">作者：sec-ml</div>
			</div>`;

		cleanupShellFill(modal);

		const cards = [...modal.querySelectorAll<HTMLElement>('.community-item.tappable')];
		expect(cards).toHaveLength(2);
		expect(cards[0].style.display).toBe('');
		expect(cards[1].style.display).toBe('none');
		expect(cards[1].dataset.lgpMktDup).toBe('1');
		expect(cards[1].dataset.lgpMktFilled).toBeUndefined();
	});
});
