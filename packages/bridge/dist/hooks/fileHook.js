// THE FILE CHECK AS EACH CODING TOOL CALLS IT BEFORE A TOOL RUNS: ITS PAYLOAD TO PATHS, AND THE REFUSAL IN ITS OWN SHAPE (AFB-20261227-0707)
// Apart from the board hooks: it needs no server and no sign in, and nothing it reads leaves this computer.
// Claude Code follows the shape the command check already uses on real runs. Antigravity was captured on a real run of its CLI (1.3.5,
// 2026-12-27): its tool is write_file with a Path, and an empty answer {} REFUSED the call there, so a pass is always said in words. Codex
// and Gemini CLI follow their documentation and were not captured.
// IMPORTED DEP-MODULES
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
// IMPORTED MODULES
import { places, readSettings } from '../files/places.js';
import { sweepFilesWhenDue } from '../files/sweep.js';
import { CODEX_SHELL, PATCH_PATH, patchText } from './adapters.js';
import { checkFiles } from './fileCheck.js';
import { shellTargets } from './shellTargets.js';
// -- FUNCTIONS -- //
const text = (v) => (typeof v === 'string' ? v : '');
const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
/** The shell a tool uses when it does not say which: PowerShell on Windows, a POSIX shell elsewhere. */
const usualShell = (platform) => platform === 'win32' ? 'powershell' : 'posix';
/** A command as a text, or as the list ["bash", "-lc", "..."], which also says the shell. */
function shellOf(v, platform) {
    if (typeof v === 'string')
        return v ? { command: v, kind: usualShell(platform) } : undefined;
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string'))
        return undefined;
    const m = /^(?:.*[\\/])?(bash|sh|zsh|pwsh|powershell)(?:\.exe)?$/i.exec(v[0] ?? '');
    const command = v.at(-1);
    if (!m || v.length < 3 || !command)
        return undefined;
    return { command, kind: /^p/i.test(m[1]) ? 'powershell' : 'posix' };
}
/** The files a patch adds, or moves another file to. A changed or deleted file is there already. */
function patchTargets(patch) {
    return [...patch.matchAll(PATCH_PATH)]
        .filter((m) => /^\*\*\* (?:Add File|Move to): /.test(m[0]))
        .map((m) => m[1]);
}
/** What a tool call would write, or null for a call this check has nothing to say about. */
export function fileCall(tool, p, platform = process.platform) {
    if (tool === 'antigravity') {
        const conversation = text(p.conversationId);
        const call = obj(p.toolCall);
        const args = obj(call.args);
        if (!conversation)
            return null;
        const base = {
            conversation: `agy-${conversation}`,
            cwd: text(args.Cwd) ||
                text(p.cwd) ||
                (Array.isArray(p.workspacePaths) ? text(p.workspacePaths[0]) : '') ||
                undefined
        };
        if (call.name === 'run_command')
            return { ...base, files: [], shell: shellOf(args.CommandLine, platform) };
        // write_to_file with a TargetFile is the name of older builds
        return /^(write_file|write_to_file|create_file)$/.test(text(call.name))
            ? { ...base, files: [text(args.Path) || text(args.TargetFile)] }
            : null;
    }
    const conversation = text(p.session_id);
    if (!conversation)
        return null;
    const name = text(p.tool_name);
    const input = obj(p.tool_input);
    const base = {
        conversation,
        agent: text(p.agent_id) || undefined,
        cwd: text(p.cwd) || undefined
    };
    if (tool === 'claude') {
        if (name === 'Write')
            return { ...base, files: [text(input.file_path)] };
        if (name !== 'Bash' && name !== 'PowerShell')
            return null;
        const kind = name === 'Bash' ? 'posix' : 'powershell';
        return { ...base, files: [], shell: { command: text(input.command), kind } };
    }
    if (tool === 'gemini') {
        if (name === 'write_file')
            return { ...base, files: [text(input.file_path)] };
        if (name !== 'run_shell_command')
            return null;
        const at = text(input.dir_path) || text(input.directory);
        return {
            ...base,
            cwd: at ? resolve(base.cwd ?? '.', at) : base.cwd,
            files: [],
            shell: shellOf(input.command, platform)
        };
    }
    if (tool === 'codex') {
        if (name === 'apply_patch')
            return { ...base, files: patchTargets(patchText(p.tool_input)) };
        if (name === 'Write')
            return { ...base, files: [text(input.file_path)] };
        if (!CODEX_SHELL.test(name))
            return null;
        const raw = input.command ?? input.cmd;
        const at = text(input.workdir);
        const cwd = at ? resolve(base.cwd ?? '.', at) : base.cwd;
        // A patch can also come through the shell
        const patch = Array.isArray(raw) ? raw.map(text).join('\n') : text(raw);
        if (/\bapply_patch\b/.test(patch) && patch.includes('*** Begin Patch'))
            return { ...base, cwd, files: patchTargets(patch) };
        return { ...base, cwd, files: [], shell: shellOf(raw, platform) };
    }
    return null;
}
/**
 * The answer as the tool reads it. For Antigravity "allow" is a pass-through (its documentation): the person's own permission rules and
 * prompts still apply. For the others an empty answer is that, and an "allow" would skip the person's prompt, so it is never said.
 */
export function fileAnswer(tool, reason) {
    if (!reason)
        return tool === 'antigravity' ? { decision: 'allow' } : {};
    if (tool === 'gemini' || tool === 'antigravity')
        return { decision: 'deny', reason };
    return {
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: reason,
            // Codex: the reason also rides as context, so the agent hears it if the deny is ignored
            ...(tool === 'codex' ? { additionalContext: reason } : {})
        }
    };
}
/** Runs the check for one tool call. The daily cleanup starts here too, because a person may have no other hook. */
export function runFileHook(tool, payload, o) {
    sweepFilesWhenDue(o.configDir, o.program);
    const call = fileCall(tool, payload);
    if (!call)
        return fileAnswer(tool, null);
    const at = places(undefined, o.configDir);
    const settings = readSettings(at, o.configDir);
    const files = call.files.filter(Boolean).map((f) => resolve(call.cwd ?? '.', f));
    if (call.shell)
        files.push(...shellTargets(call.shell.command, {
            kind: call.shell.kind,
            cwd: call.cwd,
            home: homedir(),
            desktop: at.desktop,
            documents: at.documents
        }));
    const reason = checkFiles(files, { at, roots: [settings.root, ...settings.previous] }, { dir: join(o.configDir, 'files-seen'), conversation: call.conversation, agent: call.agent });
    return fileAnswer(tool, reason);
}
