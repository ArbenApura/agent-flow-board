// EACH TOOL'S PAYLOAD TO PATHS, THE REFUSAL IN ITS OWN SHAPE, AND THE WHOLE HOOK ONCE (AFB-20261227-0707)

// IMPORTED DEP-MODULES
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { fileAnswer, fileCall, runFileHook } from './fileHook.js';

// -- CONSTANTS -- //

const ID = '11111111-2222-3333-4444-555555555555';
const PATCH = [
	'*** Begin Patch',
	'*** Add File: notes/a.md',
	'+hello',
	'*** Update File: src/b.ts',
	'*** Move to: ../out/b.ts',
	'*** Delete File: c.ts',
	'*** End Patch'
].join('\n');

// -- STATES -- //

let dir = '';

// -- FUNCTIONS -- //

const call = (tool_name: string, tool_input: unknown) => ({
	session_id: ID,
	cwd: '/work',
	tool_name,
	tool_input
});

// -- LIFECYCLES -- //

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'afb-filehook-'));
	// The daily cleanup is noted as done, so no test starts a process
	writeFileSync(join(dir, 'files-swept'), '');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the payloads', () => {
	it('reads Claude Code: a written file, both shells and the subagent', () => {
		expect(
			fileCall('claude', { ...call('Write', { file_path: '/x/a.md' }), agent_id: 'h1' })
		).toMatchObject({ files: ['/x/a.md'], agent: 'h1' });
		expect(fileCall('claude', call('Bash', { command: 'ls' }))?.shell?.kind).toBe('posix');
		expect(fileCall('claude', call('PowerShell', { command: 'ls' }))?.shell?.kind).toBe(
			'powershell'
		);
		expect(fileCall('claude', call('Read', { file_path: '/x' }))).toBeNull();
	});

	it('reads Codex: every added or moved file of a patch, also through the shell, and a command list', () => {
		const files = ['notes/a.md', '../out/b.ts'];
		expect(fileCall('codex', call('apply_patch', { command: PATCH }))?.files).toEqual(files);
		expect(
			fileCall(
				'codex',
				call('shell', { command: ['bash', '-lc', `apply_patch <<'E'\n${PATCH}\nE`] })
			)?.files
		).toEqual(files);
		expect(
			fileCall('codex', call('shell', { command: ['bash', '-lc', 'ls'] }), 'win32')?.shell
		).toEqual({ command: 'ls', kind: 'posix' });
		expect(fileCall('codex', call('exec_command', { cmd: 'ls' }), 'win32')?.shell?.kind).toBe(
			'powershell'
		);
	});

	it('reads Gemini CLI and Antigravity', () => {
		expect(fileCall('gemini', call('write_file', { file_path: 'a.md' }))?.files).toEqual(['a.md']);
		expect(
			fileCall('gemini', call('run_shell_command', { command: 'ls' }), 'linux')?.shell?.kind
		).toBe('posix');
		const agy = (name: string, args: unknown) => ({
			conversationId: ID,
			workspacePaths: ['/work'],
			toolCall: { name, args }
		});
		// As captured from the CLI: the file is in Path. Older builds say write_to_file and TargetFile
		expect(fileCall('antigravity', agy('write_to_file', { TargetFile: '/x/a.md' }))?.files).toEqual(
			['/x/a.md']
		);
		expect(
			fileCall('antigravity', agy('write_file', { Path: '/x/a.md', Content: 'x' }))
		).toMatchObject({ files: ['/x/a.md'], conversation: `agy-${ID}`, cwd: '/work' });
		expect(
			fileCall('antigravity', agy('run_command', { CommandLine: 'ls', Cwd: '/y' }), 'linux')
		).toMatchObject({ cwd: '/y', shell: { command: 'ls', kind: 'posix' } });
	});

	it('has nothing to say for a payload it does not know', () => {
		for (const tool of ['claude', 'codex', 'gemini', 'antigravity', 'other'])
			expect(fileCall(tool, {})).toBeNull();
	});
});

describe('the answers', () => {
	it('have the shape each tool reads, and a pass never skips the prompt of the person', () => {
		for (const tool of ['claude', 'codex', 'gemini']) expect(fileAnswer(tool, null)).toEqual({});
		// An empty answer refused every call on a real run of Antigravity; its "allow" is a pass-through
		expect(fileAnswer('antigravity', null)).toEqual({ decision: 'allow' });
		expect(runFileHook('antigravity', {}, { configDir: dir, program: 'none' })).toEqual({
			decision: 'allow'
		});
		expect(fileAnswer('claude', 'why')).toEqual({
			hookSpecificOutput: {
				hookEventName: 'PreToolUse',
				permissionDecision: 'deny',
				permissionDecisionReason: 'why'
			}
		});
		expect(fileAnswer('gemini', 'why')).toEqual({ decision: 'deny', reason: 'why' });
		expect(fileAnswer('antigravity', 'why')).toEqual({ decision: 'deny', reason: 'why' });
	});
});

describe('the whole hook', () => {
	it('refuses a new file in the home folder once, and passes a file in a folder that is there', () => {
		const o = { configDir: dir, program: 'none' };
		const at = join(homedir(), `afb-test-${Date.now()}.md`);
		const said = runFileHook('claude', call('Write', { file_path: at }), o);
		expect(JSON.stringify(said)).toContain('permissionDecision":"deny');
		const there = join(dir, 'there');
		mkdirSync(there);
		expect(runFileHook('claude', call('Write', { file_path: join(there, 'a.md') }), o)).toEqual({});
	});
});
