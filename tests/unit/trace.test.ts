// THE RULES OF A TRACE LINE (AFB-20261228-0205): WHAT EACH STATE NEEDS, WHAT HOLDS WORK, AND WHEN A DESIGN LINE IS MEASURED CLEAN

// IMPORTED TYPES
import type { MarkedLine, TraceMark, TraceResult } from '../../src/lib/shared/trace';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	TRACE_STATES,
	countTrace,
	holdsCompleted,
	holdsWork,
	isDay,
	markProblem,
	measuredClean,
	resultKey,
	stateAfterCompare
} from '../../src/lib/shared/trace';

// -- CONSTANTS -- //

const design: MarkedLine = { list: 'design', class: 'text', state: 'open' };
const agreed: MarkedLine = { list: 'requirement', class: 'agreed', state: 'open' };
const later: MarkedLine = { list: 'requirement', class: 'stage-later', state: 'open' };
const unchecked: MarkedLine = { list: 'design', class: 'unchecked', state: 'open' };
const unlisted: MarkedLine = { list: 'requirement', class: 'unlisted', state: 'open' };
const approval = { words: 'Yes, leave the map out', on: '2026-12-28' };
const full: Omit<TraceMark, 'state'> = {
	reason: 'technical',
	evidence: 'serve.ts:47 refuses code built from text',
	tried: 'An inline function and a worker',
	instead: 'A still picture',
	effect: 'The chart does not move'
};

// -- FUNCTIONS -- //

const result = (over: Partial<TraceResult> = {}): TraceResult => ({
	ok: true,
	diffs: [],
	designVersion: 2,
	host: 'localhost',
	pairs: null,
	at: '2026-12-28T00:00:00Z',
	...over
});

describe('what a mark needs', () => {
	it('never lets a design line be met by hand, but an unchecked one with evidence', () => {
		expect(markProblem(design, { state: 'met', evidence: 'built' }, true)).toContain('comparison');
		expect(markProblem(unchecked, { state: 'met' }, true)).toContain('evidence');
		expect(
			markProblem(unchecked, { state: 'met', evidence: 'capture chart.png' }, true)
		).toBeNull();
	});

	it('asks a requirement for evidence, and an unlisted file for its list', () => {
		expect(markProblem(agreed, { state: 'met' }, true)).toContain('evidence');
		expect(markProblem(agreed, { state: 'met', evidence: 'steps.ts:12' }, true)).toBeNull();
		expect(markProblem(unlisted, { state: 'met', evidence: 'read it' }, true)).toContain('List');
		expect(markProblem(unlisted, { state: 'excluded', note: 'not needed' }, false)).toContain(
			'List'
		);
		// A file nobody can read can still be asked about, so it never holds the last step for ever
		expect(markProblem(unlisted, { state: 'asked', ...full }, true)).toBeNull();
	});

	it('takes a difference only with every field, and accepts it only with the person’s words', () => {
		for (const field of ['reason', 'evidence', 'tried', 'instead', 'effect'] as const)
			expect(markProblem(agreed, { state: 'asked', ...full, [field]: null }, true)).not.toBeNull();
		expect(markProblem(agreed, { state: 'asked', ...full }, true)).toBeNull();
		expect(markProblem(agreed, { state: 'differs', ...full }, true)).toContain('own words');
		expect(
			markProblem(
				agreed,
				{ state: 'differs', ...full, approval: { ...approval, on: 'today' } },
				true
			)
		).toContain('own words');
		expect(markProblem(agreed, { state: 'differs', ...full, approval }, true)).toBeNull();
		expect(
			markProblem(agreed, { state: 'asked', ...full, reason: 'simpler' as never }, true)
		).not.toBeNull();
	});

	it('leaves out later and background lines with a note, others only with approval once work began', () => {
		expect(markProblem(later, { state: 'excluded' }, true)).toContain('why');
		expect(markProblem(later, { state: 'excluded', note: 'stage 2' }, true)).toBeNull();
		expect(markProblem(agreed, { state: 'excluded', note: 'sample' }, true)).toContain('own words');
		expect(markProblem(design, { state: 'excluded', note: 'sample' }, true)).toContain('own words');
		expect(markProblem(design, { state: 'excluded', note: 'preview only' }, false)).toBeNull();
		expect(
			markProblem(design, { state: 'excluded', note: 'preview only', approval }, true)
		).toBeNull();
	});

	it('names what allows or replaces a line, and never retires one by hand', () => {
		const measured: MarkedLine = { ...design, differs: true };
		expect(markProblem(measured, { state: 'allowed', evidence: '44px targets' }, true)).toContain(
			'allows'
		);
		const kind = {
			state: 'allowed',
			evidence: '44px targets',
			allowedKind: 'accessibility'
		} as const;
		expect(markProblem(design, kind, true)).toContain('Compare the page first');
		expect(markProblem(unchecked, kind, true)).toBeNull();
		expect(markProblem(measured, { ...kind, allowedKind: 'brand-tokens' }, true)).toContain(
			'look of a handed-over design binds'
		);
		expect(
			markProblem(
				measured,
				{ state: 'allowed', evidence: '44px targets', allowedKind: 'accessibility' },
				true
			)
		).toBeNull();
		expect(
			markProblem(agreed, { state: 'allowed', evidence: 'words', allowedKind: 'real-data' }, true)
		).toContain('design line');
		expect(markProblem(agreed, { state: 'superseded' }, true)).toContain('wins');
		expect(markProblem(agreed, { state: 'superseded', approval }, true)).toBeNull();
		expect(markProblem(agreed, { state: 'retired' }, true)).toContain('never by hand');
	});
});

describe('what holds the work', () => {
	it('holds a phase on open lines only, and COMPLETED on open and asked ones', () => {
		expect(TRACE_STATES.filter(holdsWork)).toEqual(['open']);
		expect(TRACE_STATES.filter(holdsCompleted)).toEqual(['open', 'asked']);
	});

	it('knows a real day', () => {
		expect(isDay('2026-02-30')).toBe(false);
		expect(isDay('2026-12-28')).toBe(true);
	});
});

describe('the comparison', () => {
	const both = {
		[resultKey(1440, 'default')]: result(),
		[resultKey(390, 'default')]: result()
	};

	it('is clean only at every width and state of the current design version', () => {
		expect(measuredClean(both, [1440, 390], ['default'], 2)).toBe(true);
		expect(measuredClean(both, [1440, 390], ['default', 'menu'], 2)).toBe(false);
		expect(measuredClean(both, [1440, 390], ['default'], 3)).toBe(false);
		expect(
			measuredClean({ [resultKey(1440, 'default')]: result() }, [1440, 390], ['default'], 2)
		).toBe(false);
		expect(measuredClean(both, [], ['default'], 2)).toBe(false);
	});

	it('takes a line only one width shows as clean there, and one no width showed as never measured', () => {
		const at = (w: number, absent: boolean) => ({
			[resultKey(w, 'default')]: { ...result(), ...(absent ? { absent } : {}) }
		});
		expect(
			measuredClean({ ...at(1440, true), ...at(390, false) }, [1440, 390], ['default'], 2)
		).toBe(true);
		expect(
			measuredClean({ ...at(1440, true), ...at(390, true) }, [1440, 390], ['default'], 2)
		).toBe(false);
	});

	it('opens a met line again and never touches a line settled another way', () => {
		expect(stateAfterCompare('open', true)).toBe('met');
		expect(stateAfterCompare('met', false)).toBe('open');
		for (const s of ['asked', 'differs', 'excluded', 'superseded', 'allowed', 'retired'] as const) {
			expect(stateAfterCompare(s, true)).toBe(s);
			expect(stateAfterCompare(s, false)).toBe(s);
		}
	});
});

it('counts without the retired lines and names the stated ones', () => {
	expect(
		countTrace([
			{ state: 'open', metHow: null, n: 3 },
			{ state: 'met', metHow: 'measured', n: 5 },
			{ state: 'met', metHow: 'stated', n: 2 },
			{ state: 'asked', metHow: null, n: 1 },
			{ state: 'retired', metHow: null, n: 9 }
		])
	).toEqual({ total: 11, open: 3, asked: 1, stated: 2, byState: { open: 3, met: 7, asked: 1 } });
});
