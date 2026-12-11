// GIT HOOKS INSTALLER (AFB-20261211-0641): run by yarn prepare, and by hand with tsx scripts/git-hooks.ts
// Installs a pre-commit hook that runs prettier --check on the staged files only, so a commit never carries the formatting
// that the CI format check would refuse. It adds no dependency, never rewrites a file and never blocks an install: outside a
// git checkout, in CI, or on any error it does nothing. A pre-commit hook the person wrote is kept (only one that carries the
// marker below is replaced). git commit-tree runs no hook, so /flow-commit runs the same check itself on that route.

// IMPORTED DEP-MODULES
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// -- TYPES -- //

export type InstallResult =
	| { action: 'skipped'; reason: string }
	| { action: 'kept'; path: string }
	| { action: 'unchanged'; path: string }
	| { action: 'written'; path: string };

// -- CONSTANTS -- //

export const MARKER = '# afb-managed pre-commit hook';

/** The hook itself: plain sh, so it runs in Git for Windows and on Linux with no tsx at commit time. LF only. */
export const HOOK_SCRIPT = [
	'#!/bin/sh',
	MARKER,
	'# Written by scripts/git-hooks.ts (yarn prepare). It checks the formatting of the staged files only and never changes them.',
	'root=$(git rev-parse --show-toplevel) || exit 0',
	'cd "$root" || exit 0',
	'if ! command -v node >/dev/null 2>&1; then',
	'\techo "pre-commit: node is not on PATH here; the format check was skipped"',
	'\texit 0',
	'fi',
	'prettier="node_modules/prettier/bin/prettier.cjs"',
	'if [ ! -f "$prettier" ]; then',
	'\techo "pre-commit: prettier is not installed (run yarn install); the format check was skipped"',
	'\texit 0',
	'fi',
	'if ! git diff --cached --name-only --diff-filter=AM --no-renames -z | xargs -0 -r node "$prettier" --check --ignore-unknown --; then',
	'\techo ""',
	'\techo "pre-commit: the files above are not formatted. Run yarn prettier --write <files>, git add them and commit again."',
	'\texit 1',
	'fi',
	''
].join('\n');

// -- FUNCTIONS -- //

/** Whether an existing hook may be replaced: only when there is none, or when it is one this script wrote. */
export function mayReplace(existing: string | null): boolean {
	return existing === null || existing.includes(MARKER);
}

/** The folder git runs hooks from (honours worktrees and core.hooksPath), or null outside a git checkout. */
export function hooksDir(cwd: string): string | null {
	try {
		const out = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
			cwd,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
		if (!out) return null;
		return isAbsolute(out) ? out : resolve(cwd, out);
	} catch {
		return null;
	}
}

/** Installs or refreshes the hook. Never throws: every failure becomes a skipped result. */
export function install(
	cwd: string = process.cwd(),
	env: NodeJS.ProcessEnv = process.env,
	findHooksDir: (cwd: string) => string | null = hooksDir
): InstallResult {
	try {
		if (env.CI) return { action: 'skipped', reason: 'CI is set' };
		const dir = findHooksDir(cwd);
		if (!dir) return { action: 'skipped', reason: 'not a git checkout' };
		const path = join(dir, 'pre-commit');
		const existing = existsSync(path) ? readFileSync(path, 'utf8') : null;
		if (!mayReplace(existing)) return { action: 'kept', path };
		if (existing === HOOK_SCRIPT) return { action: 'unchanged', path };
		mkdirSync(dir, { recursive: true });
		writeFileSync(path, HOOK_SCRIPT, { encoding: 'utf8' });
		chmodSync(path, 0o755);
		return { action: 'written', path };
	} catch (error) {
		return { action: 'skipped', reason: error instanceof Error ? error.message : String(error) };
	}
}

// -- RUN -- //

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const result = install();
	if (result.action === 'kept')
		console.log(`git hooks: kept your own ${result.path}; the format check was not installed`);
	else if (result.action === 'written') console.log(`git hooks: installed ${result.path}`);
}
