// COMMENTS: EDIT, DELETE AND REACTIONS (AFB-20261128-1227). WHO MAY DO WHAT, WHAT A DELETED COMMENT LEAVES, AND THE TOGGLE

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { itemTalkCounts } from '../../src/lib/server/ops/board';
import {
	addComment,
	deleteComment,
	editComment,
	listComments,
	toggleReaction
} from '../../src/lib/server/ops/docs';
import { createItem } from '../../src/lib/server/ops/items';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- FUNCTIONS -- //

describe('comment edit, delete and reactions', () => {
	let db: TestDb;
	let w: World;
	const as = (who: keyof World['people'], requestId?: string) =>
		w.ctx(who, requestId ? { requestId } : {});
	const plan = (title: string) =>
		createItem(as('member'), { project: w.projectKey, title, ...PLAN });
	const say = async (who: keyof World['people'], ref: string, body: string) =>
		(await addComment(as(who), { item: ref, body })).comment;

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
		// A guest reaches a project only when it is shared with them
		await db.admin.exec(
			`insert into project_member (org_id, project_id, user_id, role) values ('${w.orgId}', '${w.projectId}', '${w.people.guest}', 'guest') on conflict do nothing`
		);
	}, 120_000);
	afterAll(() => db?.stop());

	it('lets only the author edit, marks the edit, and keeps a guest comment untrusted', async () => {
		const p = await plan('Edit rules');
		const c = await say('member', p.ref, 'First text');
		for (const who of ['owner', 'admin', 'viewer', 'guest'] as const)
			await expect(
				editComment(as(who), { comment: c.id, body: 'Taken over' })
			).rejects.toMatchObject({ code: 'FORBIDDEN' });
		const r = await editComment(as('member'), { comment: c.id, body: '  Second text  ' });
		expect(r.changed).toBe(true);
		expect(r.comment.body).toBe('Second text');
		expect(r.comment.editedAt).not.toBeNull();
		expect(r.comment.version).toBe(c.version + 1);
		// A stale version is refused
		await expect(
			editComment(as('member'), { comment: c.id, body: 'Third', expectVersion: c.version })
		).rejects.toMatchObject({ code: 'STALE_VERSION' });

		const g = await say('guest', p.ref, 'Guest words');
		expect(g.untrusted).toBe(true);
		const ge = await editComment(as('guest'), { comment: g.id, body: 'Guest words, edited' });
		expect(ge.comment.untrusted).toBe(true);
	});

	it('lets the author, an admin or an owner delete, and a deleted comment is gone everywhere', async () => {
		const p = await plan('Delete rules');
		const a = await say('member', p.ref, 'Delete me as the author');
		const b = await say('member', p.ref, 'Delete me as an admin');
		const o = await say('member', p.ref, 'Delete me as an owner');
		for (const who of ['viewer', 'guest'] as const)
			await expect(deleteComment(as(who), a.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await deleteComment(as('member'), a.id);
		await deleteComment(as('admin'), b.id);
		await deleteComment(as('owner'), o.id);
		expect(await listComments(as('member'), p.ref)).toEqual([]);
		expect((await itemTalkCounts(as('member'), p)).discussion).toBe(0);
		// A deleted comment cannot be edited, deleted again or reacted to
		await expect(editComment(as('member'), { comment: a.id, body: 'Back' })).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		await expect(deleteComment(as('member'), a.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(
			toggleReaction(as('member'), { comment: a.id, emoji: '👍' })
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('toggles a reaction on and off, one per person and emoji, with names', async () => {
		const p = await plan('Reactions');
		const c = await say('member', p.ref, 'React to me');
		const on = await toggleReaction(as('viewer'), { comment: c.id, emoji: '👍' });
		expect(on.on).toBe(true);
		await toggleReaction(as('admin'), { comment: c.id, emoji: '👍' });
		const [row] = await listComments(as('viewer'), p.ref);
		expect(row.reactions).toEqual([{ emoji: '👍', count: 2, mine: true, names: ['You', 'admin'] }]);
		const off = await toggleReaction(as('viewer'), { comment: c.id, emoji: '👍' });
		expect(off.on).toBe(false);
		expect(off.reactions).toEqual([{ emoji: '👍', count: 1, mine: false, names: ['admin'] }]);
		// A retry with the same request key does not toggle twice
		await toggleReaction(as('viewer', 'react-retry-0001'), { comment: c.id, emoji: '🎉' });
		await toggleReaction(as('viewer', 'react-retry-0001'), { comment: c.id, emoji: '🎉' });
		const [again] = await listComments(as('viewer'), p.ref);
		expect(again.reactions.find((r) => r.emoji === '🎉')?.count).toBe(1);
		// Only the fixed set is accepted, and the table refuses a second row for the same person and emoji
		await expect(
			toggleReaction(as('viewer'), { comment: c.id, emoji: '🚀' as never })
		).rejects.toThrow();
		await expect(
			db.admin.exec(
				`insert into comment_reaction (org_id, project_id, comment_id, user_id, emoji) values ('${w.orgId}', '${w.projectId}', '${c.id}', '${w.people.admin}', '👍')`
			)
		).rejects.toThrow();
	});

	it('hides comments of an item the caller cannot see', async () => {
		const p = await createItem(as('member'), {
			project: w.projectKey,
			title: 'Private plan',
			visibility: 'private',
			...PLAN
		});
		const c = await say('member', p.ref, 'Only for the creator');
		await expect(
			toggleReaction(as('viewer'), { comment: c.id, emoji: '👀' })
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(deleteComment(as('admin'), c.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});
});
