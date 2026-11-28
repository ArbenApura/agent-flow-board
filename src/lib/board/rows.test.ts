// THE SLIM ITEM ROW KEEPS WHO MADE THE PLAN, SO THE BOARD CAN SHOW IT WITHOUT A SECOND LOOKUP

// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { slimItem, type ApiItem } from './rows';

// -- CONSTANTS -- //

const BASE: ApiItem = {
	id: 'i1',
	ref: 'AFB-20261115-0657',
	number: 1,
	title: 'A plan',
	status: 'PLANNED',
	percent: 0,
	doneSteps: 0,
	totalSteps: 3,
	visibility: 'public',
	stream: 'features',
	scope: 'core',
	lastActivityAt: '2026-11-15T10:00:00.000Z'
};

// -- FUNCTIONS -- //

describe('slimItem', () => {
	it('keeps the person who made the plan', () => {
		expect(slimItem({ ...BASE, createdBy: 'user-1' }).createdBy).toBe('user-1');
	});

	it('carries the reviews that ran, and none for a plan with no review (AFB-20261128-1233)', () => {
		const reviews = { i1: [{ kind: 'code' as const, state: 'open' as const }] };
		expect(slimItem(BASE, undefined, reviews).reviews).toEqual([{ kind: 'code', state: 'open' }]);
		expect(slimItem({ ...BASE, id: 'i2' }, undefined, reviews).reviews).toEqual([]);
		expect(slimItem(BASE).reviews).toEqual([]);
		// Every call in a map is an arrow, so the index never takes the place of the family or the reviews
		expect([BASE].map((i) => slimItem(i, undefined, reviews))[0].reviews).toHaveLength(1);
	});

	it('gives null for an imported plan with no creator', () => {
		expect(slimItem({ ...BASE, createdBy: null }).createdBy).toBeNull();
		expect(slimItem(BASE).createdBy).toBeNull();
	});
});
