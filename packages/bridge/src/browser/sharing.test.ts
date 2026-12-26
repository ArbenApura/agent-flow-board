// MANY SESSIONS, ONE BROWSER (AFB-20261226-0140): THE LOCKS, HELPERS AND THEIR LIMIT, POP-UPS, LEFTOVERS AND WHAT `status` SAYS, WITH NO BROWSER STARTED

// IMPORTED DEP-MODULES
import { beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import type { PageInfo } from './cdp.js';
import { readKilobytes } from './memory.js';
import {
	claimPopups,
	entryOf,
	familyTabs,
	leftovers,
	openTab,
	sweepIdle,
	type CliRunner
} from './sessions.js';
import {
	familyOf,
	helperKey,
	isBoardSession,
	readRegistry,
	readState,
	SESSION_ID,
	SESSION_IDLE_MS,
	UNOWNED_MS,
	whenSessionFree,
	withBrowserLock,
	withSessionLock,
	withWorkSlot,
	WORK_SLOTS,
	writeRegistry,
	writeState,
	type BrowserState,
	type Registry,
	type Timing
} from './state.js';
import { nobodyUses, runBrowserCommand, tidyPages } from './wrapper.js';

// -- CONSTANTS -- //

const LEAD = 's_AbCdEfGh12345678';
const noCli: CliRunner = async () => ({ ok: true, out: '', timedOut: false });

// -- FUNCTIONS -- //

const empty = (): Registry => ({ nextTab: 1, sessions: {} });
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const page = (id: string, url: string, openerId?: string): PageInfo => ({
	id,
	url,
	title: '',
	...(openerId ? { openerId } : {})
});
const run = async (argv: string[], person = false) => {
	const out: string[] = [];
	const log: string[] = [];
	const code = await runBrowserCommand(argv, {
		out: (t) => out.push(t),
		log: (l) => log.push(l),
		cli: noCli,
		person
	});
	return { code, out: out.join(''), log: log.join('\n') };
};

describe('locks', () => {
	it('keep two commands of one session apart, and let another session go on', async () => {
		const order: string[] = [];
		const slow = withSessionLock('s_one', async () => {
			order.push('one starts');
			await pause(300);
			order.push('one ends');
		});
		await pause(60);
		const same = withSessionLock('s_one', async () => void order.push('one again'));
		await withSessionLock('s_two', async () => void order.push('two'));
		await Promise.all([slow, same]);
		expect(order).toEqual(['one starts', 'two', 'one ends', 'one again']);
	});

	it('let only a few pages work at once', async () => {
		let now = 0;
		let most = 0;
		await Promise.all(
			Array.from({ length: WORK_SLOTS + 3 }, () =>
				withWorkSlot(async () => {
					most = Math.max(most, ++now);
					await pause(80);
					now--;
				})
			)
		);
		expect(most).toBe(WORK_SLOTS);
	});

	it('never wait for a session while the browser lock is held, and say so', async () => {
		await withSessionLock(LEAD, async () => {
			const from = Date.now();
			const tried = await withBrowserLock(() => whenSessionFree(LEAD, async () => 1));
			expect(tried).toEqual({ busy: true });
			expect(Date.now() - from).toBeLessThan(2000);
		});
		expect(await whenSessionFree(LEAD, async () => 1)).toEqual({ busy: false, value: 1 });
	});

	it('take a helper and the longest session id as a lock name, and count the time', async () => {
		const timing: Timing = { wait: 0, held: 0 };
		await withSessionLock(helperKey('s'.repeat(64), 'lane-a'), async () => undefined, timing);
		await withBrowserLock(() => pause(50), timing);
		expect(timing.held).toBeGreaterThanOrEqual(40);
	});
});

describe('helpers', () => {
	it('have a name no session can have, and belong to their lead', () => {
		const key = helperKey(LEAD, 'lane-a');
		expect(SESSION_ID.test(key)).toBe(false);
		const r = empty();
		entryOf(r, LEAD);
		entryOf(r, key, { parent: LEAD });
		entryOf(r, 's_other');
		expect(familyOf(r, LEAD)).toEqual([LEAD, key]);
		expect(familyOf(r, 's_other')).toEqual(['s_other']);
	});

	it('share the three tabs of their lead, and the refusal says how to go on', async () => {
		const r = empty();
		const lead = entryOf(r, LEAD);
		lead.tabs = [
			{ handle: 't1', targetId: 'A' },
			{ handle: 't2', targetId: 'B' }
		];
		const a = helperKey(LEAD, 'a');
		const b = helperKey(LEAD, 'b');
		entryOf(r, a, { parent: LEAD }).tabs = [{ handle: 't3', targetId: 'C' }];
		entryOf(r, b, { parent: LEAD });
		expect(familyTabs(r, b)).toBe(3);
		await expect(openTab(r, b, 9, noCli, { url: 'https://x.test/', clean: false })).rejects.toThrow(
			/its helpers already own 3 tabs together.*none of them is yours.*done/
		);
	});

	it('refuses a helper name that is not plain', async () => {
		expect((await run(['snapshot', '--session', LEAD, '--helper', '../x'])).code).toBe(2);
		expect((await run(['snapshot', '--session', LEAD, '--helper'])).code).toBe(2);
	});

	it('knows a session id of the board from a made-up name', () => {
		expect(isBoardSession(LEAD)).toBe(true);
		for (const other of ['ctr-r2-AB', 's_qa2cast2', 'zzqa-adm-pics-1'])
			expect(isBoardSession(other), other).toBe(false);
	});
});

describe('pages nobody opened by hand', () => {
	it('a pop-up belongs to the session whose tab opened it, and a clean one stays clean', async () => {
		const r = empty();
		entryOf(r, LEAD).tabs = [{ handle: 't9', targetId: 'A', cleanContext: 'ctx', clean: true }];
		entryOf(r, 's_other').tabs = [{ handle: 't8', targetId: 'B' }];
		const pages = [
			page('A', 'https://x.test/'),
			page('P', 'https://x.test/pop', 'A'),
			page('Q', 'https://y.test/pop', 'B')
		];
		const closed: string[] = [];
		const lines = await claimPopups(r, LEAD, pages, async (id) => closed.push(id));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('t1');
		expect(r.sessions[LEAD].tabs.at(-1)).toEqual({ handle: 't1', targetId: 'P', clean: true });
		expect(closed).toEqual([]);
		// Asked again, it is not claimed twice
		expect(await claimPopups(r, LEAD, pages, async (id) => closed.push(id))).toEqual([]);
	});

	it('a pop-up beyond the three tabs is closed, and the agent is told', async () => {
		const r = empty();
		entryOf(r, LEAD).tabs = ['A', 'B', 'C'].map((targetId, i) => ({ handle: `t${i}`, targetId }));
		const closed: string[] = [];
		const lines = await claimPopups(r, LEAD, [page('P', 'https://x.test/', 'A')], async (id) =>
			closed.push(id)
		);
		expect(closed).toEqual(['P']);
		expect(lines[0]).toContain('was closed');
	});

	it('an unowned page is closed after five minutes, never the first blank page, an owned one or one of the browser', () => {
		const r = empty();
		entryOf(r, LEAD).tabs = [{ handle: 't1', targetId: 'A' }];
		const pages = [
			page('A', 'https://x.test/'),
			page('HOME', 'about:blank'),
			page('X', 'chrome-extension://abc/page.html'),
			page('LEFT', 'https://x.test/left')
		];
		const now = Date.now();
		expect(leftovers(r, pages, now)).toEqual([]);
		expect(r.unowned).toEqual({ LEFT: now });
		expect(leftovers(r, pages, now + UNOWNED_MS - 1)).toEqual([]);
		expect(leftovers(r, pages, now + UNOWNED_MS)).toEqual(['LEFT']);
		// One that was claimed meanwhile starts from nothing
		expect(leftovers(r, pages.slice(0, 3), now)).toEqual([]);
		expect(r.unowned).toEqual({});
	});
});

describe('a browser with a window', () => {
	it('keeps every tab no session owns: it may be the tab of the person', async () => {
		const r = empty();
		entryOf(r, LEAD).tabs = [{ handle: 't1', targetId: 'A' }];
		r.unowned = { P: 1, MINE: 1 };
		const pages = [
			page('A', 'https://x.test/'),
			page('P', 'https://x.test/pop', 'A'),
			page('MINE', 'https://mail.test/')
		];
		// Port 1 answers nothing, so an attempt to close a tab would not be seen: what counts is that none is claimed or noted
		const state = (window?: 'hidden' | 'visible'): BrowserState => ({
			pid: 1,
			port: 1,
			playwright: '1',
			chromium: 'chrome',
			bridge: '1',
			startedAt: '',
			window
		});
		for (const window of ['visible', undefined] as const) {
			expect(await tidyPages(r, state(window), pages, LEAD)).toEqual([]);
			expect(r.sessions[LEAD].tabs).toHaveLength(1);
			expect(r.unowned).toEqual({ P: 1, MINE: 1 });
		}
		// The same pages with no window: the pop-up is claimed and the old page goes
		expect(await tidyPages(r, state('hidden'), pages, LEAD)).toHaveLength(1);
		expect(r.sessions[LEAD].tabs).toHaveLength(2);
		expect(r.unowned).toEqual({});
	});
});

describe('sweep and status', () => {
	beforeEach(() => writeRegistry(empty()));

	it('leaves a quiet session alone while a command of it runs, and ends no more than asked', async () => {
		const r = empty();
		for (const name of ['s_busy', 's_old1', 's_old2'])
			entryOf(r, name).lastUsed = Date.now() - SESSION_IDLE_MS - 1;
		await withSessionLock('s_busy', async () => {
			expect(await sweepIdle(r, null, noCli, Date.now(), 1)).toBe(1);
			expect(await sweepIdle(r, null, noCli)).toBe(1);
			expect(Object.keys(r.sessions)).toEqual(['s_busy']);
		});
		expect(await sweepIdle(r, null, noCli)).toBe(1);
	});

	it('sweeps with no browser running, and never starts one', async () => {
		const r = empty();
		entryOf(r, 's_old').lastUsed = Date.now() - SESSION_IDLE_MS - 1;
		entryOf(r, 's_new');
		writeRegistry(r);
		const swept = await run(['sweep']);
		expect(swept.code).toBe(0);
		expect(swept.out).toContain('Ended 1 quiet session.');
		expect(Object.keys(readRegistry().sessions)).toEqual(['s_new']);
		expect(readState()).toBeNull();
	});

	it('stops only a browser with no window, no session and half an hour behind it', () => {
		const now = Date.now();
		const state = (change: Partial<BrowserState> = {}): BrowserState => ({
			pid: 1,
			port: 1,
			playwright: '1',
			chromium: 'chrome',
			bridge: '1',
			startedAt: new Date(now - SESSION_IDLE_MS).toISOString(),
			window: 'hidden',
			...change
		});
		expect(nobodyUses(state(), empty(), now)).toBe(true);
		expect(nobodyUses(state({ window: 'visible' }), empty(), now)).toBe(false);
		// An older bridge wrote no window, and it always opened one
		expect(nobodyUses(state({ window: undefined }), empty(), now)).toBe(false);
		expect(nobodyUses(state({ startedAt: new Date(now).toISOString() }), empty(), now)).toBe(false);
		expect(nobodyUses(state({ startedAt: 'not a time' }), empty(), now)).toBe(false);
		const used = empty();
		entryOf(used, LEAD);
		expect(nobodyUses(state(), used, now)).toBe(false);
	});

	it('forgets a browser that ended without a word', async () => {
		writeState({
			// No process has this number: the highest one a system gives is far below
			pid: 2 ** 30,
			port: 1,
			playwright: '1',
			chromium: 'chrome',
			bridge: '1',
			startedAt: new Date().toISOString(),
			window: 'hidden'
		});
		expect((await run(['sweep'])).code).toBe(0);
		expect(readState()).toBeNull();
	});

	it('ends the helpers of a lead that is done, and nobody else', async () => {
		const r = empty();
		entryOf(r, LEAD);
		entryOf(r, helperKey(LEAD, 'a'), { parent: LEAD });
		entryOf(r, helperKey(LEAD, 'b'), { parent: LEAD });
		entryOf(r, 's_other');
		writeRegistry(r);
		expect((await run(['done', '--session', LEAD, '--helper', 'a'])).code).toBe(0);
		expect(Object.keys(readRegistry().sessions)).toEqual([LEAD, helperKey(LEAD, 'b'), 's_other']);
		expect((await run(['done', '--session', LEAD])).code).toBe(0);
		expect(Object.keys(readRegistry().sessions)).toEqual(['s_other']);
	});

	it('does not start a helper again whose command was waiting when its lead was done', async () => {
		writeRegistry({ ...empty(), ended: { [LEAD]: Date.now() + 60_000 } });
		const late = await run(['snapshot', '--session', LEAD, '--helper', 'a']);
		expect(late.code).toBe(1);
		expect(late.log).toContain('was done while this command waited');
		expect(readRegistry().sessions).toEqual({});
	});

	it('says who uses the browser with no name, and names them only to a person', async () => {
		const r = empty();
		entryOf(r, LEAD, { folder: 'secret-client' });
		entryOf(r, helperKey(LEAD, 'a'), { parent: LEAD, folder: 'secret-client' });
		entryOf(r, 'made-up-name');
		writeRegistry(r);
		const plain = await run(['status']);
		expect(plain.out).not.toContain(LEAD);
		expect(plain.out).not.toContain('secret-client');
		expect(plain.out).not.toContain('made-up-name');
		const use = (JSON.parse(plain.out) as { use: { kind: string; tabs: number }[] }).use;
		expect(use.map((u) => u.kind)).toEqual(['session', 'helper', 'other name']);
		const agent = await run(['status', '--who']);
		expect(agent.code).toBe(1);
		expect(agent.out).toBe('');
		expect((await run(['status', '--who'], true)).out).toContain('secret-client');
	});

	it('reads the memory of its own processes only, whatever separators the system writes', () => {
		const windows =
			'"chrome.exe","100","Console","1","120.000 K"\r\n"chrome.exe","200","Console","1","1,000 K"\r\n"node.exe","300","Console","1","9,999 K"\r\n';
		expect(readKilobytes(windows, [100, 200], true)).toBe(121_000);
		expect(readKilobytes('  100 2048\n  300 99\n', [100], false)).toBe(2048);
	});
});
