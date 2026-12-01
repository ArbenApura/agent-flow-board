// THE REPORT COMMANDS (AFB-20261128-1144): A FOLDER INSIDE A REPO IS REFUSED, A REFUSED WORDING STORES NOTHING, AND A BUILD SENDS ONE SAVE
// The board and the printing browser are both stand-ins here; the real browser with the real template is in report.real.test.ts.

// IMPORTED TYPES
import type { ReportOptions, ReportRender, ReportRenderer } from './report.js';
// IMPORTED DEP-MODULES
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { attachReport, buildReport, initReport, renderWarnings } from './report.js';
import { strayFontsOf } from './reportRender.js';

// -- TYPES -- //

type Call = { method: string; path: string; key: string | null; body: string };

// -- CONSTANTS -- //

const SCREEN = '11111111-2222-4333-8444-555555555555';
const DRAFT = {
	spec: { title: 'Reports for every plan', summary: '', date: '28 November 2026', sections: {} },
	sections: [{ title: 'Summary' }, { title: 'What changed' }],
	screens: [
		{ screen: 'item-report-tab', id: SCREEN, mime: 'image/png' },
		{ screen: '../escape', id: SCREEN, mime: 'image/png' }
	]
};
const RENDER: ReportRender = {
	pdf: new Uint8Array(Buffer.from('%PDF-1.7 sample')),
	pages: [new Uint8Array([0xff, 0xd8, 0xff, 1]), new Uint8Array([0xff, 0xd8, 0xff, 2])],
	contactSheet: new Uint8Array([0xff, 0xd8, 0xff, 9]),
	layout: {
		pages: 2,
		wide: 0,
		overflow: 0,
		broken: 0,
		fonts: [],
		cut: 0,
		warnings: [],
		errors: []
	},
	strayFonts: []
};

// -- FUNCTIONS -- //

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the report commands', () => {
	let dir = '';
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'afb-report-'));
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	/** A stand-in board: it answers by path and keeps what it was asked. */
	const setup = (answers: Record<string, () => Response> = {}) => {
		const calls: Call[] = [];
		const options: ReportOptions = {
			server: 'https://board.test',
			org: 'acme',
			token: 'afb_token',
			item: 'AFB-20261128-1144',
			log: () => undefined,
			wait: async () => undefined,
			fetch: async (url, init) => {
				const u = new URL(url);
				const path = u.pathname.replace('/api/v1/orgs/acme', '');
				calls.push({
					method: String(init?.method),
					path: path + u.search,
					key: new Headers(init?.headers).get('idempotency-key'),
					body: typeof init?.body === 'string' ? init.body : ''
				});
				const by = `${init?.method} ${path}`;
				if (answers[by]) return answers[by]();
				if (by === 'GET /report/draft') return json(DRAFT);
				if (by === 'GET /report/picture')
					return json({ mime: 'image/png', base64: Buffer.from('picture').toString('base64') });
				if (by === 'POST /report/html')
					return json({
						ok: true,
						html: '<p>x</p>',
						layout: '() => ({})',
						pictures: [SCREEN],
						maxPages: 20
					});
				if (by === 'PUT /report')
					return json({
						report: { pages: 2, bytes: 15 },
						tab: 'https://board.test/acme/AFB/AFB-20261128-1144?tab=report'
					});
				return json({ error: { message: 'Not found' } }, 404);
			}
		};
		return { calls, options };
	};
	const specFile = (name = 'report.json') => {
		const folder = mkdtempSync(join(dir, 'build-'));
		const file = join(folder, name);
		writeFileSync(file, JSON.stringify(DRAFT.spec));
		return file;
	};
	const render: ReportRenderer = async () => RENDER;

	it('refuses to run with no sign in or no plan', async () => {
		const s = setup();
		await expect(initReport({ ...s.options, token: '', dir })).rejects.toThrow(/Not signed in/);
		await expect(initReport({ ...s.options, item: '', dir })).rejects.toThrow(/--item/);
		expect(s.calls).toHaveLength(0);
	});

	it('refuses a folder inside a repository before any call is made', async () => {
		const repo = join(dir, 'repo');
		mkdirSync(join(repo, '.git'), { recursive: true });
		const s = setup();
		await expect(initReport({ ...s.options, dir: join(repo, 'scratch') })).rejects.toThrow(
			/inside a git repository/
		);
		expect(s.calls).toHaveLength(0);
		expect(existsSync(join(repo, 'scratch'))).toBe(false);
	});

	it('writes the draft and the pictures of the plan, and never a file named by a path', async () => {
		const out = join(dir, 'scratch');
		const s = setup();
		const made = await initReport({ ...s.options, dir: out });
		expect(JSON.parse(readFileSync(made.file, 'utf8'))).toEqual(DRAFT.spec);
		expect(made.sections).toEqual(['Summary', 'What changed']);
		// The screen whose name is a path is skipped, so nothing is written outside the folder
		expect(made.pictures).toEqual([
			{ screen: 'item-report-tab', file: join(out, 'item-report-tab.png') }
		]);
		expect(readFileSync(made.pictures[0].file, 'utf8')).toBe('picture');
		expect(s.calls.map((c) => c.path.split('?')[0])).toEqual(['/report/draft', '/report/picture']);
	});

	it('answers the refusals of the board and saves nothing', async () => {
		const s = setup({
			'POST /report/html': () => json({ ok: false, refusals: ['Summary, block 1: "step 1.2".'] })
		});
		let rendered = false;
		const built = await buildReport({
			...s.options,
			file: specFile(),
			render: async () => {
				rendered = true;
				return RENDER;
			}
		});
		expect(built).toEqual({ ok: false, refusals: ['Summary, block 1: "step 1.2".'] });
		expect(rendered).toBe(false);
		expect(s.calls.some((c) => c.method === 'PUT')).toBe(false);
	});

	it('prints the report and saves it in one call with a stable request id', async () => {
		const file = specFile();
		const s = setup();
		const built = await buildReport({ ...s.options, file, render });
		expect(built).toMatchObject({
			ok: true,
			pages: 2,
			warnings: [],
			tab: 'https://board.test/acme/AFB/AFB-20261128-1144?tab=report'
		});
		const saves = s.calls.filter((c) => c.method === 'PUT');
		expect(saves).toHaveLength(1);
		expect(saves[0].key).toMatch(/^report-[0-9a-f]{48}$/);
		const sent = JSON.parse(saves[0].body) as { spec: unknown; pdf: string; pages: string[] };
		expect(sent.spec).toEqual(DRAFT.spec);
		expect(Buffer.from(sent.pdf, 'base64').toString()).toBe('%PDF-1.7 sample');
		expect(sent.pages).toHaveLength(2);
		// The PDF and the contact sheet stay beside the spec for the one look a warning asks for
		if (!built.ok) return;
		expect(readFileSync(built.pdf, 'utf8')).toBe('%PDF-1.7 sample');
		expect(built.contactSheet && existsSync(built.contactSheet)).toBe(true);
		// The same build again is the same request
		const again = setup();
		await buildReport({ ...again.options, file, render });
		expect(again.calls.find((c) => c.method === 'PUT')?.key).toBe(saves[0].key);
	});

	it('hands the page only the pictures the board named', async () => {
		const s = setup();
		let other: unknown = null;
		await buildReport({
			...s.options,
			file: specFile(),
			render: async (o) => {
				await o.picture(SCREEN);
				try {
					await o.picture('99999999-2222-4333-8444-555555555555');
				} catch (e) {
					other = e;
				}
				return RENDER;
			}
		});
		expect(String(other)).toMatch(/did not name/);
		expect(s.calls.filter((c) => c.path.startsWith('/report/picture'))).toHaveLength(1);
	});

	it('saves nothing when a picture did not load or the report has too many pages', async () => {
		const s = setup();
		await expect(
			buildReport({
				...s.options,
				file: specFile(),
				render: async () => ({ ...RENDER, layout: { ...RENDER.layout, broken: 1 } })
			})
		).rejects.toThrow(/did not load/);
		await expect(
			buildReport({
				...s.options,
				file: specFile(),
				render: async () => ({ ...RENDER, pages: Array(21).fill(RENDER.pages[0]) })
			})
		).rejects.toThrow(/21 pages/);
		expect(s.calls.some((c) => c.method === 'PUT')).toBe(false);
	});

	it('says a failed save out loud and refuses a file that is not a spec', async () => {
		const s = setup({
			'PUT /report': () =>
				json({ error: { code: 'CONFLICT', message: 'Another build was saved.' } }, 409)
		});
		await expect(buildReport({ ...s.options, file: specFile(), render })).rejects.toThrow();
		const bad = join(dir, 'bad.json');
		writeFileSync(bad, '{ not json');
		await expect(buildReport({ ...s.options, file: bad, render })).rejects.toThrow(
			/not valid JSON/
		);
		await expect(
			buildReport({ ...s.options, file: join(dir, 'none.json'), render })
		).rejects.toThrow(/no file/);
		// A spec inside a repository is refused, because the PDF would be written beside it
		const inRepo = join(dir, 'repo-build');
		mkdirSync(join(inRepo, '.git'), { recursive: true });
		writeFileSync(join(inRepo, 'report.json'), JSON.stringify(DRAFT.spec));
		const fresh = setup();
		await expect(
			buildReport({ ...fresh.options, file: join(inRepo, 'report.json'), render })
		).rejects.toThrow(/inside a git repository/);
		expect(fresh.calls).toHaveLength(0);
		expect(existsSync(join(inRepo, 'report.pdf'))).toBe(false);
	});

	it('turns what the page measured into plain warnings, and finds a font that is not the report’s own', () => {
		expect(renderWarnings(RENDER)).toEqual([]);
		const lines = renderWarnings({
			...RENDER,
			layout: {
				pages: 2,
				wide: 1,
				overflow: 2,
				broken: 0,
				fonts: ['Poppins'],
				cut: 1,
				warnings: [],
				errors: []
			},
			strayFonts: ['TimesNewRomanPSMT']
		});
		expect(lines).toHaveLength(5);
		expect(lines[2]).toContain('below the part of a tall picture');
		expect(lines[4]).toContain('TimesNewRomanPSMT');
		const pdf = Buffer.from(
			'/FontName /ABCDEF+Poppins-Regular /FontName /GHIJKL+TimesNewRomanPSMT /FontName /Geist-Mono-SemiBold /FontName /MNOPQR+NunitoSans-ExtraBold'
		);
		expect(strayFontsOf(pdf)).toEqual(['TimesNewRomanPSMT', 'NunitoSans-ExtraBold']);
		// A theme's own family is not a stray font (AFB-20261201-0048)
		expect(strayFontsOf(pdf, ['Nunito Sans'])).toEqual(['TimesNewRomanPSMT']);
	});

	it('attaches a PDF from disk as the raw body, with a request id from the file, and refuses what is not a PDF (AFB-20261201-0048)', async () => {
		const s = setup({
			'PUT /report/attach': () =>
				json({ report: { pages: 3, bytes: 20 }, replaced: null, tab: 'https://board.test/t' })
		});
		const folder = mkdtempSync(join(dir, 'attach-'));
		const file = join(folder, 'checklist.pdf');
		writeFileSync(file, '%PDF-1.7 made elsewhere');
		const made = await attachReport({ ...s.options, file, caption: 'Go-live checklist' });
		expect(made).toEqual({ pages: 3, bytes: 20, replaced: null, tab: 'https://board.test/t' });
		const put = s.calls.find((c) => c.method === 'PUT');
		expect(put?.path).toContain('/report/attach?');
		expect(put?.path).toContain('caption=Go-live+checklist');
		expect(put?.path).not.toContain('replace=');
		expect(put?.key).toMatch(/^report-attach-[0-9a-f]{48}$/);
		const fake = join(folder, 'fake.pdf');
		writeFileSync(fake, '<html>not a pdf</html>');
		await expect(attachReport({ ...s.options, file: fake })).rejects.toThrow(
			/does not start like a PDF/
		);
		await expect(attachReport({ ...s.options, file: join(folder, 'x.txt') })).rejects.toThrow(
			/no file/
		);
	});

	it("prints the board's layout lines first, and saves nothing when a row or a page would be cut (AFB-20261201-0048)", async () => {
		const warned = renderWarnings({
			...RENDER,
			layout: {
				...RENDER.layout,
				warnings: ['Page 2 is 48% empty because the block at x did not fit.']
			}
		});
		expect(warned).toEqual(['Page 2 is 48% empty because the block at x did not fit.']);
		const s = setup();
		await expect(
			buildReport({
				...s.options,
				file: specFile(),
				render: async () => ({
					...RENDER,
					layout: {
						...RENDER.layout,
						overflow: 1,
						errors: ['Row 3 of the table at y is taller than a page.']
					}
				})
			})
		).rejects.toThrow(/cut off, so nothing was saved:\n- Row 3 of the table/);
		expect(s.calls.some((c) => c.method === 'PUT')).toBe(false);
	});
});
