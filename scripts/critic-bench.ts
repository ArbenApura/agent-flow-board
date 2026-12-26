// THE PLANTED-BUG TEST OF THE CODE CRITIC (AFB-20261226-0520): yarn tsx scripts/critic-bench.ts build|prompt ...
//   build <case> <folder>                                     the case as an uncommitted change in a fresh repository, with the bugs planted
//   prompt <case> <folder> --skill <git ref|working> --out <file>  the critic's prompt, filled from the skill text of that version
// It answers one question: does a change to the critic skill keep finding the bugs it found before. The folder is outside this
// repository, its history holds only the parent commit, and the answers (tests/critic-bench/cases.json) never enter it or a prompt.
// The critic itself is started by an agent: this script only makes both ways start from the same tree and from the real skill text.

// IMPORTED DEP-MODULES
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

// -- TYPES -- //

type Edit = { file: string; find: string; replace: string };
type Plant = { id: string; mechanism: string; outsideDiff?: string; edits: Edit[] };
type Case = {
	id: string;
	commit: string;
	description: string;
	requirements: string[];
	lenses: string[];
	lanes: number[];
	plants: Plant[];
};

// -- CONSTANTS -- //

const ROOT = process.cwd();
const CASES = join(ROOT, 'tests', 'critic-bench', 'cases.json');
const SKILL = 'src/lib/server/system-skills/skills/flow-critic';
const MAX_BUFFER = 256 * 1024 * 1024;

// -- FUNCTIONS -- //

const git = (args: string[], cwd = ROOT, env: NodeJS.ProcessEnv = process.env): Buffer =>
	execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], {
		cwd,
		env,
		maxBuffer: MAX_BUFFER,
		stdio: ['ignore', 'pipe', 'pipe']
	});

const stop = (message: string): never => {
	process.stderr.write(`${message}\n`);
	process.exit(1);
};

const flag = (name: string) => {
	const at = process.argv.indexOf(name);
	return at < 0 ? undefined : process.argv[at + 1];
};

function caseOf(id: string | undefined): Case {
	const { cases } = JSON.parse(readFileSync(CASES, 'utf8')) as { cases: Case[] };
	return (
		cases.find((c) => c.id === id) ?? stop(`Name a case: ${cases.map((c) => c.id).join(', ')}.`)
	);
}

/** The case folder: outside this repository, so nothing here can be overwritten and git never sees it. */
function folderOf(raw: string | undefined): string {
	if (!raw) return stop('Name a folder outside this repository.');
	const full = resolve(raw);
	const from = relative(ROOT, full);
	if (!from || !(from.startsWith('..') || resolve(from) === from))
		return stop('The folder must be outside this repository.');
	return full;
}

/** Writes the parent commit's files with an index of its own, so this repository's index is never touched. */
function writeParent(commit: string, folder: string): void {
	const scratch = mkdtempSync(join(tmpdir(), 'afb-bench-'));
	try {
		const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
		git(['read-tree', `${commit}^`], ROOT, env);
		git(['checkout-index', '-a', '-f', `--prefix=${folder.split(sep).join('/')}/`], ROOT, env);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

function build(c: Case, folder: string): void {
	if (existsSync(folder) && readdirSync(folder).length)
		stop('The folder is not empty. Name a new one.');
	mkdirSync(folder, { recursive: true });
	writeParent(c.commit, folder);
	const who = ['-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid'];
	git(['init', '-q'], folder);
	git(['config', 'core.autocrlf', 'false'], folder);
	git(['add', '-A', '-f'], folder);
	git([...who, 'commit', '-q', '--no-verify', '-m', 'base'], folder);
	// The change under review, as an uncommitted tree
	const changed = git(['diff', '--name-status', '--no-renames', '-z', `${c.commit}^`, c.commit])
		.toString('utf8')
		.split('\0')
		.filter(Boolean);
	const written = new Map<string, Buffer>();
	for (let i = 0; i < changed.length; i += 2) {
		const [state, path] = [changed[i], changed[i + 1]];
		const full = join(folder, path);
		if (state === 'D') rmSync(full, { force: true });
		else {
			const bytes = git(['show', `${c.commit}:${path}`]);
			mkdirSync(dirname(full), { recursive: true });
			writeFileSync(full, bytes);
			written.set(path, bytes);
		}
	}
	const planted = new Set<string>();
	for (const plant of c.plants)
		for (const e of plant.edits) {
			const full = join(folder, e.file);
			const text = readFileSync(full, 'utf8');
			if (text.split(e.find).length !== 2)
				stop(`${plant.id}: the text to change is not there once.`);
			writeFileSync(
				full,
				text.replace(e.find, () => e.replace)
			);
			planted.add(e.file);
		}
	// The tree must be the real commit plus the plants and nothing else
	for (const [path, bytes] of written)
		if (readFileSync(join(folder, path)).equals(bytes) === planted.has(path))
			stop(`${path} is not what the commit and the plants say.`);
	process.stdout.write(
		`${JSON.stringify({ case: c.id, folder, changed: written.size, planted: planted.size })}\n`
	);
}

/** One skill file, from a commit or from the working tree. */
const skillText = (ref: string, file: string): string =>
	(ref === 'working'
		? readFileSync(join(ROOT, SKILL, file), 'utf8')
		: git(['show', `${ref}:${SKILL}/${file}`]).toString('utf8')
	).replace(/\r\n/g, '\n');

/** The sections of a Markdown file whose `## ` heading starts with one of the names. */
const sections = (text: string, names: string[]): string =>
	text
		.split(/^(?=## )/m)
		.filter((s) => names.some((n) => s.startsWith(`## ${n} `)))
		.map((s) => s.replace(/\n---\s*$/, '\n').trim())
		.join('\n\n');

function prompt(c: Case, folder: string): void {
	const ref = flag('--skill') ?? 'working';
	const out = flag('--out');
	if (!out) return stop('Say where the prompt goes: --out <file>.');
	folderOf(out);
	const template = skillText(ref, 'code-template.md');
	const start = template.indexOf('```markdown\n', template.indexOf('\n## Template'));
	const end = template.indexOf('\n---\n\n## Example Finding');
	if (start < 0 || end < 0) return stop('The template no longer has the shape this script reads.');
	// The template's own fence closes with a line of three backticks before the example
	const body = template
		.slice(start + '```markdown\n'.length, end)
		.trimEnd()
		.replace(/\n```$/, '');
	const root = folder.split(sep).join('/');
	const untracked = git(['ls-files', '--others', '--exclude-standard'], folder)
		.toString('utf8')
		.trim();
	const files = git(['diff', '--name-only', 'HEAD'], folder).toString('utf8').trim();
	const values: Record<string, string> = {
		PROJECT_DESCRIPTION: `Agent Flow Board: a multi-project board for agent-driven plans. SvelteKit with Svelte 5 runes and strict TypeScript, Tailwind 4, PostgreSQL through Drizzle with forced row level security, one operations layer behind the UI, /api/v1 and /mcp. The repository under review is the folder ${root}, not your working directory: read and run git there only.`,
		PASS_NUMBER: 'Pass 1 (Discovery)',
		DESCRIPTION: c.description,
		REQUIREMENTS: c.requirements.map((r) => `- ${r}`).join('\n'),
		SCOPE: 'Working tree against HEAD, one change, nothing committed.',
		DIFF_COMMANDS: `git -C "${root}" diff HEAD`,
		UNTRACKED_FILES: untracked || 'none',
		RENAMES: 'none',
		LANE_FILES: [files, untracked].filter(Boolean).join('\n'),
		GATE_RESULTS: 'not run (end-of-plan rhythm)',
		KNOWN_UNVERIFIED:
			'No gate ran and no screen was opened. The folder has no node_modules, so nothing can be run in it.',
		LENS_NAME: `Lenses ${c.lenses.join(', ')} (one critic, all merged)`,
		LENS_CHECKLIST: sections(
			skillText(ref, 'code-lenses.md'),
			c.lenses.map((l) => `Lens ${l}`)
		),
		LANE_CHECKLISTS: sections(
			skillText(ref, 'checklists.md'),
			c.lanes.map((n) => `Lane ${n}`)
		),
		// Only the packet form of the template has this one
		PACKET: flag('--packet') ?? 'none'
	};
	const filled = body.replace(/\{([A-Z_]+)\}/g, (_, name: string) =>
		name in values
			? values[name]
			: stop(`The template asks for {${name}}, which this script does not know.`)
	);
	const text = `${filled}\n\n### This run\nRead nothing outside ${root}${flag('--packet') ? ' and the packet folder' : ''}: no other folder of this computer, no other git history, no board tool, no web page. A run that did is thrown away.\n`;
	writeFileSync(resolve(out), text);
	// All the skill text a prompt can hold, so a changed checklist never passes for the same version
	const skillHash = createHash('sha256')
		.update([body, skillText(ref, 'code-lenses.md'), skillText(ref, 'checklists.md')].join('\0'))
		.digest('hex')
		.slice(0, 16);
	process.stdout.write(
		`${JSON.stringify({ case: c.id, skill: ref, characters: text.length, hash: skillHash })}\n`
	);
}

// -- RUN -- //

const [command, id, folder] = process.argv.slice(2);
if (command === 'build') build(caseOf(id), folderOf(folder));
else if (command === 'prompt') prompt(caseOf(id), folderOf(folder));
else
	stop(
		'Usage: critic-bench.ts build <case> <folder> | prompt <case> <folder> --skill <git ref|working> --out <file>'
	);
