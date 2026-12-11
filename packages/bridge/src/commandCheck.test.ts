// THE COMMAND CHECK: EACH CERTAIN HANG IS REFUSED WITH THE FIXED COMMAND, EACH SAFE TWIN PASSES, WARNINGS NEVER REFUSE, AND THE
// SAME COMMAND A THIRD TIME IN 15 MINUTES IS NAMED (AFB-20261211-0608)

// IMPORTED DEP-MODULES
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { claude, codex, gemini, runHook } from './hooks/adapters.js';
import {
	checkCommand,
	commandAnswer,
	countRepeat,
	splitCommand,
	type ShellCall
} from './hooks/commandCheck.js';

// -- CONSTANTS -- //

const HOME = mkdtempSync(join(tmpdir(), 'afb-command-check-'));

// -- FUNCTIONS -- //

const verdict = (command: string, extra: Partial<ShellCall> = {}) =>
	checkCommand({ command, ...extra });

afterAll(() => rmSync(HOME, { recursive: true, force: true }));

describe('splitting a command line', () => {
	it('keeps quoted text as one word and skips here-document and here-string bodies', () => {
		expect(splitCommand('git log --grep "rebase -i" && echo ok')?.map((s) => s.words)).toEqual([
			['git', 'log', '--grep', 'rebase -i'],
			['echo', 'ok']
		]);
		const heredoc = "git commit -F - <<'EOF'\nfix: stop tail -f\nyarn dev\nEOF\necho done";
		expect(splitCommand(heredoc)?.map((s) => s.words[0])).toEqual(['git', 'echo']);
		const here = "$text = @'\nRead-Host here\n'@\nWrite-Output $text";
		expect(splitCommand(here)?.map((s) => s.words[0])).toEqual(['$text', 'Write-Output']);
	});

	it('marks a piped and a backgrounded command, and gives up on an open quote', () => {
		const segs = splitCommand('tail -f log | head -n 5; yarn dev &');
		expect(segs?.map((s) => [s.words[0], s.piped, s.background])).toEqual([
			['tail', true, false],
			['head', false, false],
			['yarn', false, true]
		]);
		expect(splitCommand('echo "open')).toBeNull();
		expect(splitCommand('node x.js 2>&1')?.[0].background).toBe(false);
	});
});

describe('the refusals', () => {
	const refused: [string, Partial<ShellCall>?][] = [
		['yarn dev'],
		['yarn dev:local'],
		['npm run dev'],
		['pnpm preview'],
		['yarn build && yarn preview'],
		['vite'],
		['npx vite --port 7173'],
		['jest --watch'],
		['yarn test --watch'],
		['tsc -w'],
		['tail -f server.log'],
		['Get-Content log.txt -Wait'],
		['docker compose logs -f app'],
		['docker compose up'],
		['docker-compose up web'],
		['$name = Read-Host "Name?"'],
		['Get-Credential'],
		['pause'],
		['$c = $Host.UI.PromptForChoice("a", "b", $opts, 0)'],
		['git rebase -i HEAD~3'],
		['git -C repo add -p'],
		['git add --interactive'],
		['watch -n 1 ls'],
		['bash -c "yarn dev"'],
		['bash -lc "yarn dev"'],
		['cmd /c "yarn dev"'],
		['cd web && yarn dev'],
		['yarn dev; & "C:\\tools\\x.exe"'],
		['git add -ip'],
		['git commit -p'],
		['$x = $(Read-Host)'],
		['yarn vitest --watch']
	];
	for (const [command, extra] of refused)
		it(`refuses ${command}`, () => {
			const v = verdict(command, extra);
			expect(v.deny, command).toMatch(/^Refused by the agent-flow-board command check: /);
		});

	it('names the fixed command', () => {
		expect(verdict('docker compose up').deny).toContain('docker compose up -d');
		expect(verdict('yarn dev').deny).toContain('run_in_background');
	});

	it('refuses an interactive git command and a prompt even in the background', () => {
		expect(verdict('git rebase -i main', { background: true }).deny).toBeTruthy();
		expect(verdict('Read-Host', { timeout: true }).deny).toBeTruthy();
	});
});

describe('the safe twins', () => {
	const safe: [string, Partial<ShellCall>?][] = [
		['git log --grep "rebase -i"'],
		['echo "use vim"'],
		['rg less src'],
		['git commit -m "fix vitest watch and yarn dev"'],
		["git commit -F - <<'EOF'\nfix: tail -f and Read-Host\nEOF"],
		['git commit -m "$(cat <<\'EOF\'\nfix: yarn dev and vitest\nEOF\n)"'],
		['yarn vitest related --run src/a.ts'],
		['vitest run'],
		['yarn vitest --run'],
		['CI=true vitest'],
		['vitest list'],
		['vitest --watch=false'],
		['yarn dev', { background: true }],
		['yarn dev', { timeout: true }],
		['timeout 20 yarn dev'],
		['nohup yarn dev > dev.log 2>&1 &'],
		['Start-Process yarn -ArgumentList dev'],
		['yarn build'],
		['npx vite build'],
		['docker compose up -d'],
		['docker compose up --detach web'],
		['docker compose -f compose.yml up -d'],
		['docker compose up --abort-on-container-exit'],
		['docker compose logs --tail 50'],
		['docker compose -f compose.yml logs --tail 50'],
		['tail -f server.log | head -n 20'],
		['tail -n 100 server.log'],
		["$t = @'\nRead-Host here\n'@\nWrite-Output $t"],
		['GIT_EDITOR=true git rebase --continue'],
		['git rebase --continue'],
		['git commit --amend --no-edit'],
		['GIT_SEQUENCE_EDITOR="sed -i s/pick/fixup/" git rebase -i HEAD~2'],
		['Get-Content log.txt -Tail 100'],
		['echo "unclosed'],
		// Found by the code review: a search for a prompt word, commit --include, wrappers that background or time a shell string,
		// a PowerShell job, brackets and continuations that hold the flag, version calls and editors named another way
		['rg Read-Host src'],
		['Get-Help Get-Credential'],
		['git log -S Read-Host'],
		['git commit -i a.ts -m "x"'],
		['nohup bash -c "yarn dev > out.log 2>&1" &'],
		['bash -c "yarn dev" &'],
		['timeout 60 bash -c "yarn dev"'],
		['timeout 30 powershell -Command "yarn dev"'],
		['Start-Job { yarn dev }'],
		['yarn vitest ${FILE} --run'],
		['yarn vitest related src/{a,b}.ts --run'],
		['docker compose up \\\n  -d'],
		['yarn vitest `\n related --run f.ts'],
		['vite --version'],
		['git -c sequence.editor=true rebase -i HEAD~2'],
		["$env:GIT_SEQUENCE_EDITOR='true'; git rebase -i HEAD~2"],
		['vitest'],
		['yarn vitest related src/a.ts']
	];
	for (const [command, extra] of safe)
		it(`lets ${command.split('\n')[0]} run`, () => {
			expect(verdict(command, extra).deny, command).toBeUndefined();
		});
});

describe('the warnings', () => {
	it('warns, never refuses, on pagers, a commit with no message, npm in a Yarn repo and a long gate', () => {
		expect(verdict('less README.md')).toMatchObject({
			warn: expect.stringContaining('interactive')
		});
		expect(verdict('git commit')).toMatchObject({ warn: expect.stringContaining('-m') });
		expect(verdict('git commit -am "x"').warn).toBeUndefined();
		expect(checkCommand({ command: 'npm install' }, { yarnRepo: true }).warn).toContain('Yarn');
		expect(
			checkCommand({ command: 'npx prettier --write a.ts' }, { yarnRepo: true }).warn
		).toContain('Yarn');
		expect(checkCommand({ command: 'npm install' }, { yarnRepo: false }).warn).toBeUndefined();
		expect(verdict('yarn check').warn).toContain('timeout');
		expect(verdict('yarn check', { timeout: true }).warn).toBeUndefined();
		expect(verdict('yarn test', { background: true }).warn).toBeUndefined();
		for (const c of ['less a', 'git commit', 'yarn check']) expect(verdict(c).deny).toBeUndefined();
		// vitest watches only with a terminal attached, so it is a warning with the fixed command
		expect(verdict('vitest related src/a.ts').warn).toContain('vitest related --run src/a.ts');
		expect(verdict('vitest run').warn).toBeUndefined();
	});
});

describe('the repeat counter', () => {
	const dir = join(HOME, 'commands');
	it('names the same command the third time in 15 minutes, and stores only hashes', () => {
		// The real clock: the day-old cleanup compares the given time with the files' real times
		const t = Date.now();
		expect(countRepeat(dir, 'conv-repeat-0001', 'yarn  lint', t)).toBe(1);
		expect(countRepeat(dir, 'conv-repeat-0001', 'yarn lint', t + 1000)).toBe(2);
		expect(countRepeat(dir, 'conv-repeat-0001', 'yarn lint', t + 2000)).toBe(3);
		// Another conversation and an old run do not count
		expect(countRepeat(dir, 'conv-repeat-0002', 'yarn lint', t + 3000)).toBe(1);
		// Past 15 minutes only the newest earlier run still counts
		expect(countRepeat(dir, 'conv-repeat-0001', 'yarn lint', t + 15 * 60 * 1000 + 1500)).toBe(2);
		expect(readFileSync(join(dir, 'conv-repeat-0001.log'), 'utf8')).not.toContain('lint');
		// A bad line is skipped, a bad conversation id is never a file name
		writeFileSync(join(dir, 'conv-repeat-0003.log'), 'garbage\n');
		expect(countRepeat(dir, 'conv-repeat-0003', 'ls', t)).toBe(1);
		expect(countRepeat(dir, '../../evil', 'ls', t)).toBe(0);
		expect(readdirSync(dir).sort()).toEqual([
			'conv-repeat-0001.log',
			'conv-repeat-0002.log',
			'conv-repeat-0003.log'
		]);
	});

	it('adds the repeat line to the answer, and never counts a refused command', () => {
		const o = { conversation: 'conv-repeat-0004', logDir: join(HOME, 'answers'), now: 1 };
		for (let n = 0; n < 4; n++) expect(commandAnswer({ command: 'yarn dev' }, o).deny).toBeTruthy();
		const run = () => commandAnswer({ command: 'node build.js' }, o).warn;
		expect(run()).toBeUndefined();
		expect(run()).toBeUndefined();
		expect(run()).toContain('ran 2 times');
		// Every second run after the third, not every run
		expect(run()).toBeUndefined();
		expect(run()).toContain('ran 4 times');
		// A read-only look is never counted
		for (let n = 0; n < 5; n++)
			expect(commandAnswer({ command: 'git status' }, o).warn).toBeUndefined();
	});
});

describe('the command event in each tool', () => {
	const sid = 'command-session-0001';
	const pre = (tool_name: string, tool_input: Record<string, unknown>) => ({
		hook_event_name: 'PreToolUse',
		session_id: sid,
		tool_name,
		tool_input
	});
	const neverCalled = async () => {
		throw new Error('the board was called');
	};

	it('refuses in Claude Code with a deny and the reason, with no server call and no sign-in', async () => {
		const out = await runHook(claude, '', pre('Bash', { command: 'yarn dev' }), neverCalled);
		expect(out).toEqual({
			hookSpecificOutput: {
				hookEventName: 'PreToolUse',
				permissionDecision: 'deny',
				permissionDecisionReason: expect.stringContaining('run_in_background')
			}
		});
		expect(
			await runHook(
				claude,
				'',
				pre('Bash', { command: 'yarn dev', run_in_background: true }),
				neverCalled
			)
		).toEqual({});
		expect(
			await runHook(claude, '', pre('PowerShell', { command: 'Get-ChildItem' }), neverCalled)
		).toEqual({});
		const warned = await runHook(claude, '', pre('Bash', { command: 'git commit' }), neverCalled);
		expect(warned).toMatchObject({
			hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: expect.any(String) }
		});
		expect(JSON.stringify(warned)).not.toContain('"allow"');
	});

	it('refuses in Codex with the reason also as context, and leaves a patch alone', async () => {
		// The usual Codex form hands a shell its command as the last argument
		const out = await runHook(
			codex,
			'',
			pre('exec_command', { cmd: ['bash', '-lc', 'yarn dev'] }),
			neverCalled
		);
		expect(out).toMatchObject({
			hookSpecificOutput: {
				permissionDecision: 'deny',
				additionalContext: expect.stringContaining('run_in_background')
			}
		});
		// An argument list keeps its quoting: a commit message that names a prompt word is no prompt
		expect(
			await runHook(
				codex,
				'',
				pre('exec_command', { cmd: ['git', 'commit', '-m', 'fix Read-Host prompt'] }),
				neverCalled
			)
		).toEqual({});
		expect(
			codex.toEvent('', pre('shell', { command: 'apply_patch <<EOF\n*** Update File: a.ts\nEOF' }))
		).toBeNull();
	});

	it('refuses in Gemini with decision deny', async () => {
		const out = await runHook(
			gemini,
			'',
			{
				hook_event_name: 'BeforeTool',
				session_id: sid,
				tool_name: 'run_shell_command',
				tool_input: { command: 'tail -f a.log' }
			},
			neverCalled
		);
		expect(out).toMatchObject({ decision: 'deny', reason: expect.stringContaining('tail -n') });
	});

	it('uses the computer-side answer when one is given', async () => {
		const out = await runHook(
			claude,
			'',
			pre('Bash', { command: 'ls' }),
			neverCalled,
			undefined,
			() => ({
				warn: 'local'
			})
		);
		expect(out).toEqual({
			hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'local' }
		});
	});
});
