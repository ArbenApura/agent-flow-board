// WHICH FILES AND FOLDERS A SHELL COMMAND WOULD MAKE, READ FROM ITS TEXT AND NEVER RUN (AFB-20261227-0707)
// A reader of its own, apart from the command check: it has to keep the backslashes of PowerShell paths, know single from double quotes
// and see redirects. It understands the plain forms (mkdir, copy, move, a redirect, a variable set to a plain text, cd). A word it cannot
// read with certainty (a command inside it, a wildcard, an unknown variable) has no value and names no target.
// IMPORTED DEP-MODULES
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
// IMPORTED MODULES
import { pathOf } from '../files/places.js';
// -- CONSTANTS -- //
const MAX_LENGTH = 100_000;
const MAX_GROUPS = 8;
/** Stands for a part of a word that cannot be known. */
const UNKNOWN = '\u0000';
const SHELL_WORDS = new Set([
    '{',
    'then',
    'do',
    'else',
    'elif',
    'if',
    'while',
    '!',
    'time',
    'sudo',
    'command',
    'env'
]);
const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh']);
const POWER_SHELLS = new Set(['powershell', 'pwsh']);
/** PowerShell parameters that name the target, and for each command where a target stands without a name. */
const PS_COMMANDS = {
    'new-item': { names: ['path'], at: 0 },
    ni: { names: ['path'], at: 0 },
    mkdir: { names: ['path'], at: 0 },
    md: { names: ['path'], at: 0 },
    'out-file': { names: ['filepath', 'literalpath'], at: 0 },
    'set-content': { names: ['path', 'literalpath'], at: 0 },
    'add-content': { names: ['path', 'literalpath'], at: 0 },
    sc: { names: ['path', 'literalpath'], at: 0 },
    ac: { names: ['path', 'literalpath'], at: 0 },
    'tee-object': { names: ['filepath', 'literalpath'], at: 0 },
    tee: { names: ['filepath', 'literalpath'], at: 0 },
    'export-csv': { names: ['path', 'literalpath'], at: 0 },
    'export-clixml': { names: ['path', 'literalpath'], at: 0 },
    'invoke-webrequest': { names: ['outfile'], at: -1 },
    iwr: { names: ['outfile'], at: -1 },
    'invoke-restmethod': { names: ['outfile'], at: -1 },
    irm: { names: ['outfile'], at: -1 },
    'expand-archive': { names: ['destinationpath'], at: 1 },
    'compress-archive': { names: ['destinationpath'], at: 1 }
};
const PS_COPY = new Set(['copy-item', 'copy', 'cp', 'cpi', 'move-item', 'move', 'mv', 'mi']);
/** Switches take no value, so the word after them is not theirs. */
const PS_SWITCHES = new Set([
    'force',
    'recurse',
    'append',
    'nonewline',
    'noclobber',
    'passthru',
    'verbose',
    'confirm',
    'whatif',
    'notypeinformation',
    'usebasicparsing',
    'update',
    'asbytestream'
]);
// -- FUNCTIONS -- //
/** Where the body of a here-document that starts at `i` ends, just after its end word, or -1. */
function bodyEnd(src, i, doc) {
    const m = new RegExp(`(^|\\n)${doc.tabs ? '\\t*' : ''}${doc.end}\\r?(?=\\n|$)`).exec(src.slice(i));
    return m ? i + m.index + m[0].length : -1;
}
/** The mark that opens a here-document at `i`, or null. */
function hereDoc(src, i) {
    const m = /^<<(-?)[ \t]*(?:(['"])([A-Za-z_]\w*)\2|\\?([A-Za-z_]\w*))/.exec(src.slice(i, i + 200));
    return m ? { length: m[0].length, end: m[3] ?? m[4], tabs: m[1] === '-' } : null;
}
/**
 * The end of a bracket group that opens at `i`, or -1. Its quotes, escapes and here-documents are honoured: a commit message written as
 * "$(cat <<'EOF' ...)" may hold any bracket or quote.
 */
function closing(src, i, kind) {
    const ps = kind === 'powershell';
    const docs = [];
    let depth = 0;
    let k = i;
    while (k < src.length) {
        const c = src[k];
        if (c === (ps ? '`' : '\\'))
            k += 2;
        else if (c === "'") {
            k = src.indexOf("'", k + 1);
            if (k < 0)
                return -1;
            k++;
        }
        else if (c === '"') {
            k++;
            while (k < src.length && src[k] !== '"') {
                if (src[k] === (ps ? '`' : '\\'))
                    k += 2;
                else if (src[k] === '$' && src[k + 1] === '(') {
                    const end = closing(src, k + 1, kind);
                    if (end < 0)
                        return -1;
                    k = end + 1;
                }
                else
                    k++;
            }
            if (k >= src.length)
                return -1;
            k++;
        }
        else if (!ps && c === '<' && src[k + 1] === '<' && src[k + 2] !== '<') {
            const doc = hereDoc(src, k);
            if (doc)
                docs.push(doc);
            k += doc ? doc.length : 2;
        }
        else if (c === '\n' && docs.length) {
            for (const doc of docs.splice(0)) {
                const end = bodyEnd(src, k + 1, doc);
                if (end < 0)
                    return -1;
                k = end;
            }
        }
        else {
            if (c === '(')
                depth++;
            else if (c === ')' && --depth === 0)
                return k;
            k++;
        }
    }
    return -1;
}
/** The words and marks of a command text, or null when a quote or a group does not close. */
function tokens(src, kind) {
    const out = [];
    const ps = kind === 'powershell';
    const escape = ps ? '`' : '\\';
    let word = [];
    const add = (text, quote) => {
        const last = word.at(-1);
        if (last?.quote === quote)
            last.text += text;
        else
            word.push({ text, quote });
    };
    const endWord = () => {
        if (word.length)
            out.push({ word });
        word = [];
    };
    const mark = (m) => {
        endWord();
        out.push({ mark: m });
    };
    const heredocs = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        const next = src[i + 1] ?? '';
        if (c === escape && next) {
            // The mark at the end of a line joins the next one to it
            if (next === '\n')
                i += 2;
            else if (next === '\r' && src[i + 2] === '\n')
                i += 3;
            else {
                add(next, 'hard');
                i += 2;
            }
        }
        else if (ps &&
            c === '@' &&
            (next === "'" || next === '"') &&
            /^\r?\n/.test(src.slice(i + 2))) {
            // A PowerShell here-string is content, never a path
            const close = src.indexOf(`\n${next}@`, i + 2);
            if (close < 0)
                return null;
            add(UNKNOWN, 'hard');
            i = close + 3;
        }
        else if (c === "'") {
            let text = '';
            let k = i + 1;
            for (;;) {
                const close = src.indexOf("'", k);
                if (close < 0)
                    return null;
                text += src.slice(k, close);
                k = close + 1;
                // Two quotes inside a PowerShell text are one quote
                if (!ps || src[k] !== "'")
                    break;
                text += "'";
                k++;
            }
            add(text, 'hard');
            i = k;
        }
        else if (c === '"') {
            let k = i + 1;
            add('', 'soft');
            for (;;) {
                if (k >= src.length)
                    return null;
                const d = src[k];
                if (d === '"') {
                    if (!ps || src[k + 1] !== '"')
                        break;
                    add('"', 'hard');
                    k += 2;
                }
                else if (d === escape && (ps || /["$`\\\n]/.test(src[k + 1] ?? ''))) {
                    if (src[k + 1] !== '\n')
                        add(src[k + 1] ?? '', 'hard');
                    k += 2;
                }
                else if (d === '$' && src[k + 1] === '(') {
                    const close = closing(src, k + 1, kind);
                    if (close < 0)
                        return null;
                    add(UNKNOWN, 'hard');
                    k = close + 1;
                }
                else {
                    add(!ps && d === '`' ? UNKNOWN : d, 'soft');
                    k++;
                }
            }
            i = k + 1;
        }
        else if (c === '$' && next === '(') {
            const close = closing(src, i + 1, kind);
            if (close < 0)
                return null;
            add(UNKNOWN, 'hard');
            i = close + 1;
        }
        else if (!ps && c === '`') {
            const close = src.indexOf('`', i + 1);
            if (close < 0)
                return null;
            add(UNKNOWN, 'hard');
            i = close + 1;
        }
        else if (ps && c === '<' && next === '#') {
            // A block comment
            const end = src.indexOf('#>', i + 2);
            if (end < 0)
                return null;
            i = end + 2;
        }
        else if (!ps && !word.length && /^(?:\[\[\s|\(\()/.test(src.slice(i, i + 3))) {
            // [[ a > b ]] and (( a > b )) compare: their > is not a redirect
            const test = c === '[';
            const end = test ? src.indexOf(']]', i) : closing(src, i, kind);
            if (end < 0)
                return null;
            add(UNKNOWN, 'hard');
            i = end + (test ? 2 : 1);
        }
        else if (c === '#' && !word.length) {
            // A comment runs to the end of the line, whatever quotes it holds
            const end = src.indexOf('\n', i);
            i = end < 0 ? src.length : end;
        }
        else if (!ps && c === '<' && next === '<' && src[i + 2] !== '<') {
            const doc = hereDoc(src, i);
            if (!doc)
                return null;
            endWord();
            heredocs.push(doc);
            i += doc.length;
        }
        else if (c === '\n') {
            mark('end');
            i++;
            for (const doc of heredocs.splice(0)) {
                const end = bodyEnd(src, i, doc);
                if (end < 0)
                    return null;
                i = end + 1;
            }
        }
        else if (c === '>') {
            // The 2 of 2> belongs to the redirect, and 2>&1 or >&2 writes no file
            const last = word.at(-1);
            if (word.length === 1 && last?.quote === 'raw' && /^[\d*&]$/.test(last.text))
                word = [];
            endWord();
            i += next === '>' ? 2 : 1;
            if (!ps && src[i] === '|')
                i++;
            const same = /^&[\d-]/.exec(src.slice(i));
            if (same)
                i += same[0].length;
            else {
                if (src[i] === '&')
                    i++;
                out.push({ mark: 'to' });
            }
        }
        else if (c === '&' && next === '>' && !ps)
            i++;
        else if (c === ';' || c === '|' || c === '&' || c === '\r') {
            mark('end');
            i++;
        }
        else if (c === '(') {
            if (!ps && !word.length) {
                mark('open');
                i++;
            }
            else {
                // (Join-Path ...), @(...), a call: what comes out is not known
                const close = closing(src, i, kind);
                if (close < 0)
                    return null;
                // [void](New-Item ...) still makes the folder
                if (ps)
                    out.push({ inner: src.slice(i + 1, close) });
                add(UNKNOWN, 'hard');
                i = close + 1;
            }
        }
        else if (c === ')') {
            mark('close');
            i++;
        }
        else if (ps && (c === '{' || c === '}')) {
            mark('end');
            i++;
        }
        else if (c === ' ' || c === '\t' || (ps && c === ',')) {
            endWord();
            i++;
        }
        else {
            add(c, 'raw');
            i++;
        }
    }
    if (heredocs.length)
        return null;
    mark('end');
    return out;
}
/** Reads the targets of one command text. Answers full paths of this system; an empty list when nothing is certain. */
export function shellTargets(command, c, depth = 0) {
    if (command.length > MAX_LENGTH)
        return [];
    const platform = c.platform ?? process.platform;
    const p = pathOf(platform);
    const ps = c.kind === 'powershell';
    const isFolder = c.isFolder ??
        ((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true);
    // The one method call agents use for these folders, as the text it stands for
    const known = {
        desktop: c.desktop,
        desktopdirectory: c.desktop,
        mydocuments: c.documents,
        personal: c.documents,
        userprofile: c.home
    };
    const src = ps
        ? command.replace(/\[(?:System\.)?Environment\]::GetFolderPath\(\s*(['"])(\w+)\1\s*\)/gi, (all, _q, name) => {
            const at = known[name.toLowerCase()];
            return at ? `'${at.replace(/'/g, "''")}'` : all;
        })
        : command;
    const list = tokens(src, c.kind);
    if (!list)
        return [];
    const found = [];
    const shell = { vars: new Map(), cwd: c.cwd ?? null };
    const variable = (name) => {
        const key = ps ? name.toLowerCase() : name;
        if (shell.vars.has(key))
            return shell.vars.get(key) ?? null;
        const at = key.replace(/^env:/i, '').toUpperCase();
        if (at === 'HOME' || (at === 'USERPROFILE' && platform === 'win32'))
            return c.home;
        if (at === 'PWD')
            return shell.cwd;
        if (at === 'TEMP' || at === 'TMP' || at === 'TMPDIR')
            return c.temp ?? tmpdir();
        return null;
    };
    /** The text of a word, or null when a part of it is not known. */
    const value = (word) => {
        let text = '';
        for (const [k, piece] of word.entries()) {
            if (piece.text.includes(UNKNOWN))
                return null;
            if (piece.quote === 'hard') {
                text += piece.text;
                continue;
            }
            let part = piece.text;
            if (piece.quote === 'raw') {
                if (k === 0 && /^~(?=$|[\\/])/.test(part))
                    part = c.home + part.slice(1);
                // {a,b} makes several targets with one beginning: the first one stands for them. A wildcard names files that are there
                if (!ps)
                    part = part.replace(/(^|[^$]){([^{},]*),[^{}]*}/g, '$1$2');
                if (/[*?]/.test(part))
                    return null;
            }
            let sure = true;
            part = part.replace(/\$(?:\{([^}]*)\}|((?:env:)?[A-Za-z_]\w*)|(.?))/gi, (_all, braced, plain) => {
                const name = braced ?? plain;
                const got = name && /^(?:env:)?[A-Za-z_]\w*$/i.test(name) ? variable(name) : null;
                if (got === null)
                    sure = false;
                return got ?? '';
            });
            if (!sure)
                return null;
            text += part;
        }
        return text;
    };
    /** A path as this system writes it, or null. Git Bash writes C:\x as /c/x. */
    const full = (text) => {
        if (!text)
            return null;
        let at = text;
        if (platform === 'win32') {
            const drive = /^\/([A-Za-z])(?=\/|$)(.*)$/s.exec(at);
            if (drive)
                at = `${drive[1].toUpperCase()}:${drive[2] || '\\'}`;
            else if (/^\/tmp(?=\/|$)/.test(at))
                at = (c.temp ?? tmpdir()) + at.slice(4);
            else if (at.startsWith('/'))
                return null;
            // C:x means "x in the folder this drive is in", which is not known here
            if (/^[A-Za-z]:(?![\\/])/.test(at))
                return null;
        }
        if (!p.isAbsolute(at)) {
            if (!shell.cwd || !p.isAbsolute(shell.cwd))
                return null;
            at = p.join(shell.cwd, at);
        }
        at = p.normalize(at);
        return at.length > p.parse(at).root.length ? at.replace(/[\\/]+$/, '') : at;
    };
    const target = (path) => {
        if (path)
            found.push(path);
    };
    /** A copy or a move: into a folder that is there, each source keeps its name; else the last word is the new name. */
    const into = (sources, text) => {
        const to = full(text);
        if (!to)
            return;
        if (!isFolder(to))
            return target(to);
        for (const s of sources) {
            const name = s && p.basename(s.replace(/[\\/]+$/, ''));
            if (name && name !== '.' && name !== '..')
                target(p.join(to, name));
        }
    };
    const posixRun = (cmd, args) => {
        const plain = [];
        const options = new Map();
        const takes = {
            mkdir: /^(-m|--mode)$/,
            touch: /^(-d|-t|-r|--date|--reference)$/,
            cp: /^(-t|-S|--target-directory|--suffix)$/,
            mv: /^(-t|-S|--target-directory|--suffix)$/,
            curl: /^(-[A-Za-z]*[oHdXuAeFbT]|--(output|header|data|data-raw|request|user|form|cookie|user-agent))$/,
            wget: /^(-[OPo]|--(output-document|directory-prefix|header))$/,
            unzip: /^-d$/,
            tee: /^$/
        };
        let only = false;
        for (let k = 0; k < args.length; k++) {
            const a = args[k];
            if (!only && a === '--')
                only = true;
            else if (!only && a && /^-./.test(a)) {
                const eq = /^(--[a-z-]+)=(.*)$/s.exec(a);
                if (eq)
                    options.set(eq[1], eq[2]);
                else if (takes[cmd]?.test(a))
                    options.set(a, args[++k] ?? null);
            }
            else
                plain.push(a);
        }
        if (cmd === 'mkdir' || cmd === 'touch' || cmd === 'tee')
            for (const a of plain)
                target(full(a));
        else if (cmd === 'cp' || cmd === 'mv') {
            const named = options.get('-t') ?? options.get('--target-directory');
            if (named)
                into(plain, named);
            else if (plain.length > 1)
                into(plain.slice(0, -1), plain.at(-1) ?? null);
        }
        else if (cmd === 'curl') {
            for (const [name, v] of options)
                if (/^-[A-Za-z]*o$|^--output$/.test(name))
                    target(full(v));
        }
        else if (cmd === 'wget')
            target(full(options.get('-O') ?? options.get('--output-document') ?? null));
        else if (cmd === 'unzip')
            target(full(options.get('-d') ?? null));
    };
    const psRun = (cmd, words) => {
        const named = new Map();
        const plain = [];
        for (let k = 0; k < words.length; k++) {
            const first = words[k][0];
            const m = first.quote === 'raw' ? /^-([A-Za-z]+)(:?)$/.exec(first.text) : null;
            if (!m)
                plain.push(value(words[k]));
            else if (!PS_SWITCHES.has(m[1].toLowerCase()))
                named.set(m[1].toLowerCase(), words[k + 1] ? value(words[++k]) : null);
        }
        if (PS_COPY.has(cmd)) {
            const path = named.has('path') || named.has('literalpath');
            const from = path
                ? [named.get('path') ?? named.get('literalpath') ?? null]
                : [plain[0] ?? null];
            into(from, named.get('destination') ?? plain[path ? 0 : 1] ?? null);
            return;
        }
        const how = PS_COMMANDS[cmd];
        if (!how)
            return;
        const name = how.names.find((n) => named.has(n));
        // Set-Content and its like take the path first, also when the content comes by name
        const at = name ? (named.get(name) ?? null) : how.at < 0 ? null : (plain[how.at] ?? null);
        const inside = cmd === 'new-item' || cmd === 'ni' ? named.get('name') : undefined;
        if (inside === undefined)
            return target(full(at));
        if (inside === null)
            return;
        const folder = name || plain.length ? full(at) : shell.cwd;
        if (folder)
            target(p.join(folder, inside));
    };
    const run = (words) => {
        let w = words;
        // Variables set to a plain text: D="..." in a POSIX shell, $D = "..." in PowerShell
        if (ps) {
            const first = w[0]?.[0];
            const m = first?.quote === 'raw' ? /^\$([A-Za-z_]\w*)(=?)(.*)$/s.exec(first.text) : null;
            if (m && (m[2] || (w[1]?.length === 1 && w[1][0].text === '='))) {
                const rest = m[3] ? [{ text: m[3], quote: 'raw' }] : [];
                const glued = [...rest, ...w[0].slice(1)];
                const right = m[2] ? (glued.length ? [glued, ...w.slice(1)] : w.slice(1)) : w.slice(2);
                const start = right[0]?.length === 1 && right[0][0].quote === 'raw' ? right[0][0].text : '';
                const cmd = start.toLowerCase();
                shell.vars.set(m[1].toLowerCase(), right.length === 1 ? value(right[0]) : null);
                // $null = New-Item ... keeps the output quiet and still makes the folder
                if (!(cmd in PS_COMMANDS) && !PS_COPY.has(cmd))
                    return;
                w = right;
            }
        }
        else
            for (;;) {
                const first = w[0]?.[0];
                const m = first?.quote === 'raw' ? /^([A-Za-z_]\w*)=(.*)$/s.exec(first.text) : null;
                if (m) {
                    const rest = m[2] ? [{ text: m[2], quote: 'raw' }] : [];
                    const said = [...rest, ...w[0].slice(1)];
                    shell.vars.set(m[1], said.length ? value(said) : '');
                    w = w.slice(1);
                }
                else if (first?.quote === 'raw' && w[0].length === 1 && first.text === 'export')
                    w = w.slice(1);
                else if (first?.quote === 'raw' && w[0].length === 1 && SHELL_WORDS.has(first.text))
                    w = w.slice(1);
                else
                    break;
            }
        if (!w.length)
            return;
        const name = value(w[0]);
        if (!name)
            return;
        const cmd = (name.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd)$/, '');
        if (['cd', 'pushd', 'chdir', 'set-location', 'sl', 'push-location'].includes(cmd)) {
            const words = w.slice(1).filter((x) => !/^-(-|Path|LiteralPath|[LP])$/i.test(x[0].text));
            const to = words.length ? value(words[0]) : null;
            // cd - goes back to a folder that is not known here
            if (words.length)
                shell.cwd = to === '-' ? null : full(to);
            else if (!ps)
                shell.cwd = c.home;
            return;
        }
        if (cmd === 'popd' || cmd === 'pop-location') {
            shell.cwd = null;
            return;
        }
        if (POSIX_SHELLS.has(cmd) || POWER_SHELLS.has(cmd)) {
            const args = w.slice(1).map(value);
            const at = args.findIndex((a) => a !== null && /^(-[a-z]*c|-command)$/i.test(a));
            const inner = at < 0 ? null : args[at + 1];
            if (inner && depth < 2)
                found.push(...shellTargets(inner, {
                    ...c,
                    kind: POWER_SHELLS.has(cmd) ? 'powershell' : 'posix',
                    cwd: shell.cwd ?? undefined
                }, depth + 1));
            return;
        }
        // sc.exe is a program of Windows, sc alone is Set-Content
        if (ps && /\.exe$/i.test(name))
            return;
        if (ps)
            psRun(cmd, w.slice(1));
        else
            posixRun(cmd, w.slice(1).map(value));
    };
    const walk = (all, level) => {
        let words = [];
        let redirect = false;
        const outer = [];
        for (const t of all) {
            if ('inner' in t) {
                const inside = level < MAX_GROUPS ? tokens(t.inner, c.kind) : null;
                if (inside)
                    walk(inside, level + 1);
                continue;
            }
            if ('word' in t) {
                if (redirect) {
                    const to = value(t.word);
                    if (to && !/^(\/dev\/|nul$)/i.test(to))
                        target(full(to));
                    redirect = false;
                }
                else
                    words.push(t.word);
                continue;
            }
            if (t.mark === 'to') {
                redirect = true;
                continue;
            }
            redirect = false;
            run(words);
            words = [];
            // What a group in brackets changes ends with it
            if (t.mark === 'open')
                outer.push({ vars: new Map(shell.vars), cwd: shell.cwd });
            if (t.mark === 'close') {
                const back = outer.pop();
                if (back)
                    Object.assign(shell, back);
            }
        }
    };
    walk(list, 0);
    return found;
}
