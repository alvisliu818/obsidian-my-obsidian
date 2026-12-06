// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AUTO_HIDE_CLASS,
	AUTO_HIDE_COLLAPSED_CLASS,
	AUTO_HIDE_HEIGHT_VAR,
	AutoHideChrome,
} from "../../shared/autoHideChrome";

function makeRect(left: number, top: number, right: number, bottom: number): DOMRect {
	return {
		left,
		top,
		right,
		bottom,
		width: right - left,
		height: bottom - top,
		x: left,
		y: top,
		toJSON: () => ({}),
	} as DOMRect;
}

function pointerMove(el: HTMLElement, x: number, y: number): void {
	el.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }));
}

describe("AutoHideChrome", () => {
	let host: HTMLElement;
	let target: HTMLElement;
	let input: HTMLInputElement;
	let chrome: AutoHideChrome;

	beforeEach(() => {
		vi.useFakeTimers();
		document.body.replaceChildren();

		host = document.createElement("div");
		target = document.createElement("div");
		input = document.createElement("input");
		target.appendChild(input);
		host.appendChild(target);
		document.body.appendChild(host);

		vi.spyOn(host, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 320, 600));
		vi.spyOn(target, "getBoundingClientRect").mockImplementation(() =>
			makeRect(0, 0, 320, target.classList.contains(AUTO_HIDE_COLLAPSED_CLASS) ? 0 : 60),
		);
		Object.defineProperty(target, "scrollHeight", {
			configurable: true,
			get: () => 60,
		});

		chrome = new AutoHideChrome({
			host,
			target,
			enabled: true,
			expandDelayMs: 600,
			collapseDelayMs: 280,
		});
	});

	afterEach(() => {
		chrome.destroy();
		vi.useRealTimers();
		document.body.replaceChildren();
	});

	it("starts collapsed and only expands after the hover delay", () => {
		expect(target.classList.contains(AUTO_HIDE_CLASS)).toBe(true);
		expect(target.classList.contains(AUTO_HIDE_COLLAPSED_CLASS)).toBe(true);
		expect(target.style.getPropertyValue(AUTO_HIDE_HEIGHT_VAR)).toBe("60px");

		pointerMove(host, 100, 5);
		vi.advanceTimersByTime(599);
		expect(chrome.isCollapsed()).toBe(true);

		vi.advanceTimersByTime(1);
		expect(chrome.isCollapsed()).toBe(false);
		expect(target.classList.contains(AUTO_HIDE_COLLAPSED_CLASS)).toBe(false);
		expect(target.hasAttribute("inert")).toBe(false);
	});

	it("keeps expanded while the pointer is inside the expanded target", () => {
		pointerMove(host, 100, 5);
		vi.advanceTimersByTime(600);

		pointerMove(host, 100, 30);
		vi.advanceTimersByTime(2000);
		expect(chrome.isCollapsed()).toBe(false);
	});

	it("collapses after the pointer leaves the target", () => {
		pointerMove(host, 100, 5);
		vi.advanceTimersByTime(600);

		pointerMove(host, 100, 120);
		vi.advanceTimersByTime(279);
		expect(chrome.isCollapsed()).toBe(false);

		vi.advanceTimersByTime(1);
		expect(chrome.isCollapsed()).toBe(true);
		expect(target.hasAttribute("inert")).toBe(true);
	});

	it("stays expanded while focus is inside, then collapses after blur", () => {
		input.focus();
		expect(chrome.isCollapsed()).toBe(false);

		pointerMove(host, 100, 120);
		vi.advanceTimersByTime(1000);
		expect(chrome.isCollapsed()).toBe(false);

		input.blur();
		vi.advanceTimersByTime(0);
		vi.advanceTimersByTime(280);
		expect(chrome.isCollapsed()).toBe(true);
	});

	it("expands immediately when disabled and restores accessibility attributes", () => {
		chrome.setEnabled(false);
		expect(chrome.isCollapsed()).toBe(false);
		expect(target.classList.contains(AUTO_HIDE_CLASS)).toBe(false);
		expect(target.hasAttribute("inert")).toBe(false);
		expect(target.hasAttribute("aria-hidden")).toBe(false);
	});
});
