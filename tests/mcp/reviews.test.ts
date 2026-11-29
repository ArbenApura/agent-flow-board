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

	// -- THE FALLBACK THROUGH record (AFB-20261129-0228) -- //

	it('records a review through the review field of record, alone or with a log line', async () => {
		const p = (
			await createItem(w.ctx('member'), { project: w.projectKey, title: 'Record review', ...PLAN })
		).ref;
		const record = (await member.listTools()).tools.find((x) => x.name === 'record');
		expect((record?.description ?? '').length).toBeLessThanOrEqual(330);
		const alone = await call(member, 'record', {
			sessionId,
			item: p,
			requestId: 'record-review-alone-01',
			review: { kind: 'plan', critics: 2, pass: 1, found: 1, fixed: 1, verdict: 'revised' }
		});
		expect(alone.review.reviews).toEqual([
			expect.objectContaining({ kind: 'plan', state: 'clean' })
		]);
		// A retry of the same call writes nothing twice
		const again = await call(member, 'record', {
			sessionId,
			item: p,
			requestId: 'record-review-alone-01',
			review: { kind: 'plan', critics: 2, pass: 1, found: 1, fixed: 1, verdict: 'revised' }
		});
		expect(again.review.reviews).toHaveLength(1);
		const withLog = await call(member, 'record', {
			sessionId,
			item: p,
			log: '/flow-critic code, pass 1, 1 critic: approved',
			review: { kind: 'code', critics: 1, pass: 1, found: 1, fixed: 2, verdict: 'approved' }
		});
		expect(withLog.review.adjusted).toEqual([expect.stringContaining('raised to 2')]);
		expect(withLog.review.reviews.map((r: { kind: string }) => r.kind)).toEqual(['plan', 'code']);
		const rows = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from item_review r join item i on i.id = r.item_id where i.ref = '${p}'`
		);
		expect(rows[0].n).toBe(2);
	});

	it('says a logged review was not recorded, on work_stop and in board_validate, until it is', async () => {
		const p = (
			await createItem(w.ctx('member'), { project: w.projectKey, title: 'Logged only', ...PLAN })
		).ref;
		await call(member, 'work_start', { sessionId, item: p });
		await call(member, 'record', {
			sessionId,
			item: p,
			log: 'Plan review pass 1, 2 critics: 1 HIGH confirmed and fixed'
		});
		const stop = await call(member, 'work_stop', { sessionId });
		expect(stop.reviewNotice).toMatch(/logged but not recorded \(plan, /);
		const valid = await call(member, 'board_validate', { ids: [p] });
		expect(JSON.stringify(valid.warnings)).toMatch(/logged but not recorded \(plan, /);
		await call(member, 'record', {
			sessionId,
			item: p,
			review: { kind: 'plan', critics: 2, pass: 1, found: 1, fixed: 1, verdict: 'revised' }
		});
		const after = await call(member, 'board_validate', { ids: [p] });
		expect(JSON.stringify(after.warnings ?? [])).not.toMatch(/logged but not recorded/);
		await call(member, 'work_start', { sessionId, item: p });
		expect((await call(member, 'work_stop', { sessionId })).reviewNotice).toBeUndefined();
	});

	it('names on work_stop only the reviews this session logged', async () => {
		const p = (
			await createItem(w.ctx('member'), {
				project: w.projectKey,
				title: 'Other session log',
				...PLAN
			})
		).ref;
		const other = (await call(member, 'session_start', { tool: 'claude-code' })).sessionId;
		await call(member, 'record', {
			sessionId: other,
			item: p,
			log: 'Code review 2 critics, approved, 0 BLOCKER/HIGH'
		});
		await call(member, 'work_start', { sessionId, item: p });
		expect((await call(member, 'work_stop', { sessionId })).reviewNotice).toBeUndefined();
	});

	it('refuses the review field for a read-only token and writes nothing', async () => {
		const p = (
			await createItem(w.ctx('member'), { project: w.projectKey, title: 'Record refused', ...PLAN })
		).ref;
		const readerSession = (await call(reader, 'session_start', { tool: 'claude-code' })).sessionId;
		const refused = await call(reader, 'record', {
			sessionId: readerSession,
			item: p,
			log: 'A log line that must not stay',
			review: { kind: 'plan', critics: 1, pass: 1, verdict: 'approved' }
		});
		expect(JSON.stringify(refused)).toMatch(/FORBIDDEN|not allow/i);
		const [n] = await db.admin.query<{ rows: number; logs: number }>(
			`select (select count(*)::int from item_review r join item i on i.id = r.item_id where i.ref = '${p}') as rows,
			        (select count(*)::int from event e join item i on i.id = e.item_id where i.ref = '${p}' and e.verb = 'item.log') as logs`
		);
		expect(n).toEqual({ rows: 0, logs: 0 });
	});
});
