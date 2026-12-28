// THE REQUIREMENT LIST (AFB-20261228-0205): WORDS ARE CHECKED AGAINST THE STORED FILE, WHAT NOBODY QUOTED IS NAMED, AN UNREADABLE FILE
// HAS ONE LINE THAT CAN ONLY BE ASKED ABOUT, AND WHAT WINS OVER A LINE MUST ITSELF STAND

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { addAttachment } from '../../src/lib/server/ops/attachments';
import { run } from '../../src/lib/server/ops/context';
import { createItem } from '../../src/lib/server/ops/items';
import { markTrace, readTrace } from '../../src/lib/server/ops/trace';
import {
	beginRequirements,
	commitRequirements,
	putRequirementLines,
	requirementCoverage,
	traceDigest,
	unlistedFiles
} from '../../src/lib/server/ops/traceRequirements';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const TEXT = `# Handover

Match the canvas exactly.

- The map waits for stage 2.
- Export as Excel, never CSV.
`;

// -- FUNCTIONS -- //

describe('requirement list', () => {
	let db: TestDb;
	let w: World;
	const services = {
		storage: memoryStorage('trace-req-secret-0123456789'),
		baseUrl: 'https://afb.test'
	};
	const as = (who: keyof World['people']) => ({ ...w.ctx(who), services });
	const setup = async (
		title: string,
		name = 'handover.md',
		bytes = new TextEncoder().encode(TEXT)
	) => {
		const p = await createItem(as('member'), { project: w.projectKey, title, ...PLAN });
		const { attachment } = await addAttachment(
			as('member'),
			{ item: p.ref, filename: name, caption: 'The handover', kind: 'handover' },
			bytes
		);
		return { p, file: attachment.id };
	};
	const linesOf = async (item: string) =>
		(await readTrace(as('member'), { item, assigned: 'all' })).lines;

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('refuses reworded words and a wrong place, and saves nothing of that batch', async () => {
		const { p, file } = await setup('Quotes');
		const { source } = await beginRequirements(as('member'), {
			item: p.ref,
			attachment: file,
			expected: 1
		});
		for (const bad of [
			{ class: 'agreed', text: 'Match the canvas closely.', place: '3' },
			{ class: 'agreed', text: 'Match the canvas exactly.', place: '6' },
			{ class: 'agreed', text: 'Match the canvas exactly.', place: 'line three' },
			{ class: 'background', text: 'Match the canvas exactly.', place: '3' }
		])
			await expect(
				putRequirementLines(as('member'), {
					source,
					lines: [{ class: 'agreed', text: 'Export as Excel, never CSV.', place: '6' }, bad]
				})
			).rejects.toMatchObject({ code: 'INVALID' });
		expect(
			await putRequirementLines(as('member'), {
				source,
				lines: [{ class: 'agreed', text: 'Match the canvas exactly.', place: '3' }]
			})
		).toMatchObject({ received: 1 });
	});

	it('names what nobody quoted, until it is listed', async () => {
		const { p, file } = await setup('Coverage');
		const send = async (lines: Record<string, unknown>[]) => {
			const { source } = await beginRequirements(as('member'), {
				item: p.ref,
				attachment: file,
				expected: lines.length
			});
			await putRequirementLines(as('member'), { source, lines });
			return { source, done: await commitRequirements(as('member'), source) };
		};
		const first = await send([{ class: 'agreed', text: 'Match the canvas exactly.', place: '3' }]);
		expect(first.done.uncovered).toBe(2);
		expect(first.done.notQuoted.map((b) => b.place)).toEqual(['5', '6']);
		const second = await send([
			{ class: 'agreed', text: 'Match the canvas exactly.', place: '3' },
			{ class: 'stage-later', text: 'The map waits for stage 2.', place: '5' },
			{ class: 'agreed', text: 'Export as Excel, never CSV.', place: '6' }
		]);
		expect(second.source).toBe(first.source);
		expect(second.done).toMatchObject({ uncovered: 0, kept: 1, added: 2 });
		expect(await requirementCoverage(as('member'), second.source)).toMatchObject({ count: 0 });
	});

	it('gives an unreadable file one line that can only be asked about', async () => {
		const { p, file } = await setup(
			'Unreadable',
			'brief.pdf',
			new TextEncoder().encode('not a pdf at all')
		);
		expect(
			await beginRequirements(as('member'), { item: p.ref, attachment: file, expected: 3 })
		).toHaveProperty('unreadable');
		const [l] = await linesOf(p.ref);
		expect(l).toMatchObject({ class: 'unlisted', state: 'open' });
		const mark = (m: Record<string, unknown>) =>
			markTrace(as('member'), {
				item: p.ref,
				marks: [{ id: l.id, version: l.version, ...m } as never]
			});
		await expect(mark({ state: 'met', evidence: 'read it' })).rejects.toMatchObject({
			code: 'INVALID'
		});
		await mark({
			state: 'asked',
			reason: 'technical',
			evidence: 'the converter answers damaged',
			tried: 'another copy',
			instead: 'nothing yet',
			effect: 'its rules are not known'
		});
		expect((await linesOf(p.ref))[0].state).toBe('asked');
	}, 40_000);

	it('lets a line win only while it still stands, and never two over each other', async () => {
		const { p, file } = await setup('Winner');
		const { source } = await beginRequirements(as('member'), {
			item: p.ref,
			attachment: file,
			expected: 2
		});
		await putRequirementLines(as('member'), {
			source,
			lines: [
				{ class: 'agreed', text: 'Match the canvas exactly.', place: '3' },
				{ class: 'agreed', text: 'Export as Excel, never CSV.', place: '6' }
			]
		});
		await commitRequirements(as('member'), source);
		const [a, b] = await linesOf(p.ref);
		const beat = (loser: typeof a, winner: string) =>
			markTrace(as('member'), {
				item: p.ref,
				marks: [{ id: loser.id, version: loser.version, state: 'superseded', winner }]
			});
		await expect(beat(a, a.id)).rejects.toMatchObject({ code: 'INVALID' });
		await beat(a, b.id);
		await expect(beat(b, a.id)).rejects.toMatchObject({ code: 'INVALID' });
	});

	it('finds a handover file nobody listed, and answers a digest only for a plan with a trace', async () => {
		const { p, file } = await setup('Not listed');
		expect(await traceDigest(as('member'), p.ref)).toEqual({});
		const ids = await run(as('member'), async (tx) =>
			(await unlistedFiles(tx, p.id)).map((f) => f.id)
		);
		expect(ids).toEqual([file]);
	});
});
