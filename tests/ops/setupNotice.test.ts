// WHAT A START EVENT ANSWERS ABOUT AN OUTDATED SETUP (AFB-20261227-0929), THROUGH THE REAL HOOK HANDLER WITH REAL ROWS

// IMPORTED TYPES
import type { Ctx } from '../../src/lib/server/ops/context';
// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { handleHook } from '../../src/lib/server/ops/hooks';
import { FIRST_REPORTING_BRIDGE } from '../../src/lib/server/setup/check';
import { servedSetup } from '../../src/lib/server/setup/served';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, type World } from '../support/ops';

// -- STATES -- //

let db: TestDb;
let w: World;
let n = 0;

// -- FUNCTIONS -- //

/** One start event of a new conversation. The newest bridge is handed in, so npm is never asked. */
function start(over: Record<string, unknown> = {}, latest: string | null | (() => never) = null) {
	const ctx = w.ctx('member');
	const services: NonNullable<Ctx['services']> = {
		...ctx.services,
		latestBridge: typeof latest === 'function' ? latest : () => latest
	};
	return handleHook({ ...ctx, services }, {
		tool: 'claude-code',
		event: 'start',
		externalId: `conversation-setup-${String(++n).padStart(4, '0')}`,
		...over
	} as never);
}

describe('the setup lines of a start', () => {
	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	});
	afterAll(async () => {
		await db.close();
	});

	it('answers a line for an old block and nothing when all is current', async () => {
		const served = servedSetup(null);
		const old = await start({ setup: { bridge: '0.24.0', rules: '0.0.1', prefs: served.prefs } });
		expect(old.setup?.lines).toHaveLength(1);
		expect(old.setup?.lines[0].text).toContain(
			`rules block 0.0.1 is older than ${served.rules}. Fix: /flow-align`
		);
		expect(old.context).not.toContain('AFB setup check');
		const now = await start({
			setup: { bridge: '0.24.0', rules: served.rules, prefs: served.prefs }
		});
		expect(now.setup).toBeUndefined();
		expect(now.context).toContain('Your session id is');
	});

	it('stays out of a compaction and a resume, and of any other event', async () => {
		const setup = { rules: '0.0.1' };
		expect((await start({ setup, startSource: 'clear' })).setup).toBeDefined();
		for (const over of [{ startSource: 'compact' }, { startSource: 'resume' }, { event: 'prompt' }])
			expect((await start({ setup, ...over }, '0.25.0')).setup).toBeUndefined();
	});

	it('drops only the part of a report that cannot be read, and never refuses the event', async () => {
		const out = await start({
			setup: {
				bridge: 'x'.repeat(5000),
				skills: [
					{ name: '../etc', scope: 'user', version: '0.0.1' },
					7,
					{ name: 'flow', scope: 'user', version: '0.0.1' }
				],
				rules: '<b>0.0.1</b>',
				prefs: '0.0.1'
			}
		});
		expect(out.setup?.lines.map((l) => l.part)).toEqual(['skills', 'blocks']);
		expect(JSON.stringify(out.setup)).not.toContain('<b>');
	});

	it('takes an unreadable report for silence, never for an old bridge', async () => {
		const out = await start({ tool: 'codex', setup: 'nonsense' }, '9.0.0');
		expect(out.setup).toBeUndefined();
		expect(out.context).not.toContain('AFB setup check');
	});

	it('tells a bridge that sends no report once a day, and only when npm has a newer kind', async () => {
		expect((await start({}, null)).context).not.toContain('AFB setup check');
		expect((await start({}, '0.23.0')).context).not.toContain('AFB setup check');
		const first = await start({}, FIRST_REPORTING_BRIDGE);
		expect(first.context).toContain('AFB setup check');
		expect(first.context).toContain('Your session id is');
		expect((await start({}, FIRST_REPORTING_BRIDGE)).context).not.toContain('AFB setup check');
		// Another tool has its own bridge set up, so it is told on its own
		expect((await start({ tool: 'gemini' }, FIRST_REPORTING_BRIDGE)).context).toContain(
			'AFB setup check'
		);
	});

	it('never loses the brief when the check breaks', async () => {
		const out = await start({ setup: { rules: '0.0.1' } }, () => {
			throw new Error('broken');
		});
		expect(out.context).toContain('Your session id is');
		expect(out.setup).toBeUndefined();
	});
});
