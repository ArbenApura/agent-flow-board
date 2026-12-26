// THE LIGHT CRITIC FILE (AFB-20261226-0520): WHAT IT MAY USE, AND THAT NOBODY ELSE'S FILE IS EVER TOUCHED

// IMPORTED DEP-MODULES
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { CRITIC_FILE, agentsFolder, removeAgents, setupAgents } from './agents.js';

// -- FUNCTIONS -- //

describe('agent-flow-board agents', () => {
	let folder = '';
	let path = '';
	beforeEach(() => {
		folder = join(mkdtempSync(join(tmpdir(), 'afb-agents-')), 'agents');
		path = join(folder, 'afb-critic.md');
	});
	afterEach(() => rmSync(join(folder, '..'), { recursive: true, force: true }));

	it('gives the critic reading tools only, the session model and the rule files', () => {
		const tools = /^tools: (.*)$/m.exec(CRITIC_FILE)?.[1]?.split(', ');
		expect(tools).toEqual(['Read', 'Grep', 'Glob', 'Bash', 'PowerShell']);
		expect(CRITIC_FILE).toMatch(/^model: inherit$/m);
		// The rulebook of the repo must reach the critic, so it is never switched off
		expect(CRITIC_FILE).not.toMatch(/omitClaudeMd/);
		expect(CRITIC_FILE).not.toContain('\r');
	});

	it('writes a new file, leaves its own current one alone and brings an older one up to date', () => {
		expect(setupAgents(folder)).toEqual({ path, done: 'written' });
		expect(readFileSync(path, 'utf8')).toBe(CRITIC_FILE);
		expect(setupAgents(folder).done).toBe('unchanged');
		writeFileSync(
			path,
			CRITIC_FILE.replace('version 1', 'version 0').replace('Never print', 'Do not print')
		);
		expect(setupAgents(folder).done).toBe('updated');
		expect(readFileSync(path, 'utf8')).toBe(CRITIC_FILE);
		expect(readdirSync(folder)).toEqual(['afb-critic.md']);
	});

	it("never replaces or removes a person's own agent of the same name", () => {
		mkdirSync(folder, { recursive: true });
		// The second one quotes this command's mark in its text, which does not make it this command's file
		for (const own of [
			'---\nname: afb-critic\n---\nMine.',
			'---\nname: afb-critic\n---\nMine. Replaces\n<!-- agent-flow-board agents setup, version 1 -->\n'
		]) {
			writeFileSync(path, own);
			expect(() => setupAgents(folder)).toThrow('left as it is');
			expect(() => removeAgents(folder)).toThrow('left as it is');
			expect(readFileSync(path, 'utf8')).toBe(own);
		}
	});

	it('removes only its own file', () => {
		expect(removeAgents(folder).done).toBe('absent');
		setupAgents(folder);
		writeFileSync(join(folder, 'other.md'), 'x');
		expect(removeAgents(folder).done).toBe('removed');
		expect(readdirSync(folder)).toEqual(['other.md']);
	});

	it('finds the folder of the person, of a custom configuration and of a repository', () => {
		expect(agentsFolder(undefined, { CLAUDE_CONFIG_DIR: folder })).toBe(join(folder, 'agents'));
		expect(agentsFolder('/work/app', {})).toBe(join('/work/app', '.claude', 'agents'));
	});
});
