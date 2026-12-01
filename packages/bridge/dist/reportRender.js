// THE BROWSER THAT PRINTS A REPORT (AFB-20261128-1144)
// The report HTML comes from the board and holds agent-written text, so it is opened in the clean hidden browser of the pool,
// in a context of its own with no sign in, at an address on the board's own origin that this file fulfils itself. The page may
// load three things and nothing else: its own HTML, the board's font files, and the pictures the board named, which this
// process reads with the person's sign in and hands to the page. Every other request is stopped. The board's layout function
// then moves the blocks into fixed A4 boxes; the PDF and the page pictures both come from those boxes (proof of step 0.1).
// Loaded only by `report build`, so the hooks and the other commands never load the browser code.
// IMPORTED DEP-MODULES
import { randomBytes } from 'node:crypto';
// IMPORTED MODULES
import { ensureBrowser, loadPlaywright } from './inspect/browser.js';
import { acquireBrowser } from './inspect/browserpool.js';
// -- CONSTANTS -- //
/** An A4 page at 96 pixels an inch: the viewport a page starts at, and keeps when it names no other paper. */
const A4 = { width: 794, height: 1123 };
/** How sharp a page picture is: 1.5 gives 1191 pixels across, enough to read on a wide screen. */
const SCALE = 1.5;
/** The sharp page pictures kept on this machine are at least this many pixels across, on every paper (AFB-20261201-0048). */
const SHARP_WIDTH = 1240;
const STEP_TIMEOUT_MS = 60_000;
/** One page picture may be this large on the board. */
const MAX_PAGE_BYTES = 1024 * 1024;
const OWN_FONTS = /poppins|bricolage|geist/i;
// -- FUNCTIONS -- //
/**
 * The font names embedded in a PDF that are not one of the report's own families: the board's three and the theme's
 * (AFB-20261201-0048). A PDF names a font without its spaces, so "Nunito Sans" embeds as "NunitoSans-Bold".
 */
export function strayFontsOf(pdf, families = []) {
    const text = Buffer.from(pdf).toString('latin1');
    const names = (text.match(/\/FontName\s*\/[A-Za-z0-9+_-]+/g) ?? []).map((s) => s.replace(/^\/FontName\s*\//, '').replace(/^[A-Z]{6}\+/, ''));
    const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const theirs = families.map(squash).filter(Boolean);
    return [...new Set(names)].filter((n) => !OWN_FONTS.test(n) && !theirs.some((f) => squash(n).startsWith(f)));
}
/** A page size in millimetres from the page's data attributes, as CSS pixels; A4 when the page names none. */
function viewportOf(size) {
    const v = (size ?? {});
    const mm = (k) => (typeof v[k] === 'string' ? Number(v[k]) : NaN);
    const width = mm('width');
    const height = mm('height');
    // Only a sane paper size is taken; anything else keeps A4
    if (!(width >= 100 && width <= 500 && height >= 100 && height <= 500))
        return A4;
    return { width: Math.round((width * 96) / 25.4), height: Math.round((height * 96) / 25.4) };
}
/** What the layout function answered, checked: the page is not trusted to answer in the right shape. */
function readLayout(value) {
    const v = (value ?? {});
    const n = (k) => typeof v[k] === 'number' && Number.isFinite(v[k]) ? v[k] : 0;
    // The lines are the board's own words; only strings are kept, and only so many, each of a sane length
    const lines = (k) => Array.isArray(v[k])
        ? v[k]
            .filter((s) => typeof s === 'string')
            .slice(0, 50)
            .map((s) => s.slice(0, 500))
        : [];
    return {
        warnings: lines('warnings'),
        errors: lines('errors'),
        pages: n('pages'),
        wide: n('wide'),
        overflow: n('overflow'),
        broken: n('broken'),
        fonts: Array.isArray(v.fonts) ? v.fonts.filter((f) => typeof f === 'string') : [],
        cut: n('cut')
    };
}
/** Prints one report. The browser lease and the context are always let go, whatever fails. */
export const renderReport = async (o) => {
    const board = new URL(o.server);
    const home = `/__report/${randomBytes(8).toString('hex')}/`;
    await ensureBrowser(o.log);
    // The board is the only host this browser may resolve besides this computer
    const lease = await acquireBrowser({ hosts: [board.hostname], dedicated: false });
    try {
        const { chromium } = await loadPlaywright();
        const browser = await chromium.connect(lease.wsEndpoint());
        try {
            const ctx = await browser.newContext({
                viewport: A4,
                deviceScaleFactor: SCALE,
                serviceWorkers: 'block'
            });
            try {
                await ctx.route('**/*', async (route) => {
                    const request = route.request();
                    const url = request.url();
                    // The contact sheet is built from pictures this process made, as data addresses
                    if (url.startsWith('data:') || url === 'about:blank')
                        return route.continue();
                    let target;
                    try {
                        target = new URL(url);
                    }
                    catch {
                        return route.abort();
                    }
                    if (target.origin !== board.origin || request.method() !== 'GET')
                        return route.abort();
                    if (target.pathname === home)
                        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: o.html });
                    if (target.pathname.startsWith(`${home}pictures/`)) {
                        try {
                            const picture = await o.picture(target.pathname.slice(`${home}pictures/`.length));
                            return route.fulfill({ contentType: picture.mime, body: Buffer.from(picture.bytes) });
                        }
                        catch {
                            return route.abort();
                        }
                    }
                    // The files of the project's report theme (a logo, a font) are read with the person's sign in, like the
                    // pictures, and handed to the page: the page itself never reaches the board for them (AFB-20261201-0048)
                    if (target.pathname.startsWith(`${home}assets/`) && o.asset) {
                        try {
                            const file = await o.asset(target.pathname.slice(`${home}assets/`.length));
                            return route.fulfill({ contentType: file.mime, body: Buffer.from(file.bytes) });
                        }
                        catch {
                            return route.abort();
                        }
                    }
                    // The board's own font files are public static files: they load from the board itself
                    if (target.pathname.startsWith('/fonts/'))
                        return route.continue();
                    return route.abort();
                });
                const page = await ctx.newPage();
                await page.goto(`${board.origin}${home}`, { waitUntil: 'load', timeout: STEP_TIMEOUT_MS });
                // The page says its paper size (A4 or Letter); the viewport takes it before the layout measures anything
                const viewport = viewportOf(await page.evaluate('({ width: document.body.dataset.pageWidth, height: document.body.dataset.pageHeight })'));
                if (viewport.width !== A4.width || viewport.height !== A4.height)
                    await page.setViewportSize(viewport);
                // Sent as text, so this file needs nothing of the browser's own types
                await page.evaluate('document.fonts.ready.then(() => undefined)');
                // The layout function travels with the HTML from the board; it runs only inside this page, and a layout that
                // never ends is stopped, so the command cannot hang (AFB-20261201-0048)
                const layout = readLayout(await withTimeout(page.evaluate(`(${o.layout})()`), STEP_TIMEOUT_MS, 'Laying the pages out'));
                const pdf = await page.pdf({
                    format: 'A4',
                    printBackground: true,
                    preferCSSPageSize: true
                });
                const pages = [];
                for (const box of await page.locator('.page').all()) {
                    let shot = await box.screenshot({ type: 'jpeg', quality: 82 });
                    // A page full of pictures can pass the cap: it is taken again, lighter
                    for (const quality of [55, 35]) {
                        if (shot.byteLength <= MAX_PAGE_BYTES)
                            break;
                        shot = await box.screenshot({ type: 'jpeg', quality });
                    }
                    // Said here, before anything is uploaded, so the build fails early and names the page
                    if (shot.byteLength > MAX_PAGE_BYTES)
                        throw new Error(`The picture of page ${pages.length + 1} is larger than 1 MB even when it is made lighter. Use fewer or smaller figures on that page and build again.`);
                    pages.push(new Uint8Array(shot));
                }
                const contactSheet = await sheetOf(ctx, pages);
                // A sharp picture of each page for this machine only: the same laid-out page taken again at a higher scale, so
                // it reads at full size; the uploaded pictures above keep their scale and their 1 MB cap
                const sharp = o.sharp ? await sharpPages(ctx, page, viewport, o.log) : [];
                return {
                    pdf: new Uint8Array(pdf),
                    pages,
                    sharp,
                    contactSheet,
                    layout,
                    strayFonts: strayFontsOf(pdf, o.families)
                };
            }
            finally {
                await ctx.close().catch(() => undefined);
            }
        }
        finally {
            await browser.close().catch(() => undefined);
        }
    }
    finally {
        await lease.release();
    }
};
/** A promise that is refused with a plain line when it takes longer than `ms`. */
async function withTimeout(work, ms, what) {
    let timer;
    try {
        return await Promise.race([
            work,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} seconds, so it was stopped.`)), ms);
            })
        ]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
/**
 * Each laid-out page again as a PNG at least 1,240 pixels across, for reading at full size on this machine. The page is not
 * laid out again: only the device scale changes, through the browser's own device emulation. Empty when the browser cannot
 * do that, said in one line.
 */
async function sharpPages(ctx, page, viewport, log) {
    const scale = Math.max(SCALE, SHARP_WIDTH / viewport.width);
    try {
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: scale,
            mobile: false
        });
        const out = [];
        for (const box of await page.locator('.page').all())
            out.push(new Uint8Array(await box.screenshot({ type: 'png' })));
        await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
        return out;
    }
    catch {
        log('The full-size page pictures could not be made in this browser; the PDF and the contact sheet are there.');
        return [];
    }
}
/** Every page side by side in one small picture, for the one look a warning asks for. Null when it cannot be made. */
async function sheetOf(ctx, pages) {
    if (pages.length === 0)
        return null;
    try {
        const sheet = await ctx.newPage();
        await sheet.setViewportSize({ width: 1280, height: 900 });
        const cells = pages
            .map((p, i) => `<figure><img src="data:image/jpeg;base64,${Buffer.from(p).toString('base64')}" alt=""><figcaption>${i + 1}</figcaption></figure>`)
            .join('');
        await sheet.setContent(`<!doctype html><style>body{margin:0;padding:12px;display:flex;flex-wrap:wrap;gap:12px;background:#8a8f98;font:12px sans-serif;color:#fff}figure{margin:0;width:300px;text-align:center}img{display:block;width:300px;background:#fff}</style>${cells}`);
        return new Uint8Array(await sheet.screenshot({ type: 'jpeg', quality: 70, fullPage: true }));
    }
    catch {
        return null;
    }
}
