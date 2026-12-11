// THE COMMAND CHECK: A SHELL COMMAND THAT CERTAINLY HANGS IN A TOOL WITH NO TERMINAL IS REFUSED BEFORE IT RUNS (AFB-20261211-0608)
// Runs on this computer only, before a shell tool call, and never asks the board. A refusal names the fixed command, so the agent
// corrects itself at once instead of waiting forever; anything that only might go wrong is a warning. The command is split into
// simple commands with its quotes, here-documents and here-strings honoured, and only the first words of each are matched, so
// text inside a commit message, a search or a string never trips it. When the command cannot be read with certainty it is safe.
// A narrow exception to ADR-014 (hooks warn and ask, never block), decided in AFB-20261211-0608 ADR-1.
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
// IMPORTED MODULES
import { statusName } from './statusFile.js';
// -- CONSTANTS -- //
const REPEAT_WINDOW_MS = 15 * 60 * 1000;
const REPEAT_WARN_AT = 3;
const LOG_KEEP_MS = 24 * 60 * 60 * 1000;
const LOG_TRIM_BYTES = 64 * 1024;
/** Read-only looks that are run again on purpose. */
const READ_ONLY = /^(git (status|diff|log|show|branch)|ls|dir|pwd|cat|head|rg|grep|get-childitem|get-location|get-content(?!.*-wait))\b/i;
const FIX_BACKGROUND = 'Run it with run_in_background (or end it with & and send its output to a file), then read that output.';
/** Scripts that start a server or a watcher and do not end on their own. */
const SERVER_SCRIPT = /^(dev|dev:.+|preview|serve|start|watch)$/;
const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const KNOWN_BINS = new Set([
    'vitest',
    'jest',
    'vite',
    'tsc',
    'svelte-check',
    'nodemon',
    'next',
    'playwright'
]);
const LONG_SCRIPT = /^(check|test|test:.+|build|lint)$/;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'pwsh', 'powershell', 'powershell.exe', 'pwsh.exe']);
// -- FUNCTIONS -- //
/**
 * The simple commands of a command line, or null when its quotes do not close. Separators are ; && || | & and newlines;
 * quoted text stays one word (marked quoted), and the body of a here-document or a PowerShell here-string is skipped.
 */
export function splitCommand(raw) {
    // A line continuation (a backslash in a POSIX shell, a backtick in PowerShell) joins the next line to this one
    const src = raw.replace(/[\\`]\r?\n/g, ' ');
    const segs = [];
    let words = [];
    let quoted = [];
    let word = '';
    let inWord = false;
    let wasQuoted = false;
    const endWord = () => {
        if (inWord) {
            words.push(word);
            quoted.push(wasQuoted);
        }
        word = '';
        inWord = false;
        wasQuoted = false;
    };
    const endSeg = (piped = false, background = false) => {
        endWord();
        // An & with no words before it is the PowerShell call operator, never a background mark for the command before it
        if (words.length)
            segs.push({ words, quoted, piped, background });
        words = [];
        quoted = [];
    };
    const heredocs = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        // A PowerShell here-string: @' or @" at the end of a line, closed by '@ or "@ at the start of a line
        if (c === '@' &&
            (src[i + 1] === "'" || src[i + 1] === '"') &&
            /^\r?\n/.test(src.slice(i + 2))) {
            const close = src.indexOf(`\n${src[i + 1]}@`, i + 2);
            if (close < 0)
                return null;
            inWord = true;
            wasQuoted = true;
            i = close + 3;
            continue;
        }
        if (c === "'" || c === '"') {
            const close = src.indexOf(c, i + 1);
            if (close < 0)
                return null;
            word += src.slice(i + 1, close);
            inWord = true;
            wasQuoted = true;
            i = close + 1;
            continue;
        }
        if (c === '\\' && i + 1 < src.length && src[i + 1] !== '\n') {
            word += src[i + 1];
            inWord = true;
            i += 2;
            continue;
        }
        // A here-document: remember its end word; its body is skipped at the next newline
        if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
            const m = /^<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(src.slice(i));
            if (m) {
                endWord();
                heredocs.push(m[2]);
                i += m[0].length;
                continue;
            }
        }
        if (c === '\n') {
            endSeg();
            i++;
            // The bodies of the here-documents opened on this line, up to each end word on a line of its own
            for (const end of heredocs.splice(0)) {
                const rest = src.slice(i);
                const m = new RegExp(`(^|\\n)[\\t ]*${end}[\\t ]*(\\r?\\n|$)`).exec(rest);
                if (!m)
                    return null;
                i += m.index + m[0].length;
            }
            continue;
        }
        if (c === '&' && src[i + 1] === '&') {
            endSeg();
            i += 2;
            continue;
        }
        if (c === '|' && src[i + 1] === '|') {
            endSeg();
            i += 2;
            continue;
        }
        if (c === '|') {
            endSeg(true);
            i++;
            continue;
        }
        if (c === '&' && src[i + 1] !== '>' && src[i - 1] !== '>' && src[i - 1] !== '<') {
            endSeg(false, true);
            i++;
            continue;
        }
        // Brackets stay inside words (${VAR}, $(...), {a,b}, a PowerShell script block): splitting there cut flags off their command
        if (c === ';' || c === '\r') {
            endSeg();
            i++;
            continue;
        }
        if (c === ' ' || c === '\t') {
            endWord();
            i++;
            continue;
        }
        word += c;
        inWord = true;
        i++;
    }
    if (heredocs.length)
        return null;
    endSeg();
    return segs;
}
const lower = (w) => (w ?? '').toLowerCase();
const has = (args, ...flags) => args.some((a) => flags.includes(a));
/** A short flag group such as -am holds this letter. */
const shortHas = (args, letter) => args.some((a) => /^-[A-Za-z]+$/.test(a) && a.slice(1).includes(letter));
/** The program and its arguments of one simple command, with env prefixes, runners and wrappers taken off. */
function simplify(seg) {
    let w = seg.words.map((word, k) => ({ word, quoted: seg.quoted[k] }));
    const env = new Set();
    let background = seg.background;
    let timed = false;
    let inner = null;
    // Prefixes that only change how the program runs
    for (let guard = 0; guard < 8 && w.length; guard++) {
        const first = w[0].word;
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(first);
        // A quoted value (GIT_SEQUENCE_EDITOR="sed -i ...") is still a prefix
        if (m) {
            env.add(m[1]);
            w = w.slice(1);
        }
        else if (first === 'env' || first === 'exec' || first === 'command')
            w = w.slice(1);
        else if (first === 'nohup' || first === 'setsid') {
            background = true;
            w = w.slice(1);
        }
        else if (first === 'timeout') {
            timed = true;
            // timeout [-s SIG] [-k N] DURATION program ...
            let k = 1;
            while (k < w.length && w[k].word.startsWith('-'))
                k += /^-(s|k)$/.test(w[k].word) ? 2 : 1;
            w = w.slice(k + 1);
        }
        else if (/^cmd(\.exe)?$/i.test(first) && /^\/[ck]$/i.test(w[1]?.word ?? ''))
            w = w.slice(2);
        else if (lower(first) === 'start-process' || lower(first) === 'start-job') {
            background = true;
            w = w.slice(1);
        }
        else
            break;
    }
    // A shell given a command string: the string is checked as its own command line
    // (bash -c, bash -lc, powershell -Command, and cmd /c "..." whose whole command is one quoted word)
    if (w.length && SHELLS.has(lower(w[0].word))) {
        const k = w.findIndex((x, n) => n > 0 && /^(-[a-z]*c|-command|-commandwithargs)$/i.test(x.word));
        if (k > 0 && w[k + 1])
            inner = w[k + 1].word;
    }
    else if (w.length === 1 && w[0].quoted && /\s/.test(w[0].word))
        inner = w[0].word;
    let cmd = lower(w[0]?.word).replace(/\.(cmd|exe|ps1)$/, '');
    let rest = w.slice(1);
    let script = null;
    let pm = null;
    if (cmd === 'yarn' || cmd === 'npm' || cmd === 'pnpm' || cmd === 'bun') {
        pm = cmd;
        let sub = rest[0]?.word ?? '';
        if (sub === 'run' || sub === 'run-script') {
            rest = rest.slice(1);
            sub = rest[0]?.word ?? '';
        }
        else if (sub === 'exec' || sub === 'dlx' || sub === 'x') {
            rest = rest.slice(1);
            cmd = lower(rest[0]?.word);
            rest = rest.slice(1);
            sub = '';
        }
        if (sub) {
            if (KNOWN_BINS.has(sub))
                cmd = sub;
            else
                script = sub;
            rest = rest.slice(1);
        }
    }
    else if (RUNNERS.has(cmd)) {
        rest = rest.filter((x) => !/^(-y|--yes)$/.test(x.word));
        cmd = lower(rest[0]?.word);
        rest = rest.slice(1);
    }
    return {
        cmd,
        args: rest.map((x) => x.word),
        script,
        pm,
        env,
        background,
        timed,
        piped: seg.piped,
        raw: w,
        inner
    };
}
/** Why one simple command certainly blocks in a tool with no terminal, or null. */
function blocker(s, call, outerFree = false) {
    // The background or time limit of a wrapper (nohup bash -c "...", timeout 60 bash -c "...") covers the command inside it
    const free = outerFree || s.background || call.background || s.timed || call.timeout;
    const { cmd, args } = s;
    // PowerShell prompts wait for a line that never comes. Only a word in command position counts (the first word, or the one
    // after an assignment), so a search for the word (rg Read-Host, Get-Help Get-Credential) runs
    for (let n = 0; n < s.raw.length; n++) {
        const x = s.raw[n];
        const prev = n > 0 ? s.raw[n - 1].word : null;
        const called = n === 0 || (prev !== null && prev.endsWith('='));
        if (called && !x.quoted && /^(\$?\()?(read-host|get-credential|out-gridview)\)?$/i.test(x.word))
            return `${x.word.replace(/^\$?\(|\)$/g, '')} waits for input that never comes here. Pass the value as an argument or a variable instead.`;
    }
    // The call's own arguments are quoted and join the word ($Host.UI.PromptForChoice("a", ...)), so a quoted mark is no sign here
    if (s.raw.some((x) => /^\$host\.ui\.(promptforchoice|readline)/i.test(x.word)))
        return '$Host.UI prompts wait for input that never comes here. Decide the value in the script instead.';
    if (cmd === 'pause' || cmd === 'choice')
        return `${cmd} waits for a key that never comes here. Leave it out.`;
    if (cmd === 'git') {
        // git [global options] subcommand ...
        let k = 0;
        while (k < args.length && args[k].startsWith('-'))
            k += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[k]) ? 2 : 1;
        const sub = args[k];
        const opts = args.slice(k + 1);
        // An editor named for the todo list (an env prefix, $env: in PowerShell, or git -c sequence.editor=) answers it
        const editorSet = /GIT_SEQUENCE_EDITOR|sequence\.editor=|core\.editor=|GIT_EDITOR/i.test(call.command);
        if (sub === 'rebase' && (has(opts, '-i', '--interactive') || shortHas(opts, 'i')) && !editorSet)
            return 'git rebase -i opens an editor that never closes here. Use a plain git rebase, or name an editor that writes the todo list: GIT_SEQUENCE_EDITOR=<command> git rebase -i (in PowerShell $env:GIT_SEQUENCE_EDITOR=<command>), or git -c sequence.editor=<command> rebase -i.';
        // -i is interactive for add only (for commit it is --include); -p is a patch prompt for all of these
        const interactive = (sub === 'add' && (has(opts, '-i', '--interactive') || shortHas(opts, 'i'))) ||
            (['add', 'checkout', 'reset', 'stash', 'restore', 'commit'].includes(sub ?? '') &&
                (has(opts, '-p', '--patch') || shortHas(opts, 'p')));
        if (interactive)
            return `git ${sub} ${opts.find((o) => /^-/.test(o) && /(^-[A-Za-z]*[ip][A-Za-z]*$|^--(interactive|patch)$)/.test(o))} asks questions that never get an answer here. Name the files instead (git ${sub} <path>).`;
        return null;
    }
    if (free)
        return null;
    if (s.script && SERVER_SCRIPT.test(s.script))
        return `${s.pm} ${s.script} starts a process that does not end, so this call would never return. ${FIX_BACKGROUND}`;
    if (cmd === 'vite' &&
        !['build', 'optimize'].includes(args[0] ?? '') &&
        !has(args, '--help', '-h', '--version', '-v'))
        return `vite ${args[0] ?? ''} starts a server that does not end. ${FIX_BACKGROUND}`.replace('  ', ' ');
    if (cmd === 'next' && (args[0] === 'dev' || args[0] === 'start'))
        return `next ${args[0]} starts a server that does not end. ${FIX_BACKGROUND}`;
    if (cmd === 'nodemon')
        return `nodemon watches forever. ${FIX_BACKGROUND}`;
    if (cmd === 'watch')
        return 'watch repeats forever. Run the command once instead.';
    const watching = args.find((a) => /^(--watch|--watchAll|--watch=true|--watchAll=true)$/.test(a));
    if (watching)
        return `${cmd} ${watching} watches forever. Leave ${watching} out, or ${FIX_BACKGROUND.toLowerCase()}`;
    if (cmd === 'tsc' && has(args, '-w'))
        return 'tsc -w watches forever. Leave -w out.';
    if (!s.piped) {
        if (cmd === 'tail' && (shortHas(args, 'f') || shortHas(args, 'F') || has(args, '--follow')))
            return 'tail -f follows the file forever. Use tail -n 100 <file> to read its end.';
        if (cmd === 'get-content' && args.some((a) => /^-wait$/i.test(a)))
            return 'Get-Content -Wait follows the file forever. Use Get-Content <file> -Tail 100.';
        // Only the options after logs count: docker compose -f <file> names a compose file
        const logArgs = cmd === 'journalctl'
            ? args
            : ['docker', 'docker-compose', 'kubectl'].includes(cmd) && args.includes('logs')
                ? args.slice(args.indexOf('logs') + 1)
                : [];
        if (has(logArgs, '-f', '--follow') || shortHas(logArgs, 'f'))
            return `${cmd} logs -f follows forever. Leave -f out and add --tail 100.`;
    }
    if ((cmd === 'docker' && args[0] === 'compose' && args[1] === 'up') ||
        (cmd === 'docker-compose' && args[0] === 'up')) {
        const after = cmd === 'docker' ? args.slice(2) : args.slice(1);
        if (!has(after, '-d', '--detach', '--abort-on-container-exit', '--exit-code-from', '--wait'))
            return 'docker compose up without -d keeps running in the foreground. Use docker compose up -d.';
    }
    return null;
}
/** What one simple command might get wrong, as warning lines. */
function warnings(s, call, yarnRepo) {
    const out = [];
    const { cmd, args } = s;
    // vitest watches only when a terminal is attached and CI is unset, so with no terminal it usually ends: a warning, not a refusal
    if (cmd === 'vitest') {
        const once = ['run', 'list', 'bench'].includes(args[0] ?? '') ||
            has(args, '--run', '--watch=false', '--no-watch', '--help', '-h', '--version', '-v') ||
            s.env.has('CI');
        if (!once)
            out.push(`vitest without run may watch for changes and never end. Use: vitest run ${args.filter((a) => a !== 'related').join(' ')}`.trimEnd() +
                (args[0] === 'related' ? ` (or vitest related --run ${args.slice(1).join(' ')})` : ''));
    }
    if (['less', 'more', 'vim', 'vi', 'nano', 'emacs', 'man', 'top', 'htop'].includes(cmd))
        out.push(`${cmd} is interactive; with no terminal it may print and end or wait. Use cat, head, rg or an edit tool instead.`);
    if (cmd === 'git') {
        let k = 0;
        while (k < args.length && args[k].startsWith('-'))
            k += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[k]) ? 2 : 1;
        const opts = args.slice(k + 1);
        const msg = has(opts, '-F', '-C', '--no-edit', '--file', '--reuse-message', '--fixup', '--allow-empty-message') ||
            opts.some((o) => /^--(message|file|reuse-message|fixup)=/.test(o)) ||
            shortHas(opts, 'm');
        if (args[k] === 'commit' && !msg && !s.env.has('GIT_EDITOR'))
            out.push('git commit with no message may open an editor. Pass the message with -m or -F <file>.');
    }
    if (yarnRepo &&
        (s.pm === 'npm' || s.pm === 'pnpm' || (cmd && s.raw[0] && RUNNERS.has(lower(s.raw[0].word)))))
        out.push('This repo uses Yarn (yarn.lock): use yarn instead of npm, pnpm or npx.');
    const long = (s.script && LONG_SCRIPT.test(s.script)) ||
        cmd === 'svelte-check' ||
        (cmd === 'tsc' && !has(args, '-w'));
    if (long && !s.background && !call.background && !s.timed && !call.timeout)
        out.push('This can take minutes: give the call an explicit timeout, or run it in the background and wait for its notice without polling.');
    return out;
}
/** The verdict on a shell call, with no file access: a refusal for a certain hang, else warnings, else nothing. */
export function checkCommand(call, opts = {}) {
    try {
        const segs = splitCommand(call.command);
        if (!segs)
            return {};
        const warns = [];
        const all = (list, depth, outerFree) => {
            for (const seg of list) {
                const s = simplify(seg);
                const why = blocker(s, call, outerFree);
                if (why)
                    return why;
                warns.push(...warnings(s, call, opts.yarnRepo === true));
                if (s.inner && depth < 2) {
                    const inner = splitCommand(s.inner);
                    if (inner) {
                        const deeper = all(inner, depth + 1, outerFree || s.background || s.timed);
                        if (deeper)
                            return deeper;
                    }
                }
            }
            return null;
        };
        const deny = all(segs, 0, false);
        if (deny)
            return { deny: `Refused by the agent-flow-board command check: ${deny}` };
        const unique = [...new Set(warns)];
        return unique.length ? { warn: unique.join(' ') } : {};
    }
    catch {
        return {};
    }
}
/** The command as the repeat counter compares it: one line, spaces folded. */
export function normalCommand(command) {
    return command.replace(/\s+/g, ' ').trim();
}
/**
 * Counts this command in the conversation's own log (one appended line per call, the hash and the time, never the text) and
 * answers how many times it ran in the last 15 minutes, this call included. Logs older than a day are removed. Never throws.
 */
export function countRepeat(dir, conversation, command, now = Date.now()) {
    try {
        const name = statusName(conversation);
        if (!name)
            return 0;
        const file = join(dir, `${name}.log`);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        if (!existsSync(file))
            for (const f of readdirSync(dir)) {
                const p = join(dir, f);
                try {
                    if (now - statSync(p).mtimeMs > LOG_KEEP_MS)
                        rmSync(p, { force: true });
                }
                catch {
                    /* A log that vanished meanwhile is gone, which is the point */
                }
            }
        const hash = createHash('sha256').update(normalCommand(command)).digest('hex').slice(0, 16);
        appendFileSync(file, `${hash} ${now}\n`, { mode: 0o600 });
        let n = 0;
        const text = readFileSync(file, 'utf8');
        const recent = [];
        for (const line of text.split('\n')) {
            const [h, t] = line.split(' ');
            const fresh = now - Number(t) <= REPEAT_WINDOW_MS;
            if (fresh)
                recent.push(line);
            if (h === hash && fresh)
                n++;
        }
        // A long conversation's log is cut back to its last 15 minutes, so it never grows without end
        if (text.length > LOG_TRIM_BYTES)
            writeFileSync(file, recent.join('\n') + '\n', { mode: 0o600 });
        return n;
    }
    catch {
        return 0;
    }
}
/**
 * The whole answer of the command check for one shell call: the verdict, a lock file look for Yarn, and the repeat warning. The
 * repeat is counted only for a command that is not refused, so a refused one does not count against the corrected one.
 */
export function commandAnswer(call, o) {
    try {
        const yarnRepo = Boolean(o.cwd && existsSync(join(o.cwd, 'yarn.lock')));
        const verdict = checkCommand(call, { yarnRepo });
        if (verdict.deny || !o.logDir)
            return verdict;
        // A read-only look (git status, ls, rg) is run again on purpose and never counted
        if (READ_ONLY.test(normalCommand(call.command)))
            return verdict;
        const n = countRepeat(o.logDir, o.conversation, call.command, o.now);
        // Said on the third run and every second run after it, so a legitimate rerun is not told the same thing every time
        if (n < REPEAT_WARN_AT || (n - REPEAT_WARN_AT) % 2 !== 0)
            return verdict;
        const repeat = `This exact command ran ${n - 1} times in the last 15 minutes. If it failed or hung before, change the approach (another command, a fix, related_plans with the error) instead of running it again.`;
        return { warn: [verdict.warn, repeat].filter(Boolean).join(' ') };
    }
    catch {
        return {};
    }
}
