// THE REVIEW MCP TOOL THROUGH A REAL CLIENT (AFB-20261128-1233): RECORD A REVIEW, READ IT BACK WITH item_get, AND A READER IS REFUSED

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { createItem } from '../../src/lib/server/ops/items';
import { createToken } from '../../src/lib/server/ops/tokens';
import { makePostgres, type TestDb } from '../support/db';
import { call, connect } from '../support/mcp';
import { PLAN, makeWorld, type World } from '../support/ops';

// -- CONSTANTS -- //

const BASE = 'http://localhost:5180';
const ALL = ['read', 'comment', 'write', 'complete', 'delete', 'manage'] as const;

// -- FUNCTIONS -- //

describe('review tool', () => {
	let db: TestDb;
	let w: World;
	let member: Awaited<ReturnType<typeof connect>>;
	let reader: Awaited<ReturnType<typeof connect>>;
	let ref = '';
	let sessionId = '';

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
		const deps = {
			handle: db,
			storage: memoryStorage('mcp-review-secret-0123456789abcd'),
			baseUrl: BASE
		};
		const tokenFor = async (who: keyof World['people'], permissions: string[], name: string) =>
			(await createToken(w.ctx(who), { name, permissions: permissions as never })).token;
		member = await connect(deps, await tokenFor('member', ALL.slice(0, 5), 'member-agent'));
		reader = await connect(deps, await tokenFor('member', ['read'], 'reader-agent'));
		ref = (
			await createItem(w.ctx('member'), { project: w.projectKey, title: 'Review tools', ...PLAN })
		).ref;
		sessionId = (await call(member, 'session_start', { tool: 'claude-code' })).sessionId;
	}, 120_000);
	afterAll(async () => {
		await db.stop();
	});

	it('lists review_done with a short description', async () => {
		const tools = (await member.listTools()).tools;
		const t = tools.find((x) => x.name === 'review_done');
		expect(t).toBeDefined();
		expect((t?.description ?? '').length).toBeLessThanOrEqual(330);
	});

	it('records a review and item_get returns its mark with the summary marked untrusted', async () => {
		const before = await call(member, 'item_get', { sessionId, item: ref });
		expect(before.reviews).toEqual([]);
		const done = await call(member, 'review_done', {
			sessionId,
			item: ref,
			kind: 'code',
			critics: 2,
			pass: 1,
			found: 1,
			fixed: 1,
			advisory: 3,
			verdict: 'revised',
			summary: 'One HIGH fixed.'
		});
		expect(done.reviews).toEqual([
			expect.objectContaining({
				kind: 'code',
				state: 'clean',
				untrusted: true,
				summary: 'One HIGH fixed.'
			})
		]);
		const read = await call(member, 'item_get', { sessionId, item: ref });
		expect(read.reviews).toHaveLength(1);
		expect(read.reviews[0]).toMatchObject({ kind: 'code', critics: 2, untrusted: true });
	});

	it('refuses a read-only token', async () => {
		const readerSession = (await call(reader, 'session_start', { tool: 'claude-code' })).sessionId;
		const refused = await call(reader, 'review_done', {
			sessionId: readerSession,
			item: ref,
			kind: 'plan',
			critics: 1,
			pass: 1,
			verdict: 'approved'
		});
		expect(JSON.stringify(refused)).toMatch(/FORBIDDEN|not allow/i);
	});
});
