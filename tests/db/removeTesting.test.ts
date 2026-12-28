// THE MIGRATION THAT REMOVES QA TESTING (AFB-20261203-0242): IT RUNS OVER A DATABASE THAT STILL HOLDS TEST DATA
// A database is built to migration 0068, filled with a row in every test table and a defect task, then migrated to the end as the
// NON-SUPERUSER owner, bound by forced row level security like production. Only a throwaway database on the embedded server is used.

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

const LAST_OLD = '0068_report_themes';
const TEST_TABLES = [
	'test_case',
	'test_case_version',
	'test_counter',
	'test_run',
	'test_result',
	'test_proof',
	'test_plan_case',
	'test_surface'
];
const ORG = '00000000-0000-4000-8000-000000000001';
const PROJ = '00000000-0000-4000-8000-000000000011';
const ITEM = '00000000-0000-4000-8000-000000000101';
const TASK = '00000000-0000-4000-8000-000000000201';
const CASE = '00000000-0000-4000-8000-000000000301';
const RUN = '00000000-0000-4000-8000-000000000401';
const RESULT = '00000000-0000-4000-8000-000000000501';

// -- FUNCTIONS -- //

describe('migration 0069_remove_testing', () => {
	const { port } = inject('afbPg');
	const name = `afb_rmtest_${randomBytes(5).toString('hex')}`;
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

	it('drops the test tables and the cut-off column, and keeps the sections and the history', async () => {
		// The evidence marker table of 0071 (AFB-20261210-1221-b) is named by the current security statements, so it is stood in
		// for while the old database is built, and removed again before the real run creates it. The same for the trace tables of
		// 0073 (AFB-20261228-0205)
		const laterTables = ['attachment_mark', 'trace_source', 'trace_line'];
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
			`INSERT INTO task (id, org_id, project_id, number, title) VALUES ('${TASK}', '${ORG}', '${PROJ}', 1, 'A defect')`
		);
		await admin.query(
			`INSERT INTO section (org_id, project_id, item_id, slug, title, body) VALUES ('${ORG}', '${PROJ}', '${ITEM}', 'test-cases', 'Test cases', 'TC-A-01')`
		);
		await admin.query(
			`INSERT INTO event (org_id, project_id, item_id, verb, target_type) VALUES ('${ORG}', '${PROJ}', '${ITEM}', 'test.result', 'test_result')`
		);
		const scope = `'${ORG}', '${PROJ}'`;
		await admin.query(
			`INSERT INTO test_case (id, org_id, project_id, key, area, kind, title) VALUES ('${CASE}', ${scope}, 'TC-A-01', 'app', 'ui', 'A case')`
		);
		await admin.query(
			`INSERT INTO test_case_version (org_id, project_id, case_id, number) VALUES (${scope}, '${CASE}', 1)`
		);
		await admin.query(`INSERT INTO test_counter (org_id, project_id, code) VALUES (${scope}, 'A')`);
		await admin.query(
			`INSERT INTO test_plan_case (org_id, project_id, plan_item_id, case_id, role) VALUES (${scope}, '${ITEM}', '${CASE}', 'new')`
		);
		await admin.query(
			`INSERT INTO test_run (id, org_id, project_id, run_no) VALUES ('${RUN}', ${scope}, 1)`
		);
		await admin.query(
			`INSERT INTO test_result (id, org_id, project_id, run_id, case_id, case_version, device, width, height, mode, status, task_id)
			 VALUES ('${RESULT}', ${scope}, '${RUN}', '${CASE}', 1, 'wide', 1440, 900, 'light', 'fail', '${TASK}')`
		);
		await admin.query(
			`INSERT INTO test_proof (org_id, project_id, result_id, storage_key, mime, size, checksum, width, height)
			 VALUES (${scope}, '${RESULT}', 'testproofs/a.png', 'image/png', 1, 'x', 1440, 900)`
		);
		await admin.query(
			`INSERT INTO test_surface (org_id, project_id, kind, key) VALUES (${scope}, 'route', '/a')`
		);
		// On the live database these are forced tenant tables with policies for the runtime role only; the current code no longer
		// lists them, so that state is set here as production has it
		for (const t of TEST_TABLES) {
			await admin.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
			await admin.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
			await admin.query(
				`CREATE POLICY tenant_isolation ON ${t} FOR ALL TO app_runtime USING (false)`
			);
		}

		expect(await run(MIGRATIONS_DIR)).toEqual([
			'0069_remove_testing',
			'0070_remove_reports',
			'0071_evidence_marks',
			'0072_remove_tasks',
			'0073_trace'
		]);

		const tables = await admin.query<{ table_name: string }>(
			`select table_name from information_schema.tables where table_schema = 'public'`
		);
		const have = new Set(tables.rows.map((r) => r.table_name));
		for (const t of TEST_TABLES) expect(have.has(t), t).toBe(false);
		const column = await admin.query(
			`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'project' and column_name = 'testing_since'`
		);
		expect(column.rows).toEqual([]);
		for (const t of ['section', 'event']) {
			const rows = await admin.query<{ n: number }>(`select count(*)::int as n from ${t}`);
			expect(rows.rows[0].n, t).toBe(1);
		}
		// The defect task went with the tasks of 0072 (the table is gone, its other rows are not counted here)
		const taskTable = await admin.query(
			`select 1 from information_schema.tables where table_schema = 'public' and table_name = 'task'`
		);
		expect(taskTable.rows).toEqual([]);
		// A second run finds nothing to do
		expect(await run(MIGRATIONS_DIR)).toEqual([]);
	}, 120_000);
});
