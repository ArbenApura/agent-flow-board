// WAYS AROUND THE TRACE GATE THAT THE CODE REVIEW FOUND (AFB-20261228-0205): ONE TEST FOR EACH, SO NONE COMES BACK

// IMPORTED TYPES
import type { Ctx } from '../../src/lib/server/ops/context';
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { addAttachment } from '../../src/lib/server/ops/attachments';
import { createItem, trashItem } from '../../src/lib/server/ops/items';
import { updateStep } from '../../src/lib/server/ops/plan';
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
import {
	beginRequirements,
	commitRequirements,
	putRequirementLines
} from '../../src/lib/server/ops/traceRequirements';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const TEXT = 'Match the canvas exactly.\n\nExport as Excel, never CSV.\n';
const HTML = '<!doctype html><h1>Original</h1>';
const SUM = createHash('sha256').update(HTML).digest('hex');
const approval = { words: 'Yes, drop it', on: '2026-12-28' };
const asked = {
	state: 'asked' as const,
	reason: 'technical' as const,
	evidence: 'serve.ts:47',
	tried: 'two other ways',
	instead: 'a still picture',
	effect: 'it does not move'
};
const RULE = { class: 'agreed', text: 'Match the canvas exactly.', place: '1' };
const OTHER = { class: 'agreed', text: 'Export as Excel, never CSV.', place: '3' };

// -- FUNCTIONS -- //

describe('the ways around the trace gate', () => {
	let db: TestDb;
	let w: World;
	const services = {
		storage: memoryStorage('trace-review-secret-0123456789'),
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
			{ now: new Date(Date.UTC(2026, 10, 1, 0, 0) + ++minute * 60_000) }
		);
	const attach = async (item: string, name: string, text: string) =>
		(
			await addAttachment(
				person(),
				{ item, filename: name, caption: 'Handed over', kind: 'handover' },
				new TextEncoder().encode(text)
			)
		).attachment.id;
	const send = async (item: string, file: string, lines: object[], words?: typeof approval) => {
		const { source } = await beginRequirements(agent(), {
			item,
			attachment: file,
			expected: lines.length
		});
		await putRequirementLines(agent(), { source, lines });
		return { source, ...(await commitRequirements(agent(), source, words)) };
	};
	const design = async (
		item: string,
		file: string,
		texts: string[],
		over: { widths?: number[]; class?: string } = {}
	) => {
		const { source } = await beginDesign(agent(), {
			item,
			attachment: file,
			board: 'overview',
			title: 'Overview',
			checksum: SUM,
			widths: over.widths ?? [1440, 390],
			states: [{ name: 'default', actions: [], proof: '' }],
			expected: texts.length
		});
		await putDesignLines(agent(), {
			source,
			lines: texts.map((t) => ({
				key: key(t),
				class: over.class ?? 'text',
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
	const lineOf = async (item: string, text: string) =>
		(await linesOf(item)).find((l) => l.text === text)!;
	const mark = async (item: string, text: string, how: object) => {
		const l = await lineOf(item, text);
		return markTrace(agent(), { item, marks: [{ id: l.id, version: l.version, ...how } as never] });
	};
	const done = (ctx: Ctx, item: string, ...keys: string[]) =>
		recordSteps(ctx, { item, marks: keys.map((k) => ({ key: k, mark: 'done' as const })) });
	/** A plan somebody has begun to build. */
	const begun = async (title: string, parent?: string) => {
		const p = await make(title, parent);
		await done(person(), p.ref, '1.1');
		return p;
	};

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('does not let a list sent again ask for less, or lose an asked line, without the person', async () => {
		const p = await begun('Sent again');
		const file = await attach(p.ref, 'handover.md', TEXT);
		await send(p.ref, file, [{ ...RULE, everywhere: true }, OTHER]);
		const conflict = { code: 'CONFLICT' };
		await expect(
			send(p.ref, file, [
				{ ...RULE, everywhere: true },
				{ ...OTHER, class: 'background', note: 'only words' }
			])
		).rejects.toMatchObject(conflict);
		await expect(
			send(p.ref, file, [
				{ ...RULE, everywhere: true },
				{ ...OTHER, class: 'stage-later' }
			])
		).rejects.toMatchObject(conflict);
		await expect(send(p.ref, file, [RULE, OTHER])).rejects.toMatchObject(conflict);
		await mark(p.ref, OTHER.text, asked);
		await expect(send(p.ref, file, [{ ...RULE, everywhere: true }])).rejects.toMatchObject(
			conflict
		);
		expect((await lineOf(p.ref, OTHER.text)).state).toBe('asked');
		// With the person's own words it goes through
		await send(p.ref, file, [{ ...RULE, everywhere: true }], approval);
		expect(await lineOf(p.ref, OTHER.text)).toBeUndefined();
	});

	it('does not compare a design at fewer widths, or call its lines unreadable, without the person', async () => {
		const p = await begun('Narrower');
		const file = await attach(p.ref, 'design.html', HTML);
		await design(p.ref, file, ['One']);
		await expect(design(p.ref, file, ['One'], { widths: [1440] })).rejects.toMatchObject({
			code: 'CONFLICT'
		});
		await expect(design(p.ref, file, ['One'], { class: 'unchecked' })).rejects.toMatchObject({
			code: 'CONFLICT'
		});
	});

	it('takes only a design list through the door of designs, so nothing unquoted goes uncounted', async () => {
		const p = await make('Wrong door');
		const file = await attach(p.ref, 'handover.md', TEXT);
		const { source } = await beginRequirements(agent(), {
			item: p.ref,
			attachment: file,
			expected: 1
		});
		await putRequirementLines(agent(), { source, lines: [RULE] });
		await expect(commitSource(agent(), source)).rejects.toMatchObject({ code: 'INVALID' });
		expect(await commitRequirements(agent(), source)).toMatchObject({ uncovered: 1 });
	});

	it('does not let two lines clear each other, or a line of a later stage win', async () => {
		const p = await begun('Each other');
		const file = await attach(p.ref, 'handover.md', TEXT);
		await send(p.ref, file, [RULE, OTHER]);
		const a = await lineOf(p.ref, RULE.text);
		const b = await lineOf(p.ref, OTHER.text);
		const over = (l: typeof a, winner: string) => ({
			id: l.id,
			version: l.version,
			state: 'superseded' as const,
			winner
		});
		await expect(
			markTrace(agent(), { item: p.ref, marks: [over(a, b.id), over(b, a.id)] })
		).rejects.toMatchObject({ code: 'INVALID' });
		expect((await linesOf(p.ref)).every((l) => l.state === 'open')).toBe(true);
		await expect(
			markTrace(agent(), { item: p.ref, marks: [over(a, b.id)] })
		).resolves.toMatchObject({ marked: 1 });
	});

	it('allows only a difference that was measured, and another look only with a grant', async () => {
		const p = await begun('Allowed');
		const file = await attach(p.ref, 'design.html', HTML);
		const source = await design(p.ref, file, ['One'], { widths: [1440] });
		const allow = (kind: string) =>
			mark(p.ref, 'One', { state: 'allowed', evidence: 'the live data', allowedKind: kind });
		await expect(allow('real-data')).rejects.toMatchObject({ code: 'INVALID' });
		await recordCompare(agent(), {
			source,
			width: 1440,
			state: 'default',
			designVersion: null,
			host: 'localhost',
			pairs: null,
			results: [{ key: key('One'), ok: false, diffs: ['reads "Two"'] }]
		});
		await expect(allow('brand-tokens')).rejects.toMatchObject({ code: 'INVALID' });
		await expect(allow('real-data')).resolves.toMatchObject({ marked: 1 });
	});

	it('says nothing about lines outside the part of the page that was read', async () => {
		const p = await begun('A part');
		const file = await attach(p.ref, 'design.html', HTML);
		const source = await design(p.ref, file, ['One', 'Two'], { widths: [1440] });
		const run = (area: string, text: string) =>
			recordCompare(agent(), {
				source,
				width: 1440,
				state: 'default',
				area,
				designVersion: null,
				host: 'localhost',
				pairs: null,
				results: [{ key: key(text), ok: true }]
			});
		await run('header', 'One');
		await run('main', 'Two');
		expect((await linesOf(p.ref)).map((l) => l.state)).toEqual(['met', 'met']);
	});

	it('lets a child with a list of its own settle the lines and rules of its master', async () => {
		const master = await make('Master with rules');
		const file = await attach(master.ref, 'handover.md', TEXT);
		await send(master.ref, file, [{ ...RULE, everywhere: true }, OTHER]);
		const child = await make('Child with a list', master.ref);
		const own = await attach(child.ref, 'own.md', 'A rule of the child alone.\n');
		await send(child.ref, own, [
			{ class: 'agreed', text: 'A rule of the child alone.', place: '1' }
		]);
		const rule = await lineOf(master.ref, OTHER.text);
		await assignTrace(agent(), {
			item: master.ref,
			keys: [rule.key],
			to: child.ref,
			phase: '1'
		});
		const mine = (await readTrace(agent(), { item: child.ref })).lines.map((l) => l.text).sort();
		expect(mine).toEqual(['A rule of the child alone.', OTHER.text, RULE.text].sort());
		await assignTrace(agent(), {
			item: child.ref,
			source: (await lineOf(child.ref, 'A rule of the child alone.')).source as string,
			to: child.ref,
			phase: '1'
		});
		await mark(child.ref, OTHER.text, { state: 'met', evidence: 'export.ts:12' });
		await mark(child.ref, 'A rule of the child alone.', { state: 'met', evidence: 'a.ts:1' });
		// A rule that holds everywhere needs its phase, or it would look met and go on holding
		await expect(
			mark(child.ref, RULE.text, { state: 'met', evidence: 'a.ts:1' })
		).rejects.toMatchObject({ code: 'INVALID' });
		const phaseSteps = PLAN.phases[0].steps.map((_, i) => `1.${i + 1}`);
		await expect(done(agent(), child.ref, ...phaseSteps)).rejects.toMatchObject({
			code: 'TRACE_OPEN'
		});
		await mark(child.ref, RULE.text, { state: 'met', evidence: 'a.ts:1', phase: '1' });
		await done(agent(), child.ref, ...phaseSteps);
	});

	it('lets nobody be held by a master in the trash', async () => {
		const master = await make('Master to trash');
		const file = await attach(master.ref, 'handover.md', TEXT);
		const { source } = await send(master.ref, file, [RULE, OTHER]);
		const child = await make('Child left behind', master.ref);
		await assignTrace(agent(), { item: master.ref, source, to: child.ref, phase: '1' });
		await trashItem(person(), master.ref, undefined, true);
		await done(agent(), child.ref, ...PLAN.phases[0].steps.map((_, i) => `1.${i + 1}`));
	});

	it('does not let an agent take the steps of a phase away while its lines are open', async () => {
		const p = await begun('No steps left');
		const file = await attach(p.ref, 'handover.md', TEXT);
		const { source } = await send(p.ref, file, [RULE, OTHER]);
		await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '2' });
		const keys = PLAN.phases[1].steps.map((_, i) => `2.${i + 1}`);
		const remove = (k: string) => updateStep(agent(), { item: p.ref, key: k, remove: true });
		for (const k of keys.slice(0, -1)) await remove(k);
		await expect(remove(keys.at(-1)!)).rejects.toMatchObject({ code: 'TRACE_OPEN' });
	});

	it('does not move a line on by asking about it first', async () => {
		const p = await begun('Moved on');
		const file = await attach(p.ref, 'handover.md', TEXT);
		const { source } = await send(p.ref, file, [RULE, OTHER]);
		await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '1' });
		await mark(p.ref, RULE.text, asked);
		expect(
			await assignTrace(agent(), { item: p.ref, source, to: p.ref, phase: '2' })
		).toMatchObject({ assigned: 0, refused: 2 });
	});

	it('does not name a private file to someone who may not open it', async () => {
		const p = await make('Private name');
		const file = await attach(p.ref, 'secret-client-name.md', TEXT);
		await send(p.ref, file, [RULE, OTHER]);
		const seen = await readTrace({ ...w.ctx('viewer'), services }, { item: p.ref });
		expect(seen.lines).toEqual([]);
		expect(JSON.stringify(seen)).not.toContain('secret-client-name');
	});
});
