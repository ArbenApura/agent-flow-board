// A REPORT PRINTED WITH A REAL CHROMIUM FROM THE BOARD'S REAL TEMPLATE (AFB-20261128-1144)
// A small server stands in for the board: it serves the font files of this repo under /fonts/ and nothing else. The HTML and
// the layout function are the board's own (src/lib/report), so this proves the two halves fit: the fonts load from the board's
// origin, the figure picture comes from this process, the pages are laid out, and the PDF and the page pictures come out.

// IMPORTED TYPES
import type { ReportSpecInput } from '../../../src/lib/report/spec';
// IMPORTED DEP-MODULES
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { reportHtml } from '../../../src/lib/report/html';
import { parseReportSpec } from '../../../src/lib/report/spec';
import { REPORT_LAYOUT_SOURCE } from '../../../src/lib/report/template.css';
import { closeAllBrowsers } from './inspect/browserpool.js';
import { renderReport } from './reportRender.js';

// -- CONSTANTS -- //

const FONTS = join(process.cwd(), 'static', 'fonts');
const SCREEN = '11111111-2222-4333-8444-555555555555';
/** The smallest PNG there is: one pixel. */
const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64'
);
const paragraph = {
	type: 'p' as const,
	text: 'The update changes how a report is prepared. A reader sees one short document with the result of the work, in plain words.'
};
const spec: ReportSpecInput = {
	title: 'Reports for every plan',
	summary: 'One short document with the result of the work.',
	date: '28 November 2026',
	sections: {
		summary: [
			paragraph,
			{
				type: 'before-now',
				rows: Array.from({ length: 12 }, (_, i) => ({
					detail: `Setting ${i + 1}`,
					before: 'Old value',
					now: 'New value'
				}))
			}
		],
		changed: Array(8).fill(paragraph),
		looks: [
			{
				type: 'figure',
				screen: 'item-report-tab',
				caption: 'The new tab',
				marks: [{ n: 1, x: 10, y: 10, w: 40, h: 40, label: 'The download button' }]
			}
		],
		checked: Array(6).fill(paragraph),
		notes: [{ type: 'callout', title: 'Good to know', text: 'A report is made only when asked.' }]
	}
};

// -- FUNCTIONS -- //

describe('a report printed with a real Chromium', { timeout: 240_000 }, () => {
	let server: Server;
	let origin = '';
	const asked: string[] = [];

	beforeAll(async () => {
		server = createServer((req, res) => {
			asked.push(req.url ?? '');
			const name = (req.url ?? '').replace(/^\/fonts\//, '');
			const file = join(FONTS, name);
			if (!req.url?.startsWith('/fonts/') || !/^[\w.-]+\.woff2$/.test(name) || !existsSync(file)) {
				res.statusCode = 404;
				return res.end();
			}
			res.setHeader('content-type', 'font/woff2');
			res.end(readFileSync(file));
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
	});

	afterAll(async () => {
		await closeAllBrowsers().catch(() => undefined);
		await new Promise((resolve) => server.close(resolve));
	});

	it('loads the fonts from the board, lays the pages out and answers a PDF with a picture of each page', async () => {
		const html = reportHtml(
			parseReportSpec(spec),
			{
				logo: null,
				accent: '#1f6f5c',
				accentInk: '#ffffff',
				accentSoft: '#e3f2ee',
				accentText: '#17594a',
				byline: 'Prepared by the test team',
				footer: 'Test company'
			},
			{ 'item-report-tab': { id: SCREEN } }
		);
		const pictures: string[] = [];
		const out = await renderReport({
			server: origin,
			html,
			layout: REPORT_LAYOUT_SOURCE,
			log: () => undefined,
			picture: async (id) => {
				pictures.push(id);
				return { bytes: new Uint8Array(PIXEL), mime: 'image/png' };
			}
		});
		expect(Buffer.from(out.pdf.subarray(0, 5)).toString()).toBe('%PDF-');
		expect(out.layout.pages).toBeGreaterThanOrEqual(2);
		expect(out.pages).toHaveLength(out.layout.pages);
		for (const p of out.pages) {
			expect([p[0], p[1], p[2]]).toEqual([0xff, 0xd8, 0xff]);
			expect(p.byteLength).toBeLessThanOrEqual(1024 * 1024);
		}
		expect(out.layout).toMatchObject({ wide: 0, overflow: 0, broken: 0, fonts: [], cut: 0 });
		// The three families are in the PDF and no fallback font is
		expect(out.strayFonts).toEqual([]);
		expect(pictures).toEqual([SCREEN]);
		// The page asked the board for font files only: its own HTML and its picture never reached the network
		expect(asked.length).toBeGreaterThan(0);
		expect(asked.every((u) => u.startsWith('/fonts/'))).toBe(true);
		expect(out.contactSheet?.byteLength).toBeGreaterThan(1000);
	});

	it('loads a theme font through the bridge, never from the network, and embeds it (AFB-20261201-0048)', async () => {
		const ASSET = '99999999-2222-4333-8444-555555555555';
		const base = reportHtml(
			parseReportSpec({
				title: 'A themed report',
				summary: 'The heading font comes from the project theme.',
				date: '1 December 2026',
				sections: [{ id: 'one', title: 'One', blocks: [{ type: 'p', text: 'Plain words.' }] }]
			}),
			{
				logo: null,
				accent: '#1f6f5c',
				accentInk: '#ffffff',
				accentSoft: '#e3f2ee',
				accentText: '#17594a',
				byline: '',
				footer: ''
			},
			{}
		);
		// The theme's font face points at the page's own assets path, which only the bridge answers
		const html = base.replace(
			'</style>',
			`@font-face{font-family:'Proof Mono';src:url('assets/${ASSET}') format('woff2');font-display:block}h1,h2.h{font-family:'Proof Mono'}</style>`
		);
		const assets: string[] = [];
		asked.length = 0;
		const out = await renderReport({
			server: origin,
			html,
			layout: REPORT_LAYOUT_SOURCE,
			log: () => undefined,
			picture: async () => {
				throw new Error('No picture in this report');
			},
			asset: async (id) => {
				assets.push(id);
				return {
					bytes: new Uint8Array(readFileSync(join(FONTS, 'geist-mono-latin-wght-normal.woff2'))),
					mime: 'font/woff2'
				};
			},
			families: ['Proof Mono']
		});
		expect(assets).toEqual([ASSET]);
		// The asset never reached the network: the page asked the board for its own font files only
		expect(asked.every((u) => u.startsWith('/fonts/'))).toBe(true);
		expect(out.layout.fonts).toEqual([]);
		expect(out.strayFonts).toEqual([]);
		// The face the page loaded through the bridge is in the PDF
		expect(Buffer.from(out.pdf).toString('latin1')).toMatch(/\/FontName\s*\/[A-Z]{6}\+Geist/);
	});
});
