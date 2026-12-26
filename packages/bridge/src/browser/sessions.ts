// SESSIONS AND TABS OF THE AFB BROWSER: EVERY AGENT SESSION HAS ITS OWN PLAYWRIGHT CLI SESSION AND OWNS ITS TABS BY THE BROWSER'S STABLE ID (AFB-20261128-1126)
// The bundled CLI names tabs by position only, and a session whose tab is closed silently moves to somebody else's tab (proved in the plan's
// phase 0). So an agent never sees a position: it sees handles (t1, t2), and before every command the wrapper checks that the session's tab
// still exists in the browser's own list.

// IMPORTED DEP-MODULES
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
// IMPORTED MODULES
import { activeBrowsersDir, playwrightRuntimeDir } from '../inspect/browser.js';
import {
	createContext,
	createPage,
	disposeContext,
	listPages,
	markPage,
	type PageInfo
} from './cdp.js';
import { attachPoint, closeTarget } from './service.js';
import {
	cliRoot,
	familyOf,
	MAX_TABS_PER_SESSION,
	readState,
	scratchDir,
	SESSION_IDLE_MS,
	UNOWNED_MS,
	whenSessionFree,
	type OwnedTab,
	type Registry,
	type SessionEntry
} from './state.js';

// -- TYPES -- //

export type CliResult = { ok: boolean; out: string; timedOut: boolean };
/** Runs one command of the bundled Playwright CLI in one of its sessions. Replaceable, so the tests never start a browser. */
export type CliRunner = (
	cliSession: string,
	args: string[],
	timeoutMs?: number
) => Promise<CliResult>;

/** One line of the CLI's own tab list. */
type CliTab = { index: number; current: boolean; title: string; url: string };

// -- CONSTANTS -- //

/** A command the page never answers is given up after this long, and the session's CLI process is ended and attached again. */
export const COMMAND_TIMEOUT_MS = 60_000;
/** A CLI process that got no command for this long lets go of the browser and ends itself. Longer than the idle time, which comes first. */
const CLI_IDLE_MS = SESSION_IDLE_MS + 15 * 60_000;
/** The kinds of page an agent can leave behind. The browser's own pages and those of extensions are not among them. */
const LEFTOVER_ADDRESS = /^(https?|about|file|data|blob|chrome-error):/;
const CLI_TAB_LINE = /^- (\d+): (\(current\) )?\[(.*?)\]\((.*)\)\s*$/;

// -- FUNCTIONS -- //

/** The bundled CLI of the pinned Playwright: next to the bridge or in the bridge's own runtime install. Null when Playwright is not installed. */
export function cliEntry(): string | null {
	const dir = playwrightRuntimeDir();
	const entry = dir ? join(dir, 'playwright', 'cli.js') : '';
	return entry && existsSync(entry) ? entry : null;
}

export const realCli: CliRunner = (cliSession, args, timeoutMs = COMMAND_TIMEOUT_MS) =>
	new Promise((resolve) => {
		const entry = cliEntry();
		if (!entry) {
			resolve({
				ok: false,
				out: 'The AFB Browser is not installed. Run once: agent-flow-board browser start --yes',
				timedOut: false
			});
			return;
		}
		execFile(
			process.execPath,
			[entry, 'cli', `-s=${cliSession}`, ...args],
			{
				cwd: cliRoot(),
				timeout: timeoutMs,
				windowsHide: true,
				maxBuffer: 32 * 1024 * 1024,
				env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: activeBrowsersDir() }
			},
			(error, stdout, stderr) =>
				resolve({
					ok: !error,
					out: String(stdout) + (error ? String(stderr) : ''),
					timedOut: Boolean(error && (error as { killed?: boolean }).killed)
				})
		);
	});

export function parseCliTabs(text: string): CliTab[] {
	const tabs: CliTab[] = [];
	for (const line of text.split(/\r?\n/)) {
		const m = CLI_TAB_LINE.exec(line);
		if (m) tabs.push({ index: Number(m[1]), current: Boolean(m[2]), title: m[3], url: m[4] });
	}
	return tabs;
}

/** The session's entry, made on its first command. `about` names the session a helper works for and the folder, for a new entry. */
export function entryOf(
	registry: Registry,
	session: string,
	about: Pick<SessionEntry, 'parent' | 'folder'> = {}
): SessionEntry {
	// An own key only: a session named like a member every object has (constructor, toString) must get an entry of its own
	if (!Object.hasOwn(registry.sessions, session))
		registry.sessions[session] = {
			cli: `afb-${session}`,
			attachedPort: null,
			tabs: [],
			current: null,
			lastUsed: Date.now(),
			...about
		};
	return registry.sessions[session];
}

export const currentTab = (entry: SessionEntry): OwnedTab | null =>
	entry.tabs.find((t) => t.handle === entry.current) ?? null;

/**
 * Closes the tabs of sessions that ran no command for SESSION_IDLE_MS and ends their CLI sessions. Only tabs the registry says a session
 * owns are closed: a tab the person opened is never touched. A session with a command running right now is left alone, however long it was
 * quiet before. At most `max` sessions are ended, so a caller that holds the browser lock gives it back soon. Returns how many were swept.
 */
export async function sweepIdle(
	registry: Registry,
	port: number | null,
	cli: CliRunner,
	now = Date.now(),
	max = Infinity
): Promise<number> {
	let swept = 0;
	for (const [name, entry] of Object.entries(registry.sessions)) {
		if (swept >= max) break;
		if (now - entry.lastUsed < SESSION_IDLE_MS) continue;
		const ended = await whenSessionFree(name, () => endSession(registry, name, port, cli, false));
		if (!ended.busy) swept++;
	}
	return swept;
}

/** How many tabs a session and its helpers own together. */
export const familyTabs = (registry: Registry, name: string): number =>
	familyOf(registry, registry.sessions[name]?.parent ?? name).reduce(
		(sum, member) => sum + registry.sessions[member].tabs.length,
		0
	);

const ownedIds = (registry: Registry) =>
	new Set(Object.values(registry.sessions).flatMap((e) => e.tabs.map((t) => t.targetId)));

/** The pages that a tab of this session opened and that no session owns yet. */
export function popupsOf(registry: Registry, entry: SessionEntry, pages: PageInfo[]): PageInfo[] {
	const owned = ownedIds(registry);
	const mine = new Set(entry.tabs.map((t) => t.targetId));
	return pages.filter((p) => p.openerId && mine.has(p.openerId) && !owned.has(p.id));
}

/**
 * Gives a session the pages its own tabs opened. Without this a pop-up belongs to nobody and stays open until the browser stops. When the
 * session and its helpers have all the tabs they may own, the page is closed instead. Only for a browser with no window: with one, the
 * person may have opened that page from an agent's tab. Returns one line for the agent for each page.
 */
export async function claimPopups(
	registry: Registry,
	name: string,
	pages: PageInfo[],
	close: (targetId: string) => Promise<unknown>
): Promise<string[]> {
	const entry = registry.sessions[name];
	const lines: string[] = [];
	for (const page of popupsOf(registry, entry, pages)) {
		if (familyTabs(registry, name) >= MAX_TABS_PER_SESSION) {
			await close(page.id);
			lines.push(
				`The page opened a new tab, and it was closed: this session and its helpers already own ${MAX_TABS_PER_SESSION} tabs. Close one first (tab-close <handle>) and do it again if you need that tab.`
			);
			continue;
		}
		const opener = entry.tabs.find((t) => t.targetId === page.openerId);
		const handle = `t${registry.nextTab++}`;
		entry.tabs.push({
			handle,
			targetId: page.id,
			// It shares the context of the tab that opened it, so it may open what that tab may, and it goes with it
			...(opener?.clean || opener?.cleanContext ? { clean: true } : {})
		});
		lines.push(
			`The page opened a new tab, which is now yours: ${handle}. Go to it with tab-select ${handle}, or close it with tab-close ${handle}.`
		);
	}
	return lines;
}

/**
 * Notes the pages no session owns and answers the ones that have been so for UNOWNED_MS, which the caller closes. The browser's first blank
 * page stays: it keeps the browser running. Only for a browser with no window, where nobody but an agent can open a page.
 */
export function leftovers(registry: Registry, pages: PageInfo[], now = Date.now()): string[] {
	const owned = ownedIds(registry);
	const seen: Record<string, number> = {};
	const old: string[] = [];
	for (const page of pages) {
		if (owned.has(page.id) || !LEFTOVER_ADDRESS.test(page.url)) continue;
		if (page.url === 'about:blank' && !page.openerId) continue;
		const first = registry.unowned?.[page.id] ?? now;
		if (now - first >= UNOWNED_MS) old.push(page.id);
		else seen[page.id] = first;
	}
	registry.unowned = seen;
	return old;
}

/**
 * Ends one session: its tabs are closed, its CLI session ends, its scratch pictures go and its entry is removed. `port` is null when the
 * browser is not running, and then only the leftovers on disk are removed.
 */
export async function endSession(
	registry: Registry,
	name: string,
	port: number | null,
	cli: CliRunner,
	/** False for a session that only went quiet: its pictures may still be waiting to be pushed. */
	scratch = true
): Promise<number> {
	if (scratch) rmSync(scratchDir(name), { recursive: true, force: true });
	if (!Object.hasOwn(registry.sessions, name)) return 0;
	const entry = registry.sessions[name];
	const closed = entry.tabs.length;
	// closeTab also removes the isolated context of a clean tab, which would otherwise live until the browser stops
	if (port !== null) for (const tab of [...entry.tabs]) await closeTab(entry, tab, port);
	await cli(entry.cli, ['detach'], 10_000);
	delete registry.sessions[name];
	return closed;
}

/** Drops the tabs the browser no longer has (the person closed them) from a session's list. Returns the handles that went. */
export function dropGone(entry: SessionEntry, targets: { id: string }[]): string[] {
	const live = new Set(targets.map((t) => t.id));
	const gone = entry.tabs.filter((t) => !live.has(t.targetId)).map((t) => t.handle);
	entry.tabs = entry.tabs.filter((t) => live.has(t.targetId));
	if (entry.current && gone.includes(entry.current)) entry.current = null;
	return gone;
}

/**
 * Attaches the session's CLI session to the running browser when it is not attached to this one. `fresh` is a session on its very first
 * command: it has no CLI session of an earlier browser to end, which saves a second while the browser lock is held.
 */
export async function ensureAttached(
	entry: SessionEntry,
	port: number,
	cli: CliRunner,
	fresh = false
): Promise<void> {
	// Through the quiet door when the browser has a window, so opening and selecting a tab never asks the window to come forward
	const point = await attachPoint(port);
	if (entry.attachedPort === point.key) return;
	const attach = () =>
		cli(entry.cli, ['attach', `--cdp=${point.url}`, `--idle-timeout=${CLI_IDLE_MS}`], 30_000);
	// A CLI session left from an earlier browser is ended first; an error here only means there was none
	if (!fresh) await cli(entry.cli, ['detach'], 10_000);
	let attached = await attach();
	if (!attached.ok && fresh) {
		// One of the same name was left over after all
		await cli(entry.cli, ['detach'], 10_000);
		attached = await attach();
	}
	if (!attached.ok) throw new Error('The session could not attach to the AFB Browser. Try again.');
	entry.attachedPort = point.key;
	// A fresh CLI session acts on the first tab of the browser, which may be somebody else's: it is put back on this session's own tab.
	// When that fails the command stops here with a plain sentence, so nothing is ever done on a tab that is not this session's
	const tab = currentTab(entry);
	if (tab)
		await selectTab(entry, tab, port, cli).catch(() => {
			// Not attached as far as the next command is concerned: it tries the whole attach again
			entry.attachedPort = null;
			throw new Error(
				`This session was attached to the AFB Browser again, but its tab ${tab.handle} could not be selected. Run the command again; if it keeps failing, close the tab (tab-close ${tab.handle}) and open one.`
			);
		});
}

/**
 * Makes `tab` the tab the session's CLI session acts on. The CLI selects by position, and a position can move between two commands when
 * another tab closes, so the choice is always proved. The CLI answers a selection with its new list: when the tab it is on has the right
 * address and no other tab has that address, it is the right one. Otherwise the bridge sets a one-time mark in the right page and reads it
 * back through the CLI. When no tab is proved the session counts as not attached, so nothing is ever done on the tab it was left on.
 */
export async function selectTab(
	entry: SessionEntry,
	tab: OwnedTab,
	port: number,
	cli: CliRunner
): Promise<void> {
	const mark = `afb${randomBytes(8).toString('hex')}`;
	let marked = false;
	// A tab that was made a moment ago may not be in the CLI's list yet
	for (let look = 0; look < 5; look++) {
		if (look) await new Promise((r) => setTimeout(r, 200));
		const pages = await listPages(port);
		const target = pages.find((t) => t.id === tab.targetId);
		if (!target) throw new Error(`Tab ${tab.handle} was closed.`);
		const listed = parseCliTabs((await cli(entry.cli, ['tab-list'], 20_000)).out);
		const matches = listed.filter((t) => t.url === target.url);
		// The tab with the same title first: most of the time it is the one
		matches.sort((a, b) => Number(b.title === target.title) - Number(a.title === target.title));
		for (const candidate of matches) {
			const picked = await cli(entry.cli, ['tab-select', String(candidate.index)], 20_000);
			if (!picked.ok) continue;
			const now = parseCliTabs(picked.out);
			// Both lists must agree that the address is there once: the CLI's own may not name a new tab yet
			let proved =
				pages.filter((t) => t.url === target.url).length === 1 &&
				now.filter((t) => t.url === target.url).length === 1 &&
				now.some((t) => t.current && t.url === target.url);
			if (!proved) {
				// A page with an open dialog cannot be marked; it is then not proved and the next look tries again
				marked ||= await markPage(port, tab.targetId, mark).then(
					() => true,
					() => false
				);
				if (marked)
					proved = (
						await cli(entry.cli, ['eval', '() => globalThis.__afbTab ?? ""'], 20_000)
					).out.includes(mark);
			}
			if (!proved) continue;
			entry.current = tab.handle;
			return;
		}
	}
	entry.attachedPort = null;
	throw new Error(`Tab ${tab.handle} could not be selected.`);
}

/** Ends the session's CLI process after a command timed out and attaches it again on its own tab, so a late action cannot race the next command. */
export async function recoverAfterTimeout(
	entry: SessionEntry,
	port: number,
	cli: CliRunner
): Promise<void> {
	await cli(entry.cli, ['detach'], 10_000);
	entry.attachedPort = null;
	// It selects the session's own tab again. When that fails the session stays unattached, and the next command attaches once more
	await ensureAttached(entry, port, cli).catch(() => undefined);
}

/**
 * Makes a tab the session owns and selects it. The page itself is not loaded yet: `load` is the address the caller opens next, outside the
 * browser lock, or null when the tab already has it (a local file, which the CLI does not open by itself). The browser gives the new tab's
 * stable id, so it can never be mistaken for a pop-up of another session that opens in the same moment.
 * A plain tab lives in the signed-in profile; a clean tab is for a mockup or a local draft, and with a browser that has no window it lives
 * in an isolated context with no saved state, kept after this short command ends.
 */
export async function openTab(
	registry: Registry,
	name: string,
	port: number,
	cli: CliRunner,
	o: { url: string; clean: boolean }
): Promise<{ tab: OwnedTab; load: string | null }> {
	const entry = registry.sessions[name];
	// One session never fills the browser with tabs: it reuses its tab with goto, or closes one first. Its helpers count too
	if (familyTabs(registry, name) >= MAX_TABS_PER_SESSION) {
		const mine = entry.tabs.map((t) => t.handle).join(', ');
		throw new Error(
			entry.tabs.length >= MAX_TABS_PER_SESSION
				? `This session already owns ${entry.tabs.length} tabs (${mine}), the most one session may have. Use goto in a tab you have, or close one first: agent-flow-board browser tab-close <handle>`
				: `This session and its helpers already own ${MAX_TABS_PER_SESSION} tabs together, the most they may have (${mine ? `yours: ${mine}` : 'none of them is yours'}). Use goto in a tab you have, or wait until a helper has run: agent-flow-board browser done --session <id> --helper <name>`
		);
	}
	// Chrome shows an isolated context as a window of its own. With a visible browser that looks like a second browser popping up over
	// the person's work, and every tab must stay in the one window: so a clean tab is isolated only when the browser has no window, and
	// with a window it is an ordinary tab of that window (it still opens only what a clean tab may open)
	const cleanContext =
		o.clean && readState()?.window === 'hidden' ? await createContext(port) : undefined;
	const local = o.url.startsWith('file:');
	let targetId: string;
	try {
		// A blank page with an address of its own is found at once in the CLI's list
		targetId = await createPage(
			port,
			local ? o.url : `about:blank#afb${randomBytes(8).toString('hex')}`,
			cleanContext
		);
	} catch (e) {
		// No tab was made, so nothing would ever remove the context that was made for it
		if (cleanContext) await disposeContext(port, cleanContext).catch(() => undefined);
		throw e;
	}
	const tab: OwnedTab = {
		handle: `t${registry.nextTab++}`,
		targetId,
		cleanContext,
		...(o.clean ? { clean: true } : {})
	};
	entry.tabs.push(tab);
	try {
		await selectTab(entry, tab, port, cli);
	} catch (e) {
		await closeTab(entry, tab, port);
		throw e;
	}
	return { tab, load: local ? null : o.url };
}

/** Closes a tab the session owns, and the isolated context of a clean one. */
export async function closeTab(entry: SessionEntry, tab: OwnedTab, port: number): Promise<void> {
	await closeTarget(port, tab.targetId);
	if (tab.cleanContext) await disposeContext(port, tab.cleanContext).catch(() => undefined);
	entry.tabs = entry.tabs.filter((t) => t.handle !== tab.handle);
	if (entry.current === tab.handle) entry.current = null;
}
