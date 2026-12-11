// AGENTS.MD IS A TRACKED COPY OF CLAUDE.MD (AFB-20261211-0641), SO EVERY HARNESS AND EVERY CHECKOUT READS THE SAME RULES

// IMPORTED DEP-MODULES
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { normaliseEol, syncRules } from '../../scripts/rules-sync';

// -- STATES -- //

const made: string[] = [];

// -- LIFECYCLES -- //

afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// -- TESTS -- //

describe('AGENTS.md in this repo', () => {
	it('is a regular file with the same text as CLAUDE.md (run yarn rules:sync after editing CLAUDE.md)', () => {
		expect(lstatSync('AGENTS.md').isSymbolicLink()).toBe(false);
		expect(normaliseEol(readFileSync('AGENTS.md', 'utf8'))).toBe(
			normaliseEol(readFileSync('CLAUDE.md', 'utf8'))
		);
	});
});

describe('syncRules', () => {
	it('writes a missing copy, then reports it unchanged, and ignores line endings', () => {
		const root = mkdtempSync(join(tmpdir(), 'afb-rules-sync-'));
		made.push(root);
		writeFileSync(join(root, 'CLAUDE.md'), '# Rules\nOne.\n');
		expect(syncRules(root)).toBe('written');
		expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Rules\nOne.\n');
		expect(syncRules(root)).toBe('unchanged');
		writeFileSync(join(root, 'AGENTS.md'), '# Rules\r\nOne.\r\n');
		expect(syncRules(root)).toBe('unchanged');
		writeFileSync(join(root, 'CLAUDE.md'), '# Rules\nTwo.\n');
		expect(syncRules(root)).toBe('written');
		expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Rules\nTwo.\n');
	});
});
