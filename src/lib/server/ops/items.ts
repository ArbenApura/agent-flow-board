// ITEM VERBS: CREATE, READ, LIST, UPDATE, TRASH AND RESTORE (SPEC 5)

// IMPORTED DEP-TYPES
import type { SQL } from 'drizzle-orm';
// IMPORTED TYPES
import type { Tx } from '../db/client';
import type { Ctx } from './context';
// IMPORTED DEP-MODULES
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
// IMPORTED MODULES
import { allocateItemNumber } from '../db/numbering';
import { RefSuffixesTaken, freeRefs, insertItemWithFreshRef } from '../db/flowId';
import { recalcItem } from '../db/calc';
import { appendEvent } from '../db/events';
import { syncMockupsOfItem } from '../db/mockupSync';
import { decision, item, itemAlias, member, phase, section, step, task, user } from '../db/schema';
import { tabNameSchema } from '../db/zod';
import { tabNameFromTitle } from '../../shared/tabName';
import { OpError, idempotent, rateLimit, requireCap, requireOrgMember, run } from './context';
import { enforcePlanRules } from './planRules';
import { loadReviewChips, loadReviewMarks, shapeMark } from './reviews';
import { canSeeItem, findItem, findProject, visibleItemSql } from './resolve';
import { releaseOthersClaimsOn, requireCloseConfirmation } from './tracking';

// -- TYPES -- //

export type ItemRow = typeof item.$inferSelect;

// -- CONSTANTS -- //

/** Where an item goes when its creator names no stream or scope, and what project_rules reports for a project with none set. */
export const DEFAULT_STREAM = 'features';
export const DEFAULT_SCOPE = 'core';
/** An item with the same title as one made this recently in the project is refused as a likely duplicate. */
export const DUPLICATE_TITLE_WINDOW_MS = 10 * 60_000;

const stepIn = z.object({
	key: z
		.string()
		// The same rule as step_done, step_update and plan_add_steps, so a step saved here can always be recorded later
		.regex(
			/^[0-9A-Za-z]+\.[0-9]+[a-z]?$/,
			'A step key looks like 1.1: the phase key, a dot and the step number'
		)
		.optional(),
	text: z.string().min(1).max(2000),
	files: z.array(z.string().trim().min(1).max(300)).max(50).optional()
});
const phaseIn = z.object({
	key: z
		.string()
		.min(1)
		.max(12)
		.regex(/^[0-9A-Za-z]+$/),
	title: z.string().min(1).max(200),
	steps: z.array(stepIn).max(200).default([])
});

/** The plan of an item as an agent or person writes it when creating it. */
export const createItemInput = z.object({
	project: z.string().min(1),
	title: z.string().min(3).max(200),
	tabName: tabNameSchema.nullish(),
	stream: z.string().min(1).max(40).default(DEFAULT_STREAM),
	scope: z.string().min(1).max(40).default(DEFAULT_SCOPE),
	visibility: z.enum(['public', 'private']).default('public'),
	branchNote: z.string().max(500).nullish(),
	assigneeId: z.string().nullish(),
	/** The reference of the master plan this one is a child of (one level only, same project). */
	parent: z.string().min(1).max(80).nullish(),
	phases: z.array(phaseIn).max(60).default([]),
	aliases: z.array(z.string().min(2).max(80)).max(10).default([]),
	sections: z
		.array(
			z.object({
				slug: z
					.string()
					.regex(/^[a-z0-9-]+$/)
					.max(40),
				title: z.string().min(1).max(120),
				body: z.string().max(200_000).default('')
			})
		)
		.max(30)
		.default([])
});
export type CreateItemInput = z.input<typeof createItemInput>;

export const updateItemInput = z.object({
	item: z.string().min(1),
	expectVersion: z.number().int().optional(),
	title: z.string().min(3).max(200).optional(),
	tabName: tabNameSchema.nullable().optional(),
	stream: z.string().min(1).max(40).optional(),
	scope: z.string().min(1).max(40).optional(),
	visibility: z.enum(['public', 'private']).optional(),
	branchNote: z.string().max(500).nullable().optional(),
	assigneeId: z.string().nullable().optional(),
	reviewerId: z.string().nullable().optional(),
	/** A master's reference to make this plan its child, or null to make it a plan of its own again. */
	parent: z.string().min(1).max(80).nullable().optional()
});

const PATCHABLE = [
	'title',
	'tabName',
	'stream',
	'scope',
	'visibility',
	'branchNote',
	'assigneeId',
	'reviewerId'
] as const;
/** What a signed in person may send in an item patch; the other fields are an agent's (AFB-20261210-1221). */
const PERSON_PATCHABLE = new Set([
	'item',
	'expectVersion',
	'title',
	'visibility',
	'assigneeId',
	'reviewerId'
]);

/**
 * A person with the session cookie renames, shares and assigns a plan; the rest of it is written by agents
 * (AFB-20261210-1221). Called by the REST door, where a cookie caller is a person. Refused whole, never stripped, so a
 * caller never believes a field was saved.
 */
export function assertPersonItemPatch(ctx: Ctx, raw: Record<string, unknown>) {
	if (ctx.actor.kind !== 'person') return;
	const field = Object.keys(raw).find((k) => !PERSON_PATCHABLE.has(k) && raw[k] !== undefined);
	if (field)
		throw new OpError(
			'FORBIDDEN',
			`A person can change the title, visibility, assignee and reviewer of a plan. Ask your agent to change ${field}.`
		);
}

// -- FUNCTIONS -- //

export { canSeeItem };

const refsExhausted = () =>
	new OpError('CONFLICT', 'Every suffix for this minute is taken. Wait a minute and retry.');

/**
 * The first alias that equals, in any case, one of the references this item may take (the first free one, or a later one if a
 * concurrent create wins the first) or the reference of an item of the org.
 */
async function aliasClash(
	tx: Tx,
	orgId: string,
	aliases: string[],
	ownRefs: string[]
): Promise<string | null> {
	if (!aliases.length) return null;
	const mine = new Set(ownRefs.map((r) => r.toUpperCase()));
	const own = aliases.find((a) => mine.has(a.toUpperCase()));
	if (own) return own;
	const upper = aliases.map((a) => a.toUpperCase());
	const [hit] = await tx
		.select({ ref: item.ref })
		.from(item)
		.where(and(eq(item.orgId, orgId), inArray(sql`upper(${item.ref})`, upper)))
		.limit(1);
	return hit ? (aliases.find((a) => a.toUpperCase() === hit.ref.toUpperCase()) ?? hit.ref) : null;
}

/**
 * Finds the master a plan is to become a child of, locks its row and gives the next child number under it. Plans nest one level
 * only and inside one project: a child cannot be a master, a master cannot become a child, and a plan cannot be its own master.
 * A master the caller cannot see answers NOT_FOUND from findItem like any hidden item. The master's row lock serialises two
 * children being added at once, so the numbers never clash (the numbering counts trashed children too, so a number is never reused).
 */
async function linkToMaster(
	tx: Tx,
	ctx: Ctx,
	projectId: string,
	parentRef: string,
	selfId: string | null
) {
	const master = await findItem(tx, ctx, parentRef, { lock: true });
	if (master.projectId !== projectId)
		throw new OpError(
			'INVALID',
			`${master.ref} is in another project, so it cannot be a master here.`
		);
	if (selfId && master.id === selfId)
		throw new OpError('INVALID', 'A plan cannot be its own master.');
	if (master.parentId)
		throw new OpError(
			'INVALID',
			`${master.ref} is itself a child plan, so it cannot be a master. Plans nest one level only: use its own master instead.`
		);
	if (selfId) {
		const [kid] = await tx
			.select({ ref: item.ref })
			.from(item)
			// Trashed children count too: one that is restored later would otherwise sit under a master that is itself a child
			.where(eq(item.parentId, selfId))
			.limit(1);
		if (kid)
			throw new OpError(
				'INVALID',
				'This plan is a master with child plans of its own (a trashed one counts), so it cannot become a child. Move or release its children first.'
			);
	}
	const [{ next }] = await tx
		.select({ next: sql<number>`coalesce(max(${item.childNo}), 0)::int + 1` })
		.from(item)
		.where(eq(item.parentId, master.id));
	return { master, childNo: next };
}

/** Everything an event needs to say who acted. */
export function actorFields(ctx: Ctx) {
	return {
		actorUserId: ctx.actor.userId,
		actorLabel: ctx.actor.label ?? null,
		tool: ctx.actor.tool ?? null,
		tokenId: ctx.actor.tokenId ?? null,
		sessionId: ctx.actor.sessionId ?? null,
		requestId: ctx.requestId ?? null
	};
}

/** Bumps the optimistic version and checks it against what the caller read (L16). */
export function checkVersion(
	current: { version: number; updatedAt: Date },
	expected: number | undefined
) {
	if (expected !== undefined && expected !== current.version) {
		throw new OpError(
			'STALE_VERSION',
			'This was changed by someone else since you opened it. Reload to see the newer version.',
			{
				currentVersion: current.version,
				expectedVersion: expected,
				changedAt: current.updatedAt.toISOString()
			}
		);
	}
}

/**
 * Creates an item. Its reference is the project key and the creation minute in UTC (HAPR-20261017-0950, -b when the minute is taken).
 * `now` is for tests that fix the clock; it is not part of the input, so a caller of the API cannot set it.
 */
export async function createItem(ctx: Ctx, raw: CreateItemInput, options: { now?: Date } = {}) {
	const input = createItemInput.parse(raw);
	return run(ctx, async (tx) =>
		idempotent(ctx, tx, async () => {
			const proj = await findProject(tx, ctx, input.project);
			await requireCap(tx, ctx, 'write', proj.id);
			await rateLimit(tx, ctx, 'write');
			await rateLimit(tx, ctx, 'create');
			await requireOrgMember(tx, ctx, input.assigneeId);
			// The project's own plan rules (forbidden wording) refuse the plan before anything is written
			await enforcePlanRules(tx, proj.id, {
				texts: [
					input.title,
					...input.phases.flatMap((p) => [p.title, ...p.steps.map((x) => x.text)])
				]
			});
			// The window is measured on the real clock because created_at comes from the database, not from options.now.
			// An agent that creates the same title again soon after is almost always retrying a write that failed, so it is refused.
			// A person in the web app may name two items alike on purpose, so only calls that come from a tool are checked
			const [twin] = ctx.actor.tool
				? await tx
						.select({ ref: item.ref })
						.from(item)
						.where(
							and(
								eq(item.projectId, proj.id),
								isNull(item.deletedAt),
								// A private item the caller cannot see neither blocks nor is named in the refusal
								visibleItemSql(ctx.actor.userId),
								sql`lower(btrim(${item.title})) = lower(btrim(${input.title}))`,
								gt(item.createdAt, new Date(Date.now() - DUPLICATE_TITLE_WINDOW_MS))
							)
						)
						.limit(1)
				: [];
			if (twin)
				throw new OpError(
					'CONFLICT',
					`${twin.ref} already has this title and was created in the last ${DUPLICATE_TITLE_WINDOW_MS / 60_000} minutes. Continue that item, or give the new one a different title.`,
					{ existingRef: twin.ref }
				);
			// The master is locked before anything is numbered, so two children made at once get two numbers
			const link = input.parent ? await linkToMaster(tx, ctx, proj.id, input.parent, null) : null;
			const { number } = await allocateItemNumber(tx, ctx.orgId, proj.id);
			const candidates = await freeRefs(tx, ctx.orgId, proj.key, options.now ?? new Date());
			if (!candidates.length) throw refsExhausted();
			// An alias that equals the reference of an item would be shadowed by it, so it is refused
			const clash = await aliasClash(tx, ctx.orgId, input.aliases, candidates);
			if (clash)
				throw new OpError(
					'INVALID',
					`"${clash}" is already the reference of an item, so it cannot be an alias.`
				);
			let created: ItemRow;
			try {
				created = await insertItemWithFreshRef(tx, candidates, {
					orgId: ctx.orgId,
					projectId: proj.id,
					number,
					title: input.title,
					tabName: input.tabName ?? tabNameFromTitle(input.title),
					stream: input.stream,
					scope: input.scope,
					visibility: input.visibility,
					branchNote: input.branchNote ?? null,
					assigneeId: input.assigneeId ?? null,
					parentId: link?.master.id ?? null,
					childNo: link?.childNo ?? null,
					createdBy: ctx.actor.userId
				});
			} catch (error) {
				if (error instanceof RefSuffixesTaken) throw refsExhausted();
				throw error;
			}
			const ref = created.ref;
			let position = 0;
			for (const p of input.phases) {
				const [ph] = await tx
					.insert(phase)
					.values({
						orgId: ctx.orgId,
						projectId: proj.id,
						itemId: created.id,
						key: p.key,
						title: p.title,
						position: ++position
					})
					.returning();
				let n = 0;
				for (const s of p.steps) {
					n++;
					await tx.insert(step).values({
						orgId: ctx.orgId,
						projectId: proj.id,
						itemId: created.id,
						phaseId: ph.id,
						key: s.key ?? `${p.key}.${n}`,
						text: s.text,
						files: s.files ?? [],
						position: n
					});
				}
			}
			for (const s of input.sections)
				await tx.insert(section).values({
					orgId: ctx.orgId,
					projectId: proj.id,
					itemId: created.id,
					slug: s.slug,
					title: s.title,
					body: s.body
				});
			for (const a of input.aliases)
				await tx
					.insert(itemAlias)
					.values({ orgId: ctx.orgId, projectId: proj.id, itemId: created.id, alias: a });
			const calc = await recalcItem(tx, created.id);
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: proj.id,
				itemId: created.id,
				...actorFields(ctx),
				verb: 'item.create',
				targetType: 'item',
				targetId: created.id,
				after: { title: created.title, ref, ...(link ? { parent: link.master.ref } : {}) }
			});
			return { item: calc.item, ref, id: created.id };
		})
	);
}

export type ItemDetail = Awaited<ReturnType<typeof loadDetail>>;

/**
 * Who made the item, as a name only: no id and no email leave here. The name is read through the org's own members, so a
 * person who left the org, or an item with no creator (a system write), gives null.
 */
async function loadCreator(tx: Tx, orgId: string, it: ItemRow): Promise<{ name: string } | null> {
	if (!it.createdBy) return null;
	const [c] = await tx
		.select({ name: user.name })
		.from(member)
		.innerJoin(user, eq(user.id, member.userId))
		.where(and(eq(member.orgId, orgId), eq(member.userId, it.createdBy)));
	return c ? { name: c.name } : null;
}

async function loadDetail(tx: Tx, ctx: Ctx, it: ItemRow) {
	const phases = await tx
		.select()
		.from(phase)
		.where(eq(phase.itemId, it.id))
		.orderBy(asc(phase.position));
	const steps = await tx
		.select()
		.from(step)
		.where(eq(step.itemId, it.id))
		.orderBy(asc(step.position));
	const decisions = await tx
		.select()
		.from(decision)
		.where(eq(decision.itemId, it.id))
		.orderBy(asc(decision.kind), asc(decision.number));
	const sections = await tx
		.select()
		.from(section)
		.where(eq(section.itemId, it.id))
		.orderBy(asc(section.position));
	const family = await loadFamily(tx, ctx, [it]);
	const reviews = (await loadReviewMarks(tx, ctx, [it.id])).get(it.id) ?? [];
	return {
		item: it,
		/** The reviews that ran, each with its state (AFB-20261128-1233). The summary is agent-written and marked untrusted. */
		reviews: reviews.map(shapeMark),
		creator: await loadCreator(tx, ctx.orgId, it),
		/** Only the person who made the item may change who sees it, so the page asks the server and never compares ids. */
		canSetVisibility: !!ctx.actor?.userId && it.createdBy === ctx.actor.userId,
		phases: phases.map((p) => ({ ...p, steps: steps.filter((s) => s.phaseId === p.id) })),
		decisions,
		sections,
		/** The child plans of this item when it is a master, and its master when it is a child. */
		family,
		/** The child plans of this item's master, in order, when it is a child: the page links to the one before and the one after. */
		siblings:
			it.parentId && family.parents[it.id]
				? ((await loadKids(tx, ctx.actor.userId, [it.parentId]))[it.parentId] ?? [])
				: []
	};
}

/** One item with its phases, steps, checks, decisions and sections. Private items answer NOT_FOUND to people who may not see them. */
export async function getItem(ctx: Ctx, nameOrId: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, nameOrId);
		const { role } = await requireCap(tx, ctx, 'read', it.projectId);
		if (!canSeeItem(role, it, ctx.actor.userId))
			throw new OpError('NOT_FOUND', `No item named "${nameOrId}".`);
		return loadDetail(tx, ctx, it);
	});
}

/**
 * One item as getItem reads it, with `asOf`: the database's own clock in the same transaction (AFB-20261210-1641). A later
 * read passes it back as `since` to learn only what changed (see changesSince), so it is never taken from the app's clock.
 */
export async function getItemAsOf(ctx: Ctx, nameOrId: string) {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, nameOrId);
		const { role } = await requireCap(tx, ctx, 'read', it.projectId);
		if (!canSeeItem(role, it, ctx.actor.userId))
			throw new OpError('NOT_FOUND', `No item named "${nameOrId}".`);
		const detail = await loadDetail(tx, ctx, it);
		const res = await tx.execute(sql`select now() as now`);
		const now = (res as unknown as { rows: { now: string | Date }[] }).rows[0]?.now;
		return { detail, asOf: new Date(now ?? Date.now()).toISOString() };
	});
}

/**
 * How far before `since` a change still counts. A row's updated_at is the time its transaction began, so a write that began
 * before an `asOf` and committed after it carries an earlier time; reading back this far shows it. A repeat is harmless.
 */
export const SINCE_OVERLAP_MS = 2 * 60 * 1000;

/**
 * The parts of an item changed since a moment (minus the overlap), with the current keys of its sections, decisions and steps
 * so a removal shows by comparing them. Pure: the files come from the caller's role-filtered list.
 */
export function changesSince(
	d: ItemDetail,
	since: Date,
	files: {
		id: string;
		filename: string;
		kind: string;
		mime: string;
		size: number;
		createdAt: Date;
	}[]
) {
	const cutoff = new Date(since.getTime() - SINCE_OVERLAP_MS);
	const after = (t: Date | string | null | undefined) => !!t && new Date(t) > cutoff;
	const steps = d.phases.flatMap((p) => p.steps.map((s) => ({ ...s, phase: p.key })));
	return {
		from: cutoff.toISOString(),
		phases: d.phases
			.filter((p) => after(p.updatedAt))
			.map((p) => ({ key: p.key, title: p.title, updatedAt: p.updatedAt })),
		sections: d.sections
			.filter((s) => after(s.updatedAt))
			.map((s) => ({ slug: s.slug, title: s.title, chars: s.body.length, updatedAt: s.updatedAt })),
		decisions: d.decisions
			.filter((x) => after(x.updatedAt))
			.map((x) => ({ key: `${x.kind}-${x.number}`, title: x.title, updatedAt: x.updatedAt })),
		steps: steps
			.filter((s) => after(s.updatedAt))
			.map((s) => ({ key: s.key, phase: s.phase, state: s.state, updatedAt: s.updatedAt })),
		files: files
			.filter((f) => after(f.createdAt))
			.map((f) => ({
				id: f.id,
				filename: f.filename,
				kind: f.kind,
				mime: f.mime,
				size: f.size,
				at: f.createdAt
			})),
		keys: {
			sections: d.sections.map((s) => s.slug),
			decisions: d.decisions.map((x) => `${x.kind}-${x.number}`),
			steps: steps.map((s) => s.key)
		}
	};
}

export const listItemsInput = z.object({
	project: z.string().min(1),
	status: z
		.array(z.enum(['PLANNED', 'IN PROGRESS', 'IN REVIEW', 'ON HOLD', 'COMPLETED', 'REMOVED']))
		.optional(),
	stream: z.string().max(40).optional(),
	scope: z.string().max(40).optional(),
	/** Matches a reference prefix or words of the title, for the registry filter box. */
	q: z.string().max(100).optional(),
	/** Who made the item: `me`, `others` (everyone but the caller, imported items included) or user ids separated by commas. */
	by: z
		.string()
		.trim()
		.max(1000)
		// More names than the filter holds is refused, never cut short, so a list never looks complete when it is not
		.refine((v) => v.split(',').length <= MAX_BY_PEOPLE, 'Name at most 20 people in by')
		.optional(),
	/** `me` or a user id: items assigned to that person. */
	assignee: z.string().trim().max(100).optional(),
	/** `me` or a user id: items in review that wait for that person. */
	reviewer: z.string().trim().max(100).optional(),
	/** The item number to continue from (keyset paging, so page 200 costs the same as page 1). */
	cursor: z.number().int().optional(),
	order: z.enum(['asc', 'desc']).default('desc'),
	/** 'activity' puts the most recently touched first (newest only, the cursor is still the last item's number). */
	sort: z.enum(['number', 'activity']).default('number'),
	limit: z.number().int().min(1).max(200).default(50),
	trashed: z.boolean().default(false),
	/** hide leaves out child plans whose master the caller can see (the board folds them into the master); show lists every plan. */
	children: z.enum(['show', 'hide']).default('show'),
	/** Only plans changed at or after this moment (the Completed column of the board shows recent plans first). */
	changedSince: z.coerce.date().optional(),
	/** Adds `family` to the answer: the child plans of each master on the page and the master of each child on it. */
	family: z.boolean().default(false),
	/** Adds `reviews` to the answer: the kind and state of each review that ran, by plan id (AFB-20261128-1233). */
	reviews: z.boolean().default(false)
});

const escapeLike = (v: string) => v.replace(/[\\%_]/g, '\\$&');

/** The most people one `by` filter may name. */
const MAX_BY_PEOPLE = 20;

/**
 * The filters that name a person, as SQL. `me` is the live caller and never a value the client sends. A person filter only
 * narrows the list: it is combined with visibleItemSql by the caller, so a private item never appears through it.
 */
export function personFilters(
	input: { by?: string; assignee?: string; reviewer?: string },
	userId: string
) {
	const by = input.by?.trim();
	let made: SQL | undefined;
	if (by === 'me') made = eq(item.createdBy, userId);
	// Items with no creator (imported ones) belong to other people, so "Others" and "Mine" never overlap or leave a gap
	else if (by === 'others') made = sql`${item.createdBy} is distinct from ${userId}`;
	else if (by) {
		const ids = [
			...new Set(
				by
					.split(',')
					.map((v) => v.trim())
					.filter(Boolean)
					.map((v) => (v === 'me' ? userId : v))
			)
		].slice(0, MAX_BY_PEOPLE);
		// A filter that names nobody matches nothing, so a caller who built an empty list never gets everything back
		made = ids.length ? inArray(item.createdBy, ids) : sql`false`;
	}
	const assignee = input.assignee?.trim();
	const reviewer = input.reviewer?.trim();
	return [
		made,
		assignee ? eq(item.assigneeId, assignee === 'me' ? userId : assignee) : undefined,
		// An item waits for a reviewer only while it is in review
		reviewer
			? and(
					eq(item.reviewerId, reviewer === 'me' ? userId : reviewer),
					eq(item.status, 'IN REVIEW')
				)
			: undefined
	];
}

/** A child plan of a master, as a master card and the Children tab show it. */
export type KidSummary = {
	id: string;
	ref: string;
	title: string;
	status: string;
	percent: number;
	doneSteps: number;
	totalSteps: number;
	childNo: number;
};
/** The master of a child plan: its reference and title, this plan's number and how many children the master has. */
export type ParentSummary = { ref: string; title: string; childNo: number; childTotal: number };
// childTotal is the highest child number of the master, so it is never below this plan's own number
export type Family = {
	/** By master id: its visible child plans in order. */
	kids: Record<string, KidSummary[]>;
	/** By child id: its master, left out when the caller cannot see the master. */
	parents: Record<string, ParentSummary>;
};

/** A plan that is a child of a master the caller can see. Children of a hidden or trashed master count as plans of their own. */
const visibleChildSql = (userId: string) =>
	sql`(${item.parentId} is not null and exists (select 1 from item p where p.id = ${item.parentId} and p.deleted_at is null and (p.visibility = 'public' or p.created_by = ${userId})))`;

/** The visible, untrashed child plans of the given masters, by master id, in child order. One query. */
export async function loadKids(
	tx: Tx,
	userId: string,
	masterIds: string[]
): Promise<Record<string, KidSummary[]>> {
	const kids: Record<string, KidSummary[]> = {};
	if (!masterIds.length) return kids;
	const kidRows = await tx
		.select({
			id: item.id,
			parentId: item.parentId,
			ref: item.ref,
			title: item.title,
			status: item.status,
			percent: item.percent,
			doneSteps: item.doneSteps,
			totalSteps: item.totalSteps,
			childNo: item.childNo
		})
		.from(item)
		.where(and(inArray(item.parentId, masterIds), isNull(item.deletedAt), visibleItemSql(userId)))
		.orderBy(asc(item.childNo));
	for (const k of kidRows) {
		if (!k.parentId || k.childNo === null) continue;
		(kids[k.parentId] ??= []).push({ ...k, childNo: k.childNo });
	}
	return kids;
}

/**
 * The family of one page of items in three queries, whatever the page size (no query per row): the visible child plans of the
 * masters on the page, the masters of the children on it, and how many children each of those masters has.
 */
export async function loadFamily(tx: Tx, ctx: Ctx, rows: ItemRow[]): Promise<Family> {
	const userId = ctx.actor.userId;
	const parents: Record<string, ParentSummary> = {};
	if (!rows.length) return { kids: {}, parents };
	const kids = await loadKids(
		tx,
		userId,
		rows.map((r) => r.id)
	);
	const parentIds = [...new Set(rows.flatMap((r) => (r.parentId ? [r.parentId] : [])))];
	if (!parentIds.length) return { kids, parents };
	const masters = await tx
		.select({ id: item.id, ref: item.ref, title: item.title })
		.from(item)
		.where(and(inArray(item.id, parentIds), isNull(item.deletedAt), visibleItemSql(userId)));
	const totals = masters.length
		? await tx
				// The highest child number, not the count: a number is kept while its child is trashed, so "Child 3 of 3" never reads "of 2"
				.select({ parentId: item.parentId, n: sql<number>`coalesce(max(${item.childNo}), 0)::int` })
				.from(item)
				.where(
					and(
						inArray(
							item.parentId,
							masters.map((m) => m.id)
						),
						isNull(item.deletedAt),
						visibleItemSql(userId)
					)
				)
				.groupBy(item.parentId)
		: [];
	const total = new Map(totals.map((t) => [t.parentId, t.n]));
	for (const r of rows) {
		const m = masters.find((x) => x.id === r.parentId);
		if (m && r.childNo !== null)
			parents[r.id] = {
				ref: m.ref,
				title: m.title,
				childNo: r.childNo,
				childTotal: total.get(m.id) ?? 1
			};
	}
	return { kids, parents };
}

/** A page of items, newest first by default, by keyset. Items the caller may not see are left out. */
export async function listItems(ctx: Ctx, raw: z.input<typeof listItemsInput>) {
	const input = listItemsInput.parse(raw);
	return run(ctx, async (tx) => {
		const proj = await findProject(tx, ctx, input.project);
		await requireCap(tx, ctx, 'read', proj.id);
		const filter = and(
			eq(item.projectId, proj.id),
			input.trashed ? isNotNull(item.deletedAt) : isNull(item.deletedAt),
			input.status?.length ? inArray(item.status, input.status) : undefined,
			input.stream ? eq(item.stream, input.stream) : undefined,
			input.scope ? eq(item.scope, input.scope) : undefined,
			input.q?.trim()
				? sql`(${item.ref} ilike ${escapeLike(input.q.trim()) + '%'} or ${item.title} ilike ${'%' + escapeLike(input.q.trim()) + '%'} or exists (select 1 from item_alias a where a.item_id = ${item.id} and a.alias ilike ${escapeLike(input.q.trim()) + '%'}))`
				: undefined,
			...personFilters(input, ctx.actor.userId),
			input.children === 'hide' ? sql`not ${visibleChildSql(ctx.actor.userId)}` : undefined,
			input.changedSince ? gte(item.lastActivityAt, input.changedSince) : undefined,
			visibleItemSql(ctx.actor.userId)
		);
		const where = and(
			filter,
			input.cursor === undefined
				? undefined
				: input.sort === 'activity'
					? // Rows after the cursor item in (last activity, number) order, read from the cursor item itself
						sql`(${item.lastActivityAt}, ${item.number}) < (select c.last_activity_at, c.number from item c where c.project_id = ${proj.id} and c.number = ${input.cursor})`
					: input.order === 'desc'
						? lt(item.number, input.cursor)
						: gt(item.number, input.cursor)
		);
		// The first page also says how many items match, so a list can size its scroll bar before the rest is loaded
		const total =
			input.cursor === undefined
				? (
						await tx
							.select({ n: sql<number>`count(*)::int` })
							.from(item)
							.where(filter)
					)[0].n
				: undefined;
		const rows = await tx
			.select()
			.from(item)
			.where(where)
			.orderBy(
				...(input.sort === 'activity'
					? [desc(item.lastActivityAt), desc(item.number)]
					: [input.order === 'desc' ? desc(item.number) : asc(item.number)])
			)
			.limit(input.limit + 1);
		const page = rows.slice(0, input.limit);
		return {
			items: page,
			nextCursor: rows.length > input.limit ? page[page.length - 1].number : null,
			...(total !== undefined ? { total } : {}),
			...(input.family ? { family: await loadFamily(tx, ctx, page) } : {}),
			...(input.reviews ? { reviews: await loadReviewChips(tx, ctx, page) } : {})
		};
	});
}

export async function updateItem(ctx: Ctx, raw: z.input<typeof updateItemInput>) {
	const input = updateItemInput.parse(raw);
	return run(ctx, async (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, input.item, { lock: true });
			await requireCap(tx, ctx, 'write', it.projectId);
			// Who may see an item is the creator's to change, so a patch that carries a different visibility is refused whole
			if (
				input.visibility !== undefined &&
				input.visibility !== it.visibility &&
				it.createdBy !== ctx.actor.userId
			)
				throw new OpError(
					'FORBIDDEN',
					'Only the person who created this item can make it private or public.'
				);
			await rateLimit(tx, ctx, 'write');
			checkVersion(it, input.expectVersion);
			const before: Record<string, unknown> = {};
			const after: Record<string, unknown> = {};
			for (const k of PATCHABLE) {
				const v = input[k];
				if (v !== undefined && v !== it[k]) {
					before[k] = it[k];
					after[k] = v;
				}
			}
			// A new master (or none) for this plan. The master is locked and checked, and the plan gets the next number under it
			let linkedTo: string | null | undefined;
			if (input.parent !== undefined) {
				if (input.parent === null) {
					if (it.parentId) {
						before.parentId = it.parentId;
						before.childNo = it.childNo;
						after.parentId = null;
						after.childNo = null;
						linkedTo = null;
					}
				} else {
					const link = await linkToMaster(tx, ctx, it.projectId, input.parent, it.id);
					if (link.master.id !== it.parentId) {
						before.parentId = it.parentId;
						before.childNo = it.childNo;
						after.parentId = link.master.id;
						after.childNo = link.childNo;
						linkedTo = link.master.ref;
					}
				}
			}
			if (Object.keys(after).length === 0) return { item: it, changed: false };
			await requireOrgMember(tx, ctx, after.assigneeId as string | null | undefined);
			await requireOrgMember(tx, ctx, after.reviewerId as string | null | undefined);
			const [updated] = await tx
				.update(item)
				.set({
					...after,
					updatedAt: sql`now()`,
					lastActivityAt: sql`now()`,
					version: sql`${item.version} + 1`
				})
				.where(eq(item.id, it.id))
				.returning();
			// Other people's sessions that were working on the item lose the claim the moment it turns private
			if (after.visibility === 'private')
				await releaseOthersClaimsOn(tx, ctx, updated, it.createdBy);
			// Its mockups take the same visibility, and a private plan turns their public links off
			if (after.visibility)
				await syncMockupsOfItem(tx, it.id, {
					visibility: after.visibility as 'public' | 'private'
				});
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: it.projectId,
				itemId: it.id,
				...actorFields(ctx),
				verb: 'item.update',
				targetType: 'item',
				targetId: it.id,
				before: before as never,
				after: (linkedTo ? { ...after, parent: linkedTo } : after) as never,
				// An undo would write the old master and number straight back without the checks above, so a link change is not undoable
				...(linkedTo !== undefined ? { undoable: false } : {})
			});
			return { item: updated, changed: true };
		})
	);
}

/** Moves an item to the trash for 30 days. Nothing is lost, and the event can be undone. */
export async function trashItem(
	ctx: Ctx,
	nameOrId: string,
	expectVersion?: number,
	confirmed?: boolean
) {
	return run(ctx, async (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, nameOrId, { lock: true });
			await requireCap(tx, ctx, 'delete', it.projectId);
			await rateLimit(tx, ctx, 'write');
			checkVersion(it, expectVersion);
			// An agent trashing an item its session is not bound to is asked first, like a close
			await requireCloseConfirmation(tx, ctx, it, confirmed);
			// The child plans of a trashed master become plans of their own again (they stay, they are never trashed with it)
			const released = await tx
				.select({ id: item.id, projectId: item.projectId, childNo: item.childNo })
				.from(item)
				.where(eq(item.parentId, it.id))
				.for('update');
			if (released.length) {
				await tx
					.update(item)
					.set({ parentId: null, childNo: null, version: sql`${item.version} + 1` })
					.where(eq(item.parentId, it.id));
				for (const k of released)
					await appendEvent(tx, {
						orgId: ctx.orgId,
						projectId: k.projectId,
						itemId: k.id,
						...actorFields(ctx),
						verb: 'item.update',
						targetType: 'item',
						targetId: k.id,
						before: { parentId: it.id, childNo: k.childNo } as never,
						after: {
							parentId: null,
							childNo: null,
							note: `Its master ${it.ref} was trashed`
						} as never,
						undoable: false
					});
			}
			await tx
				.update(item)
				.set({
					deletedAt: sql`now()`,
					deletedBy: ctx.actor.userId,
					version: sql`${item.version} + 1`
				})
				.where(eq(item.id, it.id));
			await syncMockupsOfItem(tx, it.id, { trashed: true });
			await tx
				.update(task)
				.set({ linkedItemIds: sql`array_remove(${task.linkedItemIds}, ${it.id}::uuid)` })
				.where(sql`${it.id}::uuid = any(${task.linkedItemIds})`);
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: it.projectId,
				itemId: it.id,
				...actorFields(ctx),
				verb: 'item.delete',
				targetType: 'item',
				targetId: it.id,
				before: { title: it.title }
			});
			return {
				id: it.id,
				ref: it.ref,
				trashed: true,
				...(released.length ? { releasedChildren: released.length } : {})
			};
		})
	);
}

export async function restoreItem(ctx: Ctx, nameOrId: string) {
	return run(ctx, async (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, nameOrId, { lock: true, includeTrashed: true });
			await requireCap(tx, ctx, 'delete', it.projectId);
			if (!it.deletedAt) return { id: it.id, ref: it.ref, restored: false };
			// A child restored under a master that is trashed, or that has become a child itself, is a plan of its own again
			let unlink = false;
			if (it.parentId) {
				const [master] = await tx
					.select({ deletedAt: item.deletedAt, parentId: item.parentId })
					.from(item)
					.where(eq(item.id, it.parentId));
				unlink = !master || master.deletedAt !== null || master.parentId !== null;
			}
			await tx
				.update(item)
				.set({
					deletedAt: null,
					deletedBy: null,
					...(unlink ? { parentId: null, childNo: null } : {}),
					version: sql`${item.version} + 1`
				})
				.where(eq(item.id, it.id));
			await appendEvent(tx, {
				orgId: ctx.orgId,
				projectId: it.projectId,
				itemId: it.id,
				...actorFields(ctx),
				verb: 'item.restore',
				targetType: 'item',
				targetId: it.id,
				undoable: false
			});
			return { id: it.id, ref: it.ref, restored: true };
		})
	);
}
