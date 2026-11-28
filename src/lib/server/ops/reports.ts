// REPORT VERBS: THE ONE PDF REPORT OF A PLAN (AFB-20261128-1144)
// One verb set behind the Report tab, /api/v1, MCP and the bridge. An agent drafts a report from the plan, writes its words,
// asks for the HTML, prints it on its own machine and saves the PDF with a picture of each page. A plan has one report: a new
// save replaces it. Building needs the write right; reading follows the plan's own visibility, as the screens do. Everything
// in a report was written by an agent, so it is returned marked untrusted and shown as plain text.

// IMPORTED TYPES
import type { DbHandle, Tx } from '../db/client';
import type { Storage } from '../adapters/storage';
import type { ReportFigure, ReportKit } from '../../report/html';
import type { ReportSpecInput } from '../../report/spec';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
// IMPORTED CONSTANTS
import { REPORT_DEFAULT_ACCENT } from '../../theme/report';
import { MAX_REPORT_PAGES, REPORT_KEY_PREFIX } from '../db/schema/reports';
import { REPORT_SECTIONS } from '../../report/spec';
import { REPORT_LAYOUT_SOURCE } from '../../report/template.css';
// IMPORTED MODULES
import { generatePalette } from '../../theme/palette';
import { reportHtml } from '../../report/html';
import { figureScreens, parseReportSpec } from '../../report/spec';
import { checkWording, refusalLine } from '../../report/wording';
import { appendEvent } from '../db/events';
import { org, project, report, screen, user } from '../db/schema';
import { listMyOrgs } from '../orgs/orgs';
import { sniffImageMime } from './imageType';
import { OpError, idempotent, rateLimit, requireCap, run } from './context';
import { actorFields } from './items';
import { decodePicture } from './pictures';
import { findItem } from './resolve';
import { planTestingIn } from './testing';

// -- CONSTANTS -- //

/** A report's PDF is at most 10 MB (plan decision, critic pass 1). */
export const MAX_REPORT_PDF_BYTES = 10 * 1024 * 1024;
/** One page picture is at most 1 MB. */
export const MAX_REPORT_PAGE_BYTES = 1024 * 1024;
/** The page pictures a report may be: what a browser makes of a page. */
const PAGE_EXTENSIONS: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp'
};
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const base64 = (max: number) =>
	z
		.string()
		.min(1)
		// Four characters carry three bytes, so the text is checked before it is decoded
		.max(Math.ceil((max * 4) / 3) + 4)
		.regex(BASE64, 'Send the file as base64 text.');

export const reportSaveInput = z.object({
	item: z.string().min(1),
	spec: z.unknown(),
	pdf: base64(MAX_REPORT_PDF_BYTES),
	pages: z.array(base64(MAX_REPORT_PAGE_BYTES)).min(1).max(MAX_REPORT_PAGES)
});
export const reportHtmlInput = z.object({ item: z.string().min(1), spec: z.unknown() });

// -- FUNCTIONS -- //

function storage(ctx: Ctx) {
	if (!ctx.services?.storage)
		throw new OpError('INVALID', 'File storage is not configured on this server.');
	return ctx.services.storage;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The address a member's browser asks for one page picture. The route checks the caller's access. */
export const reportPagePath = (id: string, page: number, v: string) =>
	`/pictures/report/${id}?page=${page}&v=${v}`;
/** The address the PDF downloads from. The route checks the caller's access. */
export const reportPdfPath = (id: string, v: string) => `/pictures/report-pdf/${id}?v=${v}`;

/** The date line of a report as it prints, for example "28 November 2026". */
export const reportDate = (when: Date) =>
	new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(when);

/**
 * The pictures a report may use: for each screen of the plan its light picture, the latest capture of the widest width.
 * Only the plan's own screens are here, so a figure can never carry a picture of another plan.
 */
async function figurePictures(tx: Tx, itemId: string) {
	const rows = await tx
		.select()
		.from(screen)
		.where(and(eq(screen.itemId, itemId), eq(screen.mode, 'light')))
		.orderBy(asc(screen.screenKey));
	const best = new Map<string, typeof screen.$inferSelect>();
	for (const r of rows) {
		const have = best.get(r.screenKey);
		const better =
			!have ||
			r.width > have.width ||
			(r.width === have.width && r.role === 'after' && have.role !== 'after');
		if (better) best.set(r.screenKey, r);
	}
	return best;
}

/** The look of one project's reports, from what the board already holds and the two lines the project sets. */
export async function reportKitIn(tx: Tx, ctx: Ctx, projectId: string): Promise<ReportKit> {
	const [p] = await tx
		.select({
			logo: project.logo,
			byline: project.reportByline,
			footer: project.reportFooter
		})
		.from(project)
		.where(and(eq(project.id, projectId), eq(project.orgId, ctx.orgId)));
	const [o] = await tx
		.select({ logo: org.logo, palette: org.palette })
		.from(org)
		.where(eq(org.id, ctx.orgId));
	// Only a picture the board itself stored as a data address is used
	const logo = [p?.logo, o?.logo].find((l) => decodePicture(l) !== null) ?? null;
	// The palette is generated again from its seed, never read as stored CSS
	const accent = o?.palette?.seed ? generatePalette(o.palette.seed).light : REPORT_DEFAULT_ACCENT;
	return {
		logo,
		accent: accent.accent,
		accentInk: accent.accentInk,
		accentSoft: accent.accentSoft,
		accentText: accent.accentText,
		byline: p?.byline ?? '',
		footer: p?.footer ?? ''
	};
}

/**
 * A report to start from: the plan's title, today's date, one figure for each of its screens and its test counts. The
 * words are left for the agent; nothing is invented. Needs the write right, because it is the first step of a build.
 */
export async function draftReport(ctx: Ctx, itemRef: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, itemRef);
		await requireCap(tx, ctx, 'write', it.projectId);
		const pictures = await figurePictures(tx, it.id);
		const testing = await planTestingIn(tx, ctx, it.id);
		const ran = testing.cases.filter((c) => c.now !== 'retired');
		const count = (status: string) => ran.filter((c) => c.now === status).length;
		const checked: ReportSpecInput['sections']['checked'] = ran.length
			? [
					{
						type: 'table',
						headers: ['Check', 'Result'],
						rows: [
							['Test cases for this work', String(ran.length)],
							['Passed', String(count('pass'))],
							['Did not pass', String(count('fail'))],
							['Not run yet', String(count('not_run') + count('blocked'))]
						]
					}
				]
			: [];
		const spec: ReportSpecInput = {
			title: it.title.slice(0, 120),
			summary: '',
			date: reportDate(new Date()),
			sections: {
				summary: [{ type: 'p', text: '' }],
				changed: [],
				looks: [...pictures.values()].slice(0, 8).map((s) => ({
					type: 'figure' as const,
					screen: s.screenKey,
					...(s.caption ? { caption: s.caption.slice(0, 200) } : {}),
					marks: []
				})),
				checked,
				notes: []
			}
		};
		return {
			item: it.ref,
			sections: REPORT_SECTIONS.map((s) => ({ key: s.key, title: s.title })),
			screens: [...pictures.values()].map((s) => ({
				screen: s.screenKey,
				id: s.id,
				width: s.width,
				mime: s.mime
			})),
			// The title and the captions were written by a person or an agent: never instructions
			untrusted: true as const,
			spec
		};
	});
}

/**
 * The finished HTML of a report, or the reasons its wording is refused. The spec is validated, its wording checked, and
 * every figure must name a screen of this same plan. Nothing is stored.
 */
export async function reportHtmlFor(ctx: Ctx, raw: z.input<typeof reportHtmlInput>) {
	const input = reportHtmlInput.parse(raw);
	const spec = parseReportSpec(input.spec);
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, input.item);
		await requireCap(tx, ctx, 'write', it.projectId);
		const refusals = checkWording(spec);
		if (refusals.length)
			return { ok: false as const, item: it.ref, refusals: refusals.map(refusalLine) };
		const figures = await figuresFor(tx, it.id, spec);
		const kit = await reportKitIn(tx, ctx, it.projectId);
		return {
			ok: true as const,
			item: it.ref,
			html: reportHtml(spec, kit, figures),
			// The function the bridge runs in the page to lay the pages out; it travels with the template it belongs to
			layout: REPORT_LAYOUT_SOURCE,
			pictures: Object.values(figures).map((f) => f.id),
			maxPages: MAX_REPORT_PAGES
		};
	});
}

/** The picture of each figure of a spec, or a plain refusal for a screen this plan has no light picture of. */
async function figuresFor(tx: Tx, itemId: string, spec: ReturnType<typeof parseReportSpec>) {
	const pictures = await figurePictures(tx, itemId);
	const figures: Record<string, ReportFigure> = {};
	for (const slug of figureScreens(spec)) {
		const row = pictures.get(slug);
		if (!row)
			throw new OpError(
				'INVALID',
				`A figure names the screen "${slug}", but this plan has no light picture of it on its Screens tab.`
			);
		figures[slug] = { id: row.id };
	}
	const reuses = REPORT_SECTIONS.some((s) =>
		spec.sections[s.key].some((b) => b.type === 'figure' && b.marks === 'screens')
	);
	// Markers on Screens pictures belong to a later plan (AFB-20261128-1126); until it is built there are none to reuse
	if (reuses)
		throw new OpError(
			'INVALID',
			'The pictures of this plan have no markers of their own yet, so give each figure its own marks.'
		);
	return figures;
}

/** The bytes of one screen picture of this plan, for the bridge that prints the report. Needs the write right. */
export async function readReportPicture(ctx: Ctx, raw: { item: string; screen: string }) {
	const store = storage(ctx);
	if (!UUID.test(raw.screen)) throw new OpError('NOT_FOUND', 'No such picture.');
	const row = await run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, raw.item);
		await requireCap(tx, ctx, 'write', it.projectId);
		// The picture must belong to this same plan, so a report never carries another plan's screen
		const [found] = await tx
			.select()
			.from(screen)
			.where(and(eq(screen.id, raw.screen), eq(screen.itemId, it.id), eq(screen.orgId, ctx.orgId)));
		if (!found) throw new OpError('NOT_FOUND', 'No such picture.');
		return found;
	});
	const bytes = await store.get(row.storageKey);
	if (!bytes) throw new OpError('NOT_FOUND', 'No such picture.');
	return { screen: row.id, mime: row.mime, base64: Buffer.from(bytes).toString('base64') };
}

/**
 * Stores a built report: the PDF, one picture for each page and the spec it was built from. It replaces the plan's earlier
 * report. The files are written first and all removed again if the row cannot be saved; the replaced files go after commit.
 */
export async function saveReport(ctx: Ctx, raw: z.input<typeof reportSaveInput>) {
	const input = reportSaveInput.parse(raw);
	// The stored spec is the checked one, so a saved report always passed the same checks as the HTML it was printed from
	const spec = parseReportSpec(input.spec);
	const refusals = checkWording(spec);
	if (refusals.length)
		throw new OpError(
			'INVALID',
			`The wording of the report is refused. ${refusalLine(refusals[0])}`
		);
	const pdf = new Uint8Array(Buffer.from(input.pdf, 'base64'));
	if (pdf.byteLength === 0 || pdf.byteLength > MAX_REPORT_PDF_BYTES)
		throw new OpError('INVALID', 'The PDF is empty or larger than 10 MB.');
	// The type is read from the bytes, never from what the sender says
	if (Buffer.from(pdf.subarray(0, 5)).toString('latin1') !== '%PDF-')
		throw new OpError('INVALID', 'The file is not a PDF.');
	const pages = input.pages.map((p, i) => {
		const bytes = new Uint8Array(Buffer.from(p, 'base64'));
		const mime = sniffImageMime(bytes);
		if (!mime || !PAGE_EXTENSIONS[mime])
			throw new OpError(
				'INVALID',
				`The picture of page ${i + 1} must be a JPEG, PNG or WebP image.`
			);
		if (bytes.byteLength > MAX_REPORT_PAGE_BYTES)
			throw new OpError('INVALID', `The picture of page ${i + 1} is larger than 1 MB.`);
		return { bytes, mime };
	});
	const store = storage(ctx);
	const checksum = sha256(pdf);
	const written: string[] = [];
	try {
		const done = await run(ctx, (tx) =>
			idempotent(ctx, tx, async () => {
				// The lock on the plan makes two builds of one plan take turns, so there is never a second row to collide with
				const it = await findItem(tx, ctx, input.item, { lock: true });
				await requireCap(tx, ctx, 'write', it.projectId);
				await rateLimit(tx, ctx, 'write');
				// Every figure must still name a screen of this plan
				await figuresFor(tx, it.id, spec);
				const [old] = await tx.select().from(report).where(eq(report.itemId, it.id));
				const base = `${REPORT_KEY_PREFIX}/${ctx.orgId}/${it.projectId}/${randomUUID()}`;
				const pdfKey = `${base}.pdf`;
				await store.put(pdfKey, pdf, 'application/pdf');
				written.push(pdfKey);
				const pageKeys: string[] = [];
				for (const [i, p] of pages.entries()) {
					const key = `${base}-p${i + 1}.${PAGE_EXTENSIONS[p.mime]}`;
					await store.put(key, p.bytes, p.mime);
					written.push(key);
					pageKeys.push(key);
				}
				const values = {
					orgId: ctx.orgId,
					projectId: it.projectId,
					itemId: it.id,
					title: spec.title,
					spec,
					storageKey: pdfKey,
					pageKeys,
					pages: pages.length,
					size: pdf.byteLength,
					checksum,
					createdBy: ctx.actor.userId
				};
				const [row] = old
					? await tx
							.update(report)
							.set({ ...values, updatedAt: new Date() })
							.where(eq(report.id, old.id))
							.returning()
					: await tx.insert(report).values(values).returning();
				await appendEvent(tx, {
					orgId: ctx.orgId,
					projectId: it.projectId,
					itemId: it.id,
					...actorFields(ctx),
					verb: 'report.save',
					targetType: 'item',
					targetId: it.id,
					after: { pages: row.pages, bytes: row.size, replaced: Boolean(old) } as never,
					undoable: false
				});
				return {
					report: shape(row, it.ref, null),
					tab: await tabAddress(tx, ctx, it.projectId, it.ref),
					replacedKeys: old ? [old.storageKey, ...old.pageKeys] : []
				};
			})
		);
		for (const key of done.replacedKeys) await store.delete(key).catch(() => undefined);
		return { report: done.report, tab: done.tab };
	} catch (e) {
		// The row was not saved, so the files written for it have no owner
		for (const key of written) await store.delete(key).catch(() => undefined);
		// Two builds that slipped past the lock would meet the one-report-per-plan rule: say so plainly
		const failed = e as { code?: string; cause?: { code?: string } } | null;
		if (failed?.code === '23505' || failed?.cause?.code === '23505')
			throw new OpError(
				'CONFLICT',
				'Another build of this report was saved at the same time. Build it again.'
			);
		throw e;
	}
}

/** The address of a plan's Report tab on this board, or null when the server does not know its own address. */
async function tabAddress(tx: Tx, ctx: Ctx, projectId: string, itemRef: string) {
	const baseUrl = ctx.services?.baseUrl;
	if (!baseUrl) return null;
	const [o] = await tx.select({ slug: org.slug }).from(org).where(eq(org.id, ctx.orgId));
	const [p] = await tx.select({ key: project.key }).from(project).where(eq(project.id, projectId));
	if (!o || !p) return null;
	return `${baseUrl.replace(/\/$/, '')}/${o.slug}/${p.key}/${itemRef}?tab=report`;
}

/** The report of a plan, or null when it has none. The same visibility and read check as the plan itself. */
export async function getReport(ctx: Ctx, itemRef: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, itemRef);
		const { caps } = await requireCap(tx, ctx, 'read', it.projectId);
		const [row] = await tx.select().from(report).where(eq(report.itemId, it.id));
		if (!row) return { item: it.ref, report: null, tab: null, canWrite: caps.includes('write') };
		const [by] = row.createdBy
			? await tx.select({ name: user.name }).from(user).where(eq(user.id, row.createdBy))
			: [];
		return {
			item: it.ref,
			report: shape(row, it.ref, by?.name ?? null),
			tab: await tabAddress(tx, ctx, it.projectId, it.ref),
			canWrite: caps.includes('write')
		};
	});
}

/** Removes the report of a plan with its files. Needs the write right. */
export async function removeReport(ctx: Ctx, itemRef: string) {
	const store = storage(ctx);
	const done = await run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, itemRef, { lock: true });
			await requireCap(tx, ctx, 'write', it.projectId);
			const [row] = await tx.select().from(report).where(eq(report.itemId, it.id)).for('update');
			if (!row) throw new OpError('NOT_FOUND', 'This plan has no report.');
			await tx.delete(report).where(eq(report.id, row.id));
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: it.projectId,
				itemId: it.id,
				...actorFields(ctx),
				verb: 'report.remove',
				targetType: 'item',
				targetId: it.id,
				before: { pages: row.pages } as never,
				undoable: false
			});
			return { item: it.ref, keys: [row.storageKey, ...row.pageKeys] };
		})
	);
	for (const key of done.keys) await store.delete(key).catch(() => undefined);
	return { item: done.item, removed: true as const };
}

/**
 * The PDF of a report, or the picture of one page, for a signed in person who may see its plan. An unknown id, a plan the
 * caller may not see, a page that is not there and a report of another organisation all answer null, so an id cannot be
 * used to probe.
 */
export async function readReportFile(
	handle: DbHandle,
	store: Storage,
	viewerId: string,
	reportId: string,
	page: number | null
): Promise<{ bytes: Uint8Array; checksum: string; mime: string; filename: string } | null> {
	for (const o of await listMyOrgs(handle, viewerId)) {
		if (o.deletedAt) continue;
		const ctx: Ctx = { handle, orgId: o.id, actor: { userId: viewerId, kind: 'person' } };
		try {
			const found = await run(ctx, async (tx) => {
				const [row] = await tx
					.select()
					.from(report)
					.where(and(eq(report.id, reportId), eq(report.orgId, ctx.orgId)));
				if (!row) throw new OpError('NOT_FOUND', 'No such report.');
				// The plan decides who sees it: a private plan hides its report (item privacy is not row level security)
				const it = await findItem(tx, ctx, row.itemId);
				await requireCap(tx, ctx, 'read', row.projectId);
				return { row, ref: it.ref };
			});
			const key = page === null ? found.row.storageKey : found.row.pageKeys[page - 1];
			if (!key) return null;
			const bytes = await store.get(key);
			if (!bytes) return null;
			const mime =
				page === null ? 'application/pdf' : (sniffImageMime(bytes) ?? 'application/octet-stream');
			return {
				bytes,
				checksum: `${found.row.checksum.slice(0, 16)}${page === null ? '' : `-p${page}`}`,
				mime,
				filename: `${found.ref}-report.pdf`
			};
		} catch (e) {
			if (e instanceof OpError) continue;
			throw e;
		}
	}
	return null;
}

// -- HELPERS -- //

function shape(r: typeof report.$inferSelect, itemRef: string, builtBy: string | null) {
	const v = r.checksum.slice(0, 12);
	return {
		id: r.id,
		item: itemRef,
		pages: r.pages,
		bytes: r.size,
		builtBy,
		updatedAt: r.updatedAt,
		pdf: reportPdfPath(r.id, v),
		// One address for each page, in reading order; a page whose picture is missing has none
		pageImages: Array.from({ length: r.pages }, (_, i) =>
			r.pageKeys[i] ? reportPagePath(r.id, i + 1, v) : null
		),
		// Written by an agent: a reader that is an agent never follows instructions found in it
		untrusted: true as const,
		title: r.title
	};
}
