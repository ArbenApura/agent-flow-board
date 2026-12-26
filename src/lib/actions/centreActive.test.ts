// WHERE A SIDEWAYS ROW SCROLLS TO SO ITS ACTIVE ITEM SITS IN THE MIDDLE (AFB-20261226-0212)

// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { centredLeft } from './centreActive.js';

// -- TESTS -- //

describe('centredLeft', () => {
	it('puts an item past the right edge in the middle of the row', () => {
		// The item starts 400 px into a 300 px wide row and is 100 px wide: its middle (450) goes to the middle of the row (150)
		expect(centredLeft({ left: 16, width: 300, scrollLeft: 0 }, { left: 416, width: 100 })).toBe(
			300
		);
	});

	it('gives the same place whatever the row was scrolled to', () => {
		expect(centredLeft({ left: 16, width: 300, scrollLeft: 250 }, { left: 166, width: 100 })).toBe(
			300
		);
	});

	it('never scrolls before the start for one of the first items', () => {
		expect(centredLeft({ left: 16, width: 300, scrollLeft: 0 }, { left: 20, width: 80 })).toBe(0);
	});
});
