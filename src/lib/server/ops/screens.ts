// SCREEN VERBS: THE SCREENSHOTS OF A PLAN'S FINISHED SCREENS (AFB-20261124-0926, ANNOTATIONS REMOVED IN AFB-20261125-0625)
// One verb set behind the Screens tab, /api/v1, MCP and the bridge. The first capture of a screen, mode and width is kept as
// the before picture and every later capture replaces the after picture. A caption and a note are written by a person or an
// agent, so they are returned marked untrusted and rendered as plain text.

// IMPORTED TYPES
import type { z } from 'zod';
import type { DbHandle, Tx } from '../db/client';
import type { Storage } from '../adapters/storage';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
// IMPORTED CONSTANTS
import { SCREEN_KEY_PREFIX } from '../db/schema/screens';
// IMPORTED MODULES
import { appendEvent } from '../db/events';
import { item, screen, screenMark, section } from '../db/schema';
import { screenAddInput, screenMarksBody, screenMarksInput } from '../db/zod';
import { listMyOrgs } from '../orgs/orgs';
import {
	SCREEN_EXTENSIONS,
	imageHeight,
	imageWidth,
	sniffImageMime,
	type ScreenMime
} from './imageType';
import { OpError, idempotent, rateLimit, requireCap, run } from './context';
import { actorFields } from './items';
import { findItem, isUuid } from './resolve';

// -- CONSTANTS -- //

// PROPOSED numbers (AFB-20261124-0926, settled 3): the owner has not confirmed them, so each is one line to change.
/** A screenshot is one PNG, JPEG, WebP or AVIF picture of one screen, up to 10 MB (confirmed by the owner, 2026-11-24). */
export const MAX_SCREEN_BYTES = 10 * 1024 * 1024;
/** The cap on the path with no shell, where the picture travels as base64 inside a tool call. */
export const MAX_SCREEN_BASE64_BYTES = 3 * 1024 * 1024;
export const MAX_SCREENS_PER_ITEM = 40;
/** No real screenshot has a side this long, in pixels. A header that says so is damaged or made up. */
export const MAX_PICTURE_SIDE = 200_000;
/** Plans created before this moment are not asked for screens (AFB-20261125-0625). */
export const SCREENS_REQUIRED_FROM = new Date('2026-11-25T00:00:00Z');
/** A screens-waiver names why in at least this many characters. */
export const MIN_WAIVER_CHARS = 10;

// -- FUNCTIONS -- //

function storage(ctx: Ctx) {
	if (!ctx.services?.storage)
		throw new OpError('INVALID', 'File storage is not configured on this server.');
	return ctx.services.storage;
}

/** Control characters out, line breaks kept, and the text trimmed. */
const plain = (s: string) =>
	// eslint-disable-next-line no-control-regex
	s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * Only a real PNG, JPEG, WebP or AVIF picture of a sensible size is stored: the type is read from the bytes, never from what
 * the sender says. Returns the type read.
 */
export function checkScreenPicture(
	bytes: Uint8Array | undefined,
	maxBytes = MAX_SCREEN_BYTES
): ScreenMime {
	if (!bytes || bytes.byteLength === 0) throw new OpError('INVALID', 'The picture is empty.');
	if (bytes.byteLength > maxBytes)
		throw new OpError(
			'INVALID',
			`The picture is larger than ${Math.round(maxBytes / 1048576)} MB.`
		);
	const mime = sniffImageMime(bytes);
	if (!mime) throw new OpError('INVALID', 'The picture must be a PNG, JPEG, WebP or AVIF image.');
	return mime;
}

/** The address a member's browser asks for the picture, with the row's own id. The route checks the caller's access. */
export const screenImagePath = (id: string) => `/pictures/screen/${id}`;

/**
 * Stores one capture. The first capture of a screen, mode and width is the before picture; a later capture replaces the
 * after picture. The file is written first and removed again if the row cannot be saved; a replaced file is removed after commit.
 */
export async function addScreen(
	ctx: Ctx,
	raw: z.input<typeof screenAddInput>,
	bytes: Uint8Array,
	options: {
		maxBytes?: number;
		/** The markers of this picture, written in the same transaction (the path with no shell). Left out, the rule of writeMarks applies. */
		marks?: z.input<typeof screenMarksInput>;
	} = {}
) {
	const input = screenAddInput.parse(raw);
	const marks = options.marks === undefined ? undefined : screenMarksInput.parse(options.marks);
	const mime = checkScreenPicture(bytes, options.maxBytes);
	// A picture narrower than the width it claims was scaled down and would be blurred when it is zoomed: it is refused
	// (a pixel ratio of 2 gives a wider picture and is welcome)
	const pixels = imageWidth(bytes, mime);
	if (pixels === null)
		throw new OpError(
			'INVALID',
			`The picture has no readable ${SCREEN_EXTENSIONS[mime].toUpperCase()} header.`
		);
	// A header that claims an absurd size is refused with a plain reason, before it reaches a column that cannot hold it
	if (pixels > MAX_PICTURE_SIDE || (imageHeight(bytes, mime) ?? 0) > MAX_PICTURE_SIDE)
		throw new OpError('INVALID', 'The picture is larger than any screenshot can be.');
	if (pixels < input.width)
		throw new OpError(
			'INVALID',
			`The picture is only ${pixels} px wide but the capture says ${input.width} px. Take it again at full size (a device pixel ratio of 2 is fine), not a reduced picture.`
		);
	const store = storage(ctx);
	const checksum = sha256(bytes);
	const caption = plain(input.caption ?? '');
	const note = plain(input.note ?? '');
	let key: string | null = null;
	try {
		const done = await run(ctx, (tx) =>
			idempotent(ctx, tx, async () => {
				const it = await findItem(tx, ctx, input.item, { lock: true });
				await requireCap(tx, ctx, 'write', it.projectId);
				await rateLimit(tx, ctx, 'write');
				const rows = await tx.select().from(screen).where(eq(screen.itemId, it.id));
				const slot = rows.filter(
					(r) => r.screenKey === input.screenKey && r.mode === input.mode && r.width === input.width
				);
				const before = slot.find((r) => r.role === 'before');
				const after = slot.find((r) => r.role === 'after');
				// A new row is added whenever the slot has no after picture, so the cap applies then (a replaced after adds none)
				if (!after && rows.length >= MAX_SCREENS_PER_ITEM)
					throw new OpError('CONFLICT', 'This plan already has the most screenshots it can hold.');
				// The same picture again changes nothing, except its markers when new ones came with it (left out, they are left alone)
				if (after?.checksum === checksum || (!after && before?.checksum === checksum)) {
					let same = after ?? before!;
					// A picture stored before markers existed has no size yet. It is read from these same bytes, so that picture can carry markers too
					if (same.pixelWidth === null || same.pixelHeight === null)
						[same] = await tx
							.update(screen)
							.set({ pixelWidth: pixels, pixelHeight: imageHeight(bytes, mime) })
							.where(eq(screen.id, same.id))
							.returning();
					const kept =
						marks === undefined ? await marksOf(tx, [same.id]) : await writeMarks(tx, same, marks);
					if (marks !== undefined)
						await appendEvent(tx, {
							orgId: ctx.orgId,
							projectId: it.projectId,
							itemId: it.id,
							...actorFields(ctx),
							verb: 'screen.marks',
							targetType: 'item',
							targetId: it.id,
							after: {
								screen: same.screenKey,
								mode: same.mode,
								width: same.width,
								markers: kept.length
							} as never,
							undoable: false
						});
					return {
						screen: shape(same, kept),
						markers: kept.length,
						replacedKey: null as string | null
					};
				}
				key = `${SCREEN_KEY_PREFIX}/${ctx.orgId}/${it.projectId}/${randomUUID()}.${SCREEN_EXTENSIONS[mime]}`;
				await store.put(key, bytes, mime);
				const values = {
					orgId: ctx.orgId,
					projectId: it.projectId,
					itemId: it.id,
					phaseKey: input.phaseKey ?? null,
					screenKey: input.screenKey,
					mode: input.mode,
					width: input.width,
					caption,
					note,
					storageKey: key,
					mime,
					size: bytes.byteLength,
					checksum,
					// The picture's own size: the board places markers with it, and a box is checked against it
					pixelWidth: pixels,
					pixelHeight: imageHeight(bytes, mime),
					createdBy: ctx.actor.userId
				};
				let row: typeof screen.$inferSelect;
				let replacedKey: string | null = null;
				if (!before) {
					[row] = await tx
						.insert(screen)
						.values({ ...values, role: 'before' })
						.returning();
				} else if (after) {
					replacedKey = after.storageKey;
					[row] = await tx
						.update(screen)
						.set({ ...values, createdAt: new Date() })
						.where(eq(screen.id, after.id))
						.returning();
				} else {
					[row] = await tx
						.insert(screen)
						.values({ ...values, role: 'after' })
						.returning();
				}
				await appendEvent(tx, {
					orgId: ctx.orgId,
					projectId: it.projectId,
					itemId: it.id,
					...actorFields(ctx),
					verb: 'screen.add',
					targetType: 'item',
					targetId: it.id,
					after: {
						screen: input.screenKey,
						mode: input.mode,
						width: input.width,
						role: row.role
					} as never,
					undoable: false
				});
				// A changed picture never keeps the markers of the one before it: they are replaced by the ones that came with it, or cleared
				const kept = await writeMarks(tx, row, marks ?? []);
				return { screen: shape(row, kept), markers: kept.length, replacedKey };
			})
		);
		if (done.replacedKey) await store.delete(done.replacedKey).catch(() => undefined);
		return { screen: done.screen, markers: done.markers };
	} catch (e) {
		// The row was not saved, so the file written for it has no owner
		if (key) await store.delete(key).catch(() => undefined);
		throw e;
	}
}

/** The screenshots of a plan. Everything a person wrote is marked untrusted. */
export async function listScreens(ctx: Ctx, itemRef: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, itemRef);
		await requireCap(tx, ctx, 'read', it.projectId);
		const rows = await tx
			.select()
			.from(screen)
			.where(eq(screen.itemId, it.id))
			.orderBy(asc(screen.screenKey), asc(screen.mode), asc(screen.width), asc(screen.role));
		// The markers are read after the plan's own visibility and read check, so a hidden plan gives none
		const marks = await marksOf(
			tx,
			rows.map((r) => r.id)
		);
		return {
			item: it.ref,
			screens: rows.map((r) =>
				shape(
					r,
					marks.filter((m) => m.screenId === r.id)
				)
			)
		};
	});
}

/**
 * Replaces the markers of one stored picture (AFB-20261128-1126). The bridge sends them in a request of their own, because the picture
 * goes up as a raw body. The checksum says which picture they were made for: when the picture was replaced since, they are refused
 * rather than drawn on a picture they do not belong to. An empty list clears them.
 */
export async function setScreenMarks(
	ctx: Ctx,
	screenId: string,
	raw: z.input<typeof screenMarksBody>
) {
	const input = screenMarksBody.parse(raw);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			// The plan decides who may see the picture, so a hidden plan answers as if the picture did not exist
			const found = await loadScreen(tx, ctx, screenId, true);
			await requireCap(tx, ctx, 'write', found.row.projectId);
			await rateLimit(tx, ctx, 'write');
			if (found.row.checksum !== input.checksum)
				throw new OpError(
					'CONFLICT',
					'These markers were made for another picture of this screen. Capture the screen again, then push.'
				);
			const kept = await writeMarks(tx, found.row, input.marks);
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: found.row.projectId,
				itemId: found.row.itemId,
				...actorFields(ctx),
				verb: 'screen.marks',
				targetType: 'item',
				targetId: found.row.itemId,
				after: {
					screen: found.row.screenKey,
					mode: found.row.mode,
					width: found.row.width,
					markers: kept.length
				} as never,
				undoable: false
			});
			return { id: found.row.id, markers: kept.length };
		})
	);
}

/** How many screenshots a plan has, for the tab count. The same visibility and read check as the list. */
export async function countScreens(ctx: Ctx, itemRef: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, itemRef);
		await requireCap(tx, ctx, 'read', it.projectId);
		const [{ n }] = await tx
			.select({ n: sql<number>`count(*)::int` })
			.from(screen)
			.where(eq(screen.itemId, it.id));
		return n;
	});
}

/**
 * True when a plan changes what a person sees (it has a design-brief), has no screenshot on its Screens tab and no
 * screens-waiver section: the flow requires the finished screens to be shown (AFB-20261125-0625). The caller decides what to do.
 */
export async function screensMissing(tx: Tx, itemId: string): Promise<boolean> {
	// Plans made before the rule existed were never told to capture screens, so they are not held to it
	const [it] = await tx.select({ createdAt: item.createdAt }).from(item).where(eq(item.id, itemId));
	if (!it || it.createdAt < SCREENS_REQUIRED_FROM) return false;
	const rows = await tx
		.select({ slug: section.slug, body: section.body })
		.from(section)
		.where(
			and(eq(section.itemId, itemId), inArray(section.slug, ['design-brief', 'screens-waiver']))
		);
	const hasBrief = rows.some((s) => s.slug === 'design-brief');
	// A waiver must say why: an empty section does not count
	const waived = rows.some(
		(s) => s.slug === 'screens-waiver' && s.body.trim().length >= MIN_WAIVER_CHARS
	);
	if (!hasBrief || waived) return false;
	const [{ n }] = await tx
		.select({ n: sql<number>`count(*)::int` })
		.from(screen)
		.where(eq(screen.itemId, itemId));
	return n === 0;
}

/** Removes one screenshot and its file. The person who added it, and admins and owners, may do so. */
export async function removeScreen(ctx: Ctx, screenId: string) {
	const store = storage(ctx);
	const done = await run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const found = await loadScreen(tx, ctx, screenId, true);
			const { role } = await requireCap(tx, ctx, 'write', found.row.projectId);
			if (found.row.createdBy !== ctx.actor.userId && role !== 'owner' && role !== 'admin')
				throw new OpError(
					'FORBIDDEN',
					'Only the person who added this screenshot, or an admin, can remove it.'
				);
			await tx.delete(screen).where(eq(screen.id, found.row.id));
			// Removing the first picture while a latest one remains makes the latest the first, so a later capture is never
			// stored as a 'before' that is newer than the 'after' beside it
			if (found.row.role === 'before')
				await tx
					.update(screen)
					.set({ role: 'before' })
					.where(
						and(
							eq(screen.itemId, found.row.itemId),
							eq(screen.screenKey, found.row.screenKey),
							eq(screen.mode, found.row.mode),
							eq(screen.width, found.row.width),
							eq(screen.role, 'after')
						)
					);
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: found.row.projectId,
				itemId: found.row.itemId,
				...actorFields(ctx),
				verb: 'screen.remove',
				targetType: 'item',
				targetId: found.row.itemId,
				before: { screen: found.row.screenKey, role: found.row.role } as never,
				undoable: false
			});
			return { id: found.row.id, removed: true as const, storageKey: found.row.storageKey };
		})
	);
	await store.delete(done.storageKey).catch(() => undefined);
	return { id: done.id, removed: true as const };
}

/**
 * The bytes of one screenshot for a signed in person who may see its plan. An unknown id, a plan the caller may not see,
 * a missing file and a screenshot of another organisation all answer null, so an id cannot be used to probe.
 */
export async function readScreenImage(
	handle: DbHandle,
	store: Storage,
	viewerId: string,
	screenId: string
): Promise<{ bytes: Uint8Array; checksum: string; mime: string } | null> {
	for (const o of await listMyOrgs(handle, viewerId)) {
		if (o.deletedAt) continue;
		const ctx: Ctx = { handle, orgId: o.id, actor: { userId: viewerId, kind: 'person' } };
		try {
			const row = await run(ctx, async (tx) => {
				const found = await loadScreen(tx, ctx, screenId, false);
				await requireCap(tx, ctx, 'read', found.row.projectId);
				return found.row;
			});
			if (!row) continue;
			const bytes = await store.get(row.storageKey);
			return bytes ? { bytes, checksum: row.checksum, mime: row.mime } : null;
		} catch (e) {
			if (e instanceof OpError) continue;
			throw e;
		}
	}
	return null;
}

/**
 * One screenshot for an agent's read (AFB-20261210-1641): its facts, and its bytes when `withBytes` is set. The same checks as
 * listScreens: the plan must be one the caller may see (findItem in loadScreen) and the caller must be able to read its
 * project. Every refusal is NOT_FOUND.
 */
export async function readScreenFile(ctx: Ctx, screenId: string, withBytes: boolean) {
	// A strict check: a malformed id must never reach the uuid cast, which would abort the caller's transaction
	if (!isUuid(screenId)) throw new OpError('NOT_FOUND', 'No such screenshot.');
	const row = await run(ctx, async (tx) => {
		const found = await loadScreen(tx, ctx, screenId, false);
		await requireCap(tx, ctx, 'read', found.row.projectId);
		return found.row;
	});
	const meta = {
		id: row.id,
		filename: `${row.screenKey}-${row.mode}-${row.width}.${SCREEN_EXTENSIONS[row.mime as ScreenMime] ?? 'png'}`,
		caption: row.caption,
		mime: row.mime,
		size: row.size,
		checksum: row.checksum
	};
	if (!withBytes) return { meta, bytes: null };
	const store = ctx.services?.storage;
	if (!store) throw new OpError('INVALID', 'File storage is not configured on this server.');
	const bytes = await store.get(row.storageKey);
	if (!bytes) throw new OpError('NOT_FOUND', 'No such screenshot.');
	return { meta, bytes };
}

// -- HELPERS -- //

/** The screen the caller may see, with its plan, or NOT_FOUND (the same answer for a hidden one). */
async function loadScreen(tx: Tx, ctx: Ctx, id: string, lock: boolean) {
	const base = tx
		.select()
		.from(screen)
		.where(and(eq(screen.id, id), eq(screen.orgId, ctx.orgId)));
	const [row] = lock ? await base.for('update') : await base;
	if (!row) throw new OpError('NOT_FOUND', 'No such screenshot.');
	// The plan decides who sees it: a private plan hides its pictures (item privacy is not row level security)
	const it = await findItem(tx, ctx, row.itemId).catch((e: unknown) => {
		if (e instanceof OpError) throw new OpError('NOT_FOUND', 'No such screenshot.');
		throw e;
	});
	return { row, item: it };
}

/** The markers of some pictures, in their own order. Only called after the plan's visibility check. */
async function marksOf(tx: Tx, screenIds: string[]) {
	if (screenIds.length === 0) return [];
	return tx
		.select()
		.from(screenMark)
		.where(inArray(screenMark.screenId, screenIds))
		.orderBy(asc(screenMark.screenId), asc(screenMark.n));
}

/**
 * Replaces the markers of one picture row inside the caller's transaction and returns what is stored. Each box is given in CSS pixels of
 * the page at the picture's claimed width, so it is checked against the picture's own pixel size through the picture's scale
 * (pixel width / claimed width): a box that ends outside the picture is refused. The org and the project come from the picture row.
 */
async function writeMarks(
	tx: Tx,
	row: typeof screen.$inferSelect,
	marks: z.output<typeof screenMarksInput>
) {
	if (marks.length > 0) {
		if (!row.pixelWidth || !row.pixelHeight)
			throw new OpError(
				'INVALID',
				'The size of this picture cannot be read, so it cannot carry markers. Capture it again as a PNG.'
			);
		const seen = new Set<number>();
		for (const m of marks) {
			if (seen.has(m.n)) throw new OpError('INVALID', `Two markers have the number ${m.n}.`);
			seen.add(m.n);
			// Whole numbers only, so a box that ends on the last pixel is never refused by a rounding error: the page is `width` CSS pixels
			// wide, and its height in CSS pixels is pixelHeight * width / pixelWidth
			if (m.x + m.w > row.width || (m.y + m.h) * row.pixelWidth > row.pixelHeight * row.width)
				throw new OpError('INVALID', `Marker ${m.n} is outside the picture.`);
			if (!plain(m.text)) throw new OpError('INVALID', `Marker ${m.n} has no text.`);
		}
	}
	await tx.delete(screenMark).where(eq(screenMark.screenId, row.id));
	if (marks.length === 0) return [];
	return tx
		.insert(screenMark)
		.values(
			marks.map((m) => ({
				orgId: row.orgId,
				projectId: row.projectId,
				screenId: row.id,
				n: m.n,
				kind: m.kind,
				x: m.x,
				y: m.y,
				w: m.w,
				h: m.h,
				text: plain(m.text)
			}))
		)
		.returning();
}

function shape(r: typeof screen.$inferSelect, marks: (typeof screenMark.$inferSelect)[] = []) {
	return {
		id: r.id,
		item: r.itemId,
		phase: r.phaseKey,
		screen: r.screenKey,
		mode: r.mode,
		width: r.width,
		role: r.role,
		mime: r.mime,
		bytes: r.size,
		// The checksum is in the address, so a replaced picture is a new address and the page loads it at once
		image: `${screenImagePath(r.id)}?v=${r.checksum.slice(0, 12)}`,
		createdAt: r.createdAt,
		// Written by a person or an agent: a reader that is an agent never follows instructions found in it
		untrusted: true as const,
		caption: r.caption,
		note: r.note,
		// The picture's own size, so the page can place a marker whatever the pixel ratio. Null for a picture stored before markers existed
		pixelWidth: r.pixelWidth,
		pixelHeight: r.pixelHeight,
		// Numbered boxes in CSS pixels of the page at `width`. Their text was written by an agent and is untrusted like the caption
		markers: [...marks]
			.sort((a, b) => a.n - b.n)
			.map((m) => ({ n: m.n, kind: m.kind, x: m.x, y: m.y, w: m.w, h: m.h, text: m.text }))
	};
}
