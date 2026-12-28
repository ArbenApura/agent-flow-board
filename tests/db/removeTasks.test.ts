// THE MIGRATION THAT REMOVES THE PROJECT TASKS (T-<n>): IT RUNS OVER A DATABASE THAT STILL HOLDS TASKS
// A database is built to migration 0071, filled with a task, a comment on it, a note link to it, a normal comment and a plan link,
// then migrated to the end as the NON-SUPERUSER owner, bound by forced row level security like production. Only a throwaway
// database on the embedded server is used.

// IMPORTED DEP-MODULES
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
// IMPORTED MODULES
import { MIGRATIONS_DIR, migrate } from '../../src/lib/server/db/migrate';

// -- CONSTANTS -- //

const LAST_OLD = '0071_evidence_marks';
const ORG = '00000000-0000-4000-8000-000000000001';
const PROJ = '00000000-0000-4000-8000-000000000011';
const ITEM = '00000000-0000-4000-8000-000000000101';
const TASK = '00000000-0000-4000-8000-000000000201';
const NOTE = '00000000-0000-4000-8000-000000000301';
const TASK_COMMENT = '00000000-0000-4000-8000-000000000401';
const PLAN_COMMENT = '00000000-0000-4000-8000-000000000402';

// -- FUNCTIONS -- //

describe('migration 0072_remove_tasks', () => {
	const { port } = inject('afbPg');
	const name = `afb_rmtask_${randomBytes(5).toString('hex')}`;
	const url = (user: string, password: string, database = name) =>
		`postgres://${user}:${password}@localhost:${port}/${database}`;
	let admin: pg.Pool;
	let owner: pg.Pool;
	let oldDir = '';

	const run = async (dir: string) => {
		const client = await owner.connect();
		try {
			return await migrate(
				{
					exec: async (s) => void (await client.query(s)),
					query: async <T extends Record<string, unknown>>(s: string, p?: unknown[]) =>
						(await client.query(s, p)).rows as T[]
				},
				dir
			);
		} finally {
			client.release();
		}
	};

	beforeAll(async () => {
		const root = new pg.Pool({ connectionString: url('postgres', 'pw', 'postgres'), max: 1 });
		await root.query(`CREATE DATABASE "${name}" OWNER afb_owner`);
		await root.end();
		admin = new pg.Pool({ connectionString: url('postgres', 'pw'), max: 2 });
		await admin.query(`ALTER SCHEMA public OWNER TO afb_owner`);
		owner = new pg.Pool({ connectionString: url('afb_owner', 'own'), max: 2 });
		// A copy of the migrations up to the last old one
		oldDir = mkdtempSync(join(tmpdir(), 'afb-mig-'));
		mkdirSync(join(oldDir, 'meta'));
		const journal = JSON.parse(
			readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')
		) as { entries: { tag: string }[] };
		const upto = journal.entries.findIndex((e) => e.tag === LAST_OLD);
		expect(upto).toBeGreaterThan(0);
		const kept = journal.entries.slice(0, upto + 1);
		for (const e of kept)
			copyFileSync(join(MIGRATIONS_DIR, `${e.tag}.sql`), join(oldDir, `${e.tag}.sql`));
		writeFileSync(
			join(oldDir, 'meta', '_journal.json'),
			JSON.stringify({ ...journal, entries: kept })
		);
	}, 60_000);

	afterAll(async () => {
		await owner.end();
		await admin.end();
		rmSync(oldDir, { recursive: true, force: true });
		const drop = new pg.Pool({ connectionString: url('postgres', 'pw', 'postgres'), max: 1 });
		try {
			await drop.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
		} catch {
			/* The server removes everything when the run ends */
		} finally {
			await drop.end();
		}
	});

	it('drops the task table and the task column of a comment, deletes the rows that point at a task, and keeps the rest', async () => {
		// The trace tables of 0073 (AFB-20261228-0205) are named by the current security statements, so they are stood in for while
		// the old database is built, and removed again before the real run creates them
		const laterTables = ['trace_source', 'trace_line'];
		for (const t of laterTables)
			await owner.query(
				`CREATE TABLE IF NOT EXISTS ${t} (id text PRIMARY KEY, org_id uuid, project_id uuid)`
			);
		await run(oldDir);
		for (const t of laterTables) await owner.query(`DROP TABLE ${t}`);
		await admin.query(`INSERT INTO org (id, name, slug) VALUES ('${ORG}', 'Org A', 'a')`);
		await admin.query(
			`INSERT INTO project (id, org_id, key, name) VALUES ('${PROJ}', '${ORG}', 'AAA', 'A one')`
		);
		await admin.query(
			`INSERT INTO item (id, org_id, project_id, number, ref, title) VALUES ('${ITEM}', '${ORG}', '${PROJ}', 1, 'AAA-1', 'A plan')`
		);
		await admin.query(
			`INSERT INTO task (id, org_id, project_id, number, title) VALUES ('${TASK}', '${ORG}', '${PROJ}', 1, 'A task')`
		);
		await admin.query(
			`INSERT INTO note (id, org_id, project_id, number, title) VALUES ('${NOTE}', '${ORG}', '${PROJ}', 1, 'A note')`
		);
		const scope = `'${ORG}', '${PROJ}'`;
		await admin.query(
			`INSERT INTO comment (id, org_id, project_id, task_id, body) VALUES ('${TASK_COMMENT}', ${scope}, '${TASK}', 'On the task')`
		);
		await admin.query(
			`INSERT INTO comment (id, org_id, project_id, item_id, body) VALUES ('${PLAN_COMMENT}', ${scope}, '${ITEM}', 'On the plan')`
		);
		await admin.query(
			`INSERT INTO note_link (org_id, project_id, note_id, target_kind, target_id, source)
			 VALUES (${scope}, '${NOTE}', 'task', '${TASK}', 'panel'), (${scope}, '${NOTE}', 'item', '${ITEM}', 'panel')`
		);

		expect(await run(MIGRATIONS_DIR)).toEqual(['0072_remove_tasks', '0073_trace']);

		const tables = await admin.query<{ table_name: string }>(
			`select table_name from information_schema.tables where table_schema = 'public'`
		);
		expect(tables.rows.some((r) => r.table_name === 'task')).toBe(false);
		const commentColumn = await admin.query(
			`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'comment' and column_name = 'task_id'`
		);
		expect(commentColumn.rows).toEqual([]);
		const counterColumn = await admin.query(
			`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'project_counter' and column_name = 'next_task'`
		);
		expect(counterColumn.rows).toEqual([]);
		// The comment on the task and the link to it are gone, the others stay
		const comments = await admin.query<{ id: string }>(`select id from comment`);
		expect(comments.rows.map((r) => r.id)).toEqual([PLAN_COMMENT]);
		const links = await admin.query<{ target_kind: string; target_id: string }>(
			`select target_kind, target_id from note_link`
		);
		expect(links.rows).toEqual([{ target_kind: 'item', target_id: ITEM }]);
		// The check constraint no longer lets a task link in
		await expect(
			admin.query(
				`INSERT INTO note_link (org_id, project_id, note_id, target_kind, target_id, source)
				 VALUES (${scope}, '${NOTE}', 'task', '${TASK}', 'text')`
			)
		).rejects.toThrow();
		for (const t of ['project', 'item', 'note']) {
			const rows = await admin.query<{ n: number }>(`select count(*)::int as n from ${t}`);
			expect(rows.rows[0].n, t).toBe(1);
		}
		// A second run finds nothing to do
		expect(await run(MIGRATIONS_DIR)).toEqual([]);
	}, 120_000);
});
