// TABLES THAT SPLIT ACROSS PAGES, PROVED IN A REAL CHROMIUM (AFB-20261201-0048)
// The acceptance sample of the plan: a ten-row table of two columns with 200 characters a cell under three headings, then a
// twenty-row table. It is laid out by the board's own layout function in the bridge's own browser, and the pages are read
// back from the page: no page but the last is more than 35% empty, no heading ends a page, every two-column table starts its
// second column at the same place, a table that goes on repeats its header, and no word is broken in the middle.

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
import { parseReportTheme, themedKit } from '../../../src/lib/report/theme';
import { REPORT_LAYOUT_SOURCE } from '../../../src/lib/report/template.css';
import { ensureBrowser, loadPlaywright } from './inspect/browser.js';
import { acquireBrowser, closeAllBrowsers } from './inspect/browserpool.js';

// -- CONSTANTS -- //

const FONTS = join(process.cwd(), 'static', 'fonts');
const KIT = {
	logo: null,
	accent: '#1f6f5c',
	accentInk: '#ffffff',
	accentSoft: '#e3f2ee',
	accentText: '#17594a',
	byline: 'Prepared by the test team',
	footer: 'Test company'
};
/** A cell of about 200 characters, made of ordinary words. */
const longCell = (n: number) =>
	`Step ${n} was carried out on the day of the move, checked against the agreed list, and signed off by the person responsible for that part of the work before anyone went on to the next step of the plan.`;
const tenRows = (from: number) =>
	Array.from({ length: 10 }, (_, i) => [`Check number ${from + i}`, longCell(from + i)]);

/** The acceptance sample: three headings over two-column tables of long cells, then a twenty-row table. */
function sample(extra = ''): ReportSpecInput {
	return {
		title: 'Go-live checklist',
		summary: 'What was checked before the move to the new system, and what is still open.',
		date: '1 December 2026',
		sections: [
			{
				id: 'before',
				title: 'Before the move',
				blocks: [
					{ type: 'p', text: `Every step below was checked on the day.${extra}` },
					{ type: 'table', headers: ['Check', 'What happened'], rows: tenRows(1) }
				]
			},
			{
				id: 'move',
				title: 'Go-live steps',
				blocks: [{ type: 'table', headers: ['Check', 'What happened'], rows: tenRows(11) }]
			},
			{
				id: 'after',
				title: 'After the move',
				blocks: [
					{ type: 'table', headers: ['Check', 'What happened'], rows: tenRows(21) },
					{
						type: 'status-table',
						rows: Array.from({ length: 20 }, (_, i) => ({
							label: `Point ${i + 1}`,
							status: (['done', 'done-differently', 'not-done', 'open'] as const)[i % 4],
							evidence: 'Seen on the screen and noted in the log.'
						}))
					}
				]
			}
		]
	};
}

/** What the test reads back from the laid-out pages. Runs in the page, so it is plain text. */
const READ_PAGES = `() => {
	const mm = (n) => (n * 96) / 25.4;
	const d = document.body.dataset;
	const usable = mm(Number(d.pageHeight) - Number(d.pageTop) - Number(d.pageBottom));
	return Array.from(document.querySelectorAll('.page')).map((page) => {
		const top = page.getBoundingClientRect().top + mm(Number(d.pageTop));
		const blocks = Array.from(page.children).filter((c) => !c.classList.contains('foot'));
		const last = blocks[blocks.length - 1];
		const bottom = last ? last.getBoundingClientRect().bottom : top;
		return {
			empty: 1 - (bottom - top) / usable,
			lastIsHeading: !!last && last.classList.contains('h'),
			tables: blocks.filter((b) => b.tagName === 'TABLE').map((t) => ({
				header: !!t.tHead && t.tHead.rows.length === 1,
				columns: t.tHead ? t.tHead.rows[0].cells.length : 0,
				first: t.tHead ? Math.round(t.tHead.rows[0].cells[0].getBoundingClientRect().width) : 0,
				rows: t.tBodies[0] ? t.tBodies[0].rows.length : 0,
				firstRow: t.tBodies[0] && t.tBodies[0].rows[0] ? t.tBodies[0].rows[0].cells[0].textContent : ''
			}))
		};
	});
}`;

type PageRead = {
	empty: number;
	lastIsHeading: boolean;
	tables: { header: boolean; columns: number; first: number; rows: number; firstRow: string }[];
};
type LayoutRead = { pages: number; overflow: number; warnings: string[]; errors: string[] };

// -- FUNCTIONS -- //

describe('tables that split across pages, in a real Chromium', { timeout: 240_000 }, () => {
	let server: Server;
	let origin = '';
	let html = '';

	beforeAll(async () => {
		server = createServer((req, res) => {
			if (req.url === '/report/') {
				res.setHeader('content-type', 'text/html; charset=utf-8');
				return res.end(html);
			}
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
		await ensureBrowser(() => undefined);
	});

	afterAll(async () => {
		await closeAllBrowsers().catch(() => undefined);
		await new Promise((resolve) => server.close(resolve));
	});

	/** Lays the sample out in the bridge's browser and reads the pages back. */
	async function layOut(spec: ReportSpecInput): Promise<{ layout: LayoutRead; pages: PageRead[] }> {
		html = reportHtml(parseReportSpec(spec), KIT, {});
		const lease = await acquireBrowser({ hosts: ['127.0.0.1'], dedicated: false });
		try {
			const { chromium } = await loadPlaywright();
			const browser = await chromium.connect(lease.wsEndpoint());
			try {
				const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
				await page.goto(`${origin}/report/`, { waitUntil: 'load' });
				await page.evaluate('document.fonts.ready.then(() => undefined)');
				const layout = (await page.evaluate(`(${REPORT_LAYOUT_SOURCE})()`)) as LayoutRead;
				const pages = (await page.evaluate(`(${READ_PAGES})()`)) as PageRead[];
				// To look at the pages by eye, name a scratch folder outside the repo in REPORT_PROOF_DIR
				const dir = process.env.REPORT_PROOF_DIR;
				if (dir) {
					const boxes = await page.locator('.page').all();
					for (const [i, box] of boxes.entries())
						await box.screenshot({ path: join(dir, `proof-page-${i + 1}.png`) });
				}
				return { layout, pages };
			} finally {
				await browser.close().catch(() => undefined);
			}
		} finally {
			await lease.release();
		}
	}

	it('splits the tables, repeats their headers and leaves no page more than a third empty', async () => {
		const { layout, pages } = await layOut(sample());
		expect(layout.errors).toEqual([]);
		expect(layout.warnings).toEqual([]);
		expect(layout.overflow).toBe(0);
		// No page but the last is more than 35% empty, and no page ends with a heading
		for (const p of pages.slice(0, -1)) {
			expect(p.empty).toBeLessThanOrEqual(0.35);
			expect(p.lastIsHeading).toBe(false);
		}
		const tables = pages.flatMap((p) => p.tables);
		// A table that goes on carries its header again: every part has one
		expect(tables.every((t) => t.header)).toBe(true);
		// At least one table was split across pages: there are more table parts than tables
		expect(tables.length).toBeGreaterThan(4);
		// Every two-column part starts its second column at the same place (30% of the page)
		const firsts = new Set(tables.filter((t) => t.columns === 2).map((t) => t.first));
		expect(firsts.size).toBe(1);
		// Every row is printed once, in order
		const rows = tables.reduce((n, t) => n + t.rows, 0);
		expect(rows).toBe(50);
	});

	it('moves no table to a new page when one sentence is added', async () => {
		const before = await layOut(sample());
		const after = await layOut(
			sample(' One more sentence was added here to see that the tables stay where they are.')
		);
		expect(after.layout.warnings).toEqual([]);
		expect(after.layout.pages - before.layout.pages).toBeLessThanOrEqual(1);
		// The first table still starts on the first page, under its heading
		expect(after.pages[0].tables[0]?.firstRow).toBe('Check number 1');
	});

	it('prints a theme: a light band in its tint, its table header fill, striped rows and square section numbers', async () => {
		const theme = parseReportTheme({
			name: 'Dokoli',
			colours: {
				primary: '#0b57a4',
				accent: '#16a34a',
				ink: '#0b2545',
				tint: '#e6f0fa',
				line: '#d6e2ee'
			},
			header: { style: 'light-hero', rule: 'gradient' },
			sectionNumber: { shape: 'square', fill: 'primary' },
			table: { headerFill: 'primary', headerInk: '#ffffff', zebra: true, radius: 0 }
		});
		html = reportHtml(parseReportSpec(sample()), themedKit(KIT, theme, {}, null), {});
		const lease = await acquireBrowser({ hosts: ['127.0.0.1'], dedicated: false });
		try {
			const { chromium } = await loadPlaywright();
			const browser = await chromium.connect(lease.wsEndpoint());
			try {
				const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
				await page.goto(`${origin}/report/`, { waitUntil: 'load' });
				await page.evaluate('document.fonts.ready.then(() => undefined)');
				const layout = (await page.evaluate(`(${REPORT_LAYOUT_SOURCE})()`)) as LayoutRead;
				expect(layout.errors).toEqual([]);
				const seen = (await page.evaluate(`(() => {
					const css = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : null; };
					return {
						band: css('.band', 'backgroundColor'),
						title: css('.band h1', 'color'),
						th: css('th', 'backgroundColor'),
						zebra: css('tbody tr:nth-child(2) td', 'backgroundColor'),
						num: css('h2.h .num', 'backgroundColor'),
						rule: getComputedStyle(document.querySelector('.band'), '::after').backgroundImage
					};
				})()`)) as Record<string, string>;
				expect(seen.band).toBe('rgb(230, 240, 250)');
				expect(seen.title).toBe('rgb(11, 37, 69)');
				expect(seen.th).toBe('rgb(11, 87, 164)');
				expect(seen.zebra).toBe('rgb(230, 240, 250)');
				expect(seen.num).toBe('rgb(11, 87, 164)');
				expect(seen.rule).toContain('linear-gradient');
			} finally {
				await browser.close().catch(() => undefined);
			}
		} finally {
			await lease.release();
		}
	});

	it('warns about a column narrower than its longest word', async () => {
		const { layout } = await layOut({
			title: 'Narrow',
			summary: 'A table with a very narrow column.',
			date: '1 December 2026',
			sections: [
				{
					id: 'narrow',
					title: 'Narrow',
					blocks: [
						{
							type: 'table',
							headers: ['Name', 'Status', 'Note'],
							widths: [45, 4, 51],
							rows: [['One', 'Differently', 'A note']]
						}
					]
				}
			]
		});
		expect(layout.warnings.join('\n')).toMatch(/narrower than its longest word \(column 2/);
	});
});
