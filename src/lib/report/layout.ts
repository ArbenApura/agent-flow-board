// THE PAGE PLANNER OF A REPORT (AFB-20261201-0048)
// Decides which block, and which rows of a table, go on which page, from heights the page measured once. It is plain
// JavaScript kept as text on purpose: the layout function in template.css.ts splices this same text into the function the
// bridge runs in the printing page, and the unit tests run this same text through `new Function`, so the tested planner
// and the printed one are one piece of code. It may use nothing from outside itself.

// -- TYPES -- //

/** One measured block of the report, in CSS pixels. A table carries its header and the height of each row. */
export type PlanUnit =
	| { kind: 'band' | 'heading' | 'p' | 'block'; h: number }
	| { kind: 'table'; head: number; rows: number[]; tail: number };
/** One placement on a page: a whole block, or the rows `from` to `to` (exclusive) of a table. */
export type PlanItem = { unit: number; from?: number; to?: number };
export type PlanNote = {
	kind: 'blank' | 'heading-last' | 'row-too-tall' | 'too-tall';
	/** The page the note is about, counted from 1. */
	page: number;
	unit: number;
	row?: number;
	/** How much of the page is empty, in percent (blank pages only). */
	empty?: number;
};
export type PagePlan = {
	pages: PlanItem[][];
	/** The height each page uses, in CSS pixels. */
	used: number[];
	/** What a person should know: a page more than a third empty, a heading last on a page. */
	warnings: PlanNote[];
	/** What makes the PDF wrong: a row or a block taller than a page, which would be cut. The build refuses these. */
	errors: PlanNote[];
};
export type PlanPages = (units: PlanUnit[], usable: number) => PagePlan;

// -- CONSTANTS -- //

/** A page that is not the last may be at most this much empty before the build warns (the request asked for 35%). */
export const REPORT_BLANK_LIMIT = 0.35;

/**
 * The planner as source text: one function declaration, `planPages(units, usable)`. Rules:
 * - A table splits between rows, never inside one. Its header row is repeated on every page it continues on.
 * - A break keeps at least two rows on each side when the table has them, and never leaves one row alone on the next page.
 * - A heading keeps its next block with it, and when that block is an intro paragraph followed by a table, the header and
 *   first two rows of that table too, so a heading never ends a page.
 * - Every other block moves whole.
 */
export const REPORT_PLAN_SOURCE = `function planPages(units, usable) {
	const BLANK = ${REPORT_BLANK_LIMIT};
	const pages = [];
	const used = [];
	const warnings = [];
	const errors = [];
	let items = null;
	let fill = 0;
	const open = () => {
		if (items) used.push(fill);
		items = [];
		pages.push(items);
		fill = 0;
	};
	const minChunk = (u) => {
		if (!u) return 0;
		if (u.kind !== 'table') return u.h;
		const n = Math.min(2, u.rows.length);
		let s = u.head;
		for (let i = 0; i < n; i++) s += u.rows[i];
		return n === u.rows.length ? s + u.tail : s;
	};
	open();
	for (let i = 0; i < units.length; i++) {
		const u = units[i];
		if (u.kind === 'heading') {
			let need = u.h + minChunk(units[i + 1]);
			if (units[i + 1] && units[i + 1].kind === 'p' && units[i + 2] && units[i + 2].kind === 'table')
				need += minChunk(units[i + 2]);
			if (fill > 0 && fill + need > usable) open();
			items.push({ unit: i });
			fill += u.h;
			continue;
		}
		if (u.kind === 'table') {
			const n = u.rows.length;
			let r = 0;
			while (r < n) {
				const room = usable - fill;
				let take = 0;
				let h = u.head;
				while (r + take < n) {
					const last = r + take + 1 === n;
					const add = u.rows[r + take] + (last ? u.tail : 0);
					if (h + add > room) break;
					h += add;
					take++;
				}
				// Never one row alone on the next page: give it a partner from this page, or, when this page holds only two,
				// move all three on together (code critic, MEDIUM 3)
				if (take >= 3 && n - r - take === 1) {
					take--;
					h -= u.rows[r + take];
				} else if (take === 2 && n - r - take === 1 && fill > 0) {
					open();
					continue;
				}
				const least = Math.min(2, n - r);
				if (take < least && fill > 0) {
					open();
					continue;
				}
				if (take === 0) {
					// A row taller than a whole page: it is placed alone, so the page shows what it can, and the build refuses it
					errors.push({ kind: 'row-too-tall', page: pages.length, unit: i, row: r });
					take = 1;
					h = u.head + u.rows[r] + (r + 1 === n ? u.tail : 0);
				}
				items.push({ unit: i, from: r, to: r + take });
				fill += h;
				r += take;
				if (r < n) open();
			}
			continue;
		}
		if (fill > 0 && fill + u.h > usable) open();
		if (u.h > usable + 1) errors.push({ kind: 'too-tall', page: pages.length, unit: i });
		items.push({ unit: i });
		fill += u.h;
	}
	used.push(fill);
	for (let p = 0; p < pages.length; p++) {
		const last = pages[p][pages[p].length - 1];
		if (last && units[last.unit].kind === 'heading' && p < pages.length - 1)
			warnings.push({ kind: 'heading-last', page: p + 1, unit: last.unit });
		const empty = 1 - used[p] / usable;
		if (p < pages.length - 1 && empty > BLANK && pages[p + 1][0])
			warnings.push({ kind: 'blank', page: p + 1, unit: pages[p + 1][0].unit, empty: Math.round(empty * 100) });
	}
	return { pages, used, warnings, errors };
}`;

// -- FUNCTIONS -- //

/** The planner as a function, built from the same text the page runs; for the tests and for any caller on the server. */
export function planPages(units: PlanUnit[], usable: number): PagePlan {
	const plan = new Function(`${REPORT_PLAN_SOURCE}\nreturn planPages;`)() as PlanPages;
	return plan(units, usable);
}
