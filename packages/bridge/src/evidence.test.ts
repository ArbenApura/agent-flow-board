// THE EVIDENCE PUSH COMMAND: MARK AND REDACT PARSING, THE CAPTURE SIDECAR CONVERSION, THE FRAMED BODY AND THE REQUEST
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	convertSidecarMarks,
	frameBody,
	parseMark,
	parseRedact,
	pushEvidence,
	repeatedFlag,
	type EvidencePushOptions
} from './evidence.js';

// -- FUNCTIONS -- //

/** The first 24 bytes of a PNG of a given size: enough for the header reader. */
function fakePng(width: number, height: number): Buffer {
	const b = Buffer.alloc(32);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
	b.write('IHDR', 12, 'ascii');
	b.writeUInt32BE(width, 16);
	b.writeUInt32BE(height, 20);
	return b;
}

describe('evidence marks and redactions', () => {
	it('splits a mark on the first two colons only', () => {
		const m = parseMark('bug:10,20,30,40:Total is 1,5: wrong, see: note', 1);
		expect(m).toEqual({
			n: 1,
			kind: 'bug',
			x: 10,
			y: 20,
			w: 30,
			h: 40,
			text: 'Total is 1,5: wrong, see: note'
		});
	});
	it('refuses a bad kind, a bad box and an empty text', () => {
		expect(() => parseMark('problem:1,2,3,4:x', 1)).toThrow(/not a marker kind/);
		expect(() => parseMark('bug:1,2,3:x', 1)).toThrow(/x,y,w,h/);
		expect(() => parseMark('bug:1,2,0,4:x', 1)).toThrow(/at least 1/);
		expect(() => parseMark('ok:1,2,3,4:  ', 1)).toThrow(/text/);
		expect(() => parseMark('ok', 1)).toThrow(/kind:x,y,w,h:text/);
	});
	it('parses a redaction box', () => {
		expect(parseRedact('5, 6,70,80')).toEqual({ x: 5, y: 6, w: 70, h: 80 });
		expect(() => parseRedact('5,6,70')).toThrow(/x,y,w,h/);
		expect(() => parseRedact('-1,6,70,80')).toThrow(/x,y,w,h/);
	});
	it('collects a repeated flag in order', () => {
		expect(
			repeatedFlag(['push', 'a.png', '--mark', 'one', '--redact', 'r', '--mark=two'], '--mark')
		).toEqual(['one', 'two']);
	});
});

describe('evidence capture sidecar', () => {
	const side = { width: 400, pixelWidth: 800, pixelHeight: 2000 };
	it('converts CSS pixels to picture pixels at ratio 2 and maps the kinds', () => {
		const r = convertSidecarMarks(
			side,
			[
				{ n: 1, kind: 'problem', x: 10.3, y: 20, w: 30.2, h: 5, text: 'a' },
				{ n: 2, kind: 'change', x: 0, y: 0, w: 1, h: 1, text: 'b' },
				{ n: 3, kind: 'look', x: 100, y: 100, w: 50, h: 50, text: 'c' }
			],
			{ width: 800, height: 2000 }
		);
		expect(r.dropped).toEqual([]);
		// x floors to 20 and the right edge (10.3 + 30.2) * 2 = 81 ceils to 81, so the width is 61
		expect(r.marks[0]).toEqual({ kind: 'bug', x: 20, y: 40, w: 61, h: 10, text: 'a' });
		expect(r.marks[1].kind).toBe('note');
		expect(r.marks[2]).toEqual({ kind: 'ok', x: 200, y: 200, w: 100, h: 100, text: 'c' });
	});
	it('drops a mark past the edge and names it, and cuts one that crosses it', () => {
		const r = convertSidecarMarks(
			side,
			[
				{ n: 1, kind: 'problem', x: 390, y: 10, w: 100, h: 10, text: 'crosses' },
				{ n: 2, kind: 'look', x: 400, y: 10, w: 10, h: 10, text: 'gone' }
			],
			{ width: 800, height: 2000 }
		);
		expect(r.marks).toHaveLength(1);
		expect(r.marks[0].x + r.marks[0].w).toBe(800);
		expect(r.dropped).toEqual(['2: gone']);
	});
});

describe('evidence body and push', () => {
	it('frames the body as length, JSON, bytes', () => {
		const pic = Buffer.from([1, 2, 3, 4, 5]);
		const body = frameBody({ item: 'X-1', caption: 'é' }, pic);
		const n = body.readUInt32BE(0);
		expect(JSON.parse(body.subarray(4, 4 + n).toString('utf8'))).toEqual({
			item: 'X-1',
			caption: 'é'
		});
		expect([...body.subarray(4 + n)]).toEqual([1, 2, 3, 4, 5]);
	});

	describe('upload', () => {
		let dir = '';
		beforeAll(() => {
			dir = mkdtempSync(join(tmpdir(), 'afb-evidence-'));
		});
		afterAll(() => rmSync(dir, { recursive: true, force: true }));

		type Seen = { url: string; headers: Record<string, string>; body: Buffer };
		function run(file: string, extra: Partial<EvidencePushOptions> = {}) {
			const seen: Seen[] = [];
			const fetchFn = (async (url: string, init: RequestInit) => {
				seen.push({
					url,
					headers: init.headers as Record<string, string>,
					body: Buffer.from(init.body as Uint8Array)
				});
				return new Response(
					JSON.stringify({
						evidence: { id: 'ev1', caption: 'c', pixelWidth: 800, pixelHeight: 2000, marks: [] },
						markdown: '![c](afb:attachment/ev1)',
						redacted: 1
					}),
					{ status: 200 }
				);
			}) as unknown as EvidencePushOptions['fetch'];
			const done = pushEvidence({
				server: 'https://b.example',
				org: 'acme',
				token: 'tok',
				fetch: fetchFn,
				file,
				item: 'AFB-1',
				caption: 'c',
				marks: ['note:1,2,3,4:hi'],
				redacts: ['5,6,7,8'],
				...extra
			});
			return { seen, done };
		}

		it('posts the framed body to the evidence path with an idempotency key', async () => {
			const file = join(dir, 'a.png');
			writeFileSync(file, fakePng(800, 2000));
			const { seen, done } = run(file);
			const r = await done;
			expect(seen).toHaveLength(1);
			expect(seen[0].url).toBe('https://b.example/api/v1/orgs/acme/evidence');
			expect(seen[0].headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
			expect(seen[0].headers['content-type']).toBe('application/octet-stream');
			const n = seen[0].body.readUInt32BE(0);
			const meta = JSON.parse(seen[0].body.subarray(4, 4 + n).toString('utf8'));
			expect(meta.item).toBe('AFB-1');
			expect(meta.marks).toEqual([{ n: 1, kind: 'note', x: 1, y: 2, w: 3, h: 4, text: 'hi' }]);
			expect(meta.redact).toEqual([{ x: 5, y: 6, w: 7, h: 8 }]);
			expect(seen[0].body.subarray(4 + n).equals(fakePng(800, 2000))).toBe(true);
			expect(r.markdown).toBe('![c](afb:attachment/ev1)');
			expect(r.redacted).toBe(1);
		});

		it('uses the sidecar marks first, then the flags with the next numbers', async () => {
			const file = join(dir, 'b.png');
			const png = fakePng(800, 2000);
			writeFileSync(file, png);
			const checksum = createHash('sha256').update(png).digest('hex');
			writeFileSync(
				`${file}.json`,
				JSON.stringify({ width: 400, pixelWidth: 800, pixelHeight: 2000, checksum })
			);
			writeFileSync(
				`${file}.marks.json`,
				JSON.stringify({
					checksum,
					marks: [{ n: 1, kind: 'problem', x: 10, y: 10, w: 10, h: 10, text: 'cap' }]
				})
			);
			const { seen, done } = run(file);
			const r = await done;
			const n = seen[0].body.readUInt32BE(0);
			const meta = JSON.parse(seen[0].body.subarray(4, 4 + n).toString('utf8'));
			expect(meta.marks.map((m: { n: number; kind: string }) => [m.n, m.kind])).toEqual([
				[1, 'bug'],
				[2, 'note']
			]);
			expect(meta.marks[0]).toMatchObject({ x: 20, y: 20, w: 20, h: 20 });
			expect(r.sent).toBe(2);
		});

		it('ignores the sidecar marks when the checksum does not match', async () => {
			const file = join(dir, 'c.png');
			writeFileSync(file, fakePng(800, 2000));
			writeFileSync(
				`${file}.json`,
				JSON.stringify({ width: 400, pixelWidth: 800, pixelHeight: 2000 })
			);
			writeFileSync(
				`${file}.marks.json`,
				JSON.stringify({
					checksum: 'deadbeef',
					marks: [{ n: 1, kind: 'problem', x: 10, y: 10, w: 10, h: 10, text: 'stale' }]
				})
			);
			const { seen, done } = run(file);
			await done;
			const n = seen[0].body.readUInt32BE(0);
			const meta = JSON.parse(seen[0].body.subarray(4, 4 + n).toString('utf8'));
			expect(meta.marks).toHaveLength(1);
			expect(meta.marks[0].text).toBe('hi');
		});

		it('says the server message and refuses without a token', async () => {
			const file = join(dir, 'd.png');
			writeFileSync(file, fakePng(10, 10));
			await expect(run(file, { token: '' }).done).rejects.toThrow(/Not signed in/);
			const bad = (async () =>
				new Response(JSON.stringify({ error: { message: 'No such plan.' } }), {
					status: 404
				})) as unknown as EvidencePushOptions['fetch'];
			await expect(run(file, { fetch: bad }).done).rejects.toThrow(/No such plan/);
		});
	});
});
