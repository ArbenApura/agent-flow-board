// THE SERVER COMMAND. OPERATOR ONLY: BACKUPS, AND RESTORES THAT CHANGE DATA FOR REAL. NOTHING HERE IS REACHABLE FROM THE WEB APP.
//
//   yarn server backup run                       back up every org now
//   yarn server backup list                      the recorded backups
//   yarn server backup verify <file>             decrypt and check an archive, change nothing
//   yarn server restore org <file> [--replace] [--scratch-url <url>] --confirm <database> --yes
//   yarn server restore full <dir> --confirm <database> --yes
//   yarn server owner reset-password --org <slug> --email <address> [--password <new>] --confirm <database> --yes
//   yarn server attachments purge-check-evidence --confirm <database> --yes   (one time: files of removed browser checks)
//   yarn server attachments purge-report-files --confirm <database> --yes     (one time: files of removed PDF reports)
//
// A restore prints what it would do and stops unless --yes is given with --confirm naming the database it will change.
// Settings come from the environment, the same names the app uses: DATABASE_URL (and DATABASE_OWNER_URL), DATABASE_BACKUP_URL
// (a role that bypasses row level security, required on PostgreSQL), BACKUP_KEY, BACKUP_DIR, AFB_STORAGE_DIR.
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
	PROJECT_ASSET_KEY_PREFIX,
	REPORT_KEY_PREFIX
} from '../src/lib/server/adapters/retiredKeys';
import { diskStorage, s3Storage } from '../src/lib/server/adapters/storage';
import { pgAdmin, sameDatabase, type Admin } from '../src/lib/server/backup/admin';
import {
	inspectArchiveStream,
	restoreAllStream,
	restoreOrgStream
} from '../src/lib/server/backup/restore';
import { runBackup } from '../src/lib/server/backup/run';
import { createPostgres, type DbHandle } from '../src/lib/server/db/client';

const env = process.env;
const [group, command, ...rest] = process.argv.slice(2);
const WITH_VALUE = new Set(['--confirm', '--scratch-url', '--org', '--email', '--password']);
const flag = (name: string) => rest.includes(name);
const option = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
// The words that are not flags and not the value of a flag
const positional = rest.filter(
	(a, i) => !a.startsWith('--') && !(i > 0 && WITH_VALUE.has(rest[i - 1]))
);

const fail = (message: string): never => {
	console.error(message);
	process.exit(1);
};

const needsBackupKey = group === 'backup' || group === 'restore';
const key = env.BACKUP_KEY ?? '';
if (needsBackupKey && key.length < 32)
	fail('BACKUP_KEY is required and must be at least 32 characters.');

const databaseName = (url: string) => new URL(url).pathname.replace(/^\//, '') || 'postgres';
const secret = env.BETTER_AUTH_SECRET ?? 'server-command-no-signed-links-needed';
/** S3 compatible storage when its four settings are given (the same names the app reads), otherwise a folder on disk. */
function storageFor(prefix: string, dir: string) {
	const e = (name: string) => env[`${prefix}${name}`];
	const set = ['ENDPOINT', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map((n) => e(n));
	if (set.some(Boolean)) {
		if (!set.every(Boolean))
			fail(
				`${prefix}ENDPOINT, ${prefix}BUCKET, ${prefix}ACCESS_KEY_ID and ${prefix}SECRET_ACCESS_KEY must be given together.`
			);
		return s3Storage({
			endpoint: e('ENDPOINT')!,
			bucket: e('BUCKET')!,
			accessKeyId: e('ACCESS_KEY_ID')!,
			secretAccessKey: e('SECRET_ACCESS_KEY')!
		});
	}
	return diskStorage(resolve(dir), secret);
}
const files = storageFor('S3_', env.AFB_STORAGE_DIR ?? '.afb/files');
const backups = storageFor('BACKUP_S3_', env.BACKUP_DIR ?? '.afb/backups');

let handle = null as DbHandle | null;
let admin = null as (Admin & { close?: () => Promise<void> }) | null;
let target = '';
let targetName = '';

async function open() {
	const url = env.DATABASE_URL;
	const backupUrl = env.DATABASE_BACKUP_URL;
	if (!url) return fail('DATABASE_URL is required: the PostgreSQL database to run this on.');
	if (!backupUrl)
		return fail(
			'DATABASE_BACKUP_URL is required: a role that bypasses row level security, used only here.'
		);
	handle = await createPostgres({
		runtimeUrl: env.DATABASE_OWNER_URL ? url : undefined,
		ownerUrl: env.DATABASE_OWNER_URL ?? url
	});
	admin = pgAdmin(backupUrl);
	target = `the PostgreSQL database "${databaseName(backupUrl)}"`;
	targetName = databaseName(backupUrl);
}

/** Every archive under a folder, the newest of each org (the folder per org that backups write). */
function newestPerOrg(dir: string): string[] {
	const out: string[] = [];
	const root = resolve(dir);
	const orgs = existsDir(join(root, 'backups')) ? join(root, 'backups') : root;
	for (const org of readdirSync(orgs)) {
		const folder = join(orgs, org);
		if (!statSync(folder).isDirectory()) continue;
		const archives = readdirSync(folder)
			.filter((f) => f.endsWith('.afbbak'))
			.sort();
		if (archives.length) out.push(join(folder, archives[archives.length - 1]));
	}
	return out;
}
const existsDir = (p: string) => {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
};

function confirmed(plan: string[]) {
	console.log(['This will change data for real.', `Database: ${target}`, ...plan].join('\n'));
	if (!flag('--yes') || option('--confirm') !== targetName) {
		console.log(
			`\nNothing was changed. To go ahead, repeat the command with --confirm ${targetName} --yes`
		);
		process.exit(2);
	}
}

try {
	if (group === 'backup' && command === 'verify') {
		const file = positional[0] ?? fail('Give the archive file.');
		const { meta } = await inspectArchiveStream(createReadStream(file), key);
		console.log(
			`OK. Organisation ${meta.orgSlug} (${meta.orgId}), made ${meta.createdAt}, migration ${meta.migrations.at(-1)}, ${meta.files} files.`
		);
		for (const [name, t] of Object.entries(meta.tables)) console.log(`  ${name}: ${t.count}`);
		if (meta.missingFiles.length) console.log(`Missing files: ${meta.missingFiles.join(', ')}`);
	} else if (group === 'backup' && command === 'run') {
		await open();
		const results = await runBackup({
			handle: handle!,
			admin: admin!,
			storage: files,
			backups,
			key
		});
		for (const r of results)
			console.log(
				`${r.orgId}: ${r.state}${r.error ? ` (${r.error})` : ''}${r.location ? ` ${r.location}` : ''}`
			);
		if (results.some((r) => r.state === 'failed')) process.exitCode = 1;
	} else if (group === 'backup' && command === 'list') {
		await open();
		const rows = await admin!.query<Record<string, unknown>>(
			`select "org_id", "state", "size", "location", "created_at", "error" from "backup_run" order by "created_at" desc limit 100`
		);
		for (const r of rows)
			console.log(
				`${String(r.created_at)}  ${r.org_id}  ${r.state}  ${r.size ?? ''}  ${r.location ?? ''}  ${r.error ?? ''}`
			);
		if (!rows.length) console.log('No backups recorded.');
	} else if (group === 'restore' && command === 'org') {
		const file = positional[0] ?? fail('Give the archive file.');
		await open();
		const { meta } = await inspectArchiveStream(createReadStream(file), key);
		const scratchUrl = option('--scratch-url');
		// A scratch trial removes the org from the scratch database first, so it must never be the live one
		if (
			scratchUrl &&
			[env.DATABASE_BACKUP_URL, env.DATABASE_URL, env.DATABASE_OWNER_URL].some(
				(live) => live && sameDatabase(live, scratchUrl)
			)
		)
			fail(
				'The scratch database is the live database. Give a separate, migrated database for --scratch-url.'
			);
		confirmed([
			`Restore organisation ${meta.orgSlug} (${meta.orgId}) from ${file}, made ${meta.createdAt}.`,
			flag('--replace')
				? 'Its current rows are removed first and replaced by the backup.'
				: 'The organisation must not exist there yet.',
			scratchUrl
				? `It is first loaded into the scratch database "${databaseName(scratchUrl)}" and checked.`
				: 'No scratch check (add --scratch-url to check first).'
		]);
		const scratch = scratchUrl ? pgAdmin(scratchUrl) : undefined;
		const result = await restoreOrgStream(() => createReadStream(file), key, admin!, {
			scratch,
			storage: files,
			replace: flag('--replace')
		});
		console.log(
			`Restored ${result.orgSlug}: ${Object.values(result.tables).reduce((a, b) => a + b, 0)} rows, ${result.files} files.`
		);
		await scratch?.close();
	} else if (group === 'restore' && command === 'full') {
		const dir = positional[0] ?? fail('Give the folder of backups.');
		await open();
		const list = newestPerOrg(dir);
		if (!list.length) fail('No backups found there.');
		confirmed([
			`Restore ${list.length} organisation(s) into an EMPTY database:`,
			...list.map((f) => `  ${f}`)
		]);
		const results = await restoreAllStream(
			list.map((f) => () => createReadStream(f)),
			key,
			admin!,
			{ storage: files }
		);
		for (const r of results)
			console.log(
				`Restored ${r.orgSlug}: ${Object.values(r.tables).reduce((a, b) => a + b, 0)} rows, ${r.files} files.`
			);
	} else if (group === 'owner' && command === 'reset-password') {
		// For a server with no email: sets a new password for an Owner, ends their sessions and clears their lockout (L11)
		const slug = option('--org') ?? fail('Give the organisation: --org <slug>.');
		const email = option('--email') ?? fail('Give the Owner: --email <address>.');
		await open();
		confirmed([`Set a new password for the Owner ${email} of ${slug} and end their sessions.`]);
		const { createAuth } = await import('../src/lib/server/auth/auth');
		const { resetOwnerPassword } = await import('../src/lib/server/orgs/ownerReset');
		const auth = createAuth({
			handle: handle!,
			mailer: { kind: 'log', send: async () => undefined },
			config: {
				secret: env.BETTER_AUTH_SECRET ?? fail('BETTER_AUTH_SECRET is required.'),
				baseUrl: env.AFB_BASE_URL ?? 'http://localhost',
				checkBreachedPasswords: false,
				disableRateLimit: true
			}
		});
		const done = await resetOwnerPassword(handle!, auth, {
			orgSlug: slug,
			email,
			newPassword: option('--password')
		});
		console.log(`New password for ${email}, shown once:\n${done.password}`);
	} else if (group === 'attachments' && command === 'purge-check-evidence') {
		// One time, after the browser checks were removed: the screenshots and result files of old check runs. Files first, rows second,
		// so a stop in the middle leaves rows whose files are gone (a rerun finishes them) and never files nobody can find.
		await open();
		const rows = await admin!.query<{ id: string; storage_key: string }>(
			`select "id", "storage_key" from "attachment" where "kind" = 'check-evidence' order by "id"`
		);
		// The table of old UI shot runs is gone once the migration ran, and the query would not even plan without it
		const [hasShots] = await admin!.query<{ here: boolean }>(
			`select to_regclass('public.ui_shot_run') is not null as "here"`
		);
		const shotRows = hasShots?.here
			? await admin!.query<{ id: string; storage_key: string }>(
					`select "id", "storage_key" from "attachment"
					 where "id"::text in (select jsonb_array_elements_text("image_attachment_ids") from "ui_shot_run")`
				)
			: [];
		const all = [...new Map([...rows, ...shotRows].map((r) => [r.id, r])).values()];
		confirmed([
			`Delete ${all.length} stored file${all.length === 1 ? '' : 's'} of old browser check runs and their attachment rows.`,
			'Nothing else is touched. Run it again if it stops; it finishes what is left.'
		]);
		let removed = 0;
		for (const r of all) {
			await files.delete(r.storage_key);
			await admin!.query(`delete from "attachment" where "id" = $1`, [r.id]);
			removed++;
		}
		console.log(`Removed ${removed} file${removed === 1 ? '' : 's'}.`);
	} else if (group === 'attachments' && command === 'purge-report-files') {
		// One time, after the PDF reports were removed (AFB-20261210-1213): their tables are gone, so the files are found by folder.
		// Reports lie in reports/<org>/<project>, theme logos and fonts in project-assets/<org>. The storage lists one folder at a
		// time, so the folders come from every org and project the database still knows, the deletion log included.
		await open();
		const orgs = await admin!.query<{ id: string }>(
			`select "id" from "org" union select "org_id" from "project_deletion_log" order by 1`
		);
		const projects = await admin!.query<{ org_id: string; id: string }>(
			`select "org_id", "id" from "project"
			 union select "org_id", "project_id" from "project_deletion_log" order by 1, 2`
		);
		const folders = [
			...projects.map((p) => `${REPORT_KEY_PREFIX}/${p.org_id}/${p.id}`),
			...orgs.map((o) => `${PROJECT_ASSET_KEY_PREFIX}/${o.id}`)
		];
		const keys = (await Promise.all(folders.map((f) => files.list(f)))).flat();
		let bytes = 0;
		for (const k of keys) bytes += (await files.size(k)) ?? 0;
		confirmed([
			`Delete ${keys.length} stored file${keys.length === 1 ? '' : 's'} (${bytes} bytes) of the removed PDF reports and report themes.`,
			'Nothing else is touched. Run it again if it stops; it finishes what is left.'
		]);
		let removed = 0;
		for (const k of keys) {
			await files.delete(k);
			removed++;
		}
		console.log(`Removed ${removed} file${removed === 1 ? '' : 's'}.`);
	} else {
		console.error(
			'Usage:\n  yarn server backup run | list | verify <file>\n  yarn server restore org <file> [--replace] [--scratch-url <url>] --confirm <database> --yes\n  yarn server restore full <dir> --confirm <database> --yes\n  yarn server owner reset-password --org <slug> --email <address> [--password <new>] --confirm <database> --yes\n  yarn server attachments purge-check-evidence --confirm <database> --yes\n  yarn server attachments purge-report-files --confirm <database> --yes'
		);
		process.exitCode = 1;
	}
} finally {
	await handle?.close();
	await admin?.close?.();
}
