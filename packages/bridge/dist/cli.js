#!/usr/bin/env node
// agent-flow-board mcp --server <url> [--org <slug>]   forward MCP over stdio to the server (to /mcp/<slug> with --org)
// agent-flow-board login --server <url> [--org <slug>] sign in by device code
// agent-flow-board login --json --server <url> --org <slug>   for an agent: line 1 holds userCode and verifier, it approves through MCP
// agent-flow-board setup --org <slug> --server <url> [--dir <repo>] [--shared]   write the Claude hooks into the repo's .claude/settings.local.json
// agent-flow-board logout --server <url> [--org <slug>]
// agent-flow-board queue list | retry <id> | drop <id>
// agent-flow-board hook claude|antigravity|gemini|codex [event]   one hook event from stdin, one JSON object to stdout
// agent-flow-board hooks print claude|antigravity|gemini|codex [--org <slug>]   the settings to paste into the tool
// agent-flow-board hooks setup codex|claude --org <slug> --server <url> [--dir <repo>] [--global]   write the hooks into the repo's .codex/hooks.json (--global: ~/.codex/hooks.json)
// agent-flow-board git-hook install|uninstall|check          the warn-only post-commit hook
// (the browser check commands were removed: agent-flow-board check ... prints one line and exits 1)
// agent-flow-board browser <command> --session <id>   the AFB Browser: one shared visible Chromium with the person's sign-ins (browser help lists the commands)
// agent-flow-board screen push <file> --server <url> --org <slug> --item <ref> --screen <slug> --mode light|dark --width <px>   upload one screenshot of a changed screen (never queued)
// agent-flow-board evidence push <file> --item <ref> --caption <text> [--mark kind:x,y,w,h:text]... [--redact x,y,w,h]... [--private|--public] --server <url> --org <slug>   upload one evidence picture of a finding (boxes in picture pixels; prints its Markdown line, never queued)
// agent-flow-board attach <file>... --server <url> --org <slug> --item <ref> [--kind <k>] [--caption <text>] [--ref a,b] [--public] [--allow-repo]   save handed-over files on the plan (also --pasted, --clipboard)
// agent-flow-board files pull --server <url> --org <slug> --item <ref> --dir <folder> [--kind <k>]   save a plan's files into a folder outside any repo
// agent-flow-board files dir|home|sweep|setup   the folder for agent files, its cleanup and the redirect (this computer only, nothing is sent)
// agent-flow-board hook files-claude|files-codex|files-gemini|files-antigravity   the file check before a tool call: a new item in the person's main folders is refused once
// agent-flow-board agents setup|remove|print [--project [--dir <repo>]]   the light read-only critic of /flow-critic for Claude Code (one marked file, never another's)
// agent-flow-board review packet --out <folder> [--repo <dir>] [--base <commit>] [--head <commit>] [-- <path>...]   the change under review for the critics: diff, new files, what was left out, the files it calls (never sent)
// agent-flow-board usage [--days <n>] [--session <id>] [--item <ref>] [--json]   what the Claude Code sessions on this computer cost in tokens: numbers only, nothing is sent (--reads <subagent id> lists the files it opened)
// (the report and theme commands were removed with the PDF reports: agent-flow-board report|theme ... prints one line and exits 1)
// agent-flow-board mockup push <file.html> --server <url> --org <slug> --item <ref>   upload one mockup file (never queued)
// agent-flow-board mockup kit <file.html> --server <url> --org <slug> --project <key>   upload the project's kit (its built stylesheet and fonts)
// agent-flow-board mockup pull <mockup id> --out <file.html> --server <url> --org <slug>   save a mockup's HTML to one new file outside any repo
// agent-flow-board mockup url <mockup id> --server <url> --org <slug> [--version <n>] [--screenshot] [--ttl <sec>]   mint a short-lived signed mockup address
// agent-flow-board mockup inspect <mockup id>[@version] --server <url> --org <slug> [--screen S] [--state T] [--width W] [--height H]   inspect rendered DOM box/styles/text
// agent-flow-board mockup renders <mockup id> --server <url> --org <slug> [--version <n>] [--widths 408,820,1280,1600] [--render-states a,b]   re-render an existing version, no file written
// agent-flow-board mockup import <design.html> --out <folder> [--item <ref> --states <file>]   take in a handed-over design exactly as it is: published, proved and listed line by line
// agent-flow-board mockup compare <mockup id> --session <id> --state <name> --width <px>   measure the page in your own tab against that design
// IMPORTED DEP-MODULES
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { runBridge } from './bridge.js';
import { ADAPTERS, runHook } from './hooks/adapters.js';
import { sweepBrowserWhenDue } from './hooks/browserSweep.js';
import { callHook } from './hooks/call.js';
import { checkCommit, installGitHook, lastCommitMessage, uninstallGitHook } from './hooks/gitHook.js';
import { commandAnswer } from './hooks/commandCheck.js';
import { conversationOfSession, handoverLine } from './hooks/handover.js';
import { hookSettings, validServer } from './hooks/settings.js';
import { runSetup } from './hooks/setup.js';
import { applyStatusFile, readDue, statusName } from './hooks/statusFile.js';
import { deviceLogin } from './device.js';
import { checkOrgAccess } from './orgAccess.js';
import { EVIDENCE_USAGE, evidenceSummary, pushEvidence, repeatedFlag } from './evidence.js';
import { listParts, pullParts, pushBundle, pushShell } from './bundle.js';
import { mintMockupUrlCli, pullMockup, pushKit, pushMockup, pushScreen } from './mockup.js';
import { Queue } from './queue.js';
import { captureRenders, DEFAULT_RENDER_WIDTHS, screensOfPage } from './renders.js';
import { accountKey, configDir, pickStore } from './tokenStore.js';
import { listFlag } from './listFlags.js';
// -- FUNCTIONS -- //
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const cmd = args[0];
const log = (s) => process.stderr.write(s + '\n');
/**
 * Closes the browsers of this process's pool at the end of a one-shot command (rule R4): the renders of
 * a push share one browser and nothing is kept warm for a run that will not come. The watch worker, which
 * stays up, keeps the 15 second keep-alive instead. Loaded here, so the hooks never load the browser code.
 */
const closeBrowserPool = async () => {
    const { closeAllBrowsers } = await import('./inspect/browserpool.js');
    await closeAllBrowsers().catch(() => undefined);
};
function serverUrl() {
    const s = flag('--server') ?? process.env.AFB_SERVER;
    if (!s) {
        log('Say which server to use: --server https://board.example.com (or set AFB_SERVER).');
        process.exit(2);
    }
    return s.replace(/\/$/, '');
}
/**
 * Whether the plain `agent-flow-board` command, which a hook command is, can be found by a later shell. undefined when that cannot be
 * told (no `which`, a slow lookup). Run through npx, the npx cache is on this process's PATH only, so that counts as not found.
 */
function onGlobalPath() {
    if (process.env.npm_command === 'exec' || /_npx/.test(process.env.PATH ?? ''))
        return false;
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['agent-flow-board'], {
        stdio: 'ignore',
        timeout: 3000,
        windowsHide: true
    });
    return r.error ? undefined : r.status === 0;
}
/** An organisation slug as the app writes it. Anything else is ignored by a hook and refused by the other commands. */
const ORG_SLUG = /^[a-z0-9][a-z0-9-]{1,38}$/;
/** The organisation this run is for (--org), or undefined for the plain server sign in as before. */
function orgFlag(strict = true) {
    const o = flag('--org');
    if (o === undefined)
        return undefined;
    if (ORG_SLUG.test(o))
        return o;
    if (strict) {
        log('--org takes an organisation slug: lowercase letters, digits and dashes.');
        process.exit(2);
    }
    return undefined;
}
const store = pickStore();
/**
 * The saved sign in for a server and organisation. Only the MCP bridge (legacy true) also tries an older sign in saved under the plain
 * host, because /mcp/<slug> answers 403 if it is the wrong organisation. Hooks have no such check, so they never borrow it.
 */
const tokenFor = (server, org, legacy = false) => process.env.AFB_TOKEN ??
    store.get(accountKey(server, org)) ??
    (org && legacy ? store.get(accountKey(server)) : null);
const queue = new Queue(join(configDir(), 'queue.json'));
const fetchImpl = (input, init) => fetch(input, init);
/**
 * Gives back the browser tabs of a conversation that ends: `browser done` for its board session, started on its own so the hook stays
 * quick. Nothing happens when the AFB Browser was never used on this computer, and a failure here never fails the hook.
 */
function tidyBrowser(externalId) {
    try {
        if (!statusName(externalId) || !existsSync(join(configDir(), 'browser', 'sessions.json')))
            return;
        const file = join(configDir(), 'status', `${externalId}.json`);
        const read = JSON.parse(readFileSync(file, 'utf8'));
        const session = read?.status?.sessionId;
        if (typeof session !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/.test(session))
            return;
        // The pictures stay: the conversation may have ended before its captures were pushed
        const args = [process.argv[1], 'browser', 'done', '--session', session, '--keep-scratch'];
        spawn(process.execPath, args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: true
        }).unref();
    }
    catch {
        /* No status file, or no browser: nothing to give back */
    }
}
async function readStdin() {
    const chunks = [];
    for await (const c of process.stdin)
        chunks.push(c);
    const text = Buffer.concat(chunks).toString('utf8').trim();
    try {
        return text ? JSON.parse(text) : {};
    }
    catch {
        return {};
    }
}
/** Asks the organisation's own address whether this sign in belongs to it. Only a 403 means another organisation. */
async function belongsToOrg(server, org, token) {
    try {
        const res = await fetchImpl(`${server}/mcp/${org}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
        });
        // Only a refusal means another organisation, or no valid sign in
        return res.status !== 403 && res.status !== 401;
    }
    catch {
        // The board cannot be reached right now: keep the sign in, the first call checks again
        return true;
    }
}
async function main() {
    if (cmd === 'check') {
        // The browser check commands were removed from Agent Flow Board (AFB-20261123-0936): one plain line, never a usage list
        log('Browser checks were removed from Agent Flow Board. Update the flow skills with the flow_skills tool and look at a changed screen with: agent-flow-board browser help');
        process.exit(1);
    }
    if (cmd === 'browser') {
        // The AFB Browser (AFB-20261128-1126): one shared visible Chromium with the person's sign-ins. Loaded here, so the hooks never load the browser code
        const { runBrowserCommand } = await import('./browser/wrapper.js');
        const code = await runBrowserCommand(args.slice(1), {
            out: (text) => process.stdout.write(text),
            log,
            person: Boolean(process.stdout.isTTY)
        });
        process.exit(code);
    }
    if (cmd === 'hook') {
        // A hook prints exactly one JSON object and always exits 0, so it can never break the tool that runs it
        let out = {};
        // The file check has a door of its own: no server, no sign in, nothing sent (AFB-20261227-0707). An older bridge answers {} here
        if (args[1]?.startsWith('files-')) {
            try {
                const { runFileHook } = await import('./hooks/fileHook.js');
                out = args.includes('--probe')
                    ? { files: 1 }
                    : runFileHook(args[1].slice('files-'.length), await readStdin(), {
                        configDir: configDir(),
                        program: process.argv[1]
                    });
            }
            catch {
                // An empty answer refuses the call in Antigravity, so a pass is said in words there
                out = args[1] === 'files-antigravity' ? { decision: 'allow' } : {};
            }
            process.stdout.write(JSON.stringify(out));
            return;
        }
        try {
            const adapter = ADAPTERS[args[1] ?? ''];
            const server = (flag('--server') ?? process.env.AFB_SERVER ?? '').replace(/\/$/, '');
            // An address with sign in details in it is never used or echoed by a hook
            if (adapter && server && validServer(server)) {
                const token = tokenFor(server, orgFlag(false));
                out = await runHook(adapter, args[2] ?? '', await readStdin(), async (event) => {
                    // A plain read only keeps the session alive: one request every few minutes is enough, the rest cost nothing
                    if (event.event === 'tool' &&
                        event.action?.kind === 'read' &&
                        !readDue(join(configDir(), 'status'), event.externalId))
                        return null;
                    const asked = Date.now();
                    // A conversation that ends gives its browser tabs back, so a forgotten tab never stays open (AFB-20261128-1126)
                    if (event.event === 'end')
                        tidyBrowser(event.externalId);
                    // Every hook of every session and project also looks, at most once in five minutes, for what others left open (AFB-20261226-0140)
                    else
                        sweepBrowserWhenDue(join(configDir(), 'browser'), process.argv[1]);
                    const answer = await callHook({ server, token, fetch: fetchImpl }, event);
                    // The status goes to this conversation's file, never to the tool. A failed write never fails the hook.
                    applyStatusFile(join(configDir(), 'status'), event, answer, asked);
                    return answer;
                }, (event, payload) => 
                // The files a person hands over, found on this computer only; the prompt text is never sent (AFB-20261210-1227)
                handoverLine(payload, {
                    tool: event.tool,
                    conversation: event.externalId,
                    cwd: event.cwd,
                    server,
                    org: orgFlag(false),
                    configDir: configDir()
                }), (event) => 
                // The command check: a certain hang is refused before it runs, on this computer only (AFB-20261211-0608)
                event.shell
                    ? commandAnswer(event.shell, {
                        conversation: event.externalId,
                        cwd: event.cwd,
                        logDir: join(configDir(), 'commands')
                    })
                    : null);
            }
        }
        catch {
            out = {};
        }
        process.stdout.write(JSON.stringify(out));
        return;
    }
    if (cmd === 'hooks' && args[1] === 'print') {
        const server = validServer(serverUrl());
        if (!server) {
            log('--server takes a plain http or https address, with no spaces, quotes or sign in details.');
            process.exit(2);
        }
        const text = hookSettings(args[2] ?? '', server, orgFlag());
        if (!text) {
            log('Say which tool: claude, antigravity, gemini or codex.');
            process.exit(2);
        }
        process.stdout.write(text + '\n');
        return;
    }
    if (cmd === 'git-hook') {
        const repo = flag('--dir') ?? process.cwd();
        if (args[1] === 'install') {
            const r = installGitHook(repo);
            log(r.created ? `Installed ${r.path}.` : `Already installed in ${r.path}.`);
        }
        else if (args[1] === 'uninstall') {
            log(uninstallGitHook(repo) ? 'Removed.' : 'Nothing to remove.');
        }
        else if (args[1] === 'check') {
            // Warn only: print the warning to the terminal and never fail the commit
            const warning = checkCommit(lastCommitMessage(repo));
            if (warning)
                log(warning);
        }
        else {
            log('Usage: agent-flow-board git-hook install|uninstall|check [--dir <repo>]');
            process.exit(2);
        }
        return;
    }
    if (cmd === 'screen') {
        // One screenshot of a changed screen goes up as a raw PNG over /api/v1, never queued (AFB-20261124-0926)
        if (args[1] !== 'push' || !args[2] || args[2].startsWith('--')) {
            log('Usage: agent-flow-board screen push <file> --server <url> --org <slug> --item <ref> --screen <slug> --mode light|dark --width <px> [--caption <text>] [--note <text>] [--phase <key>] [--app-host <host>] [--other-host]\nA picture taken with `agent-flow-board browser capture` brings its markers (the .marks.json beside it) and its host with it.');
            process.exit(2);
        }
        const server = serverUrl();
        const org = orgFlag();
        if (!org) {
            log('Say which organisation: --org <slug>.');
            process.exit(2);
        }
        const item = flag('--item');
        const screen = flag('--screen');
        const mode = flag('--mode');
        const width = Number(flag('--width'));
        if (!item || !screen || (mode !== 'light' && mode !== 'dark') || !Number.isInteger(width)) {
            log('Say --item <ref>, --screen <slug>, --mode light|dark and --width <pixels>.');
            process.exit(2);
        }
        const access = await checkOrgAccess({
            server,
            org,
            token: tokenFor(server, org, true),
            fetch: fetchImpl,
            fromEnv: Boolean(process.env.AFB_TOKEN)
        });
        if (!access.ok) {
            log(access.message);
            process.exit(1);
        }
        const pushed = await pushScreen({
            server,
            org,
            token: tokenFor(server, org, true) ?? '',
            fetch: fetchImpl,
            file: args[2],
            item,
            screen,
            mode,
            width,
            caption: flag('--caption'),
            note: flag('--note'),
            phase: flag('--phase'),
            // A picture captured by the AFB Browser carries its host: localhost is the app, other hosts are named or waved through on purpose
            appHosts: (listFlag(args, '--app-host') ?? '').split(',').filter(Boolean),
            otherHost: args.includes('--other-host'),
            log
        });
        process.stdout.write(JSON.stringify(pushed) + '\n');
        return;
    }
    if (cmd === 'evidence') {
        // One picture of a finding goes up as one framed body over /api/v1, never queued (AFB-20261210-1221-b)
        if (args[1] !== 'push' || !args[2] || args[2].startsWith('--')) {
            log(EVIDENCE_USAGE);
            process.exit(2);
        }
        const server = serverUrl();
        const org = orgFlag();
        if (!org) {
            log('Say which organisation: --org <slug>.');
            process.exit(2);
        }
        const item = flag('--item');
        const caption = flag('--caption');
        if (!item || !caption) {
            log('Say --item <ref> and --caption <text>.');
            process.exit(2);
        }
        if (args.includes('--private') && args.includes('--public')) {
            log('Say --private or --public, not both.');
            process.exit(2);
        }
        const access = await checkOrgAccess({
            server,
            org,
            token: tokenFor(server, org, true),
            fetch: fetchImpl,
            fromEnv: Boolean(process.env.AFB_TOKEN)
        });
        if (!access.ok) {
            log(access.message);
            process.exit(1);
        }
        const pushed = await pushEvidence({
            server,
            org,
            token: tokenFor(server, org, true) ?? '',
            fetch: fetchImpl,
            file: args[2],
            item,
            caption,
            marks: repeatedFlag(args, '--mark'),
            redacts: repeatedFlag(args, '--redact'),
            visibility: args.includes('--private')
                ? 'private'
                : args.includes('--public')
                    ? 'public'
                    : undefined
        });
        process.stdout.write(pushed.markdown + '\n');
        log(evidenceSummary(pushed));
        return;
    }
    if (cmd === 'attach') {
        // The files a person hands an agent go on the plan from disk, never through a model's output (AFB-20261210-1227)
        const { attachPaths } = await import('./attach.js');
        const files = attachPaths(args.slice(1));
        const pasted = args.includes('--pasted');
        const clipboard = args.includes('--clipboard');
        const item = flag('--item');
        if (!item || (!files.length && !pasted && !clipboard)) {
            log('Usage: agent-flow-board attach <file>... --item <ref> --server <url> --org <slug> [--caption <text>] [--kind handover|image|reference] [--ref <a,b>] [--public] [--allow-repo]\n       agent-flow-board attach --pasted --item <ref> (--session <board session id> | --conversation <id> | --transcript <file.jsonl>) [--all] --server <url> --org <slug>\n       agent-flow-board attach --clipboard --item <ref> --server <url> --org <slug> [--caption <text>]\nPrints one JSON line. A file that looks like a secret, a link or a file inside the current repository is refused.');
            process.exit(2);
        }
        if ((pasted || clipboard) && (files.length || (pasted && clipboard))) {
            log('Give file paths, --pasted or --clipboard: one of them per run.');
            process.exit(2);
        }
        const server = serverUrl();
        const org = orgFlag();
        if (!org) {
            log('Say which organisation: --org <slug>.');
            process.exit(2);
        }
        const token = tokenFor(server, org, true) ?? '';
        const access = await checkOrgAccess({
            server,
            org,
            token,
            fetch: fetchImpl,
            fromEnv: Boolean(process.env.AFB_TOKEN)
        });
        if (!access.ok) {
            log(access.message);
            process.exit(1);
        }
        const attach = await import('./attach.js');
        const target = { server, org, token, fetch: fetchImpl, item };
        const refs = (flag('--ref') ?? '').split(',').filter(Boolean);
        const labels = {
            caption: flag('--caption'),
            kind: flag('--kind'),
            refs: refs.length ? refs : undefined,
            public: args.includes('--public')
        };
        try {
            const results = pasted
                ? await attach.attachPasted({
                    ...target,
                    ...labels,
                    session: flag('--session'),
                    conversation: flag('--conversation'),
                    transcript: flag('--transcript'),
                    all: args.includes('--all'),
                    configDir: configDir()
                })
                : clipboard
                    ? await attach.attachClipboard({ ...target, ...labels })
                    : await attach.attachFiles({
                        ...target,
                        ...labels,
                        files,
                        allowRepo: args.includes('--allow-repo'),
                        configDir: configDir()
                    });
            process.stdout.write(JSON.stringify({ item, files: results }) + '\n');
            // exitCode, not exit: a piped stdout keeps its JSON line
            if (results.some((r) => r.error))
                process.exitCode = 1;
        }
        catch (e) {
            process.stdout.write(JSON.stringify({ item, error: e instanceof Error ? e.message : String(e) }) + '\n');
            process.exitCode = 1;
        }
        return;
    }
    if (cmd === 'files') {
        // The folder for agent files, its cleanup and the redirect: on this computer only, with no sign in (AFB-20261227-0707)
        const { FILES_USAGE, runFilesCommand } = await import('./files/command.js');
        const code = runFilesCommand(args.slice(1), {
            out: (text) => process.stdout.write(text),
            log,
            program: process.argv[1]
        });
        if (code !== null) {
            process.exitCode = code;
            return;
        }
        // The plan's files saved into a scratch folder, so an agent can read a handover, a PDF or a picture (AFB-20261210-1227)
        const item = flag('--item');
        const dir = flag('--dir');
        if (args[1] !== 'pull' || !item || !dir) {
            log(`${FILES_USAGE}\npull prints one JSON line with the path of each file.`);
            process.exit(2);
        }
        const server = serverUrl();
        const org = orgFlag();
        if (!org) {
            log('Say which organisation: --org <slug>.');
            process.exit(2);
        }
        const token = tokenFor(server, org, true) ?? '';
        const access = await checkOrgAccess({
            server,
            org,
            token,
            fetch: fetchImpl,
            fromEnv: Boolean(process.env.AFB_TOKEN)
        });
        if (!access.ok) {
            log(access.message);
            process.exit(1);
        }
        const { pullFiles, redactLink } = await import('./attach.js');
        try {
            const files = await pullFiles({
                server,
                org,
                token,
                fetch: fetchImpl,
                item,
                dir,
                kind: flag('--kind')
            });
            process.stdout.write(JSON.stringify({ item, files }) + '\n');
            if (files.some((f) => f.error))
                process.exitCode = 1;
        }
        catch (e) {
            process.stdout.write(JSON.stringify({ item, error: redactLink(e instanceof Error ? e.message : String(e)) }) +
                '\n');
            process.exitCode = 1;
        }
        return;
    }
    if (cmd === 'agents') {
        // The light read-only critic of /flow-critic for Claude Code: one marked file, and only that file (AFB-20261226-0520)
        const project = args.includes('--project') ? (flag('--dir') ?? process.cwd()) : undefined;
        if (!['setup', 'remove', 'print'].includes(args[1] ?? '')) {
            log("Usage: agent-flow-board agents setup|remove [--project [--dir <repo>]]\n       agent-flow-board agents print\nWrites the light critic of /flow-critic, afb-critic.md, into your own Claude Code agents folder (--project: into the repository's .claude/agents). It replaces or removes only a file this command wrote. Claude Code only; print shows the file and writes nothing.");
            process.exit(2);
        }
        const agents = await import('./agents.js');
        if (args[1] === 'print') {
            process.stdout.write(agents.CRITIC_FILE);
            return;
        }
        const folder = agents.agentsFolder(project);
        const did = args[1] === 'setup' ? agents.setupAgents(folder) : agents.removeAgents(folder);
        process.stdout.write(JSON.stringify(did) + '\n');
        if (did.done === 'written' || did.done === 'updated')
            log('The next Claude Code session can use it. An open session may need a restart.');
        return;
    }
    if (cmd === 'review') {
        // The change under review written down once for every critic, in a folder outside any repository; nothing is sent (AFB-20261226-0520)
        const out = flag('--out');
        if (args[1] !== 'packet' || !out || out.startsWith('--')) {
            log('Usage: agent-flow-board review packet --out <new folder outside every repo> [--repo <dir>] [--base <commit>] [--head <commit>] [-- <path from the repo root>...]\nWrites index.md and the changes in parts: the diff against --base (HEAD when left out), the new files, what was left out and the files outside the change that it calls. Prints one JSON line.');
            process.exit(2);
        }
        const { writePacket } = await import('./reviewPacket.js');
        const split = args.indexOf('--');
        const packet = writePacket({
            repo: flag('--repo') ?? process.cwd(),
            out,
            base: flag('--base'),
            head: flag('--head'),
            paths: split < 0 ? undefined : args.slice(split + 1)
        });
        process.stdout.write(JSON.stringify({ ...packet, called: packet.called.map((c) => c.file) }) + '\n');
        return;
    }
    if (cmd === 'usage') {
        // What the coding sessions on this computer cost, counted from their own transcripts: numbers only, nothing is sent (AFB-20261226-0520)
        const usage = await import('./usage.js');
        const daysRaw = flag('--days');
        const item = flag('--item');
        const asked = flag('--session');
        const agent = flag('--reads');
        const days = daysRaw === undefined ? (item || asked || agent ? undefined : 7) : Number(daysRaw);
        if (args.includes('--help') || (days !== undefined && !(days > 0 && days <= 3650))) {
            log('Usage: agent-flow-board usage [--days <n, 7 when nothing else is named>] [--session <conversation or board session id>] [--item <ref>] [--json]\n       agent-flow-board usage --reads <subagent id> [--session <id>]\nCounts the tokens of the Claude Code sessions on this computer. Prints numbers only and sends nothing. --reads lists the files one subagent opened.');
            process.exit(2);
        }
        // A board session id names its conversation through the status file the hooks keep
        const session = asked ? (conversationOfSession(configDir(), asked) ?? asked) : undefined;
        const query = { projectsDir: usage.projectsFolder(), days, session, item };
        if (agent) {
            process.stdout.write((await usage.fileReads(query, agent)).join('\n') + '\n');
            return;
        }
        const report = await usage.measureUsage(query);
        process.stdout.write((args.includes('--json') ? JSON.stringify(report) : usage.usageText(report)) + '\n');
        return;
    }
    if (cmd === 'report' || cmd === 'theme') {
        // The PDF reports and report themes were removed (AFB-20261210-1213): one plain line instead of an unknown command
        log(`agent-flow-board ${cmd} was removed: plans no longer have PDF reports or report themes.`);
        process.exit(1);
    }
    if (cmd === 'mockup') {
        // One upload over /api/v1 with this machine's own sign in. It is never queued, so a failure is said out loud and run again
        if (![
            'push',
            'kit',
            'pull',
            'url',
            'inspect',
            'renders',
            'bundle',
            'shell',
            'parts',
            'import',
            'compare'
        ].includes(args[1] ?? '') ||
            !args[2] ||
            // A comparison may name the original file with --design instead of a mockup
            (args[2].startsWith('--') && args[1] !== 'compare')) {
            log("Usage: agent-flow-board mockup push <file.html> --server <url> --org <slug> (--item <ref> | --project <key> | --mockup <id>) [--another] [--title <text>] [--keep <text> | --keep-file <path>] [--free <text> | --free-file <path>] [--screenshot <file.png>] [--tailwind-entry <app.css> [--project-root <dir>] | --style-file <built.css>] [--renders [--widths 408,820,1280,1600] [--render-states a,b]]\n       agent-flow-board mockup bundle <dir with mockup.json> --server <url> --org <slug> (--item <ref> | --project <key> | --mockup <id>) [the same options as push]\n       agent-flow-board mockup shell <file.html> --server <url> --org <slug> --project <key>\n       agent-flow-board mockup parts <mockup id> --server <url> --org <slug> [--version <n>]\n       agent-flow-board mockup pull <mockup id> --parts <new folder> --server <url> --org <slug> [--version <n>]\n       agent-flow-board mockup kit <file.html> --server <url> --org <slug> --project <key> [--commit <hash>] [--summary <text>]\n       agent-flow-board mockup pull <mockup id> --out <file.html> --server <url> --org <slug> [--version <n>] [--session <id>]\n       agent-flow-board mockup url <mockup id> --server <url> --org <slug> [--version <n>] [--screenshot] [--ttl <seconds>]\n       agent-flow-board mockup inspect <mockup id>[@version] --server <url> --org <slug> [--screen S] [--state T] [--width W] [--height H]\n       agent-flow-board mockup renders <mockup id> --server <url> --org <slug> [--version <n>] [--widths 408,820,1280,1600] [--render-states a,b]\n       agent-flow-board mockup import <design.html> --server <url> --org <slug> --out <folder outside every repo> [--item <ref> --states <states.json>] [--boards a,b] [--widths 1440,390] [--approval <the person's words> --approval-on <YYYY-MM-DD>]\n       agent-flow-board mockup compare (<mockup id> | --design <original file> --item <ref> --board <key>) --server <url> --org <slug> --session <id> --state <name> --width <px> [--within <selector>] [--pairs <file.json>] [--helper <name>]");
            process.exit(2);
        }
        const server = serverUrl();
        const org = orgFlag();
        if (!org) {
            log('Say which organisation: --org <slug>.');
            process.exit(2);
        }
        // One early answer for every mockup command: not signed in, or a sign in that is not valid for this organisation
        const access = await checkOrgAccess({
            server,
            org,
            token: tokenFor(server, org, true),
            fetch: fetchImpl,
            fromEnv: Boolean(process.env.AFB_TOKEN)
        });
        if (!access.ok) {
            log(access.message);
            process.exit(1);
        }
        // One nonce per run in the idempotency key (rule R11): a second run replaces the first render, a retry in one run resends the stored body
        const runNonce = randomBytes(4).toString('hex');
        if (args[1] === 'import') {
            // A handed-over design taken in exactly as it is, and its list made line by line (AFB-20261228-0205)
            const out = flag('--out');
            const item = flag('--item');
            const states = flag('--states');
            if (!out || (states && !item)) {
                log('Say where the working files go: --out <folder outside every repo>. With --states also name the plan: --item <ref>.');
                process.exit(2);
            }
            const { DEFAULT_WIDTHS, importDesign } = await import('./import/run.js');
            const widths = (listFlag(args, '--widths') ?? '')
                .split(',')
                .map((w) => Number.parseInt(w, 10))
                .filter((w) => Number.isInteger(w) && w >= 200 && w <= 4000);
            const words = flag('--approval');
            const on = flag('--approval-on');
            log(states
                ? `Importing into ${item} on ${server} (${org}).`
                : 'Looking at the design. Nothing is sent.');
            try {
                const done = await importDesign({
                    server,
                    org,
                    token: tokenFor(server, org, true) ?? '',
                    fetch: fetchImpl,
                    file: args[2],
                    out,
                    item,
                    states,
                    boards: (listFlag(args, '--boards') ?? '').split(',').filter(Boolean),
                    widths: widths.length ? widths : DEFAULT_WIDTHS,
                    approval: words && on ? { words, on } : undefined,
                    // Pages opened at once: a part of the computer, never all of it, since the person is working on it too
                    workers: Math.max(2, Math.min(6, Math.floor(availableParallelism() / 3))),
                    log
                });
                process.stdout.write(JSON.stringify(done) + '\n');
                if (!done.published)
                    log(`Next: open ${done.statesFile}, add a state for every part that is not shown yet, then run the import again with --states "${done.statesFile}" --item <ref>.`);
                else if (done.boards.some((b) => !b.source || !b.proved))
                    process.exitCode = 1;
            }
            finally {
                await closeBrowserPool();
            }
            return;
        }
        if (args[1] === 'compare') {
            // The page in the session's own tab measured against the design, line by line; the tab is only read (AFB-20261228-0205)
            const session = flag('--session');
            const state = flag('--state');
            const width = Number(flag('--width'));
            const mockup = args[2].startsWith('--') ? undefined : args[2];
            const design = flag('--design');
            if (!session || !state || !Number.isInteger(width) || (!mockup && !design)) {
                log('Name the design (a mockup id, or --design <original file> with --item and --board), your session (--session), the state (--state) and the width (--width).');
                process.exit(2);
            }
            const { compareBuild } = await import('./inspect/compare.js');
            try {
                const report = await compareBuild({
                    server,
                    org,
                    token: tokenFor(server, org, true) ?? '',
                    fetch: fetchImpl,
                    mockup,
                    design,
                    item: flag('--item'),
                    board: flag('--board'),
                    session,
                    helper: flag('--helper'),
                    state,
                    width,
                    within: flag('--within'),
                    pairs: flag('--pairs'),
                    log
                });
                process.stdout.write(JSON.stringify(report) + '\n');
            }
            finally {
                await closeBrowserPool();
            }
            return;
        }
        if (args[1] === 'inspect') {
            const version = flag('--version');
            if (version !== undefined && !/^[1-9][0-9]*$/.test(version)) {
                log('The --version must be a whole number of 1 or more.');
                process.exit(2);
            }
            const widthRaw = flag('--width');
            const heightRaw = flag('--height');
            const width = widthRaw !== undefined ? Number(widthRaw) : undefined;
            const height = heightRaw !== undefined ? Number(heightRaw) : undefined;
            if (width !== undefined && (!Number.isInteger(width) || width < 240 || width > 3840)) {
                log('The --width must be a whole number between 240 and 3840.');
                process.exit(2);
            }
            if (height !== undefined && (!Number.isInteger(height) || height < 240 || height > 3840)) {
                log('The --height must be a whole number between 240 and 3840.');
                process.exit(2);
            }
            const token = tokenFor(server, org, true);
            if (!token) {
                log(`Not signed in to ${org} on ${server}. Run: agent-flow-board login --json --server ${server} --org ${org}`);
                process.exit(1);
            }
            const { inspectMockupCli } = await import('./inspect/inspect.js');
            try {
                const dump = await inspectMockupCli({
                    server,
                    org,
                    token,
                    mockup: args[2],
                    version: version ? Number(version) : undefined,
                    screen: flag('--screen'),
                    state: flag('--state'),
                    width,
                    height,
                    fetch: fetchImpl,
                    log
                });
                process.stdout.write(JSON.stringify(dump) + '\n');
            }
            finally {
                await closeBrowserPool();
            }
            return;
        }
        if (args[1] === 'renders') {
            // Re-render an existing version with the person's own token; nothing is written to a file (rule R3)
            const version = flag('--version');
            if (version !== undefined && !/^[1-9][0-9]*$/.test(version)) {
                log('The --version must be a whole number of 1 or more.');
                process.exit(2);
            }
            const token = tokenFor(server, org, true);
            if (!token) {
                log(`Not signed in to ${org} on ${server}. Run: agent-flow-board login --json --server ${server} --org ${org}`);
                process.exit(1);
            }
            const widths = (listFlag(args, '--widths') ?? '')
                .split(',')
                .map((w) => Number.parseInt(w, 10))
                .filter((w) => Number.isInteger(w) && w >= 200 && w <= 4000);
            const { renderVersionCommand } = await import('./renders.js');
            try {
                const out = await renderVersionCommand({
                    server,
                    org,
                    token,
                    fetch: fetchImpl,
                    mockup: args[2],
                    version: version ? Number(version) : undefined,
                    widths: widths.length ? widths : DEFAULT_RENDER_WIDTHS,
                    states: (listFlag(args, '--render-states') ?? '').split(',').filter(Boolean),
                    runNonce,
                    log
                });
                // Exit 0 when every render was saved, 1 with the failed list otherwise; the rest still render (rule R11)
                if (out.failed.length) {
                    log(`Renders failed for: ${out.failed.map((f) => `${f.screen || 'page'} @ ${f.width}`).join(', ')}.`);
                    process.exitCode = 1;
                }
                process.stdout.write(JSON.stringify(out) + '\n');
            }
            finally {
                await closeBrowserPool();
            }
            return;
        }
        if (args[1] === 'url') {
            const version = flag('--version');
            if (version !== undefined && !/^[1-9][0-9]*$/.test(version)) {
                log('The --version must be a whole number of 1 or more.');
                process.exit(2);
            }
            const ttl = flag('--ttl');
            if (ttl !== undefined && !/^[1-9][0-9]*$/.test(ttl)) {
                log('The --ttl must be a whole number of seconds between 1 and 300.');
                process.exit(2);
            }
            const minted = await mintMockupUrlCli({
                server,
                org,
                token: tokenFor(server, org, true) ?? '',
                fetch: fetchImpl,
                mockup: args[2],
                version: version ? Number(version) : undefined,
                screenshot: args.includes('--screenshot'),
                ttlSeconds: ttl ? Number(ttl) : undefined
            });
            process.stdout.write(JSON.stringify(minted) + '\n');
            return;
        }
        if (args[1] === 'bundle' || args[1] === 'shell' || args[1] === 'parts') {
            // A mockup made of parts, the project shell, and the list of a version's parts (AFB-20261114-0409)
            const token = tokenFor(server, org, true) ?? '';
            if (args[1] === 'shell') {
                const project = flag('--project');
                if (!project) {
                    log('Say which project: --project <key>.');
                    process.exit(2);
                }
                process.stdout.write(JSON.stringify(await pushShell({ server, org, token, fetch: fetchImpl, file: args[2], project, log })) + '\n');
                return;
            }
            if (args[1] === 'parts') {
                const version = flag('--version');
                process.stdout.write(JSON.stringify(await listParts({
                    server,
                    org,
                    token,
                    fetch: fetchImpl,
                    mockup: args[2],
                    version: version ? Number(version) : undefined
                })) + '\n');
                return;
            }
            const widths = (listFlag(args, '--widths') ?? '')
                .split(',')
                .map((w) => Number.parseInt(w, 10))
                .filter((w) => Number.isInteger(w) && w >= 200 && w <= 4000);
            const pushed = await pushBundle({
                server,
                org,
                token,
                fetch: fetchImpl,
                dir: args[2],
                item: flag('--item'),
                project: flag('--project'),
                mockup: flag('--mockup'),
                another: args.includes('--another'),
                title: flag('--title'),
                keepNotes: flag('--keep-file')
                    ? readFileSync(flag('--keep-file'), 'utf8')
                    : flag('--keep'),
                freeNotes: flag('--free-file')
                    ? readFileSync(flag('--free-file'), 'utf8')
                    : flag('--free'),
                screenshot: flag('--screenshot'),
                tailwindEntry: flag('--tailwind-entry'),
                projectRoot: flag('--project-root'),
                styleFile: flag('--style-file'),
                log
            });
            let renders;
            if (args.includes('--renders')) {
                const { readBundle } = await import('./bundle.js');
                // The screens a bundle declares also live in its screen and surface parts (the server reads the
                // composed page), so the render screens come from every markup part
                const marked = readBundle(args[2]).parts.filter((p) => p.kind === 'head' ||
                    p.kind === 'skeleton' ||
                    p.kind === 'screen' ||
                    p.kind === 'surface');
                try {
                    renders = await captureRenders({
                        server,
                        org,
                        token,
                        fetch: fetchImpl,
                        mockup: pushed.mockupId,
                        version: pushed.version,
                        screens: marked.flatMap((p) => screensOfPage(p.content)).slice(0, 12),
                        widths: widths.length ? widths : DEFAULT_RENDER_WIDTHS,
                        states: (listFlag(args, '--render-states') ?? '').split(',').filter(Boolean),
                        runNonce,
                        qualityChecks: true,
                        log
                    });
                }
                finally {
                    await closeBrowserPool();
                }
            }
            process.stdout.write(JSON.stringify(renders ? { ...pushed, renders } : pushed) + '\n');
            return;
        }
        if (args[1] === 'pull' && flag('--parts')) {
            const version = flag('--version');
            const pulled = await pullParts({
                server,
                org,
                token: tokenFor(server, org, true) ?? '',
                fetch: fetchImpl,
                mockup: args[2],
                out: flag('--parts'),
                version: version ? Number(version) : undefined,
                log
            });
            process.stdout.write(JSON.stringify(pulled) + '\n');
            return;
        }
        if (args[1] === 'pull') {
            // The HTML of a mockup, read to the end and saved to one new file outside any repo (AFB-20261111-0017)
            const out = flag('--out');
            if (!out) {
                log('Say where to save it: --out <file.html>, in a temporary folder outside the repo.');
                process.exit(2);
            }
            const version = flag('--version');
            if (version !== undefined && !/^[1-9][0-9]*$/.test(version)) {
                log('The --version must be a whole number of 1 or more.');
                process.exit(2);
            }
            const session = flag('--session');
            if (args.includes('--session') && (!session || session.startsWith('--'))) {
                log('Give the session id after --session.');
                process.exit(2);
            }
            const pulled = await pullMockup({
                server,
                org,
                token: tokenFor(server, org, true) ?? '',
                fetch: fetchImpl,
                mockup: args[2],
                out,
                version: version ? Number(version) : undefined,
                session,
                log
            });
            process.stdout.write(JSON.stringify(pulled) + '\n');
            return;
        }
        if (args[1] === 'kit') {
            const project = flag('--project');
            if (!project) {
                log('Say which project: --project <key>.');
                process.exit(2);
            }
            const kit = await pushKit({
                server,
                org,
                token: tokenFor(server, org, true) ?? '',
                fetch: fetchImpl,
                file: args[2],
                project,
                commit: flag('--commit'),
                summary: flag('--summary'),
                log
            });
            process.stdout.write(JSON.stringify(kit) + '\n');
            return;
        }
        const text = (inline, file) => {
            const path = flag(file);
            return path ? readFileSync(path, 'utf8') : flag(inline);
        };
        const result = await pushMockup({
            server,
            org,
            token: tokenFor(server, org, true) ?? '',
            fetch: fetchImpl,
            file: args[2],
            item: flag('--item'),
            project: flag('--project'),
            mockup: flag('--mockup'),
            another: args.includes('--another'),
            title: flag('--title'),
            keepNotes: text('--keep', '--keep-file'),
            freeNotes: text('--free', '--free-file'),
            screenshot: flag('--screenshot'),
            tailwindEntry: flag('--tailwind-entry'),
            projectRoot: flag('--project-root'),
            styleFile: flag('--style-file'),
            log
        });
        let renders;
        if (args.includes('--renders')) {
            // What a browser sees of every screen at every width is saved with the version (AFB-20261114-0409)
            const widths = (listFlag(args, '--widths') ?? '')
                .split(',')
                .map((w) => Number.parseInt(w, 10))
                .filter((w) => Number.isInteger(w) && w >= 200 && w <= 4000);
            try {
                renders = await captureRenders({
                    server,
                    org,
                    token: tokenFor(server, org, true) ?? '',
                    fetch: fetchImpl,
                    mockup: result.mockupId,
                    version: result.version,
                    screens: screensOfPage(readFileSync(args[2], 'utf8')),
                    widths: widths.length ? widths : DEFAULT_RENDER_WIDTHS,
                    states: (listFlag(args, '--render-states') ?? '').split(',').filter(Boolean),
                    runNonce,
                    qualityChecks: true,
                    log
                });
            }
            finally {
                await closeBrowserPool();
            }
        }
        process.stdout.write(JSON.stringify(renders ? { ...result, renders } : result) + '\n');
        return;
    }
    if (cmd === 'queue') {
        const sub = args[1];
        if (sub === 'retry' && args[2])
            log(queue.retry(args[2]) ? 'Queued again.' : 'No such queued write.');
        else if (sub === 'drop' && args[2])
            log(queue.drop(args[2]) ? 'Dropped.' : 'No such queued write.');
        else
            for (const e of queue.list())
                log(`${e.id}  ${e.state.padEnd(6)}  ${e.name}  ${e.key}${e.reason ? `  held: ${e.reason}` : ''}`);
        return;
    }
    if (cmd === 'logout') {
        const server = serverUrl();
        const org = orgFlag();
        store.delete(accountKey(server, org));
        // An older sign in under the plain host may be what this organisation was using, so it goes too
        if (org)
            store.delete(accountKey(server));
        log('Signed out.');
        return;
    }
    if (cmd === 'setup' || (cmd === 'hooks' && args[1] === 'setup')) {
        // `setup` is the older Claude Code command; `hooks setup <tool>` names the tool (claude or codex)
        const tool = (cmd === 'setup' ? 'claude' : args[2]);
        if (tool !== 'claude' && tool !== 'codex') {
            log('Say which tool: hooks setup claude|codex --org <slug> --server <url>.');
            process.exit(2);
        }
        const server = serverUrl();
        if (!validServer(server)) {
            log('--server takes a plain http or https address, with no spaces, quotes or sign in details.');
            process.exit(2);
        }
        const org = orgFlag();
        if (!org) {
            log('setup needs --org <slug>: the organisation the hooks send to.');
            process.exit(2);
        }
        const access = await checkOrgAccess({
            server,
            org,
            token: tokenFor(server, org),
            fetch: fetchImpl,
            fromEnv: Boolean(process.env.AFB_TOKEN)
        });
        if (!access.ok) {
            log(access.message);
            process.exit(1);
        }
        const result = runSetup({
            repo: flag('--dir') ?? process.cwd(),
            server,
            org,
            tool,
            shared: args.includes('--shared'),
            global: args.includes('--global'),
            // The hook command is the bare program name, so it has to be found on the PATH
            onPath: onGlobalPath(),
            configDir: configDir()
        });
        process.stdout.write(JSON.stringify(result) + '\n');
        if (!result.ok) {
            log(`Setup failed: ${result.error}`);
            process.exit(1);
        }
        for (const warning of result.warnings)
            log(`Warning: ${warning}`);
        log(result.changed
            ? `Wrote ${result.file}: ${result.added} hook(s) added, ${result.replaced} replaced, ${result.kept} other hook(s) kept.${result.backup ? ` The old file is backed up at ${result.backup}.` : ''}`
            : `${result.file} already has these hooks. Nothing was changed.`);
        return;
    }
    if (cmd !== 'mcp' && cmd !== 'login') {
        log('Usage: agent-flow-board mcp|login|logout --server <url>, setup --org <slug>, queue list|retry <id>|drop <id>, or mockup push <file.html>');
        process.exit(2);
    }
    const server = serverUrl();
    const org = orgFlag();
    const account = accountKey(server, org);
    // login --json is for an agent: the first line on stdout holds the code and the verifier it needs to approve the sign in through MCP
    const asJson = cmd === 'login' && args.includes('--json');
    if (asJson && !org) {
        log('login --json needs --org <slug>: the agent approves the sign in for that organisation.');
        process.exit(2);
    }
    const login = async () => {
        const r = await deviceLogin(server, fetchImpl, log, asJson
            ? {
                pkce: true,
                org,
                onCode: (c) => process.stdout.write(JSON.stringify(c) + '\n')
            }
            : { org });
        // The approval page is told the organisation, but an older server ignores that, so the token is still checked against the one asked for before it is kept
        if (org && !(await belongsToOrg(server, org, r.token))) {
            throw new Error(`That sign in is for a different organisation than ${org}. It was not saved. Run the sign in again and approve it for ${org}.`);
        }
        store.set(account, r.token);
        log('Signed in.');
        return r.token;
    };
    if (cmd === 'login') {
        await login();
        // The second line says it worked, with no token
        if (asJson)
            process.stdout.write(JSON.stringify({ signedIn: true, server, org }) + '\n');
        return;
    }
    await runBridge({
        server,
        org,
        fetch: fetchImpl,
        getToken: () => tokenFor(server, org, true),
        login,
        queue,
        stdin: process.stdin,
        stdout: process.stdout,
        log
    });
    // A background sign in may still be polling when the tool closes the bridge, and it must not keep this process alive
    setTimeout(() => process.exit(0), 500).unref();
}
main().catch(async (e) => {
    // An error message may name the signed address of a mockup page: it is redacted before it is printed (rule R1).
    // Loaded here, so the hooks and the MCP forwarder never load the browser code
    const { redactSignedAddress } = await import('./inspect/inspect.js');
    log(redactSignedAddress(String(e instanceof Error ? e.message : e)));
    process.exit(1);
});
