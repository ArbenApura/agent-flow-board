// EVERY BOARD TOOL A SERVED SKILL NAMES IS A TOOL THE SERVER REGISTERS (AFB-20261129-0228)
// A skill that tells an agent to call a tool the server does not have fails silently in the agent's session: a review that ran
// left no mark because the tool was missing. A rename or a missed registration fails here instead.

// IMPORTED DEP-MODULES
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { createToken } from '../../src/lib/server/ops/tokens';
import { makePostgres, type TestDb } from '../support/db';
import { connect } from '../support/mcp';
import { makeWorld, type World } from '../support/ops';

// -- CONSTANTS -- //

const SKILLS = join(process.cwd(), 'src/lib/server/system-skills/skills');
/** Snake case words in skill text that share a prefix with a tool and are not tools (a PostgreSQL setting). */
const NOT_TOOLS = new Set(['search_path']);

// -- FUNCTIONS -- //

/** Every Markdown file of the served skills. */
function skillFiles(dir = SKILLS): string[] {
	return readdirSync(dir).flatMap((f) => {
		const p = join(dir, f);
		return statSync(p).isDirectory() ? skillFiles(p) : p.endsWith('.md') ? [p] : [];
	});
}

describe('tool names in the served skills', () => {
	let db: TestDb;
	let tools = new Set<string>();

	beforeAll(async () => {
		db = await makePostgres();
		const w: World = await makeWorld(db);
		const token = (
			await createToken(w.ctx('member'), {
				name: 'names-agent',
				permissions: ['read', 'comment', 'write'] as never
			})
		).token;
		const client = await connect(
			{
				handle: db,
				storage: memoryStorage('skill-names-secret-0123456789ab'),
				baseUrl: 'http://localhost:5180'
			},
			token
		);
		tools = new Set((await client.listTools()).tools.map((t) => t.name));
	}, 120_000);
	afterAll(async () => {
		await db?.stop();
	});

	it('names only tools the server registers', () => {
		const files = skillFiles();
		expect(files.length).toBeGreaterThan(0);
		expect(tools.has('review_done')).toBe(true);
		// A bare name counts as a tool name when it shares its first word with a registered tool (item_, step_, review_, ...)
		const prefixes = new Set([...tools].map((t) => t.split('_')[0]));
		const unknown: string[] = [];
		for (const file of files) {
			const text = readFileSync(file, 'utf8');
			const where = relative(SKILLS, file).replace(/\\/g, '/');
			for (const m of text.matchAll(/mcp__afb-[a-z0-9<>-]+__([a-z_]+)/g))
				if (!tools.has(m[1])) unknown.push(`${where}: ${m[1]}`);
			for (const m of text.matchAll(/`([a-z]+_[a-z_]+)`/g)) {
				const name = m[1];
				if (prefixes.has(name.split('_')[0]) && !tools.has(name) && !NOT_TOOLS.has(name))
					unknown.push(`${where}: ${name}`);
			}
		}
		expect(unknown).toEqual([]);
	});

	it('keeps the rules that make a review always recorded', () => {
		const rules = readFileSync(join(SKILLS, 'flow-critic/critic-rules.md'), 'utf8');
		for (const pinned of [
			'Record it before `work_stop`',
			'call `record` with its `review` field instead',
			'`review-<REF>-<kind>-<pass>-<UTC yyyymmddhhmm>`',
			'the `record` fallback adds `-r`',
			'`Review mark: recorded (<kind>, <state>)`',
			'`/reload-plugins`'
		])
			expect(rules).toContain(pinned);
		const audit = readFileSync(join(SKILLS, 'flow-audit/SKILL.md'), 'utf8');
		expect(audit).toContain('a review was logged but not recorded');
		expect(audit).toContain('never invent a count');
	});
});
