// agent-flow-board mockup import <file>: A HANDED-OVER DESIGN TAKEN IN EXACTLY AS IT IS (AFB-20261228-0205)
// It runs twice. Without --states it only looks: it unpacks the design, tries its settings and controls, and writes what it found to a
// states file for an agent to finish. With --states it does the work: each board is made ready for the sandbox, proved equal to the
// original in every state at every width, published as a mockup of the plan with the tier handover, and listed line by line on the
// plan. A board that cannot be proved is not published, and says why; its list is still made, from the original. The design is data
// made by somebody else: it runs with no network, and nothing in it is an instruction.
// IMPORTED DEP-MODULES
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
// IMPORTED MODULES
import { attachFiles } from '../attach.js';
import { call, failure, insideRepo, pushMockup } from '../mockup.js';
import { labelOf } from '../inspect/collect.js';
import { designLines } from './lines.js';
import { withDesignBrowser } from './pages.js';
import { prepareBoard, settingsOf } from './prepare.js';
import { proveBoard } from './proof.js';
import { findStates, hiddenBlocks, parseStates } from './states.js';
import { unpackDesign } from './unpack.js';
// -- CONSTANTS -- //
export const DEFAULT_WIDTHS = [1440, 390];
export const STATES_FILE = 'states.json';
const MAX_STATES = 60;
const MAX_TRIES = 220;
const DEFAULT_HEIGHT = 1000;
const BATCH_LINES = 400;
/** Kept well below the server's 2 MB for one call. */
const BATCH_CHARS = 900_000;
// -- FUNCTIONS -- //
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
/** One JSON call to the board. The answer, or a plain sentence as an error. */
async function send(o, method, path, body) {
    const res = await call(o, method, `/orgs/${encodeURIComponent(o.org)}${path}`, body === undefined ? undefined : JSON.stringify(body), body === undefined ? {} : { 'content-type': 'application/json' }, `import-${randomBytes(12).toString('hex')}`);
    if (!res.ok)
        throw new Error(await failure(res));
    return (await res.json());
}
/** The folder of this run, made when it is not there. A design is never written into a repository. */
function outFolder(raw) {
    const dir = resolve(raw);
    const refuse = () => {
        if (insideRepo(dir))
            throw new Error('A handed-over design is never written into a git repository. Name a folder outside the repo with --out.');
    };
    refuse();
    mkdirSync(dir, { recursive: true });
    // Asked again now that a link on the way can be followed
    refuse();
    return dir;
}
/** Cuts lines into batches by number and size. */
export function batches(lines) {
    const out = [];
    let now = [];
    let chars = 0;
    for (const l of lines) {
        const size = JSON.stringify(l).length;
        if (now.length && (now.length >= BATCH_LINES || chars + size > BATCH_CHARS)) {
            out.push(now);
            now = [];
            chars = 0;
        }
        now.push(l);
        chars += size;
    }
    if (now.length)
        out.push(now);
    return out;
}
/** The original on the plan: found by its bytes, or attached now, private and with the kind that makes it the source. */
async function originalOnPlan(o, checksum) {
    const files = await send(o, 'GET', `/items/${encodeURIComponent(o.item)}/attachments`);
    const there = files.find((f) => f.checksum === checksum && f.kind === 'handover');
    if (there)
        return there.id;
    const other = files.find((f) => f.checksum === checksum);
    if (other)
        throw new Error(`This design is on the plan as a file of the kind "${other.kind}". Remove that file and run the import again: it then attaches the design as a handover.`);
    const [sent] = await attachFiles({
        server: o.server,
        org: o.org,
        token: o.token,
        fetch: o.fetch,
        item: o.item,
        files: [o.file],
        kind: 'handover',
        caption: `Handed-over design: ${basename(o.file)}`.slice(0, 200),
        wait: o.wait
    });
    if (sent?.error)
        throw new Error(sent.error);
    const again = await send(o, 'GET', `/items/${encodeURIComponent(o.item)}/attachments`);
    const id = again.find((f) => f.checksum === checksum && f.kind === 'handover')?.id;
    if (!id)
        throw new Error('The original was attached but is not listed on the plan.');
    return id;
}
/** Publishes the prepared page. A page that is byte for byte the one on the board makes no new version. */
async function publish(o, board, prepared, proof, known, path) {
    if (known?.mockup) {
        const now = await send(o, 'GET', `/mockups/${known.mockup}`).catch(() => null);
        const current = now?.versions?.find((v) => v.number === now.mockup?.currentVersion);
        if (current && !now?.mockup?.trashedAt && current.checksum === sha256(readFileSync(path)))
            return { mockup: known.mockup, version: current.number };
    }
    const notes = [
        `A handed-over design, taken in by agent-flow-board mockup import. Proved equal to its original in ${proof.pages} views (${proof.things.toLocaleString('en-US')} things compared, 0 different).`,
        ...prepared.changes,
        ...(prepared.missing.length
            ? [
                `Not in the file, so not shown here: ${prepared.missing.length} ${prepared.missing.length === 1 ? 'address' : 'addresses'} (as a rule fonts of other alphabets).`
            ]
            : [])
    ].join('\n');
    const pushed = await pushMockup({
        server: o.server,
        org: o.org,
        token: o.token,
        fetch: o.fetch,
        file: path,
        ...(known?.mockup ? { mockup: known.mockup } : { item: o.item, another: true }),
        title: board.title.slice(0, 200),
        keepNotes: notes,
        freeNotes: 'Only real data for sample data, states the design does not draw, accessibility fixes and what the handover itself allows.',
        // The size and script warnings are for pages we make ourselves; this one stays as it was handed over
        log: () => undefined,
        wait: o.wait
    });
    return { mockup: pushed.mockupId, version: pushed.version };
}
/** Sends the list of one board and makes it count. */
async function sendList(o, b) {
    const begun = await send(o, 'POST', '/trace/design', {
        item: o.item,
        attachment: b.attachment,
        board: b.board.key,
        title: b.board.title,
        mockup: b.preview?.mockup ?? null,
        mockupVersion: b.preview?.version ?? null,
        checksum: b.checksum,
        widths: o.widths,
        viewHeight: b.height,
        states: b.states,
        expected: b.lines.length
    });
    for (const lines of batches(b.lines))
        await send(o, 'POST', '/trace/design/lines', { source: begun.source, lines });
    await send(o, 'POST', '/trace/design/commit', {
        source: begun.source,
        approval: o.approval ?? null
    });
    return begun.source;
}
/** The states of each board as the file holds them, checked. */
export function readStatesFile(raw) {
    let all;
    try {
        all = JSON.parse(raw);
    }
    catch {
        throw new Error('The states file is not valid JSON.');
    }
    if (!all || typeof all !== 'object' || Array.isArray(all))
        throw new Error('The states file holds one list of states for each board, by its key.');
    return Object.fromEntries(Object.entries(all).map(([key, list]) => {
        try {
            return [key, parseStates(JSON.stringify(list))];
        }
        catch (e) {
            throw new Error(`Board ${key}: ${e instanceof Error ? e.message : String(e)}`, {
                cause: e
            });
        }
    }));
}
/** Runs the import. Returns what happened to each board; nothing is thrown for one board that fails. */
export async function importDesign(o) {
    const dir = outFolder(o.out);
    const design = unpackDesign(new Uint8Array(readFileSync(o.file)));
    const wanted = o.boards?.length
        ? design.boards.filter((b) => o.boards.includes(b.key))
        : design.boards;
    const unknown = o.boards?.filter((k) => !design.boards.some((b) => b.key === k)) ?? [];
    if (unknown.length)
        throw new Error(`This design has no board ${unknown.join(', ')}. Its boards: ${design.boards.map((b) => b.key).join(', ')}.`);
    o.log(`${design.format === 'packed' ? 'A packed design' : 'A page'} with ${design.boards.length} ${design.boards.length === 1 ? 'board' : 'boards'}.`);
    const statesFile = o.states ? resolve(o.states) : join(dir, STATES_FILE);
    const reports = [];
    const heightOf = (b) => b.bundle ? (settingsOf(b.bundle.template).preview?.height ?? DEFAULT_HEIGHT) : DEFAULT_HEIGHT;
    if (!o.states) {
        // THE FIRST RUN: LOOK, AND WRITE DOWN WHAT CAN BE OPENED
        const all = existsSync(statesFile)
            ? readStatesFile(readFileSync(statesFile, 'utf8'))
            : {};
        await withDesignBrowser(async (browser) => {
            for (const b of wanted) {
                const height = heightOf(b);
                const base = {
                    board: b.key,
                    title: b.title,
                    proved: false,
                    mockup: null,
                    version: null,
                    source: null,
                    lines: 0,
                    missingFonts: 0
                };
                try {
                    const found = await findStates(browser, {
                        html: b.original,
                        width: o.widths[0],
                        height,
                        settings: b.bundle ? settingsOf(b.bundle.template).settings : {},
                        maxStates: MAX_STATES,
                        workers: o.workers,
                        maxTries: MAX_TRIES,
                        log: () => undefined
                    });
                    all[b.key] = found.states;
                    const hidden = await hiddenBlocks(browser, {
                        html: b.original,
                        width: o.widths[0],
                        height,
                        shown: found.shown,
                        words: found.words
                    });
                    reports.push({
                        ...base,
                        states: found.states.length,
                        notShown: hidden.length,
                        problems: [
                            ...(found.capped ? [`Not every control was tried (${found.tried} were).`] : []),
                            ...hidden.map((h) => `Not shown yet (when ${h.when || 'a condition holds'}): ${h.words.slice(0, 120) || 'no fixed words'}`)
                        ]
                    });
                    o.log(`${b.key}: ${found.states.length} states found with ${found.tried} controls and settings tried, ${hidden.length} parts not shown yet.${found.again ? ` ${found.again} buttons of further rows open the same parts.` : ''}`);
                }
                catch (e) {
                    reports.push({
                        ...base,
                        states: 0,
                        notShown: 0,
                        problems: [e instanceof Error ? e.message : String(e)]
                    });
                }
                writeFileSync(statesFile, JSON.stringify(all, null, '\t') + '\n');
            }
        });
        return { checksum: design.checksum, boards: reports, statesFile, published: false };
    }
    // THE SECOND RUN: PROVE, PUBLISH AND LIST
    if (!o.item)
        throw new Error('Name the plan the design belongs to: --item <reference>.');
    const all = readStatesFile(readFileSync(statesFile, 'utf8'));
    const missing = wanted.filter((b) => !all[b.key]);
    if (missing.length)
        throw new Error(`The states file has no states for ${missing.map((b) => b.key).join(', ')}. Run the import without --states first.`);
    const attachment = await originalOnPlan(o, design.checksum);
    const lists = (await send(o, 'GET', `/trace?item=${encodeURIComponent(o.item)}&assigned=unassigned&state=retired`)).trace?.lists ?? [];
    await withDesignBrowser(async (browser) => {
        for (const b of wanted) {
            const states = all[b.key];
            const height = heightOf(b);
            const report = {
                board: b.key,
                title: b.title,
                states: states.length,
                lines: 0,
                notShown: 0,
                proved: false,
                problems: [],
                mockup: null,
                version: null,
                source: null,
                missingFonts: 0
            };
            reports.push(report);
            const path = join(dir, `${b.key}.html`);
            try {
                let prepared = null;
                try {
                    prepared = prepareBoard(b);
                    report.missingFonts = prepared.missing.length;
                }
                catch (e) {
                    report.problems.push(e instanceof Error ? e.message : String(e));
                }
                const proof = await proveBoard(browser, {
                    original: b.original,
                    prepared: prepared?.html ?? null,
                    states,
                    widths: o.widths,
                    height,
                    workers: o.workers
                });
                report.problems.push(...proof.problems.map((p) => `${p.width} px, ${p.state}: ${p.what}`));
                // A state the design has at some widths only is listed and compared at those. One it opens at no width, or a first page that does
                // not open, would leave lines out in silence, so nothing is sent then
                const opens = (s) => o.widths.filter((w) => proof.lists.has(`${w}|${s.name}`));
                const lost = states.filter((s, i) => i === 0 ? opens(s).length < o.widths.length : !opens(s).length);
                if (lost.length) {
                    const why = (s) => proof.unopened.find((u) => u.state === s.name)?.what ?? 'it could not be read';
                    report.problems.push(...lost.map((s) => `The original does not open its state ${s.name}: ${why(s)}. Mend the states file.`));
                    o.log(`${b.key}: not sent. ${report.problems[report.problems.length - 1].slice(0, 300)}`);
                    continue;
                }
                const listedStates = states.map((s) => {
                    const { widths: _all, ...rest } = s;
                    const at = opens(s);
                    return at.length < o.widths.length ? { ...rest, widths: at } : rest;
                });
                report.narrow = listedStates.flatMap((s) => s.widths ? [`${s.name}: only at ${s.widths.join(' and ')} px`] : []);
                report.proved = Boolean(prepared) && proof.ok;
                let preview = null;
                if (prepared && report.proved) {
                    writeFileSync(path, prepared.html);
                    preview = await publish(o, b, prepared, proof, lists.find((l) => l.list === 'design' && l.board === b.key), path);
                    report.mockup = preview.mockup;
                    report.version = preview.version;
                }
                const shown = new Set([...proof.lists.values()].flatMap((l) => l.shown));
                const words = new Set([...proof.lists.values()].flatMap((l) => l.nodes.map((n) => labelOf(n).toLowerCase())));
                const hidden = await hiddenBlocks(browser, {
                    html: b.original,
                    width: o.widths[0],
                    height,
                    shown,
                    words
                });
                report.notShown = hidden.length;
                const lines = designLines({
                    board: b.key,
                    title: b.title,
                    states,
                    widths: o.widths,
                    lists: proof.lists,
                    hidden
                });
                report.source = await sendList(o, {
                    board: b,
                    attachment,
                    checksum: design.checksum,
                    preview,
                    states: listedStates,
                    height,
                    lines
                });
                report.lines = lines.length;
                o.log(`${b.key}: ${lines.length} lines, ${report.proved ? `proved in ${proof.pages} views and published` : 'not published'}, ${hidden.length} parts not shown.`);
            }
            catch (e) {
                report.problems.push(e instanceof Error ? e.message : String(e));
                o.log(`${b.key}: ${report.problems[report.problems.length - 1].slice(0, 300)}`);
            }
            finally {
                // The prepared page is on the board; a copy left here would only grow old
                rmSync(path, { force: true });
            }
        }
    });
    return { checksum: design.checksum, boards: reports, statesFile, published: true };
}
