// THE STORAGE FOLDERS OF REMOVED FEATURES STAY CLOSED TO THE GENERAL FILE ROUTE (AFB-20261210-1213)

// IMPORTED DEP-MODULES
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { RETIRED_KEY_PREFIXES } from '../../src/lib/server/adapters/retiredKeys';

// -- FUNCTIONS -- //

describe('retired storage folders', () => {
	it('lists the testproofs, reports and project-assets folders', () => {
		expect([...RETIRED_KEY_PREFIXES].sort()).toEqual(['project-assets', 'reports', 'testproofs']);
	});

	it('are refused by the general file route', () => {
		const route = readFileSync('src/routes/api/v1/files/[...key]/+server.ts', 'utf8');
		expect(route).toContain('RETIRED_KEY_PREFIXES.includes(prefix)');
		expect(route).toMatch(/error\(404, 'Not found'\)/);
	});
});
