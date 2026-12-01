// THE PAGE PLANNER OF A REPORT (AFB-20261201-0048): WHERE TABLES BREAK, WHAT STAYS TOGETHER, AND WHAT IS WARNED
// These run the same source text the printing page runs, through new Function, over made-up heights.

// IMPORTED TYPES
import type { PlanUnit } from './layout';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { REPORT_PLAN_SOURCE, planPages } from './layout';
import { REPORT_LAYOUT_SOURCE } from './template.css';

// -- CONSTANTS -- //

/** A page of 1,000 pixels keeps the sums easy to read. */
const PAGE = 1000;
const heading = (h = 40): PlanUnit => ({ kind: 'heading', h });
const p = (h = 60): PlanUnit => ({ kind: 'p', h });
const block = (h: number): PlanUnit => ({ kind: 'block', h });
const table = (rows: number, rowH = 80, head = 40, tail = 15): PlanUnit => ({
	kind: 'table',
	head,
	rows: Array(rows).fill(rowH),
	tail
});

// -- FUNCTIONS -- //

describe('the page planner of a report', () => {
	it('is the same text the page runs, and needs nothing from outside', () => {
		expect(REPORT_LAYOUT_SOURCE).toContain(REPORT_PLAN_SOURCE.split('\n')[0]);
		expect(REPORT_PLAN_SOURCE).not.toMatch(/\bimport\b|\brequire\b/);
	});

	it('splits a long table between rows, with every row once and in order', () => {
		const plan = planPages([heading(), table(20)], PAGE);
		const parts = plan.pages.flat().filter((i) => i.from !== undefined);
		expect(parts.length).toBeGreaterThan(1);
		expect(parts[0].from).toBe(0);
		for (let i = 1; i < parts.length; i++) expect(parts[i].from).toBe(parts[i - 1].to);
		expect(parts[parts.length - 1].to).toBe(20);
		expect(plan.errors).toEqual([]);
		// Each continued part pays for its header again: no page is over full
		for (const used of plan.used) expect(used).toBeLessThanOrEqual(PAGE);
	});

	it('never leaves one row alone on the next page, and keeps two rows with a header at a break', () => {
		// 40 + 11 rows of 80 = 920 fits; 12 rows would leave a page of 40 + 960, so one row would go on alone
		const plan = planPages([table(12)], PAGE);
		const parts = plan.pages.flat();
		expect(parts.map((x) => (x.to ?? 0) - (x.from ?? 0))).toEqual([10, 2]);
	});

	it('moves a three-row table on whole rather than leave its last row alone (code critic, MEDIUM 3)', () => {
		const plan = planPages([block(500), table(3, 200, 40, 15)], PAGE);
		// Two rows fit after the block, the third would not: all three go on together
		expect(plan.pages[1]).toEqual([{ unit: 1, from: 0, to: 3 }]);
	});

	it('keeps a heading with its intro paragraph and the header and two rows of the table after it', () => {
		// The first page has 800 used; heading 40 + intro 60 + header 40 + two rows 160 = 300 does not fit
		const plan = planPages([block(800), heading(), p(), table(6)], PAGE);
		expect(plan.pages[0].map((i) => i.unit)).toEqual([0]);
		expect(plan.pages[1].map((i) => i.unit)).toEqual([1, 2, 3]);
		// Page one is only 20% empty, so there is no warning
		expect(plan.warnings).toEqual([]);
	});

	it('fills the space before a table with its first rows instead of moving it whole', () => {
		// 500 used leaves room for the header and five rows; the old layout moved the whole table on
		const plan = planPages([block(500), table(10)], PAGE);
		expect(plan.pages[0]).toEqual([{ unit: 0 }, { unit: 1, from: 0, to: 5 }]);
		expect(plan.warnings).toEqual([]);
	});

	it('moves no table when one more line is added before it, unless it must', () => {
		const before = planPages([p(100), table(30)], PAGE);
		const after = planPages([p(120), table(30)], PAGE);
		expect(after.pages[0][1]).toMatchObject({ unit: 1, from: 0 });
		expect(after.pages.length - before.pages.length).toBeLessThanOrEqual(1);
	});

	it('warns about a page more than a third empty and names the block that did not fit', () => {
		const plan = planPages([block(300), block(800)], PAGE);
		expect(plan.warnings).toEqual([{ kind: 'blank', page: 1, unit: 1, empty: 70 }]);
	});

	it('answers an error for a row or a block taller than a page, so the build saves nothing', () => {
		const tall = planPages([{ kind: 'table', head: 40, rows: [80, 1200, 80], tail: 15 }], PAGE);
		expect(tall.errors).toEqual([{ kind: 'row-too-tall', page: 2, unit: 0, row: 1 }]);
		const big = planPages([block(1300)], PAGE);
		expect(big.errors).toEqual([{ kind: 'too-tall', page: 1, unit: 0 }]);
	});

	it('plans a long report quickly: 30 sections of a 60-row table', () => {
		const units: PlanUnit[] = [];
		for (let i = 0; i < 30; i++) units.push(heading(), p(), table(60, 30));
		const start = performance.now();
		const plan = planPages(units, PAGE);
		expect(performance.now() - start).toBeLessThan(500);
		const rows = plan.pages
			.flat()
			.filter((i) => i.from !== undefined)
			.reduce((n, i) => n + (i.to ?? 0) - (i.from ?? 0), 0);
		expect(rows).toBe(1800);
	});
});
