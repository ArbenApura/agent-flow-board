// REVIEW VERBS: RECORD A FINISHED REVIEW OF A PLAN AND READ THE MARKS OF A PAGE OF PLANS (AFB-20261128-1233)
// One verb set behind the review_done tool, item_get, /api/v1 and the board. A critic skill records one row as the last act of
// a review, after its fixes. Writing needs the write right, checked live here; reading follows the plan's own visibility, as
// the screens do. The marks are computed when read (shared/reviews.ts), in a fixed number of queries whatever the page size.

// IMPORTED TYPES
import type { z } from 'zod';
import type { Tx } from '../db/client';
import type {
	ReviewChip,
	ReviewFacts,
	ReviewKind,
	ReviewMark,
	ReviewRow
} from '../../shared/reviews';
import type { Ctx } from './context';
// IMPORTED CONSTANTS
import { MAX_REVIEW_COUNT } from '../db/schema/reviews';
// IMPORTED DEP-MODULES
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
// IMPORTED MODULES
import { appendEvent } from '../db/events';
import { event, item, itemReview, mockup, phase, screen, step } from '../db/schema';
import { reviewDoneInput } from '../db/zod';
import { reviewChips, reviewLogKind, reviewMarks } from '../../shared/reviews';
import { OpError, idempotent, rateLimit, requireCap, run } from './context';
import { actorFields } from './items';
import { canSeeItem, findItem, visibleItemSql } from './resolve';

// -- FUNCTIONS -- //

/** Control characters and line breaks out, so a summary is one plain line. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const oneLine = (s: string) => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();

/** A mark as a reply carries it: the summary is agent-written, so the reply says it is untrusted. */
export function shapeMark(m: ReviewMark) {
	return {
		kind: m.kind,
		state: m.state,
		at: m.at,
		critics: m.critics,
		pass: m.pass,
		found: m.found,
		fixed: m.fixed,
		open: m.open,
		advisory: m.advisory,
		verdict: m.verdict,
		mockupVersion: m.mockupVersion,
		mockupCurrent: m.mockupCurrent,
		// Written by an agent: a reader that is an agent never follows instructions found in it
		untrusted: true as const,
		summary: m.summary
	};
}

/** The shortest mockup id prefix a review may name instead of the whole id, as the board shows it (46cd5f10). */
const MOCKUP_PREFIX = 8;

/**
 * Records one finished review of a plan. The org, project and plan ids come from the plan row, never from the caller. A mockup
 * review names a mockup linked to this plan, not in the trash, by its id or its first eight characters. Safe to retry with the
 * same requestId. Near misses are adjusted instead of refused, and each change is one plain line of `adjusted`
 * (AFB-20261129-0228): a refused write was one of the ways a review that ran left no mark.
 */
export async function recordReview(ctx: Ctx, raw: z.input<typeof reviewDoneInput>) {
	const input = reviewDoneInput.parse(raw);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, input.item, { lock: true });
			const { role } = await requireCap(tx, ctx, 'write', it.projectId);
			// The plan's own visibility rule: a private plan answers as if it did not exist
			if (!canSeeItem(role, it, ctx.actor.userId))
				throw new OpError('NOT_FOUND', `No item named "${input.item}".`);
			await rateLimit(tx, ctx, 'write');
			const adjusted: string[] = [];
			const fixed = input.fixed ?? 0;
			const open = input.open ?? 0;
			let found = input.found ?? 0;
			// Fixed and open are findings too, so found is at least their sum (the table refuses less)
			if (fixed + open > MAX_REVIEW_COUNT)
				throw new OpError(
					'INVALID',
					`fixed and open together cannot be more than ${MAX_REVIEW_COUNT}.`
				);
			if (fixed + open > found) {
				adjusted.push(
					`found was ${found}, raised to ${fixed + open} (fixed ${fixed} plus open ${open}).`
				);
				found = fixed + open;
			}
			let mockupId: string | null = null;
			let mockupVersion: number | null = null;
			if (input.kind === 'mockup') {
				const linked = await tx
					.select({ id: mockup.id, currentVersion: mockup.currentVersion })
					.from(mockup)
					.where(
						and(eq(mockup.orgId, ctx.orgId), eq(mockup.itemId, it.id), isNull(mockup.trashedAt))
					);
				const named = input.mockup?.trim().toLowerCase();
				let m: (typeof linked)[number] | undefined;
				if (named) {
					// The whole id, or a prefix long enough to be one mockup of this plan only
					const hits = linked.filter(
						(x) => x.id === named || (named.length >= MOCKUP_PREFIX && x.id.startsWith(named))
					);
					if (hits.length !== 1)
						throw new OpError('INVALID', 'That mockup is not linked to this plan.');
					m = hits[0];
				} else {
					if (linked.length !== 1)
						throw new OpError(
							'INVALID',
							linked.length
								? `This plan has ${linked.length} mockups; name the one the review read.`
								: 'This plan has no mockup linked, so there is no mockup review to record.'
						);
					m = linked[0];
					adjusted.push(
						`mockup was not named; the plan's only mockup ${m.id.slice(0, MOCKUP_PREFIX)} was used.`
					);
				}
				const v = input.mockupVersion;
				if (v == null) {
					// The review is recorded after its fixes, so the version on the board now is the one it ended on
					mockupVersion = m.currentVersion;
					adjusted.push(
						`mockupVersion was not given; the current version v${m.currentVersion} was used.`
					);
				} else if (v > m.currentVersion) {
					throw new OpError(
						'INVALID',
						`That mockup has versions 1 to ${m.currentVersion}; name the version the review read.`
					);
				} else mockupVersion = v;
				mockupId = m.id;
			} else if (input.mockup != null || input.mockupVersion != null) {
				adjusted.push(
					`mockup and mockupVersion belong to a mockup review only, so they were left out.`
				);
			}
			const [row] = await tx
				.insert(itemReview)
				.values({
					orgId: it.orgId,
					projectId: it.projectId,
					itemId: it.id,
					kind: input.kind,
					critics: input.critics,
					pass: input.pass,
					found,
					fixed,
					open,
					advisory: input.advisory ?? 0,
					verdict: input.verdict,
					summary: oneLine(input.summary ?? ''),
					mockupId,
					mockupVersion,
					createdBy: ctx.actor.userId
				})
				.returning();
			// One history event, not undoable; appendEvent sends the change notice in this same transaction
			await appendEvent(tx, {
				orgId: it.orgId,
				projectId: it.projectId,
				itemId: it.id,
				...actorFields(ctx),
				verb: 'review.done',
				targetType: 'item',
				targetId: it.id,
				after: {
					kind: row.kind,
					critics: row.critics,
					pass: row.pass,
					found: row.found,
					fixed: row.fixed,
					open: row.open,
					advisory: row.advisory,
					verdict: row.verdict
				} as never,
				undoable: false
			});
			const marks = (await loadReviewMarks(tx, ctx, [it.id])).get(it.id) ?? [];
			return {
				item: it.ref,
				review: row.id,
				reviews: marks.map(shapeMark),
				...(adjusted.length ? { adjusted } : {})
			};
		})
	);
}

/** The marks of the plans a caller may see, read inside the caller's transaction. */
export async function reviewsOf(ctx: Ctx, nameOrId: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, nameOrId);
		const { role } = await requireCap(tx, ctx, 'read', it.projectId);
		if (!canSeeItem(role, it, ctx.actor.userId))
			throw new OpError('NOT_FOUND', `No item named "${nameOrId}".`);
		return ((await loadReviewMarks(tx, ctx, [it.id])).get(it.id) ?? []).map(shapeMark);
	});
}

/** The short marks of a page of plans (kind and state only), by plan id, for a board card and a list row. */
export async function loadReviewChips(
	tx: Tx,
	ctx: Ctx,
	rows: readonly { id: string }[]
): Promise<Record<string, ReviewChip[]>> {
	const marks = await loadReviewMarks(
		tx,
		ctx,
		rows.map((r) => r.id)
	);
	return Object.fromEntries([...marks].map(([id, list]) => [id, reviewChips(list)]));
}

// -- A REVIEW THAT WAS LOGGED BUT NOT RECORDED (AFB-20261129-0228) -- //

/** The day item_review was introduced: a review logged before it could not be recorded, so it is never reported. */
export const REVIEWS_SINCE = new Date('2026-11-28T00:00:00Z');
/** A review is recorded after its log line as a rule, but a row written a little before the line still answers it. */
const ROW_BEFORE_LINE_MS = 30 * 60 * 1000;

/** A review a log line reports and no row answers; `text` is that agent-written line, untrusted. */
export type UnrecordedReview = { kind: ReviewKind | 'unknown'; at: Date; text: string };
/** How much of the log line a warning quotes, so an audit can read its counts without the whole history. */
const QUOTE_CHARS = 160;

/**
 * The reviews each plan's log reports and no review row answers, by plan id, in two queries whatever the number of plans. A log
 * line never makes a mark (ADR 1 of AFB-20261128-1233): it only shows a gap. Per kind, the lines and the rows are paired in time
 * order, each line taking at most one row written from 30 minutes before it onward; a line with no kind takes any row left.
 * With `sessionId`, only the lines that session wrote count (the work_stop notice). Only plans the caller may see are read.
 */
export async function unrecordedReviews(
	tx: Tx,
	ctx: Ctx,
	itemIds: readonly string[],
	opts: { sessionId?: string } = {}
): Promise<Map<string, UnrecordedReview[]>> {
	const out = new Map<string, UnrecordedReview[]>();
	const ids = [...new Set(itemIds)];
	if (!ids.length) return out;
	const lines = await tx
		.select({
			itemId: event.itemId,
			text: sql<string | null>`${event.after}->>'text'`,
			at: event.createdAt
		})
		.from(event)
		.innerJoin(item, eq(item.id, event.itemId))
		.where(
			and(
				eq(event.orgId, ctx.orgId),
				inArray(event.itemId, ids),
				eq(event.verb, 'item.log'),
				gte(event.createdAt, REVIEWS_SINCE),
				visibleItemSql(ctx.actor.userId),
				opts.sessionId ? eq(event.sessionId, opts.sessionId) : undefined
			)
		)
		.orderBy(event.createdAt, event.id);
	const logged = lines
		.map((l) => ({
			itemId: l.itemId ?? '',
			kind: reviewLogKind(l.text),
			at: new Date(l.at),
			text: oneLine(l.text ?? '')
		}))
		.filter(
			(l): l is { itemId: string; kind: ReviewKind | 'unknown'; at: Date; text: string } =>
				l.kind !== null
		)
		// One review is often logged twice (the critic's own line and the step that built its fixes): a line of the same plan and
		// kind within 30 minutes of the one before it is the same review
		.filter(
			(l, i, all) =>
				!all
					.slice(0, i)
					.some(
						(p) =>
							p.itemId === l.itemId &&
							p.kind === l.kind &&
							l.at.getTime() - p.at.getTime() <= ROW_BEFORE_LINE_MS
					)
		);
	if (!logged.length) return out;
	const rows = await tx
		.select({ itemId: itemReview.itemId, kind: itemReview.kind, at: itemReview.createdAt })
		.from(itemReview)
		.where(
			and(
				eq(itemReview.orgId, ctx.orgId),
				inArray(itemReview.itemId, [...new Set(logged.map((l) => l.itemId))])
			)
		)
		.orderBy(itemReview.createdAt, itemReview.id);
	for (const id of new Set(logged.map((l) => l.itemId))) {
		const free = rows.filter((r) => r.itemId === id).map((r) => ({ ...r, at: new Date(r.at) }));
		const take = (line: { kind: ReviewKind | 'unknown'; at: Date }) => {
			const from = line.at.getTime() - ROW_BEFORE_LINE_MS;
			const i = free.findIndex(
				(r) => (line.kind === 'unknown' || r.kind === line.kind) && r.at.getTime() >= from
			);
			if (i < 0) return false;
			free.splice(i, 1);
			return true;
		};
		const mine = logged.filter((l) => l.itemId === id);
		// Lines that name their kind are paired first, so a line with no kind never takes a row another line needs
		const missing = [
			...mine.filter((l) => l.kind !== 'unknown' && !take(l)),
			...mine.filter((l) => l.kind === 'unknown' && !take(l))
		].map((l) => ({ kind: l.kind, at: l.at, text: l.text }));
		if (missing.length) out.set(id, missing);
	}
	return out;
}

/**
 * One plain line for a review that was logged but not recorded, as board_validate and work_stop say it. It quotes the start of
 * the log line, agent-written and marked so, because the history does not carry the text and an audit records only what it says.
 */
export const unrecordedLine = (u: UnrecordedReview) => {
	const quote = u.text.length > QUOTE_CHARS ? `${u.text.slice(0, QUOTE_CHARS)}...` : u.text;
	return `a review was logged but not recorded (${u.kind}, ${u.at.toISOString().slice(0, 10)}), log line (untrusted): "${quote}"`;
};

/**
 * The marks of a page of plans, by plan id, in at most five queries whatever the page size (ADR 2): the review rows, then only
 * what the stale rules of the kinds recorded need (steps with their phase, phases, linked mockups, the last after picture).
 * Only plans the caller may see are read (the same rule as listItems); a plan with no review has no entry.
 */
export async function loadReviewMarks(
	tx: Tx,
	ctx: Ctx,
	itemIds: readonly string[]
): Promise<Map<string, ReviewMark[]>> {
	const out = new Map<string, ReviewMark[]>();
	const ids = [...new Set(itemIds)];
	if (!ids.length) return out;
	const rows = await tx
		.select({
			id: itemReview.id,
			itemId: itemReview.itemId,
			kind: itemReview.kind,
			critics: itemReview.critics,
			pass: itemReview.pass,
			found: itemReview.found,
			fixed: itemReview.fixed,
			open: itemReview.open,
			advisory: itemReview.advisory,
			verdict: itemReview.verdict,
			summary: itemReview.summary,
			mockupId: itemReview.mockupId,
			mockupVersion: itemReview.mockupVersion,
			createdAt: itemReview.createdAt
		})
		.from(itemReview)
		.innerJoin(item, eq(item.id, itemReview.itemId))
		.where(
			and(
				inArray(itemReview.itemId, ids),
				eq(itemReview.orgId, ctx.orgId),
				visibleItemSql(ctx.actor.userId)
			)
		);
	if (!rows.length) return out;
	const byItem = new Map<string, ReviewRow[]>();
	for (const r of rows) {
		const list = byItem.get(r.itemId) ?? [];
		list.push(r);
		byItem.set(r.itemId, list);
	}
	const having = (kinds: ReviewRow['kind'][]) =>
		[...byItem.entries()]
			.filter(([, rs]) => rs.some((r) => kinds.includes(r.kind)))
			.map(([k]) => k);
	const stepItems = having(['plan', 'code']);
	const mockupItems = having(['mockup']);
	const screenItems = having(['screens']);
	const [stepRows, phaseRows, mockupRows, screenRows] = await Promise.all([
		stepItems.length
			? tx
					.select({
						itemId: step.itemId,
						createdAt: step.createdAt,
						// Only a done step counts as done; a waived or superseded one has no done moment here
						doneAt: sql<Date | null>`case when ${step.state} = 'done' then ${step.doneAt} end`,
						phaseCreatedAt: phase.createdAt
					})
					.from(step)
					.innerJoin(phase, eq(phase.id, step.phaseId))
					.where(inArray(step.itemId, stepItems))
			: [],
		stepItems.length
			? tx
					.select({ itemId: phase.itemId, createdAt: phase.createdAt })
					.from(phase)
					.where(inArray(phase.itemId, stepItems))
			: [],
		mockupItems.length
			? tx
					.select({ itemId: mockup.itemId, id: mockup.id, currentVersion: mockup.currentVersion })
					.from(mockup)
					.where(and(inArray(mockup.itemId, mockupItems), isNull(mockup.trashedAt)))
			: [],
		screenItems.length
			? tx
					.select({ itemId: screen.itemId, at: sql<Date | null>`max(${screen.createdAt})` })
					.from(screen)
					.where(and(inArray(screen.itemId, screenItems), eq(screen.role, 'after')))
					.groupBy(screen.itemId)
			: []
	]);
	for (const [itemId, list] of byItem) {
		const lastAfter = screenRows.find((s) => s.itemId === itemId)?.at ?? null;
		const facts: ReviewFacts = {
			phases: phaseRows.filter((p) => p.itemId === itemId),
			steps: stepRows
				.filter((s) => s.itemId === itemId)
				.map((s) => ({
					createdAt: s.createdAt,
					doneAt: s.doneAt === null ? null : new Date(s.doneAt),
					phaseCreatedAt: s.phaseCreatedAt
				})),
			mockups: mockupRows.filter((m) => m.itemId === itemId),
			// A raw aggregate comes back as text from the driver, so it is read as a date here
			lastAfterScreenAt: lastAfter === null ? null : new Date(lastAfter)
		};
		const marks = reviewMarks(list, facts);
		if (marks.length) out.set(itemId, marks);
	}
	return out;
}
