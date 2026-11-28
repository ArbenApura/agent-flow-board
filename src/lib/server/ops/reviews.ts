// REVIEW VERBS: RECORD A FINISHED REVIEW OF A PLAN AND READ THE MARKS OF A PAGE OF PLANS (AFB-20261128-1233)
// One verb set behind the review_done tool, item_get, /api/v1 and the board. A critic skill records one row as the last act of
// a review, after its fixes. Writing needs the write right, checked live here; reading follows the plan's own visibility, as
// the screens do. The marks are computed when read (shared/reviews.ts), in a fixed number of queries whatever the page size.

// IMPORTED TYPES
import type { z } from 'zod';
import type { Tx } from '../db/client';
import type { ReviewChip, ReviewFacts, ReviewMark, ReviewRow } from '../../shared/reviews';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
// IMPORTED MODULES
import { appendEvent } from '../db/events';
import { item, itemReview, mockup, phase, screen, step } from '../db/schema';
import { reviewDoneInput } from '../db/zod';
import { reviewChips, reviewMarks } from '../../shared/reviews';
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

/**
 * Records one finished review of a plan. The org, project and plan ids come from the plan row, never from the caller. A mockup
 * review must name a mockup linked to this plan, not in the trash, and a version it has. Safe to retry with the same requestId.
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
			let mockupId: string | null = null;
			let mockupVersion: number | null = null;
			if (input.kind === 'mockup') {
				const [m] = await tx
					.select({ id: mockup.id, currentVersion: mockup.currentVersion })
					.from(mockup)
					.where(
						and(
							eq(mockup.id, input.mockup ?? ''),
							eq(mockup.orgId, ctx.orgId),
							eq(mockup.itemId, it.id),
							isNull(mockup.trashedAt)
						)
					);
				if (!m) throw new OpError('INVALID', 'That mockup is not linked to this plan.');
				const v = input.mockupVersion ?? 0;
				if (v < 1 || v > m.currentVersion)
					throw new OpError(
						'INVALID',
						`That mockup has versions 1 to ${m.currentVersion}; name the version the review read.`
					);
				mockupId = m.id;
				mockupVersion = v;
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
					found: input.found ?? 0,
					fixed: input.fixed ?? 0,
					open: input.open ?? 0,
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
			return { item: it.ref, review: row.id, reviews: marks.map(shapeMark) };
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
