// THE SETUP CHECK ON THIS COMPUTER (AFB-20261227-0929): WHAT IS READ AND SENT, AND WHICH LINES ARE SHOWN WHEN

// IMPORTED DEP-MODULES
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { skillHash } from '../../../src/lib/server/system-skills/hash';
import { ADAPTERS, gemini } from './hooks/adapters.js';
import { callHook, type HookEvent } from './hooks/call.js';
import { linesToShow } from './hooks/setupNotice.js';
import { hashSkill, ownVersion, readCapped, setupReport } from './hooks/setupReport.js';

// -- CONSTANTS -- //

const RULES = '<!-- afb:flow-align rules 1.8.0 (written by /flow-align) -->';
const PREFS = '<!-- afb:flow-preferences 6.0.0 (written by /flow-preferences) -->';
const SOURCES = 'src/lib/server/system-skills/skills';

// -- STATES -- //

let dir: string;
let home: string;
let repo: string;

// -- FUNCTIONS -- //

function put(path: string, text: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}
const stamped = (version: string) =>
	`---\nname: flow\nafb-bundle: 1.0.0\nafb-version: ${version}\n---\n\nafb-version: 9.9.9\n`;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'afb-setup-'));
	home = join(dir, 'home');
	repo = join(dir, 'repo');
	mkdirSync(home);
	mkdirSync(join(repo, '.git'), { recursive: true });
	process.env.AFB_BRIDGE_HOME = join(dir, 'bridge');
});
afterEach(() => {
	delete process.env.AFB_BRIDGE_HOME;
	delete process.env.AFB_UPDATE_NOTICES;
	rmSync(dir, { recursive: true, force: true });
});

describe('the report', () => {
	it('reads the blocks at the repo root from a subfolder, with Windows line endings too', () => {
		put(join(repo, 'CLAUDE.md'), `# Rules\r\n\r\n${RULES}\r\n\r\n${PREFS}\r\n`);
		mkdirSync(join(repo, 'src', 'deep'), { recursive: true });
		expect(setupReport('claude-code', join(repo, 'src', 'deep'), home)).toEqual({
			bridge: ownVersion(),
			skills: [],
			rules: '1.8.0',
			prefs: '6.0.0'
		});
		expect(ownVersion()).toMatch(/^\d+\.\d+\.\d+$/);
	});

	it('takes the rule file of the tool first, and the next one when it holds no block', () => {
		put(join(repo, 'CLAUDE.md'), '@AGENTS.md\n');
		put(join(repo, 'AGENTS.md'), `${RULES}\n<!-- afb:flow-align prefs 1.0.0 -->\n`);
		put(join(repo, 'GEMINI.md'), '<!-- afb:flow-align rules 1.2.0 x -->\n');
		expect(setupReport('claude-code', repo, home)).toMatchObject({ rules: '1.8.0' });
		expect(setupReport('gemini', repo, home).rules).toBe('1.2.0');
		// The block from before the preferences had a skill of their own is older than any version
		for (const tool of ['claude-code', 'codex', 'antigravity', 'gemini'] as const)
			expect(setupReport(tool, repo, home).prefs, tool).toBe('0.0.0');
	});

	it('finds the skills of each tool, the home copy before the one of the repo', () => {
		const folders = {
			'claude-code': '.claude',
			gemini: '.gemini',
			codex: '.agents',
			antigravity: '.agents'
		} as const;
		for (const [tool, folder] of Object.entries(folders)) {
			put(join(home, folder, 'skills', 'flow', 'SKILL.md'), stamped('1.39.0'));
			put(join(repo, folder, 'skills', 'flow', 'SKILL.md'), stamped('1.1.0'));
			put(join(repo, folder, 'skills', 'flow-audit', 'SKILL.md'), stamped('1.5.0'));
			expect(setupReport(tool as keyof typeof folders, repo, home).skills, tool).toEqual([
				{ scope: 'user', name: 'flow', version: '1.39.0' },
				{ scope: 'project', name: 'flow-audit', version: '1.5.0' }
			]);
		}
	});

	it('sends no name for a copy with no stamp, and nothing of any other skill', () => {
		put(join(home, '.claude', 'skills', 'flow-secret-client', 'SKILL.md'), '---\nname: x\n---\n');
		put(join(home, '.claude', 'skills', 'my-notes', 'SKILL.md'), stamped('1.0.0'));
		const sent = JSON.stringify(setupReport('claude-code', repo, home));
		expect(sent).toMatch(/"hash":"[a-f0-9]{64}"/);
		expect(sent).not.toMatch(/secret|notes|afb-setup-/);
	});

	it('hashes a skill exactly as the board does', () => {
		const names = readdirSync(SOURCES);
		expect(names).toContain('flow');
		for (const name of names) {
			const folder = join(SOURCES, name);
			const files = readdirSync(folder)
				.filter((f) => f.endsWith('.md'))
				.map((path) => ({ path, text: readFileSync(join(folder, path), 'utf8') }));
			expect(hashSkill(folder), name).toBe(skillHash(files));
		}
	});

	it('stops reading skills once they are larger together than any real set', () => {
		for (const n of ['flow-a', 'flow-b', 'flow-c', 'flow-d', 'flow-e'])
			put(join(repo, '.claude', 'skills', n, 'SKILL.md'), 'x'.repeat(1000 * 1024));
		// Each file is read twice at most (the stamp, then the hash), so the third folder finds nothing left
		expect(setupReport('claude-code', repo, home).skills).toHaveLength(2);
	});

	it('follows no link that leads out of the repo', () => {
		put(join(dir, 'outside', 'SKILL.md'), stamped('1.0.0'));
		put(join(repo, 'inside', 'SKILL.md'), stamped('1.1.0'));
		mkdirSync(join(repo, '.claude', 'skills'), { recursive: true });
		// A junction needs no special right on Windows, and is a plain link elsewhere
		symlinkSync(join(dir, 'outside'), join(repo, '.claude', 'skills', 'flow'), 'junction');
		symlinkSync(join(repo, 'inside'), join(repo, '.claude', 'skills', 'flow-audit'), 'junction');
		expect(setupReport('claude-code', repo, home).skills).toEqual([
			{ scope: 'project', name: 'flow-audit', version: '1.1.0' }
		]);
	});

	it('reads the Claude Code skills where CLAUDE_CONFIG_DIR puts them', () => {
		put(join(dir, 'moved', 'skills', 'flow', 'SKILL.md'), stamped('1.2.3'));
		const env = { CLAUDE_CONFIG_DIR: join(dir, 'moved') };
		expect(setupReport('claude-code', repo, undefined, env).skills).toEqual([
			{ scope: 'user', name: 'flow', version: '1.2.3' }
		]);
	});

	it('leaves out what it cannot or may not read, and never throws', () => {
		expect(setupReport('codex', undefined, home)).toEqual({ bridge: ownVersion(), skills: [] });
		expect(setupReport('codex', 'relative', home).rules).toBeUndefined();
		// No repo at all: the working folder itself is looked at
		expect(setupReport('codex', join(dir, 'gone'), join(dir, 'nobody')).skills).toEqual([]);
		put(join(repo, 'CLAUDE.md'), `${RULES}\n${'x'.repeat(1024 * 1024)}`);
		mkdirSync(join(repo, 'AGENTS.md'));
		expect(setupReport('claude-code', repo, home).rules).toBeUndefined();
		put(join(dir, 'exact'), 'abc');
		expect(readCapped(join(dir, 'exact'), 3)).toBe('abc');
		expect(readCapped(join(dir, 'exact'), 2)).toBeNull();
	});
});

describe('the lines shown', () => {
	const answer = {
		say: 'Tell the person.',
		lines: [
			{ part: 'bridge', level: 'needed', key: 'bridge:9', repo: false, text: 'bridge is old' },
			{ part: 'skills', level: 'available', key: 'skills:9', repo: false, text: 'skills are old' },
			{ part: 'blocks', level: 'available', key: 'blocks:9', repo: true, text: 'block is old' }
		]
	};
	const show = (over: Partial<Parameters<typeof linesToShow>[1]> = {}, a: object = answer) =>
		linesToShow(a, {
			dir: join(dir, 'bridge'),
			from: 's|o',
			tool: 'claude-code',
			root: '/a',
			off: false,
			...over
		});

	it('shows an available line once a day and a needed one each time', () => {
		const now = 1_000_000_000;
		expect(show({ now })).toEqual(['bridge is old', 'skills are old', 'block is old']);
		expect(show({ now: now + 1000 })).toEqual(['bridge is old']);
		expect(show({ now: now + 24 * 60 * 60 * 1000 })).toHaveLength(3);
	});

	it('keeps repos and boards apart, and a computer-wide line once for all repos', () => {
		show();
		expect(show({ root: '/b' })).toEqual(['bridge is old', 'block is old']);
		expect(show({ from: 's|other' })).toHaveLength(3);
		const kept = readFileSync(join(dir, 'bridge', 'setup-notices.json'), 'utf8');
		expect(kept).not.toMatch(/\/a|s\|o|old/);
	});

	it('tells each tool about its own skills and rule file, and all of them once about the bridge', () => {
		const bridge = {
			lines: [{ part: 'bridge', level: 'available', key: 'bridge:9', text: 'bridge is old' }]
		};
		show();
		expect(show({ tool: 'codex' })).toEqual(['bridge is old', 'skills are old', 'block is old']);
		expect(show({}, bridge)).toEqual(['bridge is old']);
		expect(show({ tool: 'codex' }, bridge)).toEqual([]);
	});

	it('hides only the available lines when they are turned off, and marks nothing', () => {
		expect(show({ off: true })).toEqual(['bridge is old']);
		expect(existsSync(join(dir, 'bridge', 'setup-notices.json'))).toBe(false);
	});

	it('takes a damaged file for an empty one and an odd answer for no line', () => {
		put(join(dir, 'bridge', 'setup-notices.json'), '{"half');
		expect(show()).toHaveLength(3);
		for (const odd of [{}, { lines: 'x' }, { lines: [null, 7, { text: 'no key' }] }])
			expect(show({}, odd)).toEqual([]);
	});
});

describe('a start with the setup check', () => {
	const line = { level: 'available', key: 'blocks:9', repo: true, text: 'block is old' };
	/** A board that answers one line, or none for a server from before the check. */
	function board(setup: unknown = { say: 'Tell the person.', lines: [line] }) {
		const bodies: Record<string, unknown>[] = [];
		const fetchImpl = async (url: string, init?: RequestInit) => {
			if (url.endsWith('/api/v1/me'))
				return new Response(JSON.stringify({ orgs: [{ slug: 'acme' }] }));
			bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
			return new Response(JSON.stringify({ context: 'brief', ...(setup ? { setup } : {}) }));
		};
		return {
			bodies,
			o: { server: 'https://board.example.com', token: 'afb_tok', fetch: fetchImpl, home }
		};
	}
	const event = (tool: HookEvent['tool'], over: Partial<HookEvent> = {}): HookEvent => ({
		tool,
		event: 'start',
		externalId: `${tool}-session-0001`,
		cwd: repo,
		...over
	});

	it('hands the line to the agent of every tool, and to the person in Claude Code', async () => {
		for (const tool of ['claude-code', 'codex', 'gemini', 'antigravity'] as const) {
			rmSync(join(dir, 'bridge', 'setup-notices.json'), { force: true });
			const b = board();
			const out = ADAPTERS[tool].toOutput('start', await callHook(b.o, event(tool)));
			expect(JSON.stringify(out), tool).toContain('brief\\nTell the person.\\n- block is old');
			expect(out.systemMessage, tool).toBe(
				tool === 'claude-code' ? 'AFB setup: block is old' : undefined
			);
			expect(b.bodies[0].setup, tool).toMatchObject({ bridge: ownVersion() });
		}
	});

	it('says it once a day, and reads nothing after a compaction or a resume', async () => {
		put(join(repo, 'CLAUDE.md'), RULES);
		const b = board();
		expect((await callHook(b.o, event('claude-code')))?.context).toContain('block is old');
		expect(await callHook(b.o, event('claude-code'))).toEqual({ context: 'brief' });
		await callHook(b.o, event('claude-code', { startSource: 'compact' }));
		await callHook(b.o, event('claude-code', { event: 'prompt' }));
		expect(b.bodies.map((x) => x.setup)).toEqual([
			expect.objectContaining({ rules: '1.8.0' }),
			expect.objectContaining({ rules: '1.8.0' }),
			{},
			undefined
		]);
	});

	it('is silent with AFB_UPDATE_NOTICES=off and with a server from before the check', async () => {
		expect(await callHook(board(null).o, event('codex'))).toEqual({ context: 'brief' });
		process.env.AFB_UPDATE_NOTICES = 'off';
		expect(await callHook(board().o, event('codex'))).toEqual({ context: 'brief' });
	});

	it('tells a resumed Gemini conversation from a new one', () => {
		expect(
			gemini.toEvent('', {
				hook_event_name: 'SessionStart',
				session_id: 'gemini-session-0001',
				source: 'resume'
			})
		).toMatchObject({ event: 'start', startSource: 'resume' });
	});
});
