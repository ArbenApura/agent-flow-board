// THE CLEANUP OF TEMPORARY FILES: ONLY WHAT IS IN A _temp FOLDER AFB MADE, INSIDE THE AFB FOLDER, AND OLD ENOUGH (AFB-20261227-0707)
// Finished files are never looked at. A link is never followed and never moved. When anything about a file cannot be read, it stays.
// IMPORTED DEP-MODULES
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// IMPORTED MODULES
import { realOf } from './places.js';
import { toTrash } from './trash.js';
import { foldersIn, MARKER, TEMP_NAME } from './workFolder.js';
// -- CONSTANTS -- //
const DAY_MS = 24 * 60 * 60 * 1000;
const STAMP = 'files-swept';
// -- FUNCTIONS -- //
/**
 * The size of a file or a whole folder and its longest path, when nothing in it is newer than `before`, else null. The age is the newest
 * of changed, arrived and made: a copied or unzipped file keeps its old "changed" time, and it is not old when it arrived today.
 */
export function oldEntry(path, before) {
    const s = lstatSync(path);
    if (Math.max(s.mtimeMs, s.ctimeMs, s.birthtimeMs) > before)
        return null;
    if (!s.isDirectory())
        return { size: s.size, longest: path.length };
    const all = { size: 0, longest: path.length };
    for (const name of readdirSync(path)) {
        const part = oldEntry(join(path, name), before);
        if (part === null)
            return null;
        all.size += part.size;
        all.longest = Math.max(all.longest, part.longest);
    }
    return all;
}
/** What a folder holds, or nothing when it cannot be read: one such folder never stops the rest. */
function entriesOf(at) {
    try {
        return readdirSync(at, { withFileTypes: true });
    }
    catch {
        return [];
    }
}
/** What is due in one AFB folder: each file or folder directly in a marked _temp folder, taken as a whole. */
export function dueIn(root, keepDays, now = Date.now()) {
    const due = [];
    const real = realOf(root);
    if (!real)
        return due;
    const before = now - keepDays * DAY_MS;
    for (const project of foldersIn(real))
        for (const work of foldersIn(join(real, project))) {
            const at = join(real, project, work);
            if (!foldersIn(at).includes(TEMP_NAME))
                continue;
            const temp = join(at, TEMP_NAME);
            if (!lstatSync(join(temp, MARKER), { throwIfNoEntry: false })?.isFile())
                continue;
            for (const entry of entriesOf(temp)) {
                if (entry.name === MARKER || entry.isSymbolicLink())
                    continue;
                const path = join(temp, entry.name);
                try {
                    const old = oldEntry(path, before);
                    if (old)
                        due.push({ path, ...old });
                }
                catch {
                    /* In use or not readable: it stays */
                }
            }
        }
    return due;
}
/** Cleans the AFB folder and the ones used before it. With `dryRun` it only says what is due. */
export function sweepFiles(settings, o = {}) {
    const due = [settings.root, ...settings.previous].flatMap((root) => {
        try {
            return dueIn(root, settings.keepDays, o.now);
        }
        catch {
            return [];
        }
    });
    if (o.dryRun)
        return { moved: [], kept: due.map(({ path }) => ({ path, reason: 'dry run' })) };
    const done = (o.trash ?? toTrash)(due);
    return {
        moved: done.filter((x) => x.ok).map((x) => x.path),
        kept: done
            .filter((x) => !x.ok)
            .map((x) => ({ path: x.path, reason: x.reason ?? 'it was not taken' }))
    };
}
/** True once a day. The look is noted at once, so another session does not start a second one. */
export function filesSweepDue(dir, now = Date.now()) {
    try {
        const stamp = join(dir, STAMP);
        if (existsSync(stamp) && now - statSync(stamp).mtimeMs < DAY_MS)
            return false;
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(stamp, '', { mode: 0o600 });
        return true;
    }
    catch {
        return false;
    }
}
/** Starts the cleanup on its own, with no window, so what called it stays quick. Nothing stays running and a failure is silent. */
export function sweepFilesWhenDue(dir, program) {
    if (!filesSweepDue(dir))
        return;
    try {
        const child = spawn(process.execPath, [program, 'files', 'sweep'], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true
        });
        child.on('error', () => undefined);
        child.unref();
    }
    catch {
        /* The next day tries again */
    }
}
