// FILES: RENAME, UPLOADER AND THE TAB COUNT (AFB-20261128-1227)

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { routes } from '../../src/lib/server/api/routes';
import {
	addAttachment,
	listAttachments,
	renameAttachment,
	setAttachmentVisibility
} from '../../src/lib/server/ops/attachments';
import { itemTalkCounts } from '../../src/lib/server/ops/board';
import { createItem } from '../../src/lib/server/ops/items';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- FUNCTIONS -- //

describe('file rename, uploader and count', () => {
	let db: TestDb;
	let w: World;
	const storage = memoryStorage('attachment-rename-test-secret-0123456789');
	const services = { storage, baseUrl: 'https://afb.test' };
	const as = (who: keyof World['people']) => ({ ...w.ctx(who), services });
	const bytes = new TextEncoder().encode('a small file');

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('renames a caption for a writer only and records the uploader', async () => {
		const p = await createItem(as('member'), { project: w.projectKey, title: 'Files', ...PLAN });
		const { attachment: a } = await addAttachment(
			as('member'),
			{ item: p.ref, filename: 'shot.png', caption: 'Shot', visibility: 'public' },
			bytes
		);
		expect(a.createdBy).toBe(w.people.member);
		await expect(
			renameAttachment(as('viewer'), { attachment: a.id, caption: 'Taken over' })
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(
			renameAttachment(as('member'), { attachment: a.id, caption: '   ' })
		).rejects.toThrow();
		const r = await renameAttachment(as('member'), {
			attachment: a.id,
			caption: '  Login error  '
		});
		expect(r.changed).toBe(true);
		expect(r.attachment.caption).toBe('Login error');
		const [listed] = await listAttachments(as('viewer'), p.ref);
		expect(listed.caption).toBe('Login error');
		expect(listed.uploader).toBe('member');
	});

	it('takes one change per PATCH of a file, so one request key never replays a rename as a visibility change', () => {
		const route = routes.find(
			(r) => r.method === 'PATCH' && r.path === '/orgs/{org}/attachments/{id}'
		);
		const body = route?.body;
		expect(body).toBeDefined();
		expect(body?.safeParse({ caption: 'A', visibility: 'private' }).success).toBe(false);
		expect(body?.safeParse({}).success).toBe(false);
		expect(body?.safeParse({ caption: 'A' }).success).toBe(true);
		expect(body?.safeParse({ visibility: 'private' }).success).toBe(true);
	});

	it('counts for a viewer exactly the files the viewer can list', async () => {
		const p = await createItem(as('member'), { project: w.projectKey, title: 'Counts', ...PLAN });
		const add = (name: string) =>
			addAttachment(as('member'), { item: p.ref, filename: name, caption: name }, bytes);
		const { attachment: one } = await add('one.txt');
		await add('two.txt');
		await setAttachmentVisibility(as('member'), one.id, 'public');
		for (const who of ['member', 'viewer'] as const) {
			const listed = await listAttachments(as(who), p.ref);
			expect((await itemTalkCounts(as(who), p)).files).toBe(listed.length);
		}
		expect((await itemTalkCounts(as('viewer'), p)).files).toBe(1);
		expect((await itemTalkCounts(as('member'), p)).files).toBe(2);
	});
});
