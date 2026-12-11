// THE PRE-COMMIT HOOK INSTALLER (AFB-20261211-0641): STAGED-FILE FORMAT CHECK, NEVER A PERSON'S OWN HOOK, NEVER IN CI

// IMPORTED DEP-MODULES
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { HOOK_SCRIPT, MARKER, install, mayReplace } from '../../scripts/git-hooks';

// -- STATES -- //

const made: string[] = [];

// -- FUNCTIONS -- //

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), 'afb-git-hooks-'));
	made.push(dir);
	return dir;
}

// -- LIFECYCLES -- //

afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// -- TESTS -- //

describe('the pre-commit hook script', () => {
	it('checks only staged added and modified files, never writes, and runs with LF line endings', () => {
		expect(HOOK_SCRIPT.startsWith('#!/bin/sh\n')).toBe(true);
		expect(HOOK_SCRIPT).toContain(MARKER);
		expect(HOOK_SCRIPT).toContain('git diff --cached --name-only --diff-filter=AM --no-renames -z');
		expect(HOOK_SCRIPT).toContain('--check --ignore-unknown');
		expect(HOOK_SCRIPT).not.toContain('--write --');
		expect(HOOK_SCRIPT).not.toContain('\r');
	});
});

describe('mayReplace', () => {
	it('replaces nothing but a missing hook or one this installer wrote', () => {
		expect(mayReplace(null)).toBe(true);
		expect(mayReplace(`#!/bin/sh\n${MARKER}\nold\n`)).toBe(true);
		expect(mayReplace('#!/bin/sh\necho my own hook\n')).toBe(false);
	});
});

describe('install', () => {
	it('is skipped in CI and outside a git checkout', () => {
		expect(install(tempDir(), { CI: 'true' }, () => tempDir())).toEqual({
			action: 'skipped',
			reason: 'CI is set'
		});
		expect(install(tempDir(), {}, () => null)).toEqual({
			action: 'skipped',
			reason: 'not a git checkout'
		});
	});

	it('writes the hook, then leaves an identical one alone', () => {
		const hooks = tempDir();
		const first = install(tempDir(), {}, () => hooks);
		expect(first.action).toBe('written');
		expect(readFileSync(join(hooks, 'pre-commit'), 'utf8')).toBe(HOOK_SCRIPT);
		expect(install(tempDir(), {}, () => hooks).action).toBe('unchanged');
	});

	it("keeps a person's own pre-commit hook", () => {
		const hooks = tempDir();
		writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho mine\n');
		expect(install(tempDir(), {}, () => hooks).action).toBe('kept');
		expect(readFileSync(join(hooks, 'pre-commit'), 'utf8')).toBe('#!/bin/sh\necho mine\n');
	});

	it('never throws: a failure becomes a skip', () => {
		const result = install(tempDir(), {}, () => {
			throw new Error('boom');
		});
		expect(result).toEqual({ action: 'skipped', reason: 'boom' });
	});
});
