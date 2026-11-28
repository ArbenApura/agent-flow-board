// THE TABS OF AN ITEM, READ FROM THE PAGE DATA FOR THE CARD AND FOR THE TOP BAR (AFB-20261112-2350)

// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	ITEM_ROUTE,
	ITEM_TABS,
	itemTabHref,
	itemTabsFrom,
	parseItemTab
} from '../../src/lib/board/item/itemTabs';

// -- CONSTANTS -- //

const params = (q = '') => new URLSearchParams(q);
const data = (over: Record<string, unknown> = {}) => ({
	detail: {
		item: { totalSteps: 12 },
		decisions: [{}, {}, {}],
		sections: [{}, {}]
	},
	mockups: { list: [{}] },
	...over
});

// -- FUNCTIONS -- //

describe('itemTabsFrom', () => {
	it('gives the tabs, their counts and the open tab for a loaded item', () => {
		const got = itemTabsFrom(ITEM_ROUTE, data(), params('tab=docs'));
		// The Children tab belongs to a master, the Testing tab to a plan with test cases or a tests waiver, and the Report tab
		// to a plan with a report: this item has none of them
		expect(got?.tabs).toEqual(
			ITEM_TABS.filter((t) => t !== 'children' && t !== 'testing' && t !== 'report')
		);
		expect(got?.counts).toEqual({
			plan: 12,
			children: 0,
			decisions: 3,
			docs: 2,
			mockups: 1,
			screens: 0,
			testing: 0,
			files: 0,
			discussion: 0
		});
		expect(got?.active).toBe('docs');
	});
	it('reads the Files and Discussion counts from the first paint, before their lists stream in', () => {
		const got = itemTabsFrom(ITEM_ROUTE, data({ talk: { files: 4, discussion: 3 } }), params());
		expect(got?.counts.files).toBe(4);
		expect(got?.counts.discussion).toBe(3);
	});
	it('has no Checks tab (browser checks were removed), and an old ?tab=checks link opens the plan', () => {
		const got = itemTabsFrom(ITEM_ROUTE, data(), params('tab=checks'));
		expect(got?.tabs).not.toContain('checks');
		expect(got?.tabs).toContain('plan');
		expect(got?.active).toBe('plan');
		expect(parseItemTab('checks')).toBe('plan');
	});
	it('is null on any route that is not an item, even when the page returns a detail too', () => {
		expect(itemTabsFrom('/[org]/[project]/mockups/[id]', data(), params())).toBeNull();
		expect(itemTabsFrom(null, data(), params())).toBeNull();
		expect(itemTabsFrom(undefined, data(), params())).toBeNull();
	});
	it('is null for an item that did not load', () => {
		for (const bad of [
			null,
			undefined,
			'x',
			[],
			{},
			{ detail: null },
			{ detail: 'x' },
			{ detail: {} },
			{ detail: { item: null } }
		])
			expect(itemTabsFrom(ITEM_ROUTE, bad, params()), JSON.stringify(bad)).toBeNull();
	});
	it('counts what is missing as zero', () => {
		const got = itemTabsFrom(ITEM_ROUTE, { detail: { item: {} }, mockups: null }, params());
		expect(got?.counts).toEqual({
			plan: 0,
			children: 0,
			decisions: 0,
			docs: 0,
			mockups: 0,
			screens: 0,
			testing: 0,
			files: 0,
			discussion: 0
		});
	});
	it('shows the Testing tab with its count on a plan with test cases (AFB-20261127-0438), and hides it otherwise', () => {
		const got = itemTabsFrom(
			ITEM_ROUTE,
			{ ...data(), testing: { shown: true, count: 2, view: null } },
			params('tab=testing')
		);
		expect(got?.tabs).toContain('testing');
		expect(got?.counts.testing).toBe(2);
		expect(got?.active).toBe('testing');
		const hidden = itemTabsFrom(
			ITEM_ROUTE,
			{ ...data(), testing: { shown: false, count: 0, view: null } },
			params('tab=testing')
		);
		expect(hidden?.tabs).not.toContain('testing');
		expect(hidden?.active).toBe('plan');
	});
	it('shows the Report tab after Testing on a plan with a report (AFB-20261128-1144), and opens the plan for a report that is gone', () => {
		const got = itemTabsFrom(
			ITEM_ROUTE,
			{ ...data(), testing: { shown: true, count: 1, view: null }, report: { shown: true } },
			params('tab=report')
		);
		expect(got?.tabs.indexOf('report')).toBe((got?.tabs.indexOf('testing') ?? 0) + 1);
		expect(got?.counts.report).toBeUndefined();
		expect(got?.active).toBe('report');
		const gone = itemTabsFrom(
			ITEM_ROUTE,
			{ ...data(), report: { shown: false } },
			params('tab=report')
		);
		expect(gone?.tabs).not.toContain('report');
		expect(gone?.active).toBe('plan');
		expect(itemTabsFrom(ITEM_ROUTE, data(), params('tab=report'))?.active).toBe('plan');
	});
});

describe('the tab in the address', () => {
	it('is the plan unless the address names one of the tabs', () => {
		expect(parseItemTab(null)).toBe('plan');
		expect(parseItemTab('')).toBe('plan');
		expect(parseItemTab('nope')).toBe('plan');
		expect(parseItemTab('__proto__')).toBe('plan');
		for (const t of ITEM_TABS) expect(parseItemTab(t)).toBe(t);
	});
	it('links the plan to the page and every other tab to a query on it', () => {
		expect(itemTabHref('/o/p/P-1', 'plan')).toBe('/o/p/P-1');
		expect(itemTabHref('/o/p/P-1', 'mockups')).toBe('/o/p/P-1?tab=mockups');
	});
});
