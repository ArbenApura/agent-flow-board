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
import { browserStatus } from './service.js';
import { readState, writeState } from './state.js';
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
	`<!doctype html><title>PAGE-${name}</title><style>body{margin:0}h1{position:absolute;left:100px;top:1500px;width:200px;height:50px;margin:0}div{height:3000px}</style><div></div><h1 id="h">${name}</h1>`;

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
});
