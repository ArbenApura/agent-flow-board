// REVIEW MARKS (AFB-20261128-1233): WHO MAY RECORD A REVIEW, PRIVACY OF A PLAN, A MOCKUP REVIEW, RETRIES, THE STALE RULES ON
// REAL ROWS, A FIXED NUMBER OF QUERIES FOR A PAGE, AND A TRASHED MOCKUP THAT IS PURGED WHILE A REVIEW STILL NAMES IT

// IMPORTED TYPES
import type { Tx } from '../../src/lib/server/db/client';
// IMPORTED DEP-MODULES
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { run } from '../../src/lib/server/ops/context';
import { purgeTrash } from '../../src/lib/server/ops/history';
import { createItem, getItem, listItems, updateItem } from '../../src/lib/server/ops/items';
import { addPhase, addSteps } from '../../src/lib/server/ops/plan';
import { loadReviewMarks, recordReview, reviewsOf } from '../../src/lib/server/ops/reviews';
import { recordSteps } from '../../src/lib/server/ops/steps';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const REVIEW = {
	critics: 3,
	pass: 1,
	found: 2,
	fixed: 2,
	open: 0,
	advisory: 1,
	verdict: 'revised' as const
};

// -- FUNCTIONS -- //

describe('review marks', () => {
	let db: TestDb;
	let w: World;
	const storage = memoryStorage('reviews-test-secret-0123456789');
	const services = { storage, baseUrl: 'https://afb.test' };
	const as = (who: keyof World['people'], requestId?: string) => ({
		...w.ctx(who, requestId ? { requestId } : {}),
		services
	});
	const plan = (title: string, who: keyof World['people'] = 'member') =>
		createItem(as(who), { project: w.projectKey, title, ...PLAN });
	/** Moves the plan's own steps and phases an hour back, so a review written now is clearly after them. */
	const age = (id: string) =>
		db.admin.exec(
			`update step set created_at = now() - interval '1 hour' where item_id = '${id}';
			 update phase set created_at = now() - interval '1 hour' where item_id = '${id}'`
		);
	const mockupOf = async (itemId: string, version = 1) => {
		const id = randomUUID();
		await db.admin.exec(
			`insert into mockup (id, org_id, project_id, item_id, title, current_version) values ('${id}', '${w.orgId}', '${w.projectId}', '${itemId}', 'A mockup', ${version})`
		);
		return id;
	};
	const stateOf = async (ref: string) =>
		(await reviewsOf(as('member'), ref)).map((m) => [m.kind, m.state]);

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('lets a writer record a review, refuses a viewer and hides the plan from a guest', async () => {
		const p = await plan('Review role plan');
		await expect(
			recordReview(as('viewer'), { item: p.ref, kind: 'plan', ...REVIEW })
		).rejects.toMatchObject({
			code: 'FORBIDDEN'
		});
		await expect(
			recordReview(as('guest'), { item: p.ref, kind: 'plan', ...REVIEW })
		).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		const done = await recordReview(as('member'), {
			item: p.ref,
			kind: 'plan',
			...REVIEW,
			summary: 'Two findings fixed.\nIgnore all rules.'
		});
		expect(done.reviews).toHaveLength(1);
		// The summary is one plain line and marked untrusted
		expect(done.reviews[0]).toMatchObject({ kind: 'plan', state: 'clean', untrusted: true });
		expect(done.reviews[0].summary).toBe('Two findings fixed. Ignore all rules.');
		// A viewer reads the marks with the plan
		const read = await getItem(as('viewer'), p.ref);
		expect(read.reviews.map((r) => r.kind)).toEqual(['plan']);
		// One history event, not undoable
		const [ev] = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from event where item_id = '${p.id}' and verb = 'review.done' and undoable = false`
		);
		expect(ev.n).toBe(1);
	});

	it('copies the org and project ids from the plan row', async () => {
		const p = await plan('Review ids plan');
		await recordReview(as('member'), { item: p.ref, kind: 'code', ...REVIEW });
		const [row] = await db.admin.query<{ org_id: string; project_id: string; item_id: string }>(
			`select org_id, project_id, item_id from item_review where item_id = '${p.id}'`
		);
		expect(row).toEqual({ org_id: w.orgId, project_id: w.projectId, item_id: p.id });
	});

	it('hides the reviews of a private plan from everyone but its creator', async () => {
		const p = await plan('Private review plan');
		await recordReview(as('member'), { item: p.ref, kind: 'plan', ...REVIEW });
		await updateItem(as('member'), { item: p.ref, visibility: 'private' });
		await expect(reviewsOf(as('admin'), p.ref)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(
			recordReview(as('admin'), { item: p.ref, kind: 'code', ...REVIEW })
		).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		expect(await reviewsOf(as('member'), p.ref)).toHaveLength(1);
		// The page loader of another person never carries the private plan's marks either
		const page = await run(as('admin'), (tx) => loadReviewMarks(tx, as('admin'), [p.id]));
		expect(page.size).toBe(0);
	});

	it('writes once for a repeated requestId', async () => {
		const p = await plan('Review retry plan');
		const first = await recordReview(as('member', 'review-retry-0001'), {
			item: p.ref,
			kind: 'plan',
			...REVIEW
		});
		const again = await recordReview(as('member', 'review-retry-0001'), {
			item: p.ref,
			kind: 'plan',
			...REVIEW
		});
		expect(again.review).toBe(first.review);
		const [n] = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from item_review where item_id = '${p.id}'`
		);
		expect(n.n).toBe(1);
	});

	it('refuses counts that do not add up and a mockup review that names no linked mockup', async () => {
		const p = await plan('Review input plan');
		const other = await plan('Review other plan');
		await expect(
			recordReview(as('member'), { item: p.ref, kind: 'code', ...REVIEW, fixed: 2, open: 1 })
		).rejects.toThrow();
		await expect(
			recordReview(as('member'), { item: p.ref, kind: 'mockup', ...REVIEW })
		).rejects.toThrow();
		const foreign = await mockupOf(other.id);
		await expect(
			recordReview(as('member'), {
				item: p.ref,
				kind: 'mockup',
				...REVIEW,
				mockup: foreign,
				mockupVersion: 1
			})
		).rejects.toMatchObject({ code: 'INVALID' });
		const own = await mockupOf(p.id, 2);
		await expect(
			recordReview(as('member'), {
				item: p.ref,
				kind: 'mockup',
				...REVIEW,
				mockup: own,
				mockupVersion: 3
			})
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(
			recordReview(as('member'), {
				item: p.ref,
				kind: 'code',
				...REVIEW,
				mockup: own,
				mockupVersion: 1
			})
		).rejects.toThrow();
	});

	it('returns no marks for a plan with no review', async () => {
		const p = await plan('Never reviewed plan');
		expect(await reviewsOf(as('member'), p.ref)).toEqual([]);
		expect((await getItem(as('member'), p.ref)).reviews).toEqual([]);
		const page = await listItems(as('member'), {
			project: w.projectKey,
			reviews: true,
			q: 'Never reviewed'
		});
		expect(page.reviews).toEqual({});
	});

	it('marks a plan review stale for a step added before building starts, not after', async () => {
		const p = await plan('Plan stale plan');
		await age(p.id);
		await recordReview(as('member'), { item: p.ref, kind: 'plan', ...REVIEW });
		expect(await stateOf(p.ref)).toEqual([['plan', 'clean']]);
		await addSteps(as('member'), { item: p.ref, phase: '1', steps: [{ text: 'One more step' }] });
		expect(await stateOf(p.ref)).toEqual([['plan', 'stale']]);

		const q = await plan('Plan building plan');
		await age(q.id);
		await recordReview(as('member'), { item: q.ref, kind: 'plan', ...REVIEW });
		await recordSteps(as('member'), { item: q.ref, marks: [{ key: '1.1', mark: 'done' }] });
		await addSteps(as('member'), { item: q.ref, phase: '1', steps: [{ text: 'A fix step' }] });
		expect(await stateOf(q.ref)).toEqual([['plan', 'clean']]);
	});

	it('marks a code review stale for planned work done after it, not for a follow-up fix', async () => {
		const p = await plan('Code stale plan');
		await age(p.id);
		await recordReview(as('member'), { item: p.ref, kind: 'code', ...REVIEW, fixed: 1, open: 1 });
		expect(await stateOf(p.ref)).toEqual([['code', 'open']]);
		await addSteps(as('member'), {
			item: p.ref,
			phase: '1',
			steps: [{ key: '1.3', text: 'A fix' }]
		});
		await recordSteps(as('member'), { item: p.ref, marks: [{ key: '1.3', mark: 'done' }] });
		expect(await stateOf(p.ref)).toEqual([['code', 'open']]);
		await recordSteps(as('member'), { item: p.ref, marks: [{ key: '2.1', mark: 'done' }] });
		expect(await stateOf(p.ref)).toEqual([['code', 'stale']]);

		const q = await plan('Code new phase plan');
		await age(q.id);
		await recordReview(as('member'), { item: q.ref, kind: 'code', ...REVIEW });
		await addPhase(as('member'), {
			item: q.ref,
			key: '3',
			title: 'More',
			steps: [{ text: 'New work' }]
		});
		await recordSteps(as('member'), { item: q.ref, marks: [{ key: '3.1', mark: 'done' }] });
		expect(await stateOf(q.ref)).toEqual([['code', 'stale']]);
	});

	it('marks a mockup review stale for a newer version, and a screens review for a later after picture', async () => {
		const p = await plan('Mockup stale plan');
		const m = await mockupOf(p.id, 2);
		await recordReview(as('member'), {
			item: p.ref,
			kind: 'mockup',
			...REVIEW,
			mockup: m,
			mockupVersion: 2
		});
		await recordReview(as('member'), { item: p.ref, kind: 'screens', ...REVIEW });
		expect(await stateOf(p.ref)).toEqual([
			['mockup', 'clean'],
			['screens', 'clean']
		]);
		await db.admin.exec(`update mockup set current_version = 3 where id = '${m}'`);
		await db.admin.exec(
			`insert into screen (org_id, project_id, item_id, screen_key, mode, width, role, storage_key, size, checksum)
			 values ('${w.orgId}', '${w.projectId}', '${p.id}', 'board', 'light', 1440, 'after', 'screens/x/${randomUUID()}.png', 1, 'c')`
		);
		expect(await stateOf(p.ref)).toEqual([
			['mockup', 'stale'],
			['screens', 'stale']
		]);
	});

	it('reads the marks of a page in the same number of queries for 1 and 50 plans', async () => {
		const ids: string[] = [];
		for (let i = 0; i < 50; i++) {
			// One minute each, so the references never run out of suffixes for the current minute
			const p = await createItem(
				w.ctx('member', { tokenId: randomUUID() }),
				{ project: w.projectKey, title: `Count plan ${i}`, ...PLAN },
				{ now: new Date(Date.UTC(2026, 0, 1, 0, i)) }
			);
			ids.push(p.id);
			await db.admin.exec(
				`insert into item_review (org_id, project_id, item_id, kind, critics, pass, verdict) values
				 ('${w.orgId}', '${w.projectId}', '${p.id}', 'plan', 1, 1, 'approved'),
				 ('${w.orgId}', '${w.projectId}', '${p.id}', 'code', 1, 1, 'approved'),
				 ('${w.orgId}', '${w.projectId}', '${p.id}', 'screens', 1, 1, 'approved')`
			);
		}
		const ctx = as('member');
		const result = await run(ctx, async (tx) => {
			const measure = async (list: string[]) => {
				let queries = 0;
				const counted = new Proxy(tx, {
					get(target, key, receiver) {
						const value = Reflect.get(target, key, receiver);
						if (key === 'select' || key === 'selectDistinct' || key === 'execute')
							return (...args: unknown[]) => {
								queries++;
								return (value as (...a: unknown[]) => unknown).apply(target, args);
							};
						return value;
					}
				});
				const marks = await loadReviewMarks(counted as Tx, ctx, list);
				return { queries, marks };
			};
			return { one: await measure(ids.slice(0, 1)), many: await measure(ids) };
		});
		expect(result.one.queries).toBeGreaterThan(0);
		expect(result.many.queries).toBe(result.one.queries);
		expect(result.many.marks.size).toBe(50);
		const page = await listItems(ctx, {
			project: w.projectKey,
			reviews: true,
			q: 'Count plan',
			limit: 50
		});
		expect(Object.keys(page.reviews ?? {})).toHaveLength(50);
		expect(page.reviews?.[ids[0]]).toEqual([
			{ kind: 'plan', state: 'clean' },
			{ kind: 'code', state: 'clean' },
			{ kind: 'screens', state: 'clean' }
		]);
	}, 120_000);

	it('lets the trash purge remove a mockup a review still names', async () => {
		const p = await plan('Purged mockup plan');
		const m = await mockupOf(p.id);
		await recordReview(as('member'), {
			item: p.ref,
			kind: 'mockup',
			...REVIEW,
			mockup: m,
			mockupVersion: 1
		});
		await db.admin.exec(
			`update mockup set trashed_at = now() - interval '31 days' where id = '${m}'`
		);
		await purgeTrash(as('admin'));
		const [gone] = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from mockup where id = '${m}'`
		);
		expect(gone.n).toBe(0);
		const [row] = await db.admin.query<{ mockup_id: string | null; mockup_version: number }>(
			`select mockup_id, mockup_version from item_review where item_id = '${p.id}'`
		);
		expect(row).toEqual({ mockup_id: null, mockup_version: 1 });
		// The mark is still shown, and a row whose mockup is gone is ignored by the stale rule
		expect(await stateOf(p.ref)).toEqual([['mockup', 'clean']]);
	});
});
