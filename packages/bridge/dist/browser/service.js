// THE AFB BROWSER SERVICE: ONE BROWSER PER COMPUTER (HIDDEN UNLESS THE PERSON ASKS FOR A WINDOW), OWNED BY THE BRIDGE, WITH ONE PROFILE THAT KEEPS THE PERSON'S SIGN-INS (AFB-20261128-1126)
// The browser is the Chromium the bridge already installs for mockup renders. It is started detached, so it outlives the short command that
// started it, and every later command finds it again through the state file and its loopback debugging port.
// Facts proved before this was written (settled 10 of the plan): the three anti-throttling flags are needed or a capture from a background
// tab hangs; a live browser of another bridge version is used as it is, never killed; the profile is never deleted here.
// IMPORTED DEP-MODULES
import { spawn } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
// IMPORTED MODULES
import { ensureBrowser, loadPlaywright, PLAYWRIGHT_VERSION } from '../inspect/browser.js';
import { withRetry } from '../inspect/fsretry.js';
import { pidAlive } from '../inspect/lock.js';
import { listPages } from './cdp.js';
import { browserKind, clearState, installedChrome, profileDir, profileExists, readState, windowChoice, writeState } from './state.js';
// -- CONSTANTS -- //
/** Without these a tab that is not in front, or a window that is covered or minimised, stops painting and a capture waits for ever. */
const KEEP_PAINTING = [
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling'
];
const START_WAIT_MS = 20_000;
/** How long a closed tab may stay in the browser's list before nobody waits for it. It takes well under a tenth of a second as a rule. */
const CLOSE_WAIT_MS = 2_000;
/** What the window, the profile and the taskbar call it. */
export const BROWSER_NAME = 'AFB Browser';
/**
 * The colour of the window frame: the default accent of Agent Flow Board (#2563eb), as the signed 32 bit ARGB number Chrome keeps a
 * theme colour in. The frame is tinted so the window is never taken for the person's everyday Chrome.
 */
const FRAME_COLOUR = (0xff2563eb | 0);
/** Chrome's "tonal spot" way of making a theme from one colour, the one its own colour picker uses. */
const COLOUR_VARIANT = 1;
/** The file Chromium writes its debugging port to, inside the profile folder. */
const PORT_FILE = 'DevToolsActivePort';
// -- FUNCTIONS -- //
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The loopback address of the browser's debugging endpoint. It has no password, so it is never printed or logged. */
export const endpointOf = (port) => `http://127.0.0.1:${port}`;
/** The endpoint answers: the process behind the pid really is our browser. */
async function endpointAlive(port) {
    try {
        const res = await fetch(`${endpointOf(port)}/json/version`, {
            signal: AbortSignal.timeout(1500)
        });
        return res.ok;
    }
    catch {
        return false;
    }
}
/** The flags that give the browser no window, or a window at the place and size the person chose. */
export function windowFlags(choice) {
    if (choice.mode === 'hidden')
        return ['--headless=new'];
    // The window says what it is in the taskbar and the window list, instead of the title of whatever page an agent has open
    const flags = [`--window-name=${BROWSER_NAME}`];
    if (choice.position)
        flags.push(`--window-position=${choice.position[0]},${choice.position[1]}`);
    if (choice.size === 'maximized')
        flags.push('--start-maximized');
    else if (choice.size)
        flags.push(`--window-size=${choice.size[0]},${choice.size[1]}`);
    return flags;
}
export async function browserStatus() {
    const state = readState();
    const running = Boolean(state && pidAlive(state.pid) && (await endpointAlive(state.port)));
    return {
        running,
        foreign: Boolean(running && state && state.playwright !== PLAYWRIGHT_VERSION),
        profile: profileExists(),
        state: running ? state : null
    };
}
/**
 * Makes sure the quiet door (`proxy.ts`) of a browser with a window is listening, and returns the state that names it. A browser with no
 * window needs none: nothing can flash. The door is a small process of its own that outlives this command and ends with the browser.
 */
export async function ensureProxy(state) {
    if (state.window === 'hidden')
        return state;
    if (state.proxyPort && (await doorAddress(state.proxyPort)))
        return state;
    // The same node flags as this command, so a bridge that runs through a loader starts a door that can load too
    spawn(process.execPath, [...process.execArgv, process.argv[1], 'browser', 'proxy-run', String(state.port)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    // It writes its port into the state file itself, once it listens
    for (let i = 0; i < 60; i++) {
        await sleep(100);
        const now = readState();
        if (now?.pid === state.pid && now.proxyPort && now.proxyPort !== state.proxyPort)
            return now;
    }
    // Without the door the sessions still work; the taskbar button may flash when a tab is opened
    return state;
}
/**
 * The browser's own WebSocket address as the quiet door on `doorPort` hands it on, or null when no door answers there. A door is known
 * to be there because it answers, never because a process with its remembered number exists: a number is given to another program
 * soon after a crash.
 */
async function doorAddress(doorPort) {
    try {
        const res = await fetch(`${endpointOf(doorPort)}/json/version`, {
            signal: AbortSignal.timeout(1500)
        });
        const { webSocketDebuggerUrl } = (await res.json());
        if (typeof webSocketDebuggerUrl !== 'string')
            return null;
        const url = new URL(webSocketDebuggerUrl);
        url.port = String(doorPort);
        return url.href;
    }
    catch {
        return null;
    }
}
/**
 * Where a session's CLI connects: through the quiet door when one answers, else straight to the browser. `key` changes when the place
 * changes, so a session attached to the old place attaches again.
 */
export async function attachPoint(port) {
    const state = readState();
    const doorPort = state && state.port === port ? state.proxyPort : undefined;
    const url = doorPort ? await doorAddress(doorPort) : null;
    return doorPort && url ? { key: doorPort, url } : { key: port, url: endpointOf(port) };
}
/**
 * Closes one tab by its stable id. True when the browser took the request. The browser answers before the tab is gone, and on a busy
 * computer it stays in the list for a moment, so this waits until it has left: whoever looks at the tabs next no longer sees it. A tab
 * that is still there after CLOSE_WAIT_MS is not waited for any longer.
 */
export async function closeTarget(port, targetId) {
    try {
        const res = await fetch(`${endpointOf(port)}/json/close/${encodeURIComponent(targetId)}`, {
            signal: AbortSignal.timeout(5000)
        });
        if (!res.ok)
            return false;
    }
    catch {
        return false;
    }
    const until = Date.now() + CLOSE_WAIT_MS;
    try {
        while ((await listPages(port)).some((p) => p.id === targetId) && Date.now() < until)
            await new Promise((r) => setTimeout(r, 25));
    }
    catch {
        /* The browser went away with its last tab, so the tab is gone too */
    }
    return true;
}
/**
 * Starts the browser when it is not running and returns its state. A browser that is already running is returned as it is, also when another
 * bridge version started it. `yes` is the consent for the one-time browser download; without it a missing browser is an error that says so.
 */
export async function startBrowser(o) {
    const now = await browserStatus();
    if (now.running && now.state)
        return now.state;
    // Only a browser whose process is gone is cleaned up. A live process that does not answer is left alone and named
    const stale = readState();
    if (stale && pidAlive(stale.pid) && existsSync(join(profileDir(), 'lockfile')))
        throw new Error(`A browser started by bridge ${stale.bridge} holds the profile but does not answer. Close its window, then try again.`);
    clearState();
    // The installed Chrome when there is one (Google refuses a sign-in in the downloaded Chromium), else the bridge's own Chromium
    const kind = browserKind();
    // A browser that already has the profile open would swallow this start: the new window would open in it, with nothing to connect to
    if (profileBusy(kind))
        throw new Error('A browser window that uses the AFB Browser profile is still open (the one opened for a sign-in). Close it, then run the command again.');
    let executable = kind === 'chrome' ? (installedChrome() ?? '') : '';
    if (!executable)
        try {
            executable = (await loadPlaywright()).chromium.executablePath();
            if (!existsSync(executable))
                throw new Error('missing');
        }
        catch {
            if (!o.yes)
                throw new Error('The AFB Browser is not installed. Run once: agent-flow-board browser start --yes (it downloads about 320 MB).');
            await ensureBrowser(o.log);
            executable = (await loadPlaywright()).chromium.executablePath();
        }
    const profile = profileDir(kind);
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    const shown = { ...windowChoice(), ...(o.window ? { mode: o.window } : {}) };
    brandProfile(profile);
    if (shown.mode === 'visible')
        rememberPlacement(profile, shown);
    // A port file left by the last run would be read as this run's port
    rmSync(join(profile, PORT_FILE), { force: true });
    const child = spawn(executable, [
        `--user-data-dir=${profile}`,
        // Port 0 lets the system pick a free one; Chromium binds it to the loopback address only
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        // Hidden (the default) has no window at all, so it never takes the keyboard and its taskbar button never flashes.
        // Visible opens a real window where the person said (`browser window visible`), never minimised: a minimised window
        // that asks to come forward is what makes the taskbar flash
        ...windowFlags(shown),
        ...KEEP_PAINTING,
        'about:blank'
    ], { detached: true, stdio: 'ignore', windowsHide: false });
    let exited = false;
    child.once('exit', () => (exited = true));
    child.unref();
    let port = 0;
    const until = Date.now() + START_WAIT_MS;
    while (!port && !exited && Date.now() < until) {
        await sleep(100);
        try {
            port = Number(withRetry(() => readFileSync(join(profile, PORT_FILE), 'utf8')).split('\n')[0]);
        }
        catch {
            /* Not written yet */
        }
    }
    if (!port || !child.pid || !(await endpointAlive(port)))
        // Chromium refuses a profile a newer build wrote, and shows its own message. The profile holds the sign-ins, so it is never removed here
        throw new Error('The browser did not start with the saved profile. If it says the profile is from a newer version, either install the newer bridge or run: agent-flow-board browser reset-profile --yes (this signs you out everywhere in the AFB Browser).');
    const state = {
        pid: child.pid,
        port,
        playwright: PLAYWRIGHT_VERSION,
        chromium: executable === installedChrome() ? 'chrome' : basename(dirname(dirname(executable))),
        bridge: o.bridgeVersion,
        startedAt: new Date().toISOString(),
        window: shown.mode
    };
    writeState(state);
    // Chrome remembers the last size of a profile's window and lets that win over the start flags, so the person's place and size are
    // set once more on the window itself
    if (shown.mode === 'visible' && (shown.position || shown.size))
        await placeWindow(port, shown).catch(() => undefined);
    return state;
}
/**
 * Gives the profile the name "AFB Browser" and a window frame in the Agent Flow Board colour, so nobody takes this window for their
 * everyday Chrome. Both are ordinary settings Chrome keeps in the profile (the names were checked in Chrome 158), the same on Windows,
 * Linux and macOS, and they are written before the browser starts because a running browser writes its own copy back over the file.
 * Nothing else in the profile is read or changed, and the sign-ins are not in these files.
 */
export function brandProfile(profile) {
    const write = (file, change) => {
        let json = {};
        try {
            json = JSON.parse(readFileSync(file, 'utf8'));
        }
        catch {
            // A first start has no file yet and Chrome takes one that is given to it; a file that is there but cannot be read is left alone
            if (existsSync(file))
                return;
        }
        change(json);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const temp = `${file}.${process.pid}.tmp`;
        writeFileSync(temp, JSON.stringify(json), { mode: 0o600 });
        renameSync(temp, file);
    };
    const part = (json, key) => {
        if (!json[key] || typeof json[key] !== 'object')
            json[key] = {};
        return json[key];
    };
    try {
        write(join(profile, 'Default', 'Preferences'), (prefs) => {
            const person = part(prefs, 'profile');
            person.name = BROWSER_NAME;
            person.using_default_name = false;
            const theme = part(part(prefs, 'browser'), 'theme');
            theme.user_color2 = FRAME_COLOUR;
            theme.color_variant2 = COLOUR_VARIANT;
            theme.is_grayscale2 = false;
        });
        // The name in the profile menu is read from the browser's own list of profiles, which only exists after a first start
        const list = join(profile, 'Local State');
        if (existsSync(list))
            write(list, (state) => {
                const entry = part(part(part(state, 'profile'), 'info_cache'), 'Default');
                entry.name = BROWSER_NAME;
                entry.is_using_default_name = false;
            });
    }
    catch {
        /* The name and the colour are a convenience: a browser that starts without them is still the AFB Browser */
    }
}
/**
 * Writes the person's place and size into the profile as the window Chrome remembers. Chrome opens a profile's window where it last was
 * and lets that win over the start flags (seen on 2026-11-28: a sign-in window stayed small on the first screen), and the plain sign-in
 * window has nothing attached that could move it afterwards. Only called while no browser has the profile open; a profile that has no
 * preferences yet, or cannot be read, is left alone and the start flags apply.
 */
export function rememberPlacement(profile, choice) {
    if (!choice.position && !choice.size)
        return;
    const file = join(profile, 'Default', 'Preferences');
    try {
        const prefs = JSON.parse(readFileSync(file, 'utf8'));
        const browser = (prefs.browser ??= {});
        const old = (browser.window_placement ?? {});
        const [left, top] = choice.position ?? [Number(old.left) || 0, Number(old.top) || 0];
        // What the person did not choose stays as Chrome remembered it: the old size when only a place was given, the old maximised
        // state when no size was given
        const oldWidth = Number(old.right) - Number(old.left);
        const oldHeight = Number(old.bottom) - Number(old.top);
        const [width, height] = Array.isArray(choice.size)
            ? choice.size
            : oldWidth >= 200 && oldHeight >= 200
                ? [oldWidth, oldHeight]
                : [1280, 800];
        browser.window_placement = {
            ...old,
            left,
            top,
            right: left + width,
            bottom: top + height,
            maximized: choice.size === undefined ? Boolean(old.maximized) : choice.size === 'maximized'
        };
        const temp = `${file}.${process.pid}.tmp`;
        writeFileSync(temp, JSON.stringify(prefs));
        renameSync(temp, file);
    }
    catch {
        /* No preferences yet (a first start), or not readable: the start flags are all there is */
    }
}
/** Puts the window where the person chose: moved to that screen first, then maximised there or given its size. */
async function placeWindow(port, choice) {
    await withBridge(port, async (browser) => {
        const page = browser.contexts()[0]?.pages()[0];
        if (!page)
            return;
        const session = await page.context().newCDPSession(page);
        const { windowId } = (await session.send('Browser.getWindowForTarget'));
        const set = (bounds) => session.send('Browser.setWindowBounds', { windowId, bounds });
        // A maximised or minimised window refuses a new place, so it is made a plain window first
        await set({ windowState: 'normal' });
        const [left, top] = choice.position ?? [undefined, undefined];
        const [width, height] = Array.isArray(choice.size) ? choice.size : [undefined, undefined];
        if (left !== undefined || width !== undefined)
            await set({ left, top, width, height });
        if (choice.size === 'maximized')
            await set({ windowState: 'maximized' });
    });
}
/**
 * A short-lived Playwright connection of the bridge's own to the running browser. It listens for dialogs without answering them, because
 * Playwright dismisses a dialog on a connection that has no listener, and the dialog belongs to the session that raised it.
 */
export async function withBridge(port, fn) {
    const { chromium } = await loadPlaywright();
    const browser = await chromium.connectOverCDP(endpointOf(port));
    const keep = () => undefined;
    try {
        for (const context of browser.contexts()) {
            for (const page of context.pages())
                page.on('dialog', keep);
            context.on('page', (page) => page.on('dialog', keep));
        }
        return await fn(browser);
    }
    finally {
        await browser.close().catch(() => undefined);
    }
}
/** The page of one tab, found by the browser's stable id. Null when the tab is gone. */
export async function pageOfTarget(browser, targetId) {
    for (const context of browser.contexts())
        for (const page of context.pages()) {
            const session = await context.newCDPSession(page);
            try {
                const { targetInfo } = (await session.send('Target.getTargetInfo'));
                if (targetInfo.targetId === targetId)
                    return page;
            }
            finally {
                await session.detach().catch(() => undefined);
            }
        }
    return null;
}
/** True while a browser has the profile open: Chromium keeps a lock file there that nobody else can open (Windows) or a lock link (elsewhere). */
export function profileBusy(kind = browserKind()) {
    const profile = profileDir(kind);
    if (lstatSync(join(profile, 'SingletonLock'), { throwIfNoEntry: false }))
        return true;
    const lock = join(profile, 'lockfile');
    if (!existsSync(lock))
        return false;
    try {
        closeSync(openSync(lock, 'r+'));
        // It opened, so no browser holds it: a file left by a browser that was cut off
        return false;
    }
    catch {
        return true;
    }
}
/**
 * Opens the same browser with the same profile and NOTHING driving it: no debugging endpoint, no agent attached. Some sites (Google's
 * sign-in, seen on 2026-11-28) refuse to sign a person in while a browser is being driven, whichever browser it is. The bridge does not
 * hide that it drives a browser; instead the person signs in here, by hand, in a browser that really is not driven, and closes it. The
 * sign-in stays in the profile, and the next command starts the AFB Browser with it. The caller stops the driven browser first.
 */
export async function openForSignIn(url) {
    const kind = browserKind();
    // The driven browser that was just stopped needs a moment to let go of the profile
    for (let i = 0; i < 50 && profileBusy(kind); i++)
        await sleep(100);
    if (profileBusy(kind))
        throw new Error('A window with the AFB Browser profile is already open. Sign in there, or close it first.');
    const executable = (kind === 'chrome' ? installedChrome() : null) ??
        (await loadPlaywright()).chromium.executablePath();
    if (!existsSync(executable))
        throw new Error('The AFB Browser is not installed. Run once: agent-flow-board browser start --yes');
    const profile = profileDir(kind);
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    brandProfile(profile);
    rememberPlacement(profile, windowChoice());
    spawn(executable, [
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        // The sign-in window always shows, also for a person whose AFB Browser is hidden; it opens where they placed their window, if they did
        ...windowFlags({ ...windowChoice(), mode: 'visible' }),
        url
    ], {
        detached: true,
        stdio: 'ignore'
    }).unref();
}
/** Closes the browser the polite way, so cookies are written to the profile. The profile stays. */
export async function stopBrowser() {
    const now = await browserStatus();
    if (!now.state) {
        clearState();
        return false;
    }
    // The quiet door is not ended from here: it ends by itself within seconds of the browser going, and a process is never ended by a
    // remembered number, which may belong to another program by now
    const { pid, port } = now.state;
    await withBridge(port, async (browser) => {
        const session = await browser.newBrowserCDPSession();
        await session.send('Browser.close').catch(() => undefined);
    }).catch(() => undefined);
    for (let i = 0; i < 50 && pidAlive(pid); i++)
        await sleep(100);
    clearState();
    return true;
}
/** Brings the window forward, for a sign-in the person has to type. */
export async function showBrowser(port) {
    await withBridge(port, async (browser) => {
        const page = browser.contexts()[0]?.pages()[0];
        if (!page)
            return;
        const session = await page.context().newCDPSession(page);
        const { windowId } = (await session.send('Browser.getWindowForTarget'));
        // Only a minimised window is restored: a window the person maximised on a screen of their choice keeps its place and size
        const { bounds } = (await session.send('Browser.getWindowBounds', { windowId }));
        if (bounds.windowState === 'minimized')
            await session.send('Browser.setWindowBounds', {
                windowId,
                bounds: { windowState: 'normal' }
            });
        await page.bringToFront();
    });
}
/**
 * Deletes the profile, which signs the person out everywhere in the AFB Browser. The only place that removes it, and only with `yes` and
 * with the browser stopped.
 */
export async function resetProfile(yes) {
    if (!yes)
        throw new Error('This deletes every sign-in kept in the AFB Browser. Say --yes to do it: agent-flow-board browser reset-profile --yes');
    if ((await browserStatus()).running)
        throw new Error('Stop the browser first: agent-flow-board browser stop');
    withRetry(() => rmSync(profileDir(), { recursive: true, force: true }));
    clearState();
}
