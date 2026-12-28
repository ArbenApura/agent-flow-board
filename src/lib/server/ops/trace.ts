// TRACE VERBS (AFB-20261228-0205): TAKE IN THE LISTS OF A HANDED-OVER DESIGN AND A WRITTEN HANDOVER, SETTLE THEIR LINES, READ THEM
// One verb set behind the trace tools and /api/v1. A list is sent in three calls: begin, batches, commit. Nothing counts before the
// commit, which needs every announced line, so a broken import never looks finished. Commit retires the lines a newer version no
// longer has and never deletes one. The sources sit on the plan that received the files (the master, or a plan of its own); each
// line names the plan and phase that settle it. Texts are untrusted data: they never reach an event, a notice or an error.

// IMPORTED TYPES
import type { z } from 'zod';
import type { Tx } from '../db/client';
import type { Approval, TraceCounts, TraceResults, TraceState } from '../../shared/trace';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
// IMPORTED CONSTANTS
import { TRACE_LIMITS } from '../../shared/trace';
// IMPORTED MODULES
import { appendEvent } from '../db/events';
import { attachment, event, item, mockup, phase, traceLine, traceSource } from '../db/schema';
import {
	traceAssignInput,
	traceBatch,
	traceCompareInput,
	traceDesignBegin,
	traceDesignLine,
	traceMarksInput,
	traceReadInput
} from '../db/zod';
import {
	approved,
	countTrace,
	markProblem,
	measuredClean,
	resultKey,
	stateAfterCompare
} from '../../shared/trace';
import { mayPrivateFiles } from './attachments';
import { OpError, idempotent, rateLimit, requireCap, run } from './context';
import { actorFields } from './items';
import { findItem, mayView } from './resolve';

// -- TYPES -- //

type ItemRow = typeof item.$inferSelect;
export type SourceRow = typeof traceSource.$inferSelect;
type LineRow = typeof traceLine.$inferSelect;
/** The facts an import announces, kept on the source until its commit applies them. */
type Staging = {
	expected: number;
	set: Partial<
		Pick<
			SourceRow,
			| 'title'
			| 'attachmentId'
			| 'mockupId'
			| 'mockupVersion'
			| 'checksum'
			| 'converterVersion'
			| 'widths'
			| 'viewHeight'
			| 'states'
		>
	>;
};

// -- CONSTANTS -- //

/** The characters of line text one page of a read carries, so a list of thousands never overflows a tool reply. */
const PAGE_CHARS = 24_000;
const PAGE_ROWS = 400;

// -- FUNCTIONS -- //

/** The short key of a line, the same whenever the same facts are read again. */
export const traceKeyOf = (...facts: string[]) =>
	createHash('sha256').update(facts.join('\u0000')).digest('hex').slice(0, 24);

/** The plan that holds the sources of a plan: its master when that has any, else the plan itself. */
export async function traceRoot(tx: Tx, it: Pick<ItemRow, 'id' | 'parentId'>): Promise<string> {
	if (!it.parentId) return it.id;
	const [own] = await tx
		.select({ id: traceSource.id })
		.from(traceSource)
		.where(and(eq(traceSource.itemId, it.id), ne(traceSource.status, 'abandoned')))
		.limit(1);
	return own ? it.id : it.parentId;
}

/**
 * Every plan whose lists this plan settles lines of: its own and its master's. A child may hold a list of its own beside the lines
 * its master gave it. A master that is hidden from the caller is named as not seen; one in the trash counts no more.
 */
export async function traceFamily(
	tx: Tx,
	ctx: Ctx,
	it: Pick<ItemRow, 'id' | 'parentId'>
): Promise<{ all: string[]; seen: string[] }> {
	if (!it.parentId) return { all: [it.id], seen: [it.id] };
	const [master] = await tx.select().from(item).where(eq(item.id, it.parentId));
	if (!master || master.deletedAt) return { all: [it.id], seen: [it.id] };
	const seen = await mayView(tx, ctx, master);
	return { all: [it.id, master.id], seen: seen ? [it.id, master.id] : [it.id] };
}

/**
 * True once anybody worked on the plan of a source, on a child of it, or on any plan a line of it ever named (amendment C2). It
 * is read from the history, so reopening steps, changing a status back or moving a child away changes nothing.
 */
export async function traceWorked(tx: Tx, rootId: string): Promise<boolean> {
	const kids = await tx.select({ id: item.id }).from(item).where(eq(item.parentId, rootId));
	const named = await tx
		.select({ plans: traceSource.plans })
		.from(traceSource)
		.where(eq(traceSource.itemId, rootId));
	const ids = [...new Set([rootId, ...kids.map((k) => k.id), ...named.flatMap((n) => n.plans)])];
	const [n] = await tx
		.select({ n: sql<number>`count(*)::int` })
		.from(event)
		.where(and(inArray(event.itemId, ids), inArray(event.verb, ['step.update', 'item.status'])));
	return n.n > 0;
}

/** Loads a source and locks its plan row first, so every trace write of one plan family is one after the other. */
export async function lockSource(tx: Tx, ctx: Ctx, sourceId: string) {
	const [found] = await tx
		.select({ itemId: traceSource.itemId })
		.from(traceSource)
		.where(and(eq(traceSource.id, sourceId), eq(traceSource.orgId, ctx.orgId)));
	if (!found) throw new OpError('NOT_FOUND', 'No such list.');
	// findItem applies the project, token and privacy rules, and answers as if a hidden plan did not exist
	const it = await findItem(tx, ctx, found.itemId, { lock: true });
	await requireCap(tx, ctx, 'write', it.projectId);
	await rateLimit(tx, ctx, 'write');
	const [source] = await tx
		.select()
		.from(traceSource)
		.where(eq(traceSource.id, sourceId))
		.for('update');
	if (!source) throw new OpError('NOT_FOUND', 'No such list.');
	return { it, source };
}

/** One event with counts only. A trace change is a record of its own and is never undone by an undo of the history. */
export async function traceEvent(
	tx: Tx,
	ctx: Ctx,
	it: Pick<ItemRow, 'id' | 'orgId' | 'projectId'>,
	verb: string,
	after: Record<string, unknown>
) {
	await appendEvent(tx, {
		orgId: it.orgId,
		projectId: it.projectId,
		itemId: it.id,
		...actorFields(ctx),
		verb,
		targetType: 'item',
		targetId: it.id,
		after: after as never,
		undoable: false
	});
}

/** The lines a plan family holds now, retired and staged ones left out. */
async function familyLines(tx: Tx, rootId: string): Promise<number> {
	const [n] = await tx
		.select({ n: sql<number>`count(*)::int` })
		.from(traceLine)
		.innerJoin(traceSource, eq(traceSource.id, traceLine.sourceId))
		.where(
			and(
				eq(traceSource.itemId, rootId),
				eq(traceLine.staged, false),
				ne(traceLine.state, 'retired')
			)
		);
	return n.n;
}

/** Starts or restarts the import of one source: an earlier unfinished import of it is thrown away, its live lines stay. */
export async function openSource(
	tx: Tx,
	ctx: Ctx,
	it: ItemRow,
	facts: { list: 'design' | 'requirement'; board: string; imported: boolean },
	staging: Staging
): Promise<string> {
	if ((await familyLines(tx, it.id)) + staging.expected > TRACE_LIMITS.linesPerPlan * 2)
		throw new OpError(
			'INVALID',
			`A plan holds at most ${TRACE_LIMITS.linesPerPlan} lines. Split the design over child plans.`
		);
	const same =
		facts.list === 'design'
			? eq(traceSource.board, facts.board)
			: eq(traceSource.attachmentId, staging.set.attachmentId!);
	const [old] = await tx
		.select()
		.from(traceSource)
		.where(
			and(
				eq(traceSource.itemId, it.id),
				eq(traceSource.list, facts.list),
				ne(traceSource.status, 'abandoned'),
				same
			)
		)
		.for('update');
	if (old) {
		await tx
			.delete(traceLine)
			.where(and(eq(traceLine.sourceId, old.id), eq(traceLine.staged, true)));
		await tx
			.update(traceSource)
			.set({ staging: staging as never, updatedAt: sql`now()` })
			.where(eq(traceSource.id, old.id));
		return old.id;
	}
	const [row] = await tx
		.insert(traceSource)
		.values({
			orgId: it.orgId,
			projectId: it.projectId,
			itemId: it.id,
			list: facts.list,
			board: facts.board,
			imported: facts.imported,
			title: staging.set.title ?? facts.board,
			attachmentId: staging.set.attachmentId ?? null,
			checksum: staging.set.checksum ?? '',
			staging: staging as never,
			createdBy: ctx.actor.userId
		})
		.returning({ id: traceSource.id });
	return row.id;
}

/**
 * Starts the list of one board of a handed-over design. The original must be a file of kind handover on this plan and its checksum
 * must match, and the mockup must be linked to this plan: those two are what later free the mockup from the read rule.
 */
export async function beginDesign(ctx: Ctx, raw: z.input<typeof traceDesignBegin>) {
	const input = traceDesignBegin.parse(raw);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, input.item, { lock: true });
			const { role } = await requireCap(tx, ctx, 'write', it.projectId);
			await rateLimit(tx, ctx, 'write');
			const [file] = await tx
				.select()
				.from(attachment)
				.where(
					and(
						eq(attachment.id, input.attachment),
						eq(attachment.itemId, it.id),
						isNull(attachment.deletedAt)
					)
				);
			if (!file || (file.visibility === 'private' && !mayPrivateFiles(role)))
				throw new OpError('NOT_FOUND', 'The original design is not a file of this plan.');
			if (file.kind !== 'handover')
				throw new OpError(
					'INVALID',
					'The original design must be attached with the kind handover.'
				);
			if (file.checksum !== input.checksum)
				throw new OpError(
					'CONFLICT',
					'The list was made from another file than the one attached. Import the attached file.'
				);
			if (input.mockup) {
				const [m] = await tx
					.select({ id: mockup.id, currentVersion: mockup.currentVersion })
					.from(mockup)
					.where(
						and(eq(mockup.id, input.mockup), eq(mockup.itemId, it.id), isNull(mockup.trashedAt))
					);
				if (!m) throw new OpError('INVALID', 'That mockup is not linked to this plan.');
				if (input.mockupVersion !== m.currentVersion)
					throw new OpError(
						'STALE_VERSION',
						`That mockup is at version ${m.currentVersion}. Import again.`
					);
			}
			if (new Set(input.states.map((s) => s.name)).size !== input.states.length)
				throw new OpError('INVALID', 'Each state needs its own name.');
			if (
				input.states[0].widths ||
				input.states.some((s) => s.widths?.some((w) => !input.widths.includes(w)))
			)
				throw new OpError(
					'INVALID',
					'The first state is listed at every width, and a state names only widths of this list.'
				);
			const source = await openSource(
				tx,
				ctx,
				it,
				{ list: 'design', board: input.board, imported: true },
				{
					expected: input.expected,
					set: {
						title: input.title,
						attachmentId: file.id,
						mockupId: input.mockup ?? null,
						mockupVersion: input.mockup ? (input.mockupVersion ?? null) : null,
						checksum: input.checksum,
						widths: input.widths,
						viewHeight: input.viewHeight ?? null,
						states: input.states
					}
				}
			);
			return { source, item: it.ref, expected: input.expected };
		})
	);
}

/** The import a source is taking in, or a plain refusal when none was begun. */
export function stagingOf(source: SourceRow): Staging {
	const s = source.staging as Staging | null;
	if (!s) throw new OpError('INVALID', 'Begin the import of this list first.');
	return s;
}

/** Writes staged rows. The same line sent twice (a retry) replaces itself. */
export async function stageLines(
	tx: Tx,
	source: SourceRow,
	rows: (Pick<LineRow, 'key' | 'class' | 'text' | 'screen' | 'place'> &
		Partial<Pick<LineRow, 'shownIn' | 'fingerprint' | 'everywhere' | 'note' | 'state' | 'seq'>>)[]
): Promise<number> {
	const staging = stagingOf(source);
	const [before] = await tx
		.select({ n: sql<number>`count(*)::int` })
		.from(traceLine)
		.where(and(eq(traceLine.sourceId, source.id), eq(traceLine.staged, true)));
	await tx
		.insert(traceLine)
		.values(
			rows.map((r, i) => ({
				orgId: source.orgId,
				projectId: source.projectId,
				sourceId: source.id,
				staged: true,
				seq: before.n + i,
				...r
			}))
		)
		.onConflictDoUpdate({
			target: [traceLine.sourceId, traceLine.key, traceLine.staged],
			set: {
				class: sql`excluded.class`,
				text: sql`excluded.text`,
				screen: sql`excluded.screen`,
				place: sql`excluded.place`,
				shownIn: sql`excluded.shown_in`,
				fingerprint: sql`excluded.fingerprint`,
				everywhere: sql`excluded.everywhere`,
				note: sql`excluded.note`,
				state: sql`excluded.state`
			}
		});
	const [after] = await tx
		.select({ n: sql<number>`count(*)::int` })
		.from(traceLine)
		.where(and(eq(traceLine.sourceId, source.id), eq(traceLine.staged, true)));
	if (after.n > staging.expected)
		throw new OpError(
			'INVALID',
			`This list announced ${staging.expected} lines and ${after.n} were sent. Begin it again.`
		);
	return after.n;
}

/** Sends one batch of lines of a design. */
export async function putDesignLines(ctx: Ctx, raw: unknown) {
	const input = traceBatch(traceDesignLine).parse(raw);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const { source } = await lockSource(tx, ctx, input.source);
			if (source.list !== 'design') throw new OpError('INVALID', 'That is not a design list.');
			const staging = stagingOf(source);
			const names = new Set((staging.set.states ?? []).map((s) => s.name));
			if (input.lines.some((l) => l.shownIn.some((s) => !names.has(s))))
				throw new OpError('INVALID', 'A line names a state this import did not announce.');
			const keys = new Set(input.lines.map((l) => l.key));
			if (keys.size !== input.lines.length)
				throw new OpError('INVALID', 'A batch holds the same key twice.');
			return {
				received: await stageLines(tx, source, input.lines),
				expected: staging.expected
			};
		})
	);
}

/**
 * Makes an import count: every announced line must be there. An unchanged line keeps its mark, a changed one opens again, a new
 * one is open, and a line the source no longer has is retired. Once the plan was worked on, retiring a line that was open or met
 * needs the person's words, so a design cannot be shrunk to pass; a placeholder that a new state resolved needs none (B1).
 */
export async function commitSource(
	ctx: Ctx,
	sourceId: string,
	options: { approval?: Approval | null; uncovered?: number } = {}
) {
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const { it, source } = await lockSource(tx, ctx, sourceId);
			// A requirement list goes through its own commit, which counts what nobody quoted
			if (source.list !== 'design') throw new OpError('INVALID', 'That is not a design list.');
			return commitLocked(tx, ctx, it, source, options);
		})
	);
}

/** The widths, and the states at a width, that a complete design list had and its next version leaves out. */
function narrower(source: SourceRow, staging: Staging): string[] {
	if (source.list !== 'design') return [];
	const widths = staging.set.widths ?? [];
	const lost = source.widths.filter((w) => !widths.includes(w)).map((w) => `${w} px`);
	const now = new Map((staging.set.states ?? []).map((s) => [s.name, s.widths ?? widths]));
	for (const s of source.states) {
		const at = now.get(s.name);
		// A state that is gone takes its lines along, and those are counted
		if (!at) continue;
		for (const w of s.widths ?? source.widths)
			if (widths.includes(w) && !at.includes(w)) lost.push(`${s.name} at ${w} px`);
	}
	return lost;
}

/** The commit of a source whose plan row is already locked. */
export async function commitLocked(
	tx: Tx,
	ctx: Ctx,
	it: ItemRow,
	source: SourceRow,
	options: { approval?: Approval | null; uncovered?: number }
) {
	const staging = stagingOf(source);
	const [sent] = await tx
		.select({ n: sql<number>`count(*)::int` })
		.from(traceLine)
		.where(and(eq(traceLine.sourceId, source.id), eq(traceLine.staged, true)));
	if (sent.n !== staging.expected)
		throw new OpError(
			'INVALID',
			`This list announced ${staging.expected} lines and ${sent.n} arrived. Send the rest, then commit.`,
			{ expected: staging.expected, received: sent.n }
		);
	const goneWhere = sql`l.source_id = ${source.id} and not l.staged and l.state <> 'retired' and l.class <> 'extra'
		and not exists (select 1 from trace_line s where s.source_id = l.source_id and s.staged and s.key = l.key)`;
	const count = async (query: ReturnType<typeof sql>) =>
		((await tx.execute(query)) as unknown as { rows: { n: number }[] }).rows[0].n;
	const gone = await count(
		sql`select count(*)::int as n from trace_line l where ${goneWhere} and l.state in ('open', 'met', 'asked') and l.class not in ('unchecked', 'unlisted')`
	);
	// The same words in a class that asks for less, or a rule that no longer holds everywhere, take a line away as surely as leaving it out
	const eased = await count(sql`
		select count(*)::int as n from trace_line l join trace_line s on s.source_id = l.source_id and s.key = l.key and s.staged
		where l.source_id = ${source.id} and not l.staged and l.state in ('open', 'met', 'asked')
			and ((l.class <> s.class and s.class in ('background', 'stage-later', 'reference', 'unchecked')) or (l.everywhere and not s.everywhere))`);
	const fewer = source.status === 'complete' ? narrower(source, staging) : [];
	if (
		(gone > 0 || eased > 0 || fewer.length > 0) &&
		!approved(options.approval) &&
		(await traceWorked(tx, it.id))
	) {
		const what = [
			gone ? `${gone} ${gone === 1 ? 'line is' : 'lines are'} gone from this version` : '',
			eased ? `${eased} ${eased === 1 ? 'line asks' : 'lines ask'} for less than before` : '',
			fewer.length ? `it is compared in fewer places (${fewer.slice(0, 5).join(', ')})` : ''
		].filter(Boolean);
		throw new OpError(
			'CONFLICT',
			`The plan is being built and ${what.join(', ')}. That needs the person's own words and their day (approval).`,
			{ gone, eased, fewer }
		);
	}
	const words = approved(options.approval) ? options.approval! : null;
	await tx.execute(sql`
		update trace_line l set state = 'retired', approval_words = coalesce(${words?.words ?? null}, l.approval_words),
			approval_on = coalesce(${words?.on ?? null}, l.approval_on), updated_at = now(), version = l.version + 1
		where ${goneWhere}`);
	// A line that is the same keeps its mark; a changed or returning one is open again with an empty record
	const changed = (
		(await tx.execute(sql`
			with same as (
				select l.id, s.class, s.text, s.screen, s.place, s.shown_in, s.fingerprint, s.everywhere, s.seq, s.state as staged_state, s.note,
					(l.state <> 'retired' and l.text = s.text and l.fingerprint = s.fingerprint and l.shown_in = s.shown_in
						and (l.class = s.class or ${source.list} = 'design')) as kept
				from trace_line l join trace_line s on s.source_id = l.source_id and s.key = l.key and s.staged
				where l.source_id = ${source.id} and not l.staged
			)
			update trace_line l set class = same.class, text = same.text, screen = same.screen, place = same.place,
				shown_in = same.shown_in, fingerprint = same.fingerprint, everywhere = same.everywhere, seq = same.seq,
				state = case when same.kept then l.state else same.staged_state end,
				note = case when same.kept then l.note else same.note end,
				met_how = case when same.kept then l.met_how end,
				results = case when same.kept then l.results else '{}'::jsonb end,
				settled_phases = case when same.kept then l.settled_phases else '[]'::jsonb end,
				evidence = case when same.kept then l.evidence end,
				reason = case when same.kept then l.reason end,
				tried = case when same.kept then l.tried end,
				instead = case when same.kept then l.instead end,
				effect = case when same.kept then l.effect end,
				allowed_kind = case when same.kept then l.allowed_kind end,
				winner = case when same.kept then l.winner end,
				approval_words = case when same.kept then l.approval_words end,
				approval_on = case when same.kept then l.approval_on end,
				updated_at = now(), version = l.version + 1
			from same where l.id = same.id
			returning same.kept`)) as unknown as { rows: { kept: boolean }[] }
	).rows;
	await tx.execute(sql`
		delete from trace_line s using trace_line l
		where s.source_id = ${source.id} and s.staged and l.source_id = s.source_id and not l.staged and l.key = s.key`);
	const added = await tx
		.update(traceLine)
		.set({ staged: false })
		.where(and(eq(traceLine.sourceId, source.id), eq(traceLine.staged, true)))
		.returning({ id: traceLine.id });
	await tx
		.update(traceSource)
		.set({
			...staging.set,
			status: 'complete',
			staging: null,
			lines: staging.expected,
			uncovered: options.uncovered ?? 0,
			updatedAt: sql`now()`,
			version: sql`${traceSource.version} + 1`
		})
		.where(eq(traceSource.id, source.id));
	const out = {
		source: source.id,
		lines: staging.expected,
		added: added.length,
		changed: changed.filter((c) => !c.kept).length,
		kept: changed.filter((c) => c.kept).length,
		retired: gone,
		uncovered: options.uncovered ?? 0
	};
	await traceEvent(tx, ctx, it, 'trace.commit', { list: source.list, ...out });
	return out;
}

/**
 * Gives up an import. One that updates a complete list just falls away and the list stays as it was. A list that never completed
 * holds the plan, so on a worked plan it is given up only with the person's words (amendment A3).
 */
export async function abandonSource(ctx: Ctx, sourceId: string, approval?: Approval | null) {
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const { it, source } = await lockSource(tx, ctx, sourceId);
			if (source.status === 'abandoned') return { source: source.id, status: source.status };
			await tx
				.delete(traceLine)
				.where(and(eq(traceLine.sourceId, source.id), eq(traceLine.staged, true)));
			const status = source.status === 'complete' ? 'complete' : 'abandoned';
			if (status === 'abandoned' && !approved(approval) && (await traceWorked(tx, it.id)))
				throw new OpError(
					'CONFLICT',
					"This list never arrived whole. Send it again, or give it up with the person's own words and their day (approval)."
				);
			await tx
				.update(traceSource)
				.set({ staging: null, status, updatedAt: sql`now()` })
				.where(eq(traceSource.id, source.id));
			await traceEvent(tx, ctx, it, 'trace.abandon', { list: source.list, status });
			return { source: source.id, status };
		})
	);
}

/** Says which plan and phase settle some lines. On a worked plan a line that already has a plan is not moved, whatever its state. */
export async function assignTrace(ctx: Ctx, raw: z.input<typeof traceAssignInput>) {
	const input = traceAssignInput.parse(raw);
	if (!input.source && !input.screens?.length && !input.keys?.length)
		throw new OpError('INVALID', 'Say which lines: a source, screens or keys.');
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const named = await findItem(tx, ctx, input.item);
			const rootId = await traceRoot(tx, named);
			const root = await findItem(tx, ctx, rootId, { lock: true });
			await requireCap(tx, ctx, 'write', root.projectId);
			await rateLimit(tx, ctx, 'write');
			const to = await findItem(tx, ctx, input.to);
			if (to.id !== root.id && to.parentId !== root.id)
				throw new OpError(
					'INVALID',
					'Lines go to the plan that holds the lists or to a child of it.'
				);
			const [ph] = await tx
				.select({ key: phase.key })
				.from(phase)
				.where(and(eq(phase.itemId, to.id), eq(phase.key, input.phase)));
			if (!ph) throw new OpError('INVALID', `${to.ref} has no phase ${input.phase}.`);
			const sources = await tx
				.select({ id: traceSource.id, plans: traceSource.plans })
				.from(traceSource)
				.where(
					and(
						eq(traceSource.itemId, root.id),
						input.source ? eq(traceSource.id, input.source) : undefined
					)
				);
			if (!sources.length) throw new OpError('NOT_FOUND', 'No such list on this plan.');
			const worked = await traceWorked(tx, root.id);
			const which = and(
				inArray(
					traceLine.sourceId,
					sources.map((s) => s.id)
				),
				eq(traceLine.staged, false),
				ne(traceLine.state, 'retired'),
				input.screens?.length ? inArray(traceLine.screen, input.screens) : undefined,
				input.keys?.length ? inArray(traceLine.key, input.keys) : undefined
			);
			const [all] = await tx
				.select({ n: sql<number>`count(*)::int` })
				.from(traceLine)
				.where(which);
			const moved = await tx
				.update(traceLine)
				.set({
					settlesId: to.id,
					phaseKey: ph.key,
					updatedAt: sql`now()`,
					version: sql`${traceLine.version} + 1`
				})
				.where(
					and(
						which,
						// The first plan a line gets is not a move, so lines a new version brought can go to any phase (amendment C6)
						worked ? isNull(traceLine.settlesId) : undefined
					)
				)
				.returning({ source: traceLine.sourceId });
			for (const s of sources)
				if (moved.some((m) => m.source === s.id) && !s.plans.includes(to.id))
					await tx
						.update(traceSource)
						.set({ plans: [...s.plans, to.id] })
						.where(eq(traceSource.id, s.id));
			await traceEvent(tx, ctx, root, 'trace.assign', {
				to: to.ref,
				phase: ph.key,
				lines: moved.length
			});
			return { to: to.ref, phase: ph.key, assigned: moved.length, refused: all.n - moved.length };
		})
	);
}

/** A compact row names its line by key. The marks go on with the ids; a key that fits no line, or two, is refused before anything is written. */
async function idsOfMarks(tx: Tx, ctx: Ctx, input: z.output<typeof traceMarksInput>) {
	const byKey = input.marks.filter((m) => !m.id.includes('-')).map((m) => m.id);
	if (!byKey.length) return input.marks;
	const it = await findItem(tx, ctx, input.item);
	await requireCap(tx, ctx, 'write', it.projectId);
	const rows = await tx
		.select({ id: traceLine.id, key: traceLine.key })
		.from(traceLine)
		.innerJoin(traceSource, eq(traceSource.id, traceLine.sourceId))
		.where(
			and(
				inArray(traceSource.itemId, (await traceFamily(tx, ctx, it)).seen),
				eq(traceLine.staged, false),
				ne(traceLine.state, 'retired'),
				inArray(traceLine.key, byKey)
			)
		);
	const ids = new Map<string, string[]>();
	for (const r of rows) ids.set(r.key, [...(ids.get(r.key) ?? []), r.id]);
	const problems = byKey
		.filter((k) => ids.get(k)?.length !== 1)
		.map((k) => ({
			id: k,
			why: ids.has(k) ? 'Two lines have this key. Use the id.' : 'No such line on this plan.'
		}));
	if (problems.length)
		throw new OpError('INVALID', `Nothing was marked. ${problems[0].why}`, { problems });
	return input.marks.map((m) => ({ ...m, id: ids.get(m.id)?.[0] ?? m.id }));
}

/** Settles many lines in one call. All of them are written or none, and each names the version it was read at. */
export async function markTrace(ctx: Ctx, raw: z.input<typeof traceMarksInput>) {
	const parsed = traceMarksInput.parse(raw);
	const input = { ...parsed, marks: await run(ctx, (tx) => idsOfMarks(tx, ctx, parsed)) };
	if (new Set(input.marks.map((m) => m.id)).size !== input.marks.length)
		throw new OpError('INVALID', 'A call marks each line once.');
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const named = await findItem(tx, ctx, input.item);
			const family = (await traceFamily(tx, ctx, named)).seen;
			// The master is locked before its child, the order every other write of a family takes
			let root = named;
			for (const id of [...family].reverse()) root = await findItem(tx, ctx, id, { lock: true });
			await requireCap(tx, ctx, 'write', root.projectId);
			await rateLimit(tx, ctx, 'write');
			const realPhases = new Set(
				(await tx.select({ key: phase.key }).from(phase).where(eq(phase.itemId, named.id))).map(
					(p) => p.key
				)
			);
			const winners = input.marks.flatMap((m) => (m.winner ? [m.winner] : []));
			const rows = await tx
				.select({ line: traceLine })
				.from(traceLine)
				.innerJoin(traceSource, eq(traceSource.id, traceLine.sourceId))
				.where(
					and(
						inArray(traceSource.itemId, family),
						eq(traceLine.staged, false),
						inArray(traceLine.id, [...input.marks.map((m) => m.id), ...winners])
					)
				);
			const byId = new Map(rows.map((r) => [r.line.id, r.line]));
			let worked = false;
			for (const id of family) worked ||= await traceWorked(tx, id);
			// What a winner is once this call is written, so two lines never clear each other in one call
			const after = new Map(input.marks.map((m) => [m.id, m.state as TraceState]));
			const problems: { id: string; why: string }[] = [];
			const stale: { id: string; version: number }[] = [];
			for (const m of input.marks) {
				const line = byId.get(m.id);
				if (!line || line.state === 'retired') {
					problems.push({ id: m.id, why: 'No such line on this plan.' });
					continue;
				}
				if (line.version !== m.version) {
					stale.push({ id: m.id, version: line.version });
					continue;
				}
				const list = REQUIREMENT.has(line.class) ? 'requirement' : 'design';
				const differs = Object.values(line.results).some((r) => !r.ok);
				const why = markProblem({ list, class: line.class, state: line.state, differs }, m, worked);
				if (why) problems.push({ id: m.id, why });
				else if (line.everywhere && m.state === 'met' && !realPhases.has(m.phase ?? ''))
					problems.push({
						id: m.id,
						why: `This rule holds everywhere, so it is met once for each phase: name the phase of ${named.ref} it was checked in (phase).`
					});
				else if (m.winner && (m.state === 'superseded' || m.state === 'allowed')) {
					const w = byId.get(m.winner);
					// What wins must itself still stand, or two lines could clear each other (amendment B3)
					if (
						!w ||
						w.id === m.id ||
						!REQUIREMENT.has(w.class) ||
						['unlisted', 'background', 'reference', 'stage-later'].includes(w.class) ||
						!['open', 'met', 'asked', 'differs'].includes(after.get(w.id) ?? w.state)
					)
						problems.push({
							id: m.id,
							why: 'The winner must be another requirement line of this plan that is still asked for.'
						});
				}
			}
			if (stale.length)
				throw new OpError(
					'STALE_VERSION',
					`${stale.length} ${stale.length === 1 ? 'line has' : 'lines have'} changed since you read them. Read them again.`,
					{ stale }
				);
			if (problems.length)
				throw new OpError('INVALID', `Nothing was marked. ${problems[0].why}`, { problems });
			const out: Partial<Record<TraceState, number>> = {};
			for (const m of input.marks) {
				const line = byId.get(m.id)!;
				const keep = (states: TraceState[]) => states.includes(m.state);
				const full = keep(['asked', 'differs']);
				// A rule that holds everywhere is met for the phase it was checked in, and asked again by the next one
				const phases =
					line.everywhere && m.state === 'met' && m.phase
						? [...new Set([...line.settledPhases, `${named.id}:${m.phase}`])]
						: m.state === 'open'
							? []
							: line.settledPhases;
				await tx
					.update(traceLine)
					.set({
						state: m.state,
						metHow: m.state === 'met' ? 'stated' : null,
						settledPhases: phases,
						evidence: keep(['met', 'allowed', 'asked', 'differs']) ? (m.evidence ?? null) : null,
						reason: full ? (m.reason ?? null) : null,
						tried: full ? (m.tried ?? null) : null,
						instead: full ? (m.instead ?? null) : null,
						effect: full ? (m.effect ?? null) : null,
						allowedKind: m.state === 'allowed' ? (m.allowedKind ?? null) : null,
						winner: keep(['allowed', 'superseded']) ? (m.winner ?? null) : null,
						approvalWords:
							keep(['allowed', 'differs', 'excluded', 'superseded']) && approved(m.approval)
								? m.approval!.words
								: null,
						approvalOn:
							keep(['allowed', 'differs', 'excluded', 'superseded']) && approved(m.approval)
								? m.approval!.on
								: null,
						note: m.note ?? null,
						settledAt: m.state === 'open' ? null : sql`now()`,
						settledBy: m.state === 'open' ? null : ctx.actor.userId,
						updatedAt: sql`now()`,
						version: sql`${traceLine.version} + 1`
					})
					.where(eq(traceLine.id, m.id));
				out[m.state] = (out[m.state] ?? 0) + 1;
			}
			await traceEvent(tx, ctx, root, 'trace.mark', { lines: input.marks.length, states: out });
			return { marked: input.marks.length, states: out };
		})
	);
}

/** The requirement classes as a set, to tell the list of a line from its class. */
const REQUIREMENT = new Set<string>([
	'agreed',
	'drawn',
	'proposed',
	'stage-later',
	'background',
	'reference',
	'unlisted'
]);

/**
 * Takes the result of one run of the comparison: one board, one width, one state. A line that state shows and the run does not
 * name counts as not clean, so a page that was read half never passes. Lines settled another way are left alone.
 */
export async function recordCompare(ctx: Ctx, raw: z.input<typeof traceCompareInput>) {
	const input = traceCompareInput.parse(raw);
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const { it, source } = await lockSource(tx, ctx, input.source);
			if (source.list !== 'design' || source.status !== 'complete')
				throw new OpError('INVALID', 'That is not a complete design list.');
			if (!source.widths.includes(input.width))
				throw new OpError('INVALID', `This design is compared at ${source.widths.join(' and ')}.`);
			const shown = source.states.find((s) => s.name === input.state);
			if (!shown) throw new OpError('INVALID', 'This design has no state of that name.');
			if (shown.widths && !shown.widths.includes(input.width))
				throw new OpError(
					'INVALID',
					`The design has this state only at ${shown.widths.join(' and ')}.`
				);
			if (input.designVersion !== source.mockupVersion)
				throw new OpError(
					'STALE_VERSION',
					'The design changed since this comparison was made. Run it again.'
				);
			const at = new Date().toISOString();
			const slot = resultKey(input.width, input.state);
			const base = {
				designVersion: input.designVersion,
				host: input.host,
				pairs: input.pairs,
				at
			};
			const said = new Map(input.results.map((r) => [r.key, r]));
			const live = await tx
				.select()
				.from(traceLine)
				.where(
					and(
						eq(traceLine.sourceId, source.id),
						eq(traceLine.staged, false),
						ne(traceLine.state, 'retired')
					)
				);
			const updates: { id: string; state: string; results: TraceResults }[] = [];
			let clean = 0;
			let dirty = 0;
			for (const line of live) {
				if (line.class === 'extra' || line.class === 'unchecked') continue;
				if (!line.shownIn.includes(input.state)) continue;
				const r = said.get(line.key);
				// Only a part of the page was read: a line it does not name may stand in another part, so nothing is said about it
				if (!r && input.area) continue;
				const results: TraceResults = {
					...line.results,
					[slot]: r
						? {
								ok: r.ok,
								diffs: r.diffs,
								...base,
								...(r.sample ? { sample: true } : {}),
								...(r.absent ? { absent: true } : {})
							}
						: { ok: false, diffs: ['not found by this run'], ...base }
				};
				if (results[slot].ok) clean++;
				else dirty++;
				const all = measuredClean(
					results,
					source.widths,
					line.shownIn,
					source.mockupVersion,
					Object.fromEntries(source.states.map((s) => [s.name, s.widths]))
				);
				updates.push({ id: line.id, state: stateAfterCompare(line.state, all), results });
			}
			for (let i = 0; i < updates.length; i += TRACE_LIMITS.batch)
				await tx.execute(sql`
					update trace_line l set results = u.results, state = u.state,
						met_how = case when u.state = 'met' then 'measured' when u.state = 'open' then null else l.met_how end,
						settled_at = case when u.state = 'met' and l.state <> 'met' then now() when u.state = 'open' then null else l.settled_at end,
						updated_at = now(), version = l.version + 1
					from jsonb_to_recordset(${JSON.stringify(updates.slice(i, i + TRACE_LIMITS.batch))}::jsonb) as u(id uuid, state text, results jsonb)
					where l.id = u.id`);
			const extras = await recordExtras(tx, source, live, input, { slot, base });
			await tx
				.update(traceSource)
				.set({ updatedAt: sql`now()` })
				.where(eq(traceSource.id, source.id));
			await traceEvent(tx, ctx, it, 'trace.compare', {
				width: input.width,
				state: input.state,
				clean,
				open: dirty,
				extras: extras.open
			});
			return { clean, open: dirty, extras: extras.open, extrasGone: extras.gone };
		})
	);
}

/** Something the built page shows and the design does not is an open line; it closes when a later run of the same place no longer finds it (B4). */
async function recordExtras(
	tx: Tx,
	source: SourceRow,
	live: LineRow[],
	input: z.output<typeof traceCompareInput>,
	run: { slot: string; base: Omit<TraceResults[string], 'ok' | 'diffs'> }
) {
	const found = new Map(input.extras.map((e) => [e.key, e]));
	const known = new Map(live.filter((l) => l.class === 'extra').map((l) => [l.key, l]));
	// One that was gone and is back opens its old line again
	const past = await tx
		.select()
		.from(traceLine)
		.where(
			and(
				eq(traceLine.sourceId, source.id),
				eq(traceLine.class, 'extra'),
				eq(traceLine.staged, false),
				eq(traceLine.state, 'retired')
			)
		);
	for (const l of past) if (found.has(l.key)) known.set(l.key, l);
	let gone = 0;
	for (const line of known.values()) {
		const here = found.has(line.key);
		// Another area of the page was compared: it says nothing about this line
		if (!here && line.screen !== input.area) continue;
		const results: TraceResults = { ...line.results };
		if (here) results[run.slot] = { ok: false, diffs: ['in the built page only'], ...run.base };
		else delete results[run.slot];
		const left = Object.values(results).some((r) => !r.ok);
		const state: TraceState =
			line.state === 'open' || line.state === 'retired' ? (left ? 'open' : 'retired') : line.state;
		if (state === 'retired' && line.state === 'open') gone++;
		await tx
			.update(traceLine)
			.set({ results, state, updatedAt: sql`now()`, version: sql`${traceLine.version} + 1` })
			.where(eq(traceLine.id, line.id));
	}
	const taken = new Set(live.map((l) => l.key));
	const fresh = [...found.values()].filter((e) => !known.has(e.key) && !taken.has(e.key));
	if (fresh.length) {
		// An extra belongs to whoever settles the board it was found on
		const owner = live.find((l) => l.settlesId && l.class !== 'extra');
		await tx.insert(traceLine).values(
			fresh.map((e, i) => ({
				orgId: source.orgId,
				projectId: source.projectId,
				sourceId: source.id,
				settlesId: owner?.settlesId ?? null,
				phaseKey: owner?.phaseKey ?? null,
				key: e.key,
				class: 'extra' as const,
				text: e.text,
				screen: input.area,
				place: e.place,
				shownIn: [input.state],
				seq: 1_000_000 + i,
				results: { [run.slot]: { ok: false, diffs: ['in the built page only'], ...run.base } }
			}))
		);
	}
	return { open: input.extras.length, gone };
}

/** May this caller read the words of a source: the plan must be visible, and a private file only to those who may open it. */
async function mayReadWords(
	tx: Tx,
	source: Pick<SourceRow, 'attachmentId' | 'mockupId' | 'list'>,
	role: Parameters<typeof mayPrivateFiles>[0]
): Promise<boolean> {
	if (mayPrivateFiles(role)) return true;
	// A design whose preview is on the plan is already on show there; its words are the same ones
	if (source.list === 'design' && source.mockupId) {
		const [m] = await tx
			.select({ id: mockup.id })
			.from(mockup)
			.where(and(eq(mockup.id, source.mockupId), isNull(mockup.trashedAt)));
		if (m) return true;
	}
	if (!source.attachmentId) return false;
	const [a] = await tx
		.select({ visibility: attachment.visibility })
		.from(attachment)
		.where(and(eq(attachment.id, source.attachmentId), isNull(attachment.deletedAt)));
	return a?.visibility === 'public';
}

/** The lists of a plan with their counts, and the counts of the lines this plan settles. Null when it has no trace. */
export async function traceSummary(
	tx: Tx,
	ctx: Ctx,
	it: Pick<ItemRow, 'id' | 'parentId' | 'projectId'>
) {
	const { role } = await requireCap(tx, ctx, 'read', it.projectId);
	const family = await traceFamily(tx, ctx, it);
	const sources = await tx
		.select()
		.from(traceSource)
		.where(and(inArray(traceSource.itemId, family.all), ne(traceSource.status, 'abandoned')))
		.orderBy(asc(traceSource.createdAt), asc(traceSource.id));
	if (!sources.length) return null;
	const groups = await tx
		.select({
			settlesId: traceLine.settlesId,
			sourceId: traceLine.sourceId,
			phaseKey: traceLine.phaseKey,
			state: traceLine.state,
			metHow: traceLine.metHow,
			n: sql<number>`count(*)::int`
		})
		.from(traceLine)
		.where(
			and(
				inArray(
					traceLine.sourceId,
					sources.map((s) => s.id)
				),
				eq(traceLine.staged, false)
			)
		)
		.groupBy(
			traceLine.settlesId,
			traceLine.sourceId,
			traceLine.phaseKey,
			traceLine.state,
			traceLine.metHow
		);
	const mine = groups.filter((g) => g.settlesId === it.id);
	const phases: Record<string, TraceCounts> = {};
	for (const key of new Set(mine.map((g) => g.phaseKey ?? '')))
		phases[key || 'none'] = countTrace(mine.filter((g) => (g.phaseKey ?? '') === key));
	const shown = sources.filter((s) => family.seen.includes(s.itemId));
	const names = new Map<string, string>();
	// The title of a requirement list is the name of its file, and a private file has no name for who may not open it
	for (const s of shown)
		names.set(s.id, (await mayReadWords(tx, s, role)) ? s.title : 'A private file');
	return {
		mine: countTrace(mine),
		phases,
		unassigned: countTrace(groups.filter((g) => g.settlesId === null)).open,
		// The names of the lists belong to the plan that holds them, so they are left out for who may not see it (amendment C7)
		...(shown.length
			? {
					lists: shown.map((s) => ({
						id: s.id,
						list: s.list,
						...(s.board ? { board: s.board } : {}),
						title: names.get(s.id)!,
						status: s.staging && s.status === 'loading' ? ('loading' as const) : s.status,
						mockup: s.mockupId,
						mockupVersion: s.mockupVersion,
						widths: s.widths,
						uncovered: s.uncovered,
						counts: countTrace(groups.filter((g) => g.sourceId === s.id))
					}))
				}
			: {}),
		untrusted: true as const
	};
}

/** Reads lines in the order of their source, a page of characters at a time. Words a caller may not read are answered as counts. */
export async function readTrace(
	ctx: Ctx,
	raw: z.input<typeof traceReadInput>,
	options: { compact?: boolean } = {}
) {
	const input = traceReadInput.parse(raw);
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, input.item);
		const { role } = await requireCap(tx, ctx, 'read', it.projectId);
		const summary = await traceSummary(tx, ctx, it);
		if (!summary) return { item: it.ref, trace: null, lines: [], next: null };
		const family = await traceFamily(tx, ctx, it);
		const sources = await tx
			.select()
			.from(traceSource)
			.where(
				and(
					inArray(traceSource.itemId, family.seen),
					ne(traceSource.status, 'abandoned'),
					input.source ? eq(traceSource.id, input.source) : undefined,
					input.list ? eq(traceSource.list, input.list) : undefined
				)
			);
		const open: SourceRow[] = [];
		let withheld = family.all.length - family.seen.length;
		for (const s of sources) {
			if (await mayReadWords(tx, s, role)) open.push(s);
			else withheld++;
		}
		const note = withheld
			? { withheld: 'Some lists come from files you may not read; only their counts are shown.' }
			: {};
		if (!open.length) return { item: it.ref, trace: summary, lines: [], next: null, ...note };
		const [afterSource, afterSeq, afterId] = (input.after ?? '').split('|');
		const rows = await tx
			.select()
			.from(traceLine)
			.where(
				and(
					inArray(
						traceLine.sourceId,
						open.map((s) => s.id)
					),
					eq(traceLine.staged, false),
					input.state ? eq(traceLine.state, input.state) : ne(traceLine.state, 'retired'),
					input.class ? eq(traceLine.class, input.class) : undefined,
					// A rule that holds everywhere belongs to every phase
					input.phase
						? or(eq(traceLine.phaseKey, input.phase), eq(traceLine.everywhere, true))
						: undefined,
					input.screen !== undefined ? eq(traceLine.screen, input.screen) : undefined,
					input.shown
						? sql`${traceLine.shownIn} @> ${JSON.stringify([input.shown])}::jsonb`
						: undefined,
					input.assigned === 'unassigned'
						? isNull(traceLine.settlesId)
						: input.assigned === 'mine'
							? or(
									inArray(traceLine.sourceId, [
										'00000000-0000-0000-0000-000000000000',
										...open.filter((s) => s.itemId === it.id).map((s) => s.id)
									]),
									eq(traceLine.settlesId, it.id),
									eq(traceLine.everywhere, true)
								)
							: undefined,
					afterId
						? sql`(${traceLine.sourceId}, ${traceLine.seq}, ${traceLine.id}) > (${afterSource}::uuid, ${Number(afterSeq) || 0}, ${afterId}::uuid)`
						: undefined
				)
			)
			.orderBy(asc(traceLine.sourceId), asc(traceLine.seq), asc(traceLine.id))
			.limit(PAGE_ROWS);
		const lines: ReturnType<typeof shapeLine>[] = [];
		const groups: LineGroup[] = [];
		let taken = 0;
		let chars = 0;
		let next: string | null = null;
		for (const r of rows) {
			const row = options.compact ? compactRow(r) : null;
			const line = shapeLine(r);
			const size = row ? row.length : JSON.stringify(line).length;
			if (taken && chars + size > PAGE_CHARS) break;
			if (row) {
				const last = groups[groups.length - 1];
				const same =
					last?.source === r.sourceId &&
					last.screen === r.screen &&
					last.phase === r.phaseKey &&
					last.shownIn === r.shownIn.join(', ');
				if (same) last.rows.push(row);
				else
					groups.push({
						source: r.sourceId,
						screen: r.screen,
						phase: r.phaseKey,
						shownIn: r.shownIn.join(', '),
						rows: [row]
					});
			} else lines.push(line);
			taken++;
			chars += size;
			next = `${r.sourceId}|${r.seq}|${r.id}`;
		}
		if (taken === rows.length && rows.length < PAGE_ROWS) next = null;
		return {
			item: it.ref,
			// The counts of the whole plan are on the first page only
			trace: options.compact && input.after ? undefined : summary,
			...(groups.length ? { rowIs: 'key class [v<version>] [met] | text | place', groups } : {}),
			lines,
			next,
			untrusted: true as const,
			...note
		};
	});
}

type LineGroup = {
	source: string;
	screen: string;
	phase: string | null;
	shownIn: string;
	rows: string[];
};

/**
 * A design line that says nothing but what it is, as one short row: a board has hundreds of them, and an agent reads every one of its
 * phase. A line with a story (a difference, a reason, evidence) and every requirement stays whole.
 */
function compactRow(l: LineRow): string | null {
	if (REQUIREMENT.has(l.class) || (l.state !== 'open' && l.state !== 'met')) return null;
	if (l.metHow === 'stated' || l.note) return null;
	if (Object.values(l.results).some((r) => !r.ok || r.sample)) return null;
	const facts = [
		l.key,
		l.class,
		...(l.version > 1 ? [`v${l.version}`] : []),
		...(l.state === 'met' ? ['met'] : [])
	];
	return `${facts.join(' ')} | ${l.text} | ${l.place.replace(/^body( > |$)/, '')}`;
}

/** One line as a reply carries it: empty fields left out, and of the comparison only the runs that were not clean. */
export function shapeLine(l: LineRow) {
	const failing = Object.entries(l.results)
		.filter(([, r]) => !r.ok)
		.map(([slot, r]) => ({ at: slot, diffs: r.diffs }));
	const samples = Object.entries(l.results)
		.filter(([, r]) => r.sample)
		.map(([slot]) => slot);
	const out: Record<string, unknown> = {
		id: l.id,
		key: l.key,
		version: l.version,
		source: l.sourceId,
		class: l.class,
		state: l.state,
		text: l.text
	};
	const put = (name: string, v: unknown) => {
		if (v === null || v === undefined || v === '' || v === false) return;
		if (Array.isArray(v) && !v.length) return;
		out[name] = v;
	};
	put('screen', l.screen);
	put('place', l.place);
	put('phase', l.phaseKey);
	put('everywhere', l.everywhere);
	put('shownIn', l.shownIn);
	put('metHow', l.metHow);
	put('evidence', l.evidence);
	put('reason', l.reason);
	put('tried', l.tried);
	put('instead', l.instead);
	put('effect', l.effect);
	put('allowedKind', l.allowedKind);
	put('winner', l.winner);
	put('approval', l.approvalWords ? { words: l.approvalWords, on: l.approvalOn } : null);
	put('note', l.note);
	put('notClean', failing);
	put('sampleAt', samples);
	return out as { id: string; key: string; version: number; state: TraceState } & Record<
		string,
		unknown
	>;
}

/** What the comparison needs of one design: its states, widths and every line, without paging. For the bridge's own route. */
export async function designForCompare(ctx: Ctx, sourceId: string) {
	return run(ctx, async (tx) => {
		const [source] = await tx
			.select()
			.from(traceSource)
			.where(and(eq(traceSource.id, sourceId), eq(traceSource.orgId, ctx.orgId)));
		if (!source || source.list !== 'design') throw new OpError('NOT_FOUND', 'No such design list.');
		const it = await findItem(tx, ctx, source.itemId);
		const { role } = await requireCap(tx, ctx, 'read', it.projectId);
		if (!(await mayReadWords(tx, source, role)))
			throw new OpError('NOT_FOUND', 'No such design list.');
		const lines = await tx
			.select({
				key: traceLine.key,
				class: traceLine.class,
				text: traceLine.text,
				place: traceLine.place,
				shownIn: traceLine.shownIn,
				state: traceLine.state
			})
			.from(traceLine)
			.where(
				and(
					eq(traceLine.sourceId, source.id),
					eq(traceLine.staged, false),
					ne(traceLine.state, 'retired')
				)
			)
			.orderBy(asc(traceLine.seq));
		return {
			source: source.id,
			item: it.ref,
			board: source.board,
			title: source.title,
			status: source.status,
			mockup: source.mockupId,
			mockupVersion: source.mockupVersion,
			checksum: source.checksum,
			widths: source.widths,
			viewHeight: source.viewHeight,
			states: source.states,
			lines,
			untrusted: true as const
		};
	});
}
