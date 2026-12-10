// THE ATTACH COMMAND (AFB-20261210-1227): FILES THAT ARE NEVER SENT, ONE REQUEST PER FILE WITH ITS OWN REQUEST ID, AND THE SAME BYTES SENT ONCE

// IMPORTED DEP-MODULES
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	attachFiles,
	attachPaths,
	captionOf,
	refusal,
	uploadKey,
	type AttachOptions
} from './attach.js';

// -- TYPES -- //

type Call = { method: string; url: string; key: string | null; body: Uint8Array | null };

// -- FUNCTIONS -- //

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('attach', () => {
	let dir = '';
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'afb-attach-'));
		writeFileSync(join(dir, 'handover.md'), '# Handover\nThe client wants X.');
		writeFileSync(join(dir, 'brief.pdf'), '%PDF-1.7 brief');
		writeFileSync(join(dir, 'design-tokens.md'), 'Colour tokens of the brand.');
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	const setup = (held: string[] = []) => {
		const calls: Call[] = [];
		let n = 0;
		const options = (files: string[], more: Partial<AttachOptions> = {}): AttachOptions => ({
			server: 'https://board.test',
			org: 'acme',
			token: 'afb_token',
			item: 'AFB-20261210-1227',
			files,
			wait: async () => undefined,
			fetch: async (url, init) => {
				const h = new Headers(init?.headers);
				calls.push({
					method: String(init?.method),
					url,
					key: h.get('idempotency-key'),
					body: init?.body instanceof Uint8Array ? init.body : null
				});
				if (init?.method === 'GET') return json(held.map((checksum) => ({ checksum })));
				return json({ attachment: { id: `a-${++n}`, size: 10 } });
			},
			...more
		});
		return { calls, options };
	};

	it('reads the file paths from the command line, skipping flags and their values', () => {
		expect(
			attachPaths(['a.md', '--item', 'AFB-1', '--caption', 'b.md', 'c.pdf', '--public', 'd.png'])
		).toEqual(['a.md', 'c.pdf', 'd.png']);
	});

	it('never sends a file that looks like a secret, a link, a wrong type or one in a secret folder', () => {
		const at = (name: string, body = 'x') => {
			const p = join(dir, name);
			writeFileSync(p, body);
			return p;
		};
		expect(refusal(at('.env.json'), {})).toMatch(/secret/);
		expect(refusal(at('client-secret.json'), {})).toMatch(/secret/);
		expect(refusal(at('credentials.json'), {})).toMatch(/secret/);
		expect(refusal(at('service-account.json'), {})).toMatch(/secret/);
		expect(refusal(at('api-token.txt'), {})).toMatch(/secret/);
		expect(refusal(at('notes.exe'), {})).toMatch(/not accepted/);
		// Word and PowerPoint files are read by file_get since AFB-20261210-1641
		expect(refusal(at('brief.docx'), {})).toBeNull();
		expect(refusal(at('deck.pptx'), {})).toBeNull();
		expect(refusal(at('empty.md', ''), {})).toMatch(/empty/);
		expect(refusal(join(dir, 'missing.md'), {})).toMatch(/no file/);
		mkdirSync(join(dir, '.ssh'), { recursive: true });
		writeFileSync(join(dir, '.ssh', 'notes.txt'), 'x');
		expect(refusal(join(dir, '.ssh', 'notes.txt'), {})).toMatch(/never attached/);
		expect(refusal(join(dir, 'handover.md'), { configDir: dir })).toMatch(/bridge's own folder/);
		// A design document that talks about tokens is not a secret
		expect(refusal(join(dir, 'design-tokens.md'), {})).toBeNull();
		try {
			symlinkSync(join(dir, 'handover.md'), join(dir, 'link.md'));
			expect(refusal(join(dir, 'link.md'), {})).toMatch(/link/);
		} catch {
			/* Making a link needs a right Windows may not grant: the rule is still read by lstat */
		}
	});

	it('refuses a file inside a git repository unless --allow-repo', () => {
		const repo = join(dir, 'repo');
		mkdirSync(join(repo, '.git'), { recursive: true });
		writeFileSync(join(repo, 'spec.md'), 'inside');
		expect(refusal(join(repo, 'spec.md'), {})).toMatch(/git repository/);
		expect(refusal(join(repo, 'spec.md'), { allowRepo: true })).toBeNull();
	});

	it('sends each file once with its own request id and a caption', async () => {
		const { calls, options } = setup();
		const out = await attachFiles(
			options([join(dir, 'handover.md'), join(dir, 'brief.pdf')], {
				kind: 'handover',
				caption: 'Client handover'
			})
		);
		expect(out.map((r) => r.id)).toEqual(['a-1', 'a-2']);
		const posts = calls.filter((c) => c.method === 'POST');
		expect(posts).toHaveLength(2);
		expect(posts[0].key).not.toBe(posts[1].key);
		expect(posts.every((c) => (c.key ?? '').length <= 80)).toBe(true);
		const q = new URL(posts[0].url).searchParams;
		expect(q.get('kind')).toBe('handover');
		expect(q.get('visibility')).toBe('private');
		expect(q.get('caption')).toBe('Client handover: handover.md');
		expect(new URL(posts[1].url).searchParams.get('filename')).toBe('brief.pdf');
	});

	it('sends nothing for bytes the plan already holds', async () => {
		const sum = 'f2b0dcd3dd6e44b2d0bdc0c1b3f51ac9e2ad3f0d0f86d22f73ee87d0a2c0f6a6';
		const { createHash } = await import('node:crypto');
		const real = createHash('sha256').update('%PDF-1.7 brief').digest('hex');
		const { calls, options } = setup([sum, real]);
		const out = await attachFiles(options([join(dir, 'brief.pdf')]));
		expect(out[0].already).toBe(true);
		expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
	});

	it('reports a refused file and still sends the others', async () => {
		const { calls, options } = setup();
		const out = await attachFiles(
			options([join(dir, 'credentials.json'), join(dir, 'handover.md')])
		);
		expect(out.find((r) => r.name === 'credentials.json')?.error).toMatch(/secret/);
		expect(out.find((r) => r.name === 'handover.md')?.id).toBe('a-1');
		expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
	});

	it('reads only the pictures the person pasted, newest message by default', async () => {
		const png = (n: number) => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, n]).toString('base64');
		const img = (n: number, media = 'image/png') => ({
			type: 'image',
			source: { type: 'base64', media_type: media, data: png(n) }
		});
		const lines = [
			// The person pastes one picture
			{
				type: 'user',
				imagePasteIds: [1],
				timestamp: '2026-12-10T10:00:00Z',
				message: { role: 'user', content: [img(1), { type: 'text', text: 'see this' }] }
			},
			// The harness copies it as a meta message: not counted
			{ type: 'user', isMeta: true, message: { role: 'user', content: [img(1)] } },
			// The agent's own screenshot comes back as a tool result: not counted
			{
				type: 'user',
				origin: { kind: 'human' },
				message: { role: 'user', content: [{ type: 'tool_result', content: [img(9)] }] }
			},
			// A request copy the harness keeps: not counted
			{ type: 'api-request-blob', message: { role: 'user', content: [img(8)] } },
			// A subagent's message: not counted
			{
				type: 'user',
				isSidechain: true,
				imagePasteIds: [5],
				message: { role: 'user', content: [img(7)] }
			},
			// The newest message has two pictures, one of a type that is not kept
			{
				type: 'user',
				origin: { kind: 'human' },
				timestamp: '2026-12-10T11:30:00Z',
				message: { role: 'user', content: [img(2), img(3, 'image/jpeg'), img(4, 'image/tiff')] }
			}
		];
		const file = join(dir, 'conversation.jsonl');
		writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n');
		const { pastedImages, attachPasted } = await import('./attach.js');
		const all = await pastedImages(file);
		expect(all.map((p) => [p.prompt, p.ext, p.bytes[8]])).toEqual([
			[1, 'png', 1],
			[2, 'png', 2],
			[2, 'jpg', 3]
		]);
		const { calls, options } = setup();
		const out = await attachPasted({ ...options([]), transcript: file, configDir: dir });
		expect(out.map((r) => r.name)).toEqual([
			'pasted-20261210-1130-1.png',
			'pasted-20261210-1130-2.jpg'
		]);
		const posts = calls.filter((c) => c.method === 'POST');
		expect(new URL(posts[0].url).searchParams.get('kind')).toBe('image');
		expect(new URL(posts[0].url).searchParams.get('caption')).toMatch(/^Pasted picture 1/);
		const every = await attachPasted({
			...setup().options([]),
			transcript: file,
			configDir: dir,
			all: true
		});
		expect(every).toHaveLength(3);
		await expect(
			attachPasted({ ...setup().options([]), session: 's_unknown', configDir: dir })
		).rejects.toThrow(/Say which conversation/);
	});

	it('pulls files into a folder outside a repo, checked against their checksums, never sending the token to the link', async () => {
		const { createHash } = await import('node:crypto');
		const { pullFiles, pullable, redactLink } = await import('./attach.js');
		const good = new TextEncoder().encode('handover text');
		const sum = createHash('sha256').update(good).digest('hex');
		const out = join(dir, 'pulled');
		mkdirSync(out, { recursive: true });
		const seen: { url: string; auth: string | null }[] = [];
		const rows = [
			{ id: 'aaaaaaaa-1', filename: 'handover.md', checksum: sum, kind: 'handover' },
			{ id: 'bbbbbbbb-2', filename: 'shot.png', checksum: 'other', kind: 'image' },
			{ id: 'cccccccc-3', filename: 'old.html', checksum: sum, kind: 'handover' }
		];
		const fetch = async (url: string, init?: RequestInit) => {
			seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
			if (url.endsWith('/attachments')) return json(rows);
			if (url.includes('/attachments/aaaaaaaa-1/link'))
				return json({ url: 'https://board.test/api/v1/files/k1?exp=1&sig=SECRET' });
			if (url.includes('/attachments/cccccccc-3/link'))
				return json({ url: 'https://board.test/acme/attachment/cccccccc-3' });
			return new Response(good);
		};
		const base = {
			server: 'https://board.test',
			org: 'acme',
			token: 'afb_token',
			item: 'AFB-1',
			fetch,
			wait: async () => undefined
		};
		const got = await pullFiles({ ...base, dir: out, kind: 'handover' });
		expect(got[0].path).toBe(join(out, 'aaaaaaaa-handover.md'));
		expect(got[1].error).toMatch(/not served as a download/);
		expect(seen.find((s) => s.url.includes('/files/k1'))?.auth).toBeNull();
		// The same bytes again are reported, not written twice
		expect((await pullFiles({ ...base, dir: out, kind: 'handover' }))[0].already).toBe(true);
		expect(pullable('https://evil.test/acme/attachment/x', 'https://board.test')).toBe(false);
		expect(pullable('http://storage.test/x?sig=1', 'https://board.test')).toBe(false);
		expect(redactLink('https://b/api/v1/files/k?exp=1&sig=abc')).not.toContain('abc');
		const repo = join(dir, 'repo');
		await expect(pullFiles({ ...base, dir: repo })).rejects.toThrow(/git repository/);
	});

	it('keeps the request id stable for the same bytes and refuses labels over the limits', async () => {
		const b = new TextEncoder().encode('same');
		expect(uploadKey('AFB-1', b, 'a.md', 'file')).toBe(uploadKey('AFB-1', b, 'a.md', 'file'));
		expect(uploadKey('AFB-1', b, 'a.md', 'file')).not.toBe(uploadKey('AFB-1', b, 'b.md', 'file'));
		// A later run is a new request, so a file trashed and attached again is stored again
		expect(uploadKey('AFB-1', b, 'a.md', 'file', 'run-1')).not.toBe(
			uploadKey('AFB-1', b, 'a.md', 'file', 'run-2')
		);
		expect(uploadKey('AFB-1', b, 'a.md', 'file', 'run-1')).toMatch(/^[A-Za-z0-9._:-]{8,80}$/);
		expect(captionOf(undefined, 'x'.repeat(300))).toHaveLength(200);
		const { options } = setup();
		await expect(
			attachFiles(options([join(dir, 'handover.md')], { kind: 'k'.repeat(41) }))
		).rejects.toThrow(/--kind/);
	});
});
