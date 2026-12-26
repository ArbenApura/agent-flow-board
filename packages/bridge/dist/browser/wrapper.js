// `agent-flow-board browser <command>`: A THIN ROUTER OVER THE AGENT CLI THAT PLAYWRIGHT BUNDLES, WITH AN ALLOWLIST (AFB-20261128-1126)
// The bridge does not reimplement the browser commands. It decides which command may run, on which tab, and what leaves in the output:
// - only the commands in ALLOWED run; the rest are refused in one line (cookies, storage, saved state, raw code, routing, recording);
// - a command runs on a tab the session owns, and never when that tab is gone (the CLI would silently use somebody else's tab);
// - only http and https addresses are opened; a local draft or a mockup opens in a clean tab with no saved state;
// - uploads come only from the session's scratch folder; every output is redacted; the log keeps the host only.
// Loaded by cli.ts with a dynamic import, so the hooks never load the browser code.
// IMPORTED DEP-MODULES
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// IMPORTED MODULES
import { pidAlive } from '../inspect/lock.js';
import { listPages } from './cdp.js';
import { browserUsage } from './memory.js';
import { hidePort, hostOf, redact } from './redact.js';
import { browserStatus, closeTarget, ensureProxy, openForSignIn, resetProfile, showBrowser, startBrowser, stopBrowser } from './service.js';
import { claimPopups, cliEntry, closeTab, COMMAND_TIMEOUT_MS, currentTab, dropGone, endSession, ensureAttached, entryOf, leftovers, openTab, popupsOf, realCli, recoverAfterTimeout, selectTab, sweepIdle } from './sessions.js';
import { browserChoice, browserHome, browserKind, clearState, familyOf, HELPER_NAME, helperKey, installedChrome, isBoardSession, logFile, readRegistry, readState, saveBrowserChoice, saveWindowChoice, scratchDir, SESSION_ID, SESSION_IDLE_MS, whenSessionFree, windowChoice, withBrowserLock, withSessionLock, withWorkSlot, writeRegistry, writeState } from './state.js';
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
    'sweep',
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
/** The log is cut back to its newer half when it passes this size: about ten busy days. */
const LOG_MAX_BYTES = 2 * 1024 * 1024;
/** Page commands that can open another tab, so the pages are looked at once more when they end. */
const MAY_OPEN = new Set([
    'click',
    'dblclick',
    'press',
    'type',
    'fill',
    'select',
    'check',
    'uncheck',
    'drag',
    'hover',
    'eval',
    'upload',
    'dialog-accept',
    'goto',
    'reload'
]);
/** How long `done` waits for a helper that is in the middle of a command before it ends it. */
const HELPER_WAIT_MS = 10_000;
/** What the CLI says when its process for a session is gone. Nothing was done then, so the command may run again. */
const CLI_GONE = /Browser '[^']*' is not open/i;
const MAX_VIEWPORT = 4000;
export const USAGE = `Usage: agent-flow-board browser <command> --session <id> [arguments]
  start [--yes] | stop | status [--who] | reset-profile --yes | use chrome|chromium|auto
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
The session id is the one the board gave this conversation (or set AFB_SESSION). A helper agent (a subagent, a parallel worker) uses its lead's session id with a short name of its own on every command, --session <id> --helper <name> (or AFB_HELPER): it gets a tab of its own, shares the lead's 3 tabs, and ends with done --session <id> --helper <name>. The lead's done ends its helpers too.
status says how much memory, how many tabs and which sessions there are, with no names; status --who names them, for a person at a terminal. The hooks run sweep: it ends sessions that were quiet for 30 minutes and stops a browser with no window that nobody uses.`;
// -- FUNCTIONS -- //
/** Splits the arguments into positionals and flags. A flag takes the next word as its value unless that word is another flag. */
export function parseArgs(argv, booleans = ['--clean', '--yes', '--maximized', '--keep-scratch', '--who']) {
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
/**
 * One line in the local log: the time, the session, the command, the host, and what the command spent its time on: `wait` for locks, `held`
 * the browser lock, `took` in all, in milliseconds. Never a path, a query, typed text, a folder or page content.
 */
function logLine(session, command, host, facts = {}) {
    try {
        const more = Object.entries(facts)
            .map(([name, value]) => ` ${name}=${Math.round(value)}`)
            .join('');
        appendFileSync(logFile(), `${new Date().toISOString()} ${session} ${command} ${host || '-'}${more}\n`, { mode: 0o600 });
    }
    catch {
        /* The log is a convenience: a full disk never fails a command */
    }
}
/** Cuts a log that grew too long back to its newer half, in one swap, so a command that adds a line meanwhile never meets half a file. */
function trimLog() {
    try {
        const file = logFile();
        if (!existsSync(file) || statSync(file).size <= LOG_MAX_BYTES)
            return;
        const text = readFileSync(file, 'utf8');
        const temp = `${file}.${process.pid}.tmp`;
        writeFileSync(temp, text.slice(text.indexOf('\n', text.length / 2) + 1), { mode: 0o600 });
        renameSync(temp, file);
    }
    catch {
        /* The next one tries again */
    }
}
/**
 * True when the sweep may stop the browser: no session has an entry, it has been up as long as a quiet session may be, and it has no window.
 * With a window the person may have tabs of their own in it, so it is theirs to close. A start time that cannot be read never counts.
 */
export function nobodyUses(state, registry, now = Date.now()) {
    return (state.window === 'hidden' &&
        Object.keys(registry.sessions).length === 0 &&
        now - Date.parse(state.startedAt) >= SESSION_IDLE_MS);
}
/** Removes the scratch folders of a session's helpers, also of one that went quiet and was ended before. */
function removeHelperScratch(session) {
    try {
        const root = join(browserHome(), 'scratch');
        for (const name of readdirSync(root))
            if (name.startsWith(`${session}.`))
                rmSync(join(root, name), { recursive: true, force: true });
    }
    catch {
        /* No scratch folder yet */
    }
}
/** Closes what nobody owns any more and hands a session the pages its own tabs opened. With a window nothing is touched: see `leftovers`. */
export async function tidyPages(registry, state, pages, name) {
    if (state.window !== 'hidden')
        return [];
    const close = (id) => closeTarget(state.port, id);
    const lines = name ? await claimPopups(registry, name, pages, close) : [];
    for (const id of leftovers(registry, pages))
        await close(id);
    return lines;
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
            const who = flags.get('--who') === true;
            if (who && !io.person)
                return fail('status --who names the folders and sessions of other work, so it answers only a person in a terminal. status says the same with no names.');
            const registry = readRegistry();
            const usage = s.state ? await browserUsage(s.state.port, 20_000) : null;
            const pages = s.state ? await listPages(s.state.port).catch(() => null) : null;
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
                memoryMB: usage?.memoryMB ?? null,
                processes: usage?.processes ?? null,
                tabs: pages?.length ?? null,
                sessions: Object.keys(registry.sessions).length,
                use: Object.entries(registry.sessions).map(([key, entry]) => ({
                    kind: entry.parent ? 'helper' : isBoardSession(key) ? 'session' : 'other name',
                    tabs: entry.tabs.length,
                    quietMinutes: Math.max(0, Math.floor((Date.now() - entry.lastUsed) / 60_000)),
                    ...(who ? { session: key, folder: entry.folder ?? null } : {})
                }))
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
        if (name === 'sweep') {
            // WHAT SESSIONS LEFT BEHIND, CLEANED UP WITHOUT ANYBODY ASKING: THE HOOKS OF EVERY CODING TOOL RUN THIS (hooks/browserSweep.ts).
            // IT NEVER STARTS A BROWSER. ONE SESSION AT A TIME, SO THE BROWSER LOCK IS FREE BETWEEN TWO OF THEM
            let swept = 0;
            for (let more = true; more;) {
                more = await withBrowserLock(async () => {
                    const s = await browserStatus();
                    const registry = readRegistry();
                    const ended = await sweepIdle(registry, s.state?.port ?? null, cli, Date.now(), 1);
                    swept += ended;
                    if (ended)
                        writeRegistry(registry);
                    return ended > 0;
                });
            }
            const stopped = await withBrowserLock(async () => {
                trimLog();
                const s = await browserStatus();
                if (!s.state) {
                    // The browser ended without a word (a crash, a computer that was switched off): its state would start this again and again
                    const old = readState();
                    if (old && !pidAlive(old.pid))
                        clearState();
                    return false;
                }
                const registry = readRegistry();
                const pages = await listPages(s.state.port).catch(() => []);
                if (pages.length) {
                    await tidyPages(registry, s.state, pages);
                    writeRegistry(registry);
                }
                return nobodyUses(s.state, registry) ? stopBrowser() : false;
            });
            if (swept || stopped)
                logLine('-', name, '', { swept, stopped: stopped ? 1 : 0 });
            io.out(`Ended ${swept} quiet session${swept === 1 ? '' : 's'}.${stopped ? ' No session uses the AFB Browser, so it is stopped; its sign-ins are kept.' : ''}\n`);
            return 0;
        }
        // EVERY OTHER COMMAND BELONGS TO A SESSION
        const session = String(flags.get('--session') ?? process.env.AFB_SESSION ?? '');
        if (!SESSION_ID.test(session))
            return fail('Say which session this is: --session <id> (the session id the board gave this conversation).', 2);
        const helper = flags.get('--helper') ?? process.env.AFB_HELPER;
        if (helper !== undefined && (helper === true || !HELPER_NAME.test(helper)))
            return fail('A helper name is short and plain: letters, digits, dash and underscore, at most 32, for example --helper lane-a.', 2);
        for (const refused of REFUSED_FLAGS)
            if (flags.has(refused))
                return fail(`The flag ${refused} is not offered by the AFB Browser.`);
        // A helper has an entry, a tab and a CLI session of its own, under the session it works for
        const key = helper ? helperKey(session, helper) : session;
        const timing = { wait: 0, held: 0 };
        const facts = { host: '', more: {} };
        const from = Date.now();
        let code = 1;
        try {
            code = await withSessionLock(key, () => name === 'done'
                ? finishSession({ session, key, helper: Boolean(helper), flags, cli, io, timing })
                : runSessionCommand({
                    name,
                    argv,
                    positional,
                    flags,
                    session,
                    key,
                    helper: Boolean(helper),
                    cli,
                    io,
                    fail,
                    timing,
                    facts,
                    from
                }), timing);
            return code;
        }
        finally {
            logLine(key, name, facts.host, {
                ...timing,
                took: Date.now() - from,
                code,
                ...facts.more
            });
        }
    }
    catch (e) {
        // An error of the browser tool may name the browser's own address: it is never shown
        const now = readState();
        return fail(hidePort(hidePort(redact(e instanceof Error ? e.message : String(e)), now?.port), now?.proxyPort));
    }
}
/**
 * THE SESSION IS FINISHED WITH THE BROWSER: ITS TABS, ITS CLI SESSION AND ITS SCRATCH PICTURES GO, ITS HELPERS END WITH IT, AND A BROWSER
 * NOBODY USES IS STOPPED. IT NEVER STARTS A BROWSER THAT IS NOT RUNNING
 */
async function finishSession(o) {
    const { key, cli, io, timing } = o;
    // The end-of-conversation hook keeps the pictures: a conversation can end before its captures were pushed
    const keepScratch = o.flags.get('--keep-scratch') === true;
    let closed = 0;
    const end = (name) => withBrowserLock(async () => {
        const s = await browserStatus();
        const registry = readRegistry();
        closed += await endSession(registry, name, s.state?.port ?? null, cli, !keepScratch);
        writeRegistry(registry);
    }, timing);
    if (!o.helper)
        await withBrowserLock(async () => {
            const registry = readRegistry();
            const now = Date.now();
            // Only the last minutes matter: no command waits longer than that
            registry.ended = Object.fromEntries(Object.entries(registry.ended ?? {}).filter(([, at]) => now - at < 10 * 60_000));
            registry.ended[key] = now;
            writeRegistry(registry);
        }, timing);
    const helpers = o.helper ? [] : familyOf(readRegistry(), key).filter((name) => name !== key);
    for (const name of helpers) {
        // A helper in the middle of a command gets a moment to finish it, and is ended all the same after that
        const waited = await whenSessionFree(name, () => end(name), HELPER_WAIT_MS);
        if (waited.busy)
            await end(name);
    }
    await end(key);
    if (!o.helper && !keepScratch)
        removeHelperScratch(o.session);
    const { left, running, stopped } = await withBrowserLock(async () => {
        trimLog();
        const s = await browserStatus();
        const registry = readRegistry();
        if (s.state)
            await sweepIdle(registry, s.state.port, cli, Date.now(), 1);
        writeRegistry(registry);
        const count = Object.keys(registry.sessions).length;
        return {
            left: count,
            running: Boolean(s.state),
            stopped: s.state && count === 0 ? await stopBrowser() : false
        };
    }, timing);
    const who = helpers.length ? 'this session and its helpers' : 'this session';
    io.out(`Closed ${closed} tab${closed === 1 ? '' : 's'} of ${who}${keepScratch ? '' : ' and removed the scratch pictures'}. ${stopped ? 'No session uses the AFB Browser, so it is stopped; its sign-ins are kept.' : running && left ? `${left} other session${left === 1 ? ' still uses' : 's still use'} the AFB Browser.` : 'The AFB Browser was not running.'}\n`);
    return 0;
}
/**
 * RUNS ONE COMMAND ON A TAB OF THE SESSION. Every command starts with a short moment under the browser lock (`begin`): the browser runs, the
 * session is attached, its tabs are the ones that really exist. What changes tabs or the list of sessions is done in that same moment. What
 * works on a page is done after it, in a work slot and without the browser lock, so a slow page holds up nobody else. Whatever is written
 * afterwards reads the list again and changes only this session's entry: a list read before the page worked is never written back.
 */
async function runSessionCommand(o) {
    const { name, positional, flags, session, key, cli, io, fail, timing, facts } = o;
    const again = `--session ${session}${o.helper ? ` --helper ${key.slice(session.length + 1)}` : ''}`;
    const begin = (inside) => withBrowserLock(async () => {
        const before = readRegistry();
        if (o.helper &&
            !Object.hasOwn(before.sessions, key) &&
            (before.ended?.[session] ?? 0) >= o.from)
            throw new Error('The session this helper works for was done while this command waited, so it did not run.');
        // A browser with a window is reached through the quiet door, so a new or a selected tab never makes the taskbar button flash
        const state = await ensureProxy(await startBrowser({
            yes: flags.get('--yes') === true,
            bridgeVersion: bridgeVersion(),
            log: io.log
        }));
        const registry = readRegistry();
        await sweepIdle(registry, state.port, cli, Date.now(), 1);
        const fresh = !Object.hasOwn(registry.sessions, key);
        if (fresh && !isBoardSession(session))
            io.log(`"${session}" is not a session id of the board, so nothing closes its tabs when this conversation ends. Use the id the board gave this conversation, and for a helper agent add --helper <name>.`);
        const entry = entryOf(registry, key, {
            ...(o.helper ? { parent: session } : {}),
            folder: basename(process.cwd())
        });
        // The CLI process of a session that was quiet for long may have let go of the browser by itself
        if (Date.now() - entry.lastUsed > SESSION_IDLE_MS)
            entry.attachedPort = null;
        entry.lastUsed = Date.now();
        try {
            const pages = await listPages(state.port);
            // Before the session is attached: a tab that is gone (the browser was started again) cannot be selected
            const gone = dropGone(entry, pages);
            await ensureAttached(entry, state.port, cli, fresh);
            for (const line of await tidyPages(registry, state, pages, key))
                io.out(line + '\n');
            return await inside({
                state,
                registry,
                entry,
                pages,
                need: () => {
                    const tab = currentTab(entry);
                    if (tab)
                        return tab;
                    throw new Error(gone.length
                        ? `This session's tab (${gone.join(', ')}) was closed. Open one: agent-flow-board browser open <url> ${again}`
                        : `This session has no tab yet. Open one: agent-flow-board browser open <url> ${again}`);
                }
            });
        }
        finally {
            writeRegistry(registry);
        }
    }, timing);
    /** Changes this session's entry after its page worked. Nothing is written when the browser or the entry went away meanwhile. */
    const later = (state, change) => withBrowserLock(async () => {
        if (readState()?.pid !== state.pid)
            return false;
        const registry = readRegistry();
        if (!Object.hasOwn(registry.sessions, key))
            return false;
        try {
            await change(registry, registry.sessions[key]);
        }
        finally {
            writeRegistry(registry);
        }
        return true;
    }, timing);
    /** Runs one CLI command on the session's tab, without the browser lock, and recovers the session when it did not answer. */
    const work = async (state, entry, args) => {
        const run = () => cli(entry.cli, args, COMMAND_TIMEOUT_MS);
        let done = await run();
        const attachAgain = async (registry, own) => {
            own.attachedPort = null;
            await ensureAttached(own, state.port, cli);
        };
        if (!done.ok && !done.timedOut && CLI_GONE.test(done.out)) {
            if (await later(state, attachAgain))
                done = await run();
        }
        if (done.timedOut)
            await later(state, (_, own) => recoverAfterTimeout(own, state.port, cli));
        if (!done.ok) {
            const now = readState();
            if (now?.pid !== state.pid || !Object.hasOwn(readRegistry().sessions, key))
                throw new Error(`The AFB Browser was stopped or started again, or this session was ended, while "${args[0]}" ran. Open your tab again: agent-flow-board browser open <url> ${again}`);
        }
        return done;
    };
    const say = (state, text) => io.out(hidePort(hidePort(redact(withoutTabList(text)), state.port), state.proxyPort));
    /** The same, with its redacted output printed. */
    const pass = async (state, entry, args) => {
        const done = await work(state, entry, args);
        if (done.timedOut)
            return fail(`The page did not answer "${args[0]}" within ${COMMAND_TIMEOUT_MS / 1000} seconds. The session was attached again.`);
        say(state, done.out);
        return done.ok ? 0 : 1;
    };
    /** A page that opened another tab: it becomes this session's. Looked at without the lock first, because most commands open none. */
    const claim = async (state) => {
        if (state.window !== 'hidden')
            return;
        const own = readRegistry();
        if (!Object.hasOwn(own.sessions, key))
            return;
        const pages = await listPages(state.port).catch(() => []);
        if (!popupsOf(own, own.sessions[key], pages).length)
            return;
        await later(state, async (registry) => {
            for (const line of await tidyPages(registry, state, pages, key))
                io.out(line + '\n');
        });
    };
    /**
     * Gives a tab the size its session asked for. The CLI's `resize` is per tab here, not the window (proved in the plan's phase 0).
     * After a capture the CLI still believes its last size is in force and would skip the same size, so `twice` first asks for
     * another height.
     */
    const applyViewport = async (entry, tab, twice = false) => {
        if (!tab.viewport)
            return;
        const { width, height } = tab.viewport;
        if (twice)
            await cli(entry.cli, ['resize', String(width), String(height + 1)], 20_000);
        await cli(entry.cli, ['resize', String(width), String(height)], 20_000);
    };
    const hostOfTab = (ready, tab) => hostOf(ready.pages.find((p) => p.id === tab.targetId)?.url);
    // -- WHAT CHANGES THE TABS -- //
    if (name === 'open' || name === 'tab-new') {
        const clean = flags.get('--clean') === true;
        const url = checkAddress(positional[0], clean);
        facts.host = hostOf(url);
        const size = flags.has('--width') || flags.has('--height')
            ? {
                width: pixels(flags.get('--width'), 'width'),
                height: pixels(flags.get('--height'), 'height')
            }
            : null;
        // The slot is taken before the tab is made, so a tab never waits half open for its turn
        return withWorkSlot(async () => {
            const { state, entry, tab, load } = await begin(async (ready) => {
                const made = await openTab(ready.registry, key, ready.state.port, cli, { url, clean });
                if (size) {
                    made.tab.viewport = size;
                    await applyViewport(ready.entry, made.tab);
                }
                return { state: ready.state, entry: ready.entry, ...made };
            });
            const giveUp = () => later(state, async (_, own) => {
                const left = own.tabs.find((t) => t.handle === tab.handle);
                if (left)
                    await closeTab(own, left, state.port);
            });
            let loaded;
            try {
                loaded = load === null ? null : await work(state, entry, ['goto', load]);
            }
            catch (e) {
                await giveUp().catch(() => undefined);
                throw e;
            }
            if (loaded && !loaded.ok) {
                await giveUp();
                if (loaded.timedOut)
                    return fail(`The page did not load within ${COMMAND_TIMEOUT_MS / 1000} seconds, so its tab was closed again. Check that the address answers, then open it once more.`);
                say(state, loaded.out);
                return fail('The page could not be loaded, so its tab was closed again.');
            }
            io.out(`Opened ${tab.handle}${clean ? ' (clean, no sign-ins)' : ''}.\n`);
            const shown = await pass(state, entry, ['snapshot']);
            await claim(state);
            // What the browser weighs, once for every tab that is opened: the log then shows what a busy day costs
            const usage = await browserUsage(state.port);
            if (usage)
                facts.more = { mem: usage.memoryMB, procs: usage.processes };
            return shown;
        }, timing);
    }
    if (name === 'tab-list')
        return begin(async ({ entry, pages }) => {
            const byId = new Map(pages.map((p) => [p.id, p]));
            io.out((entry.tabs.length
                ? entry.tabs
                    .map((t) => tabLine(t, entry, byId.get(t.targetId)?.title ?? '', redact(byId.get(t.targetId)?.url ?? '')))
                    .join('\n')
                : 'This session owns no tab.') + '\n');
            return 0;
        });
    if (name === 'tab-select')
        return begin(async ({ entry, state }) => {
            const tab = entry.tabs.find((t) => t.handle === positional[0]);
            if (!tab)
                return fail("Say which of this session's tabs: a handle from tab-list, such as t1. A position is not accepted.");
            await selectTab(entry, tab, state.port, cli);
            await applyViewport(entry, tab);
            io.out(`${tab.handle} is the current tab.\n`);
            return 0;
        });
    if (name === 'tab-close')
        return begin(async ({ entry, state }) => {
            const tab = positional[0]
                ? entry.tabs.find((t) => t.handle === positional[0])
                : currentTab(entry);
            if (!tab)
                return fail("Say which of this session's tabs to close: a handle from tab-list.");
            await closeTab(entry, tab, state.port);
            io.out(`Closed ${tab.handle}.\n`);
            return 0;
        });
    if (name === 'viewport')
        return begin(async ({ entry, need }) => {
            const tab = need();
            tab.viewport = {
                width: pixels(positional[0], 'width'),
                height: pixels(positional[1], 'height')
            };
            await applyViewport(entry, tab);
            io.out(`${tab.handle} is ${tab.viewport.width} by ${tab.viewport.height}.\n`);
            return 0;
        });
    if (name === 'capture')
        // The one page command that keeps the browser lock: its tab has to stay the one in front until the picture is taken
        return withWorkSlot(() => begin(async (ready) => {
            const tab = ready.need();
            facts.host = hostOfTab(ready, tab);
            const { runCapture } = await import('./capture.js');
            try {
                return await runCapture({
                    session: key,
                    entry: ready.entry,
                    tab,
                    port: ready.state.port,
                    cli,
                    flags,
                    argv: o.argv.slice(1),
                    io
                });
            }
            finally {
                // The capture's own size ends with it: the size the session asked for is put back, also after a failure
                await applyViewport(ready.entry, tab, true);
            }
        }), timing);
    // -- WHAT WORKS ON THE PAGE -- //
    let saved = '';
    let args = [name, ...positional];
    if (name === 'upload') {
        const scratch = scratchDir(key);
        if (!positional.length)
            return fail(`Say which file to upload. It must be in ${scratch}.`);
        for (const file of positional)
            if (!isInside(scratch, file) || !existsSync(file))
                return fail(`Only files inside this session's scratch folder are uploaded: ${scratch}`);
        args = ['upload', ...positional.map((f) => resolve(f))];
    }
    else if (name === 'screenshot') {
        // A picture for looking only: the visible part of the tab, saved in the scratch folder. Pictures for the board come from `capture`
        saved = join(scratchDir(key), `look-${Date.now()}.png`);
        args = ['screenshot', `--filename=${saved}`];
    }
    else if (name !== 'goto' && positional.some((word) => /^-[A-Za-z]/.test(word)))
        // The bundled CLI reads a word that starts with a dash as one of its own options, whatever the wrapper meant by it
        return fail('An argument that starts with a dash and a letter is not passed on. Put the text in the page another way (for example fill the field in two parts).');
    // The slot comes first and the look at the tab second: a tab that closed while the command waited its turn is noticed, and the CLI never
    // gets a command it would run on whatever tab it fell back to
    return withWorkSlot(async () => {
        const { state, entry } = await begin(async (ready) => {
            const tab = ready.need();
            facts.host = hostOfTab(ready, tab);
            if (name === 'goto') {
                const url = checkAddress(positional[0], Boolean(tab.clean || tab.cleanContext));
                facts.host = hostOf(url);
                args = ['goto', url];
            }
            return { state: ready.state, entry: ready.entry };
        });
        const code = await pass(state, entry, args);
        if (code === 0 && saved)
            io.out(`Saved ${saved}\n`);
        if (MAY_OPEN.has(name))
            await claim(state);
        return code;
    }, timing);
}
