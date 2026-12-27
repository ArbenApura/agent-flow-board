// THE FILE CHECK IN A PERSON'S OWN SETTINGS: SHOWN FIRST, MERGED, BACKED UP, AND TAKEN OUT AGAIN WITHOUT A TRACE (AFB-20261227-0707)

// IMPORTED TYPES
import type { FilesTool } from './setup.js';
// IMPORTED DEP-MODULES
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { planSetup } from '../hooks/setup.js';
import { runFilesSetup } from './setup.js';

// -- CONSTANTS -- //

const TOOLS: FilesTool[] = ['claude', 'codex', 'gemini', 'antigravity'];
const FILE: Record<FilesTool, string> = {
	claude: '.claude/settings.json',
	codex: '.codex/hooks.json',
	gemini: '.gemini/settings.json',
	antigravity: '.gemini/config/hooks.json'
};

// -- STATES -- //

let home = '';

// -- FUNCTIONS -- //

const at = (tool: FilesTool) => join(home, FILE[tool]);
const put = (tool: FilesTool, text: string) => {
	mkdirSync(dirname(at(tool)), { recursive: true });
	writeFileSync(at(tool), text);
};
const setup = (tool: FilesTool, over: { yes?: boolean; remove?: boolean; knows?: boolean } = {}) =>
	runFilesSetup({
		tool,
		yes: over.yes ?? true,
		remove: over.remove ?? false,
		root: join(home, 'Documents', 'AFB'),
		configDir: join(home, 'config'),
		home,
		knows: () => over.knows ?? true
	});

// -- LIFECYCLES -- //

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'afb-filesetup-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe.each(TOOLS)('setup for %s', (tool) => {
	it('writes nothing without a yes, and says what it would do', () => {
		const did = setup(tool, { yes: false });
		expect(did).toMatchObject({ ok: true, changed: true, written: false });
		expect(existsSync(at(tool))).toBe(false);
	});

	it('writes one hook with no server in it, and a second run changes nothing', () => {
		expect(setup(tool)).toMatchObject({ ok: true, written: true });
		const text = readFileSync(at(tool), 'utf8');
		expect(text.match(/agent-flow-board hook files-/g)).toHaveLength(1);
		expect(text).not.toContain('--server');
		expect(setup(tool)).toMatchObject({ ok: true, changed: false, written: false });
		expect(readFileSync(at(tool), 'utf8')).toBe(text);
	});

	it('keeps what the person has, backs it up, and removes only its own part', () => {
		const mine = {
			theme: 'dark',
			permissions: { allow: ['Bash(ls)'] },
			hooks: {
				PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-check' }] }],
				BeforeTool: [{ matcher: 'x', hooks: [{ type: 'command', command: 'my-check' }] }]
			}
		};
		put(tool, JSON.stringify(mine));
		const did = setup(tool);
		expect(did.ok && did.backup && JSON.parse(readFileSync(did.backup, 'utf8'))).toEqual(mine);
		expect(JSON.parse(readFileSync(at(tool), 'utf8'))).toMatchObject({
			theme: 'dark',
			permissions: { allow: ['Bash(ls)'] }
		});
		expect(setup(tool, { remove: true })).toMatchObject({ ok: true, written: true });
		expect(JSON.parse(readFileSync(at(tool), 'utf8'))).toEqual(mine);
	});

	it('does not touch a file it cannot read', () => {
		put(tool, '{ // a comment\n}');
		expect(setup(tool)).toMatchObject({ ok: false });
		expect(readFileSync(at(tool), 'utf8')).toBe('{ // a comment\n}');
	});

	it('writes nothing when the installed command does not know the check', () => {
		const did = setup(tool, { knows: false });
		expect(did).toMatchObject({ ok: false });
		expect(existsSync(at(tool))).toBe(false);
	});
});

describe('beside other settings', () => {
	it('lets Claude Code and Gemini CLI write in the AFB folder, once', () => {
		setup('claude');
		setup('gemini');
		const root = join(home, 'Documents', 'AFB');
		expect(JSON.parse(readFileSync(at('claude'), 'utf8')).permissions).toEqual({
			additionalDirectories: [root]
		});
		expect(JSON.parse(readFileSync(at('gemini'), 'utf8')).context).toEqual({
			includeDirectories: [root]
		});
		expect(existsSync(root)).toBe(true);
	});

	it('takes a folder used before out of the allowed ones', () => {
		const old = join(home, 'old');
		put('claude', JSON.stringify({ permissions: { additionalDirectories: ['/mine', old] } }));
		const root = join(home, 'Documents', 'AFB');
		const run = (remove: boolean) =>
			runFilesSetup({
				tool: 'claude',
				yes: true,
				remove,
				root,
				previous: [old],
				configDir: join(home, 'config'),
				home,
				knows: () => true
			});
		const allowed = () =>
			JSON.parse(readFileSync(at('claude'), 'utf8')).permissions.additionalDirectories;
		run(false);
		expect(allowed()).toEqual(['/mine', root]);
		expect(run(false)).toMatchObject({ changed: false });
		run(true);
		expect(allowed()).toEqual(['/mine']);
	});

	it('and the board hooks leave each other alone', () => {
		setup('codex');
		const board = planSetup(
			readFileSync(at('codex'), 'utf8'),
			'https://afb.example.com',
			'arbenger',
			'codex'
		);
		expect(board.ok && board.text).toContain('agent-flow-board hook files-codex');
		if (board.ok) put('codex', board.text);
		expect(setup('codex')).toMatchObject({ ok: true, changed: false });
		setup('codex', { remove: true });
		const left = readFileSync(at('codex'), 'utf8');
		expect(left).toContain('agent-flow-board hook codex');
		expect(left).not.toContain('files-codex');
	});
});
