// THE FOLDER OF ONE PIECE OF WORK: <AFB folder>/<project>/<plan reference, or date> <short title>/ (AFB-20261227-0707)
// Every session of one plan gets the same folder: it is found by the plan's reference, in every project folder, before one is made.
// IMPORTED DEP-MODULES
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
// -- CONSTANTS -- //
export const TEMP_NAME = '_temp';
/** The file that says AFB made this _temp folder. Without it a sweep never touches the folder. */
export const MARKER = '.afb-temp';
const MARKER_TEXT = 'Agent Flow Board made this folder for temporary files. What is in it moves to the Recycle Bin or Trash some time after its last change.\n';
const MAX_PROJECT = 40;
const MAX_NAME = 72;
const MAX_BYTES = 180;
/** A plan reference: the project key, the day and the minute, with a letter when the minute was taken (src/lib/shared/ref.ts). */
export const REFERENCE = /^[A-Z][A-Z0-9]*-\d{8}-\d{4}(?:-[a-z])?$/;
/** Names Windows keeps for devices, also with an extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
// eslint-disable-next-line no-control-regex -- control characters are exactly what a file name may not hold
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f\u007f]+/g;
// -- FUNCTIONS -- //
/** A name every system takes: no forbidden characters or device names, no dot or space at an end, not too long. */
export function safeName(raw, max = MAX_NAME) {
    const trim = (s) => s.replace(/^[\s.]+|[\s.]+$/g, '');
    let name = trim(raw.normalize('NFC').replace(FORBIDDEN, ' ').replace(/\s+/g, ' '));
    // Cut between whole characters, never inside one
    const letters = [...name].slice(0, max);
    // macOS and Linux count bytes, and one emoji is four of them
    while (Buffer.byteLength(letters.join('')) > MAX_BYTES)
        letters.pop();
    name = trim(letters.join(''));
    return RESERVED.test(name) ? `${name.replace(/\..*$/, '')} files` : name;
}
/** The project's name when nobody gave one: the main repository's folder, also from a worktree, else the working folder. */
export function projectFrom(cwd) {
    try {
        const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
            cwd,
            encoding: 'utf8',
            timeout: 3000,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
        const at = resolve(cwd, common);
        if (common)
            return basename(at) === '.git' ? basename(dirname(at)) : basename(at, '.git');
    }
    catch {
        /* No repository: the working folder names the project */
    }
    return basename(resolve(cwd));
}
/** The real folders in a folder. A link is not one: AFB never follows a link out of its folder. */
export function foldersIn(at) {
    try {
        return readdirSync(at, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.isSymbolicLink())
            .map((e) => e.name);
    }
    catch {
        return [];
    }
}
/** The folder of a plan, looked for in every project folder. When there are two, the oldest is the plan's folder. */
export function findPlanFolder(root, item) {
    const found = [];
    for (const project of foldersIn(root))
        for (const name of foldersIn(join(root, project))) {
            if (name !== item && !name.startsWith(`${item} `))
                continue;
            const path = join(root, project, name);
            try {
                found.push({ path, born: statSync(path).birthtimeMs });
            }
            catch {
                /* Gone meanwhile */
            }
        }
    found.sort((a, b) => a.born - b.born || (a.path < b.path ? -1 : 1));
    return found[0]?.path ?? null;
}
const day = (now) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
/** Finds or makes the folder of one piece of work and answers its path. */
export function workFolder(root, work, now = new Date()) {
    const item = work.item?.trim();
    if (item !== undefined && !REFERENCE.test(item))
        throw new Error('--item takes a plan reference such as PRJ-20261017-0520.');
    if (item) {
        const known = findPlanFolder(root, item);
        if (known)
            return known;
    }
    const wanted = safeName(work.project, MAX_PROJECT);
    if (!wanted)
        throw new Error('Name the project: --project <name>.');
    // A project folder that is there in other letter cases is the same project
    const project = foldersIn(root).find((x) => x.toLowerCase() === wanted.toLowerCase()) ?? wanted;
    const about = safeName((item ? work.title : work.topic) ?? '');
    if (!item && !about)
        throw new Error('Say what the work is: --item <plan reference>, or --topic "<short title>".');
    const made = join(root, project, [item ?? day(now), about].filter(Boolean).join(' '));
    mkdirSync(made, { recursive: true });
    if (!item)
        return made;
    // Another session can have made the plan's folder in the same moment under another title: the older one is used, and this one,
    // which is still empty, goes again. rmdir refuses a folder that holds anything
    const winner = findPlanFolder(root, item) ?? made;
    if (winner !== made)
        try {
            rmdirSync(made);
        }
        catch {
            /* Something was saved in it already: it stays */
        }
    return winner;
}
/** The folder for temporary files of a piece of work, with the marker a sweep looks for. */
export function tempFolder(work) {
    const at = join(work, TEMP_NAME);
    const marker = join(at, MARKER);
    const fresh = !existsSync(at);
    mkdirSync(at, { recursive: true });
    // A _temp folder somebody else made is not marked: it may hold files the person keeps
    if (fresh && !existsSync(marker))
        writeFileSync(marker, MARKER_TEXT);
    return at;
}
