// THE REVIEW MARK RULES (AFB-20261128-1233): ONLY REVIEWS THAT RAN, AND THE STATE OF EACH

// IMPORTED TYPES
import type { ReviewFacts, ReviewRow } from './reviews';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { latestByKind, reviewChips, reviewMarks } from './reviews';

// -- CONSTANTS -- //

const T = (minute: number) => new Date(Date.UTC(2026, 10, 28, 12, minute));

const row = (over: Partial<ReviewRow> = {}): ReviewRow => ({
	id: 'r-1',
	kind: 'plan',
	critics: 3,
	pass: 1,
	found: 2,
	fixed: 2,
	open: 0,
	advisory: 4,
	verdict: 'revised',
	summary: 'Two findings fixed.',
	mockupId: null,
	mockupVersion: null,
	createdAt: T(10),
	...over
});

const facts = (over: Partial<ReviewFacts> = {}): ReviewFacts => ({
	phases: [{ createdAt: T(0) }],
	steps: [{ createdAt: T(0), doneAt: null, phaseCreatedAt: T(0) }],
	mockups: [],
	lastAfterScreenAt: null,
	...over
});

const stateOf = (rows: ReviewRow[], f: ReviewFacts) => reviewMarks(rows, f).map((m) => m.state);

// -- TESTS -- //

describe('reviewMarks', () => {
	it('returns nothing for a plan with no review', () => {
		expect(reviewMarks([], facts())).toEqual([]);
	});

	it('returns only the kinds that ran, in the order Plan, Code, Mockup, Screens', () => {
		const rows = [
			row({ id: 'a', kind: 'screens' }),
			row({ id: 'b', kind: 'plan' }),
			row({ id: 'c', kind: 'code' })
		];
		expect(reviewMarks(rows, facts()).map((m) => m.kind)).toEqual(['plan', 'code', 'screens']);
	});

	it('shows the latest row of a kind, by time then id', () => {
		const rows = [
			row({ id: 'a', open: 1, createdAt: T(10) }),
			row({ id: 'b', open: 0, createdAt: T(20) }),
			row({ id: 'c', open: 3, createdAt: T(5) })
		];
		expect(latestByKind(rows).get('plan')?.id).toBe('b');
		const tie = [row({ id: 'a', createdAt: T(10) }), row({ id: 'z', createdAt: T(10) })];
		expect(latestByKind(tie).get('plan')?.id).toBe('z');
	});

	it('is clean with nothing open, open with findings left for the person', () => {
		expect(stateOf([row()], facts())).toEqual(['clean']);
		expect(stateOf([row({ open: 1, fixed: 1 })], facts())).toEqual(['open']);
	});

	it('keeps the summary and the counts', () => {
		const [m] = reviewMarks([row()], facts());
		expect(m).toMatchObject({
			critics: 3,
			found: 2,
			fixed: 2,
			advisory: 4,
			summary: 'Two findings fixed.'
		});
		expect(reviewChips([m])).toEqual([{ kind: 'plan', state: 'clean' }]);
	});
});

describe('plan review stale rule', () => {
	it('goes stale for a step or a phase created after it while nothing is done', () => {
		const step = facts({
			steps: [{ createdAt: T(15), doneAt: null, phaseCreatedAt: T(0) }]
		});
		expect(stateOf([row()], step)).toEqual(['stale']);
		const phase = facts({ phases: [{ createdAt: T(0) }, { createdAt: T(15) }] });
		expect(stateOf([row()], phase)).toEqual(['stale']);
	});

	it('ignores steps added once building started (fixes the code review covers)', () => {
		const f = facts({
			steps: [
				{ createdAt: T(0), doneAt: T(20), phaseCreatedAt: T(0) },
				{ createdAt: T(30), doneAt: null, phaseCreatedAt: T(0) }
			]
		});
		expect(stateOf([row()], f)).toEqual(['clean']);
	});

	it('goes stale for a step created after it and before the first done step', () => {
		const f = facts({
			steps: [
				{ createdAt: T(15), doneAt: null, phaseCreatedAt: T(0) },
				{ createdAt: T(0), doneAt: T(20), phaseCreatedAt: T(0) }
			]
		});
		expect(stateOf([row()], f)).toEqual(['stale']);
	});

	it('wins over open', () => {
		const f = facts({ phases: [{ createdAt: T(15) }] });
		expect(stateOf([row({ open: 1, fixed: 0 })], f)).toEqual(['stale']);
	});
});

describe('code review stale rule', () => {
	const code = (over: Partial<ReviewRow> = {}) => row({ kind: 'code', ...over });

	it('goes stale for a planned step done after it', () => {
		const f = facts({ steps: [{ createdAt: T(0), doneAt: T(20), phaseCreatedAt: T(0) }] });
		expect(stateOf([code()], f)).toEqual(['stale']);
	});

	it('stays clean for steps done before it', () => {
		const f = facts({ steps: [{ createdAt: T(0), doneAt: T(5), phaseCreatedAt: T(0) }] });
		expect(stateOf([code()], f)).toEqual(['clean']);
	});

	it('does not count a follow-up fix step added into an existing phase', () => {
		const f = facts({ steps: [{ createdAt: T(15), doneAt: T(20), phaseCreatedAt: T(0) }] });
		expect(stateOf([code()], f)).toEqual(['clean']);
	});

	it('counts a step of a phase created after it', () => {
		const f = facts({ steps: [{ createdAt: T(15), doneAt: T(20), phaseCreatedAt: T(15) }] });
		expect(stateOf([code()], f)).toEqual(['stale']);
	});
});

describe('mockup review stale rule', () => {
	const mock = (over: Partial<ReviewRow> = {}) =>
		row({ kind: 'mockup', mockupId: 'm-1', mockupVersion: 3, ...over });

	it('is clean while every linked mockup is reviewed at its current version', () => {
		expect(stateOf([mock()], facts({ mockups: [{ id: 'm-1', currentVersion: 3 }] }))).toEqual([
			'clean'
		]);
	});

	it('goes stale for a newer version', () => {
		expect(stateOf([mock()], facts({ mockups: [{ id: 'm-1', currentVersion: 4 }] }))).toEqual([
			'stale'
		]);
	});

	it('goes stale for a linked mockup never reviewed while another was', () => {
		const f = facts({
			mockups: [
				{ id: 'm-1', currentVersion: 3 },
				{ id: 'm-2', currentVersion: 1 }
			]
		});
		expect(stateOf([mock()], f)).toEqual(['stale']);
	});

	it('takes every row of the kind, and ignores a row whose mockup is gone', () => {
		const rows = [
			mock({ id: 'a', mockupId: 'm-2', mockupVersion: 1, createdAt: T(5) }),
			mock({ id: 'b', createdAt: T(10) }),
			mock({ id: 'c', mockupId: null, mockupVersion: 9, createdAt: T(12) })
		];
		const f = facts({
			mockups: [
				{ id: 'm-1', currentVersion: 3 },
				{ id: 'm-2', currentVersion: 1 }
			]
		});
		expect(stateOf(rows, f)).toEqual(['clean']);
	});
});

describe('screens review stale rule', () => {
	const shots = row({ kind: 'screens' });

	it('goes stale for an after picture pushed after it', () => {
		expect(stateOf([shots], facts({ lastAfterScreenAt: T(20) }))).toEqual(['stale']);
	});

	it('stays clean for pictures pushed before it', () => {
		expect(stateOf([shots], facts({ lastAfterScreenAt: T(5) }))).toEqual(['clean']);
	});
});
