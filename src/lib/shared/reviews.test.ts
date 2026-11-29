// THE REVIEW MARK RULES (AFB-20261128-1233): ONLY REVIEWS THAT RAN, AND THE STATE OF EACH

// IMPORTED TYPES
import type { ReviewFacts, ReviewRow } from './reviews';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { latestByKind, reviewChips, reviewLogKind, reviewMarks } from './reviews';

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

// -- A REVIEW THAT WAS LOGGED (AFB-20261129-0228) -- //

describe('reviewLogKind', () => {
	it('reads the critic log lines agents really wrote', () => {
		// AFB-20261129-0041, AFB-20261129-0009, AFB-20261128-1233 and this plan
		expect(
			reviewLogKind(
				'Plan review pass 1, 2 critics: 6 HIGH confirmed (ask card vs build rules) and folded into P1.1; amendments section written.'
			)
		).toBe('plan');
		expect(
			reviewLogKind(
				'Code review 2 critics: renderer/bridge approved (no injection). Skill text: 2 HIGH confirmed and fixed.'
			)
		).toBe('code');
		expect(
			reviewLogKind(
				'Plan critic pass 1, 2 critics: 3 HIGH confirmed and fixed in the plan. No BLOCKER, so no pass 2.'
			)
		).toBe('plan');
		expect(
			reviewLogKind(
				'Gates: pdf.js 6 type errors fixed. Code critic (1, approved, 0 BLOCKER/HIGH): taken a stale-load guard.'
			)
		).toBe('code');
		expect(
			reviewLogKind(
				'/flow-critic code (second run, commit b3557c6): 4 critics, pass 1, 0 BLOCKER/HIGH, APPROVED. Advisory 9.'
			)
		).toBe('code');
		expect(reviewLogKind('/flow-critic plan, pass 1, 2 critics: 1 HIGH confirmed and fixed')).toBe(
			'plan'
		);
		expect(reviewLogKind('Screens critique, 4 critics, revised: two pictures retaken')).toBe(
			'screens'
		);
		expect(reviewLogKind('Mockup review pass 2: approved')).toBe('mockup');
	});

	it('answers unknown for a review with no kind named', () => {
		expect(reviewLogKind('/flow-critic, 3 critics, approved')).toBe('unknown');
	});

	it('leaves step logs alone, even on plans about reviews', () => {
		for (const line of [
			'1.2: record takes an optional review field (reviewFields shared with review_done); a review-only call skips recordSteps.',
			'Applied the critic finding on the purge test.',
			'The critic approved the rewrite of the stale rules.',
			'Second code review of commit b3557c6 is next.',
			'Add the MCP tool review_done and register it in the handler.',
			'Run /flow-critic plan before the build.',
			'Gates: prettier and eslint clean, yarn check 0 errors, full yarn test passed.',
			// A review still running, logged again when it ends (HAPR-20261128-0336-b, HAPR-20261128-1153)
			'Code review in progress (3 critics; 2 back). Fixed after it: the PDF hotel row.',
			'Code review of phases 1 to 4 started: 2 critics (landing and docs; web and mobile-platform).',
			// A review that did not run is not a review
			'Screens critique skipped: tweak of one approved screen, no new layout.',
			'Mockup review not run: user did not ask; mockup approved earlier.',
			'Code review pass 2 skipped (no BLOCKER).',
			// Quoted examples are not a review
			'1.3: the matcher reads "Plan review pass 1, 2 critics" and "Code critic (1, approved".',
			'',
			null
		])
			expect(reviewLogKind(line)).toBeNull();
	});
});
