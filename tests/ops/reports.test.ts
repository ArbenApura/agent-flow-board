// REPORTS (AFB-20261128-1144): WHO MAY BUILD AND READ, ONE REPORT FOR EACH PLAN, THE FILE CHECKS, PRIVACY OF A PLAN AND THE CLEAN-UP OF FILES

// IMPORTED DEP-MODULES
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { memoryStorage } from '../../src/lib/server/adapters/storage';
import { createItem, updateItem } from '../../src/lib/server/ops/items';
import {
	attachReport,
	draftReport,
	getReport,
	pdfPageCount,
	readReportFile,
	readReportPicture,
	removeReport,
	reportHtmlFor,
	reportKitIn,
	saveReport
} from '../../src/lib/server/ops/reports';
import { run } from '../../src/lib/server/ops/context';
import { updateProject } from '../../src/lib/server/ops/projects';
import { addScreen } from '../../src/lib/server/ops/screens';
import { makePostgres, type TestDb } from '../support/db';
import { makeWorld, PLAN, type World } from '../support/ops';

// -- CONSTANTS -- //

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
/** A small PNG-looking file with a real header (its width), made different by its last bytes. */
const png = (n: number, width = 1440) => {
	const b = new Uint8Array(33);
	b.set(SIG);
	b[11] = 13;
	b.set([0x49, 0x48, 0x44, 0x52], 12);
	new DataView(b.buffer).setUint32(16, width);
	new DataView(b.buffer).setUint32(20, 900);
	b[29] = Math.floor(n / 256);
	b[30] = n % 256;
	return b;
};
const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64');
/** A file that starts like a PDF, made different by its number. */
const pdf = (n: number) => b64(`%PDF-1.7\nreport ${n}\n%%EOF`);
/** A file that starts like a JPEG, made different by its number. */
const page = (n: number) => b64(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, n % 256, 1, 2, 3]));
const spec = (screen = 'item-report-tab', text = 'The update adds a report to every plan.') => ({
	title: 'Reports for every plan',
	summary: 'One short document with the result of the work.',
	date: '28 November 2026',
	sections: {
		summary: [{ type: 'p', text }],
		looks: [
			{
				type: 'figure',
				screen,
				marks: [{ n: 1, x: 10, y: 10, w: 30, h: 10, label: 'The download button' }]
			}
		]
	}
});

// -- FUNCTIONS -- //

describe('reports', () => {
	let db: TestDb;
	let w: World;
	const storage = memoryStorage('reports-test-secret-0123456789');
	const services = { storage, baseUrl: 'https://afb.test' };
	const as = (who: keyof World['people'], requestId?: string) => ({
		...w.ctx(who, requestId ? { requestId } : {}),
		services
	});
	const reportFiles = () => [...storage.files.keys()].filter((k) => k.startsWith('reports/'));
	/** A plan with one light screen on its Screens tab. */
	const plan = async (title: string, screenKey = 'item-report-tab', n = 1) => {
		const p = await createItem(as('member'), { project: w.projectKey, title, ...PLAN });
		const shot = await addScreen(
			as('member'),
			{ item: p.ref, screenKey, mode: 'light', width: 1440, caption: 'The Report tab' },
			png(n)
		);
		return { ref: p.ref, screenId: shot.screen.id };
	};

	beforeAll(async () => {
		db = await makePostgres();
		w = await makeWorld(db);
	}, 120_000);
	afterAll(() => db?.stop());

	it('drafts a report from the plan: its title, a figure for each screen, no words invented', async () => {
		const p = await plan('Draft plan');
		const draft = await draftReport(as('member'), p.ref);
		expect(draft.spec.title).toBe('Draft plan');
		expect(draft.template).toBe('changelog');
		expect(draft.sections.map((s) => s.title)).toEqual([
			'Summary',
			'What changed',
			'How it looks',
			'How it was checked'
		]);
		expect(Array.isArray(draft.spec.sections) && draft.spec.sections[2].blocks).toEqual([
			{ type: 'figure', screen: 'item-report-tab', caption: 'The Report tab', marks: [] }
		]);
		// The starter builds as it is (AFB-20261201-0048): its placeholder words pass every check
		const html = await reportHtmlFor(as('member'), { item: p.ref, spec: draft.spec });
		expect(html.ok).toBe(true);
		const checklist = await draftReport(as('member'), p.ref, 'checklist');
		expect(checklist.sections.map((s) => s.key)).toEqual(['summary', 'checklist', 'looks']);
		expect((await reportHtmlFor(as('member'), { item: p.ref, spec: checklist.spec })).ok).toBe(
			true
		);
		expect(draft.screens).toEqual([
			{ screen: 'item-report-tab', id: p.screenId, width: 1440, mime: 'image/png' }
		]);
		expect(draft.untrusted).toBe(true);
	});

	it('lets only writers draft, ask for the HTML, read a picture, save and remove', async () => {
		const p = await plan('Roles plan');
		const save = { item: p.ref, spec: spec(), pdf: pdf(1), pages: [page(1)] };
		for (const [who, code] of [
			['viewer', 'FORBIDDEN'],
			['guest', 'NOT_FOUND']
		] as const) {
			await expect(draftReport(as(who), p.ref)).rejects.toMatchObject({ code });
			await expect(reportHtmlFor(as(who), { item: p.ref, spec: spec() })).rejects.toMatchObject({
				code
			});
			await expect(
				readReportPicture(as(who), { item: p.ref, screen: p.screenId })
			).rejects.toMatchObject({ code });
			await expect(saveReport(as(who), save)).rejects.toMatchObject({ code });
		}
		expect(reportFiles()).toEqual([]);
		const made = await saveReport(as('member'), save);
		expect(made.report.pages).toBe(1);
		await expect(removeReport(as('viewer'), p.ref)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		// A viewer reads it, and is told they may not change it
		const read = await getReport(as('viewer'), p.ref);
		expect(read.report?.title).toBe('Reports for every plan');
		expect(read.report?.untrusted).toBe(true);
		expect(read.canWrite).toBe(false);
		expect((await getReport(as('member'), p.ref)).canWrite).toBe(true);
	});

	it('answers the HTML with the layout function, or the wording refusals', async () => {
		const p = await plan('Html plan');
		const ok = await reportHtmlFor(as('member'), { item: p.ref, spec: spec() });
		expect(ok.ok).toBe(true);
		if (!ok.ok) return;
		expect(ok.html).toContain(`pictures/${p.screenId}`);
		expect(ok.html).toContain("script-src 'none'");
		expect(ok.pictures).toEqual([p.screenId]);
		expect(ok.layout).toContain('getElementById');
		const refused = await reportHtmlFor(as('member'), {
			item: p.ref,
			spec: spec('item-report-tab', `This was done under ${p.ref} in step 1.2.`)
		});
		expect(refused.ok).toBe(false);
		if (refused.ok) return;
		expect(refused.refusals).toHaveLength(2);
		expect(refused.refusals[0]).toContain('sections[0].blocks[0] (section summary)');
		expect(refused.refusals[0]).toContain('[plan-reference]');
	});

	it('attaches a PDF made elsewhere, keeps a report unless told to replace it, and draws no pages of it (AFB-20261201-0048)', async () => {
		const p = await plan('Attach plan');
		const outside = new Uint8Array(
			Buffer.from('%PDF-1.4\n1 0 obj << /Type /Pages /Kids [] /Count 3 >> endobj\n%%EOF')
		);
		expect(pdfPageCount(outside)).toBe(3);
		// A hostile body of many pages nodes and no count is read in linear time (code critic, HIGH 1)
		const hostile = new Uint8Array(Buffer.from('%PDF-1.4\n' + '/Type/Pages'.repeat(200_000)));
		const started = performance.now();
		expect(pdfPageCount(hostile)).toBe(0);
		expect(performance.now() - started).toBeLessThan(2000);
		await expect(attachReport(as('viewer'), { item: p.ref }, outside)).rejects.toMatchObject({
			code: 'FORBIDDEN'
		});
		await expect(
			attachReport(as('member'), { item: p.ref }, new Uint8Array(Buffer.from('<html>')))
		).rejects.toMatchObject({ code: 'INVALID' });
		const made = await attachReport(
			as('member'),
			{ item: p.ref, caption: 'Go-live checklist' },
			outside
		);
		expect(made.report).toMatchObject({
			source: 'external',
			pages: 3,
			pageImages: [],
			title: 'Go-live checklist'
		});
		expect(made.replaced).toBeNull();
		// A second PDF does not replace the first unless the caller says so
		await expect(attachReport(as('member'), { item: p.ref }, outside)).rejects.toMatchObject({
			code: 'CONFLICT'
		});
		const again = await attachReport(
			as('member', 'attach-again'),
			{ item: p.ref, replace: true },
			outside
		);
		expect(again.replaced).toBe('external');
		// A build over it says it replaced an attached PDF
		const built = await saveReport(as('member'), {
			item: p.ref,
			spec: spec(),
			pdf: pdf(9),
			pages: [page(9)]
		});
		expect(built.replaced).toBe('external');
		expect(built.report.source).toBe('built');
	});

	it('refuses a figure of a screen the plan does not have, and one that asks for markers', async () => {
		const p = await plan('Figures plan');
		const other = await plan('Other plan', 'private-screen', 2);
		// The other plan has that screen; this plan does not, so its picture cannot be carried over
		await expect(
			reportHtmlFor(as('member'), { item: p.ref, spec: spec('private-screen') })
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(
			readReportPicture(as('member'), { item: p.ref, screen: other.screenId })
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(
			saveReport(as('member'), {
				item: p.ref,
				spec: spec('private-screen'),
				pdf: pdf(2),
				pages: [page(2)]
			})
		).rejects.toMatchObject({ code: 'INVALID' });
		const withMarkers = spec();
		(withMarkers.sections.looks[0] as unknown as { marks: unknown }).marks = 'screens';
		await expect(
			reportHtmlFor(as('member'), { item: p.ref, spec: withMarkers })
		).rejects.toMatchObject({ code: 'INVALID' });
		// Its own picture is read as base64
		const own = await readReportPicture(as('member'), { item: p.ref, screen: p.screenId });
		expect(own.mime).toBe('image/png');
		expect(Buffer.from(own.base64, 'base64').byteLength).toBe(33);
	});

	it('checks the files from their bytes and leaves nothing behind when a save is refused', async () => {
		const p = await plan('Files plan');
		const before = reportFiles().length;
		const base = { item: p.ref, spec: spec() };
		await expect(
			saveReport(as('member'), { ...base, pdf: b64('<html>not a pdf</html>'), pages: [page(1)] })
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(
			saveReport(as('member'), { ...base, pdf: pdf(3), pages: [b64('GIF89a not a page')] })
		).rejects.toMatchObject({ code: 'INVALID' });
		await expect(saveReport(as('member'), { ...base, pdf: pdf(3), pages: [] })).rejects.toThrow();
		await expect(
			saveReport(as('member'), { ...base, pdf: pdf(3), pages: Array(21).fill(page(1)) })
		).rejects.toThrow();
		await expect(
			saveReport(as('member'), {
				...base,
				spec: spec('item-report-tab', 'See src/lib/report/spec.ts for it.'),
				pdf: pdf(3),
				pages: [page(1)]
			})
		).rejects.toMatchObject({ code: 'INVALID' });
		expect(reportFiles()).toHaveLength(before);
	});

	it('removes every file it wrote when the save fails after the files were written, and keeps the earlier report', async () => {
		const p = await plan('Failing storage plan');
		const first = await saveReport(as('member'), {
			item: p.ref,
			spec: spec(),
			pdf: pdf(40),
			pages: [page(40)]
		});
		const before = [...reportFiles()].sort();
		// A storage that takes the PDF and the first page, then fails on the second page
		let puts = 0;
		const failing = {
			...storage,
			put: async (key: string, bytes: Uint8Array, mime: string) => {
				if (++puts === 3) throw new Error('The disk is full.');
				await storage.put(key, bytes, mime);
			}
		};
		await expect(
			saveReport(
				{ ...w.ctx('member'), services: { storage: failing, baseUrl: 'https://afb.test' } },
				{ item: p.ref, spec: spec(), pdf: pdf(41), pages: [page(41), page(42)] }
			)
		).rejects.toThrow(/disk is full/);
		expect(puts).toBe(3);
		// Nothing new is left behind, and the report that was there is untouched
		expect([...reportFiles()].sort()).toEqual(before);
		const still = await getReport(as('member'), p.ref);
		expect(still.report?.id).toBe(first.report.id);
		expect(still.report?.pages).toBe(1);
	});

	it('keeps one report for a plan: a second build replaces the first and its files go', async () => {
		const p = await plan('Replace plan');
		const before = new Set(reportFiles());
		const first = await saveReport(as('member'), {
			item: p.ref,
			spec: spec(),
			pdf: pdf(10),
			pages: [page(10), page(11)]
		});
		const firstFiles = reportFiles().filter((k) => !before.has(k));
		expect(firstFiles).toHaveLength(3);
		const second = await saveReport(as('member'), {
			item: p.ref,
			spec: spec(),
			pdf: pdf(12),
			pages: [page(12)]
		});
		expect(second.report.id).toBe(first.report.id);
		expect(second.report.pages).toBe(1);
		expect(second.report.pageImages).toHaveLength(1);
		const now = reportFiles().filter((k) => !before.has(k));
		expect(now).toHaveLength(2);
		for (const k of firstFiles) expect(now).not.toContain(k);
		// The same request id twice stores one build
		const again = { item: p.ref, spec: spec(), pdf: pdf(13), pages: [page(13)] };
		await saveReport(as('member', 'report-retry-0001'), again);
		await saveReport(as('member', 'report-retry-0001'), again);
		expect(reportFiles().filter((k) => !before.has(k))).toHaveLength(2);
	});

	it('serves the PDF and a page to a person who may see the plan, and removes the files with the report', async () => {
		const p = await plan('Read plan');
		const before = new Set(reportFiles());
		const made = await saveReport(as('member'), {
			item: p.ref,
			spec: spec(),
			pdf: pdf(20),
			pages: [page(20)]
		});
		const id = made.report.id;
		const file = await readReportFile(db, storage, w.people.viewer, id, null);
		expect(file?.mime).toBe('application/pdf');
		expect(file?.filename).toBe(`${p.ref}-report.pdf`);
		expect((await readReportFile(db, storage, w.people.viewer, id, 1))?.mime).toBe('image/jpeg');
		// A page that is not there, and a person of another organisation, get nothing
		expect(await readReportFile(db, storage, w.people.viewer, id, 2)).toBeNull();
		expect(await readReportFile(db, storage, w.other.userId, id, null)).toBeNull();
		await removeReport(as('member'), p.ref);
		expect((await getReport(as('member'), p.ref)).report).toBeNull();
		expect(reportFiles().filter((k) => !before.has(k))).toEqual([]);
		expect(await readReportFile(db, storage, w.people.viewer, id, null)).toBeNull();
		await expect(removeReport(as('member'), p.ref)).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('hides the report of a private plan from a person who cannot see the plan', async () => {
		const p = await plan('Private plan');
		const made = await saveReport(as('member'), {
			item: p.ref,
			spec: spec(),
			pdf: pdf(30),
			pages: [page(30)]
		});
		await updateItem(as('member'), { item: p.ref, visibility: 'private' });
		await expect(getReport(as('guest'), p.ref)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(await readReportFile(db, storage, w.people.guest, made.report.id, null)).toBeNull();
		expect(await readReportFile(db, storage, w.people.guest, made.report.id, 1)).toBeNull();
		// Its creator still reads it
		expect(await readReportFile(db, storage, w.people.member, made.report.id, null)).not.toBeNull();
	});

	it('reads the kit from the project: the byline and footer a manager set, and the default accent', async () => {
		await expect(
			updateProject(as('member'), { project: w.projectKey, reportByline: 'Prepared by a member' })
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await updateProject(as('owner'), {
			project: w.projectKey,
			reportByline: '  Prepared by the test team  ',
			reportFooter: 'Test company'
		});
		const ctx = as('member');
		const kit = await run(ctx, (tx) => reportKitIn(tx, ctx, w.projectId));
		expect(kit).toMatchObject({
			logo: null,
			accent: '#2563eb',
			byline: 'Prepared by the test team',
			footer: 'Test company'
		});
		await expect(
			updateProject(as('owner'), { project: w.projectKey, reportByline: 'x'.repeat(81) })
		).rejects.toThrow();
	});
});
