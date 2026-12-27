// THE AFB BROWSER WRAPPER (AFB-20261128-1126): WHAT IT REFUSES, WHAT IT REDACTS, AND THE SMALL PARSERS, WITH NO BROWSER STARTED

// IMPORTED DEP-MODULES
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
// IMPORTED MODULES
import { configDir } from '../tokenStore.js';
import { outPath, parseBox, parseMarks, pngSize } from './capture.js';
import { hidePort, hostOf, redact, REDACTED } from './redact.js';
import { brandProfile, rememberPlacement, windowFlags } from './service.js';
import {
	dropGone,
	endSession,
	entryOf,
	openTab,
	parseCliTabs,
	sweepIdle,
	type CliRunner
} from './sessions.js';
import {
	MAX_TABS_PER_SESSION,
	scratchDir,
	SESSION_IDLE_MS,
	windowChoice,
	type Registry
} from './state.js';
import {
	checkAddress,
	isInside,
	parseArgs,
	pixels,
	runBrowserCommand,
	withoutTabList
} from './wrapper.js';

// -- FUNCTIONS -- //

const run = async (argv: string[]) => {
	const out: string[] = [];
	const log: string[] = [];
	const cli: CliRunner = async () => {
		throw new Error('The CLI must not run for a refused command.');
	};
	const code = await runBrowserCommand(argv, {
		out: (t) => out.push(t),
		log: (l) => log.push(l),
		cli
	});
	return { code, out: out.join(''), log: log.join('\n') };
};

describe('browser wrapper: refusals before anything starts', () => {
	it.each([
		'cookie-list',
		'cookie-get',
		'localstorage-list',
		'sessionstorage-get',
		'state-save',
		'state-load',
		'run-code',
		'route',
		'attach',
		'resize',
		'tracing-start',
		'video-start',
		'recording-start',
		'webmcp-call',
		'install-browser',
		'pdf',
		'close-all',
		'kill-all'
	])('refuses %s in one line', async (command) => {
		const r = await run([command, '--session', 's_test_refuse']);
		expect(r.code).toBe(1);
		expect(r.log).toContain(`"${command}" is not a command of the AFB Browser`);
		expect(r.log.split('\n')).toHaveLength(1);
		expect(r.out).toBe('');
	});

	it('asks for a session id, and refuses one that is not a plain name', async () => {
		expect((await run(['snapshot'])).code).toBe(2);
		expect((await run(['snapshot', '--session', '../../etc'])).code).toBe(2);
	});

	it('refuses the flags that would move a session, a profile or a file', async () => {
		for (const flag of [
			'--filename',
			'--config',
			'--cdp',
			'--endpoint',
			'--extension',
			'--profile'
		]) {
			const r = await run(['snapshot', '--session', 's_test_flags', flag, 'x']);
			expect(r.code, flag).toBe(1);
			expect(r.log).toContain(`The flag ${flag} is not offered`);
		}
	});

	it('prints the usage for help', async () => {
		const r = await run(['help']);
		expect(r.code).toBe(0);
		expect(r.out).toContain('agent-flow-board browser <command> --session <id>');
	});
});

describe('browser wrapper: addresses, files and sizes', () => {
	const dir = mkdtempSync(join(tmpdir(), 'afb-browser-'));
	const draft = join(dir, 'draft.html');
	writeFileSync(draft, '<title>draft</title>');
	writeFileSync(join(dir, 'secret.env'), 'TOKEN=x');
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('opens only http and https in the signed-in profile', () => {
		expect(checkAddress('https://example.test/a?b=1', false)).toBe('https://example.test/a?b=1');
		expect(checkAddress('http://localhost:7173/', false)).toBe('http://localhost:7173/');
		for (const bad of [
			'file:///C:/Windows/win.ini',
			'chrome://settings',
			'javascript:alert(1)',
			'data:text/html,x',
			'localhost:7173',
			''
		])
			expect(() => checkAddress(bad, false), bad).toThrow();
	});

	it('opens a mockup address and a local draft only in a clean tab', () => {
		const mockup = 'https://mockups.example.test/m/1?exp=99&sig=abc';
		expect(() => checkAddress(mockup, false)).toThrow(/clean tab/);
		expect(checkAddress(mockup, true)).toBe(mockup);
		expect(checkAddress(draft, true)).toMatch(/^file:\/\/\/.*draft\.html$/);
		expect(() => checkAddress(join(dir, 'secret.env'), true)).toThrow();
		expect(() => checkAddress(join(dir, 'missing.html'), true)).toThrow();
		expect(() => checkAddress('file:///C:/Windows/win.ini', true)).toThrow();
	});

	it('knows what is inside a folder', () => {
		expect(isInside(dir, draft)).toBe(true);
		expect(isInside(dir, dir)).toBe(false);
		expect(isInside(dir, join(dir, '..', 'other.txt'))).toBe(false);
		expect(isInside(join(dir, 'a'), join(dir, 'ab', 'x'))).toBe(false);
	});

	it('takes whole pixel sizes within bounds', () => {
		expect(pixels('1440', 'width')).toBe(1440);
		for (const bad of ['0', '199', '4001', '12.5', 'wide', undefined, true as const])
			expect(() => pixels(bad, 'width')).toThrow(/whole number of pixels/);
	});

	it('keeps a capture in the scratch folder or the temporary folder', () => {
		const scratch = scratchDir('s_test_out');
		expect(outPath('s_test_out', 'home.png')).toBe(join(scratch, 'home.png'));
		expect(outPath('s_test_out', join(tmpdir(), 'x', 'home.png'))).toBe(
			join(tmpdir(), 'x', 'home.png')
		);
		expect(() => outPath('s_test_out', 'home.jpg')).toThrow(/\.png/);
		expect(() => outPath('s_test_out', join(process.cwd(), 'home.png'))).toThrow(/never in a repo/);
	});

	it('also keeps a capture in the AFB folder, unless that is in a repo', () => {
		// The settings are written into the test's own bridge folder, never the person's
		const file = join(configDir(), 'files.json');
		const root = join(process.cwd(), 'node_modules', 'afb-test-root');
		mkdirSync(configDir(), { recursive: true });
		try {
			writeFileSync(file, JSON.stringify({ root }));
			expect(() => outPath('s_test_out', join(root, 'P', 'home.png'))).toThrow(/never in a repo/);
			const free = join(parse(process.cwd()).root, 'afb-test-root');
			writeFileSync(file, JSON.stringify({ root: free }));
			expect(outPath('s_test_out', join(free, 'P', 'home.png'))).toBe(join(free, 'P', 'home.png'));
			expect(() => outPath('s_test_out', join(free, '..', 'home.png'))).toThrow(/AFB folder/);
		} finally {
			rmSync(file, { force: true });
		}
	});

	it('splits flags from positionals', () => {
		const p = parseArgs([
			'e5',
			'hello world',
			'--session',
			's1',
			'--clean',
			'--width=390',
			'--mark',
			'e1|look|x'
		]);
		expect(p.positional).toEqual(['e5', 'hello world']);
		expect(p.flags.get('--session')).toBe('s1');
		expect(p.flags.get('--clean')).toBe(true);
		expect(p.flags.get('--width')).toBe('390');
	});
});

describe('browser wrapper: nothing secret leaves in the output', () => {
	it('redacts sign-in headers, cookies and password fields', () => {
		const text = [
			'authorization: Bearer abcdefghijklmnop',
			'Cookie: session=abc; other=1',
			'"set-cookie": "sid=xyz; HttpOnly"',
			'{"email":"a@b.test","password":"hunter2","otp":"123456"}',
			'email=a%40b.test&password=hunter2&next=%2F',
			'GET https://x.test/cb?code=4/0AbCdEf&state=1',
			'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123'
		].join('\n');
		const safe = redact(text);
		for (const secret of [
			'abcdefghijklmnop',
			'session=abc',
			'sid=xyz',
			'hunter2',
			'123456',
			'4/0AbCdEf',
			'eyJhbGciOiJIUzI1NiJ9'
		])
			expect(safe, secret).not.toContain(secret);
		expect(safe).toContain('a@b.test');
		expect(safe).toContain('next=%2F');
		expect(safe).toContain(REDACTED);
		expect(redact(safe)).toBe(safe);
	});

	it('redacts a field whose name only contains a secret word, in JSON, a form and an address', () => {
		const text = [
			'{"currentPassword":"hunter2","newPassword":"hunter3","password_confirmation":"hunter4"}',
			'{"client_secret":"abc123","cookie":"sid=zzz9","pin":4321}',
			'grant_type=x&client_secret=shh1&confirm_password=shh2&user[password]=shh3&authenticity_token=shh4',
			'https://x.test/cb#access_token=shortone&expires=3600'
		].join('\n');
		const safe = redact(text);
		for (const secret of [
			'hunter2',
			'hunter3',
			'hunter4',
			'abc123',
			'zzz9',
			'4321',
			'shh1',
			'shh2',
			'shh3',
			'shh4',
			'shortone'
		])
			expect(safe, secret).not.toContain(secret);
		expect(safe).toContain('grant_type=x');
		expect(safe).toContain('expires=3600');
		expect(redact(safe)).toBe(safe);
	});

	it('keeps an error code, a count of passed tests, a commit id and a checksum readable', () => {
		const text = [
			'{"error":{"code":"NOT_FOUND","message":"No such plan."}}',
			'{"passed":12,"bypassCache":true}',
			'exit code=1',
			'commit 33e251b0c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9',
			`sha256 ${'ab12'.repeat(16)}`
		].join('\n');
		expect(redact(text)).toBe(text);
	});

	it("never shows the browser's own address, and leaves other local addresses alone", () => {
		const text =
			'connect ECONNREFUSED http://127.0.0.1:53124/json/version while opening http://127.0.0.1:7173/a';
		expect(hidePort(text, 53124)).toBe(
			'connect ECONNREFUSED the AFB Browser while opening http://127.0.0.1:7173/a'
		);
		expect(hidePort(text, undefined)).toBe(text);
	});

	it('leaves addresses, slugs and ordinary text alone', () => {
		const text =
			'https://afb.arbenger.com/arbenger/AFB/AFB-20261128-1126 a-very-long-readable-slug-with-many-words-2026 Page Title: Sign in';
		expect(redact(text)).toBe(text);
	});

	it('logs a host, never a path or a query', () => {
		expect(hostOf('https://x.test:8443/secret/path?token=1')).toBe('x.test:8443');
		expect(hostOf('not an address')).toBe('');
	});

	it("cuts the CLI's list of every tab out of an answer", () => {
		const text =
			'### Result\n"ok"\n### Open tabs\n- 0: [A](https://a.test/)\n- 1: (current) [B](https://b.test/)\n### Page\n- Page URL: https://b.test/\n';
		expect(withoutTabList(text)).toBe('### Result\n"ok"\n### Page\n- Page URL: https://b.test/\n');
	});
});

describe('browser sessions: tabs are owned by id, never by position', () => {
	const registry = (): Registry => ({ nextTab: 1, sessions: {} });
	const noCli: CliRunner = async () => ({ ok: true, out: '', timedOut: false });

	it('reads the tab list of the CLI', () => {
		const tabs = parseCliTabs(
			'### Result\n- 0: [](about:blank)\n- 1: (current) [Sign in](https://x.test/sign-in?next=%2F)\n'
		);
		expect(tabs).toEqual([
			{ index: 0, current: false, title: '', url: 'about:blank' },
			{ index: 1, current: true, title: 'Sign in', url: 'https://x.test/sign-in?next=%2F' }
		]);
	});

	it('forgets a tab the person closed and leaves the session with no current tab', () => {
		const entry = entryOf(registry(), 's_one');
		entry.tabs = [
			{ handle: 't1', targetId: 'A' },
			{ handle: 't2', targetId: 'B' }
		];
		entry.current = 't1';
		expect(dropGone(entry, [{ id: 'B', type: 'page', url: '', title: '' }])).toEqual(['t1']);
		expect(entry.tabs.map((t) => t.handle)).toEqual(['t2']);
		expect(entry.current).toBeNull();
	});

	it('gives a session named like a member of every object an entry of its own', () => {
		const r = registry();
		const entry = entryOf(r, 'constructor');
		expect(entry.cli).toBe('afb-constructor');
		expect(Object.keys(r.sessions)).toEqual(['constructor']);
		expect(entryOf(r, 'constructor')).toBe(entry);
	});

	it('sweeps only sessions that were idle past the limit', async () => {
		const r = registry();
		entryOf(r, 's_fresh').lastUsed = Date.now();
		entryOf(r, 's_idle').lastUsed = Date.now() - SESSION_IDLE_MS - 1;
		expect(await sweepIdle(r, 9, noCli)).toBe(1);
		expect(Object.keys(r.sessions)).toEqual(['s_fresh']);
	});

	it('refuses a fourth tab for one session, and says how to go on', async () => {
		const r = registry();
		const entry = entryOf(r, 's_full');
		entry.tabs = Array.from({ length: MAX_TABS_PER_SESSION }, (_, i) => ({
			handle: `t${i + 1}`,
			targetId: `T${i}`
		}));
		await expect(
			openTab(r, 's_full', 9, noCli, { url: 'https://x.test/', clean: false })
		).rejects.toThrow(/already owns 3 tabs \(t1, t2, t3\).*goto.*tab-close/);
		expect(entry.tabs).toHaveLength(MAX_TABS_PER_SESSION);
	});

	it('ends a session with the browser not running: the entry and the scratch pictures go, its CLI session ends', async () => {
		const r = registry();
		entryOf(r, 's_done_test').tabs = [{ handle: 't1', targetId: 'A' }];
		entryOf(r, 's_stays');
		const picture = join(scratchDir('s_done_test'), 'shot.png');
		writeFileSync(picture, 'x');
		const calls: string[] = [];
		const spy: CliRunner = async (session, args) => {
			calls.push(`${session} ${args.join(' ')}`);
			return { ok: true, out: '', timedOut: false };
		};
		expect(await endSession(r, 's_done_test', null, spy)).toBe(1);
		expect(Object.keys(r.sessions)).toEqual(['s_stays']);
		expect(calls).toEqual(['afb-s_done_test detach']);
		expect(existsSync(picture)).toBe(false);
		expect(await endSession(r, 's_done_test', null, noCli)).toBe(0);
	});

	it('keeps the pictures of a session that only went quiet, or whose conversation ended', async () => {
		const r = registry();
		entryOf(r, 's_quiet').lastUsed = Date.now() - SESSION_IDLE_MS - 1;
		const picture = join(scratchDir('s_quiet'), 'not-pushed-yet.png');
		writeFileSync(picture, 'x');
		expect(await sweepIdle(r, 9, noCli)).toBe(1);
		expect(existsSync(picture)).toBe(true);
		entryOf(r, 's_quiet');
		await endSession(r, 's_quiet', null, noCli, false);
		expect(existsSync(picture)).toBe(true);
		rmSync(scratchDir('s_quiet'), { recursive: true, force: true });
	});
});

describe('browser window: hidden unless the person asks for one', () => {
	it('gives no window by default, and a placed window when asked', () => {
		expect(windowFlags({ mode: 'hidden' })).toEqual(['--headless=new']);
		// A window carries its own name, so the taskbar says AFB Browser and not the title of a page
		expect(windowFlags({ mode: 'visible' })).toEqual(['--window-name=AFB Browser']);
		expect(windowFlags({ mode: 'visible', position: [1920, 0], size: 'maximized' })).toEqual([
			'--window-name=AFB Browser',
			'--window-position=1920,0',
			'--start-maximized'
		]);
		expect(windowFlags({ mode: 'visible', size: [1600, 1000] })).toEqual([
			'--window-name=AFB Browser',
			'--window-size=1600,1000'
		]);
		// A visible window is never started minimised: a minimised window that asks to come forward makes the taskbar flash
		expect(windowFlags({ mode: 'visible' })).not.toContain('--start-minimized');
	});

	it('names the profile and tints its frame, on a first start and on a profile that exists, and changes nothing else', () => {
		const profile = mkdtempSync(join(tmpdir(), 'afb-brand-'));
		onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
		const file = join(profile, 'Default', 'Preferences');
		type Prefs = {
			profile: Record<string, unknown>;
			browser: { theme: Record<string, unknown>; window_placement?: unknown };
		};
		const read = () => JSON.parse(readFileSync(file, 'utf8')) as Prefs;
		// A first start: the file is made, and the browser's own list of profiles is not invented
		brandProfile(profile);
		expect(read().profile).toEqual({ name: 'AFB Browser', using_default_name: false });
		// The colour is the board's accent #2563eb as the signed number Chrome keeps
		expect(read().browser.theme).toEqual({
			user_color2: -14326805,
			color_variant2: 1,
			is_grayscale2: false
		});
		expect(existsSync(join(profile, 'Local State'))).toBe(false);
		// A profile that exists keeps everything else it had
		writeFileSync(
			file,
			JSON.stringify({
				profile: { name: 'Your Chrome', avatar_index: 26 },
				browser: { window_placement: { left: 5 } },
				other: 1
			})
		);
		writeFileSync(
			join(profile, 'Local State'),
			JSON.stringify({
				profile: { info_cache: { Default: { name: 'Your Chrome', gaia_id: 'x' } } }
			})
		);
		brandProfile(profile);
		expect(read().profile).toEqual({
			name: 'AFB Browser',
			avatar_index: 26,
			using_default_name: false
		});
		expect(read().browser.window_placement).toEqual({ left: 5 });
		expect((read() as unknown as { other: number }).other).toBe(1);
		expect(JSON.parse(readFileSync(join(profile, 'Local State'), 'utf8'))).toEqual({
			profile: {
				info_cache: { Default: { name: 'AFB Browser', gaia_id: 'x', is_using_default_name: false } }
			}
		});
		// A file that is there but broken is left exactly as it is
		writeFileSync(file, '{ not json');
		brandProfile(profile);
		expect(readFileSync(file, 'utf8')).toBe('{ not json');
	});

	it('refuses a window choice it cannot read', async () => {
		expect((await run(['window', 'sideways'])).code).toBe(2);
		for (const bad of [
			['--position', 'left'],
			['--position', ','],
			['--size', 'x'],
			['--size', '50x50'],
			['--size', '1600,1000']
		]) {
			const r = await run(['window', 'visible', ...bad]);
			expect(r.code, bad.join(' ')).toBe(1);
			expect(r.log, bad.join(' ')).toMatch(/two whole numbers/);
		}
	});

	it('keeps the place and the size when only the mode changes, and a screen to the left is a place too', async () => {
		expect((await run(['window', 'visible', '--position', '-1920,0', '--maximized'])).code).toBe(0);
		expect(JSON.parse((await run(['window'])).out)).toEqual({
			mode: 'visible',
			position: [-1920, 0],
			size: 'maximized'
		});
		expect((await run(['window', 'hidden'])).code).toBe(0);
		expect(JSON.parse((await run(['window'])).out)).toEqual({
			mode: 'hidden',
			position: [-1920, 0],
			size: 'maximized'
		});
		// For one run the environment wins over the saved choice, and the older switch wins over the newer one
		process.env.AFB_BROWSER_WINDOW = 'visible';
		expect(windowChoice().mode).toBe('visible');
		process.env.AFB_BROWSER_HEADLESS = '1';
		expect(windowChoice().mode).toBe('hidden');
		delete process.env.AFB_BROWSER_WINDOW;
		delete process.env.AFB_BROWSER_HEADLESS;
		expect((await run(['window', 'visible', '--size', '1600x1000'])).code).toBe(0);
		expect(windowChoice()).toEqual({ mode: 'visible', position: [-1920, 0], size: [1600, 1000] });
		await run(['window', 'hidden']);
	});

	it("writes the person's place into the window Chrome remembers, and keeps what was not chosen", () => {
		const profile = mkdtempSync(join(tmpdir(), 'afb-profile-'));
		onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
		const file = join(profile, 'Default', 'Preferences');
		const read = () =>
			(JSON.parse(readFileSync(file, 'utf8')) as { browser: { window_placement: unknown } }).browser
				.window_placement;
		// No preferences yet (a first start): nothing is written and nothing throws
		rememberPlacement(profile, { mode: 'visible', position: [1920, 0], size: 'maximized' });
		expect(existsSync(file)).toBe(false);
		mkdirSync(join(profile, 'Default'), { recursive: true });
		writeFileSync(
			file,
			JSON.stringify({
				other: 1,
				browser: {
					window_placement: {
						left: 0,
						top: 0,
						right: 800,
						bottom: 600,
						maximized: false,
						work_area_left: 0
					}
				}
			})
		);
		rememberPlacement(profile, { mode: 'visible', position: [1920, 0], size: 'maximized' });
		expect(read()).toEqual({
			left: 1920,
			top: 0,
			right: 2720,
			bottom: 600,
			maximized: true,
			work_area_left: 0
		});
		// Only a place: the size and the maximised state stay as they were
		rememberPlacement(profile, { mode: 'visible', position: [0, 40] });
		expect(read()).toMatchObject({ left: 0, top: 40, right: 800, bottom: 640, maximized: true });
		rememberPlacement(profile, { mode: 'visible', size: [1600, 1000] });
		expect(read()).toMatchObject({ left: 0, top: 40, right: 1600, bottom: 1040, maximized: false });
		// No choice at all leaves the file alone
		const before = readFileSync(file, 'utf8');
		rememberPlacement(profile, { mode: 'hidden' });
		expect(readFileSync(file, 'utf8')).toBe(before);
		expect((JSON.parse(before) as { other: number }).other).toBe(1);
	});
});

describe('browser capture: markers and picture sizes', () => {
	it('reads every --mark of a command line', () => {
		expect(
			parseMarks([
				'--width',
				'1440',
				'--mark',
				'e12|change|New switcher',
				'--mark=#save|problem|Label is cut | at 390'
			])
		).toEqual([
			{ ref: 'e12', kind: 'change', text: 'New switcher' },
			{ ref: '#save', kind: 'problem', text: 'Label is cut | at 390' }
		]);
		expect(() => parseMarks(['--mark', 'e1|note|x'])).toThrow(/three kinds/);
		expect(() => parseMarks(['--mark', 'e1|look|' + 'x'.repeat(201)])).toThrow(/200 characters/);
		expect(() =>
			parseMarks(Array.from({ length: 41 }, () => ['--mark', 'e1|look|x']).flat())
		).toThrow(/at most 40/);
	});

	it('reads the box the CLI prints, and null when the element is not there', () => {
		expect(parseBox('### Result\n"{\\"x\\":100,\\"y\\":1500.5,\\"w\\":200,\\"h\\":50}"\n')).toEqual(
			{ x: 100, y: 1500.5, w: 200, h: 50 }
		);
		expect(parseBox('### Error\nError: Ref e99 not found')).toBeNull();
	});

	it('reads the size of a PNG from its header', () => {
		const png = Buffer.alloc(24);
		png.writeUInt32BE(2880, 16);
		png.writeUInt32BE(1800, 20);
		expect(pngSize(png)).toEqual({ width: 2880, height: 1800 });
	});
});
