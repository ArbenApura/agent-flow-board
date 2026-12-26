// WHERE THE AFB BROWSER KEEPS ITS STATE: ONE FOLDER UNDER THE BRIDGE HOME, NEVER INSIDE A REPO (AFB-20261128-1126)
// The profile folder holds the person's sign-ins. Nothing in the bridge deletes it except `browser reset-profile --yes`.
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// IMPORTED MODULES
import { renameRetry, withRetry } from '../inspect/fsretry.js';
import { acquireLock } from '../inspect/lock.js';
import { locksDir } from '../inspect/paths.js';
import { configDir } from '../tokenStore.js';
// -- CONSTANTS -- //
/**
 * THE LOCKS, ALWAYS TAKEN IN THIS ORDER (AFB-20261226-0140): the session's own lock, then a work slot, then the browser lock. Whoever holds
 * the browser lock never waits for one of the other two, it only tries, so two commands can never wait for each other.
 * - The session lock keeps two commands of one session apart, for the whole command.
 * - A work slot is held while a page works, so a dozen agents never load a dozen pages at the same moment.
 * - The browser lock keeps the registry and the list of tabs true. It is held for moments only, never while a page works (a capture is the
 *   one exception: its tab must stay the one in front).
 * An older bridge knows only the browser lock, so its name and the fields of the registry stay as they are.
 */
export const BROWSER_LOCK = 'afb-browser';
/** How many pages may work at the same moment, over all sessions of this computer. */
export const WORK_SLOTS = 4;
const SLOT_NAMES = Array.from({ length: WORK_SLOTS }, (_, i) => `afb-browser-slot-${i}`);
/** A command that holds the lock longer than this lost its process: the lock is taken over. */
export const LOCK_STALE_MS = 150_000;
const LOCK_WAIT_MS = 120_000;
/** A session that ran no browser command for this long loses its tabs. Opening one again costs a second; a forgotten tab costs memory all day. */
export const SESSION_IDLE_MS = 30 * 60_000;
/** The most tabs one session may own: an agent closes a tab it is done with instead of opening another. There is no limit on all sessions together. */
export const MAX_TABS_PER_SESSION = 3;
/** A session id as the board gives it, or a plain name. It becomes a folder and a CLI session name, so nothing else is accepted. */
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
/** The short name of a helper agent under a session. */
export const HELPER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
/** What a session id looks like when the board made it. Another name works too, but no hook can end it. */
const BOARD_SESSION = /^s_[A-Za-z0-9_-]{16}$/;
/** A page no session owns is closed once it was seen so for this long. The time covers a pop-up whose session has not claimed it yet. */
export const UNOWNED_MS = 5 * 60_000;
// -- FUNCTIONS -- //
const dir = (path) => {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
};
export const browserHome = () => dir(join(configDir(), 'browser'));
const settingsFile = () => join(browserHome(), 'settings.json');
/** Where Google Chrome is installed on this computer, or null. Only looked for in the places its own installer uses. */
export function installedChrome() {
    const places = process.platform === 'win32'
        ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
            .filter((root) => Boolean(root))
            .map((root) => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
        : process.platform === 'darwin'
            ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
            : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
    return places.find((place) => existsSync(place)) ?? null;
}
/** What the person chose with `browser use`: one of the two browsers, or `auto` (the default). */
export function browserChoice() {
    const env = process.env.AFB_BROWSER_KIND;
    if (env === 'chrome' || env === 'chromium')
        return env;
    const saved = readJson(settingsFile())?.browser;
    return saved === 'chrome' || saved === 'chromium' ? saved : 'auto';
}
/** One setting is written and the others are kept. */
const saveSetting = (part) => writeJson(settingsFile(), { ...(readJson(settingsFile()) ?? {}), ...part });
export const saveBrowserChoice = (choice) => saveSetting({ browser: choice });
const wholePair = (value) => Array.isArray(value) && value.length === 2 && value.every((n) => Number.isInteger(n))
    ? [value[0], value[1]]
    : undefined;
/**
 * How the AFB Browser shows itself. Hidden is the default: a browser with no window cannot take the keyboard, cover the person's work or
 * make its taskbar button flash, and it keeps the same sign-ins. AFB_BROWSER_WINDOW (hidden or visible) and the older
 * AFB_BROWSER_HEADLESS=1 win over the saved choice for one run.
 */
export function windowChoice() {
    const raw = readJson(settingsFile())?.window;
    const saved = raw && typeof raw === 'object' ? raw : {};
    const env = process.env.AFB_BROWSER_HEADLESS === '1' ? 'hidden' : process.env.AFB_BROWSER_WINDOW;
    const mode = env === 'hidden' || env === 'visible' ? env : saved.mode === 'visible' ? 'visible' : 'hidden';
    return {
        mode,
        position: wholePair(saved.position),
        size: saved.size === 'maximized' ? 'maximized' : wholePair(saved.size)
    };
}
export const saveWindowChoice = (choice) => saveSetting({ window: choice });
/**
 * Which browser the AFB Browser is on this computer. Google refuses a sign-in in the Chromium that Playwright downloads ("this browser or
 * app may not be secure", seen on 2026-11-28), so the installed Chrome is used when there is one, and the bundled Chromium otherwise.
 */
export function browserKind() {
    const choice = browserChoice();
    if (choice === 'chromium')
        return 'chromium';
    return installedChrome() ? 'chrome' : 'chromium';
}
/**
 * The person's sign-ins live here. Each browser has a profile folder of its own, because a profile written by a newer build is refused by
 * an older one. It is never the profile of the person's everyday Chrome.
 */
export const profileDir = (kind = browserKind()) => join(browserHome(), kind === 'chrome' ? 'profile-chrome' : 'profile');
/** The working folder of the Playwright CLI sessions, so their registry never lands in a repo. */
export const cliRoot = () => dir(join(browserHome(), 'cli'));
/** The only folder a session may upload from and save pictures to. */
export const scratchDir = (session) => dir(join(browserHome(), 'scratch', session));
export const logFile = () => join(browserHome(), 'browser.log');
const stateFile = () => join(browserHome(), 'state.json');
const registryFile = () => join(browserHome(), 'sessions.json');
function readJson(file) {
    try {
        return JSON.parse(withRetry(() => readFileSync(file, 'utf8')));
    }
    catch {
        return null;
    }
}
/** Written whole to a file of its own and renamed, so a reader never sees half of it. */
function writeJson(file, value) {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(value, null, '\t') + '\n', { mode: 0o600 });
    renameRetry(temp, file);
}
export const readState = () => readJson(stateFile());
export const writeState = (state) => writeJson(stateFile(), state);
export const clearState = () => rmSync(stateFile(), { force: true });
/** `strict` throws when the file is there but could not be read (it was being written), so a caller never takes that for "no tabs". */
export function readRegistry(strict = false) {
    const found = readJson(registryFile());
    if (strict && !found && existsSync(registryFile()))
        throw new Error('The list of sessions could not be read just now.');
    return found && typeof found.nextTab === 'number' && found.sessions
        ? found
        : { nextTab: 1, sessions: {} };
}
export const writeRegistry = (registry) => writeJson(registryFile(), registry);
export const profileExists = () => existsSync(profileDir());
/** The name of a helper's entry. The dot is in no session id, so a helper is never taken for a session. It is also a folder name. */
export const helperKey = (session, helper) => `${session}.${helper}`;
export const isBoardSession = (session) => BOARD_SESSION.test(session);
/** The names of a session's family in the registry: the session itself and the helpers that work for it. */
export const familyOf = (registry, session) => Object.keys(registry.sessions).filter((name) => name === session || registry.sessions[name].parent === session);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A session id can be longer than a lock name may be, and a helper's entry has a dot, so the lock is named by a hash. */
const sessionLock = (key) => `afb-browser-s-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
/** Takes the first of `names` that is free, waiting up to `waitMs`. Null when the wait ran out. */
async function takeOne(names, waitMs) {
    dir(locksDir());
    const until = Date.now() + waitMs;
    // The wait between two looks grows, so a queue of waiting commands does not keep the disk and the processor busy
    for (let pause = 25;; pause = Math.min(250, pause * 1.5)) {
        for (const name of names) {
            const lock = acquireLock(name, { staleMs: LOCK_STALE_MS });
            if (lock)
                return lock;
        }
        if (Date.now() >= until)
            return null;
        await sleep(pause);
    }
}
/**
 * Runs `fn` while holding a lock. The lock is touched while its command runs, so a long capture is never taken for a dead holder; a holder
 * whose process is gone still loses it at once, and one that stopped touching (a frozen process) loses it after LOCK_STALE_MS.
 */
async function holding(lock, fn) {
    const alive = setInterval(() => lock.touch(), 20_000);
    alive.unref();
    try {
        return await fn();
    }
    finally {
        clearInterval(alive);
        lock.release();
    }
}
async function waitAndHold(names, busy, fn, timing) {
    const from = Date.now();
    const lock = await takeOne(names, LOCK_WAIT_MS);
    if (timing)
        timing.wait += Date.now() - from;
    if (!lock)
        throw new Error(busy);
    return holding(lock, fn);
}
/** Runs `fn` while holding the browser lock. Throws one plain sentence when the wait ran out. Never wait for another lock inside `fn`. */
export async function withBrowserLock(fn, timing) {
    return waitAndHold([BROWSER_LOCK], 'Another browser command has been running for two minutes. Try again in a moment.', async () => {
        const from = Date.now();
        try {
            return await fn();
        }
        finally {
            if (timing)
                timing.held += Date.now() - from;
        }
    }, timing);
}
/** Runs `fn` as the only command of one session (or helper). Taken before every other lock. */
export const withSessionLock = (key, fn, timing) => waitAndHold([sessionLock(key)], 'Another command of this session has been running for two minutes. Run one command at a time, or give each helper agent its own --helper name.', fn, timing);
/** Runs `fn` while one of the few work slots is held. Never call it with the browser lock held. */
export const withWorkSlot = (fn, timing) => waitAndHold(SLOT_NAMES, `${WORK_SLOTS} other pages have been working for two minutes. Try again in a moment.`, fn, timing);
/**
 * Runs `fn` for a session that no command is using. With no `waitMs` it only looks once, which is what a caller that holds the browser
 * lock must do. Answers `busy` when a command of that session is running.
 */
export async function whenSessionFree(key, fn, waitMs = 0) {
    const lock = await takeOne([sessionLock(key)], waitMs);
    return lock ? { busy: false, value: await holding(lock, fn) } : { busy: true };
}
