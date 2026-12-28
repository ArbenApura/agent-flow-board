// THE TRACE GATE (AFB-20261228-0205): EVERY DOOR THAT CLOSES WORK HOLDS AN AGENT ON AN OPEN LINE, A PERSON IS NEVER HELD, THE WAYS
// ROUND ARE CLOSED, A MASTER ANSWERS FOR THE LINES ITS CHILDREN BUILD, AND ONLY A REAL IMPORT FREES A MOCKUP FROM THE READ RULE

// IMPORTED TYPES
import type { Ctx } from '../../src/lib/server/ops/context';
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { addAttachment, deleteAttachment } from '../../src/lib/server/ops/attachments';
import { undoChange } from '../../src/lib/server/ops/history';
import { createItem, getItem, updateItem } from '../../src/lib/server/ops/items';
import { linkMockup, publishMockup, trashMockup } from '../../src/lib/server/ops/mockups';
import { mockupReadState } from '../../src/lib/server/ops/mockupReads';
import { updateStep } from '../../src/lib/server/ops/plan';
import { setStatus } from '../../src/lib/server/ops/status';
import { recordSteps } from '../../src/lib/server/ops/steps';
import {
	assignTrace,
	beginDesign,
	commitSource,
	markTrace,
	putDesignLines,
	readTrace,
	recordCompare
} from '../../src/lib/server/ops/trace';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const ORIGINAL = '<!doctype html><h1>Original design</h1>';
const SUM = createHash('sha256').update(ORIGINAL).digest('hex');
const page = (tier: string) =>
	`<!doctype html><html><head><meta name="afb-config" content='{"fidelity":"${tier}","screens":["overview"]}'></head><body><main data-screen="overview" data-ref="screen-overview"><h1>Overview</h1></main></body></html>`;
const approval = { words: 'Leave it out', on: '2026-12-28' };
const difference = {
	reason: 'technical' as const,
	evidence: 'serve.ts:47',
	tried: 'two other ways',
	instead: 'a still picture',
	effect: 'it does not move'
};

// -- FUNCTIONS -- //

describe('the trace gate', () => {
	let db: TestDb;
	let w: World;
	const services = {
		storage: memoryStorage('trace-gate-secret-0123456789'),
		baseUrl: 'https://afb.test'
	};
	const person = (): Ctx => ({ ...w.ctx('member'), services });
	const agent = (): Ctx => ({ ...w.ctx('member', { kind: 'agent' }), services });
	const key = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
	let minute = 0;
	const make = (title: string, parent?: string) =>
		createItem(
			person(),
			{ project: w.projectKey, title, parent, ...PLAN },
			{ now: new Date(Date.UTC(2026, 11, 1, 0, 0) + ++minute * 60_000) }
		);
	const attach = async (item: string) =>
		(
			await addAttachment(
				person(),
				{ item, filename: 'design.html', caption: 'Design', kind: 'handover' },
				new TextEncoder().encode(ORIGINAL)
			)
		).attachment.id;
	const list = async (
		item: string,
		file: string,
		texts: string[],
		preview: { mockup: string; mockupVersion: number } | null = null
	) => {
		const { source } = await beginDesign(agent(), {
			item,
			attachment: file,
			board: 'overview',
			title: 'Overview',
			checksum: SUM,
			widths: [1440],
			states: [{ name: 'default', actions: [], proof: '' }],
			expected: texts.length,
			...(preview ?? {})
		});
		await putDesignLines(agent(), {
			source,
			lines: texts.map((t) => ({
				key: key(t),
				class: 'text',
				text: t,
				screen: 'overview',
				shownIn: ['default'],
				fingerprint: key(t)
			}))
		});
		await commitSource(agent(), source);
		return source;
	};
	const linesOf = async (item: string) =>
		(await readTrace(agent(), { item, assigned: 'all' })).lines;
	const clean = (source: string, texts: string[]) =>
		recordCompare(agent(), {
			source,
			width: 1440,
			state: 'default',
			designVersion: null,
			host: 'localhost',
			pairs: null,
			results: texts.map((t) => ({ key: key(t), ok: true }))
		});
	const done = (ctx: Ctx, item: string, ...keys: string[]) =>
		recordSteps(ctx, { item, marks: keys.map((k) => ({ key: k, mark: 'done' as const })) });
	const setup = async (title: string) => {
		const p = await make(title);
		const file = await attach(p.ref);
		const source = await list(p.ref, file, ['One', 'Two']);
		return { p, file, source };
	};
	const open = { code: 'TRACE_OPEN' };

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('holds an agent at the end of a phase, never in the middle of it, and never a person', async () => {
		const { p, source } = await setup('Phase end');
		await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '1' });
		await done(agent(), p.ref, '1.1');
		const err = await done(agent(), p.ref, '1.2').catch((e) => e);
		expect(err).toMatchObject(open);
		expect(err.message).not.toContain('One');
		// Nothing was written
		expect((await getItem(person(), p.ref)).phases[0].steps[1].state).toBe('open');
		await done(person(), p.ref, '1.2');
		await clean(source, ['One', 'Two']);
		await done(agent(), p.ref, '2.1', '2.2');
		expect((await getItem(person(), p.ref)).item.status).toBe('IN REVIEW');
	});

	it('holds every phase on lines nobody was given, and the last step on every open line', async () => {
		const { p, source } = await setup('Unassigned');
		await done(agent(), p.ref, '1.1');
		await expect(done(agent(), p.ref, '1.2')).rejects.toMatchObject(open);
		await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '2' });
		await done(agent(), p.ref, '1.2');
		await done(agent(), p.ref, '2.1');
		await expect(done(agent(), p.ref, '2.2')).rejects.toMatchObject(open);
	});

	it('holds a step taken out of the plan, a waiver, and an undo that closes a step again', async () => {
		const { p, source } = await setup('Side doors');
		await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '1' });
		await done(agent(), p.ref, '1.1');
		await expect(
			updateStep(agent(), { item: p.ref, key: '1.2', remove: true })
		).rejects.toMatchObject(open);
		await expect(
			recordSteps(agent(), {
				item: p.ref,
				marks: [{ key: '1.2', mark: 'waived', reason: 'not needed' }]
			})
		).rejects.toMatchObject(open);
		await done(person(), p.ref, '1.2');
		await recordSteps(agent(), { item: p.ref, marks: [{ key: '1.2', mark: 'open' }] });
		const [ev] = await db.admin.query<{ id: number }>(
			`select id from event where item_id = '${p.id}' and verb = 'step.update' order by id desc limit 1`
		);
		await expect(undoChange(agent(), Number(ev.id))).rejects.toMatchObject(open);
	});

	it('lets asked lines close the steps, and holds COMPLETED until the person answers', async () => {
		const { p, source } = await setup('Asked');
		await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '1' });
		const mark = async (state: 'asked' | 'differs', extra = {}) =>
			markTrace(agent(), {
				item: p.ref,
				marks: (await linesOf(p.ref)).map((l) => ({
					id: l.id,
					version: l.version,
					state,
					...difference,
					...extra
				}))
			});
		await mark('asked');
		await done(agent(), p.ref, '1.1', '1.2', '2.1', '2.2');
		const close = (ctx: Ctx) =>
			setStatus(ctx, { item: p.ref, status: 'COMPLETED', note: 'Done now', confirmed: true });
		await expect(close(agent())).rejects.toMatchObject(open);
		await mark('differs', { approval });
		expect((await close(agent())).item.status).toBe('COMPLETED');
	});

	it('will not move an open line away, leave it out or take its files, once work began', async () => {
		const { p, file, source } = await setup('Ways round');
		await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '1' });
		await done(agent(), p.ref, '1.1');
		expect(
			await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '2' })
		).toMatchObject({ assigned: 0, refused: 2 });
		const [l] = await linesOf(p.ref);
		await expect(
			markTrace(agent(), {
				item: p.ref,
				marks: [{ id: l.id, version: l.version, state: 'excluded', note: 'a sample' }]
			})
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(deleteAttachment(agent(), file)).rejects.toMatchObject(open);
		const [ev] = await db.admin.query<{ id: number }>(
			`select id from event where item_id = '${p.id}' and verb = 'attachment.create'`
		);
		await expect(undoChange(agent(), Number(ev.id))).rejects.toMatchObject(open);
		// The person may always do it
		await deleteAttachment(person(), file);
	});

	it('holds the last step on a handover file nobody listed', async () => {
		const { p, source } = await setup('Unlisted file');
		await clean(source, ['One', 'Two']);
		const { attachment: extra } = await addAttachment(
			person(),
			{ item: p.ref, filename: 'rules.md', caption: 'Rules', kind: 'handover' },
			new TextEncoder().encode('Never use CSV.')
		);
		await done(agent(), p.ref, '1.1', '1.2', '2.1');
		const err = await done(agent(), p.ref, '2.2').catch((e) => e);
		expect(err).toMatchObject({ ...open, details: { files: 1, lines: 0 } });
		// An unlisted file cannot be taken away either
		await expect(deleteAttachment(agent(), extra.id)).rejects.toMatchObject(open);
	});

	it('answers for its children: each is held by its own lines, the master by all of them', async () => {
		const master = await make('Family master');
		const a = await make('Family child a', master.ref);
		const b = await make('Family child b', master.ref);
		const file = await attach(master.ref);
		const source = await list(master.ref, file, ['For A', 'For B']);
		const give = (k: string, to: string) =>
			assignTrace(agent(), { item: master.ref, keys: [key(k)], to, phase: '1' });
		await give('For A', a.ref);
		await give('For B', b.ref);
		// Work in a child protects the lists of a master nobody touched
		await done(agent(), a.ref, '1.1');
		await expect(deleteAttachment(agent(), file)).rejects.toMatchObject(open);
		await expect(done(agent(), a.ref, '1.2')).rejects.toMatchObject(open);
		await recordCompare(agent(), {
			source,
			width: 1440,
			state: 'default',
			designVersion: null,
			host: 'localhost',
			pairs: null,
			results: [{ key: key('For A'), ok: true }]
		});
		await done(agent(), a.ref, '1.2');
		expect((await readTrace(agent(), { item: b.ref })).lines.map((l) => l.text)).toEqual(['For B']);
		// A child taken out of the family leaves its lines with the master
		await updateItem(person(), { item: b.ref, parent: null });
		await done(agent(), master.ref, '1.1', '1.2', '2.1');
		await expect(done(agent(), master.ref, '2.2')).rejects.toMatchObject(open);
	});

	it('frees a mockup from the read rule only for a whole import of that very version', async () => {
		const p = await make('Read rule');
		const file = await attach(p.ref);
		const bytes = (tier: string) => new TextEncoder().encode(page(tier));
		const pub = await publishMockup(agent(), { item: p.ref }, bytes('handover'));
		const state = async () => (await mockupReadState(agent(), p.ref))[0].readComplete;
		// Saying it is a handover frees nothing
		expect(await state()).toBe(false);
		await list(p.ref, file, ['One'], { mockup: pub.mockup.id, mockupVersion: 1 });
		expect(await state()).toBe(true);
		// A new version is not the listed one
		await publishMockup(agent(), { mockup: pub.mockup.id }, bytes('handover'));
		expect(await state()).toBe(false);
		// A page of our own is never freed, whatever list names it
		await publishMockup(agent(), { mockup: pub.mockup.id }, bytes('high'));
		await list(p.ref, file, ['One'], { mockup: pub.mockup.id, mockupVersion: 3 });
		expect(await state()).toBe(false);
	});

	it('keeps the design on its plan while the plan is being built', async () => {
		const p = await make('Kept design');
		const file = await attach(p.ref);
		const pub = await publishMockup(
			agent(),
			{ item: p.ref },
			new TextEncoder().encode(page('handover'))
		);
		await list(p.ref, file, ['One'], { mockup: pub.mockup.id, mockupVersion: 1 });
		await done(agent(), p.ref, '1.1');
		await expect(linkMockup(agent(), pub.mockup.id, null)).rejects.toMatchObject(open);
		await expect(trashMockup(agent(), pub.mockup.id)).rejects.toMatchObject(open);
		await trashMockup(person(), pub.mockup.id);
	});

	it('never holds a plan without a trace', async () => {
		const p = await make('Plain plan');
		await done(agent(), p.ref, '1.1', '1.2', '2.1', '2.2');
		expect((await getItem(person(), p.ref)).item.status).toBe('IN REVIEW');
	});
});
