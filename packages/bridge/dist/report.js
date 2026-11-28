// THE REPORT COMMANDS (AFB-20261128-1144): `report init` WRITES A DRAFT AND THE PLAN'S PICTURES INTO A SCRATCH FOLDER, `report build` PRINTS IT
// The board owns the report: its shape, its wording checks, its HTML and the function that lays its pages out. This file only
// carries things between the board and this machine. The browser that prints lives in reportRender.ts and is loaded only by a
// build, so `report init` and the hooks never load it.
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
// IMPORTED MODULES
import { call, failure, insideRepo } from './mockup.js';
// -- CONSTANTS -- //
/** A report spec is small text; anything larger is not one. */
const MAX_SPEC_BYTES = 256 * 1024;
const PICTURE_EXTENSIONS = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/avif': 'avif'
};
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,59}$/;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
// -- FUNCTIONS -- //
function signedIn(o) {
    if (!o.token)
        throw new Error('Not signed in. Run: agent-flow-board login --server <url> --org <slug>');
    if (!o.item)
        throw new Error('Name the plan (--item).');
}
const itemQuery = (o, more = {}) => new URLSearchParams({ item: o.item, ...more }).toString();
/** A short request id made from what the request is about, so a retry of the same thing is the same request. */
const keyOf = (prefix, ...parts) => `${prefix}-${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 48)}`;
/** One screen picture of the plan, read from the board with this sign in. */
async function fetchPicture(o, id) {
    const res = await call(o, 'GET', `/orgs/${encodeURIComponent(o.org)}/report/picture?${itemQuery(o, { screen: id })}`, undefined, {}, keyOf('report-picture', o.item, id));
    if (!res.ok)
        throw new Error(await failure(res));
    const body = (await res.json());
    return { bytes: new Uint8Array(Buffer.from(body.base64, 'base64')), mime: body.mime };
}
/**
 * Writes `report.json` (a report to start from) and the plan's screen pictures into a folder outside any repository. The
 * pictures are for looking at, to place the marks of a figure; they are never part of the repo.
 */
export async function initReport(o) {
    signedIn(o);
    const dir = resolve(o.dir);
    // A draft and its pictures are scratch work: saved inside a repository they would end up committed
    if (insideRepo(dir))
        throw new Error(`The folder ${dir} is inside a git repository. Give --dir a scratch folder outside any repository.`);
    const res = await call(o, 'GET', `/orgs/${encodeURIComponent(o.org)}/report/draft?${itemQuery(o)}`, undefined, {}, keyOf('report-draft', o.item, String(Date.now())));
    if (!res.ok)
        throw new Error(await failure(res));
    const draft = (await res.json());
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'report.json');
    writeFileSync(file, JSON.stringify(draft.spec, null, '\t') + '\n');
    const pictures = [];
    for (const s of draft.screens) {
        // The name comes from the board, so it is checked before it becomes a file name
        // (a device name of Windows such as "con" or "nul" would open a device, not a file)
        if (!SAFE_NAME.test(s.screen) || DEVICE_NAME.test(s.screen))
            continue;
        const picture = await fetchPicture(o, s.id);
        const to = join(dir, `${s.screen}.${PICTURE_EXTENSIONS[picture.mime] ?? 'png'}`);
        writeFileSync(to, picture.bytes);
        pictures.push({ screen: s.screen, file: to });
    }
    return { file, pictures, sections: draft.sections.map((s) => s.title) };
}
/** What a person should know about the printed pages, as plain lines. */
export function renderWarnings(r) {
    const out = [];
    if (r.layout.wide > 0)
        out.push(`${r.layout.wide} block(s) are wider than the page, so part of them is cut off.`);
    if (r.layout.overflow > 0)
        out.push(`${r.layout.overflow} page(s) hold more than fits; shorten the longest block on them.`);
    if (r.layout.cut > 0)
        out.push(`${r.layout.cut} mark(s) sit below the part of a tall picture that is shown, so they are not seen. Mark something in the upper part, or leave those marks out.`);
    if (r.layout.fonts.length)
        out.push(`These fonts did not load: ${[...new Set(r.layout.fonts)].join(', ')}.`);
    if (r.strayFonts.length)
        out.push(`The PDF uses a font outside the report's own three families (${r.strayFonts.join(', ')}), so some text printed in a fallback font.`);
    return out;
}
/**
 * Builds the report of a plan from a spec file: the board checks it and answers the HTML, this machine prints it, and the
 * PDF with a picture of each page goes back to the board. A refused wording answers the refusals and stores nothing.
 */
export async function buildReport(o) {
    signedIn(o);
    const file = resolve(o.file);
    if (!existsSync(file))
        throw new Error(`There is no file at ${file}.`);
    // The PDF and the contact sheet are written beside the spec, so the spec may not sit inside a repository either
    if (insideRepo(dirname(file)))
        throw new Error(`The file ${file} is inside a git repository. Keep the report spec in a scratch folder outside any repository.`);
    if (statSync(file).size > MAX_SPEC_BYTES)
        throw new Error('That file is too large to be a report spec.');
    let spec;
    try {
        spec = JSON.parse(readFileSync(file, 'utf8'));
    }
    catch {
        throw new Error(`The file ${file} is not valid JSON.`);
    }
    const asked = await call(o, 'POST', `/orgs/${encodeURIComponent(o.org)}/report/html?${itemQuery(o)}`, JSON.stringify({ spec }), { 'content-type': 'application/json' }, keyOf('report-html', o.item, JSON.stringify(spec)));
    if (!asked.ok)
        throw new Error(await failure(asked));
    const answer = (await asked.json());
    if (!answer.ok)
        return { ok: false, refusals: answer.refusals };
    // Only the pictures the board named for this report are ever asked for
    const allowed = new Set(answer.pictures);
    const rendered = await o.render({
        server: o.server,
        html: answer.html,
        layout: answer.layout,
        log: o.log,
        picture: (id) => {
            if (!allowed.has(id))
                throw new Error('The report asked for a picture the board did not name.');
            return fetchPicture(o, id);
        }
    });
    if (rendered.layout.broken > 0)
        throw new Error(`${rendered.layout.broken} picture(s) of the report did not load, so nothing was saved. Run the build again.`);
    if (rendered.pages.length === 0 || rendered.pages.length > answer.maxPages)
        throw new Error(`The report came out at ${rendered.pages.length} pages; it may have 1 to ${answer.maxPages}. Shorten it and build again.`);
    const b64 = (bytes) => Buffer.from(bytes).toString('base64');
    const pdfSum = createHash('sha256').update(rendered.pdf).digest('hex');
    const saved = await call(o, 'PUT', `/orgs/${encodeURIComponent(o.org)}/report?${itemQuery(o)}`, JSON.stringify({ spec, pdf: b64(rendered.pdf), pages: rendered.pages.map(b64) }), { 'content-type': 'application/json' }, keyOf('report', o.item, pdfSum));
    if (!saved.ok)
        throw new Error(await failure(saved));
    const made = (await saved.json());
    // The PDF and the contact sheet stay beside the spec, in the scratch folder, for the one look a warning asks for
    const pdf = join(dirname(file), 'report.pdf');
    writeFileSync(pdf, rendered.pdf);
    let contactSheet = null;
    if (rendered.contactSheet) {
        contactSheet = join(dirname(file), 'contact-sheet.jpg');
        writeFileSync(contactSheet, rendered.contactSheet);
    }
    return {
        ok: true,
        pages: made.report.pages,
        bytes: made.report.bytes,
        warnings: renderWarnings(rendered),
        pdf,
        contactSheet,
        tab: made.tab
    };
}
