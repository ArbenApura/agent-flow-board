// THE HANDED-OVER FILES LINE OF THE PROMPT HOOK (AFB-20261210-1227): WHAT IS OFFERED, WHAT NEVER IS, AND THAT IT SHOWS WHEN THE BOARD IS OUT OF REACH

// IMPORTED DEP-MODULES
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { ADAPTERS, runHook } from './hooks/adapters.js';
import {
	conversationOfSession,
	handedOverPaths,
	handoverLine,
	transcriptOf,
	type HandoverContext
} from './hooks/handover.js';

// -- FUNCTIONS -- //

describe('handed-over files in a prompt', () => {
	let dir = '';
	let ctx: HandoverContext;
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'afb-handover-'));
		mkdirSync(join(dir, 'My Docs'), { recursive: true });
		writeFileSync(join(dir, 'brief.pdf'), '%PDF');
		writeFileSync(join(dir, 'My Docs', 'client notes.md'), '# notes');
		writeFileSync(join(dir, 'credentials.json'), '{}');
		mkdirSync(join(dir, 'repo', '.git'), { recursive: true });
		writeFileSync(join(dir, 'repo', 'spec.md'), 'in repo');
		ctx = {
			tool: 'claude-code',
			conversation: 'conv-0123456789',
			server: 'https://board.test',
			org: 'acme',
			configDir: join(dir, 'config'),
			handoverDir: join(dir, 'saved')
		};
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('offers existing files outside a repo, quoted or bare, and never secrets, repo files or network paths', () => {
		const prompt = [
			`Here is the brief ${join(dir, 'brief.pdf')} and "${join(dir, 'My Docs', 'client notes.md')}".`,
			`Do not touch ${join(dir, 'credentials.json')} or ${join(dir, 'repo', 'spec.md')}.`,
			'Also \\\\server\\share\\deck.pdf and C:/nowhere/missing.pdf'
		].join('\n');
		expect(handedOverPaths(prompt).sort()).toEqual(
			[join(dir, 'brief.pdf'), join(dir, 'My Docs', 'client notes.md')].sort()
		);
	});

	it('stops checking when its time budget is spent', () => {
		let t = 0;
		const prompt = `"${join(dir, 'brief.pdf')}"`;
		expect(handedOverPaths(prompt, { now: () => (t += 1000) })).toEqual([]);
	});

	it('writes a line with the commands, saves a long text word for word and records the transcript', () => {
		const long = `"${join(dir, 'brief.pdf')}" [Image #1]\n` + 'x'.repeat(5000);
		const line = handoverLine({ prompt: long, transcript_path: join(dir, 't.jsonl') }, ctx) ?? '';
		expect(line).toContain('agent-flow-board attach "');
		expect(line).toContain(
			'brief.pdf" --kind handover --item <the claimed plan> --server https://board.test --org acme'
		);
		expect(line).toContain('1 pasted picture: agent-flow-board attach --pasted');
		expect(line).not.toContain('\\');
		const saved = /attach "([^"]+handover-[^"]+\.md)"/.exec(line)?.[1] ?? '';
		expect(existsSync(saved)).toBe(true);
		expect(readFileSync(saved, 'utf8')).toBe(long);
		expect(transcriptOf(ctx.configDir, ctx.conversation)).toBe(join(dir, 't.jsonl'));
		expect(handoverLine({ prompt: 'just a question' }, ctx)).toBeNull();
		// A long text that holds a key is never saved or offered
		const keyed = 'y'.repeat(5000) + '\n-----BEGIN RSA PRIVATE KEY-----\nabc';
		expect(handoverLine({ prompt: keyed }, ctx)).toBeNull();
		// With no organisation on the hook the line names the flag to fill in
		expect(
			handoverLine({ prompt: `"${join(dir, 'brief.pdf')}"` }, { ...ctx, org: undefined })
		).toContain('--org <slug>');
	});

	it('takes nothing the harness wrote for a handover, and still knows a person who pastes such a report', () => {
		const report = `<agent-message from="a4a0c49ed53f33496">\n[Subagent hand-back] See "${join(dir, 'brief.pdf')}"\n${'z'.repeat(5000)}\n</agent-message>`;
		const notice = `<task-notification>\n<task-id>a4</task-id>\n<result>${'z'.repeat(5000)}</result>\n</task-notification>`;
		const quiet = { ...ctx, conversation: 'conv-harness-01', handoverDir: join(dir, 'quiet') };
		const path = join(dir, 'harness.jsonl');
		for (const prompt of [
			report,
			`${report}\n\n${notice}`,
			`[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated event.\n\n${notice}\n`
		])
			expect(
				handoverLine({ prompt, transcript_path: path }, quiet),
				prompt.slice(0, 40)
			).toBeNull();
		expect(existsSync(join(dir, 'quiet'))).toBe(false);
		// A hook must stay quick on a very long prompt, whether its block ends or not
		const started = Date.now();
		const long = `<agent-message from="a4">${'z'.repeat(1_500_000)}`;
		expect(handoverLine({ prompt: `${long}</agent-message>` }, quiet)).toBeNull();
		expect(handoverLine({ prompt: long }, quiet)).toContain('word for word');
		expect(handoverLine({ prompt: `${long}${long}</agent-message>` }, quiet)).toContain('word');
		expect(Date.now() - started).toBeLessThan(3000);
		// The transcript is still remembered, or attach --pasted could not find a later picture
		expect(transcriptOf(quiet.configDir, quiet.conversation)).toBe(path);
		for (const prompt of [
			`Here is what the other agent said:\n${report}`,
			`${report}\nPlease plan from this.`,
			`${'My own brief. '.repeat(400)}\nIt mentions <task-notification> once.`
		])
			expect(handoverLine({ prompt }, quiet), prompt.slice(0, 40)).toContain('word for word');
	});

	it('finds the conversation of a board session from the status files', () => {
		const status = join(ctx.configDir, 'status');
		mkdirSync(status, { recursive: true });
		writeFileSync(
			join(status, 'conv-0123456789.json'),
			JSON.stringify({ status: { sessionId: 's_abc' } })
		);
		expect(conversationOfSession(ctx.configDir, 's_abc')).toBe('conv-0123456789');
		expect(conversationOfSession(ctx.configDir, 's_none')).toBeNull();
	});

	it('shows the line to the agent even when the board does not answer', async () => {
		const payload = {
			session_id: 'conv-0123456789',
			hook_event_name: 'UserPromptSubmit',
			prompt: `see ${join(dir, 'brief.pdf')}`
		};
		const local = () => handoverLine(payload, ctx);
		const claude = await runHook(ADAPTERS.claude, '', payload, async () => null, local);
		expect(JSON.stringify(claude)).toContain('brief.pdf');
		const codex = await runHook(ADAPTERS.codex, '', payload, async () => null, local);
		expect(JSON.stringify(codex)).toContain('UserPromptSubmit');
		const gemini = await runHook(
			ADAPTERS.gemini,
			'',
			{ ...payload, hook_event_name: 'BeforeAgent' },
			async () => ({ nudge: 'Record step 1.1.' }),
			local
		);
		const said = JSON.stringify(gemini);
		expect(said).toContain('Record step 1.1.');
		expect(said).toContain('brief.pdf');
		// A prompt with nothing handed over changes nothing
		const plain = await runHook(
			ADAPTERS.claude,
			'',
			{ ...payload, prompt: 'hello' },
			async () => null,
			() => handoverLine({ prompt: 'hello' }, ctx)
		);
		expect(plain).toEqual({});
	});
});
