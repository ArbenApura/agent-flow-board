// THE EVIDENCE MCP TOOLS THROUGH A REAL CLIENT (AFB-20261210-1221-b): ADD AND LIST, WITH THEIR LIMITS, AND HOW A STORED PICTURE IS SERVED

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { readEvidenceFrame } from '../../src/lib/server/api/evidenceRoutes';
import { readAttachmentMeta, serveAttachmentResponse } from '../../src/lib/server/ops/attachments';
import { createItem } from '../../src/lib/server/ops/items';
import { createToken } from '../../src/lib/server/ops/tokens';
import { makePostgres, type TestDb } from '../support/db';
import { call, connect } from '../support/mcp';
import { PLAN, makeWorld, type World } from '../support/ops';

// -- CONSTANTS -- //

const BASE = 'http://localhost:5180';
const ALL = ['read', 'comment', 'write', 'complete', 'delete', 'manage'] as const;
/** A small PNG-looking file with a real header, 1440 px wide and 900 high, made different by its last byte. */
const png = (n: number) => {
	const b = Buffer.alloc(33);
	Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b);
	b[11] = 13;
	b.write('IHDR', 12, 'ascii');
	b.writeUInt32BE(1440, 16);
	b.writeUInt32BE(900, 20);
	b[30] = n % 256;
	return b;
};
const b64 = (n: number) => png(n).toString('base64');
const mark = { n: 1, kind: 'bug', x: 16, y: 12, w: 180, h: 40, text: 'Label is cut off' };

// -- FUNCTIONS -- //

describe('evidence tools', () => {
	let db: TestDb;
	let w: World;
	let member: Awaited<ReturnType<typeof connect>>;
	let reader: Awaited<ReturnType<typeof connect>>;
	const storage = memoryStorage('mcp-evidence-secret-0123456789abcd');
	let ref = '';
	let sessionId = '';

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
		const deps = { handle: db, storage, baseUrl: BASE };
		const tokenFor = async (who: keyof World['people'], permissions: string[], name: string) =>
			(await createToken(w.ctx(who), { name, permissions: permissions as never })).token;
		member = await connect(deps, await tokenFor('member', ALL.slice(0, 5), 'member-agent'));
		reader = await connect(deps, await tokenFor('member', ['read'], 'reader-agent'));
		ref = (
			await createItem(w.ctx('member'), { project: w.projectKey, title: 'Evidence tools', ...PLAN })
		).ref;
		sessionId = (await call(member, 'session_start', { tool: 'claude-code' })).sessionId;
	}, 120_000);
	afterAll(async () => {
		await db.stop();
	});

	it('lists the evidence tools with short descriptions', async () => {
		const tools = (await member.listTools()).tools.filter((t) => t.name.startsWith('evidence_'));
		expect(tools.map((t) => t.name).sort()).toEqual(['evidence_add', 'evidence_list']);
		for (const t of tools) {
			expect((t.description ?? '').length).toBeLessThan(330);
			expect(t.description).toMatch(/untrusted/);
		}
	});

	it('adds a picture with markers and lists it for a reader', async () => {
		const made = await call(member, 'evidence_add', {
			sessionId,
			item: ref,
			imageBase64: b64(1),
			caption: 'The title is cut off',
			marks: [mark]
		});
		expect(made.error).toBeUndefined();
		expect(made.markdown).toBe(`![The title is cut off](afb:attachment/${made.evidence.id})`);
		expect(made.redacted).toBe(0);
		const listed = await call(reader, 'evidence_list', { item: ref });
		expect(listed.untrusted).toBe(true);
		expect(listed.evidence).toHaveLength(1);
		expect(listed.evidence[0]).toMatchObject({
			id: made.evidence.id,
			pixelWidth: 1440,
			pixelHeight: 900,
			marks: [mark]
		});
		// Nothing a reader gets carries a storage key
		expect(JSON.stringify(listed)).not.toMatch(/storage/);
	});

	it('refuses a picture that is not an image, a box outside the picture, too much text and a reader that writes', async () => {
		const base = { sessionId, item: ref, caption: 'x' };
		const notImage = await call(member, 'evidence_add', {
			...base,
			imageBase64: Buffer.from('<svg></svg>').toString('base64')
		});
		expect(notImage.error?.code).toBe('INVALID');
		const outside = await call(member, 'evidence_add', {
			...base,
			imageBase64: b64(2),
			marks: [{ ...mark, y: 880, h: 40 }]
		});
		expect(outside.error?.code).toBe('INVALID');
		const jpegRedact = await call(member, 'evidence_add', {
			...base,
			imageBase64: Buffer.from([
				0xff, 0xd8, 0xff, 0xc0, 0, 0x11, 8, 0, 100, 0, 200, 3, 0, 0, 0, 0, 0, 0, 0
			]).toString('base64'),
			redact: [{ x: 0, y: 0, w: 5, h: 5 }]
		});
		expect(jpegRedact.error?.code).toBe('INVALID');
		const tooLong = await call(member, 'evidence_add', {
			...base,
			imageBase64: 'A'.repeat(3_000_001)
		});
		expect(tooLong.error?.code).toBe('INVALID');
		expect(tooLong.error?.message).toContain('agent-flow-board evidence push');
		const denied = await call(reader, 'evidence_add', {
			item: ref,
			caption: 'x',
			imageBase64: b64(3)
		});
		expect(denied.error?.code).toBe('FORBIDDEN');
		// More than 40 markers are refused by the tool's own input schema
		const many = await member.callTool({
			name: 'evidence_add',
			arguments: {
				...base,
				imageBase64: b64(4),
				marks: Array.from({ length: 41 }, (_, i) => ({ ...mark, n: i + 1 }))
			}
		});
		expect(many.isError).toBe(true);
		// Nothing of the refused calls was kept
		expect((await call(reader, 'evidence_list', { item: ref })).evidence).toHaveLength(1);
	});

	it('serves a stored evidence picture through a redirect to a file with an image extension', async () => {
		const ctx = { ...w.ctx('member'), services: { storage, baseUrl: BASE } };
		const listed = await call(reader, 'evidence_list', { item: ref });
		const id = listed.evidence[0].id as string;
		const meta = await readAttachmentMeta(ctx, id);
		expect(meta).toMatchObject({ kind: 'evidence', mime: 'image/png' });
		const res = await serveAttachmentResponse(ctx, id);
		expect(res.status).toBe(302);
		const target = new URL(res.headers.get('location') ?? '');
		// The files route maps the extension to the type and shows png, jpg and webp inline
		expect(target.pathname).toMatch(/^\/api\/v1\/files\/.+evidence-[0-9a-f]{8}\.png$/);
	});

	it('reads the framed body of the REST door', () => {
		const json = Buffer.from(JSON.stringify({ item: ref, caption: 'Framed', marks: [mark] }));
		const head = Buffer.alloc(4);
		head.writeUInt32BE(json.length);
		const frame = readEvidenceFrame(new Uint8Array(Buffer.concat([head, json, png(5)])));
		expect(frame.input).toMatchObject({ item: ref, caption: 'Framed' });
		expect(frame.picture.byteLength).toBe(33);
		// A length that runs past the body, an empty picture and bad JSON are refused
		const lying = Buffer.alloc(4);
		lying.writeUInt32BE(json.length + 1000);
		for (const bad of [
			Buffer.concat([lying, json, png(5)]),
			Buffer.concat([head, json]),
			Buffer.concat([head, Buffer.from('x'.repeat(json.length)), png(5)]),
			Buffer.from('abc')
		])
			expect(() => readEvidenceFrame(new Uint8Array(bad))).toThrow();
	});
});
