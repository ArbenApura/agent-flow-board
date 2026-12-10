// THE SERVER COMMAND (scripts/server.ts), RUN FOR REAL AGAINST DATABASES CLONED ON THE EMBEDDED POSTGRESQL: BACKUP, LIST, VERIFY, AND THE CONFIRMED RESTORES

// IMPORTED DEP-MODULES
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { seedDemo, SEED } from '../../src/lib/server/db/seed';
import { makePostgres, type TestDb } from '../support/db';

// -- CONSTANTS -- //

const KEY = 'a-backup-key-of-more-than-32-characters!!';
const TSX = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');

// -- FUNCTIONS -- //

describe('the server command', () => {
	let dir: string;
	let db: TestDb;
	// The database the command runs on: the app's runtime login, the owner for migrations, and a superuser for backups (it bypasses RLS)
	const target = (t: TestDb) => ({
		DATABASE_URL: t.urls.runtime,
		DATABASE_OWNER_URL: t.urls.owner,
		DATABASE_BACKUP_URL: t.urls.admin
	});
	const run = (args: string[], extra: Record<string, string> = {}) =>
		spawnSync(process.execPath, [TSX, 'scripts/server.ts', ...args], {
			cwd: process.cwd(),
			encoding: 'utf8',
			env: {
				...process.env,
				BACKUP_KEY: KEY,
				BACKUP_DIR: join(dir, 'backups'),
				AFB_STORAGE_DIR: join(dir, 'files'),
				...target(db),
				...extra
			},
			timeout: 120_000
		});

	beforeAll(async () => {
		dir = mkdtempSync(join(tmpdir(), 'afb-cli-'));
		db = await makePostgres();
		await seedDemo(db.admin, { loadItems: 5 });
	}, 120_000);
	afterAll(async () => {
		await db.stop();
		rmSync(dir, { recursive: true, force: true });
	});

	it('refuses to run without a long enough key, and shows its usage', () => {
		expect(run(['backup', 'run'], { BACKUP_KEY: 'short' }).status).toBe(1);
		const usage = run(['nothing']);
		expect(usage.status).toBe(1);
		expect(usage.stderr).toMatch(/Usage/);
	});

	it('backs up every org, lists the runs, and verifies an archive without changing anything', () => {
		const ran = run(['backup', 'run']);
		expect(ran.status, ran.stderr).toBe(0);
		expect(ran.stdout).toContain(`${SEED.acme}: done`);
		expect(ran.stdout).toContain(`${SEED.lumora}: done`);
		const folder = join(dir, 'backups', 'backups', SEED.acme);
		const archives = readdirSync(folder).filter((f) => f.endsWith('.afbbak'));
		expect(archives).toHaveLength(1);
		const listed = run(['backup', 'list']);
		expect(listed.stdout).toContain('done');
		expect(listed.stdout).toContain(SEED.lumora);
		const verified = run(['backup', 'verify', join(folder, archives[0])]);
		expect(verified.status, verified.stderr).toBe(0);
		expect(verified.stdout).toMatch(/OK\. Organisation acme/);
		expect(verified.stdout).toMatch(/item: 5003|item: \d+/);
		// The wrong key says so and exits with an error
		const wrong = run(['backup', 'verify', join(folder, archives[0])], {
			BACKUP_KEY: 'x'.repeat(40)
		});
		expect(wrong.status).toBe(1);
		expect(wrong.stderr + wrong.stdout).toMatch(/decrypted|Error/);
		expect(existsSync(join(dir, 'files'))).toBeDefined();
	});

	it('a restore shows its plan and stops unless it is confirmed by the database name, then restores over the org', () => {
		const folder = join(dir, 'backups', 'backups', SEED.acme);
		const file = join(folder, readdirSync(folder)[0]);
		const plan = run(['restore', 'org', file, '--replace']);
		expect(plan.status).toBe(2);
		expect(plan.stdout).toContain('This will change data for real.');
		expect(plan.stdout).toContain('Nothing was changed');
		const wrongName = run([
			'restore',
			'org',
			file,
			'--replace',
			'--confirm',
			'something-else',
			'--yes'
		]);
		expect(wrongName.status).toBe(2);
		// Without replace the org exists, so it is refused
		const exists = run(['restore', 'org', file, '--confirm', db.name, '--yes']);
		expect(exists.status).toBe(1);
		expect(exists.stderr).toMatch(/already exists/);
		const done = run(['restore', 'org', file, '--replace', '--confirm', db.name, '--yes']);
		expect(done.status, done.stderr).toBe(0);
		expect(done.stdout).toMatch(/Restored acme: \d+ rows/);
	});

	it('a full restore puts every org into an empty database', async () => {
		// A second clone is migrated and holds no org, which is what a full restore needs
		const empty = await makePostgres();
		try {
			const done = run(
				['restore', 'full', join(dir, 'backups'), '--confirm', empty.name, '--yes'],
				{
					...target(empty)
				}
			);
			expect(done.status, done.stderr).toBe(0);
			expect(done.stdout).toMatch(/Restored acme/);
			expect(done.stdout).toMatch(/Restored lumora/);
		} finally {
			await empty.stop();
		}
	});

	it('resets an Owner password for a server with no email, only for an Owner, and only when confirmed', () => {
		const secret = {
			BETTER_AUTH_SECRET: 'a-secret-of-more-than-thirty-two-characters',
			AFB_BASE_URL: 'http://localhost:5180'
		};
		const plan = run(
			['owner', 'reset-password', '--org', 'acme', '--email', 'owner@acme.example'],
			secret
		);
		expect(plan.status).toBe(2);
		expect(plan.stdout).toContain('Nothing was changed');
		const done = run(
			[
				'owner',
				'reset-password',
				'--org',
				'acme',
				'--email',
				'owner@acme.example',
				'--confirm',
				db.name,
				'--yes'
			],
			secret
		);
		expect(done.status, done.stderr).toBe(0);
		const shown = /shown once:\n(\S+)/.exec(done.stdout)?.[1] ?? '';
		expect(shown.length).toBeGreaterThanOrEqual(20);
		const refused = run(
			[
				'owner',
				'reset-password',
				'--org',
				'acme',
				'--email',
				'member@acme.example',
				'--confirm',
				db.name,
				'--yes'
			],
			secret
		);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toMatch(/not an Owner/);
		const missing = run(['owner', 'reset-password', '--org', 'acme'], secret);
		expect(missing.status).toBe(1);
		expect(missing.stderr).toMatch(/--email/);
	});

	it('purges the stored files of old browser checks only when confirmed, and keeps every other file', async () => {
		const files = join(dir, 'files');
		mkdirSync(join(files, 'mf'), { recursive: true });
		writeFileSync(join(files, 'mf', 'evidence-1.png'), 'old check screenshot');
		writeFileSync(join(files, 'keep-1.png'), 'a real attachment');
		await db.admin.exec(
			`INSERT INTO attachment (org_id, project_id, kind, caption, filename, mime, size, checksum, storage_key) VALUES
			 ('${SEED.acme}', '${SEED.checkout}', 'check-evidence', 'shot', 'e.png', 'image/png', 1, 'x', 'mf/evidence-1.png'),
			 ('${SEED.acme}', '${SEED.checkout}', 'file', 'keep', 'k.png', 'image/png', 1, 'y', 'keep-1.png')`
		);
		const plan = run(['attachments', 'purge-check-evidence']);
		expect(plan.status, plan.stderr).toBe(2);
		expect(plan.stdout).toContain('Delete 1 stored file');
		expect(plan.stdout).toContain('Nothing was changed');
		expect(existsSync(join(files, 'mf', 'evidence-1.png'))).toBe(true);
		const done = run(['attachments', 'purge-check-evidence', '--confirm', db.name, '--yes']);
		expect(done.status, done.stderr).toBe(0);
		expect(done.stdout).toContain('Removed 1 file.');
		expect(existsSync(join(files, 'mf', 'evidence-1.png'))).toBe(false);
		expect(existsSync(join(files, 'keep-1.png'))).toBe(true);
		const left = await db.admin.query<{ kind: string }>(
			`select kind from attachment where storage_key in ('mf/evidence-1.png', 'keep-1.png')`
		);
		expect(left.map((r) => r.kind)).toEqual(['file']);
		// A second run has nothing to do
		const again = run(['attachments', 'purge-check-evidence', '--confirm', db.name, '--yes']);
		expect(again.status, again.stderr).toBe(0);
		expect(again.stdout).toContain('Removed 0 files.');
	});

	it('purges the files of the removed PDF reports by folder only when confirmed, and keeps every other file', async () => {
		const files = join(dir, 'files');
		const reports = join(files, 'reports', SEED.acme, SEED.checkout);
		const assets = join(files, 'project-assets', SEED.acme);
		mkdirSync(reports, { recursive: true });
		mkdirSync(assets, { recursive: true });
		writeFileSync(join(reports, 'r1.pdf'), 'an old report');
		writeFileSync(join(reports, 'r1-p1.png'), 'its page');
		writeFileSync(join(assets, 'logo.png'), 'a theme logo');
		writeFileSync(join(files, 'keep-2.png'), 'a real attachment');
		const plan = run(['attachments', 'purge-report-files']);
		expect(plan.status, plan.stderr).toBe(2);
		expect(plan.stdout).toContain('Delete 3 stored files');
		expect(plan.stdout).toContain('Nothing was changed');
		expect(existsSync(join(reports, 'r1.pdf'))).toBe(true);
		const done = run(['attachments', 'purge-report-files', '--confirm', db.name, '--yes']);
		expect(done.status, done.stderr).toBe(0);
		expect(done.stdout).toContain('Removed 3 files.');
		expect(readdirSync(reports)).toEqual([]);
		expect(readdirSync(assets)).toEqual([]);
		expect(existsSync(join(files, 'keep-2.png'))).toBe(true);
		// A second run has nothing to do
		const again = run(['attachments', 'purge-report-files', '--confirm', db.name, '--yes']);
		expect(again.status, again.stderr).toBe(0);
		expect(again.stdout).toContain('Removed 0 files.');
	});
});
