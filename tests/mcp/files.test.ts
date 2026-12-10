// THE FILES OF A PLAN THROUGH A REAL CLIENT (AFB-20261210-1227): THE DIGEST OF WORK_START AND ITEM_GET, FILE_LIST, FILE_GET,
// AND WHO SEES WHICH FILE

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
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]).toString(
	'base64'
);
const b64 = (s: string) => Buffer.from(s).toString('base64');

// -- FUNCTIONS -- //

describe('file tools', () => {
	let db: TestDb;
	let w: World;
	let member: Awaited<ReturnType<typeof connect>>;
	let viewer: Awaited<ReturnType<typeof connect>>;
	let ref = '';
	let sessionId = '';
	const ids: Record<string, string> = {};

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
		const deps = {
			handle: db,
			storage: memoryStorage('mcp-files-secret-0123456789abcdef'),
			baseUrl: BASE
		};
		const tokenFor = async (who: keyof World['people'], permissions: string[], name: string) =>
			(await createToken(w.ctx(who), { name, permissions: permissions as never })).token;
		member = await connect(
			deps,
			await tokenFor('member', ['read', 'comment', 'write'], 'member-agent')
		);
		viewer = await connect(deps, await tokenFor('viewer', ['read'], 'viewer-agent'));
		ref = (
			await createItem(w.ctx('member'), {
				project: w.projectKey,
				title: 'Files of a plan',
				visibility: 'public',
				...PLAN
			})
		).ref;
		sessionId = (await call(member, 'session_start', { tool: 'claude-code' })).sessionId;
	}, 120_000);
	afterAll(async () => {
		await db.stop();
	});

	const attach = async (
		filename: string,
		contentBase64: string,
		more: Record<string, unknown> = {}
	) => {
		const r = await call(member, 'attach', {
			sessionId,
			item: ref,
			filename,
			caption: `The ${filename}`,
			contentBase64,
			...more
		});
		ids[filename] = r.id;
		return r;
	};

	it('says nothing about files while the plan has none', async () => {
		const started = await call(member, 'work_start', { sessionId, item: ref });
		expect(started.files).toBeUndefined();
		expect((await call(member, 'file_list', { item: ref })).files).toEqual([]);
	});

	it('names the files on work_start and item_get, handovers first, and a viewer sees only public ones', async () => {
		await attach('shot.png', PNG, { kind: 'image', visibility: 'public' });
		await attach('fake.png', b64('<html>not a picture</html>'), { kind: 'image' });
		await attach('brief.pdf', b64('%PDF-1.7'), { kind: 'reference' });
		await attach('handover.md', b64('# Handover\nThe client wants X.'), { kind: 'handover' });
		const got = await call(member, 'item_get', { item: ref });
		expect(got.files.count).toBe(4);
		expect(got.files.untrusted).toBe(true);
		expect(
			got.files.recent
				.slice(0, 2)
				.map((f: { kind: string }) => f.kind)
				.sort()
		).toEqual(['handover', 'reference']);
		const seen = await call(viewer, 'item_get', { item: ref });
		expect(seen.files.count).toBe(1);
		expect(seen.files.recent.map((f: { filename: string }) => f.filename)).toEqual(['shot.png']);
		const handovers = await call(member, 'file_list', { item: ref, kind: 'handover' });
		expect(handovers.files.map((f: { filename: string }) => f.filename)).toEqual(['handover.md']);
	});

	it('answers text inline, shows a real picture, and links the rest', async () => {
		const text = await call(member, 'file_get', { file: ids['handover.md'] });
		expect(text).toMatchObject({ untrusted: true, text: '# Handover\nThe client wants X.' });
		const raw = await member.callTool({ name: 'file_get', arguments: { file: ids['shot.png'] } });
		const kinds = (raw.content as { type: string }[]).map((c) => c.type);
		expect(kinds).toEqual(['text', 'image']);
		const fake = await call(member, 'file_get', { file: ids['fake.png'] });
		expect(fake.link).toContain('/api/v1/files/');
		expect(fake.reason).toMatch(/not a image\/png picture/);
		const pdf = await call(member, 'file_get', { file: ids['brief.pdf'] });
		expect(pdf.link).toBeTruthy();
		expect(pdf.read).toContain('files pull');
	});

	it('keeps a private file from a viewer', async () => {
		const hidden = await viewer.callTool({
			name: 'file_get',
			arguments: { file: ids['handover.md'] }
		});
		expect(hidden.isError).toBe(true);
	});
});
