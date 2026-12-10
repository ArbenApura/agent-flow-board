// THE FILES OF A PLAN THROUGH A REAL CLIENT (AFB-20261210-1227): THE DIGEST OF WORK_START AND ITEM_GET, FILE_LIST, FILE_GET,
// AND WHO SEES WHICH FILE

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { agentCopyKey } from '../../src/lib/server/files/keys';
import { deleteAttachment, readAttachmentMeta } from '../../src/lib/server/ops/attachments';
import { purgeTrash } from '../../src/lib/server/ops/history';
import { createItem } from '../../src/lib/server/ops/items';
import { createNote, uploadNoteFile } from '../../src/lib/server/ops/notes';
import { createToken } from '../../src/lib/server/ops/tokens';
import { makePostgres, type TestDb } from '../support/db';
import { call, connect } from '../support/mcp';
import { makeDocx, makePdf, makePng, makeXlsx, para } from '../support/officeFiles';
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
	const storage = memoryStorage('mcp-files-secret-0123456789abcdef');

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
		const deps = { handle: db, storage, baseUrl: BASE };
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

	// -- AGENT-READABLE FILES (AFB-20261210-1641) -- //

	it('reads a PDF by page, a DOCX as Markdown and an XLSX sheet as CSV, and a damaged PDF still answers the link', async () => {
		await attach('spec.pdf', makePdf(['Intro text', '', 'Pricing page']).toString('base64'), {
			kind: 'reference'
		});
		const pdf = await call(member, 'file_get', { file: ids['spec.pdf'] });
		expect(pdf).toMatchObject({ untrusted: true, format: 'pdf', readAs: 'pages', next: null });
		expect(pdf.text).toContain('--- Page 3 ---\nPricing page');
		expect(pdf.emptyParts).toEqual(['Page 2']);
		const page3 = await call(member, 'file_get', { file: ids['spec.pdf'], part: '3' });
		expect(page3.text).toBe('--- Page 3 ---\nPricing page');
		expect(page3.outline.map((o: { label: string }) => o.label)).toEqual(['Page 1', 'Page 3']);
		const none = await call(member, 'file_get', { file: ids['spec.pdf'], part: '9' });
		expect(none.error).toMatch(/No part/);

		await attach(
			'brief.docx',
			makeDocx(para('Brief', 'Title') + para('Wants X.')).toString('base64')
		);
		const docx = await call(member, 'file_get', { file: ids['brief.docx'] });
		expect(docx).toMatchObject({ format: 'docx', readAs: 'document', text: '# Brief\n\nWants X.' });

		const sheet = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>9</v></c></row>';
		await attach(
			'costs.xlsx',
			makeXlsx(
				[
					{ name: 'Budget', rows: sheet },
					{ name: 'Other', rows: sheet }
				],
				['Pro']
			).toString('base64')
		);
		const xlsx = await call(member, 'file_get', { file: ids['costs.xlsx'], part: 'budget' });
		expect(xlsx.text).toBe('--- Budget ---\nPro,9');

		const broken = await call(member, 'file_get', { file: ids['brief.pdf'] });
		expect(broken.link).toBeTruthy();
		expect(broken.read).toContain('files pull');
		expect(broken.reason).toMatch(/damaged/);
	}, 60_000);

	it('converts at most one new document per call and reads the rest on the next', async () => {
		await attach('a.docx', makeDocx(para('First doc')).toString('base64'));
		await attach('b.docx', makeDocx(para('Second doc')).toString('base64'));
		const one = await call(member, 'file_get', { files: [ids['a.docx'], ids['b.docx']] });
		expect(one.files[0].text).toBe('First doc');
		expect(one.files[1].skipped).toMatch(/read it alone/);
		const two = await call(member, 'file_get', {
			files: [ids['a.docx'], ids['b.docx']],
			knownChecksum: [one.files[0].checksum]
		});
		expect(two.files[0].unchanged).toBe(true);
		expect(two.files[1].text).toBe('Second doc');
	});

	it('pages a text file and answers unchanged for a checksum already read', async () => {
		const first = await call(member, 'file_get', { file: ids['handover.md'], limit: 10 });
		expect(first).toMatchObject({ text: '# Handover', offset: 0, next: 10 });
		const rest = await call(member, 'file_get', { file: ids['handover.md'], offset: first.next });
		expect(rest).toMatchObject({ text: '\nThe client wants X.', next: null });
		const same = await call(member, 'file_get', {
			file: ids['handover.md'],
			knownChecksum: first.checksum
		});
		expect(same.unchanged).toBe(true);
		expect(same.text).toBeUndefined();
		const hidden = await viewer.callTool({
			name: 'file_get',
			arguments: { file: ids['handover.md'], knownChecksum: first.checksum }
		});
		expect(hidden.isError).toBe(true);
	});

	it('reads several files in one call, each on its own, a hidden one only not found', async () => {
		const got = await call(viewer, 'file_get', {
			files: [ids['shot.png'], ids['handover.md'], '00000000-0000-4000-8000-000000000000']
		});
		expect(got.files[0]).toMatchObject({ id: ids['shot.png'], shown: 'image', image: 1 });
		expect(got.files[1]).toEqual({ id: ids['handover.md'], error: 'not found' });
		expect(got.files[2]).toEqual({
			id: '00000000-0000-4000-8000-000000000000',
			error: 'not found'
		});
		const listed = await call(member, 'file_list', { item: ref });
		const pdf = listed.files.find((f: { filename: string }) => f.filename === 'spec.pdf');
		expect(pdf.readAs).toBe('pages');
	});

	it('reads a screenshot and a note picture by id', async () => {
		const shot = await call(member, 'screen_add', {
			sessionId,
			item: ref,
			screen: 'files-tab',
			mode: 'light',
			width: 390,
			imageBase64: makePng(390, 20).toString('base64')
		});
		const screenId = shot.screen?.id ?? shot.id;
		const raw = await member.callTool({ name: 'file_get', arguments: { file: screenId } });
		expect((raw.content as { type: string }[]).map((c) => c.type)).toEqual(['text', 'image']);
		const ctx = { ...w.ctx('member'), services: { storage } };
		const note = (await createNote(w.ctx('member'), { project: w.projectKey, title: 'Pictures' }))
			.ref;
		const pic = await uploadNoteFile(ctx, { project: w.projectKey, note }, makePng(4, 4));
		const notePic = await call(member, 'file_get', { file: pic.id });
		expect(notePic).toMatchObject({ kind: 'note-picture', shown: 'image' });
	});

	it('answers asOf, and since lists only what changed with the current keys', async () => {
		const before = await call(member, 'item_get', { item: ref });
		expect(Date.parse(before.asOf)).not.toBeNaN();
		await call(member, 'item_update', {
			sessionId,
			item: ref,
			sections: [{ slug: 'spec', title: 'Spec', body: 'Changed now.' }]
		});
		// A since later than the write still shows it, through the overlap a commit-time race needs
		const later = new Date(Date.parse(before.asOf) + 60_000).toISOString();
		const after = await call(member, 'item_get', { item: ref, since: later });
		expect(after.changed.sections.map((s: { slug: string }) => s.slug)).toContain('spec');
		expect(after.changed.keys.sections).toContain('spec');
		expect(after.changed.keys.steps.length).toBe(4);
		const old = new Date(Date.parse(before.asOf) - 3_600_000).toISOString();
		const member1 = await call(member, 'item_get', { item: ref, since: old });
		const viewer1 = await call(viewer, 'item_get', { item: ref, since: old });
		const names = (r: Awaited<ReturnType<typeof call>>) =>
			r.changed.files.map((f: { filename: string }) => f.filename);
		expect(names(member1)).toContain('handover.md');
		expect(names(viewer1)).not.toContain('handover.md');
	});

	it('answers a hash for a document and unchanged for a known one', async () => {
		const doc = await call(member, 'item_doc', { item: ref, doc: 'section:spec' });
		expect(doc.hash).toMatch(/^[0-9a-f]{16}$/);
		const same = await call(member, 'item_doc', {
			item: ref,
			doc: 'section:spec',
			knownHash: doc.hash
		});
		expect(same).toEqual({ doc: 'section:spec', hash: doc.hash, unchanged: true });
	});

	it('deletes the agent copy with its file when the trash is purged', async () => {
		const ctx = { ...w.ctx('admin'), services: { storage } };
		const meta = await readAttachmentMeta(ctx, ids['spec.pdf']);
		expect(await storage.get(agentCopyKey(meta.storageKey))).not.toBeNull();
		await deleteAttachment(ctx, ids['spec.pdf']);
		await purgeTrash(ctx, 0);
		expect(await storage.get(agentCopyKey(meta.storageKey))).toBeNull();
		expect(await storage.get(meta.storageKey)).toBeNull();
	});
});
