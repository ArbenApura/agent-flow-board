// WHAT A TOOL'S HOOKS DO ON THE SERVER: THE BRIEF, THE SESSION TITLE, THE HEARTBEAT AND THE STOP REMINDER (SPEC 9.3)
// The adapters in the bridge turn each tool's own hook payload into one small event and turn the answer back. Every rule lives
// here, so Claude Code, Antigravity and Gemini CLI behave alike. Hooks warn and ask, they never block work (ADR-014).

// IMPORTED TYPES
import type { Tx } from '../db/client';
import type { Ctx } from './context';
import type { SessionStatus } from './sessionStatus';
// IMPORTED DEP-MODULES
import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
// IMPORTED MODULES
import { commits, isCodeFile } from '../../shared/code';
import { item, phase, session, step } from '../db/schema';
import { modVersion } from '../editor-status';
import { updateNotice } from '../editor-status/version';
import { oldBridgeLine, setupLines, setupText, SETUP_SAY, type SetupLine } from '../setup/check';
import { servedSetup } from '../setup/served';
import { notifyChange } from '../realtime/notify';
import { SESSION_PREFIX, displayTitle } from '../mcp/sessions';
import { requireCap, run } from './context';
import { mayView } from './resolve';
import { reanchorBrief, reanchorRules } from './reanchor';
import { logSessionEvent } from './sessionEvents';
import { recordSessionFile } from './sharedFiles';
import { sessionStatusForRow } from './sessionStatus';
import { CLOSING_STATUSES, nudgeLevel, renewSession, staleProgressNote } from './tracking';
import { formatWaitingBlocker } from './waiting';

// -- CONSTANTS -- //

const DAY_MS = 24 * 60 * 60 * 1000;
/** Only plain versions and hashes are ever kept from a report. A part that is not one is dropped alone, so it never costs the rest. */
const reportedVersion = z
	.string()
	.regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/)
	.optional()
	.catch(undefined);
const reportedSkill = z
	.object({
		/** Missing for a copy with no stamp, which is known by its hash only. */
		name: z
			.string()
			.regex(/^flow[a-z0-9-]{0,60}$/)
			.optional(),
		scope: z.enum(['user', 'project']),
		version: reportedVersion,
		hash: z
			.string()
			.regex(/^[a-f0-9]{64}$/)
			.optional()
			.catch(undefined)
	})
	.nullable()
	.catch(null);

// -- TYPES -- //

export const hookInput = z.object({
	tool: z.enum(['claude-code', 'antigravity', 'gemini', 'codex']),
	event: z.enum(['start', 'prompt', 'tool', 'closing', 'stop', 'end']),
	/** The tool's own id for the conversation. */
	externalId: z.string().min(8).max(100),
	/** The folder the tool works in, for the brief. */
	cwd: z.string().max(500).optional(),
	subagent: z.boolean().optional(),
	stopActive: z.boolean().optional(),
	/** A tool call that failed only counts as a heartbeat. */
	failed: z.boolean().optional(),
	action: z
		.discriminatedUnion('kind', [
			z.object({ kind: z.literal('edit'), file: z.string().max(1000) }),
			z.object({ kind: z.literal('shell'), command: z.string().max(4000) }),
			z.object({ kind: z.literal('board'), name: z.string().max(80) }),
			z.object({ kind: z.literal('read') })
		])
		.optional(),
	closing: z
		.array(z.object({ item: z.string().max(100), status: z.string().max(20) }))
		.max(10)
		.optional(),
	/** Ask for the status of this conversation's own session in the answer (the bridge writes it for an editor status line). */
	status: z.boolean().optional(),
	/** The version of the editor status mod the person has installed, sent on a start. Anything that is not a plain version is ignored. */
	modVersion: z.string().max(20).optional(),
	/** Why the session started. compact and resume answer the re-anchor brief; an unknown value is dropped, never refused. */
	startSource: z
		.enum(['startup', 'resume', 'clear', 'compact', 'fork'])
		.optional()
		.catch(undefined),
	/**
	 * The versions of what this person has installed, sent on a start (AFB-20261227-0929). A report that is there but not readable
	 * becomes an empty one, which says nothing: only a missing report means a bridge too old to send one.
	 */
	setup: z
		.object({
			bridge: reportedVersion,
			skills: z.array(reportedSkill).max(60).optional().catch(undefined),
			rules: reportedVersion,
			prefs: reportedVersion
		})
		.optional()
		.catch({})
});
export type HookInput = z.infer<typeof hookInput>;
export type HookOutput = {
	/** Added to the conversation (the brief). */
	context?: string;
	/** The tab or conversation title, TAB_NAME: REF. */
	title?: string;
	/** A reminder that asks the agent to carry on and record. */
	block?: string;
	/** Waiting-for-a-person blocker text shown instead of blocking or asking the agent to carry on (D.5). */
	waiting?: string;
	/** Sent right after an edit when finished work is not recorded yet: progress first. Never blocks. */
	nudge?: string;
	/** Only when the request asked for it: what this conversation's session works on, for an editor status line. */
	status?: SessionStatus;
	/** A line for the person at the start of a conversation: a newer editor status mod is available. */
	notice?: string;
	/** What of the person's setup is out of date. The bridge decides which lines it already showed today (AFB-20261227-0929). */
	setup?: { say: string; lines: SetupLine[] };
};

// -- STATES -- //

/** When each person was last told about a bridge that cannot report, by person and tool. Lost on a restart, which repeats a line at worst once. */
const oldBridgeTold = new Map<string, number>();

// -- FUNCTIONS -- //

/**
 * What a new conversation is told about an outdated setup: lines for a bridge that reports, or one text for the brief when the bridge
 * is too old to report. Nothing after a compaction or a resume. A courtesy: a problem here says nothing and never costs the brief.
 */
function setupFindings(ctx: Ctx, input: HookInput): { setup?: HookOutput['setup']; old?: string } {
	try {
		if (input.startSource === 'compact' || input.startSource === 'resume') return {};
		const latest = ctx.services?.latestBridge?.() ?? null;
		if (input.setup) {
			const skills = input.setup.skills?.filter((s) => s !== null);
			const lines = setupLines({ ...input.setup, skills }, servedSetup(latest));
			return lines.length ? { setup: { say: SETUP_SAY, lines } } : {};
		}
		const line = oldBridgeLine(latest);
		if (!line) return {};
		const who = `${ctx.actor.userId}:${input.tool}`;
		const now = Date.now();
		if (now - (oldBridgeTold.get(who) ?? 0) < DAY_MS) return {};
		if (oldBridgeTold.size > 10_000) oldBridgeTold.clear();
		oldBridgeTold.set(who, now);
		return { old: setupText([line]) };
	} catch (e) {
		console.error('setupFindings failed', e instanceof Error ? e.message : 'unknown error');
		return {};
	}
}

async function sessionFor(ctx: Ctx, input: HookInput) {
	return run(ctx, async (tx) => {
		const tool = input.tool;
		const [found] = await tx
			.select()
			.from(session)
			.where(
				and(
					eq(session.orgId, ctx.orgId),
					eq(session.userId, ctx.actor.userId),
					eq(session.tool, tool),
					eq(session.externalId, input.externalId)
				)
			);
		if (found) {
			await renewSession(tx, found.id);
			return found;
		}
		const [made] = await tx
			.insert(session)
			.values({
				id: SESSION_PREFIX + randomBytes(12).toString('base64url'),
				orgId: ctx.orgId,
				userId: ctx.actor.userId,
				tokenId: ctx.actor.tokenId ?? null,
				tool,
				externalId: input.externalId
			})
			.onConflictDoNothing()
			.returning();
		if (made) return made;
		const [again] = await tx
			.select()
			.from(session)
			.where(
				and(
					eq(session.orgId, ctx.orgId),
					eq(session.userId, ctx.actor.userId),
					eq(session.tool, tool),
					eq(session.externalId, input.externalId)
				)
			);
		return again;
	});
}

async function claimedItem(ctx: Ctx, s: typeof session.$inferSelect) {
	if (!s.claimedItemId) return null;
	return run(ctx, async (tx) => {
		const [it] = await tx.select().from(item).where(eq(item.id, s.claimedItemId!));
		// An item turned private after the claim is no longer shown to a session that may not see it
		return it && (await mayView(tx, ctx, it)) ? it : null;
	});
}

/** The keys of the steps still open on an item, in plan order, limited to the claimed phase when there is one. */
async function openStepKeys(
	ctx: Ctx,
	itemId: string,
	phaseKey: string | null,
	limit: number
): Promise<string[]> {
	const rows = await run(ctx, (tx) =>
		tx
			.select({ key: step.key })
			.from(step)
			.innerJoin(phase, eq(phase.id, step.phaseId))
			.where(
				and(
					eq(step.itemId, itemId),
					eq(step.state, 'open'),
					phaseKey ? eq(phase.key, phaseKey) : undefined
				)
			)
			.orderBy(phase.position, step.position)
			.limit(limit)
	);
	return rows.map((r) => r.key);
}

/**
 * Said at Stop to a session that records steps and still holds an item with open steps, once per record.
 * It never fires for a session that has recorded nothing (a plan waiting for approval), so a legitimate pause stays quiet.
 */
async function openStepsReminder(
	ctx: Ctx,
	s: typeof session.$inferSelect,
	mine: typeof item.$inferSelect | null
): Promise<string | null> {
	if (!mine || (CLOSING_STATUSES as string[]).includes(mine.status) || !s.lastRecordAt) return null;
	if (s.remindedAt && s.remindedAt.getTime() >= s.lastRecordAt.getTime()) return null;
	const open = await openStepKeys(ctx, mine.id, null, 3);
	if (!open.length) return null;
	return `${mine.ref} still has open steps (next: ${open.join(', ')}). Carry on with the next one that no parked question holds, unless you are waiting for the user's answer and nothing else is left to build: a parked question (an owed line of kind question) holds only its own steps. When the work is finished, call work_stop so the Running badge clears.`;
}

/**
 * Said at the start of every turn to a session that has edits no step_done covers, while its item has an open step. A nudge only
 * rides an edit, so an agent that ignored it, or that stopped editing, would otherwise carry the unrecorded work into the next turn
 * until the Not recorded badge shows (AFB-20261110-0353). It reads the state and never consumes it, so it repeats each turn until recorded.
 */
async function unrecordedNote(ctx: Ctx, s: typeof session.$inferSelect): Promise<string | null> {
	if (s.codeEditsSinceRecord < 1 || !s.claimedItemId) return null;
	const mine = await claimedItem(ctx, s);
	if (!mine || (CLOSING_STATUSES as string[]).includes(mine.status)) return null;
	const open = await openStepKeys(ctx, mine.id, null, 3);
	if (!open.length) return null;
	return `${staleProgressNote(mine.ref, s.codeEditsSinceRecord)} Steps still open: ${open.join(', ')}.`;
}

/** The board brief: what is open, and the three rules that matter at the start of work. */
async function brief(ctx: Ctx, s: typeof session.$inferSelect): Promise<string> {
	const rows = await run(ctx, async (tx) => {
		await requireCap(tx, ctx, 'read');
		const found = await tx
			.select()
			.from(item)
			.where(
				and(
					sql`${item.deletedAt} is null`,
					inArray(item.status, ['IN PROGRESS', 'IN REVIEW', 'PLANNED'])
				)
			)
			.orderBy(desc(item.lastActivityAt))
			.limit(80);
		// Only what this person may see: a project they have no role in, and a private item that is not theirs, stay out
		const seen: {
			ref: string;
			title: string;
			status: string;
			percent: number;
			tab: string | null;
		}[] = [];
		for (const r of found) {
			if (seen.length >= 15) break;
			if (await mayView(tx, ctx, r))
				seen.push({
					ref: r.ref,
					title: r.title,
					status: r.status,
					percent: r.percent,
					tab: r.tabName
				});
		}
		return seen;
	});
	const lines = rows.map((r) => `- ${r.ref} ${r.title} | ${r.status} ${r.percent}%`);
	const mine = await claimedItem(ctx, s);
	return [
		`agent-flow-board: ${rows.length} open item${rows.length === 1 ? '' : 's'}.`,
		...lines,
		// The session the hooks keep is the one the tools must use, so a claim and the hooks' reminders belong together
		`Your session id is ${s.id}. Pass it as sessionId to every tracking and write tool. session_start is not needed.`,
		mine
			? `This session is working on ${mine.ref}.`
			: 'When the user names an item, call work_start for it before editing. Progress first: call step_done the moment each step is finished, before you start the next one, never at the end of a phase.',
		'Status and percent follow your records, so never type them. Ask the user about money, intent and priority only.'
	].join('\n');
}

/**
 * The brief of a session that starts again after a compaction or a resume: the re-anchor brief when it holds a claim, else the
 * open-items brief with the re-anchor rules. New code on the start event never costs the brief (AFB-20261108-0856).
 */
async function reanchorOrBrief(ctx: Ctx, s: typeof session.$inferSelect): Promise<string> {
	try {
		const again = await reanchorBrief(ctx, s);
		if (again) return again;
	} catch (e) {
		console.error('reanchorBrief failed', e instanceof Error ? e.message : 'unknown error');
	}
	const plain = await brief(ctx, s);
	return [plain, ...reanchorRules(s.id, null).filter((l) => !l.startsWith('Your session id'))].join(
		'\n'
	);
}

/** The title this session should show, when it has not been sent yet or the item changed. */
async function titleFor(
	ctx: Ctx,
	s: typeof session.$inferSelect,
	force = false
): Promise<string | null> {
	const it = await claimedItem(ctx, s);
	if (!it) return null;
	const title = displayTitle(it.tabName, it.ref);
	if (!force && s.titleSent === title) return null;
	await run(ctx, async (tx) => {
		await tx
			.update(session)
			.set({ titleSent: title, label: title.slice(0, 60) })
			.where(eq(session.id, s.id));
		if (it) await notifyChange(tx, { o: ctx.orgId, p: it.projectId, k: 'claim', i: it.id });
	});
	return title;
}

/** The conversation ended: its session lets go of its claim, so no running badge outlives the tab. Only this person's own session. */
async function endSession(ctx: Ctx, input: HookInput): Promise<HookOutput> {
	await run(ctx, async (tx) => {
		const [found] = await tx
			.select({ id: session.id, itemId: session.claimedItemId })
			.from(session)
			.where(
				and(
					eq(session.orgId, ctx.orgId),
					eq(session.userId, ctx.actor.userId),
					eq(session.tool, input.tool),
					eq(session.externalId, input.externalId)
				)
			);
		if (!found?.itemId) return;
		const [held] = await tx
			.select({ projectId: item.projectId })
			.from(item)
			.where(eq(item.id, found.itemId));
		await tx
			.update(session)
			.set({
				claimedItemId: null,
				claimedPhase: null,
				// Asked already, so no reminder asks this finished session to bind again
				askedAt: sql`now()`,
				codeEditsSinceRecord: 0,
				firstUnrecordedEditAt: null,
				nudgedLevel: 0,
				updatedAt: sql`now()`
			})
			.where(eq(session.id, found.id));
		await logSessionEvent(tx, {
			orgId: ctx.orgId,
			sessionId: found.id,
			itemId: found.itemId,
			tool: input.tool,
			kind: 'end'
		});
		if (held)
			await notifyChange(tx, { o: ctx.orgId, p: held.projectId, k: 'claim', i: found.itemId });
	});
	return {};
}

/**
 * One hook event of one tool. Always answers, never throws on a bad item name or an unknown session.
 * With the flag status the answer also carries the status of this conversation's own session, built after the event ran so it
 * shows the claim as it is now. A failure to build it leaves the field out and never loses a block, a nudge or a question.
 */
export async function handleHook(ctx: Ctx, raw: z.input<typeof hookInput>): Promise<HookOutput> {
	const input = hookInput.parse(raw);
	const held: { s?: typeof session.$inferSelect } = {};
	const out = await handleEvent(ctx, input, held);
	// The end of a conversation has no status: the bridge removes its file
	if (!input.status || input.event === 'end' || !held.s) return out;
	try {
		return { ...out, status: await sessionStatusForRow(ctx, held.s) };
	} catch {
		return out;
	}
}

async function handleEvent(
	ctx: Ctx,
	input: HookInput,
	held: { s?: typeof session.$inferSelect }
): Promise<HookOutput> {
	// The end of a conversation only lets go of its own claim. It never makes a session that does not exist.
	if (input.event === 'end') return endSession(ctx, input);
	const s = await sessionFor(ctx, input);
	held.s = s;
	if (input.event === 'start') {
		// After a compaction or a resume the session hears what it was doing instead of the open-items list. The title is not
		// forced again on a compaction (Claude Code ignores it there), and any failure falls back to the plain brief
		const again = input.startSource === 'compact' || input.startSource === 'resume';
		const [context, title] = await Promise.all([
			again ? reanchorOrBrief(ctx, s) : brief(ctx, s),
			titleFor(ctx, s, input.startSource !== 'compact')
		]);
		// Only Claude Code has the mod, and only a start says so: one line per conversation
		// The line is a courtesy: it is looked up only when the bridge sent a version, and a problem with it never costs the brief
		let notice: string | null = null;
		try {
			if (input.tool === 'claude-code' && input.modVersion)
				notice = updateNotice(input.modVersion, modVersion());
		} catch {
			notice = null;
		}
		const found = setupFindings(ctx, input);
		return {
			context: found.old ? `${context}\n${found.old}` : context,
			...(title ? { title } : {}),
			...(notice ? { notice } : {}),
			...(found.setup ? { setup: found.setup } : {})
		};
	}
	if (input.event === 'prompt') {
		const [title, nudge] = await Promise.all([titleFor(ctx, s), unrecordedNote(ctx, s)]);
		return { ...(title ? { title } : {}), ...(nudge ? { nudge } : {}) };
	}
	if (input.event === 'tool') {
		// A failed call is a heartbeat and nothing more. A subagent's edit counts for the session (its work is the
		// session's work) but never sends a nudge, because the subagent cannot record a step.
		const a = input.action;
		if (input.failed || !a) return {};
		const edited = a.kind === 'edit' && isCodeFile(a.file);
		// The counts as the session row holds them: a call that edits nothing still hears a nudge that is due (AFB-20261110-1448)
		let counted: { edits: number; firstAt: Date | null; level: number } | undefined = {
			edits: s.codeEditsSinceRecord,
			firstAt: s.firstUnrecordedEditAt,
			level: s.nudgedLevel
		};
		if (edited) {
			// One atomic update counts the edit, so two hooks running at once never lose a count
			[counted] = await run(ctx, async (tx) => {
				const rows = await tx
					.update(session)
					.set({
						codeTouchedAt: sql`now()`,
						codeEditsSinceRecord: sql`${session.codeEditsSinceRecord} + 1`,
						firstUnrecordedEditAt: sql`coalesce(${session.firstUnrecordedEditAt}, now())`
					})
					.where(eq(session.id, s.id))
					.returning({
						edits: session.codeEditsSinceRecord,
						firstAt: session.firstUnrecordedEditAt,
						level: session.nudgedLevel
					});
				// Which repo file a claimed session edited, for the shared-files warning (AFB-20261125-1527). A savepoint keeps a
				// failure here from losing the edit count, which matters more than the warning
				if (a.kind === 'edit' && s.claimedItemId && input.cwd) {
					try {
						await tx.transaction((inner) =>
							recordSessionFile(inner as unknown as Tx, ctx, s, input.cwd, a.file)
						);
					} catch (e) {
						console.error(
							'recordSessionFile failed',
							e instanceof Error ? e.message : 'unknown error'
						);
					}
				}
				return rows;
			});
		} else if (a.kind === 'shell' && commits(a.command)) {
			// A commit is a code change for the Stop reminder, but it is no unrecorded edit: the usual commit after the last
			// step_done must not start the Not recorded clock
			await run(ctx, (tx) =>
				tx
					.update(session)
					.set({ codeTouchedAt: sql`now()` })
					.where(eq(session.id, s.id))
			);
		}
		// Any call of the main agent delivers a nudge that is due: after a subagent's edits, after edits a script made, or when
		// the time rule passed while nothing was being edited
		// A board tool's own reply already carries the line (trackingNotes), so its hook stays quiet
		if (!counted || input.subagent || (a.kind === 'board' && !edited)) return {};
		const level = nudgeLevel(counted.edits, counted.firstAt);
		if (level < 1 || level <= counted.level) return {};
		const mine = await claimedItem(ctx, s);
		if (!mine || (CLOSING_STATUSES as string[]).includes(mine.status)) return {};
		// The steps of the claimed phase first, as the badge counts them; a claim on a finished phase names what is open elsewhere
		let open = await openStepKeys(ctx, mine.id, s.claimedPhase, 3);
		if (!open.length && s.claimedPhase) open = await openStepKeys(ctx, mine.id, null, 3);
		if (!open.length) return {};
		// Taking the level is one conditional update, so only one of several parallel hooks sends the nudge
		const taken = await run(ctx, (tx) =>
			tx
				.update(session)
				.set({ nudgedLevel: level })
				// Still unrecorded: a step_done that landed since the row was read cleared the count, and then nothing is said
				.where(
					and(
						eq(session.id, s.id),
						sql`${session.nudgedLevel} < ${level}`,
						sql`${session.codeEditsSinceRecord} > 0`
					)
				)
				.returning({ id: session.id })
		);
		if (!taken.length) return {};
		await run(ctx, (tx) =>
			logSessionEvent(tx, {
				orgId: ctx.orgId,
				sessionId: s.id,
				itemId: mine.id,
				tool: s.tool,
				kind: 'nudge',
				detail: `${counted.edits} edits, level ${level}`
			})
		);
		// The keys say which steps to record; a session in the middle of one long step is told it may carry on
		return {
			nudge: `${staleProgressNote(mine.ref, counted.edits)} Steps still open: ${open.join(', ')}. If none is finished yet, carry on and record the moment one is.`
		};
	}
	// Closing any item from any session runs without a question (owner, 2026-12-26: one prompt per item was spam). The event stays
	// accepted because installed bridges still send it; the server's own `confirmed` check in tracking.ts is what remains
	if (input.event === 'closing') return {};
	// stop: one reminder per code change, never twice for the same one
	if (input.stopActive) {
		// The turn ends after a reminder was already answered. Nothing is said twice, but a turn that ends with edits no record
		// covers is noted, so the Not recorded badge can tell a session that left work from one still working
		// Only after an earlier reminder: a first Stop that some other hook continued still earns its own reminder later
		if (s.codeEditsSinceRecord > 0 && s.claimedItemId && s.remindedAt && !s.waiting)
			await run(ctx, (tx) =>
				tx
					.update(session)
					.set({ remindedAt: sql`now()` })
					.where(eq(session.id, s.id))
			);
		return {};
	}
	const mine = await claimedItem(ctx, s);
	if (s.waiting) {
		return { waiting: formatWaitingBlocker(s.waiting, mine?.ref ?? null) };
	}
	const changed =
		!!s.codeTouchedAt && !(s.remindedAt && s.codeTouchedAt.getTime() <= s.remindedAt.getTime());
	let block: string | null = null;
	if (changed && s.codeTouchedAt) {
		// A session that was told to work on no item (a close released it, or "none" was said) is not asked again
		if (!mine && s.askedAt) return {};
		if (!mine) {
			block =
				'Code changed in this session, but it works on no item. If the work belongs to an item, call work_start with it and record the finished steps with step_done. If it belongs to none, say so and carry on.';
		} else if (!(CLOSING_STATUSES as string[]).includes(mine.status)) {
			const recorded = s.lastRecordAt && s.lastRecordAt.getTime() >= s.codeTouchedAt.getTime();
			if (!recorded) {
				// Name the steps still open in the claimed phase (or the item), so the agent sees which ones to record
				const open = await openStepKeys(ctx, mine.id, s.claimedPhase, 8);
				const named = open.length
					? ` Steps still open: ${open.join(', ')}.`
					: ' No step is open in this phase: call work_stop when the work is finished, so the Running badge clears.';
				block = `Code changed after the last record on ${mine.ref}. Record progress with step_done for the steps you finished before you end the turn, or add one log line saying what changed.${named}`;
			}
		}
	}
	// Mid build with steps still open: one reminder per record, so an agent does not end its turn early (it may still wait for the user)
	if (!block) block = await openStepsReminder(ctx, s, mine);
	if (!block) return {};
	await run(ctx, async (tx) => {
		await tx
			.update(session)
			.set({ remindedAt: sql`now()` })
			.where(eq(session.id, s.id));
		await logSessionEvent(tx, {
			orgId: ctx.orgId,
			sessionId: s.id,
			itemId: mine?.id ?? null,
			tool: s.tool,
			kind: 'stop_reminder',
			detail: mine ? undefined : 'no item'
		});
	});
	return { block };
}
