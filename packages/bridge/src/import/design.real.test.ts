// A HANDED-OVER DESIGN IN A REAL BROWSER (AFB-20261228-0205): READ, TRIED, PROVED AND COMPARED WITH A PAGE BUILT WITH OTHER MARKUP
// The two pages below look the same and share no markup, so a clean comparison means the pairing works, and each planted difference
// must be named on its own line.

// IMPORTED TYPES
import type { Browser } from 'playwright-core';
import type { PageList } from '../inspect/collect.js';
// IMPORTED DEP-MODULES
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { loadPlaywright } from '../inspect/browser.js';
import { keysOf, labelOf } from '../inspect/collect.js';
import { compareLists } from '../inspect/compare.js';
import { designLines, listed } from './lines.js';
import { enterState, openDesign, readPage } from './pages.js';
import { proveBoard } from './proof.js';
import { findStates, hiddenBlocks } from './states.js';

// -- CONSTANTS -- //

const BROWSERS =
	process.env.PLAYWRIGHT_BROWSERS_PATH ??
	(process.platform === 'win32'
		? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright')
		: process.platform === 'darwin'
			? join(homedir(), 'Library', 'Caches', 'ms-playwright')
			: join(homedir(), '.cache', 'ms-playwright'));
const HAS_BROWSER =
	existsSync(BROWSERS) && readdirSync(BROWSERS).some((d) => d.startsWith('chromium'));

const row = (hotel: string, rate: string) =>
	`<tr><td>${hotel}</td><td>${rate}</td><td>Loaded</td></tr>`;
const DESIGN = `<!doctype html><html><head><style>
body{margin:0;font:14px/20px Arial;color:rgb(17,24,39)}main{padding:24px;width:800px}
h1{margin:0;font-size:24px;line-height:30px}.card{margin-top:16px;padding:12px;border:1px solid rgb(200,200,200);border-radius:8px;background:rgb(250,250,250)}
button{font:600 14px/20px Arial;padding:9px 15px;border:1px solid rgb(0,0,0);border-radius:8px;background:rgb(255,255,255);color:rgb(0,0,0)}
table{border-collapse:collapse;width:600px;margin-top:16px;table-layout:fixed}td,th{text-align:left;padding:8px 0;border-bottom:1px solid rgb(220,220,220);font-weight:400}
.bar{display:flex;gap:8px;margin-top:16px}#d{position:fixed;left:200px;top:200px;width:300px;background:rgb(255,255,255);border:1px solid rgb(0,0,0);padding:16px}
</style></head><body><main><h1>Hotel <span>rates</span></h1><section class="card"><p style="margin:0">Rates are due <b>soon</b></p></section>
<div class="bar"><button onclick="document.getElementById('d').hidden=false">Send reminder</button><button>Download</button></div>
<table><tr><th>Hotel</th><th>Rate</th><th>Status</th></tr>${row('Dockside Hotel', 'GBP 188')}${row('Quarry Hotel', 'GBP 120')}${row('Mill Hotel', 'GBP 99')}</table>
<div id="d" role="dialog" aria-label="Reminder" hidden><h2 style="margin:0;font-size:18px;line-height:24px">Remind the hotels</h2></div></main></body></html>`;
/** The same screen written another way: other tags, flex centring instead of padding, a line on the row, other data. */
const BUILT = `<!doctype html><html><head><style>
*{box-sizing:border-box}body{margin:0;font-family:Arial;font-size:14px;line-height:20px;color:oklch(0.21 0.034 264.665)}
</style></head><body><div style="padding:24px"><div style="width:800px;color:rgb(17,24,39)"><div role="heading" style="font-size:24px;font-weight:700;line-height:30px">Hotel rates</div>
<div style="margin-top:16px;width:826px;padding:12px;border:1px solid rgb(200,200,200);border-radius:8px;background:rgb(250,250,250);width:800px"><div><div><span>Rates are due <strong>soon</strong></span></div></div></div>
<div style="display:flex;margin-top:16px"><a href="#" style="display:inline-flex;align-items:center;justify-content:center;height:40px;padding:0 15px;margin-right:8px;font-weight:600;color:rgb(0,0,0);text-decoration:none;border:1px solid rgb(0,0,0);border-radius:8px;background:rgb(255,255,255)">Send reminder</a>
<button style="height:40px;font:600 14px/20px Arial;padding:0 15px;color:rgb(0,0,0);border:1px solid rgb(0,0,0);border-radius:8px;background:rgb(255,255,255)">Download</button></div>
<table style="border-collapse:collapse;width:600px;margin-top:16px;table-layout:fixed"><thead><tr style="border-bottom:1px solid rgb(220,220,220);text-align:left">${['Hotel', 'Rate', 'Status'].map((h) => `<th style="padding:8px 0;font-weight:400"><span>${h}</span></th>`).join('')}</tr></thead><tbody>
${['A Hotel With A Longer Name', 'Second Hotel', 'Third Hotel', 'Fourth'].map((h, i) => `<tr style="border-bottom:1px solid rgb(220,220,220)"><td style="padding:8px 0"><span>${h}</span></td><td style="padding:8px 0"><span>GBP ${i + 200}</span></td><td style="padding:8px 0"><span>Loaded</span></td></tr>`).join('')}</tbody></table></div></div></body></html>`;

let browser: Browser;
const read = async (html: string, change = '') => {
	const d = await openDesign(browser, { html, sandboxed: false, width: 1000, height: 800 });
	try {
		if (change) await d.page.evaluate(change);
		return await readPage(d.page);
	} finally {
		await d.close();
	}
};
const words = (l: PageList) => l.nodes.filter((n) => n.kind !== 'region').map(labelOf);

describe.skipIf(!HAS_BROWSER)('a handed-over design in a real browser', () => {
	beforeAll(async () => {
		process.env.PLAYWRIGHT_BROWSERS_PATH = BROWSERS;
		const { chromium } = await loadPlaywright();
		browser = (await chromium.launch({ headless: true })) as unknown as Browser;
	}, 60_000);
	afterAll(async () => {
		await browser?.close();
	});

	it('lists what is on show: a line of parts once, one example of a row, and what CSS and shadow roots draw', async () => {
		const l = await read(DESIGN);
		expect(words(l)).toEqual([
			'Hotel rates',
			'Rates are due soon',
			'Send reminder',
			'Download',
			'Hotel',
			'Rate',
			'Status',
			'Dockside Hotel',
			'GBP 188',
			'Loaded'
		]);
		expect(l.folded).toBe(2);
		expect(l.nodes.find((n) => n.text === 'GBP 188')?.sample).toBe(true);
		expect(l.nodes.find((n) => n.text === 'Loaded')?.sample).toBe(false);
		const odd = await read(
			`<body><p style="display:none">hidden</p><p class="a">Due</p><style>.a::before{content:"New: "}</style><input placeholder="Search" aria-label="Find a hotel"><canvas width="50" height="50" aria-label="Chart"></canvas><div id="s"></div><script>document.getElementById('s').attachShadow({mode:'open'}).innerHTML='<b>In the shadow</b>'</script></body>`
		);
		expect(words(odd)).toEqual(['New: Due', 'Find a hotel', 'Chart', 'In the shadow']);
		expect(odd.nodes.find((n) => n.kind === 'unread')?.name).toBe('Chart');
	}, 30_000);

	it('leaves nothing on show out: dots, hairlines, painted marks, and rows that look different', async () => {
		const pill = (word: string, color: string) =>
			`<tr><td>Hotel ${word}</td><td><span style="display:inline-block;padding:2px 8px;background:${color}">${word}</span></td></tr>`;
		const html = `<body style="margin:0"><style>.tab::after{content:"";position:absolute;left:0;bottom:0;width:40px;height:2px;background:red}</style>
			<i id="dot" style="display:block;width:8px;height:8px;background:green"></i><div id="rule" style="height:1px;background:gray"></div>
			<p class="tab" style="position:relative">Overview</p>
			<table>${pill('Paid', 'green')}${pill('Paid', 'green')}${pill('Overdue', 'red')}${pill('Paid', 'green')}</table></body>`;
		const design = await read(html);
		const lines = listed(design.nodes);
		expect(
			lines.filter((n) => n.kind === 'region' && !n.row && n.drawn).map((n) => [n.box.w, n.box.h])
		).toEqual([
			[8, 8],
			[1000, 1]
		]);
		expect(lines.filter((n) => n.kind === 'unread').map((n) => n.name)).toEqual([
			'a mark painted by the style sheet at "Overview"'
		]);
		// One example of each look: the green row and the red one
		expect(design.folded).toBe(2);
		expect(lines.map((n) => n.text)).toEqual(expect.arrayContaining(['Paid', 'Overdue']));
		const same = compareLists({ board: 'b', design, page: design });
		expect(same.results.filter((r) => !r.ok).map((r) => r.diffs)).toEqual([
			['cannot be read by the comparison']
		]);
		for (const [js, says] of [
			["document.getElementById('dot').remove()", /not found/],
			["document.getElementById('dot').style.background='red'", /background/],
			["document.getElementById('rule').remove()", /not found/]
		] as const) {
			const r = compareLists({ board: 'b', design, page: await read(html, js) });
			expect(r.results.flatMap((x) => x.diffs).join(' | '), js).toMatch(says);
		}
	}, 60_000);

	it('finds columns in another order though the data is real, and reads a part of a page alone', async () => {
		const table = (order: number[], data: string[][]) =>
			`<body><header><p>Top</p></header><main><table>${[['Hotel', 'Date', 'Total'], ...data].map((r) => `<tr>${order.map((i) => `<td>${r[i]}</td>`).join('')}</tr>`).join('')}</table></main></body>`;
		const design = await read(
			table(
				[0, 1, 2],
				[
					['A', '1 May', '5'],
					['B', '2 May', '6'],
					['C', '3 May', '7']
				]
			)
		);
		const real = [
			['Long hotel name', '9 June', '1,500'],
			['Other', '8 June', '20'],
			['Third', '7 June', '30']
		];
		const right = compareLists({ board: 'b', design, page: await read(table([0, 1, 2], real)) });
		expect(right.results.filter((r) => !r.ok).map((r) => r.diffs)).toEqual([]);
		const wrong = compareLists({ board: 'b', design, page: await read(table([2, 0, 1], real)) });
		expect(wrong.results.flatMap((r) => r.diffs).join(' | ')).toMatch(/stands left of/);
		const d = await openDesign(browser, {
			html: table([0, 1, 2], real),
			sandboxed: false,
			width: 1000,
			height: 800
		});
		try {
			const page = await readPage(d.page, 'main');
			const part = compareLists({ board: 'b', design, page, within: 'main' });
			// Only the header, its box and its words, is outside the part that was read
			expect(part.results.filter((r) => !r.ok).flatMap((r) => r.diffs)).toEqual([
				'no such box in the built page',
				'not found in the built page'
			]);
		} finally {
			await d.close();
		}
	}, 60_000);

	it('names the hidden parts of a plain page that no state showed', async () => {
		const html =
			'<body><p>On show</p><dialog><p>Delete the hotel?</p></dialog><div style="display:none">on show</div><template><p>A late row</p></template></body>';
		const hidden = await hiddenBlocks(browser, {
			html,
			width: 1000,
			height: 800,
			shown: new Set(),
			words: new Set(['on show'])
		});
		expect(hidden.map((h) => h.words)).toEqual(['Delete the hotel?', 'A late row']);
	}, 30_000);

	it('lets a design reach nothing on this computer', async () => {
		let reached = 0;
		const server = createServer((_, res) => {
			reached++;
			res.end();
		});
		server.on('upgrade', (_, socket) => {
			reached++;
			socket.destroy();
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const port = (server.address() as { port: number }).port;
		try {
			await read(
				`<body><p>Hi</p><script>try{new WebSocket('ws://127.0.0.1:${port}')}catch{}fetch('http://127.0.0.1:${port}/').catch(()=>{});new Image().src='http://127.0.0.1:${port}/x.png'</script></body>`
			);
			await new Promise((r) => setTimeout(r, 500));
			expect(reached).toBe(0);
		} finally {
			server.close();
		}
	}, 30_000);

	it('finds a dialog by trying the buttons, and lists only what it adds', async () => {
		const found = await findStates(browser, {
			html: DESIGN,
			width: 1000,
			height: 800,
			settings: {},
			maxStates: 10,
			workers: 3,
			maxTries: 20,
			log: () => undefined
		});
		expect(found.states.map((s) => [s.name, s.proof])).toEqual([
			['default', ''],
			['send-reminder', 'Remind the hotels']
		]);
		const same = await proveBoard(browser, {
			original: DESIGN,
			prepared: DESIGN.replace('</style>', '</style><!-- x -->'),
			states: found.states,
			widths: [1000, 400],
			height: 800,
			workers: 3
		});
		// The inline handler and the inline style are what the board allows, so both pages do the same
		expect(same.problems).toEqual([]);
		expect(same.pages).toBe(4);
		const lines = designLines({
			board: 'b',
			title: 'Rates',
			states: found.states,
			widths: [1000, 400],
			lists: same.lists,
			hidden: [{ when: 'late', words: 'Too late' }]
		});
		expect(new Set(lines.map((l) => l.key)).size).toBe(lines.length);
		expect(lines.filter((l) => l.shownIn[0] === 'send-reminder').map((l) => l.text)).toEqual([
			'Dialog "Reminder" around "Remind the hotels"',
			'Remind the hotels'
		]);
		expect(lines.at(-1)).toMatchObject({
			class: 'unchecked',
			text: 'No state showed this part (when late): Too late'
		});
	}, 60_000);

	it('stops a publish for one difference, a script the board refuses, or a state that does not open', async () => {
		const run = (prepared: string, proof = '') =>
			proveBoard(browser, {
				original: DESIGN,
				prepared,
				states: [{ name: 'default', actions: [], proof }],
				widths: [1000],
				height: 800,
				workers: 1
			});
		expect(
			(await run(DESIGN.replace('font-size:24px', 'font-size:23px'))).problems[0].what
		).toMatch(/Hotel rates/);
		expect(
			(await run(DESIGN.replace('</body>', '<script>new Function("1")()</script></body>')))
				.problems[0].what
		).toMatch(/fails/);
		expect((await run('<body></body>')).ok).toBe(false);
		const lost = await run(DESIGN, 'Not on the page');
		expect(lost.unopened[0].what).toMatch(/proof text/);
		expect(lost.lists.size).toBe(0);
	}, 60_000);

	it('says why a state cannot be opened', async () => {
		const d = await openDesign(browser, {
			html: DESIGN,
			sandboxed: true,
			width: 1000,
			height: 800
		});
		try {
			expect(
				await enterState(d.page, {
					name: 'x',
					actions: [{ do: 'click', target: 'button|Nothing|1' }],
					proof: ''
				})
			).toMatch(/nothing on the page/);
			expect(
				await enterState(d.page, { name: 'x', settings: { stage: 'a' }, actions: [], proof: '' })
			).toMatch(/no settings/);
		} finally {
			await d.close();
		}
	}, 30_000);

	it('finds no difference in the same screen written another way, with other data', async () => {
		const r = compareLists({ board: 'b', design: await read(DESIGN), page: await read(BUILT) });
		expect(r.results.filter((x) => !x.ok).map((x) => x.diffs)).toEqual([]);
		expect(r.extras).toEqual([]);
		expect(r.results.filter((x) => x.sample).length).toBe(2);
	}, 30_000);

	it('names each planted difference on its own line, and a thing only the page shows', async () => {
		const design = await read(DESIGN);
		const keys = keysOf('b', design.nodes);
		const at = (js: string) =>
			`(()=>{const by=(t)=>[...document.querySelectorAll('body *')].find(e=>!e.children.length&&e.textContent.trim()===t);${js}})()`;
		const cases: [string, string, RegExp][] = [
			["by('Download').textContent='Export'", 'Download', /reads "Export"/],
			["by('Hotel rates').style.fontWeight='500'", 'Hotel rates', /weight is 500/],
			["by('Hotel rates').style.color='rgb(9,9,9)'", 'Hotel rates', /colour is rgb\(9, 9, 9\)/],
			["by('Hotel rates').style.letterSpacing='1px'", 'Hotel rates', /letter spacing/],
			["by('Hotel rates').style.textTransform='uppercase'", 'Hotel rates', /HOTEL RATES/],
			[
				"by('soon').style.textDecoration='underline'",
				'Rates are due soon',
				/decoration is underline.*soon/
			],
			["by('Download').style.width='200px'", 'Download', /is 200px wide/],
			["by('Download').style.boxShadow='0 1px 2px rgb(0,0,0)'", 'Download', /shadow/],
			["by('Download').parentElement.style.gap='20px'", 'Download', /is 28px from "Send reminder"/],
			["const d=by('Download');d.parentElement.prepend(d)", 'Download', /left of "Send reminder"/],
			[
				"[...document.querySelectorAll('tr')].forEach(r=>r.children[1].remove())",
				'Rate',
				/not found/
			],
			["document.querySelector('thead tr').style.border='none'", 'Status', /bottom border is none/]
		];
		for (const [js, line, says] of cases) {
			const r = compareLists({ board: 'b', design, page: await read(BUILT, at(js)) });
			const key = keys[design.nodes.findIndex((n) => labelOf(n) === line)];
			expect(r.results.find((x) => x.key === key)?.diffs.join(' | '), js).toMatch(says);
		}
		const more = compareLists({
			board: 'b',
			design,
			page: await read(
				BUILT,
				at("by('Download').insertAdjacentHTML('afterend','<button>Print</button>')")
			)
		});
		expect(more.extras.map((e) => e.text)).toEqual(['Print']);
	}, 90_000);
});
