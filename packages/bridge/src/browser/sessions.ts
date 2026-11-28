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
	attachPoint,
	closeTarget,
	listTargets,
	pageOfTarget,
	withBridge,
	type Target
} from './service.js';
import {
	cliRoot,
	MAX_TABS_PER_SESSION,
	readState,
	scratchDir,
	SESSION_IDLE_MS,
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

/** The session's entry, made on its first command. */
export function entryOf(registry: Registry, session: string): SessionEntry {
	// An own key only: a session named like a member every object has (constructor, toString) must get an entry of its own
	if (!Object.hasOwn(registry.sessions, session))
		registry.sessions[session] = {
			cli: `afb-${session}`,
			attachedPort: null,
			tabs: [],
			current: null,
			lastUsed: Date.now()
		};
	return registry.sessions[session];
}

export const currentTab = (entry: SessionEntry): OwnedTab | null =>
	entry.tabs.find((t) => t.handle === entry.current) ?? null;

/**
 * Closes the tabs of sessions that ran no command for SESSION_IDLE_MS and ends their CLI sessions. Only tabs the registry says a session
 * owns are closed: a tab the person opened is never touched. Returns how many sessions were swept.
 */
export async function sweepIdle(
	registry: Registry,
	port: number,
	cli: CliRunner,
	now = Date.now()
): Promise<number> {
	let swept = 0;
	for (const [name, entry] of Object.entries(registry.sessions)) {
		if (now - entry.lastUsed < SESSION_IDLE_MS) continue;
		await endSession(registry, name, port, cli, false);
		swept++;
	}
	return swept;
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
export function dropGone(entry: SessionEntry, targets: Target[]): string[] {
	const live = new Set(targets.map((t) => t.id));
	const gone = entry.tabs.filter((t) => !live.has(t.targetId)).map((t) => t.handle);
	entry.tabs = entry.tabs.filter((t) => live.has(t.targetId));
	if (entry.current && gone.includes(entry.current)) entry.current = null;
	return gone;
}

/** Attaches the session's CLI session to the running browser when it is not attached to this one. */
export async function ensureAttached(
	entry: SessionEntry,
	port: number,
	cli: CliRunner
): Promise<void> {
	// Through the quiet door when the browser has a window, so opening and selecting a tab never asks the window to come forward
	const point = await attachPoint(port);
	if (entry.attachedPort === point.key) return;
	// A CLI session left from an earlier browser is ended first; an error here only means there was none
	await cli(entry.cli, ['detach'], 10_000);
	const attached = await cli(entry.cli, ['attach', `--cdp=${point.url}`], 30_000);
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
 * Makes `tab` the tab the session's CLI session acts on. The CLI selects by position, so the position is found from the CLI's own list by
 * address and title, and, when two tabs look the same, by a one-time mark the bridge sets in the right page.
 */
export async function selectTab(
	entry: SessionEntry,
	tab: OwnedTab,
	port: number,
	cli: CliRunner
): Promise<void> {
	const target = (await listTargets(port)).find((t) => t.id === tab.targetId);
	if (!target) throw new Error(`Tab ${tab.handle} was closed.`);
	const listed = parseCliTabs((await cli(entry.cli, ['tab-list'], 20_000)).out);
	let matches = listed.filter((t) => t.url === target.url && t.title === target.title);
	if (!matches.length) matches = listed.filter((t) => t.url === target.url);
	let index: number | null = matches.length === 1 ? matches[0].index : null;
	if (index === null && matches.length > 1) {
		const mark = `afb${randomBytes(8).toString('hex')}`;
		await withBridge(port, async (browser) => {
			const page = await pageOfTarget(browser, tab.targetId);
			await page?.evaluate((m) => ((globalThis as Record<string, unknown>).__afbTab = m), mark);
		});
		for (const candidate of matches) {
			await cli(entry.cli, ['tab-select', String(candidate.index)], 20_000);
			const read = await cli(entry.cli, ['eval', '() => globalThis.__afbTab ?? ""'], 20_000);
			if (read.out.includes(mark)) {
				index = candidate.index;
				break;
			}
		}
	}
	if (index === null) throw new Error(`Tab ${tab.handle} could not be found in the browser.`);
	const picked = await cli(entry.cli, ['tab-select', String(index)], 20_000);
	if (!picked.ok) throw new Error(`Tab ${tab.handle} could not be selected.`);
	entry.current = tab.handle;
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
 * Opens a tab the session owns and makes it the current one. A plain tab lives in the signed-in profile; a clean tab is for a mockup or a
 * local draft, and with a browser that has no window it lives in an isolated context with no saved state, kept after this short command ends.
 */
export async function openTab(
	registry: Registry,
	entry: SessionEntry,
	port: number,
	cli: CliRunner,
	o: { url: string; clean: boolean }
): Promise<OwnedTab> {
	// One session never fills the browser with tabs: it reuses its tab with goto, or closes one first
	if (entry.tabs.length >= MAX_TABS_PER_SESSION)
		throw new Error(
			`This session already owns ${entry.tabs.length} tabs (${entry.tabs.map((t) => t.handle).join(', ')}), the most one session may have. Use goto in a tab you have, or close one first: agent-flow-board browser tab-close <handle>`
		);
	let targetId = '';
	let cleanContext: string | undefined;
	// Chrome shows an isolated context as a window of its own. With a visible browser that looks like a second browser popping up over
	// the person's work, and every tab must stay in the one window: so a clean tab is isolated only when the browser has no window, and
	// with a window it is an ordinary tab of that window (it still opens only what a clean tab may open)
	const isolate = o.clean && readState()?.window === 'hidden';
	if (isolate) {
		await withBridge(port, async (browser) => {
			const session = await browser.newBrowserCDPSession();
			const made = (await session.send('Target.createBrowserContext', {
				disposeOnDetach: false
			})) as { browserContextId: string };
			cleanContext = made.browserContextId;
			try {
				const target = (await session.send('Target.createTarget', {
					url: o.url,
					browserContextId: cleanContext
				})) as { targetId: string };
				targetId = target.targetId;
			} catch (e) {
				// No tab was made, so nothing would ever remove the context that was made for it
				await session
					.send('Target.disposeBrowserContext', { browserContextId: cleanContext })
					.catch(() => undefined);
				throw e;
			}
		});
	} else {
		const before = new Set((await listTargets(port)).map((t) => t.id));
		const made = await cli(entry.cli, ['tab-new', o.url], COMMAND_TIMEOUT_MS);
		if (!made.ok) throw new Error('The tab could not be opened.');
		const fresh = (await listTargets(port)).filter((t) => !before.has(t.id));
		// The person may open a tab of their own in the same moment: the one at the asked address is ours
		targetId = (fresh.find((t) => t.url === o.url) ?? fresh[0])?.id ?? '';
	}
	if (!targetId) throw new Error('The tab was opened but could not be found. Try again.');
	const tab: OwnedTab = {
		handle: `t${registry.nextTab++}`,
		targetId,
		cleanContext,
		...(o.clean ? { clean: true } : {})
	};
	entry.tabs.push(tab);
	if (isolate) await selectTab(entry, tab, port, cli);
	else entry.current = tab.handle;
	return tab;
}

/** Closes a tab the session owns, and the isolated context of a clean one. */
export async function closeTab(entry: SessionEntry, tab: OwnedTab, port: number): Promise<void> {
	await closeTarget(port, tab.targetId);
	if (tab.cleanContext)
		await withBridge(port, async (browser) => {
			const session = await browser.newBrowserCDPSession();
			await session
				.send('Target.disposeBrowserContext', { browserContextId: tab.cleanContext as string })
				.catch(() => undefined);
		}).catch(() => undefined);
	entry.tabs = entry.tabs.filter((t) => t.handle !== tab.handle);
	if (entry.current === tab.handle) entry.current = null;
}
