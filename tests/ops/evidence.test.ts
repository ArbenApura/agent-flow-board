// EVIDENCE PICTURES (AFB-20261210-1221-b): MARKS, REDACTION, WHO SEES PRIVATE PICTURES, THE KIND GATE AND THE PER PLAN CAP

// IMPORTED DEP-MODULES
import { deflateSync, inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED CONSTANTS
import { MAX_EVIDENCE_PER_ITEM } from '../../src/lib/shared/evidence';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { TENANT_TABLES } from '../../src/lib/server/db/schema';
import { addAttachment, deleteAttachment } from '../../src/lib/server/ops/attachments';
import { addEvidence, listEvidence } from '../../src/lib/server/ops/evidence';
import { createItem } from '../../src/lib/server/ops/items';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

// -- FUNCTIONS -- //

/** A PNG-looking file with a real header, 1440 by 900, made different by its last bytes. It is not decodable, which is fine without redaction. */
const fakePng = (n: number) => {
	const b = new Uint8Array(33);
	b.set(SIG);
	b[11] = 13;
	b.set([0x49, 0x48, 0x44, 0x52], 12);
	new DataView(b.buffer).setUint32(16, 1440);
	new DataView(b.buffer).setUint32(20, 900);
	b[29] = Math.floor(n / 256);
	b[30] = n % 256;
	return b;
};

/** A JPEG header with a start-of-frame segment: 200 wide, 100 high. */
const fakeJpeg = () =>
	Uint8Array.from([
		0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0, 0, 0, 0, 0, 0, 0, 0,
		0
	]);

const chunk = (type: string, data: Uint8Array) => {
	const body = new Uint8Array(4 + data.length);
	body.set(Buffer.from(type, 'ascii'));
	body.set(data, 4);
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(body, 4);
	let c = 0xffffffff;
	for (const v of body) c = CRC[(c ^ v) & 0xff] ^ (c >>> 8);
	view.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
	return out;
};

/** A real 20 by 20 RGB PNG of one flat colour (200, 100, 50). */
const realPng = () => {
	const rows = new Uint8Array(20 * (1 + 60));
	for (let y = 0; y < 20; y++)
		for (let x = 0; x < 20; x++) rows.set([200, 100, 50], y * 61 + 1 + x * 3);
	const ihdr = new Uint8Array(13);
	const v = new DataView(ihdr.buffer);
	v.setUint32(0, 20);
	v.setUint32(4, 20);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const parts = [
		Uint8Array.from(SIG),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', new Uint8Array())
	];
	return Buffer.concat(parts);
};

/** The first pixel row of a PNG, read back from its IDAT (filter 0 only, as the redactor writes it). */
const firstRow = (file: Uint8Array) => {
	let at = 8;
	const idat: Buffer[] = [];
	while (at < file.length) {
		const len = new DataView(file.buffer, file.byteOffset + at).getUint32(0);
		if (Buffer.from(file.subarray(at + 4, at + 8)).toString('ascii') === 'IDAT')
			idat.push(Buffer.from(file.subarray(at + 8, at + 8 + len)));
		at += 12 + len;
	}
	return inflateSync(Buffer.concat(idat)).subarray(1, 61);
};

describe('evidence pictures', () => {
	let db: TestDb;
	let w: World;
	const storage = memoryStorage('evidence-test-secret-0123456789abcd');
	const services = { storage, baseUrl: 'https://afb.test' };
	const as = (
		who: keyof World['people'],
		extra: { requestId?: string; tokenId?: string } = {}
	) => ({
		...w.ctx(who, extra),
		services
	});
	const plan = (title: string) =>
		createItem(as('member'), { project: w.projectKey, title, ...PLAN });
	const mark = {
		n: 1,
		kind: 'bug' as const,
		x: 16,
		y: 12,
		w: 180,
		h: 40,
		text: 'Label is cut off'
	};
	const storedKey = async (id: string) =>
		(
			await db.admin.query<{ storage_key: string }>(
				`select storage_key from attachment where id = '${id}'`
			)
		)[0].storage_key;

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('stores a picture with its marks, forces the name from the sniffed type and returns the Markdown', async () => {
		const p = await plan('Evidence add plan');
		const r = await addEvidence(
			as('member'),
			{ item: p.ref, caption: 'The title is cut off', marks: [mark] },
			fakePng(1)
		);
		expect(r.redacted).toBe(0);
		expect(r.markdown).toBe(`![The title is cut off](afb:attachment/${r.evidence.id})`);
		expect(r.evidence).toMatchObject({
			mime: 'image/png',
			pixelWidth: 1440,
			pixelHeight: 900,
			visibility: 'private',
			marks: [mark]
		});
		const [row] = await db.admin.query<{
			kind: string;
			filename: string;
			pixel_width: number;
			created_by: string;
		}>(
			`select kind, filename, pixel_width, created_by from attachment where id = '${r.evidence.id}'`
		);
		expect(row.kind).toBe('evidence');
		expect(row.filename).toMatch(/^evidence-[0-9a-f]{8}\.png$/);
		expect(row.pixel_width).toBe(1440);
		const marks = await db.admin.query<{ org_id: string; project_id: string; text: string }>(
			`select m.org_id, m.project_id, m.text from attachment_mark m where m.attachment_id = '${r.evidence.id}'`
		);
		expect(marks).toHaveLength(1);
		expect(marks[0].org_id).toBe(w.orgId);
		// The history says a picture was added, with no caption and no marker text
		const events = await db.admin.query<{ verb: string; after: Record<string, unknown> }>(
			`select verb, after from event where target_id = '${r.evidence.id}'`
		);
		expect(events.map((e) => e.verb)).toContain('evidence.create');
		const ev = events.find((e) => e.verb === 'evidence.create')!;
		expect(ev.after.marks).toBe(1);
		expect(JSON.stringify(ev.after)).not.toContain('cut off');
		// A JPEG is stored under .jpg whatever the caller thinks
		const j = await addEvidence(as('member'), { item: p.ref, caption: 'A JPEG' }, fakeJpeg());
		expect(j.evidence).toMatchObject({ mime: 'image/jpeg', pixelWidth: 200, pixelHeight: 100 });
		expect(await storedKey(j.evidence.id)).toMatch(/evidence-[0-9a-f]{8}\.jpg$/);
	});

	it('burns redaction boxes into a PNG before it is stored', async () => {
		const p = await plan('Evidence redact plan');
		const original = realPng();
		const r = await addEvidence(
			as('member'),
			{ item: p.ref, caption: 'A token is visible', redact: [{ x: 2, y: 0, w: 5, h: 3 }] },
			original
		);
		expect(r.redacted).toBe(1);
		const stored = await storage.get(await storedKey(r.evidence.id));
		expect(stored).toBeTruthy();
		expect(Buffer.from(stored!).equals(original)).toBe(false);
		const row = firstRow(stored!);
		// Pixels 2 to 6 of the first row are black, the others are as they were
		for (let x = 0; x < 20; x++)
			expect([...row.subarray(x * 3, x * 3 + 3)]).toEqual(
				x >= 2 && x < 7 ? [0, 0, 0] : [200, 100, 50]
			);
	});

	it('refuses redaction on a JPEG, a box or a marker outside the picture and a picture that is not an image', async () => {
		const p = await plan('Evidence refusals plan');
		await expect(
			addEvidence(
				as('member'),
				{ item: p.ref, caption: 'x', redact: [{ x: 0, y: 0, w: 5, h: 5 }] },
				fakeJpeg()
			)
		).rejects.toMatchObject({ code: 'INVALID', message: 'Redaction needs a PNG picture' });
		await expect(
			addEvidence(
				as('member'),
				{ item: p.ref, caption: 'x', marks: [{ ...mark, x: 1400, w: 100 }] },
				fakePng(2)
			)
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(
			addEvidence(
				as('member'),
				{ item: p.ref, caption: 'x', marks: [{ ...mark, y: 880, h: 40 }] },
				fakePng(3)
			)
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(
			addEvidence(
				as('member'),
				{ item: p.ref, caption: 'x', redact: [{ x: 15, y: 0, w: 10, h: 2 }] },
				realPng()
			)
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(
			addEvidence(as('member'), { item: p.ref, caption: 'x' }, Buffer.from('<svg></svg>'))
		).rejects.toMatchObject({ code: 'INVALID' });
		// Nothing of the refused calls was kept
		expect(await listEvidence(as('member'), p.ref)).toHaveLength(0);
	});

	it('lets writers add, shows private pictures to members only and leaves deleted ones out of the list', async () => {
		const p = await plan('Evidence access plan');
		await expect(
			addEvidence(as('viewer'), { item: p.ref, caption: 'x' }, fakePng(10))
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(
			addEvidence(as('guest'), { item: p.ref, caption: 'x' }, fakePng(10))
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
		const hidden = await addEvidence(
			as('member'),
			{ item: p.ref, caption: 'Private one' },
			fakePng(11)
		);
		const shown = await addEvidence(
			as('member'),
			{ item: p.ref, caption: 'Public one', visibility: 'public' },
			fakePng(12)
		);
		expect(hidden.evidence.visibility).toBe('private');
		expect((await listEvidence(as('member'), p.ref)).map((e) => e.caption)).toEqual([
			'Private one',
			'Public one'
		]);
		expect((await listEvidence(as('viewer'), p.ref)).map((e) => e.id)).toEqual([shown.evidence.id]);
		await deleteAttachment(as('member'), hidden.evidence.id);
		expect((await listEvidence(as('member'), p.ref)).map((e) => e.id)).toEqual([shown.evidence.id]);
	});

	it('is refused by the generic attach verb, and a plain file is not listed as evidence', async () => {
		const p = await plan('Evidence kind plan');
		await expect(
			addAttachment(
				as('member'),
				{ item: p.ref, filename: 'shot.png', caption: 'Shot', kind: 'evidence' },
				fakePng(20)
			)
		).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('evidence_add') });
		await addAttachment(
			as('member'),
			{ item: p.ref, filename: 'shot.png', caption: 'Plain file' },
			fakePng(21)
		);
		expect(await listEvidence(as('member'), p.ref)).toHaveLength(0);
	});

	it('registers the marks table as a tenant table', () => {
		expect(TENANT_TABLES.map((t) => t.name)).toContain('attachment_mark');
	});

	it('stops a plan at the most evidence pictures it can hold', async () => {
		const p = await plan('Evidence cap plan');
		// An actor of its own, so the hundred writes never use up the per minute limit of the others
		const ctx = as('member', { tokenId: '00000000-0000-4000-8000-0000000000e1' });
		for (let i = 0; i < MAX_EVIDENCE_PER_ITEM; i++)
			await addEvidence(ctx, { item: p.ref, caption: `Picture ${i}` }, fakePng(100 + i));
		await expect(
			addEvidence(ctx, { item: p.ref, caption: 'One too many' }, fakePng(999))
		).rejects.toMatchObject({ code: 'CONFLICT' });
	}, 120_000);
});
