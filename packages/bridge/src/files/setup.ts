// THE FILE CHECK IN THE PERSON'S OWN SETTINGS OF A CODING TOOL, SO IT COVERS EVERY FOLDER (AFB-20261227-0707)
// These settings act in every session on this computer. So the change is shown first and written only with --yes, the old file is backed
// up, every other hook and key stays, and --remove takes out exactly what this command put in.

// IMPORTED DEP-MODULES
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
// IMPORTED MODULES
import { settingsTarget, writeSettingsFile } from '../hooks/setup.js';
import { samePath } from './places.js';

// -- TYPES -- //

export type FilesTool = 'claude' | 'codex' | 'gemini' | 'antigravity';
type Json = Record<string, unknown>;
export type FilesSetupResult =
	| {
			ok: true;
			tool: FilesTool;
			file: string;
			changed: boolean;
			written: boolean;
			/** What the file gets, in short. */
			hook: Json;
			/** The AFB folder, when this file can allow the tool to write there. */
			allows: string | null;
			backup: string | null;
			notes: string[];
	  }
	| { ok: false; error: string };

// -- CONSTANTS -- //

const FILES: Record<FilesTool, string[]> = {
	claude: ['.claude', 'settings.json'],
	codex: ['.codex', 'hooks.json'],
	gemini: ['.gemini', 'settings.json'],
	antigravity: ['.gemini', 'config', 'hooks.json']
};
const EVENT: Record<FilesTool, string> = {
	claude: 'PreToolUse',
	codex: 'PreToolUse',
	gemini: 'BeforeTool',
	antigravity: 'PreToolUse'
};
const MATCHER: Record<FilesTool, string> = {
	claude: '^(Write|Bash|PowerShell)$',
	codex: '^(apply_patch|Write|Bash|exec_command|shell|local_shell)$',
	gemini: '^(write_file|run_shell_command)$',
	antigravity: '^(write_file|write_to_file|create_file|run_command)$'
};
/** Antigravity groups its hooks under a name. This one is apart from the board hooks, which have their own. */
const ANTIGRAVITY_GROUP = 'agent-flow-board-files';
const OURS = /(^|[\\/\s"'])agent-flow-board(\.cmd|\.exe)?["']?\s+hook\s+files-[a-z]+/;

// -- FUNCTIONS -- //

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** The hook entry of one tool. It names no server and no organisation. */
export function filesHook(tool: FilesTool): Json {
	return {
		matcher: MATCHER[tool],
		hooks: [
			{
				type: 'command',
				command: `agent-flow-board hook files-${tool}`,
				// Gemini CLI counts in milliseconds, the others in seconds
				timeout: tool === 'gemini' ? 10_000 : 10
			}
		]
	};
}

/** An entry with this command's hook taken out, or null when nothing else is in it. */
function without(entry: unknown): unknown {
	if (!isObject(entry) || !Array.isArray(entry.hooks)) return entry;
	const hooks = entry.hooks.filter(
		(h) => !(isObject(h) && typeof h.command === 'string' && OURS.test(h.command))
	);
	if (hooks.length === entry.hooks.length) return entry;
	return hooks.length ? { ...entry, hooks } : null;
}

/** An object inside the settings, or an error when the person's file holds something else there. */
function part(at: Json, key: string): Json {
	const v = at[key];
	if (v === undefined) return {};
	if (!isObject(v)) throw new Error(`The "${key}" key of the settings file is not an object.`);
	return v;
}

/** The list of extra folders a tool may work in, with the AFB folder put in or taken out. The key goes when it held nothing else. */
function folders(
	settings: Json,
	group: string,
	key: string,
	roots: string[],
	remove: boolean
): Json {
	const inside = part(settings, group);
	const list = inside[key];
	if (list !== undefined && !Array.isArray(list))
		throw new Error(`The "${group}.${key}" key of the settings file is not a list.`);
	// The folders used before go too: the tool needs no access to a folder nothing is saved in any more
	const others = (list ?? []).filter(
		(x: unknown) => !(typeof x === 'string' && roots.some((r) => samePath(x, r)))
	);
	const gone = (list ?? []).length - others.length;
	const there = (list ?? []).some((x: unknown) => typeof x === 'string' && samePath(x, roots[0]));
	if (remove ? gone === 0 : there && gone === 1) return settings;
	const next: Json = { ...inside };
	if (remove && !others.length) delete next[key];
	else next[key] = remove ? others : [...others, roots[0]];
	const all: Json = { ...settings, [group]: next };
	if (!Object.keys(next).length) delete all[group];
	return all;
}

/** The settings after the change. Throws, with nothing written, when the file is not what this command can read. */
export function planFilesSetup(
	existing: string | null,
	tool: FilesTool,
	/** The AFB folder first, then the ones used before it. */
	roots: string[],
	remove = false
): { text: string; changed: boolean } {
	let settings: Json = {};
	if (existing !== null && existing.trim() !== '') {
		let parsed: unknown;
		try {
			parsed = JSON.parse(existing.replace(/^\uFEFF/, ''));
		} catch {
			throw new Error(
				`The settings file is not plain JSON (a comment or a trailing comma?), so it was not changed. Add this under "${EVENT[tool]}" by hand: ${JSON.stringify(filesHook(tool))}`
			);
		}
		if (!isObject(parsed)) throw new Error('The settings file is not a JSON object.');
		settings = parsed;
	}
	const event = EVENT[tool];
	const group = tool === 'antigravity' ? ANTIGRAVITY_GROUP : 'hooks';
	const hooks = part(settings, group);
	const list = hooks[event];
	if (list !== undefined && !Array.isArray(list))
		throw new Error(`The "${event}" key of the settings file is not a list.`);
	const entry = filesHook(tool);
	const merged: unknown[] = [];
	let placed = remove;
	for (const e of (list ?? []) as unknown[]) {
		const rest = without(e);
		if (rest !== null) merged.push(rest);
		// Written where it was, so a second run gives the same file
		if (rest !== e && !placed) {
			merged.push(entry);
			placed = true;
		}
	}
	if (!placed) merged.push(entry);
	const nextHooks: Json = { ...hooks, [event]: merged };
	if (!merged.length) delete nextHooks[event];
	let next: Json = { ...settings, [group]: nextHooks };
	if (!Object.keys(nextHooks).length) delete next[group];
	if (tool === 'claude')
		next = folders(next, 'permissions', 'additionalDirectories', roots, remove);
	if (tool === 'gemini') next = folders(next, 'context', 'includeDirectories', roots, remove);
	return {
		text: JSON.stringify(next, null, 2) + '\n',
		changed: JSON.stringify(settings) !== JSON.stringify(next)
	};
}

/** Whether the `agent-flow-board` a hook would start knows the file check. An older one answers {} and would check nothing. */
function installedKnows(): boolean {
	const r = spawnSync('agent-flow-board hook files-claude --probe', {
		shell: true,
		// Windows looks in the working folder first, and that may be anybody's repository
		cwd: homedir(),
		encoding: 'utf8',
		input: '{}',
		timeout: 10_000,
		windowsHide: true
	});
	return /\{"files":1\}/.test(r.stdout ?? '');
}

/** Shows the change, or writes it with `yes`. Never throws. */
export function runFilesSetup(o: {
	tool: FilesTool;
	yes: boolean;
	remove: boolean;
	root: string;
	previous?: string[];
	configDir: string;
	home?: string;
	now?: number;
	knows?: () => boolean;
}): FilesSetupResult {
	const file = join(o.home ?? homedir(), ...FILES[o.tool]);
	try {
		const target = settingsTarget(file);
		const existing = existsSync(target) ? readFileSync(target, 'utf8') : null;
		const plan = planFilesSetup(existing, o.tool, [o.root, ...(o.previous ?? [])], o.remove);
		if (o.yes && !o.remove && plan.changed && !(o.knows ?? installedKnows)())
			return {
				ok: false,
				error:
					'The installed agent-flow-board command does not know the file check, or is not on the PATH. Nothing was written. Update it first: npm install -g @agent-flow-board/bridge'
			};
		const notes: string[] = [];
		if (!o.remove && o.tool === 'codex')
			notes.push(
				`Codex writes only in the working folder. To let it write in the AFB folder, add this to ${join(o.home ?? homedir(), '.codex', 'config.toml')} under [sandbox_workspace_write]: writable_roots = [${JSON.stringify(o.root)}]`,
				'Codex runs a new hook only after you have looked at it once in its /hooks screen.'
			);
		if (!o.remove && o.tool === 'antigravity')
			notes.push(
				'Antigravity may ask before it writes in the AFB folder. Its editor may not run this kind of hook: see the table in the README of the bridge.'
			);
		let backup: string | null = null;
		const write = o.yes && plan.changed;
		if (write) {
			backup = writeSettingsFile(target, plan.text, existing, o.configDir, o.now);
			// A tool warns about an allowed folder that is not there
			if (!o.remove) mkdirSync(o.root, { recursive: true });
		}
		return {
			ok: true,
			tool: o.tool,
			file,
			changed: plan.changed,
			written: write,
			hook: { [EVENT[o.tool]]: [filesHook(o.tool)] },
			allows: o.tool === 'claude' || o.tool === 'gemini' ? o.root : null,
			backup,
			notes
		};
	} catch (error) {
		return {
			ok: false,
			error: `${file}: ${error instanceof Error ? error.message : String(error)}`
		};
	}
}
