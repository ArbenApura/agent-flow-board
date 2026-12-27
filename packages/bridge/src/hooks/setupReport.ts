// THE VERSIONS OF WHAT THIS PERSON HAS INSTALLED, SENT TO THE BOARD WHEN A CONVERSATION STARTS (AFB-20261227-0929)
// The board compares them with what it serves and answers what to update. Only version numbers, the names of skills the board installed
// and hashes leave this computer: never a path, a repo name or the text of a file. Every part is read on its own, so one that cannot be
// read is left out and never costs the others, and the repo's files are taken for hostile: regular files only, and never past a cap.

// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import {
	closeSync,
	existsSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	realpathSync,
	statSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// -- TYPES -- //

export type SetupTool = 'claude-code' | 'antigravity' | 'gemini' | 'codex';
/** A skill with the board's stamp is sent by name and version. A copy with no stamp may be the person's own, so it is a hash with no name. */
export type ReportedSkill =
	| { scope: 'user' | 'project'; name: string; version: string }
	| { scope: 'user' | 'project'; hash: string };
export type SetupReport = {
	bridge?: string;
	skills?: ReportedSkill[];
	rules?: string;
	prefs?: string;
};

// -- CONSTANTS -- //

/** The skills folder of each tool, under the home folder and under the repo (the folders the flow_skills tool of the board names). */
const SKILLS: Record<SetupTool, string> = {
	'claude-code': '.claude',
	gemini: '.gemini',
	antigravity: '.agents',
	codex: '.agents'
};
/** The rule files at the repo root, the tool's own first. A file with no block (it may only import another one) passes to the next. */
const RULE_FILES: Record<SetupTool, string[]> = {
	'claude-code': ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'],
	gemini: ['GEMINI.md', 'AGENTS.md', 'CLAUDE.md'],
	antigravity: ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md'],
	codex: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']
};
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const SKILL_NAME = /^flow(-[a-z0-9]+){0,6}$/;
const RULES_MARK = /^<!-- afb:flow-align rules (\d{1,6}\.\d{1,6}\.\d{1,6}) /m;
const PREFS_MARK = /^<!-- afb:flow-preferences (\d{1,6}\.\d{1,6}\.\d{1,6}) /m;
/** The marker the preferences block had before it moved to its own skill. Any version of it is old. */
const OLD_PREFS_MARK = /^<!-- afb:flow-align prefs\b/m;
const MAX_BYTES = 1024 * 1024;
/** What all skill files together may take. The skills of the board are about half a megabyte, and a start hook must stay quick. */
const MAX_SKILL_BYTES = 4 * 1024 * 1024;
const MAX_SKILLS = 40;
const MAX_FILES = 40;
const MAX_LEVELS = 40;

// -- FUNCTIONS -- //

/** What a part answers, or undefined when reading it failed. */
function attempt<T>(read: () => T): T | undefined {
	try {
		return read();
	} catch {
		return undefined;
	}
}

/** The text of a regular file of at most the cap. A pipe, a device, a folder or a larger file is not read. */
export function readCapped(path: string, max = MAX_BYTES): string | null {
	const at = statSync(path);
	if (!at.isFile() || at.size > max) return null;
	const fd = openSync(path, 'r');
	try {
		// One byte more than the cap, so a file that grew since the look is seen and refused
		const bytes = Buffer.alloc(Math.min(at.size, max) + 1);
		let size = 0;
		while (size < bytes.length) {
			const n = readSync(fd, bytes, size, bytes.length - size, null);
			if (n === 0) break;
			size += n;
		}
		return size === bytes.length ? null : bytes.toString('utf8', 0, size);
	} finally {
		closeSync(fd);
	}
}

/** LF line endings and no byte order mark, as the board normalises a skill file before it hashes it. */
const normalize = (raw: string) =>
	(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/\r\n/g, '\n');

/** Reads a skill file and takes its size off what is left for all of them. Past that nothing more is read. */
function readSkillFile(path: string, left: { bytes: number }): string | null {
	const text = readCapped(path, Math.min(MAX_BYTES, left.bytes));
	if (text !== null) left.bytes -= Buffer.byteLength(text);
	return text;
}

/** The hash the board keeps for each released skill: every .md file in name order, as its name, a line break, its text and a line break. */
export function hashSkill(folder: string, left = { bytes: MAX_SKILL_BYTES }): string | null {
	const names = readdirSync(folder)
		.filter((f) => f.endsWith('.md'))
		.sort((a, b) => (a < b ? -1 : 1));
	if (!names.length || names.length > MAX_FILES) return null;
	const hash = createHash('sha256');
	for (const name of names) {
		const text = readSkillFile(join(folder, name), left);
		if (text === null) return null;
		hash.update(`${name}\n${normalize(text)}\n`, 'utf8');
	}
	return hash.digest('hex');
}

/** The version the board stamped into a SKILL.md, read from its front matter only. */
function stampOf(folder: string, left: { bytes: number }): string | undefined {
	const text = normalize(readSkillFile(join(folder, 'SKILL.md'), left) ?? '');
	if (!text.startsWith('---\n')) return undefined;
	const front = text.slice(0, Math.max(0, text.indexOf('\n---', 3)));
	return /^afb-version: *(\d{1,6}\.\d{1,6}\.\d{1,6}) *$/m.exec(front)?.[1];
}

/** The top folder of the repo a folder is in, or the folder itself when it is in none. */
export function repoRoot(cwd: string): string {
	let at = resolve(cwd);
	for (let i = 0; i < MAX_LEVELS; i++) {
		// A linked worktree has a file named .git, which counts as well
		if (existsSync(join(at, '.git'))) return at;
		const up = dirname(at);
		if (up === at) break;
		at = up;
	}
	return resolve(cwd);
}

/** Whether a skill folder and the .md files in it, with every link followed, are still under the repo's folder. */
function staysInside(skill: string, repo: string): boolean {
	const top = realpathSync(repo);
	const files = readdirSync(skill).filter((f) => f.endsWith('.md'));
	if (files.length > MAX_FILES) return false;
	return [skill, ...files.map((f) => join(skill, f))].every((path) => {
		const way = relative(top, realpathSync(path));
		return way !== '' && !isAbsolute(way) && way.split(sep)[0] !== '..';
	});
}

/** The flow skills of a tool, `own` being its folder of the person. The copy in the home folder is the one the tool uses when both are there, so the repo's is left out then. */
function installedSkills(tool: SetupTool, own: string, root: string | null): ReportedSkill[] {
	const out: ReportedSkill[] = [];
	const seen = new Set<string>();
	const left = { bytes: MAX_SKILL_BYTES };
	const places: ['user' | 'project', string | null][] = [
		['user', own],
		['project', root && join(root, SKILLS[tool])]
	];
	for (const [scope, base] of places) {
		if (!base) continue;
		const folder = join(base, 'skills');
		const names = attempt(() => readdirSync(folder).filter((n) => SKILL_NAME.test(n))) ?? [];
		for (const name of names.sort().slice(0, MAX_SKILLS)) {
			if (seen.has(name) || out.length >= MAX_SKILLS) continue;
			const at = join(folder, name);
			// A repo is somebody else's work: a link in it that leads out of it is not followed
			if (scope === 'project' && !attempt(() => staysInside(at, root as string))) continue;
			const version = attempt(() => stampOf(at, left));
			const hash = version ? null : attempt(() => hashSkill(at, left));
			if (!version && !hash) continue;
			seen.add(name);
			out.push(version ? { scope, name, version } : { scope, hash: hash as string });
		}
	}
	return out;
}

/** The versions of the two marked blocks, each from the first rule file that holds one. */
function blocks(tool: SetupTool, root: string): Pick<SetupReport, 'rules' | 'prefs'> {
	const out: Pick<SetupReport, 'rules' | 'prefs'> = {};
	for (const name of RULE_FILES[tool]) {
		const text = normalize(attempt(() => readCapped(join(root, name))) ?? '');
		out.rules ??= RULES_MARK.exec(text)?.[1];
		out.prefs ??= PREFS_MARK.exec(text)?.[1] ?? (OLD_PREFS_MARK.test(text) ? '0.0.0' : undefined);
	}
	return out;
}

/** The version of this bridge, from the package.json beside its dist folder. */
export function ownVersion(): string | undefined {
	return attempt(() => {
		const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
		const version = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
		return typeof version === 'string' && VERSION.test(version) ? version : undefined;
	});
}

/** The whole report. Never throws: what cannot be read is left out, and the object itself says the bridge can report. */
export function setupReport(
	tool: SetupTool,
	cwd: string | undefined,
	/** Another home folder (tests). With one, CLAUDE_CONFIG_DIR is not looked at. */
	home?: string,
	env: NodeJS.ProcessEnv = process.env
): SetupReport {
	// Claude Code keeps its own folder where CLAUDE_CONFIG_DIR says, and loads the skills from there
	const moved = tool === 'claude-code' && !home ? env.CLAUDE_CONFIG_DIR : undefined;
	const own = moved || join(home ?? homedir(), SKILLS[tool]);
	const root = cwd && isAbsolute(cwd) ? (attempt(() => repoRoot(cwd)) ?? null) : null;
	return {
		bridge: ownVersion(),
		skills: attempt(() => installedSkills(tool, own, root)),
		...(root ? attempt(() => blocks(tool, root)) : {})
	};
}
