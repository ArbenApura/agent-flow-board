// `agent-flow-board browser <command>`: A THIN ROUTER OVER THE AGENT CLI THAT PLAYWRIGHT BUNDLES, WITH AN ALLOWLIST (AFB-20261128-1126)
// The bridge does not reimplement the browser commands. It decides which command may run, on which tab, and what leaves in the output:
// - only the commands in ALLOWED run; the rest are refused in one line (cookies, storage, saved state, raw code, routing, recording);
// - a command runs on a tab the session owns, and never when that tab is gone (the CLI would silently use somebody else's tab);
// - only http and https addresses are opened; a local draft or a mockup opens in a clean tab with no saved state;
// - uploads come only from the session's scratch folder; every output is redacted; the log keeps the host only.
// Loaded by cli.ts with a dynamic import, so the hooks never load the browser code.
// IMPORTED DEP-MODULES
import { appendFileSync, existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// IMPORTED MODULES
import { pidAlive } from '../inspect/lock.js';
import { hidePort, hostOf, redact } from './redact.js';
import { browserStatus, ensureProxy, listTargets, openForSignIn, resetProfile, showBrowser, startBrowser, stopBrowser } from './service.js';
import { cliEntry, closeTab, COMMAND_TIMEOUT_MS, currentTab, dropGone, endSession, ensureAttached, entryOf, openTab, realCli, recoverAfterTimeout, selectTab, sweepIdle } from './sessions.js';
import { browserChoice, browserKind, installedChrome, logFile, readRegistry, readState, saveBrowserChoice, saveWindowChoice, scratchDir, SESSION_ID, windowChoice, withBrowserLock, writeRegistry, writeState } from './state.js';
// -- CONSTANTS -- //
/** Commands passed to the bundled CLI under the same name, on the session's current tab. */
const PASS_THROUGH = new Set([
    'snapshot',
    'find',
    'click',
    'dblclick',
    'fill',
    'type',
    'press',
    'hover',
    'select',
    'check',
    'uncheck',
    'drag',
    'eval',
    'console',
    'requests',
    'request',
    'request-headers',
    'request-body',
    'response-headers',
    'response-body',
    'dialog-accept',
    'dialog-dismiss',
    'reload',
    'go-back',
    'go-forward',
    'set-color-scheme',
    'clear-color-scheme',
    'set-reduced-motion',
    'clear-reduced-motion',
    'mousewheel'
]);
/** Friendlier names for two of them. */
const ALIASES = { back: 'go-back', forward: 'go-forward' };
/** Commands the wrapper answers itself. */
const OWN = new Set([
    'start',
    'stop',
    'status',
    'show',
    'hide',
    'window',
    'done',
    'reset-profile',
    'use',
    'signin',
    'open',
    'tab-new',
    'tab-list',
    'tab-select',
    'tab-close',
    'goto',
    'viewport',
    'upload',
    'screenshot',
    'capture',
    'help'
]);
/** Flags of the bundled CLI that would move a session, a profile or a file outside what the wrapper allows. */
const REFUSED_FLAGS = [
    '--filename',
    '--config',
    '--cdp',
    '--endpoint',
    '--extension',
    '--profile',
    '--persistent',
    '--browser',
    '-s'
];
/** The log is cut back to its newer half when it passes this size. */
const LOG_MAX_BYTES = 512 * 1024;
const MAX_VIEWPORT = 4000;
export const USAGE = `Usage: agent-flow-board browser <command> --session <id> [arguments]
  start [--yes] | stop | status | reset-profile --yes | use chrome|chromium|auto
  window hidden | window visible [--position <left>,<top>] [--maximized | --size <width>x<height>]     the person's choice; hidden (no window) is the default
  show | hide      for this run only, on the person's word: start it again with a window so they can watch, and put it away again. Both close every session's tabs
  signin <url>     open the same browser and profile with nothing driving it, for a sign-in a site refuses in a driven browser (Google)
  open <url> [--clean] [--width <px> --height <px>]     open a tab this session owns, at most 3 (tab-new is the same); reuse a tab with goto. --clean is for a mockup or a local draft: without sign-ins when the browser has no window, an ordinary tab of the one window when it has
  done             ALWAYS the last browser command of a session: closes its tabs, removes its scratch pictures, stops a browser nobody uses
  tab-list | tab-select <handle> | tab-close [handle]
  goto <url> | back | forward | reload | viewport <width> <height>
  snapshot | find <text> | click <ref> | dblclick <ref> | fill <ref> <text> | type <text> | press <key> | hover <ref>
  select <ref> <value> | check <ref> | uncheck <ref> | drag <from> <to> | upload <file in the scratch folder>
  eval <function> [ref] | console | requests | request <n> | request-headers <n> | request-body <n> | response-headers <n> | response-body <n>
  dialog-accept [text] | dialog-dismiss | set-color-scheme light|dark | screenshot
  capture --width <px> --height <px> --mode light|dark --out <file.png> [--mode-attr <name>] [--mark '<ref>|change|look|problem|<text>']
The session id is the one the board gave this conversation (or set AFB_SESSION).`;
// -- FUNCTIONS -- //
/** Splits the arguments into positionals and flags. A flag takes the next word as its value unless that word is another flag. */
export function parseArgs(argv, booleans = ['--clean', '--yes', '--maximized', '--keep-scratch']) {
    const positional = [];
    const flags = new Map();
    for (let i = 0; i < argv.length; i++) {
        const word = argv[i];
        if (!word.startsWith('--') && word !== '-s') {
            positional.push(word);
            continue;
        }
        const eq = word.indexOf('=');
        if (eq > 0)
            flags.set(word.slice(0, eq), word.slice(eq + 1));
        else if (booleans.includes(word) || i + 1 >= argv.length || argv[i + 1].startsWith('--'))
            flags.set(word, true);
        else
            flags.set(word, argv[++i]);
    }
    return { positional, flags };
}
/** The version of this bridge, named when another bridge refuses to take over its browser. */
export function bridgeVersion() {
    try {
        const here = dirname(fileURLToPath(import.meta.url));
        const pkg = JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8'));
        return pkg && typeof pkg === 'object'
            ? String(pkg.version ?? '')
            : '';
    }
    catch {
        return '';
    }
}
/**
 * The address a tab may open. Only http and https in the signed-in profile. A clean tab may also open a local .html draft, given as a
 * path. A signed mockup address (it carries exp and sig) is only ever opened clean. Throws one plain sentence otherwise.
 */
export function checkAddress(raw, clean) {
    if (!raw)
        throw new Error('Say which address to open.');
    if (clean && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
        const file = resolve(raw);
        if (!['.html', '.htm'].includes(extname(file).toLowerCase()) || !existsSync(file))
            throw new Error('A clean tab opens an http or https address, or a local .html file that exists.');
        return pathToFileURL(file).href;
    }
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        throw new Error(`"${raw.slice(0, 80)}" is not an address. Give the whole address, starting with http:// or https://.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new Error('Only http and https addresses are opened.');
    if (!clean && url.searchParams.has('sig') && url.searchParams.has('exp'))
        throw new Error('A mockup address is opened in a clean tab, never in the signed-in profile: add --clean.');
    return url.href;
}
/** True when `file` is inside `folder` (and not the folder itself). */
export function isInside(folder, file) {
    // A link inside the folder that points outside it is outside: both sides are followed to where they really are, when they exist
    const real = (path) => {
        try {
            return realpathSync(path);
        }
        catch {
            return resolve(path);
        }
    };
    const rel = relative(real(folder), real(file));
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}
/** A whole number of pixels within sensible bounds, or a plain error. */
export function pixels(value, what) {
    const n = Number(value);
    if (value === true || value === undefined || !Number.isInteger(n) || n < 200 || n > MAX_VIEWPORT)
        throw new Error(`The ${what} must be a whole number of pixels between 200 and ${MAX_VIEWPORT}.`);
    return n;
}
/** One line in the local log: the time, the session, the command and the host. Never a path, a query, typed text or page content. */
function logLine(session, command, host) {
    try {
        const file = logFile();
        if (existsSync(file) && statSync(file).size > LOG_MAX_BYTES) {
            const text = readFileSync(file, 'utf8');
            writeFileSync(file, text.slice(text.indexOf('\n', text.length / 2) + 1), { mode: 0o600 });
        }
        appendFileSync(file, `${new Date().toISOString()} ${session} ${command} ${host}\n`, {
            mode: 0o600
        });
    }
    catch {
        /* The log is a convenience: a full disk never fails a command */
    }
}
/**
 * The CLI adds its own list of every tab of the browser, by position, to most answers. That list names other sessions' tabs and the
 * person's own, and its positions are exactly what an agent must not use, so it is cut out: `tab-list` gives the session's own tabs.
 */
export const withoutTabList = (text) => text.replace(/^### Open tabs\r?\n(?:(?!### ).*\r?\n?)*/m, '');
const tabLine = (tab, entry, title, url) => `- ${tab.handle}${entry.current === tab.handle ? ' (current)' : ''}${tab.clean || tab.cleanContext ? ' [clean]' : ''} [${title}](${url})`;
/**
 * Runs one browser command and returns the exit code. `argv` is everything after the word `browser`.
 * 0 is done, 1 is a refusal or a failure said in one line, 2 is a usage mistake.
 */
export async function runBrowserCommand(argv, io) {
    const cli = io.cli ?? realCli;
    const name = ALIASES[argv[0] ?? ''] ?? argv[0] ?? 'help';
    const { positional, flags } = parseArgs(argv.slice(1));
    const fail = (line, code = 1) => {
        io.log(line);
        return code;
    };
    if (name === 'help' || name === '--help') {
        io.out(USAGE + '\n');
        return 0;
    }
    if (name === 'proxy-run') {
        // THE QUIET DOOR ITSELF. Started by the bridge beside a browser with a window, never by a person or an agent: it runs until the
        // browser is gone or another door has taken its place, and prints nothing
        const browserPort = Number(positional[0]);
        const mine = readState();
        if (!Number.isInteger(browserPort) || !mine || mine.port !== browserPort)
            return 1;
        const { runProxy } = await import('./proxy.js');
        await runProxy({
            browserPort,
            // Read strictly: a list that is being written this moment must not look like "no session owns a tab"
            tabs: () => Object.values(readRegistry(true).sessions).flatMap((entry) => entry.tabs.map((tab) => tab.targetId)),
            ready: (port) => {
                const now = readState();
                if (now && now.port === browserPort)
                    writeState({ ...now, proxyPort: port, proxyPid: process.pid });
            },
            alive: async () => {
                const now = readState();
                return Boolean(now && now.port === browserPort && now.proxyPid === process.pid && pidAlive(now.pid));
            }
        }).catch(() => undefined);
        return 0;
    }
    if (!OWN.has(name) && !PASS_THROUGH.has(name))
        return fail(`"${name}" is not a command of the AFB Browser. Cookies, storage, saved state, raw code, routing, recording and window resizing are not offered. Run: agent-flow-board browser help`);
    try {
        // THE SERVICE COMMANDS NEED NO SESSION
        if (name === 'status') {
            const s = await browserStatus();
            io.out(JSON.stringify({
                installed: Boolean(cliEntry()),
                // Which browser it is on this computer: the installed Chrome, or the Chromium the bridge downloads
                browser: s.state
                    ? s.state.chromium === 'chrome'
                        ? 'chrome'
                        : 'chromium'
                    : browserKind(),
                choice: browserChoice(),
                // `hidden` has no window; the saved choice applies from the next start, `show` and `hide` change one run
                window: s.state ? (s.state.window ?? 'visible') : windowChoice().mode,
                running: s.running,
                profile: s.profile,
                startedBy: s.state ? `bridge ${s.state.bridge}, Playwright ${s.state.playwright}` : null,
                otherVersion: s.foreign,
                sessions: Object.keys(readRegistry().sessions).length
            }) + '\n');
            return 0;
        }
        if (name === 'use') {
            // Which browser the AFB Browser is. Each has a profile of its own, so the sign-ins of one are not those of the other
            const choice = positional[0];
            if (choice !== 'chrome' && choice !== 'chromium' && choice !== 'auto')
                return fail('Say which browser: agent-flow-board browser use chrome | chromium | auto (auto takes the installed Chrome when there is one).', 2);
            if ((await browserStatus()).running)
                return fail('Stop the browser first: agent-flow-board browser stop');
            if (choice === 'chrome' && !installedChrome())
                return fail('Google Chrome is not installed on this computer.');
            saveBrowserChoice(choice);
            io.out(`The AFB Browser is ${browserKind() === 'chrome' ? 'your installed Chrome, with a profile of its own' : "the bridge's own Chromium"}.\n`);
            return 0;
        }
        if (name === 'start') {
            await withBrowserLock(() => startBrowser({
                yes: flags.get('--yes') === true,
                bridgeVersion: bridgeVersion(),
                log: io.log
            }));
            io.out('The AFB Browser is running.\n');
            return 0;
        }
        if (name === 'stop') {
            const stopped = await withBrowserLock(async () => {
                const registry = readRegistry();
                for (const entry of Object.values(registry.sessions))
                    await cli(entry.cli, ['detach'], 10_000);
                writeRegistry({ nextTab: registry.nextTab, sessions: {} });
                return stopBrowser();
            });
            io.out(stopped
                ? 'The AFB Browser is stopped. Its sign-ins are kept.\n'
                : 'The AFB Browser was not running.\n');
            return 0;
        }
        if (name === 'reset-profile') {
            await withBrowserLock(() => resetProfile(flags.get('--yes') === true));
            io.out('The profile of the AFB Browser is deleted.\n');
            return 0;
        }
        if (name === 'signin') {
            // A SIGN-IN THE SITE REFUSES IN A DRIVEN BROWSER: THE SAME BROWSER AND PROFILE, OPENED WITH NOTHING DRIVING IT, FOR THE PERSON'S OWN HANDS
            const url = checkAddress(positional[0], false);
            await withBrowserLock(async () => {
                const registry = readRegistry();
                for (const entry of Object.values(registry.sessions))
                    await cli(entry.cli, ['detach'], 10_000);
                writeRegistry({ nextTab: registry.nextTab, sessions: {} });
                await stopBrowser();
                await openForSignIn(url);
            });
            io.out(`A plain browser window is open on ${hostOf(url)} with the AFB Browser profile and nothing driving it. The person signs in there and closes that window. The next browser command starts the AFB Browser again with the sign-in kept; every session opens its tabs again.\n`);
            return 0;
        }
        if (name === 'show' || name === 'hide') {
            // FOR THIS RUN ONLY: A HIDDEN BROWSER IS STARTED AGAIN WITH A WINDOW SO THE PERSON CAN WATCH, AND `hide` PUTS IT BACK. THE SAVED CHOICE STAYS
            const want = name === 'show' ? 'visible' : 'hidden';
            // The state is read under the lock: two sessions that ask for the same thing at once must not start the browser again twice
            const already = await withBrowserLock(async () => {
                const s = await browserStatus();
                if (s.state && (s.state.window ?? 'visible') === want) {
                    if (want === 'visible')
                        await showBrowser(s.state.port);
                    return true;
                }
                const registry = readRegistry();
                for (const entry of Object.values(registry.sessions))
                    await cli(entry.cli, ['detach'], 10_000);
                writeRegistry({ nextTab: registry.nextTab, sessions: {} });
                await stopBrowser();
                await startBrowser({ bridgeVersion: bridgeVersion(), log: io.log, window: want });
                return false;
            });
            if (already) {
                io.out(want === 'visible'
                    ? 'The AFB Browser window is in front.\n'
                    : 'The AFB Browser already runs with no window.\n');
                return 0;
            }
            io.out(want === 'visible'
                ? 'The AFB Browser now has a window, for this run. Every session opens its tabs again. Put it away with: agent-flow-board browser hide\n'
                : 'The AFB Browser runs with no window again. Every session opens its tabs again.\n');
            return 0;
        }
        if (name === 'window') {
            // THE PERSON'S STANDING CHOICE FOR THIS COMPUTER: NO WINDOW (THE DEFAULT), OR A WINDOW AT A PLACE AND SIZE, FOR EXAMPLE ON A SECOND SCREEN
            const mode = positional[0];
            if (mode === undefined) {
                io.out(JSON.stringify(windowChoice()) + '\n');
                return 0;
            }
            const pair = (value, sep, what) => {
                if (value === undefined)
                    return undefined;
                // Digits only (a place may be negative: a screen to the left), so an empty part is never read as 0; a size is at least 200
                const words = value === true ? [] : value.split(sep);
                const parts = words.map(Number);
                const shape = what === 'position' ? /^-?\d{1,5}$/ : /^\d{3,5}$/;
                if (parts.length !== 2 ||
                    !words.every((w) => shape.test(w)) ||
                    !parts.every((n) => Math.abs(n) <= 20000 && (what === 'position' || n >= 200)))
                    throw new Error(`The ${what} is two whole numbers, such as ${what === 'position' ? '1920,0' : '1600x1000'}.`);
                return [parts[0], parts[1]];
            };
            if (mode !== 'hidden' && mode !== 'visible')
                return fail('Say: agent-flow-board browser window hidden, or: browser window visible [--position <left>,<top>] [--maximized | --size <width>x<height>]. A second screen to the right of a 1920 wide one starts at 1920,0.', 2);
            // The place and the size are kept when only the mode changes, so a person can go between hidden and their second screen with one word,
            // and the sign-in window of a hidden browser still opens where they put it
            const saved = windowChoice();
            const choice = {
                mode,
                position: pair(flags.get('--position'), ',', 'position') ?? saved.position,
                size: flags.has('--maximized')
                    ? 'maximized'
                    : (pair(flags.get('--size'), 'x', 'size') ?? saved.size)
            };
            saveWindowChoice(choice);
            io.out((mode === 'hidden'
                ? 'The AFB Browser runs with no window from its next start.'
                : `The AFB Browser opens a window${choice.position ? ` at ${choice.position.join(',')}` : ''}${choice.size === 'maximized' ? ', maximized' : choice.size ? `, ${choice.size.join(' by ')}` : ''} from its next start. With a window, its taskbar button can flash when an agent changes tabs.`) +
                ((await browserStatus()).running
                    ? ' It is running now: agent-flow-board browser stop, and the next command starts it the new way.'
                    : '') +
                '\n');
            return 0;
        }
        // EVERY OTHER COMMAND BELONGS TO A SESSION
        const session = String(flags.get('--session') ?? process.env.AFB_SESSION ?? '');
        if (!SESSION_ID.test(session))
            return fail('Say which session this is: --session <id> (the session id the board gave this conversation).', 2);
        for (const refused of REFUSED_FLAGS)
            if (flags.has(refused))
                return fail(`The flag ${refused} is not offered by the AFB Browser.`);
        if (name === 'done') {
            // THE SESSION IS FINISHED WITH THE BROWSER: ITS TABS, ITS CLI SESSION AND ITS SCRATCH PICTURES GO, AND A BROWSER NOBODY USES IS STOPPED.
            // IT NEVER STARTS A BROWSER THAT IS NOT RUNNING
            const keepScratch = flags.get('--keep-scratch') === true;
            const report = await withBrowserLock(async () => {
                const s = await browserStatus();
                const registry = readRegistry();
                const port = s.state?.port ?? null;
                // The end-of-conversation hook keeps the pictures: a conversation can end before its captures were pushed
                const closed = await endSession(registry, session, port, cli, !keepScratch);
                if (port !== null)
                    await sweepIdle(registry, port, cli);
                writeRegistry(registry);
                const left = Object.keys(registry.sessions).length;
                const stopped = port !== null && left === 0 ? await stopBrowser() : false;
                return { closed, left, stopped };
            });
            logLine(session, name, '');
            io.out(`Closed ${report.closed} tab${report.closed === 1 ? '' : 's'} of this session${keepScratch ? '' : ' and removed its scratch pictures'}. ${report.stopped ? 'No session uses the AFB Browser, so it is stopped; its sign-ins are kept.' : report.left ? `${report.left} other session${report.left === 1 ? ' still uses' : 's still use'} the AFB Browser.` : 'The AFB Browser was not running.'}\n`);
            return 0;
        }
        return await withBrowserLock(async () => {
            // A browser with a window is reached through the quiet door, so a new or a selected tab never makes the taskbar button flash
            const state = await ensureProxy(await startBrowser({
                yes: flags.get('--yes') === true,
                bridgeVersion: bridgeVersion(),
                log: io.log
            }));
            const registry = readRegistry();
            await sweepIdle(registry, state.port, cli);
            const entry = entryOf(registry, session);
            entry.lastUsed = Date.now();
            const save = () => writeRegistry(registry);
            try {
                await ensureAttached(entry, state.port, cli);
                const targets = await listTargets(state.port);
                const gone = dropGone(entry, targets);
                const need = () => {
                    const tab = currentTab(entry);
                    if (!tab)
                        throw new Error(gone.length
                            ? `This session's tab (${gone.join(', ')}) was closed. Open one: agent-flow-board browser open <url> --session ${session}`
                            : `This session has no tab yet. Open one: agent-flow-board browser open <url> --session ${session}`);
                    return tab;
                };
                /** Runs a CLI command on the session's tab, prints its redacted output and recovers the session after a timeout. */
                const pass = async (args) => {
                    const done = await cli(entry.cli, args, COMMAND_TIMEOUT_MS);
                    if (done.timedOut) {
                        await recoverAfterTimeout(entry, state.port, cli);
                        return fail(`The page did not answer "${args[0]}" within ${COMMAND_TIMEOUT_MS / 1000} seconds. The session was attached again.`);
                    }
                    io.out(hidePort(hidePort(redact(withoutTabList(done.out)), state.port), state.proxyPort));
                    return done.ok ? 0 : 1;
                };
                /**
                 * Gives a tab the size its session asked for. The CLI's `resize` is per tab here, not the window (proved in the plan's phase 0).
                 * After a capture the CLI still believes its last size is in force and would skip the same size, so `again` first asks for
                 * another height.
                 */
                const applyViewport = async (tab, again = false) => {
                    if (!tab.viewport)
                        return;
                    const { width, height } = tab.viewport;
                    if (again)
                        await cli(entry.cli, ['resize', String(width), String(height + 1)], 20_000);
                    await cli(entry.cli, ['resize', String(width), String(height)], 20_000);
                };
                if (name === 'open' || name === 'tab-new') {
                    const clean = flags.get('--clean') === true;
                    const url = checkAddress(positional[0], clean);
                    const tab = await openTab(registry, entry, state.port, cli, { url, clean });
                    if (flags.has('--width') || flags.has('--height')) {
                        tab.viewport = {
                            width: pixels(flags.get('--width'), 'width'),
                            height: pixels(flags.get('--height'), 'height')
                        };
                        await applyViewport(tab);
                    }
                    logLine(session, name, hostOf(url));
                    io.out(`Opened ${tab.handle}${clean ? ' (clean, no sign-ins)' : ''}.\n`);
                    return pass(['snapshot']);
                }
                if (name === 'tab-list') {
                    const byId = new Map(targets.map((t) => [t.id, t]));
                    io.out((entry.tabs.length
                        ? entry.tabs
                            .map((t) => tabLine(t, entry, byId.get(t.targetId)?.title ?? '', redact(byId.get(t.targetId)?.url ?? '')))
                            .join('\n')
                        : 'This session owns no tab.') + '\n');
                    return 0;
                }
                if (name === 'tab-select') {
                    const tab = entry.tabs.find((t) => t.handle === positional[0]);
                    if (!tab)
                        return fail("Say which of this session's tabs: a handle from tab-list, such as t1. A position is not accepted.");
                    await selectTab(entry, tab, state.port, cli);
                    await applyViewport(tab);
                    io.out(`${tab.handle} is the current tab.\n`);
                    return 0;
                }
                if (name === 'tab-close') {
                    const tab = positional[0]
                        ? entry.tabs.find((t) => t.handle === positional[0])
                        : currentTab(entry);
                    if (!tab)
                        return fail("Say which of this session's tabs to close: a handle from tab-list.");
                    await closeTab(entry, tab, state.port);
                    io.out(`Closed ${tab.handle}.\n`);
                    return 0;
                }
                const tab = need();
                if (name === 'goto') {
                    const url = checkAddress(positional[0], Boolean(tab.clean || tab.cleanContext));
                    logLine(session, name, hostOf(url));
                    return pass(['goto', url]);
                }
                if (name === 'viewport') {
                    tab.viewport = {
                        width: pixels(positional[0], 'width'),
                        height: pixels(positional[1], 'height')
                    };
                    await applyViewport(tab);
                    io.out(`${tab.handle} is ${tab.viewport.width} by ${tab.viewport.height}.\n`);
                    return 0;
                }
                if (name === 'upload') {
                    const scratch = scratchDir(session);
                    if (!positional.length)
                        return fail(`Say which file to upload. It must be in ${scratch}.`);
                    for (const file of positional)
                        if (!isInside(scratch, file) || !existsSync(file))
                            return fail(`Only files inside this session's scratch folder are uploaded: ${scratch}`);
                    logLine(session, name, hostOf(targets.find((t) => t.id === tab.targetId)?.url));
                    return pass(['upload', ...positional.map((f) => resolve(f))]);
                }
                if (name === 'screenshot') {
                    // A picture for looking only: the visible part of the tab, saved in the scratch folder. Pictures for the board come from `capture`
                    const file = join(scratchDir(session), `look-${Date.now()}.png`);
                    const code = await pass(['screenshot', `--filename=${file}`]);
                    if (code === 0)
                        io.out(`Saved ${file}\n`);
                    return code;
                }
                if (name === 'capture') {
                    const { runCapture } = await import('./capture.js');
                    try {
                        return await runCapture({
                            session,
                            entry,
                            tab,
                            port: state.port,
                            cli,
                            flags,
                            argv: argv.slice(1),
                            io
                        });
                    }
                    finally {
                        // The capture's own size ends with it: the size the session asked for is put back, also after a failure
                        await applyViewport(tab, true);
                    }
                }
                // The bundled CLI reads a word that starts with a dash as one of its own options, whatever the wrapper meant by it
                if (positional.some((word) => /^-[A-Za-z]/.test(word)))
                    return fail('An argument that starts with a dash and a letter is not passed on. Put the text in the page another way (for example fill the field in two parts).');
                logLine(session, name, hostOf(targets.find((t) => t.id === tab.targetId)?.url));
                return pass([name, ...positional]);
            }
            finally {
                save();
            }
        });
    }
    catch (e) {
        // An error of the browser tool may name the browser's own address: it is never shown
        const now = readState();
        return fail(hidePort(hidePort(redact(e instanceof Error ? e.message : String(e)), now?.port), now?.proxyPort));
    }
}
