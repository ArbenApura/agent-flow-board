// THE RE-ANCHOR BRIEF: A SESSION THAT STARTS AGAIN AFTER A COMPACTION OR A RESUME HEARS ITS CLAIM, OPEN STEPS, RESUME NOTE,
// OWED LINES AND RECORDED FILES IN PLACE OF THE OPEN-ITEMS LIST, WITHIN ONE BUDGET THAT NEVER CUTS THE RULES (AFB-20261211-0608)

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
// IMPORTED MODULES
import { claim } from '../../src/lib/server/mcp/sessions';
import { session } from '../../src/lib/server/db/schema';
import { withTenant } from '../../src/lib/server/db/tenant';
import { handleHook } from '../../src/lib/server/ops/hooks';
import { createItem } from '../../src/lib/server/ops/items';
import {
	REANCHOR_MAX,
	formatReanchor,
	plainLine,
	type ReanchorData
} from '../../src/lib/server/ops/reanchor';
import { makePostgres, type TestDb } from '../support/db';
import { PLAN, makeWorld, type World } from '../support/ops';

// -- CONSTANTS -- //

const BASE: ReanchorData = {
	sessionId: 's__abc',
	ref: 'AFB-20261211-0001',
	title: 'A plan',
	status: 'IN PROGRESS',
	percent: 40,
	phase: { key: '2', title: 'Second' },
	openSteps: [{ key: '2.1', text: 'Do the thing' }],
	resumeHere: 'Built under: X\nNext: 2.1',
	owed: ['deploy: ship it'],
	files: ['src/a.ts'],
	unrecordedEdits: 2,
	waiting: null,
	asOf: '2026-12-11T06:00:00.000Z'
};

// -- FUNCTIONS -- //

describe('the re-anchor brief, formatted', () => {
	it('keeps a parked question when the board text is cut (AFB-20261226-1025)', () => {
		const text = formatReanchor({
			...BASE,
			resumeHere: Array.from({ length: 15 }, () => 'n'.repeat(300)).join('\n'),
			files: Array.from({ length: 15 }, (_, i) => `src/${'f'.repeat(150)}${i}.ts`),
			owed: ['question: which wording', 'deploy: ship it']
		});
		expect(text).toContain('(cut: read the rest with item_get)');
		expect(text).toContain('- question: which wording');
		expect(text).toContain('A step held by an open owed line of kind question is parked');
	});

	it('names the claim, the open steps, the unrecorded edits, the files, the note and the rules', () => {
		const text = formatReanchor(BASE);
		expect(text).toContain(
			'this session holds AFB-20261211-0001 (A plan) | IN PROGRESS 40% | phase 2 Second.'
		);
		expect(text).toContain('2 code edits since the last step_done');
		expect(text).toContain('Open steps, next first: 2.1 Do the thing');
		expect(text).toContain(
			'Files recorded as edited by this session (may be incomplete): src/a.ts'
		);
		expect(text).toContain('| Next: 2.1');
		expect(text).toContain('- deploy: ship it');
		expect(text).toContain('item_get with since 2026-12-11T06:00:00.000Z');
		expect(text).toContain('Your session id is s__abc.');
	});

	it('keeps the rules whole and cuts only board text past the budget', () => {
		const long = Array.from({ length: 15 }, (_, i) => `line ${i} ${'x'.repeat(190)}`).join('\n');
		const text = formatReanchor({
			...BASE,
			resumeHere: long,
			files: Array.from({ length: 15 }, (_, i) => `src/${'d'.repeat(140)}/${i}.ts`)
		});
		expect(text.length).toBeLessThanOrEqual(REANCHOR_MAX);
		expect(text).toContain('(cut: read the rest with item_get)');
		expect(text.endsWith('Record each finished step with step_done the moment it is done.')).toBe(
			true
		);
	});

	it('strips control characters from board text', () => {
		expect(plainLine('a\u0007b\u001b[31mc\td')).toBe('a b [31mc d');
		expect(plainLine('y'.repeat(300), 10)).toHaveLength(10);
		// Built from code points so this file holds no invisible text itself
		const hidden = ['a', 0x200b, 'b', 0x202e, 'c', 0xe0041, 'd']
			.map((x) => (typeof x === 'number' ? String.fromCodePoint(x) : x))
			.join('');
		expect(plainLine(hidden)).toBe('abcd');
	});

	it('says what to do when no step is open', () => {
		expect(formatReanchor({ ...BASE, openSteps: [] })).toContain('No open steps');
	});
});

describe('the re-anchor brief, from the start hook', () => {
	let db: TestDb;
	let w: World;

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	const agentCtx = (sessionId?: string) =>
		w.ctx('member', { kind: 'agent', tool: 'claude-code', ...(sessionId ? { sessionId } : {}) });
	const hook = (externalId: string, extra: Record<string, unknown>) =>
		handleHook(agentCtx(), { tool: 'claude-code', externalId, ...extra } as never);

	it('answers the open-items brief with the rules to an unclaimed session after a compaction', async () => {
		await hook('reanchor-conv-0001', { event: 'start' });
		const out = await hook('reanchor-conv-0001', { event: 'start', startSource: 'compact' });
		expect(out.context).toContain('open item');
		expect(out.context).toContain('Context was compacted or resumed');
		expect(out.context?.match(/Your session id is/g)).toHaveLength(1);
	});

	it('answers the claim, the note, the owed line and the recorded file to a claimed session', async () => {
		const it1 = await createItem(w.ctx('member'), {
			project: w.projectKey,
			title: 'Re-anchor one',
			sections: [
				{ slug: 'resume-here', title: 'Resume here', body: 'Next: the first step.' },
				{ slug: 'owed', title: 'Owed', body: '- [ ] deploy: ship it\n- [x] proof: done' }
			],
			...PLAN
		});
		await hook('reanchor-conv-0002', { event: 'start' });
		const [row] = await withTenant(db, { orgId: w.orgId }, (tx) =>
			tx.select().from(session).where(eq(session.externalId, 'reanchor-conv-0002'))
		);
		await claim(agentCtx(row.id), row.id, it1.ref);
		await hook('reanchor-conv-0002', {
			event: 'tool',
			cwd: '/repo',
			action: { kind: 'edit', file: '/repo/src/x.ts' }
		});
		const out = await hook('reanchor-conv-0002', { event: 'start', startSource: 'compact' });
		expect(out.context).toContain(`this session holds ${it1.ref}`);
		expect(out.context).toContain('| Next: the first step.');
		expect(out.context).toContain('- deploy: ship it');
		expect(out.context).not.toContain('proof: done');
		expect(out.context).toContain('src/x.ts');
		expect(out.context).toContain('1 code edit since the last step_done');
		expect(out.context).not.toContain('open item');
		// A plain start keeps the open-items brief
		const plain = await hook('reanchor-conv-0002', { event: 'start', startSource: 'startup' });
		expect(plain.context).toContain('open item');
	});

	it('drops an unknown start source instead of refusing the event', async () => {
		const out = await hook('reanchor-conv-0003', { event: 'start', startSource: 'teleport' });
		expect(out.context).toContain('open item');
		expect(out.context).not.toContain('Context was compacted');
	});
});
