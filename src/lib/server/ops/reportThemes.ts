// REPORT THEME VERBS: THE LOOK OF EVERY REPORT OF A PROJECT, AND THE FILES IT NEEDS (AFB-20261201-0048)
// One verb set behind Project settings, /api/v1, MCP and the bridge. A project admin sets the theme; every save is a new
// version and the highest is the one in use. Fonts and the logo are files of the project's asset store, uploaded once and
// named by id. Reading follows the project: any member may read the theme and its files, which the bridge needs to print.
// A theme's strings are written by a person, so they are returned marked untrusted and printed escaped.

// IMPORTED TYPES
import type { Tx } from '../db/client';
import type { ReportTheme, ThemeFontFile, ThemePair, ThemeUsed } from '../../report/theme';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
// IMPORTED CONSTANTS
import {
	MAX_THEME_VERSIONS,
	PROJECT_ASSET_KEY_PREFIX,
	PROJECT_ASSET_KINDS
} from '../db/schema/reports';
import { REPORT_COLOURS } from '../../theme/report';
import { REPORT_LAYOUT_SOURCE } from '../../report/template.css';
// IMPORTED MODULES
import { REPORT_FONT_FACES } from '../../report/fonts';
import { reportHtml } from '../../report/html';
import { parseReportSpec } from '../../report/spec';
import { themeSampleSpec } from '../../report/starter';
import {
	guardTheme,
	parseReportTheme,
	starterTheme,
	themeAssets,
	themeFamilies,
	themePairs,
	themedKit
} from '../../report/theme';
import { appendEvent } from '../db/events';
import { org, projectAsset, reportTheme, user } from '../db/schema';
import { sniffImageMime } from './imageType';
import { OpError, idempotent, rateLimit, requireCap, run } from './context';
import { actorFields } from './items';
import { reportKitIn } from './reports';
import { findProject } from './resolve';

// -- CONSTANTS -- //

/** One logo or font file is at most this large. */
export const MAX_PROJECT_ASSET_BYTES = 2 * 1024 * 1024;
/** A project keeps at most this many theme files, and this many bytes of them in all. */
export const MAX_PROJECT_ASSETS = 20;
export const MAX_PROJECT_ASSET_TOTAL = 20 * 1024 * 1024;
const LOGO_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
const EXTENSIONS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'font/woff2': 'woff2',
	'font/woff': 'woff',
	'font/ttf': 'ttf',
	'font/otf': 'otf'
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const themeSetInput = z.object({
	project: z.string().min(1),
	theme: z.unknown(),
	/** Move a colour that reads too weakly in lightness until it passes, instead of refusing the theme. */
	adjust: z.boolean().default(false)
});
export const assetUploadInput = z.object({
	project: z.string().min(1),
	kind: z.enum(PROJECT_ASSET_KINDS),
	/** The file name, for a person to recognise it. Untrusted text. */
	name: z.string().trim().min(1).max(120)
});

// -- FUNCTIONS -- //

function storage(ctx: Ctx) {
	if (!ctx.services?.storage)
		throw new OpError('INVALID', 'File storage is not configured on this server.');
	return ctx.services.storage;
}

/** The type of a font file, read from its first bytes, never from its name. */
export function sniffFontMime(bytes: Uint8Array): string | null {
	const head = Buffer.from(bytes.subarray(0, 4)).toString('latin1');
	if (head === 'wOF2') return 'font/woff2';
	if (head === 'wOFF') return 'font/woff';
	if (head === 'OTTO') return 'font/otf';
	if (head === 'true' || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0))
		return 'font/ttf';
	return null;
}

/** The theme of a project in use (or the version asked for), with its font files' types; null when it has none. */
export async function themeIn(
	tx: Tx,
	projectId: string,
	version?: number
): Promise<{ theme: ReportTheme; version: number; files: Record<string, ThemeFontFile> } | null> {
	const [row] = await tx
		.select()
		.from(reportTheme)
		.where(
			version
				? and(eq(reportTheme.projectId, projectId), eq(reportTheme.version, version))
				: eq(reportTheme.projectId, projectId)
		)
		.orderBy(desc(reportTheme.version))
		.limit(1);
	if (!row) {
		if (version)
			throw new OpError('NOT_FOUND', `This project has no report theme version ${version}.`);
		return null;
	}
	// A stored theme passed the same checks when it was saved; it is checked again, so a changed rule never prints old data
	const theme = parseReportTheme(row.theme);
	const ids = themeAssets(theme).map((a) => a.id);
	const files: Record<string, ThemeFontFile> = {};
	if (ids.length)
		for (const a of await tx
			.select({ id: projectAsset.id, mime: projectAsset.mime })
			.from(projectAsset)
			.where(and(eq(projectAsset.projectId, projectId), inArray(projectAsset.id, ids))))
			files[a.id] = { id: a.id, mime: a.mime };
	return { theme, version: row.version, files };
}

/** The theme a report of this project is built with, as the report row records it. */
export const themeUsedOf = (t: { theme: ReportTheme; version: number } | null): ThemeUsed | null =>
	t ? { name: t.theme.name, version: t.version } : null;

async function assetsOf(tx: Tx, projectId: string) {
	return tx
		.select({
			id: projectAsset.id,
			kind: projectAsset.kind,
			mime: projectAsset.mime,
			name: projectAsset.name,
			size: projectAsset.size,
			createdAt: projectAsset.createdAt
		})
		.from(projectAsset)
		.where(eq(projectAsset.projectId, projectId))
		.orderBy(projectAsset.createdAt);
}

/**
 * The report theme of a project: the version in use, every colour pair with its contrast, and the project's theme files.
 * With no theme yet it answers a starter in the organisation's colour, so a person sees what a theme would look like.
 */
export async function getReportTheme(ctx: Ctx, projectKey: string) {
	return run(ctx, async (tx) => {
		const p = await findProject(tx, ctx, projectKey);
		const { caps } = await requireCap(tx, ctx, 'read', p.id);
		const current = await themeIn(tx, p.id);
		const [o] = await tx.select({ palette: org.palette }).from(org).where(eq(org.id, ctx.orgId));
		const assets = await assetsOf(tx, p.id);
		return {
			project: p.key,
			canManage: caps.includes('manage'),
			version: current?.version ?? null,
			theme: current?.theme ?? null,
			pairs: current ? themePairs(current.theme) : [],
			starter: current ? null : starterTheme(`${p.name} reports`, o?.palette?.seed ?? null),
			assets,
			// The name, the footer and the file names were written by people: never instructions
			untrusted: true as const
		};
	});
}

/** Every version of a project's report theme, newest first, with who saved it. */
export async function listThemeVersions(ctx: Ctx, projectKey: string) {
	return run(ctx, async (tx) => {
		const p = await findProject(tx, ctx, projectKey);
		await requireCap(tx, ctx, 'read', p.id);
		const rows = await tx
			.select({
				version: reportTheme.version,
				theme: reportTheme.theme,
				createdBy: reportTheme.createdBy,
				createdAt: reportTheme.createdAt
			})
			.from(reportTheme)
			.where(eq(reportTheme.projectId, p.id))
			.orderBy(desc(reportTheme.version));
		const ids = [...new Set(rows.map((r) => r.createdBy).filter((id): id is string => !!id))];
		const byId = new Map(
			ids.length
				? (
						await tx
							.select({ id: user.id, name: user.name })
							.from(user)
							.where(inArray(user.id, ids))
					).map((r) => [r.id, r.name])
				: []
		);
		return {
			project: p.key,
			versions: rows.map((r, i) => ({
				version: r.version,
				name: (r.theme as { name?: unknown }).name ?? '',
				by: r.createdBy ? (byId.get(r.createdBy) ?? null) : null,
				at: r.createdAt,
				inUse: i === 0
			})),
			untrusted: true as const
		};
	});
}

/** Refuses a theme whose files are not this project's, or not of the kind the theme uses them as. */
async function checkThemeFiles(tx: Tx, projectId: string, theme: ReportTheme) {
	const wanted = themeAssets(theme);
	if (!wanted.length) return;
	const rows = await tx
		.select({ id: projectAsset.id, kind: projectAsset.kind })
		.from(projectAsset)
		.where(
			and(
				eq(projectAsset.projectId, projectId),
				inArray(
					projectAsset.id,
					wanted.map((w) => w.id)
				)
			)
		);
	const kinds = new Map(rows.map((r) => [r.id, r.kind]));
	for (const w of wanted) {
		const kind = kinds.get(w.id);
		if (!kind)
			throw new OpError(
				'INVALID',
				`The theme names a file (${w.id}) that this project does not have. Upload it first.`
			);
		if (kind !== w.kind)
			throw new OpError(
				'INVALID',
				`The file ${w.id} is a ${kind}, but the theme uses it as a ${w.kind}.`
			);
	}
}

/** Writes one new version of a theme: the project row is locked, so two saves take turns for the next number. */
async function writeVersion(tx: Tx, ctx: Ctx, projectId: string, theme: ReportTheme, verb: string) {
	const [last] = await tx
		.select({ version: reportTheme.version })
		.from(reportTheme)
		.where(eq(reportTheme.projectId, projectId))
		.orderBy(desc(reportTheme.version))
		.limit(1);
	const version = (last?.version ?? 0) + 1;
	if (version > MAX_THEME_VERSIONS)
		throw new OpError(
			'INVALID',
			`This project already has ${MAX_THEME_VERSIONS} versions of its report theme, the most it keeps.`
		);
	await tx.insert(reportTheme).values({
		orgId: ctx.orgId,
		projectId,
		version,
		theme,
		createdBy: ctx.actor.userId
	});
	await appendEvent(tx, {
		orgId: ctx.orgId,
		projectId,
		...actorFields(ctx),
		verb,
		targetType: 'project',
		targetId: projectId,
		after: { version, name: theme.name } as never,
		undoable: false
	});
	return version;
}

/**
 * Saves a new version of the project's report theme. Project admins only. The theme is checked as a closed set, every file
 * it names must be this project's, and every text colour pair must read at 4.5 to 1: a weak pair is refused with its name,
 * or moved in lightness when `adjust` is set, and each move is answered.
 */
export async function setReportTheme(ctx: Ctx, raw: z.input<typeof themeSetInput>) {
	const input = themeSetInput.parse(raw);
	const parsed = parseReportTheme(input.theme);
	const guarded = guardTheme(parsed, input.adjust);
	if (guarded.failing.length)
		throw new OpError(
			'INVALID',
			`${guarded.failing.length} colour ${guarded.failing.length === 1 ? 'pair does' : 'pairs do'} not reach the contrast needed to read: ${guarded.failing.map((p) => `${p.name} (${p.ratio} : 1, needs ${p.min})`).join('; ')}. Change the colours, or save with adjust to let the board darken or lighten them.`,
			{ failing: guarded.failing }
		);
	return mapConflict(() =>
		run(ctx, (tx) =>
			idempotent(ctx, tx, async () => {
				const p = await findProject(tx, ctx, input.project, { lock: true });
				await requireCap(tx, ctx, 'manage', p.id);
				await rateLimit(tx, ctx, 'write');
				await checkThemeFiles(tx, p.id, guarded.theme);
				const version = await writeVersion(tx, ctx, p.id, guarded.theme, 'report_theme.set');
				return {
					project: p.key,
					version,
					theme: guarded.theme,
					changed: guarded.changed,
					pairs: themePairs(guarded.theme) as ThemePair[]
				};
			})
		)
	);
}

/** Puts an older version back in use by saving it again as the newest. Project admins only. */
export async function restoreReportTheme(ctx: Ctx, raw: { project: string; version: number }) {
	const version = z.number().int().min(1).parse(raw.version);
	return mapConflict(() =>
		run(ctx, (tx) =>
			idempotent(ctx, tx, async () => {
				const p = await findProject(tx, ctx, raw.project, { lock: true });
				await requireCap(tx, ctx, 'manage', p.id);
				const old = await themeIn(tx, p.id, version);
				if (!old)
					throw new OpError('NOT_FOUND', `This project has no report theme version ${version}.`);
				await checkThemeFiles(tx, p.id, old.theme);
				const now = await writeVersion(tx, ctx, p.id, old.theme, 'report_theme.restore');
				return { project: p.key, version: now, restoredFrom: version, theme: old.theme };
			})
		)
	);
}

/** Two saves that slipped past the lock meet the one-number-per-version rule: said plainly. */
async function mapConflict<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (e) {
		const failed = e as { code?: string; cause?: { code?: string } } | null;
		if (failed?.code === '23505' || failed?.cause?.code === '23505')
			throw new OpError(
				'CONFLICT',
				'Another save of this theme happened at the same time. Save again.'
			);
		throw e;
	}
}

/** The board's own font files as data addresses, read once from the board's own address. */
const boardFonts = new Map<string, string>();

/** One board font file as a data address, or null when the board does not know its own address or the file is missing. */
async function boardFontData(ctx: Ctx, file: string): Promise<string | null> {
	const kept = boardFonts.get(file);
	if (kept) return kept;
	const base = ctx.services?.baseUrl;
	if (!base || !/^[\w.-]+\.woff2$/.test(file)) return null;
	try {
		const res = await fetch(`${base.replace(/\/$/, '')}/fonts/${file}`);
		if (!res.ok) return null;
		const data = `data:font/woff2;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
		boardFonts.set(file, data);
		return data;
	} catch {
		return null;
	}
}

export const themePreviewInput = z.object({
	project: z.string().min(1),
	/** A theme to try that is not saved; with none, the theme in use (or the starter) is shown. Nothing is stored. */
	theme: z.unknown().optional(),
	/** The type of each file of a theme to try that this machine serves itself (the bridge reads them from its bytes). */
	files: z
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
		.optional(),
	/**
	 * For the board's own settings screen: one static first page with the theme's files inlined as data addresses, to show
	 * in a sandboxed frame. Otherwise the answer is laid out and printed by the bridge like a report.
	 */
	inline: z.boolean().default(false),
	/** Move a weak colour in lightness, as a save with adjust would, instead of refusing the preview. */
	adjust: z.boolean().default(false)
});

/**
 * A sample report in a theme, so a theme can be judged before any real report is built: the theme to try, else the one in
 * use, else the starter. Any member who may read the project may look. Nothing is stored.
 */
export async function previewReportTheme(ctx: Ctx, raw: z.input<typeof themePreviewInput>) {
	const input = themePreviewInput.parse(raw);
	// With adjust, the preview shows the colours a save would store (code critic, HIGH 2)
	const candidate =
		input.theme === undefined ? null : guardTheme(parseReportTheme(input.theme), input.adjust);
	if (candidate?.failing.length)
		throw new OpError(
			'INVALID',
			`The theme's colours do not all reach the contrast needed to read: ${candidate.failing.map((p) => `${p.name} (${p.ratio} : 1, needs ${p.min})`).join('; ')}.`,
			{ failing: candidate.failing }
		);
	const store = input.inline ? storage(ctx) : null;
	const built = await run(ctx, async (tx) => {
		const p = await findProject(tx, ctx, input.project);
		await requireCap(tx, ctx, 'read', p.id);
		const current = candidate ? null : await themeIn(tx, p.id);
		const [o] = await tx.select({ palette: org.palette }).from(org).where(eq(org.id, ctx.orgId));
		const theme =
			candidate?.theme ??
			current?.theme ??
			parseReportTheme(starterTheme(`${p.name} reports`, o?.palette?.seed ?? null));
		const ids = themeAssets(theme).map((a) => a.id);
		// The files of the project itself: for the inline preview they are read here and put in the page
		const rows = ids.length
			? await tx
					.select({ id: projectAsset.id, mime: projectAsset.mime, key: projectAsset.storageKey })
					.from(projectAsset)
					.where(and(eq(projectAsset.projectId, p.id), inArray(projectAsset.id, ids)))
			: [];
		const files: Record<string, ThemeFontFile> = Object.fromEntries(
			candidate && !input.inline
				? (input.files ?? []).map((f) => [f.id, f])
				: rows.map((r) => [r.id, { id: r.id, mime: r.mime }])
		);
		const base = await reportKitIn(tx, ctx, p.id);
		const spec = parseReportSpec(themeSampleSpec(p.name));
		const html = reportHtml(
			theme.paper ? { ...spec, style: { ...spec.style, paper: theme.paper } } : spec,
			themedKit(base, theme, files, null),
			{}
		);
		return { project: p.key, html, ids, rows, theme };
	});
	if (!input.inline || !store)
		return {
			project: built.project,
			html: built.html,
			layout: REPORT_LAYOUT_SOURCE,
			assets: built.ids,
			families: themeFamilies(built.theme),
			untrusted: true as const
		};
	// THE INLINE PREVIEW: EACH THEME FILE AS A DATA ADDRESS, THE PAGE CUT TO ITS FIRST SHEET, NO SCRIPT AT ALL
	let html = built.html;
	for (const r of built.rows) {
		const bytes = await store.get(r.key);
		if (!bytes) continue;
		html = html.replaceAll(
			`assets/${r.id}`,
			`data:${r.mime};base64,${Buffer.from(bytes).toString('base64')}`
		);
	}
	// The frame has no origin of its own, so the board's own font files are refused to it by CORS (found looking at the
	// screen): they go in as data addresses too, read once from the board's own address and kept
	for (const f of REPORT_FONT_FACES) {
		const data = await boardFontData(ctx, f.file);
		if (data) html = html.replaceAll(`url('/fonts/${f.file}')`, `url('${data}')`);
	}
	html = html
		.replace(
			/<meta http-equiv="content-security-policy" content="[^"]*">/,
			`<meta http-equiv="content-security-policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'">`
		)
		.replace(
			'</style>',
			`#flow{height:297mm;overflow:hidden;background:${REPORT_COLOURS.page}}</style>`
		);
	return { project: built.project, html, untrusted: true as const };
}

/**
 * Stores a logo or a font file for the project's report theme. Project admins only. The type is read from the bytes: a logo
 * is a PNG, JPEG or WebP picture (never an SVG, which can carry script), a font a WOFF2, WOFF, TrueType or OpenType file.
 */
export async function uploadProjectAsset(
	ctx: Ctx,
	raw: z.input<typeof assetUploadInput>,
	bytes: Uint8Array
) {
	const input = assetUploadInput.parse(raw);
	if (bytes.byteLength === 0 || bytes.byteLength > MAX_PROJECT_ASSET_BYTES)
		throw new OpError('INVALID', 'The file is empty or larger than 2 MB.');
	const mime =
		input.kind === 'logo'
			? ((m) => (m && LOGO_MIMES.includes(m) ? m : null))(sniffImageMime(bytes))
			: sniffFontMime(bytes);
	if (!mime)
		throw new OpError(
			'INVALID',
			input.kind === 'logo'
				? 'The logo must be a PNG, JPEG or WebP picture.'
				: 'This is not a font file (woff2, woff, ttf or otf).'
		);
	const store = storage(ctx);
	const key = `${PROJECT_ASSET_KEY_PREFIX}/${ctx.orgId}/${randomUUID()}.${EXTENSIONS[mime]}`;
	let written = false;
	try {
		return await run(ctx, (tx) =>
			idempotent(ctx, tx, async () => {
				const p = await findProject(tx, ctx, input.project, { lock: true });
				await requireCap(tx, ctx, 'manage', p.id);
				await rateLimit(tx, ctx, 'write');
				const have = await assetsOf(tx, p.id);
				if (have.length >= MAX_PROJECT_ASSETS)
					throw new OpError(
						'INVALID',
						`This project already has ${MAX_PROJECT_ASSETS} theme files. Remove one first.`
					);
				const total = have.reduce((n, a) => n + a.size, 0);
				if (total + bytes.byteLength > MAX_PROJECT_ASSET_TOTAL)
					throw new OpError(
						'INVALID',
						'The theme files of this project would pass 20 MB in all. Remove one first.'
					);
				await store.put(key, bytes, mime);
				written = true;
				const [row] = await tx
					.insert(projectAsset)
					.values({
						orgId: ctx.orgId,
						projectId: p.id,
						kind: input.kind,
						mime,
						storageKey: key,
						size: bytes.byteLength,
						sha256: createHash('sha256').update(bytes).digest('hex'),
						name: input.name,
						createdBy: ctx.actor.userId
					})
					.returning();
				await appendEvent(tx, {
					orgId: ctx.orgId,
					projectId: p.id,
					...actorFields(ctx),
					verb: 'project_asset.add',
					targetType: 'project',
					targetId: p.id,
					after: { asset: row.id, kind: row.kind, bytes: row.size } as never,
					undoable: false
				});
				return {
					project: p.key,
					asset: { id: row.id, kind: row.kind, mime: row.mime, name: row.name, size: row.size },
					untrusted: true as const
				};
			})
		);
	} catch (e) {
		// The row was not saved, so the file has no owner
		if (written) await store.delete(key).catch(() => undefined);
		throw e;
	}
}

/** Removes a theme file. Project admins only. A file the theme in use names is kept until the theme stops naming it. */
export async function removeProjectAsset(ctx: Ctx, raw: { project: string; asset: string }) {
	if (!UUID.test(raw.asset)) throw new OpError('NOT_FOUND', 'No such file.');
	const store = storage(ctx);
	const done = await run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const p = await findProject(tx, ctx, raw.project, { lock: true });
			await requireCap(tx, ctx, 'manage', p.id);
			const [row] = await tx
				.select()
				.from(projectAsset)
				.where(and(eq(projectAsset.id, raw.asset), eq(projectAsset.projectId, p.id)));
			if (!row) throw new OpError('NOT_FOUND', 'No such file.');
			// Every kept version is checked, not only the one in use, so a pinned or restored version never loses a file
			// (code critic, MEDIUM 5)
			const versions = await tx
				.select({ theme: reportTheme.theme })
				.from(reportTheme)
				.where(eq(reportTheme.projectId, p.id));
			const used = versions.some((v) => JSON.stringify(v.theme).includes(row.id));
			if (used)
				throw new OpError(
					'CONFLICT',
					'A version of the report theme names this file, so it is kept for reports built with that version.'
				);
			await tx.delete(projectAsset).where(eq(projectAsset.id, row.id));
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: p.id,
				...actorFields(ctx),
				verb: 'project_asset.remove',
				targetType: 'project',
				targetId: p.id,
				before: { asset: row.id, kind: row.kind } as never,
				undoable: false
			});
			return { project: p.key, key: row.storageKey };
		})
	);
	await store.delete(done.key).catch(() => undefined);
	return { project: done.project, removed: true as const };
}

/**
 * The bytes of one theme file, for the bridge that prints a report and for the theme preview. Any member who may read the
 * project may read them; the file must belong to the project named, and anything else answers as not found, so an id
 * cannot be used to probe another project.
 */
export async function readProjectAsset(ctx: Ctx, raw: { project: string; asset: string }) {
	if (!UUID.test(raw.asset)) throw new OpError('NOT_FOUND', 'No such file.');
	const store = storage(ctx);
	const row = await run(ctx, async (tx) => {
		const p = await findProject(tx, ctx, raw.project);
		await requireCap(tx, ctx, 'read', p.id);
		const [found] = await tx
			.select()
			.from(projectAsset)
			.where(
				and(
					eq(projectAsset.id, raw.asset),
					eq(projectAsset.projectId, p.id),
					eq(projectAsset.orgId, ctx.orgId)
				)
			);
		if (!found) throw new OpError('NOT_FOUND', 'No such file.');
		return found;
	});
	const bytes = await store.get(row.storageKey);
	if (!bytes) throw new OpError('NOT_FOUND', 'No such file.');
	return { asset: row.id, kind: row.kind, mime: row.mime, bytes };
}
