// THE TRACE GATE (AFB-20261228-0205): AN AGENT MAY NOT CLOSE A PHASE, A PLAN OR A STATUS WHILE A LINE IT SETTLES IS STILL OPEN
// One check, called from every door that closes work: marking steps, removing a step, undo, the lite close, COMPLETED and the
// cascade of a master. A person is never held. A plan with no trace is never held and pays one small query. The refusal carries
// counts and line keys only, never the words of a design or a handover. Nothing here reads a file: what a handover still asks was
// counted when its list was committed.

// IMPORTED TYPES
import type { Tx } from '../db/client';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
// IMPORTED MODULES
import { attachment, item, phase, step, traceLine, traceSource } from '../db/schema';
import { OpError } from './context';
import { mayView } from './resolve';
import { traceWorked } from './trace';
import { HANDOVER_KIND, isWritten, unlistedFiles } from './traceRequirements';

// -- TYPES -- //

/** What is about to close: some phases, the last open step of the plan, or the plan itself (COMPLETED). */
export type Closing = { phases: string[]; last: boolean; completed?: boolean };
export type TraceHold = {
	/** Lines still open (and asked ones when the plan itself closes). */
	lines: number;
	keys: string[];
	unassigned: number;
	/** Lists whose import never finished. */
	unfinished: number;
	/** Parts of a listed handover nobody quoted. */
	uncovered: number;
	/** Handover files with no list at all. */
	files: number;
};
type PlanRow = { id: string; parentId: string | null };

// -- CONSTANTS -- //

const KEYS_SHOWN = 8;

// -- FUNCTIONS -- //

/** What holds this plan from closing, or null when nothing does. */
export async function traceHold(
	tx: Tx,
	ctx: Ctx,
	plan: PlanRow,
	closing: Closing
): Promise<TraceHold | null> {
	if (!closing.phases.length && !closing.last && !closing.completed) return null;
	const all = await tx
		.select()
		.from(traceSource)
		.where(
			and(
				// Its own lists, its master's, and any list that ever named it (a child that was moved away keeps its lines)
				or(
					eq(traceSource.itemId, plan.id),
					plan.parentId ? eq(traceSource.itemId, plan.parentId) : undefined,
					sql`${traceSource.plans} @> ${JSON.stringify([plan.id])}::jsonb`
				),
				ne(traceSource.status, 'abandoned')
			)
		);
	if (!all.length) return null;
	const own = all.filter((s) => s.itemId === plan.id);
	// Lines of a master the caller may not see cannot be read or settled by them, so they do not hold them (amendment C7)
	const visible: typeof all = [...own];
	const others = all.filter((s) => s.itemId !== plan.id);
	for (const id of new Set(others.map((s) => s.itemId))) {
		const [row] = await tx.select().from(item).where(eq(item.id, id));
		// A master in the trash holds nobody: its lines can no longer be read or settled
		if (row && !row.deletedAt && (await mayView(tx, ctx, row)))
			visible.push(...others.filter((s) => s.itemId === id));
	}
	if (!visible.length) return null;
	const sourceIds = visible.map((s) => s.id);
	const ownIds = own.map((s) => s.id);
	const whole = closing.last || Boolean(closing.completed);
	const states = closing.completed ? (['open', 'asked'] as const) : (['open'] as const);
	const mine = eq(traceLine.settlesId, plan.id);
	const phases = await tx.select({ key: phase.key }).from(phase).where(eq(phase.itemId, plan.id));
	const real = phases.map((p) => p.key);
	const held = await tx
		.select({ key: traceLine.key, settlesId: traceLine.settlesId })
		.from(traceLine)
		.where(
			and(
				inArray(traceLine.sourceId, sourceIds),
				eq(traceLine.staged, false),
				or(
					and(
						inArray(traceLine.state, [...states]),
						whole
							? // The plan that holds the lists answers for every line of them, whoever settles it
								or(mine, ownIds.length ? inArray(traceLine.sourceId, ownIds) : undefined)
							: or(
									and(
										mine,
										or(
											inArray(traceLine.phaseKey, closing.phases),
											isNull(traceLine.phaseKey),
											real.length
												? sql`${traceLine.phaseKey} not in (${sql.join(
														real.map((k) => sql`${k}`),
														sql`, `
													)})`
												: undefined
										)
									),
									// A line nobody was given holds every phase of the plan that has the lists
									ownIds.length
										? and(
												isNull(traceLine.settlesId),
												eq(traceLine.everywhere, false),
												inArray(traceLine.sourceId, ownIds)
											)
										: undefined
								)
					),
					// A rule that holds everywhere is checked again in every phase that closes
					closing.phases.length
						? and(
								eq(traceLine.everywhere, true),
								inArray(traceLine.state, ['open', 'met']),
								sql`not (${traceLine.settledPhases} @> ${JSON.stringify(closing.phases.map((p) => `${plan.id}:${p}`))}::jsonb)`
							)
						: undefined
				)
			)
		)
		.orderBy(traceLine.seq);
	const hold: TraceHold = {
		lines: held.length,
		keys: held.slice(0, KEYS_SHOWN).map((h) => h.key),
		unassigned: held.filter((h) => h.settlesId === null).length,
		unfinished: whole ? own.filter((s) => s.status === 'loading').length : 0,
		uncovered: whole ? own.reduce((n, s) => n + s.uncovered, 0) : 0,
		files: whole ? (await unlistedFiles(tx, plan.id)).length : 0
	};
	return hold.lines || hold.unfinished || hold.uncovered || hold.files ? hold : null;
}

/** One plain sentence of counts for a hold. */
export function holdLine(h: TraceHold): string {
	const parts = [
		h.lines ? `${h.lines} ${h.lines === 1 ? 'line is' : 'lines are'} not settled` : '',
		h.unassigned ? `${h.unassigned} of them given to no plan and phase` : '',
		h.unfinished ? `${h.unfinished} import not finished` : '',
		h.uncovered
			? `${h.uncovered} ${h.uncovered === 1 ? 'part' : 'parts'} of a handover not listed`
			: '',
		h.files ? `${h.files} handover ${h.files === 1 ? 'file' : 'files'} with no list` : ''
	].filter(Boolean);
	return `The handed-over design and handover of this plan: ${parts.join(', ')}.`;
}

/** Refuses with TRACE_OPEN. Kept here so the message is written once. */
export function traceOpenError(hold: TraceHold, kind: 'steps' | 'change' | 'completed'): OpError {
	const what = {
		steps:
			'Nothing was written by this call: the steps stay open, and any sections or decisions sent with it were not saved, so send them again.',
		change: 'Nothing was changed by this call: it would close a phase while lines of it are open.',
		completed: 'The status was not changed.'
	}[kind];
	return new OpError(
		'TRACE_OPEN',
		`${holdLine(hold)} ${what} Read them with trace_list, then build and compare them, or write a line you cannot follow as asked with its full reason.`,
		{ ...hold }
	);
}

/** Throws when an agent would close work past an open line. A person is never held. */
export async function assertTraceClear(
	tx: Tx,
	ctx: Ctx,
	plan: PlanRow,
	closing: Closing,
	kind: 'steps' | 'change' | 'completed'
) {
	const hold = await traceHold(tx, ctx, plan, closing);
	if (hold) throw traceOpenError(hold, kind);
}

/** What closes when these steps are no longer open: their phase when none of its others is open, and the plan when none is left. */
export async function closedWithout(
	tx: Tx,
	planId: string,
	gone: { stepIds?: string[]; phaseId?: string }
): Promise<Closing> {
	const steps = await tx
		.select({ id: step.id, phaseId: step.phaseId, state: step.state, key: phase.key })
		.from(step)
		.innerJoin(phase, eq(phase.id, step.phaseId))
		.where(eq(step.itemId, planId));
	const leaves = (s: (typeof steps)[number]) =>
		(gone.stepIds?.includes(s.id) ?? false) || s.phaseId === gone.phaseId;
	const open = steps.filter((s) => s.state === 'open' && !leaves(s));
	const touched = new Set(steps.filter(leaves).map((s) => s.phaseId));
	const phases = [
		...new Set(
			steps
				.filter((s) => touched.has(s.phaseId) && !open.some((o) => o.phaseId === s.phaseId))
				// A phase that goes away whole takes its key along: its lines then belong to no phase, which the last step sees
				.map((s) => s.key)
		)
	];
	return { phases, last: open.length === 0 };
}

/** The hold on an agent's undo that would close steps again or delete them, or null. */
export async function undoTraceHold(
	tx: Tx,
	ctx: Ctx,
	ev: {
		itemId: string | null;
		targetId: string | null;
		verb: string;
		before: unknown;
		after: unknown;
	}
): Promise<TraceHold | null> {
	if (ctx.actor.kind !== 'agent' || !ev.itemId || !ev.targetId) return null;
	const before = ev.before as { state?: string } | null;
	const after = ev.after as { state?: string } | null;
	const closes =
		ev.verb.startsWith('step.') &&
		after?.state === 'open' &&
		['done', 'waived', 'superseded'].includes(before?.state ?? '');
	const removes = ev.verb === 'phase.create' || ev.verb === 'step.create';
	if (!closes && !removes) return null;
	const [plan] = await tx
		.select({ id: item.id, parentId: item.parentId })
		.from(item)
		.where(eq(item.id, ev.itemId));
	if (!plan || !(await traceWorked(tx, plan.id))) return null;
	const closing = await closedWithout(
		tx,
		plan.id,
		ev.verb === 'phase.create' ? { phaseId: ev.targetId } : { stepIds: [ev.targetId] }
	);
	return traceHold(tx, ctx, plan, closing);
}

/**
 * True when an agent may not take this file away: a written handover, listed or not, or any file a list was made from, once the
 * plan was worked on (amendment C3). Deleting it, or undoing its upload, would take its open lines out of sight.
 */
export async function fileHeldByTrace(tx: Tx, ctx: Ctx, attachmentId: string): Promise<boolean> {
	if (ctx.actor.kind !== 'agent') return false;
	const [file] = await tx.select().from(attachment).where(eq(attachment.id, attachmentId));
	if (!file?.itemId) return false;
	const sources = await tx
		.select({ attachmentId: traceSource.attachmentId })
		.from(traceSource)
		.where(and(eq(traceSource.itemId, file.itemId), ne(traceSource.status, 'abandoned')));
	const listed = sources.some((s) => s.attachmentId === file.id);
	const waiting = sources.length > 0 && file.kind === HANDOVER_KIND && isWritten(file.mime);
	return (listed || waiting) && (await traceWorked(tx, file.itemId));
}

export const fileHeldError = () =>
	new OpError(
		'TRACE_OPEN',
		"This file is part of the plan's handover and the plan is being built, so an agent cannot take it away. Leave that to the person."
	);

/** True when a mockup is the preview of an imported design of a worked plan: an agent may not unlink, trash or replace it by hand. */
export async function mockupHeldByTrace(tx: Tx, ctx: Ctx, mockupId: string): Promise<boolean> {
	if (ctx.actor.kind !== 'agent') return false;
	const [s] = await tx
		.select({ itemId: traceSource.itemId })
		.from(traceSource)
		.where(and(eq(traceSource.mockupId, mockupId), ne(traceSource.status, 'abandoned')))
		.limit(1);
	return Boolean(s && (await traceWorked(tx, s.itemId)));
}
