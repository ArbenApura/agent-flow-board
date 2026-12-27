// `agent-flow-board browser capture`: ONE PICTURE OF A SCREEN AT ITS TRUE SIZE, WITH THE BOXES OF ITS MARKERS, IN ONE ATOMIC COMMAND (AFB-20261128-1126)
// The size, the pixel ratio and the colour mode are set by the bridge's own connection and last only while this command runs (they are
// lost the moment the connection ends, which the plan's phase 0 proved), so the marker boxes are read and the picture is taken inside the
// same command, under the browser lock the caller already holds. Nothing here is a picture reduced for looking: the file is what goes to
// the board, and its pixel width is checked against the width it claims.
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
// IMPORTED MODULES
import { places, readSettings } from '../files/places.js';
import { insideRepo } from '../mockup.js';
import { hostOf } from './redact.js';
import { pageOfTarget, withBridge } from './service.js';
import { readState, scratchDir } from './state.js';
import { isInside, pixels } from './wrapper.js';
// -- CONSTANTS -- //
export const MARK_KINDS = ['change', 'look', 'problem'];
export const MAX_MARKS = 40;
export const MAX_MARK_TEXT = 200;
/** The board refuses a bigger picture. */
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
/** Chromium cannot paint a taller picture in one piece. */
const MAX_PICTURE_PIXELS = 16_000;
const SETTLE_TIMEOUT_MS = 8_000;
/** Read in the page for one marker element: its box against the whole page. */
const BOX_FUNCTION = '(el) => { const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }); }';
/** A page that asks for a sign-in is not captured: the person signs in first. */
const SIGN_IN_PATH = /\/(log-?in|sign-?in|signin|auth|sso|oauth)(\/|$|\?)/i;
// -- FUNCTIONS -- //
/** Width and height of a PNG from its header. */
export function pngSize(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
}
/** Every `--mark '<ref>|<kind>|<text>'` of a command line, in order. Throws one plain sentence for a malformed one. */
export function parseMarks(argv) {
    const asks = [];
    for (let i = 0; i < argv.length; i++) {
        const word = argv[i];
        const raw = word === '--mark' ? argv[++i] : word.startsWith('--mark=') ? word.slice(7) : null;
        if (raw === null)
            continue;
        const [ref, kind, ...rest] = (raw ?? '').split('|');
        const text = rest.join('|').trim();
        if (!ref || !MARK_KINDS.includes(kind) || !text)
            throw new Error("A marker is written --mark '<element ref>|change|look|problem|<one line of text>' with one of the three kinds.");
        if (text.length > MAX_MARK_TEXT)
            throw new Error(`A marker's text is at most ${MAX_MARK_TEXT} characters.`);
        asks.push({ ref, kind: kind, text });
    }
    if (asks.length > MAX_MARKS)
        throw new Error(`A picture takes at most ${MAX_MARKS} markers.`);
    return asks;
}
/** The box the CLI printed for one element, or null when the element was not found. The CLI prints the string result as JSON inside JSON. */
export function parseBox(out) {
    const m = /\{\\?"x\\?":[^}]*\}/.exec(out);
    if (!m)
        return null;
    try {
        const box = JSON.parse(m[0].replace(/\\"/g, '"'));
        const { x, y, w, h } = box;
        return [x, y, w, h].every((v) => typeof v === 'number' && Number.isFinite(v))
            ? { x: x, y: y, w: w, h: h }
            : null;
    }
    catch {
        return null;
    }
}
/** Where a picture may be written: the session's scratch folder (a bare name lands there), the AFB folder or the system's temporary folder. Never a repo. */
export function outPath(session, raw) {
    const scratch = scratchDir(session);
    if (raw === undefined || raw === true)
        return join(scratch, `capture-${Date.now()}.png`);
    const file = isAbsolute(raw) ? resolve(raw) : join(scratch, raw);
    if (extname(file).toLowerCase() !== '.png')
        throw new Error('The picture is saved as a .png file.');
    if (isInside(scratch, file) || isInside(tmpdir(), file))
        return file;
    // The AFB folder holds the pictures a piece of work keeps, such as a QA run (AFB-20261227-0707)
    const { root } = readSettings(places());
    if (isInside(root, file) && !insideRepo(dirname(file)))
        return file;
    throw new Error(`A capture is saved in the scratch folder (${scratch}), the AFB folder (${root}) or the system's temporary folder, never in a repo.`);
}
/**
 * Takes the picture. Returns the exit code: 0 with one JSON line on stdout, or 1 with a named result (a sign-in wall, a marker element
 * that is not there, a picture narrower than asked).
 */
export async function runCapture(o) {
    const width = pixels(o.flags.get('--width'), 'width');
    const height = pixels(o.flags.get('--height'), 'height');
    const mode = o.flags.get('--mode');
    if (mode !== 'light' && mode !== 'dark')
        throw new Error('Say --mode light or --mode dark.');
    const modeAttr = o.flags.get('--mode-attr');
    if (modeAttr !== undefined && (modeAttr === true || !/^[a-z][a-z0-9-]{0,40}$/i.test(modeAttr)))
        throw new Error('The --mode-attr is the name of one attribute, such as data-mode.');
    const file = outPath(o.session, o.flags.get('--out'));
    const asks = parseMarks(o.argv);
    const named = (result, extra = {}) => {
        o.io.out(JSON.stringify({ result, ...extra }) + '\n');
        return 1;
    };
    const taken = await withBridge(o.port, async (browser) => {
        const page = await pageOfTarget(browser, o.tab.targetId);
        if (!page)
            throw new Error(`Tab ${o.tab.handle} was closed.`);
        const host = hostOf(page.url());
        if (SIGN_IN_PATH.test(new URL(page.url()).pathname) ||
            (await page.locator('input[type=password]').count()) > 0)
            return { named: 'sign-in wall', host };
        const cdp = await page.context().newCDPSession(page);
        const previousAttr = typeof modeAttr === 'string'
            ? await page.evaluate((a) => document.documentElement.getAttribute(a), modeAttr)
            : null;
        // Where the person or the agent had scrolled to, put back after the picture
        let scrolledFrom = null;
        try {
            const metrics = (ratio, tall = height) => cdp.send('Emulation.setDeviceMetricsOverride', {
                width,
                height: tall,
                deviceScaleFactor: ratio,
                mobile: false
            });
            let ratio = 2;
            let tallHeight = height;
            // The tab becomes the active one of the window (the window itself stays where it is): a tab behind another one is not painted
            // Asking a real window to come forward makes its taskbar button flash (measured on 2026-11-28), so it is asked only of a browser
            // with no window. With a window the tab stays where it is: the browser renders a tab that is being captured also when it is
            // not the one in front
            if (readState()?.window === 'hidden')
                await page.bringToFront().catch(() => undefined);
            else {
                // A tab that is not in front repaints only while something watches it: a tiny screencast makes the browser render it for
                // as long as this capture runs (the dark picture of a light page hung for 45 seconds without it)
                cdp.on('Page.screencastFrame', ({ sessionId }) => {
                    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
                });
                await cdp
                    .send('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 })
                    .catch(() => undefined);
            }
            await metrics(ratio);
            await page.emulateMedia({ colorScheme: mode });
            if (typeof modeAttr === 'string')
                await page.evaluate(([a, v]) => document.documentElement.setAttribute(a, v), [
                    modeAttr,
                    mode
                ]);
            // SETTLE: FONTS, THE NETWORK AND A SHORT PAUSE FOR THE NEW SIZE AND COLOURS, EACH WITH A LIMIT SO A PAGE THAT NEVER RESTS STILL GETS ITS PICTURE.
            // Never an animation frame: a tab that is not in front gets none, and the wait would never end
            const limited = (work) => Promise.race([
                work.catch(() => undefined),
                new Promise((r) => setTimeout(r, SETTLE_TIMEOUT_MS))
            ]);
            await limited(page.evaluate(() => document.fonts.ready.then(() => true)));
            await limited(page.waitForLoadState('networkidle', { timeout: SETTLE_TIMEOUT_MS }));
            await limited(page.evaluate(() => new Promise((r) => setTimeout(() => r(true), 250))));
            // WHOLE PAGE: THE WINDOW GOES TO THE TOP AND THE SCREEN IS MADE AS TALL AS THE PAGE, SO NOTHING CAN SCROLL WHILE IT IS PAINTED.
            // A page left scrolled painted its sticky and fixed parts (the top bar, the tab row, a floating toolbar) at the scroll offset,
            // in the middle of the picture over the content (measured on 2026-11-29). With the screen as tall as the page a sticky part
            // sits where it belongs at the top and a fixed bottom bar at the very bottom, as on a screen that tall
            scrolledFrom = await page.evaluate(() => {
                const at = { x: scrollX, y: scrollY };
                scrollTo({ left: 0, top: 0, behavior: 'instant' });
                return at;
            });
            const measure = () => page.evaluate(() => Math.ceil(Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)));
            const pause = (ms) => limited(page.evaluate((t) => new Promise((r) => setTimeout(() => r(true), t)), ms));
            let pageHeight = await measure();
            // A part sized to the screen (min-h-dvh, h-screen) grows with it, so the height is measured again until it stops moving
            for (let round = 0; round < 3; round++) {
                if (pageHeight * ratio > MAX_PICTURE_PIXELS)
                    ratio = 1;
                tallHeight = Math.max(height, Math.min(pageHeight, Math.floor(MAX_PICTURE_PIXELS / ratio)));
                await metrics(ratio, tallHeight);
                await pause(300);
                await page.evaluate(() => scrollTo({ left: 0, top: 0, behavior: 'instant' }));
                const next = await measure();
                const settled = next <= tallHeight || next === pageHeight;
                pageHeight = next;
                if (settled)
                    break;
            }
            // A page still growing after the last round gets the screen of its last height, so the clip and the screen agree
            if (pageHeight > tallHeight) {
                if (pageHeight * ratio > MAX_PICTURE_PIXELS)
                    ratio = 1;
                tallHeight = Math.max(height, Math.min(pageHeight, Math.floor(MAX_PICTURE_PIXELS / ratio)));
                await metrics(ratio, tallHeight);
                await pause(300);
            }
            // MARKERS: READ THROUGH THE SESSION'S OWN CLI, WHICH KNOWS THE ELEMENT REFERENCES OF ITS SNAPSHOT, WHILE THE SIZE IS IN FORCE
            const marks = [];
            for (const ask of asks) {
                const box = parseBox((await o.cli(o.entry.cli, ['eval', BOX_FUNCTION, ask.ref], 20_000)).out);
                if (!box || box.w <= 0 || box.h <= 0)
                    return { named: 'marker element not found', ref: ask.ref };
                const x = Math.max(0, Math.floor(box.x));
                const y = Math.max(0, Math.floor(box.y));
                // The picture ends at the page's width and at the tallest picture the browser paints: an element that starts beyond either
                // (a drawer parked off screen, the far end of a very long page) cannot be marked, and the board would refuse its box
                const shownHeight = Math.min(pageHeight, MAX_PICTURE_PIXELS);
                if (x >= width || y >= shownHeight)
                    return { named: 'marker outside the picture', ref: ask.ref };
                marks.push({
                    n: marks.length + 1,
                    kind: ask.kind,
                    x,
                    y,
                    w: Math.max(1, Math.min(width - x, Math.ceil(box.w))),
                    h: Math.max(1, Math.min(shownHeight - y, Math.ceil(box.h))),
                    text: ask.text
                });
            }
            const shoot = async () => {
                const clipHeight = Math.max(height, Math.min(pageHeight, Math.floor(MAX_PICTURE_PIXELS / ratio)));
                const shot = cdp.send('Page.captureScreenshot', {
                    format: 'png',
                    captureBeyondViewport: true,
                    clip: { x: 0, y: 0, width, height: clipHeight, scale: 1 }
                });
                // A browser that stopped painting would keep the lock for ever: the picture is given up with a plain error
                const { data } = await Promise.race([
                    shot,
                    new Promise((_, reject) => setTimeout(() => reject(new Error('The browser did not paint the picture within 45 seconds.')), 45_000))
                ]);
                return Buffer.from(data, 'base64');
            };
            let png = await shoot();
            // A very tall or very heavy page is taken at pixel ratio 1 with the width kept, rather than cropped or compressed
            if (png.byteLength > MAX_PICTURE_BYTES || pageHeight * ratio > MAX_PICTURE_PIXELS) {
                ratio = 1;
                tallHeight = Math.max(height, Math.min(pageHeight, MAX_PICTURE_PIXELS));
                await metrics(ratio, tallHeight);
                await pause(300);
                png = await shoot();
            }
            return { png, ratio, marks, host, pageHeight };
        }
        finally {
            if (typeof modeAttr === 'string')
                await page
                    .evaluate(([a, v]) => v === null
                    ? document.documentElement.removeAttribute(a)
                    : document.documentElement.setAttribute(a, v), [modeAttr, previousAttr])
                    .catch(() => undefined);
            await page.emulateMedia({ colorScheme: null }).catch(() => undefined);
            await cdp.send('Page.stopScreencast').catch(() => undefined);
            await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
            const back = scrolledFrom;
            if (back)
                await page
                    .evaluate((at) => scrollTo({ left: at.x, top: at.y, behavior: 'instant' }), back)
                    .catch(() => undefined);
            await cdp.detach().catch(() => undefined);
        }
    });
    if ('named' in taken) {
        if (taken.named === 'sign-in wall')
            return named('sign-in wall', {
                host: taken.host,
                next: 'Open a plain window for the sign-in: agent-flow-board browser signin <the sign-in address>. Ask the person once to sign in there and to close it, then open your tab and capture again.'
            });
        if (taken.named === 'marker outside the picture')
            return named('marker outside the picture', {
                ref: taken.ref,
                next: 'That element lies outside the page as it is shown. Bring it into the page (open the drawer, scroll is not needed) or leave its marker out. No picture was written.'
            });
        return named('marker element not found', {
            ref: taken.ref,
            next: 'Take a new snapshot and use a reference from it. No picture was written.'
        });
    }
    const size = pngSize(taken.png);
    if (size.width < width)
        return named('picture narrower than asked', { asked: width, got: size.width });
    if (taken.png.byteLength > MAX_PICTURE_BYTES)
        return named('picture over 10 MB', { bytes: taken.png.byteLength });
    const checksum = createHash('sha256').update(taken.png).digest('hex');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, taken.png);
    const sidecar = {
        host: taken.host,
        width,
        height,
        pixelWidth: size.width,
        pixelHeight: size.height,
        pixelRatio: taken.ratio,
        mode,
        checksum,
        capturedAt: new Date().toISOString()
    };
    writeFileSync(`${file}.json`, JSON.stringify(sidecar, null, '\t') + '\n');
    // A marks file left beside an older picture of the same name would be pushed with this one
    rmSync(`${file}.marks.json`, { force: true });
    if (taken.marks.length)
        writeFileSync(`${file}.marks.json`, JSON.stringify({ checksum, marks: taken.marks }, null, '\t') + '\n');
    // The same picture in both modes means the page did not change its colours
    const last = o.tab.lastCapture;
    const modeDidNotChange = Boolean(last && last.width === width && last.mode !== mode && last.checksum === checksum);
    o.tab.lastCapture = { width, mode, checksum };
    o.io.out(JSON.stringify({
        result: modeDidNotChange ? 'mode did not change' : 'captured',
        file,
        width,
        height,
        pixelWidth: size.width,
        pixelHeight: size.height,
        pixelRatio: taken.ratio,
        mode,
        host: taken.host,
        markers: taken.marks.length,
        ...(taken.pageHeight * taken.ratio > MAX_PICTURE_PIXELS ? { cutAt: size.height } : {})
    }) + '\n');
    return 0;
}
