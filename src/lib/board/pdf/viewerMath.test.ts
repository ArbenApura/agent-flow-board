// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	CANVAS_MAX_AREA,
	CANVAS_MAX_SIDE,
	MAX_ZOOM,
	MIN_ZOOM,
	PAGE_GAP,
	anchoredScroll,
	canvasScale,
	clampZoom,
	currentPage,
	findMatches,
	fitPage,
	fitWidth,
	layout,
	stepZoom,
	visibleRange
} from './viewerMath.js';

// -- CONSTANTS -- //

const A4 = { w: 794, h: 1123 };
const SIX = Array.from({ length: 6 }, () => A4);

describe('zoom', () => {
	it('clamps to the range and reads a broken number as 100 percent', () => {
		expect(clampZoom(10)).toBe(MAX_ZOOM);
		expect(clampZoom(0.01)).toBe(MIN_ZOOM);
		expect(clampZoom(Number.NaN)).toBe(1);
	});

	it('steps to the next preset from a fitted zoom', () => {
		expect(stepZoom(0.87, 1)).toBe(1);
		expect(stepZoom(0.87, -1)).toBe(0.75);
		expect(stepZoom(1, 1)).toBe(1.25);
		expect(stepZoom(4, 1)).toBe(MAX_ZOOM);
		expect(stepZoom(0.5, -1)).toBe(MIN_ZOOM);
	});

	it('fits the page width and the whole page', () => {
		expect(fitWidth(SIX, 794 + PAGE_GAP * 2)).toBeCloseTo(1);
		expect(fitWidth(SIX, 390)).toBeCloseTo((390 - PAGE_GAP * 2) / 794);
		const fp = fitPage(SIX, 1400, 900);
		expect(fp * A4.h).toBeLessThanOrEqual(900 - PAGE_GAP * 2 + 0.001);
		expect(fitWidth([], 800)).toBe(1);
	});
});

describe('layout', () => {
	it('stacks pages with the gap and centres them', () => {
		const l = layout(SIX, 0.5, 1000);
		expect(l.pages[0].top).toBe(PAGE_GAP);
		expect(l.pages[1].top).toBeCloseTo(PAGE_GAP * 2 + A4.h * 0.5);
		expect(l.pages[0].left).toBeCloseTo((1000 - 397) / 2);
		expect(l.height).toBeCloseTo(PAGE_GAP * 7 + A4.h * 0.5 * 6);
	});

	it('grows wider than the view when zoomed in, so it scrolls sideways inside the viewer', () => {
		const l = layout(SIX, 2, 800);
		expect(l.width).toBe(794 * 2 + PAGE_GAP * 2);
		expect(l.pages[0].left).toBe(PAGE_GAP);
	});

	it('keeps the point under the pointer in place through a zoom', () => {
		const from = layout(SIX, 1, 900);
		const to = layout(SIX, 2, 900);
		// The pointer 200 px down and 300 px across the view, the view scrolled to the third page
		const scroll = { left: 0, top: from.pages[2].top + 100 };
		const next = anchoredScroll(from, to, scroll, 300, 200);
		const before = {
			x: scroll.left + 300 - from.pages[2].left,
			y: scroll.top + 200 - from.pages[2].top
		};
		const after = { x: next.left + 300 - to.pages[2].left, y: next.top + 200 - to.pages[2].top };
		expect(after.x).toBeCloseTo(before.x * 2);
		expect(after.y).toBeCloseTo(before.y * 2);
	});

	it('names the page that fills most of the view and the pages to draw', () => {
		const l = layout(SIX, 1, 900);
		expect(currentPage(l, 0, 800)).toBe(0);
		expect(currentPage(l, l.pages[3].top - 100, 800)).toBe(3);
		expect(visibleRange(l, l.pages[3].top, 800)).toEqual([2, 4]);
		expect(visibleRange(l, 0, 800)).toEqual([0, 1]);
		expect(visibleRange(layout([], 1, 900), 0, 800)).toEqual([0, -1]);
	});
});

describe('canvasScale', () => {
	it('uses the device pixel ratio while the canvas is small', () => {
		expect(canvasScale(358, 506, 3)).toBe(3);
	});

	it('stays inside the side and area budget when zoomed far in', () => {
		const w = 794 * 4;
		const h = 1123 * 4;
		const s = canvasScale(w, h, 3);
		expect(w * s).toBeLessThanOrEqual(CANVAS_MAX_SIDE + 0.001);
		expect(h * s).toBeLessThanOrEqual(CANVAS_MAX_SIDE + 0.001);
		expect(w * s * h * s).toBeLessThanOrEqual(CANVAS_MAX_AREA + 1);
	});

	it('reads a broken ratio as 1', () => {
		expect(canvasScale(400, 500, Number.NaN)).toBe(1);
	});
});

describe('findMatches', () => {
	it('finds every match in reading order, ignoring case', () => {
		const pages = [['Report summary', 'The REPORT was built'], [], ['report report']];
		expect(findMatches(pages, 'report')).toEqual([
			{ page: 0, item: 0, start: 0, end: 6 },
			{ page: 0, item: 1, start: 4, end: 10 },
			{ page: 2, item: 0, start: 0, end: 6 },
			{ page: 2, item: 0, start: 7, end: 13 }
		]);
	});

	it('answers nothing for an empty query', () => {
		expect(findMatches([['abc']], '  ')).toEqual([]);
	});
});
