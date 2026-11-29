// AFB-20261129-1151: DELETING A PROJECT. ORG OWNER ONLY, HIDDEN AT ONCE, RESTORABLE UNTIL THE PURGE CLAIMS IT, THEN ERASED.

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { TENANT_TABLES, item, projectDeletionLog } from '../../src/lib/server/db/schema';
import { withTenant } from '../../src/lib/server/db/tenant';
import { getItem, createItem } from '../../src/lib/server/ops/items';
import { hashToken } from '../../src/lib/server/ops/mockups';
import { findPublicNote } from '../../src/lib/server/web/notePublic';
import {
	createProject,
	deleteProject,
	getProject,
	listDeletedProjects,
	listProjects,
	restoreProject
} from '../../src/lib/server/ops/projects';
import { ORG_DELETE_GRACE_DAYS, sameProjectName } from '../../src/lib/shared/orgDeletion';
import { dueProjectPurges, purgeProject } from '../../src/lib/server/orgs/purge';
import { makePostgres, type TestDb } from '../support/db';
import { PLAN, makeWorld, type World } from '../support/ops';

// -- CONSTANTS -- //

const DAY = 24 * 60 * 60 * 1000;
const NOTE_TOKEN = 'n'.repeat(32);
const NOTE_ID = '00000000-0000-4000-8000-0000000000aa';

// -- FUNCTIONS -- //

describe('deleting a project', () => {
	let db: TestDb;
	let w: World;
	let keepKey: string;
	let doomedRef: string;
	let keepRef: string;
	let name: string;

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
		name = 'World project';
		keepKey = 'KEEPR';
		await createProject(w.ctx('owner'), { key: keepKey, name: 'Keeper' });
		doomedRef = (
			await createItem(w.ctx('owner'), { project: w.projectKey, title: 'Doomed', ...PLAN })
		).ref;
		keepRef = (await createItem(w.ctx('owner'), { project: keepKey, title: 'Kept', ...PLAN })).ref;
	}, 120_000);
	afterAll(async () => {
		await db?.stop();
	});

	it('compares the typed text with the name or the key, exactly', () => {
		expect(sameProjectName(' World project ', { key: 'WRL1', name })).toBe(true);
		expect(sameProjectName('WRL1', { key: 'WRL1', name })).toBe(true);
		expect(sameProjectName('world project', { key: 'WRL1', name })).toBe(false);
		expect(sameProjectName('', { key: 'WRL1', name })).toBe(false);
	});

	it('only an org owner may delete: a project owner override, an admin and a token are refused, and the name is checked', async () => {
		await db.admin.exec(
			`INSERT INTO project_member (org_id, project_id, user_id, role) VALUES ('${w.orgId}', '${w.projectId}', '${w.people.member}', 'owner')`
		);
		for (const who of ['admin', 'member', 'viewer', 'guest'] as const)
			await expect(
				deleteProject(w.ctx(who), { project: w.projectKey, typedName: name })
			).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(
			deleteProject(w.ctx('owner', { tokenId: 'tok', tokenCaps: ['manage', 'delete'] }), {
				project: w.projectKey,
				typedName: name
			})
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(
			deleteProject(w.ctx('owner'), { project: w.projectKey, typedName: 'wrong' })
		).rejects.toMatchObject({ code: 'INVALID' });
		// Nothing happened
		expect((await getProject(w.ctx('owner'), w.projectKey)).key).toBe(w.projectKey);
	});

	let first: Date;
	it('hides the project and its items at once, keeps its key, and a second delete changes nothing', async () => {
		const done = await deleteProject(w.ctx('owner'), { project: w.projectKey, typedName: name });
		first = done.deletedAt;
		expect(done.purgeAt.getTime() - first.getTime()).toBe(ORG_DELETE_GRACE_DAYS * DAY);

		const mine = await listProjects(w.ctx('owner'));
		expect(mine.map((p) => p.key)).toEqual([keepKey]);
		await expect(getProject(w.ctx('owner'), w.projectKey)).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		await expect(getItem(w.ctx('owner'), doomedRef)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(getItem(w.ctx('admin'), doomedRef)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		// The other project is untouched
		expect((await getItem(w.ctx('owner'), keepRef)).item.ref).toBe(keepRef);

		// The key stays reserved, and says why
		await expect(
			createProject(w.ctx('owner'), { key: w.projectKey, name: 'Squatter' })
		).rejects.toMatchObject({
			code: 'CONFLICT',
			message: expect.stringContaining('already exists')
		});

		// A public note link of the deleted project stops working too, although it is read with no org set
		await db.admin.exec(
			`INSERT INTO note (id, org_id, project_id, number, title, body, visibility, public_enabled, public_token_hash)
			 VALUES ('${NOTE_ID}', '${w.orgId}', '${w.projectId}', 1, 'Shared', 'Body', 'public', true, '${hashToken(NOTE_TOKEN)}')`
		);
		expect(await findPublicNote(db, NOTE_TOKEN)).toBeNull();

		// A second delete returns the first date and writes no second log row
		const again = await deleteProject(w.ctx('owner'), { project: w.projectKey, typedName: name });
		expect(again.deletedAt).toEqual(first);
		const log = await withTenant(db, { orgId: w.orgId }, (tx) =>
			tx.select().from(projectDeletionLog).where(eq(projectDeletionLog.projectId, w.projectId))
		);
		expect(log.map((r) => r.event)).toEqual(['deleted']);
		expect(log[0]).toMatchObject({ projectKey: w.projectKey, actorUserId: w.people.owner });
	});

	it('the row policy alone hides a deleted project, whatever the code asks, and every project scope table has it', async () => {
		// A raw read inside the tenant, with no verb and no filter of ours
		const rows = await withTenant(db, { orgId: w.orgId }, (tx) =>
			tx.select({ id: item.id }).from(item).where(eq(item.projectId, w.projectId))
		);
		expect(rows).toHaveLength(0);
		// The owner verbs switch the setting on and see it again
		const seen = await withTenant(db, { orgId: w.orgId }, async (tx) => {
			await tx.execute(sql`select set_config('app.include_deleted', 'on', true)`);
			return tx.select({ id: item.id }).from(item).where(eq(item.projectId, w.projectId));
		});
		expect(seen.length).toBeGreaterThan(0);
		// Every project scope table carries the restrictive policy
		const tables = TENANT_TABLES.filter((t) => t.scope === 'project').map((t) => t.name);
		expect(tables.length).toBeGreaterThan(10);
		const have = await db.admin.query<{ tablename: string }>(
			`select tablename from pg_policies where policyname = 'project_live'`
		);
		expect(have.map((r) => r.tablename).sort()).toEqual([...tables].sort());
	});

	it('only an owner lists and restores, and everything works again afterwards', async () => {
		await expect(listDeletedProjects(w.ctx('admin'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(restoreProject(w.ctx('admin'), w.projectKey)).rejects.toMatchObject({
			code: 'FORBIDDEN'
		});
		const listed = await listDeletedProjects(w.ctx('owner'));
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({ key: w.projectKey, name });
		expect(await restoreProject(w.ctx('owner'), w.projectKey)).toEqual({ restored: true });
		expect((await getItem(w.ctx('owner'), doomedRef)).item.ref).toBe(doomedRef);
		expect((await listProjects(w.ctx('owner'))).length).toBe(2);
		// Restoring a project that is not deleted changes nothing
		expect(await restoreProject(w.ctx('owner'), w.projectKey)).toEqual({ restored: false });
	});

	it('the sweep sees only deleted projects past the grace period, and a claimed project cannot be restored', async () => {
		await deleteProject(w.ctx('owner'), { project: w.projectKey, typedName: name });
		expect(await dueProjectPurges(db)).toEqual([]);
		const later = new Date(Date.now() + (ORG_DELETE_GRACE_DAYS + 1) * DAY);
		expect(await dueProjectPurges(db, later)).toEqual([{ orgId: w.orgId, projectId: w.projectId }]);
		// The purge claim happens first and a restore can no longer race it
		await db.admin.exec(`UPDATE project SET purge_started_at = now() WHERE id = '${w.projectId}'`);
		await expect(restoreProject(w.ctx('owner'), w.projectKey)).rejects.toMatchObject({
			code: 'INVALID',
			message: expect.stringContaining('being erased')
		});
		await db.admin.exec(`UPDATE project SET purge_started_at = null WHERE id = '${w.projectId}'`);
	});

	it('the purge waits for the date, then erases only this project', async () => {
		const storage = memoryStorage('secret');
		const deps = { handle: db, storage };
		expect(await purgeProject(deps, w.orgId, w.projectId)).toBe('not-due');
		const later = new Date(Date.now() + (ORG_DELETE_GRACE_DAYS + 1) * DAY);
		expect(await purgeProject(deps, w.orgId, w.projectId, later)).toBe('purged');
		// Erased: the row, its items and the way back
		const [row] = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from project where id = '${w.projectId}'`
		);
		expect(row.n).toBe(0);
		const [items] = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from item where project_id = '${w.projectId}'`
		);
		expect(items.n).toBe(0);
		await expect(restoreProject(w.ctx('owner'), w.projectKey)).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
		// The other project and its item stay
		expect((await getItem(w.ctx('owner'), keepRef)).item.ref).toBe(keepRef);
		// The log row outlives the project
		const log = await withTenant(db, { orgId: w.orgId }, (tx) =>
			tx.select().from(projectDeletionLog).where(eq(projectDeletionLog.projectId, w.projectId))
		);
		expect(log.map((r) => r.event).sort()).toEqual(['deleted', 'deleted', 'purged', 'restored']);
		// A second purge of a gone project is a success
		expect(await purgeProject(deps, w.orgId, w.projectId, later)).toBe('gone');
	});
});
