// THE AFB BROWSER WITH A REAL CHROMIUM (AFB-20261128-1126): TWO SESSIONS NEVER CROSS TABS, A BROWSER OF ANOTHER BRIDGE VERSION IS USED AND NOT
// KILLED, A CLOSED TAB IS REFUSED, AND A CAPTURE COMES OUT AT ITS TRUE SIZE WITH THE BOX OF ITS MARKER.
// The browser runs with no window here (AFB_BROWSER_HEADLESS=1) in the throwaway bridge home of tests/support/bridgeHome.ts.

// IMPORTED DEP-MODULES
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { pngSize } from './capture.js';
import { listPages } from './cdp.js';
import { browserStatus } from './service.js';
import { readRegistry, readState, UNOWNED_MS, writeRegistry, writeState } from './state.js';
import { runBrowserCommand } from './wrapper.js';

// -- CONSTANTS -- //

/**
 * Where tests/support/bridgeHome.ts points Playwright for a test run: the folder the person set, else the shared Playwright cache of
 * this machine. A Chromium folder there means the test can start a real browser.
 */
const BROWSERS =
	process.env.PLAYWRIGHT_BROWSERS_PATH ??
	(process.platform === 'win32'
		? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright')
		: process.platform === 'darwin'
			? join(homedir(), 'Library', 'Caches', 'ms-playwright')
			: join(homedir(), '.cache', 'ms-playwright'));
const HAS_BROWSER =
	existsSync(BROWSERS) && readdirSync(BROWSERS).some((name) => /^chromium-\d+$/.test(name));
const A = 's_real_a';
const B = 's_real_b';
const PAGE = (name: string) =>
	`<!doctype html><title>PAGE-${name}</title><style>body{margin:0}h1{position:absolute;left:100px;top:1500px;width:200px;height:50px;margin:0}div{height:3000px}</style><div></div><h1 id="h">${name}</h1><a id="pop" href="/b" target="_blank" rel="opener" style="position:absolute;left:0;top:0;width:200px;height:60px">pop</a>`;

// -- FUNCTIONS -- //

const run = async (argv: string[]) => {
	const out: string[] = [];
	const log: string[] = [];
	const code = await runBrowserCommand(argv, { out: (t) => out.push(t), log: (l) => log.push(l) });
	return { code, out: out.join(''), log: log.join('\n') };
};

// A machine with no Chromium for Playwright (a fresh clone, the CI image) skips this file: it never downloads a browser to run a test
describe.skipIf(!HAS_BROWSER)('AFB Browser with a real Chromium', { timeout: 240_000 }, () => {
	let server: Server;
	let origin = '';
	let headlessBefore: string | undefined;

	beforeAll(async () => {
		headlessBefore = process.env.AFB_BROWSER_HEADLESS;
		process.env.AFB_BROWSER_HEADLESS = '1';
		// The same browser on every machine: the Chromium of the Playwright cache, never a Chrome that happens to be installed
		process.env.AFB_BROWSER_KIND = 'chromium';
		server = createServer((req, res) => {
			res.setHeader('content-type', 'text/html');
			res.end(PAGE(req.url === '/b' ? 'B' : 'A'));
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
	});

	afterAll(async () => {
		await run(['stop']);
		await new Promise((resolve) => server.close(resolve));
		delete process.env.AFB_BROWSER_KIND;
		if (headlessBefore === undefined) delete process.env.AFB_BROWSER_HEADLESS;
		else process.env.AFB_BROWSER_HEADLESS = headlessBefore;
	});

	it('gives each session its own tab and never crosses them', async () => {
		expect(
			(await run(['open', `${origin}/a`, '--session', A, '--width', '1440', '--height', '900']))
				.code
		).toBe(0);
		expect((await run(['open', `${origin}/b`, '--session', B])).code).toBe(0);
		const reads = await Promise.all([
			...Array.from({ length: 4 }, () => run(['eval', '() => document.title', '--session', A])),
			...Array.from({ length: 4 }, () => run(['eval', '() => document.title', '--session', B]))
		]);
		for (const r of reads.slice(0, 4)) expect(r.out).toContain('PAGE-A');
		for (const r of reads.slice(4)) expect(r.out).toContain('PAGE-B');
		const list = await run(['tab-list', '--session', A]);
		expect(list.out).toContain('(current)');
		expect(list.out).toContain('PAGE-A');
		expect(list.out).not.toContain('PAGE-B');
		// The answer of a command never carries the CLI's list of every tab
		expect(reads[0].out).not.toContain('### Open tabs');
		// The size the session asked for is in force on its own tab only
		expect((await run(['eval', '() => innerWidth', '--session', A])).out).toContain('1440');
	});

	it('uses a browser another bridge version started, and never kills it', async () => {
		const state = readState();
		expect(state).not.toBeNull();
		writeState({ ...state!, playwright: '0.0.1', bridge: '0.0.1' });
		expect((await run(['eval', '() => document.title', '--session', A])).out).toContain('PAGE-A');
		const status = await browserStatus();
		expect(status.running).toBe(true);
		expect(status.foreign).toBe(true);
		expect(status.state?.pid).toBe(state!.pid);
		writeState(state!);
	});

	it('captures at the true size with the box of its marker, and puts the session size back', async () => {
		const shot = await run([
			'capture',
			'--session',
			A,
			'--width',
			'1440',
			'--height',
			'900',
			'--mode',
			'light',
			'--out',
			'a.png',
			'--mark',
			'#h|change|The heading'
		]);
		expect(shot.code, shot.log + shot.out).toBe(0);
		const result = JSON.parse(shot.out) as {
			file: string;
			pixelWidth: number;
			pixelHeight: number;
			markers: number;
			host: string;
		};
		expect(result.pixelWidth).toBe(2880);
		expect(result.pixelHeight).toBe(6000);
		expect(result.markers).toBe(1);
		expect(pngSize(readFileSync(result.file))).toEqual({ width: 2880, height: 6000 });
		const marks = JSON.parse(readFileSync(`${result.file}.marks.json`, 'utf8')) as {
			checksum: string;
			marks: unknown[];
		};
		expect(marks.marks).toEqual([
			{ n: 1, kind: 'change', x: 100, y: 1500, w: 200, h: 50, text: 'The heading' }
		]);
		const sidecar = JSON.parse(readFileSync(`${result.file}.json`, 'utf8')) as {
			checksum: string;
			host: string;
			width: number;
		};
		expect(sidecar.checksum).toBe(marks.checksum);
		expect(sidecar.host).toBe(new URL(origin).host);
		const phone = await run([
			'capture',
			'--session',
			A,
			'--width',
			'390',
			'--height',
			'844',
			'--mode',
			'dark',
			'--out',
			'a-phone.png'
		]);
		expect((JSON.parse(phone.out) as { pixelWidth: number }).pixelWidth).toBe(780);
		expect((await run(['eval', '() => innerWidth', '--session', A])).out).toContain('1440');
		const missing = await run([
			'capture',
			'--session',
			A,
			'--width',
			'1440',
			'--height',
			'900',
			'--mode',
			'light',
			'--out',
			'b.png',
			'--mark',
			'#nope|look|x'
		]);
		expect(missing.code).toBe(1);
		expect(missing.out).toContain('marker element not found');
	});

	it('refuses a command when the session tab is gone, instead of using another tab', async () => {
		expect((await run(['tab-close', '--session', B])).code).toBe(0);
		const after = await run(['eval', '() => document.title', '--session', B]);
		expect(after.code).toBe(1);
		expect(after.log).toContain('has no tab');
		expect(after.out).not.toContain('PAGE-A');
	});

	it('opens a clean tab with none of the profile cookies', async () => {
		await run([
			'eval',
			'() => { document.cookie = "signedin=yes; path=/"; return document.cookie; }',
			'--session',
			A
		]);
		expect((await run(['open', `${origin}/a`, '--clean', '--session', B])).code).toBe(0);
		expect(
			(await run(['eval', '() => "cookies:" + document.cookie.length', '--session', B])).out
		).toContain('cookies:0');
		expect((await run(['tab-list', '--session', B])).out).toContain('[clean]');
	});

	// -- MANY SESSIONS AT ONCE (AFB-20261226-0140) -- //

	it('a slow page of one session holds up nobody else', async () => {
		let slowEnded = 0;
		const slow = run([
			'eval',
			'() => new Promise((r) => setTimeout(() => r("slow is done"), 12000))',
			'--session',
			A
		]).then((r) => {
			slowEnded = Date.now();
			return r;
		});
		await new Promise((r) => setTimeout(r, 3000));
		const quick = await run(['eval', '() => document.title', '--session', B]);
		const quickEnded = Date.now();
		expect(quick.out).toContain('PAGE-A');
		// Opening a tab does not wait for it either
		expect((await run(['open', `${origin}/b`, '--session', 's_real_c'])).code).toBe(0);
		expect((await slow).out).toContain('slow is done');
		expect(quickEnded).toBeLessThan(slowEnded);
		expect((await run(['done', '--session', 's_real_c'])).code).toBe(0);
	});

	it('two helpers of one lead work at the same time, each on its own page', async () => {
		const lead = ['--session', 's_real_lead'];
		const one = [...lead, '--helper', 'one'];
		const two = [...lead, '--helper', 'two'];
		const opened = await Promise.all([
			run(['open', `${origin}/a`, ...one]),
			run(['open', `${origin}/b`, ...two])
		]);
		for (const r of opened) expect(r.code, r.log).toBe(0);
		for (let round = 0; round < 3; round++) {
			const [first, second] = await Promise.all([
				run(['goto', `${origin}/a`, ...one]).then(() =>
					run(['eval', '() => document.title', ...one])
				),
				run(['goto', `${origin}/b`, ...two]).then(() =>
					run(['eval', '() => document.title', ...two])
				)
			]);
			expect(first.out, first.log).toContain('PAGE-A');
			expect(second.out, second.log).toContain('PAGE-B');
		}
		// The lead may open one more, and that is all
		expect((await run(['open', `${origin}/a`, ...lead])).code).toBe(0);
		expect((await run(['open', `${origin}/a`, ...one])).log).toContain(
			'helpers already own 3 tabs'
		);
		const before = (await listPages(readState()!.port)).length;
		expect((await run(['done', ...lead])).out).toContain('Closed 3 tabs');
		expect(await listPages(readState()!.port)).toHaveLength(before - 3);
	});

	it('a pop-up becomes the tab of the session that opened it, and goes with it', async () => {
		const own = ['--session', 's_real_pop'];
		expect((await run(['open', `${origin}/a`, ...own])).code).toBe(0);
		const before = await listPages(readState()!.port);
		const clicked = await run(['click', '#pop', ...own]);
		const list = await run(['tab-list', ...own]);
		const said = clicked.out + list.out;
		expect(said, clicked.log).toContain('which is now yours');
		const handle = /now yours: (t\d+)/.exec(said)?.[1] ?? '';
		expect((await run(['tab-select', handle, ...own])).code).toBe(0);
		expect((await run(['eval', '() => document.title', ...own])).out).toContain('PAGE-B');
		expect((await run(['done', ...own])).out).toContain('Closed 2 tabs');
		expect(await listPages(readState()!.port)).toHaveLength(before.length - 1);
	});

	it('an open that does not load leaves no tab behind', async () => {
		const own = ['--session', 's_real_dead'];
		const before = (await listPages(readState()!.port)).length;
		const dead = await run(['open', 'http://127.0.0.1:1/', ...own]);
		expect(dead.code).toBe(1);
		expect(dead.log).toContain('closed again');
		expect(await listPages(readState()!.port)).toHaveLength(before);
		await run(['done', ...own]);
	});

	it('sweep closes a page nobody owns, and leaves live sessions and their commands alone', async () => {
		const { createPage } = await import('./cdp.js');
		const { port } = readState()!;
		const stray = await createPage(port, `${origin}/b`);
		expect((await run(['sweep'])).code).toBe(0);
		expect((await listPages(port)).some((p) => p.id === stray)).toBe(true);
		const registry = readRegistry();
		registry.unowned = { [stray]: Date.now() - UNOWNED_MS - 1 };
		writeRegistry(registry);
		const [reads] = await Promise.all([
			Promise.all(
				Array.from({ length: 3 }, () => run(['eval', '() => document.title', '--session', A]))
			),
			run(['sweep']),
			run(['sweep'])
		]);
		for (const r of reads) expect(r.out, r.log).toContain('PAGE-A');
		expect((await listPages(port)).some((p) => p.id === stray)).toBe(false);
		const status = JSON.parse((await run(['status'])).out) as {
			memoryMB: number;
			processes: number;
			tabs: number;
		};
		expect(status.memoryMB).toBeGreaterThan(50);
		expect(status.processes).toBeGreaterThan(1);
	});

	it('sweep stops the browser once nobody has used it for half an hour', async () => {
		// The done of one session leaves the browser to the other
		expect((await run(['done', '--session', B])).out).toContain('still use');
		writeState({ ...readState()!, startedAt: new Date(Date.now() - 31 * 60_000).toISOString() });
		await run(['sweep']);
		expect((await browserStatus()).running).toBe(true);
		writeRegistry({ ...readRegistry(), sessions: {} });
		expect((await run(['sweep'])).out).toContain('it is stopped');
		expect((await browserStatus()).running).toBe(false);
	});
});
