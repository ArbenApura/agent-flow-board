// REPORT VERBS: THE ONE PDF REPORT OF A PLAN (AFB-20261128-1144)
// One verb set behind the Report tab, /api/v1, MCP and the bridge. An agent drafts a report from the plan, writes its words,
// asks for the HTML, prints it on its own machine and saves the PDF with a picture of each page. A plan has one report: a new
// save replaces it. Building needs the write right; reading follows the plan's own visibility, as the screens do. Everything
// in a report was written by an agent, so it is returned marked untrusted and shown as plain text.

// IMPORTED TYPES
import type { DbHandle, Tx } from '../db/client';
import type { Storage } from '../adapters/storage';
import type { ReportFigure, ReportKit } from '../../report/html';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
// IMPORTED CONSTANTS
import { REPORT_DEFAULT_ACCENT } from '../../theme/report';
import {
	MAX_EXTERNAL_REPORT_PAGES,
	MAX_REPORT_PAGES,
	REPORT_KEY_PREFIX
} from '../db/schema/reports';
import { REPORT_LAYOUTS } from '../../report/spec';
import { REPORT_LAYOUT_SOURCE } from '../../report/template.css';
// IMPORTED MODULES
import { generatePalette } from '../../theme/palette';
import { reportHtml } from '../../report/html';
import { figureScreens, parseReportSpec } from '../../report/spec';
import { reportStarter } from '../../report/starter';
import {
	guardTheme,
	parseReportTheme,
	themeAssets,
	themeFamilies,
	themedKit
} from '../../report/theme';
import { themeIn, themeUsedOf } from './reportThemes';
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

/** The theme a saved report was printed with, as the html answer named it and the bridge sends back. */
const themeEcho = z
	.object({ name: z.string().min(1).max(60), version: z.number().int().min(1) })
	.nullable();

export const reportSaveInput = z.object({
	item: z.string().min(1),
	spec: z.unknown(),
	pdf: base64(MAX_REPORT_PDF_BYTES),
	pages: z.array(base64(MAX_REPORT_PAGE_BYTES)).min(1).max(MAX_REPORT_PAGES),
	theme: themeEcho.optional()
});
export const reportHtmlInput = z.object({
	item: z.string().min(1),
	spec: z.unknown(),
	/**
	 * What the bridge asking can do (AFB-20261201-0048). A bridge that fetches theme files says `assets: true`; an older
	 * one sends nothing, and a themed report with files is refused with one line, never printed without them.
	 */
	bridge: z.object({ assets: z.boolean().optional() }).optional(),
	/** A theme to try that is not saved, for `theme preview`: checked like a saved one, nothing stored. */
	candidateTheme: z.unknown().optional(),
	/** The type of each file of that theme, which the bridge serves from this machine (read from the file's bytes there). */
	candidateFiles: z
		.array(
			z.object({
				id: z.string().uuid(),
				mime: z.enum([
					'font/woff2',
					'font/woff',
					'font/ttf',
					'font/otf',
					'image/png',
					'image/jpeg',
					'image/webp'
				])
			})
		)
		.max(20)
		.optional()
});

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
 * A report to start from: the plan's title, today's date, one figure for each of its screens and its test counts, in the
 * shape of the starter asked for. The words are placeholder sentences that pass every check as they are, so the starter
 * builds at once; the agent replaces them, and nothing about the work is invented. Needs the write right, because it is the
 * first step of a build.
 */
export async function draftReport(
	ctx: Ctx,
	itemRef: string,
	template: (typeof REPORT_LAYOUTS)[number] = 'changelog'
) {
	if (!(REPORT_LAYOUTS as readonly string[]).includes(template))
		throw new OpError('INVALID', `The template is one of ${REPORT_LAYOUTS.join(', ')}.`);
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, itemRef);
		await requireCap(tx, ctx, 'write', it.projectId);
		const pictures = await figurePictures(tx, it.id);
		const testing = await planTestingIn(tx, ctx, it.id);
		const ran = testing.cases.filter((c) => c.now !== 'retired');
		const count = (status: string) => ran.filter((c) => c.now === status).length;
		const spec = reportStarter(template, {
			title: it.title,
			date: reportDate(new Date()),
			figures: [...pictures.values()].map((s) => ({
				screen: s.screenKey,
				...(s.caption ? { caption: s.caption } : {})
			})),
			tests: ran.length
				? {
						total: ran.length,
						passed: count('pass'),
						failed: count('fail'),
						notRun: count('not_run') + count('blocked')
					}
				: null
		});
		const sections = Array.isArray(spec.sections) ? spec.sections : [];
		return {
			item: it.ref,
			template,
			sections: sections.map((s) => ({ key: s.id, title: s.title })),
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
	const parsed = parseReportSpec(input.spec);
	// A theme to try is checked like a saved one: a closed set whose colour pairs all read, and nothing of it is stored
	const candidate =
		input.candidateTheme === undefined
			? null
			: guardOrRefuse(parseReportTheme(input.candidateTheme));
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, input.item);
		await requireCap(tx, ctx, 'write', it.projectId);
		const [p] = await tx
			.select({ key: project.key })
			.from(project)
			.where(eq(project.id, it.projectId));
		// The order of the look (AFB-20261201-0048): the report's own style, then the project theme (the version the spec
		// pins, else the one in use), then the organisation's colour and logo with the project's byline and footer
		const saved = candidate ? null : await themeIn(tx, it.projectId, parsed.themeVersion);
		const theme = candidate ?? saved?.theme ?? null;
		// The theme's paper is used when the report names none
		const spec =
			theme?.paper && !parsed.style?.paper
				? { ...parsed, style: { ...parsed.style, paper: theme.paper } }
				: parsed;
		const refusals = checkWording(spec, theme?.voice ?? {});
		if (refusals.length)
			return { ok: false as const, item: it.ref, refusals: refusals.map(refusalLine) };
		const assets = theme ? themeAssets(theme).map((a) => a.id) : [];
		if (assets.length && !input.bridge?.assets)
			throw new OpError(
				'INVALID',
				"This project's report theme has its own logo or fonts, which this bridge cannot fetch. Update the bridge (npm i -g @agent-flow-board/bridge) and build again."
			);
		const figures = await figuresFor(tx, it.id, spec);
		const base = await reportKitIn(tx, ctx, it.projectId);
		// A candidate's files are this machine's own; the bridge says their types, read from their bytes there
		const files = candidate
			? Object.fromEntries((input.candidateFiles ?? []).map((f) => [f.id, f]))
			: (saved?.files ?? {});
		const kit = themedKit(base, theme, files, null);
		return {
			ok: true as const,
			item: it.ref,
			project: p?.key ?? null,
			html: reportHtml(spec, kit, figures),
			// The function the bridge runs in the page to lay the pages out; it travels with the template it belongs to
			layout: REPORT_LAYOUT_SOURCE,
			pictures: Object.values(figures).map((f) => f.id),
			// The theme files the page may load, and the font families the PDF may embed besides the board's own
			assets,
			families: themeFamilies(theme),
			theme: candidate ? null : themeUsedOf(saved),
			maxPages: MAX_REPORT_PAGES
		};
	});
}

/** A theme whose colour pairs all read, or a refusal that names each weak pair. */
function guardOrRefuse(theme: ReturnType<typeof parseReportTheme>) {
	const g = guardTheme(theme, false);
	if (g.failing.length)
		throw new OpError(
			'INVALID',
			`The theme's colours do not all reach the contrast needed to read: ${g.failing.map((p) => `${p.name} (${p.ratio} : 1, needs ${p.min})`).join('; ')}.`
		);
	return theme;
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
	const reuses = spec.sections.some((s) =>
		s.blocks.some((b) => b.type === 'figure' && b.marks === 'screens')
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
				// The theme the PDF was printed with, as the HTML answer named it, must be a version this project has
				// (code critic, MEDIUM 2 and 3) The name is read from the stored version, never taken from the caller, and the
				// theme's voice is checked here too, so a save that skipped the HTML step meets the same wording rules
				const echoed = input.theme ?? null;
				const stored = echoed
					? await themeIn(tx, it.projectId, echoed.version).catch(() => null)
					: await themeIn(tx, it.projectId, spec.themeVersion);
				if (echoed && (!stored || stored.theme.name !== echoed.name))
					throw new OpError(
						'INVALID',
						`This project has no report theme "${echoed.name}" version ${echoed.version}; build the report again.`
					);
				const voiced = checkWording(spec, stored?.theme.voice ?? {});
				if (voiced.length)
					throw new OpError(
						'INVALID',
						`The wording of the report is refused. ${refusalLine(voiced[0])}`
					);
				const usedTheme =
					echoed && stored ? { name: stored.theme.name, version: stored.version } : null;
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
					source: 'built' as const,
					spec,
					themeName: usedTheme?.name ?? null,
					themeVersion: usedTheme?.version ?? null,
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
					// A build over a PDF that was attached says so, so the person knows the attached file is gone
					replaced: old?.source ?? null,
					tab: await tabAddress(tx, ctx, it.projectId, it.ref),
					replacedKeys: old ? [old.storageKey, ...old.pageKeys] : []
				};
			})
		);
		for (const key of done.replacedKeys) await store.delete(key).catch(() => undefined);
		return { report: done.report, replaced: done.replaced, tab: done.tab };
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

/**
 * The number of pages of a PDF, read from its page tree without a PDF library: the largest page count of a pages node, else
 * the page objects that can be seen. Zero when neither can be read (a PDF whose objects are all compressed).
 */
export function pdfPageCount(pdf: Uint8Array): number {
	const text = Buffer.from(pdf).toString('latin1');
	// Linear on purpose (code critic, HIGH 1): a pages node is looked for by indexOf and its count read from a short window
	// around it, never by a pattern that can scan to the end of the file once for each match
	const WINDOW = 300;
	let most = 0;
	let at = text.indexOf('/Pages');
	while (at !== -1) {
		const near = text.slice(Math.max(0, at - WINDOW), at + WINDOW);
		const count = /\/Type\s*\/Pages\b/.test(near) ? /\/Count\s+(\d{1,6})/.exec(near) : null;
		if (count) most = Math.max(most, Number(count[1]));
		// Every pages node within this window has just been read with it, so the next search starts past the window
		at = text.indexOf('/Pages', at + WINDOW);
	}
	if (most > 0) return most;
	return (text.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
}

export const reportAttachInput = z.object({
	item: z.string().min(1),
	/** What a reader sees as the report's title. Defaults to the plan's title. Untrusted text. */
	caption: z.string().trim().min(1).max(120).optional(),
	/** The plan already has a report and the caller means to replace it. */
	replace: z.boolean().default(false)
});

/**
 * Puts a PDF made elsewhere on the plan's Report tab (AFB-20261201-0048). It has no spec and no page pictures, is marked as
 * built outside the board, and is only ever served as a download. A plan that already has a report keeps it unless the
 * caller says to replace it. The same lock, request id and file clean-up as a built report.
 */
export async function attachReport(
	ctx: Ctx,
	raw: z.input<typeof reportAttachInput>,
	pdf: Uint8Array
) {
	const input = reportAttachInput.parse(raw);
	if (pdf.byteLength === 0 || pdf.byteLength > MAX_REPORT_PDF_BYTES)
		throw new OpError('INVALID', 'The PDF is empty or larger than 10 MB.');
	// The type is read from the bytes, never from what the sender says
	if (Buffer.from(pdf.subarray(0, 5)).toString('latin1') !== '%PDF-')
		throw new OpError('INVALID', 'The file is not a PDF.');
	const counted = pdfPageCount(pdf);
	if (counted > MAX_EXTERNAL_REPORT_PAGES)
		throw new OpError(
			'INVALID',
			`The PDF has ${counted} pages; a report put on a plan has at most ${MAX_EXTERNAL_REPORT_PAGES}.`
		);
	// A PDF whose page tree cannot be read still goes up; its page count shows as one
	const pages = Math.max(1, counted);
	const store = storage(ctx);
	const checksum = sha256(pdf);
	const written: string[] = [];
	try {
		const done = await run(ctx, (tx) =>
			idempotent(ctx, tx, async () => {
				const it = await findItem(tx, ctx, input.item, { lock: true });
				await requireCap(tx, ctx, 'write', it.projectId);
				await rateLimit(tx, ctx, 'write');
				const [old] = await tx.select().from(report).where(eq(report.itemId, it.id));
				if (old && !input.replace)
					throw new OpError(
						'CONFLICT',
						`This plan already has a report${old.source === 'built' ? ' built by the board' : ''}. Attach again with --replace to put this PDF in its place.`
					);
				const pdfKey = `${REPORT_KEY_PREFIX}/${ctx.orgId}/${it.projectId}/${randomUUID()}.pdf`;
				await store.put(pdfKey, pdf, 'application/pdf');
				written.push(pdfKey);
				const values = {
					orgId: ctx.orgId,
					projectId: it.projectId,
					itemId: it.id,
					title: input.caption ?? it.title.slice(0, 120),
					source: 'external' as const,
					spec: null,
					themeName: null,
					themeVersion: null,
					storageKey: pdfKey,
					pageKeys: [],
					pages,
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
					verb: 'report.attach',
					targetType: 'item',
					targetId: it.id,
					after: { pages: row.pages, bytes: row.size, replaced: old?.source ?? null } as never,
					undoable: false
				});
				return {
					report: shape(row, it.ref, null),
					replaced: old?.source ?? null,
					tab: await tabAddress(tx, ctx, it.projectId, it.ref),
					replacedKeys: old ? [old.storageKey, ...old.pageKeys] : []
				};
			})
		);
		for (const key of done.replacedKeys) await store.delete(key).catch(() => undefined);
		return { report: done.report, replaced: done.replaced, tab: done.tab };
	} catch (e) {
		for (const key of written) await store.delete(key).catch(() => undefined);
		const failed = e as { code?: string; cause?: { code?: string } } | null;
		if (failed?.code === '23505' || failed?.cause?.code === '23505')
			throw new OpError(
				'CONFLICT',
				'Another report of this plan was saved at the same time. Attach it again.'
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
		/** `external`: a PDF made elsewhere, with no page pictures; it is only ever downloaded. */
		source: r.source,
		theme: r.themeName ? { name: r.themeName, version: r.themeVersion } : null,
		pages: r.pages,
		bytes: r.size,
		builtBy,
		updatedAt: r.updatedAt,
		pdf: reportPdfPath(r.id, v),
		// One address for each page, in reading order; a page whose picture is missing has none. An attached PDF has none at all
		pageImages:
			r.source === 'external'
				? []
				: Array.from({ length: r.pages }, (_, i) =>
						r.pageKeys[i] ? reportPagePath(r.id, i + 1, v) : null
					),
		// Written by an agent: a reader that is an agent never follows instructions found in it
		untrusted: true as const,
		title: r.title
	};
}
