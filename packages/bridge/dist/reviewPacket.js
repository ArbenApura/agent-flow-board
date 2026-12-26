// agent-flow-board review packet: ONE CHANGE WRITTEN DOWN ONCE FOR EVERY CRITIC OF A REVIEW (AFB-20261226-0520)
// Without it each critic finds the diff, the new files and the helpers behind them again, at the price of its whole context each
// time. The packet is a start and never a limit: it says what it left out and which files outside the change the changed lines
// call, so a critic knows what to open next. It is written to a folder outside every repository and nothing is sent anywhere.
// IMPORTED DEP-MODULES
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// IMPORTED MODULES
import { secretPath } from './hooks/handover.js';
import { insideRepo } from './mockup.js';
// -- CONSTANTS -- //
/** One part fits one read of an agent's file tool. */
const PART_CHARS = 70_000;
/** The lines around a change: enough to see the branch it sits in. More was measured and only cost more (AFB-20261226-0520). */
const CONTEXT_LINES = 8;
const MAX_CALLED = 40;
/** A called file this small is given whole, a larger one only by the exports that are used, and all of them within one budget. */
const WHOLE_CHARS = 3_000;
const EXPORT_LINES = 60;
const CALLED_CHARS = 24_000;
const MAX_NEW_BYTES = 1024 * 1024;
const CODE = /\.(?:[cm]?[jt]sx?|svelte|vue|astro)$/i;
const TEST = /(?:^|\/)(?:tests?|__tests__|e2e|spec)\/|\.(?:test|spec)\.[^/]+$/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|svelte|vue|astro|sql|py|go|rs|rb|php|java|kt|cs|swift|css|scss|html)$/i;
const NOISE = [
    [
        /(?:^|\/)(?:yarn\.lock|package-lock\.json|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock)$/,
        'lock file'
    ],
    [/(?:^|\/)(?:dist|build|node_modules|\.svelte-kit|\.next|coverage)\//, 'build output'],
    [/_snapshot\.json$|\.snap$|\.min\.(?:js|css)$|\.map$/, 'generated']
];
// -- FUNCTIONS -- //
const slashes = (p) => p.replace(/\\/g, '/');
/** The text of a plain file, or nothing: a tracked link may lead out of the repository, so it is never read through. */
const plainText = (path) => lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : '';
/** Why a changed file is not in the packet, or null. A source file is never left out for a word in its name (secrets.ts is code). */
export function leaveOut(file) {
    // A database dump or a saved page is data whatever its ending says, so with a secret's name it stays out too
    if (secretPath(file) && (!SOURCE.test(file) || /\.(?:sql|html)$/i.test(file)))
        return 'its name marks it as a secret, do not open it';
    return NOISE.find(([r]) => r.test(file))?.[1] ?? null;
}
/** Code first, then its tests, then documents and data: a reader who stops early has seen the code. */
const rank = (file) => (TEST.test(file) ? 1 : SOURCE.test(file) ? 0 : 2);
/** The names an import statement brings in from a file of the repository, with where it points. */
export function localImports(text) {
    const out = [];
    for (const m of text.matchAll(/^[ \t]*import\s+(?!type\s)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm)) {
        const from = m[2] ?? '';
        // @/ is an alias of the repository, @scope/ a package from outside
        if (!/^(?:\.{1,2}\/|[#$~][\w-]*\/|@\/)/.test(from))
            continue;
        const names = [...(m[1] ?? '').matchAll(/(?:\btype\s+)?(?:[\w$]+\s+as\s+)?([\w$]+)/g)]
            .filter((n) => !/^type\s/.test(n[0]))
            .map((n) => n[1] ?? '')
            .filter((n) => n && n !== 'as' && n !== 'type');
        if (names.length)
            out.push({ names, from });
    }
    return out;
}
/** The tracked file an import points at: by its path for a relative one, by its ending for an alias (#lib/ui/cn.js). */
export function resolveImport(from, importer, tracked) {
    const bare = (p) => p.replace(/\.(?:[cm]?[jt]sx?|svelte|vue|astro)$/i, '').replace(/\/index$/, '');
    if (from.startsWith('.')) {
        const parts = importer.split('/').slice(0, -1);
        for (const p of from.split('/'))
            if (p === '..')
                parts.pop();
            else if (p !== '.')
                parts.push(p);
        const want = bare(parts.join('/'));
        return tracked.find((f) => bare(f) === want) ?? null;
    }
    const tail = `/${bare(from.replace(/^[#$@~][\w-]*\//, ''))}`;
    const hits = tracked.filter((f) => `/${bare(f)}`.endsWith(tail));
    return hits.length === 1
        ? (hits[0] ?? null)
        : (hits.find((f) => /(?:^|\/)lib\//.test(f)) ?? null);
}
/** The files outside the change whose exports the changed lines use, directly or through a value made from one (`const x = create()`). */
export function calledOutside(changes, tracked) {
    const inside = new Set(changes.map((c) => c.file));
    const found = new Map();
    for (const c of changes) {
        if (!CODE.test(c.file) || TEST.test(c.file))
            continue;
        const uses = (name) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(c.lines);
        for (const { names, from } of localImports(c.text)) {
            const used = names.filter((n) => {
                if (uses(n))
                    return true;
                // Only a value of the whole module or component: a short local name inside a function would match everywhere
                const made = new RegExp(`^\\t?(?:export\\s+)?(?:const|let)\\s+([\\w$]+)\\s*=\\s*(?:await\\s+|new\\s+)?${n.replace(/\$/g, '\\$')}\\(`, 'm');
                const value = made.exec(c.text)?.[1];
                return value !== undefined && uses(value);
            });
            if (!used.length)
                continue;
            const file = resolveImport(from, c.file, tracked);
            if (!file || inside.has(file))
                continue;
            const at = found.get(file) ?? { names: new Set(), from: new Set() };
            for (const n of used)
                at.names.add(n);
            at.from.add(c.file);
            found.set(file, at);
        }
    }
    return [...found]
        .map(([file, v]) => ({ file, names: [...v.names], from: [...v.from] }))
        .sort((a, b) => a.file.localeCompare(b.file));
}
/** One export of a file with the comment above it, up to the line that closes it, or null when it is not declared there. */
export function exportOf(text, name) {
    const lines = text.split('\n');
    const declared = new RegExp(`^export\\s+(?:default\\s+)?(?:async\\s+)?(?:function\\*?|const|let|class)\\s+${name.replace(/\$/g, '\\$')}(?![\\w$])`);
    const at = lines.findIndex((l) => declared.test(l));
    if (at < 0)
        return null;
    let from = at;
    while (from > 0 && /^\s*(?:\/\/|\/\*|\*)/.test(lines[from - 1] ?? ''))
        from--;
    let to = at;
    // A one-line export ends where it starts; a longer one at the first line that closes at the margin
    if (!/;\s*$/.test(lines[at] ?? ''))
        while (to < lines.length - 1 && to - at < EXPORT_LINES) {
            to++;
            if (/^[})\]]/.test(lines[to] ?? ''))
                break;
        }
    return lines.slice(from, to + 1).join('\n');
}
/** The code behind the calls: small files whole, the used exports of larger ones. Constants are left to their names. */
export function calledCode(called, read) {
    const out = [];
    let left = CALLED_CHARS;
    for (const c of called) {
        const names = c.names.filter((n) => !/^[A-Z][A-Z0-9_]*$/.test(n));
        if (!names.length)
            continue;
        const text = read(c.file).replace(/\r\n/g, '\n');
        const whole = text.length <= WHOLE_CHARS;
        const code = whole
            ? text
            : names
                .map((n) => exportOf(text, n))
                .filter((t) => t !== null)
                .join('\n\n');
        if (!code || code.length > left)
            continue;
        left -= code.length;
        out.push({
            file: c.file,
            state: whole ? 'unchanged, whole' : 'unchanged, the used exports',
            text: code
        });
    }
    return out;
}
/** Cuts the changes into parts, a file whole where it fits and at a line end where it does not. */
export function partsOf(changes, max = PART_CHARS) {
    const parts = [];
    let now = '';
    const flush = () => {
        if (now)
            parts.push(now);
        now = '';
    };
    for (const c of changes) {
        let rest = c.text;
        let head = `===== ${c.file} (${c.state}) =====\n`;
        if (now && now.length + head.length + rest.length > max)
            flush();
        while (head.length + rest.length > max) {
            const at = rest.lastIndexOf('\n', max - head.length);
            const cut = at > 0 ? at + 1 : max - head.length;
            now += head + rest.slice(0, cut);
            rest = rest.slice(cut);
            flush();
            head = `===== ${c.file} (${c.state}, continued) =====\n`;
        }
        now += `${head}${rest}${rest.endsWith('\n') ? '' : '\n'}\n`;
    }
    flush();
    return parts;
}
/** Writes the packet of a change: index.md and its parts. Throws a plain sentence when it cannot. */
export function writePacket(o) {
    const run = (args, cwd = o.repo) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
        cwd,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });
    const top = run(['rev-parse', '--show-toplevel']).trim();
    const out = resolve(o.out);
    if (insideRepo(out))
        throw new Error('The packet folder must be outside every repository.');
    if (existsSync(out) && readdirSync(out).length)
        throw new Error('The packet folder is not empty. Name a new one, so no old part is read by mistake.');
    const commit = (name) => run(['rev-parse', '--verify', '--end-of-options', `${name}^{commit}`], top).trim();
    const base = commit(o.base ?? 'HEAD');
    const range = o.head ? [base, commit(o.head)] : [base];
    const scope = o.paths?.length ? ['--', ...o.paths] : [];
    const list = (text) => text.split('\0').filter(Boolean);
    const states = new Map();
    const raw = list(run(['diff', '--name-status', '--no-renames', '-z', ...range, ...scope], top));
    for (let i = 0; i + 1 < raw.length; i += 2)
        states.set(raw[i + 1] ?? '', { A: 'new', D: 'deleted' }[raw[i] ?? ''] ?? 'changed');
    const binary = new Set(list(run(['diff', '--numstat', '--no-renames', '-z', ...range, ...scope], top))
        .filter((l) => l.startsWith('-\t-\t'))
        .map((l) => l.slice(4)));
    const untracked = o.head
        ? []
        : list(run(['ls-files', '--others', '--exclude-standard', '-z', ...scope], top));
    for (const f of untracked)
        states.set(f, 'new, untracked');
    if (!states.size)
        throw new Error('Nothing changed in that scope, so there is no packet to write.');
    const leftOut = [];
    const changes = [];
    const files = [...states.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const texts = [];
    for (const file of files) {
        const state = states.get(file) ?? 'changed';
        const why = leaveOut(file) ?? (binary.has(file) ? 'binary' : null);
        if (why) {
            leftOut.push({ file, why });
            continue;
        }
        const isUntracked = state === 'new, untracked';
        let text;
        if (isUntracked) {
            const full = join(top, file);
            // A link could point anywhere on the computer, so it is named and never followed
            const at = lstatSync(full);
            if (!at.isFile() || at.size > MAX_NEW_BYTES) {
                leftOut.push({
                    file,
                    why: at.isFile() ? 'larger than 1 MB, open the part you need' : 'not a plain file'
                });
                continue;
            }
            const bytes = readFileSync(full);
            if (bytes.includes(0)) {
                leftOut.push({ file, why: 'binary' });
                continue;
            }
            text = bytes.toString('utf8');
        }
        else
            text = run([
                'diff',
                `-U${CONTEXT_LINES}`,
                '--no-renames',
                '--no-ext-diff',
                '--no-textconv',
                ...range,
                '--',
                `:(literal)${file}`
            ], top);
        changes.push({ file, state, text });
        const whole = isUntracked
            ? text
            : state === 'deleted'
                ? ''
                : o.head
                    ? run(['show', `${range[1]}:${file}`], top)
                    : plainText(join(top, file));
        const lines = isUntracked
            ? text
            : text
                .split('\n')
                .filter((l) => /^[+-](?![+-]{2} )/.test(l))
                .map((l) => l.slice(1))
                .join('\n');
        // An import line names everything it brings in, so it does not count as a use
        texts.push({
            file,
            text: whole,
            lines: lines.replace(/^[ \t]*import\s[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
        });
    }
    const tracked = list(run(['ls-files', '-z'], top)).filter((f) => CODE.test(f));
    const called = calledOutside(texts, tracked);
    const hash = createHash('sha256')
        .update(changes.map((c) => `${c.file}\0${c.text}`).join('\0'))
        .digest('hex')
        .slice(0, 16);
    mkdirSync(out, { recursive: true, mode: 0o700 });
    const save = (stem, list) => partsOf(list).map((text, i, all) => {
        const name = all.length > 1 ? `${stem}-${i + 1}.txt` : `${stem}.txt`;
        writeFileSync(join(out, name), text, { mode: 0o600 });
        return name;
    });
    const readNow = (file) => o.head ? run(['show', `${range[1]}:${file}`], top) : plainText(join(top, file));
    const behind = calledCode(called.slice(0, MAX_CALLED), readNow);
    // Documents and data are apart: a critic of the code does not pay for them, and the critic who owns them finds them at once
    const documents = save('documents', changes.filter((c) => rank(c.file) === 2));
    const parts = [
        ...save('changes', changes.filter((c) => rank(c.file) < 2)),
        ...save('called', behind)
    ];
    const bullet = (rows) => (rows.length ? rows.map((r) => `- ${r}`).join('\n') : 'none');
    const index = [
        '# Review packet',
        '',
        `Repository: ${slashes(top)}`,
        `Base commit: ${base}${o.head ? `, up to ${range[1]}` : ', against the working tree'}`,
        `Hash of the change: ${hash}`,
        o.paths?.length
            ? `Only these paths: ${o.paths.map(slashes).join(', ')}`
            : 'Every change in the tree.',
        '',
        `## Read these in full, all in one message (${parts.length})`,
        '',
        bullet(parts),
        '',
        `changes: the code and its tests, with ${CONTEXT_LINES} lines around every change; a new file that git does not track yet is there whole.`,
        ...(behind.length
            ? [
                'called: code outside the change that the changed lines call. A bug between the two shows only here.'
            ]
            : []),
        '',
        '## Read these when your files or your lens name them',
        '',
        bullet(documents),
        '',
        `## Changed files (${changes.length})`,
        '',
        bullet(changes.map((c) => `${c.file} (${c.state})`)),
        '',
        '## Left out of the packet',
        '',
        bullet(leftOut.map((l) => `${l.file}: ${l.why}`)),
        '',
        '## Outside the change, and called by the changed lines',
        '',
        'The change is right only if it keeps to what these expect: what must be called after what, what a repeat does, what stays running. Open the ones marked "not in the packet" when the change leans on them.',
        '',
        bullet(called
            .slice(0, MAX_CALLED)
            .map((c) => `${c.file}: ${c.names.join(', ')} (used in ${c.from.join(', ')}${behind.some((b) => b.file === c.file) ? '' : '; not in the packet'})`)),
        ...(called.length > MAX_CALLED
            ? [`- and ${called.length - MAX_CALLED} more: trace the imports yourself`]
            : []),
        ...(texts.some((t) => SOURCE.test(t.file) && !CODE.test(t.file))
            ? [
                '',
                'Only JavaScript, TypeScript and component files are traced here. Trace the other languages by hand.'
            ]
            : []),
        ''
    ].join('\n');
    writeFileSync(join(out, 'index.md'), index, { mode: 0o600 });
    return { folder: out, base, hash, files: changes.length, parts, documents, leftOut, called };
}
