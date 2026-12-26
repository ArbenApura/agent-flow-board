// THE TOKEN COUNT OF THIS COMPUTER'S SESSIONS (AFB-20261226-0520): EACH ANSWER ONCE, SUBAGENTS WITH THEIR SESSION, AND NO TEXT EVER IN THE RESULT

// IMPORTED DEP-MODULES
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	cacheReadWeight,
	countFile,
	fileReads,
	kindOf,
	measureUsage,
	projectsFolder,
	usageText
} from './usage.js';

// -- CONSTANTS -- //

const SECRET = 'planted-secret-9f2c';
const MODEL = 'claude-opus-5-6';

// -- FUNCTIONS -- //

type Block = Record<string, unknown>;
const call = (name: string, input: Block): Block => ({ type: 'tool_use', id: 't', name, input });
const answer = (id: string, output: number, content: Block[] = [], model = MODEL, read = 1000) =>
	JSON.stringify({
		type: 'assistant',
		message: {
			id,
			model,
			content,
			usage: {
				input_tokens: 10,
				cache_creation_input_tokens: 100,
				cache_creation: { ephemeral_1h_input_tokens: 40, ephemeral_5m_input_tokens: 60 },
				cache_read_input_tokens: read,
				output_tokens: output
			}
		}
	});

describe('agent-flow-board usage', () => {
	let projects = '';
	let main = '';
	beforeAll(() => {
		projects = mkdtempSync(join(tmpdir(), 'afb-usage-'));
		const folder = join(projects, 'C--work-app');
		const subs = join(folder, 'conv-1', 'subagents');
		mkdirSync(subs, { recursive: true });
		main = join(folder, 'conv-1.jsonl');
		writeFileSync(
			main,
			[
				JSON.stringify({ type: 'user', message: { content: `say ${SECRET} "usage"` } }),
				// One answer written on three lines, as Claude Code does, the last with the final size
				answer('m1', 1, [{ type: 'text', text: SECRET }]),
				answer('m1', 20, [call('mcp__afb-acme__step_done', { item: 'APP-20261226-0520' })]),
				answer('m1', 20, [call('mcp__afb-acme__item_get', { item: SECRET })]),
				JSON.stringify({ type: 'system', subtype: 'compact_boundary' }),
				answer('m2', 5, [call('Bash', { command: `echo ${SECRET}` })], MODEL, 5000),
				answer('m3', 0, [], '<synthetic>'),
				`{"type":"assistant","message":{"usage":{"input_tokens":7,"${SECRET}`
			].join('\n')
		);
		writeFileSync(
			join(subs, 'agent-a1.jsonl'),
			JSON.stringify({
				...(JSON.parse(
					answer('s1', 3, [
						call('Read', { file_path: 'C:\\work\\app\\src\\a.ts' }),
						call('Bash', { command: `cat src/b.ts && curl https://x.test/${SECRET}.json` }),
						// Words that look like a file and are a password, a token and an address
						call('Bash', {
							command: `curl -u admin:${SECRET}.pass --token ${SECRET}.abc host.example && git clone git@github.com:o/r`
						}),
						call('Bash', { command: 'cd nested && cat c.ts missing.ts' })
					])
				) as Block),
				cwd: join(projects, 'work')
			})
		);
		mkdirSync(join(projects, 'work', 'src'), { recursive: true });
		mkdirSync(join(projects, 'work', 'nested'));
		writeFileSync(join(projects, 'work', 'src', 'b.ts'), '');
		writeFileSync(join(projects, 'work', 'nested', 'c.ts'), '');
		writeFileSync(
			join(subs, 'agent-a1.meta.json'),
			JSON.stringify({ agentType: 'general-purpose', description: `Code Critic ${SECRET}` })
		);
		writeFileSync(join(folder, 'conv-2.jsonl'), answer('n1', 1));
		const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
		utimesSync(join(folder, 'conv-2.jsonl'), old, old);
	});
	afterAll(() => rmSync(projects, { recursive: true, force: true }));

	it('counts an answer once however many lines hold it, and skips made-up and half-written lines', async () => {
		const f = await countFile(projects, main);
		expect(f.requests).toBe(2);
		expect(f.output).toBe(25);
		expect(f.input).toBe(20);
		expect([f.cacheWrite5m, f.cacheWrite1h]).toEqual([120, 80]);
		expect(f.weighted).toBeCloseTo(20 + 120 * 1.25 + 80 * 2 + 6000 * 0.05 + 25 * 5);
		expect([f.start, f.peak, f.compactions]).toEqual([1110, 5110, 1]);
		expect(f.items).toEqual(['APP-20261226-0520']);
		expect(f.afbRequests).toBe(1);
	});

	it('puts a subagent with its session and names only its fixed kind', async () => {
		const r = await measureUsage({ projectsDir: projects, days: 7 });
		expect(r.sessions).toBe(1);
		expect(r.rows.map((x) => [x.kind, x.count]).sort()).toEqual([
			['critic', 1],
			['main', 1]
		]);
		expect((await measureUsage({ projectsDir: projects })).sessions).toBe(2);
	});

	it('keeps to one session or to the sessions of one plan', async () => {
		expect((await measureUsage({ projectsDir: projects, session: 'conv-2' })).total.requests).toBe(
			1
		);
		const plan = await measureUsage({ projectsDir: projects, item: 'APP-20261226-0520' });
		expect(plan.total.requests).toBe(3);
		const none = await measureUsage({ projectsDir: projects, item: 'APP-20200101-0000' });
		expect(usageText(none)).toBe('No sessions match.');
	});

	it('never lets a prompt, a description, a command or a broken line into the result', async () => {
		const r = await measureUsage({ projectsDir: projects });
		// The fixture does hold the secret in every one of those places, so this can fail
		expect(JSON.stringify(r) + usageText(r)).not.toContain(SECRET);
	});

	it('pays once for an answer that a continued conversation copied into a second file', async () => {
		const ids = new Set<string>();
		expect((await countFile(projects, main, ids)).requests).toBe(2);
		expect((await countFile(projects, main, ids)).requests).toBe(0);
	});

	it('lists the files one subagent opened, and never a word that only looks like one', async () => {
		const q = { projectsDir: projects };
		// A shell word counts only when that file exists, so a password with a dot in it is never printed
		expect(await fileReads(q, 'agent-a1')).toEqual(['C:/work/app/src/a.ts', 'c.ts', 'src/b.ts']);
		await expect(fileReads(q, 'nobody')).rejects.toThrow('No subagent with that id');
	});

	it('says where it looked when there are no transcripts', async () => {
		const missing = join(projects, 'nowhere');
		await expect(measureUsage({ projectsDir: missing })).rejects.toThrow(missing);
		expect(projectsFolder({ CLAUDE_CONFIG_DIR: join(projects, 'cfg') })).toBe(
			join(projects, 'cfg', 'projects')
		);
	});

	it('knows the kinds and the price of a cached token', () => {
		expect(kindOf('Plan Critic - Bridge')).toBe('critic');
		expect(kindOf('Build lane 2')).toBe('builder');
		expect(kindOf('Something else')).toBe('other');
		expect([MODEL, 'claude-fable-5-2', 'claude-haiku-5-5'].map(cacheReadWeight)).toEqual([
			0.05, 0.025, 0.1
		]);
	});
});
