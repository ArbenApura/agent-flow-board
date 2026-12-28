// THE TRACE VERBS (AFB-20261228-0205): AN IMPORT COUNTS ONLY WHEN IT IS WHOLE, MARKS SURVIVE A NEW VERSION, A WORKED PLAN CANNOT BE
// SHRUNK, STALE MARKS ARE REFUSED, A PURGE NEVER BREAKS, AND THE WORDS OF A PRIVATE FILE STAY WITH WHO MAY READ IT

// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { addAttachment } from '../../src/lib/server/ops/attachments';
import { purgeTrash } from '../../src/lib/server/ops/history';
import { createItem } from '../../src/lib/server/ops/items';
import { recordSteps } from '../../src/lib/server/ops/steps';
import {
	abandonSource,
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

const HTML = '<!doctype html><h1>Design</h1>';
const SUM = createHash('sha256').update(HTML).digest('hex');
const approval = { words: 'Yes, take it out', on: '2026-12-28' };

// -- FUNCTIONS -- //

describe('trace verbs', () => {
	let db: TestDb;
	let w: World;
	const services = {
		storage: memoryStorage('trace-test-secret-0123456789'),
		baseUrl: 'https://afb.test'
	};
	const as = (who: keyof World['people'], requestId?: string) => ({
		...w.ctx(who, requestId ? { requestId } : {}),
		services
	});
	const key = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
	const line = (text: string, extra: Record<string, unknown> = {}) => ({
		key: key(text),
		class: 'text' as const,
		text,
		screen: 'Overview',
		place: 'main > p',
		shownIn: ['default'],
		fingerprint: key(`look ${text}`),
		...extra
	});
	const planWithFile = async (title: string, visibility: 'public' | 'private' = 'private') => {
		const p = await createItem(as('member'), { project: w.projectKey, title, ...PLAN });
		const { attachment } = await addAttachment(
			as('member'),
			{
				item: p.ref,
				filename: 'design.html',
				caption: 'The design',
				kind: 'handover',
				visibility
			},
			new TextEncoder().encode(HTML)
		);
		return { p, file: attachment.id };
	};
	const begin = (item: string, file: string, expected: number) =>
		beginDesign(as('member'), {
			item,
			attachment: file,
			board: 'overview',
			title: 'Overview',
			checksum: SUM,
			widths: [1440, 390],
			states: [{ name: 'default', actions: [], proof: '' }],
			expected
		});
	const load = async (item: string, file: string, texts: string[], options = {}) => {
		const { source } = await begin(item, file, texts.length);
		await putDesignLines(as('member'), { source, lines: texts.map((t) => line(t)) });
		return { source, ...(await commitSource(as('member'), source, options)) };
	};
	const linesOf = async (item: string) =>
		(await readTrace(as('member'), { item, assigned: 'all' })).lines;
	const compare = (source: string, width: number, ok: string[], bad: string[] = []) =>
		recordCompare(as('member'), {
			source,
			width,
			state: 'default',
			designVersion: null,
			host: 'localhost',
			pairs: null,
			results: [
				...ok.map((t) => ({ key: key(t), ok: true })),
				...bad.map((t) => ({ key: key(t), ok: false, diffs: ['color'] }))
			]
		});

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('takes a list only from the attached file, and counts it only when every line arrived', async () => {
		const { p, file } = await planWithFile('Whole import');
		await expect(
			beginDesign(as('member'), {
				item: p.ref,
				attachment: file,
				board: 'x',
				title: 'x',
				checksum: 'a'.repeat(64),
				widths: [1440],
				states: [{ name: 'default', actions: [], proof: '' }],
				expected: 1
			})
		).rejects.toMatchObject({ code: 'CONFLICT' });
		const { source } = await begin(p.ref, file, 2);
		await putDesignLines(as('member'), { source, lines: [line('One')] });
		await expect(commitSource(as('member'), source)).rejects.toMatchObject({ code: 'INVALID' });
		expect(await linesOf(p.ref)).toHaveLength(0);
		// A retry of the same batch replaces itself
		await putDesignLines(as('member'), { source, lines: [line('One'), line('Two')] });
		expect(await commitSource(as('member'), source)).toMatchObject({ lines: 2, added: 2 });
		expect(await linesOf(p.ref)).toHaveLength(2);
		// More lines than announced are refused
		const again = await begin(p.ref, file, 1);
		await expect(
			putDesignLines(as('member'), { source: again.source, lines: [line('One'), line('Two')] })
		).rejects.toMatchObject({ code: 'INVALID' });
	});

	it('refuses a viewer, hides the plan from a guest and another org', async () => {
		const { p, file } = await planWithFile('Who may write');
		await expect(
			beginDesign(as('viewer'), {
				item: p.ref,
				attachment: file,
				board: 'x',
				title: 'x',
				checksum: SUM,
				widths: [1440],
				states: [{ name: 'default', actions: [], proof: '' }],
				expected: 1
			})
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(readTrace(as('guest'), { item: p.ref })).rejects.toMatchObject({
			code: 'NOT_FOUND'
		});
	});

	it('meets a line at every width only, and opens it again when a run is not clean', async () => {
		const { p, file } = await planWithFile('Two widths');
		const { source } = await load(p.ref, file, ['One', 'Two']);
		await compare(source, 1440, ['One', 'Two']);
		expect((await linesOf(p.ref)).map((l) => l.state)).toEqual(['open', 'open']);
		// A line the run does not name is not clean
		await compare(source, 390, ['One']);
		expect((await linesOf(p.ref)).map((l) => l.state)).toEqual(['met', 'open']);
		await compare(source, 1440, ['Two'], ['One']);
		expect((await linesOf(p.ref)).map((l) => l.state)).toEqual(['open', 'open']);
	});

	it('takes a phone menu at the phone width only, and a line no width showed as not measured', async () => {
		const { p, file } = await planWithFile('Phone only');
		const states = [
			{ name: 'default', actions: [], proof: '' },
			{ name: 'menu', actions: [], proof: 'Log out', widths: [390] }
		];
		const start = (list: typeof states) =>
			beginDesign(as('member'), {
				item: p.ref,
				attachment: file,
				board: 'overview',
				title: 'Overview',
				checksum: SUM,
				widths: [1440, 390],
				states: list,
				expected: 2
			});
		await expect(start([{ ...states[1], name: 'default' }])).rejects.toMatchObject({
			code: 'INVALID'
		});
		const { source } = await start(states);
		await putDesignLines(as('member'), {
			source,
			lines: [line('Log out', { shownIn: ['menu'] }), line('Bar')]
		});
		await commitSource(as('member'), source, {});
		const run = (width: number, state: string, results: object[]) =>
			recordCompare(as('member'), {
				source,
				width,
				state,
				designVersion: null,
				host: 'localhost',
				pairs: null,
				results: results as never
			});
		await expect(run(1440, 'menu', [])).rejects.toMatchObject({ code: 'INVALID' });
		await run(390, 'menu', [{ key: key('Log out'), ok: true }]);
		await run(1440, 'default', [{ key: key('Bar'), ok: true, absent: true }]);
		await run(390, 'default', [{ key: key('Bar'), ok: true, absent: true }]);
		const states1 = Object.fromEntries((await linesOf(p.ref)).map((l) => [l.text, l.state]));
		expect(states1).toEqual({ 'Log out': 'met', Bar: 'open' });
		await run(390, 'default', [{ key: key('Bar'), ok: true }]);
		expect((await linesOf(p.ref)).every((l) => l.state === 'met')).toBe(true);
	});

	it('closes an extra when it is gone from the same area, and leaves other areas alone', async () => {
		const { p, file } = await planWithFile('Extras');
		const { source } = await load(p.ref, file, ['One']);
		const run = (area: string, extras: { key: string; text: string; place: string }[]) =>
			recordCompare(as('member'), {
				source,
				width: 1440,
				state: 'default',
				area,
				designVersion: null,
				host: 'localhost',
				pairs: null,
				results: [{ key: key('One'), ok: true }],
				extras
			});
		await run('main', [{ key: key('extra'), text: 'Export', place: 'main > button' }]);
		const open = async () => (await linesOf(p.ref)).filter((l) => l.class === 'extra').length;
		expect(await open()).toBe(1);
		await run('aside', []);
		expect(await open()).toBe(1);
		await run('main', []);
		expect(await open()).toBe(0);
	});

	it('keeps the marks of unchanged lines, and will not shrink a worked plan without the person', async () => {
		const { p, file } = await planWithFile('New version');
		const { source } = await load(p.ref, file, ['One', 'Two', 'Three']);
		await compare(source, 1440, ['One', 'Two', 'Three']);
		await compare(source, 390, ['One', 'Two', 'Three']);
		// Before work began a list may change freely
		await load(p.ref, file, ['One', 'Two']);
		expect((await linesOf(p.ref)).map((l) => [l.text, l.state])).toEqual([
			['One', 'met'],
			['Two', 'met']
		]);
		await recordSteps(as('member'), { item: p.ref, marks: [{ key: '1.1', mark: 'done' }] });
		await expect(load(p.ref, file, ['One'])).rejects.toMatchObject({ code: 'CONFLICT' });
		await load(p.ref, file, ['One'], { approval });
		expect((await linesOf(p.ref)).map((l) => l.text)).toEqual(['One']);
	});

	it('marks all or none, at the version that was read', async () => {
		const { p, file } = await planWithFile('Marks');
		await load(p.ref, file, ['One', 'Two']);
		const [a, b] = await linesOf(p.ref);
		await expect(
			markTrace(as('member'), {
				item: p.ref,
				marks: [
					{ id: a.id, version: a.version, state: 'excluded', note: 'sample' },
					{ id: b.id, version: b.version, state: 'met', evidence: 'I built it' }
				]
			})
		).rejects.toMatchObject({ code: 'INVALID' });
		expect((await linesOf(p.ref)).map((l) => l.state)).toEqual(['open', 'open']);
		await markTrace(as('member'), {
			item: p.ref,
			marks: [{ id: a.id, version: a.version, state: 'excluded', note: 'sample' }]
		});
		// The second session still holds the old version
		await expect(
			markTrace(as('admin'), {
				item: p.ref,
				marks: [{ id: a.id, version: a.version, state: 'open' }]
			})
		).rejects.toMatchObject({ code: 'STALE_VERSION' });
	});

	it('gives lines to a real phase, and does not move an open line of a worked plan', async () => {
		const { p, file } = await planWithFile('Assign');
		const { source } = await load(p.ref, file, ['One', 'Two']);
		await expect(
			assignTrace(as('member'), { item: p.ref, source, to: p.ref, phase: '9' })
		).rejects.toMatchObject({ code: 'INVALID' });
		await recordSteps(as('member'), { item: p.ref, marks: [{ key: '1.1', mark: 'done' }] });
		expect(
			await assignTrace(as('member'), { item: p.ref, source, to: p.ref, phase: '1' })
		).toMatchObject({ assigned: 2, refused: 0 });
		expect(
			await assignTrace(as('member'), { item: p.ref, source, to: p.ref, phase: '2' })
		).toMatchObject({ assigned: 0, refused: 2 });
	});

	it('gives up a list that never arrived only with the person’s words once work began', async () => {
		const { p, file } = await planWithFile('Abandon');
		const { source } = await begin(p.ref, file, 5);
		await recordSteps(as('member'), { item: p.ref, marks: [{ key: '1.1', mark: 'done' }] });
		await expect(abandonSource(as('member'), source)).rejects.toMatchObject({ code: 'CONFLICT' });
		expect(await abandonSource(as('member'), source, approval)).toMatchObject({
			status: 'abandoned'
		});
	});

	it('writes counts and no words in its events, and repeats nothing for one requestId', async () => {
		const { p, file } = await planWithFile('Events');
		const { source } = await begin(p.ref, file, 1);
		await putDesignLines(as('member'), { source, lines: [line('A secret heading')] });
		const first = await commitSource(as('member', 'trace-commit-0001'), source);
		expect(await commitSource(as('member', 'trace-commit-0001'), source)).toEqual(first);
		const rows = await db.admin.query<{ verb: string; after: unknown; undoable: boolean }>(
			`select verb, after, undoable from event where item_id = '${p.id}' and verb like 'trace.%'`
		);
		expect(rows).toHaveLength(1);
		expect(rows[0].undoable).toBe(false);
		expect(JSON.stringify(rows)).not.toContain('secret heading');
	});

	it('shows a viewer the counts but not the words of a private file', async () => {
		const { p, file } = await planWithFile('Private words');
		await load(p.ref, file, ['Internal price']);
		const seen = await readTrace(as('viewer'), { item: p.ref, assigned: 'all' });
		expect(seen.lines).toEqual([]);
		expect(seen.trace?.lists?.[0].counts.total).toBe(1);
		expect(JSON.stringify(seen)).not.toContain('Internal price');
		const open = await planWithFile('Public words', 'public');
		await load(open.p.ref, open.file, ['Shown to all']);
		expect((await readTrace(as('viewer'), { item: open.p.ref })).lines).toHaveLength(1);
	});

	it('outlives a purge of its file, and goes with its plan', async () => {
		const { p, file } = await planWithFile('Purge');
		await load(p.ref, file, ['One']);
		await db.admin.exec(
			`update attachment set deleted_at = now() - interval '31 days' where id = '${file}'`
		);
		await purgeTrash(as('admin'));
		const [s] = await db.admin.query<{ attachment_id: string | null; checksum: string }>(
			`select attachment_id, checksum from trace_source where item_id = '${p.id}'`
		);
		expect(s).toEqual({ attachment_id: null, checksum: SUM });
		await db.admin.exec(
			`update item set deleted_at = now() - interval '31 days' where id = '${p.id}'`
		);
		await purgeTrash(as('admin'));
		const [n] = await db.admin.query<{ n: number }>(
			`select count(*)::int as n from trace_source where item_id = '${p.id}'`
		);
		expect(n.n).toBe(0);
	});

	it('answers no trace for a plan without one', async () => {
		const p = await createItem(as('member'), { project: w.projectKey, title: 'Plain', ...PLAN });
		expect(await readTrace(as('member'), { item: p.ref })).toEqual({
			item: p.ref,
			trace: null,
			lines: [],
			next: null
		});
	});
});
