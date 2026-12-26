// THE HOOKS KEEP THE AFB BROWSER CLEAN: WHAT ONE SESSION LEFT OPEN IS CLOSED BY THE NEXT HOOK OF ANY OTHER (AFB-20261226-0140)
// The browser code is never loaded here: two looks at the disk, and at most once in five minutes a `browser sweep` on its own. There is no
// process that stays: when every coding tool is quiet, what is left open waits for the next hook or browser command.
// IMPORTED DEP-MODULES
import { spawn } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// -- CONSTANTS -- //
export const SWEEP_EVERY_MS = 5 * 60_000;
// -- FUNCTIONS -- //
/** True when a browser was started and nobody looked for five minutes. The look is noted at once, so the next hook does not look too. */
export function sweepDue(home, now = Date.now()) {
    try {
        // The state file is there only while a browser runs, or after one that crashed
        if (!existsSync(join(home, 'state.json')))
            return false;
        const stamp = join(home, 'swept');
        if (existsSync(stamp) && now - statSync(stamp).mtimeMs < SWEEP_EVERY_MS)
            return false;
        writeFileSync(stamp, '', { mode: 0o600 });
        return true;
    }
    catch {
        return false;
    }
}
/** Starts the sweep on its own, with no window, so the hook stays quick. A failure never fails the hook. */
export function sweepBrowserWhenDue(home, program) {
    if (!sweepDue(home))
        return;
    try {
        const child = spawn(process.execPath, [program, 'browser', 'sweep'], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true
        });
        // A start that fails says so later, as an event, and an event nobody listens to would end the hook with an error
        child.on('error', () => undefined);
        child.unref();
    }
    catch {
        /* The next one tries again */
    }
}
