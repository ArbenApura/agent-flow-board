// READ VERBS BUILT FOR THE BOARD PAGES: ONE CALL PER PAGE, COUNTS FROM THE DATABASE, NOTHING THE VIEWER MAY NOT SEE (SPEC 11, 12)
// They sit in the operations layer so the web app, REST and MCP read the same rules. Private items are left out of every
// count, list and search hit for people who may not see them.

// IMPORTED TYPES
import type { Running } from '../../board/rows';
import type { Ctx } from './context';
import type { Role } from '../orgs/roles';
// IMPORTED DEP-MODULES
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
// IMPORTED MODULES
import {
	event,
	item,
	member,
	mockup,
	mockupRead,
	mockupVersion,
	note,
	project,
	projectCols,
	projectLogoV,
	projectMember,
	session,
	step,
	task,
	user,
	userPictureV
} from '../db/schema';
import { canonicalTool } from '../../shared/tool';
import { searchAll } from '../db/search';
import { listMembers } from '../orgs/orgs';
import { effectiveProjectRole } from '../orgs/roles';
import { OpError, effectiveCaps, projectAllowed, requireCap, run } from './context';
import { countAttachments, listAttachments } from './attachments';
import { countComments, listComments } from './docs';
import { listEvents } from './history';
import { pinnedProjectIds } from './pins';
import { canSeeItem, getItem } from './items';
import {
	canSeeNote,
	findProject,
	isUuid,
	noteRoleOf,
	visibleItemSql,
	visibleNoteSql
} from './resolve';
import { QUIET_RELEASE_MINUTES, RUNNING_WINDOW_MINUTES, staleMinutesSql } from './tracking';

// -- CONSTANTS -- //

// -- FUNCTIONS -- //

async function runningIn(
	tx: Parameters<Parameters<typeof run>[1]>[0],
	projectId: string | string[],
	userId: string
): Promise<(Running & { projectId: string })[]> {
	const rows = await tx
		.select({
			projectId: item.projectId,
			itemId: item.id,
			itemRef: item.ref,
			tabName: item.tabName,
			phase: session.claimedPhase,
			tool: session.tool,
			userId: session.userId,
			sessionId: session.id,
			startedAt: session.createdAt,
			lastSeenAt: session.lastSeenAt,
			waiting: session.waiting,
			reviewIdle: sql<boolean>`(${item.status} = 'IN REVIEW' and ${session.lastSeenAt} < now() - make_interval(mins => ${QUIET_RELEASE_MINUTES}) and not exists (select 1 from ${step} where ${step.itemId} = ${item.id} and ${step.state} = 'open'))`,
			// Minutes since the first unrecorded edit, only once the session left it unrecorded (its turn ended or it went quiet)
			// and while its phase still has an open step: the one rule in tracking.ts
			staleMinutes: staleMinutesSql(),
			// The plan has a mockup with a page that nobody in the project has read to the end in its current version
			// (AFB-20261111-0017). A yes or no only: no mockup title or text ever reaches the badge
			mockupUnread: sql<boolean>`exists (
				select 1 from ${mockup}
				where ${mockup.itemId} = ${item.id}
				  and ${mockup.trashedAt} is null
				  and exists (select 1 from ${mockupVersion} where ${mockupVersion.mockupId} = ${mockup.id} and ${mockupVersion.number} = ${mockup.currentVersion} and ${mockupVersion.size} > 0)
				  and not exists (select 1 from ${mockupRead} where ${mockupRead.mockupId} = ${mockup.id} and ${mockupRead.versionNumber} = ${mockup.currentVersion} and ${mockupRead.completedAt} is not null)
			)`
		})
		.from(session)
		.innerJoin(item, eq(item.id, session.claimedItemId))
		.where(
			and(
				Array.isArray(projectId)
					? inArray(item.projectId, projectId)
					: eq(item.projectId, projectId),
				isNull(item.deletedAt),
				sql`${session.lastSeenAt} > now() - make_interval(mins => ${RUNNING_WINDOW_MINUTES})`,
				visibleItemSql(userId)
			)
		)
		.orderBy(sql`${session.lastSeenAt} desc`);
	// One badge per item, person and tool family: the newest session wins, and a phase level claim replaces an item level one
	const chosen = new Map<string, (typeof rows)[number]>();
	for (const r of rows) {
		const key = `${r.itemId}|${r.userId}|${canonicalTool(r.tool)}`;
		const held = chosen.get(key);
		if (!held || (held.phase === null && r.phase !== null)) chosen.set(key, r);
		// A stale session is not hidden by a newer clean one of the same person and tool: keep the longest wait
		else if (r.staleMinutes !== null && (held.staleMinutes ?? -1) < r.staleMinutes)
			chosen.set(key, { ...held, staleMinutes: r.staleMinutes });
	}
	return [...chosen.values()].map((r) => ({
		projectId: r.projectId,
		itemId: r.itemId,
		itemRef: r.itemRef,
		phase: r.phase,
		tool: r.tool,
		title: `${r.tabName ?? 'ITEM'}: ${r.itemRef}`,
		sessionId: r.sessionId,
		staleMinutes: r.staleMinutes,
		mockupUnread: r.mockupUnread,
		reviewIdle: r.reviewIdle,
		waiting: r.waiting ?? null,
		startedAt: r.startedAt,
		lastSeenAt: r.lastSeenAt
	}));
}

/**
 * What the board brief shows, in one pass over every project the caller can see: the open items (at most 25 per project),
 * the open tasks, and the sessions that left finished work unrecorded. Three queries for all projects together, where one
 * call per project would cost a transaction and about ten queries each.
 */
export async function boardBrief(ctx: Ctx, options: { openStatuses: readonly string[] }) {
	return run(ctx, async (tx) => {
		const [m] = await tx
			.select({ role: member.role })
			.from(member)
			.where(and(eq(member.orgId, ctx.orgId), eq(member.userId, ctx.actor.userId)));
		if (!m) throw new OpError('FORBIDDEN', 'You are not a member of this organisation.');
		const all = await tx
			.select({ id: project.id, key: project.key })
			.from(project)
			.where(and(eq(project.orgId, ctx.orgId), sql`${project.deletedAt} is null`))
			.orderBy(asc(project.key));
		const overrides = await tx
			.select()
			.from(projectMember)
			.where(eq(projectMember.userId, ctx.actor.userId));
		// The same rule as a read of each project on its own: the token's projects, then the person's role on each
		const visible = all.filter((p) => {
			if (!projectAllowed(ctx.actor, p.id)) return false;
			const role = effectiveProjectRole(
				m.role,
				overrides.find((o) => o.projectId === p.id)?.role ?? null
			);
			return role !== null && effectiveCaps(role, ctx.actor).includes('read');
		});
		if (!visible.length) return { items: [], tasks: [], notRecorded: [] };
		const ids = visible.map((p) => p.id);
		const keyOf = new Map(visible.map((p) => [p.id, p.key]));
		const statuses = sql.join(
			options.openStatuses.map((x) => sql`${x}`),
			sql`, `
		);
		// Newest 25 open items of each project (a window over the project), only the ones the caller may see
		const itemRows = (
			(await tx.execute(sql`
				select ref, title, status, percent, project_id as "projectId" from (
					select ${item.ref} as ref, ${item.title} as title, ${item.status} as status, ${item.percent} as percent,
						${item.projectId} as project_id,
						row_number() over (partition by ${item.projectId} order by ${item.number} desc) as rn
					from ${item}
					where ${inArray(item.projectId, ids)} and ${isNull(item.deletedAt)}
						and ${item.status} in (${statuses}) and ${visibleItemSql(ctx.actor.userId)}
				) x where rn <= 25`)) as unknown as {
				rows: { ref: string; title: string; status: string; percent: number; projectId: string }[];
			}
		).rows;
		const rank = (id: string) => ids.indexOf(id);
		const items = itemRows
			.sort((a, b) => rank(a.projectId) - rank(b.projectId))
			.map(({ projectId, ...rest }) => ({ ...rest, project: keyOf.get(projectId) ?? '' }));
		const taskRows = await tx
			.select({
				projectId: task.projectId,
				number: task.number,
				title: task.title,
				status: task.status
			})
			.from(task)
			.where(
				and(
					inArray(task.projectId, ids),
					isNull(task.deletedAt),
					sql`${task.status} not in ('DONE', 'DROPPED')`
				)
			)
			.orderBy(task.number);
		const tasks = taskRows
			.sort((a, b) => rank(a.projectId) - rank(b.projectId))
			.map(({ projectId: _projectId, ...rest }) => rest);
		const notRecorded = (await runningIn(tx, ids, ctx.actor.userId))
			.filter((r) => r.staleMinutes !== null)
			.map((r) => ({
				ref: r.itemRef,
				project: keyOf.get(r.projectId) ?? '',
				minutes: r.staleMinutes as number
			}));
		return { items, tasks, notRecorded };
	});
}

/** Counts by status and by area for a project, and who is running now. One transaction, a few index scans. */
export async function projectSummary(ctx: Ctx, projectKey: string) {
	return run(ctx, async (tx) => {
		const proj = await findProject(tx, ctx, projectKey);
		const { role, caps } = await requireCap(tx, ctx, 'read', proj.id);
		const base = and(
			eq(item.projectId, proj.id),
			isNull(item.deletedAt),
			visibleItemSql(ctx.actor.userId)
		);
		const byStatusRows = await tx
			.select({ status: item.status, n: sql<number>`count(*)::int` })
			.from(item)
			.where(base)
			.groupBy(item.status);
		const areaRows = await tx
			.select({ stream: item.stream, scope: item.scope, n: sql<number>`count(*)::int` })
			.from(item)
			.where(base)
			.groupBy(item.stream, item.scope)
			.orderBy(item.stream, item.scope);
		// Who made the visible items, and how many of each person's wait on the caller, in one pass (the Who filter)
		const me = ctx.actor.userId;
		const whoRows = await tx
			.select({
				createdBy: item.createdBy,
				n: sql<number>`count(*)::int`,
				assigned: sql<number>`(count(*) filter (where ${item.assigneeId} = ${me}))::int`,
				review: sql<number>`(count(*) filter (where ${item.reviewerId} = ${me} and ${item.status} = 'IN REVIEW'))::int`
			})
			.from(item)
			.where(base)
			.groupBy(item.createdBy);
		// Names come from the org's members, so a person who left is counted in Others but not listed
		const names = new Map(
			(
				await tx
					.select({ id: user.id, name: user.name, v: userPictureV })
					.from(member)
					.innerJoin(user, eq(user.id, member.userId))
					.where(eq(member.orgId, ctx.orgId))
			).map((m) => [m.id, { name: m.name, v: m.v }])
		);
		const byStatus: Record<string, number> = {};
		let total = 0;
		for (const r of byStatusRows) {
			byStatus[r.status] = r.n;
			total += r.n;
		}
		const mine = whoRows.filter((r) => r.createdBy === me).reduce((s, r) => s + r.n, 0);
		const who = {
			/** The caller, so a page can tell their plans from the others without a second lookup. */
			me,
			meV: names.get(me)?.v ?? null,
			all: total,
			mine,
			others: total - mine,
			assigned: whoRows.reduce((s, r) => s + r.assigned, 0),
			review: whoRows.reduce((s, r) => s + r.review, 0),
			people: whoRows
				.flatMap((r) =>
					r.createdBy && r.createdBy !== me && names.has(r.createdBy)
						? [
								{
									userId: r.createdBy,
									name: names.get(r.createdBy)?.name ?? '',
									v: names.get(r.createdBy)?.v ?? null,
									n: r.n
								}
							]
						: []
				)
				.sort((a, b) => a.name.localeCompare(b.name))
		};
		return {
			project: proj,
			role,
			caps,
			total,
			byStatus,
			areas: areaRows,
			who,
			running: await runningIn(tx, proj.id, ctx.actor.userId)
		};
	});
}

/**
 * Everything the org home needs: each project the person can see, with its counts, how many sessions are running, whether
 * the person pinned it, when it was made and when a visible item last changed.
 */
export async function orgOverview(ctx: Ctx) {
	return run(ctx, async (tx) => {
		const [m] = await tx
			.select({ role: member.role })
			.from(member)
			.where(and(eq(member.orgId, ctx.orgId), eq(member.userId, ctx.actor.userId)));
		if (!m) throw new OpError('FORBIDDEN', 'You are not a member of this organisation.');
		const projects = await tx
			.select({ ...projectCols, logoV: projectLogoV })
			.from(project)
			.where(and(eq(project.orgId, ctx.orgId), sql`${project.deletedAt} is null`))
			.orderBy(project.key);
		const overrides = await tx
			.select()
			.from(projectMember)
			.where(eq(projectMember.userId, ctx.actor.userId));
		const visible = projects
			.map((p) => ({
				p,
				role: effectiveProjectRole(
					m.role,
					overrides.find((o) => o.projectId === p.id)?.role ?? null
				)
			}))
			.filter((x) => x.role !== null);
		const ids = visible.map((x) => x.p.id);
		if (!ids.length) return [];
		// Pins of projects the person can no longer see are never returned: only visible projects are looked up
		const pins = await pinnedProjectIds(tx, ctx);
		const counts = await tx
			.select({
				projectId: item.projectId,
				status: item.status,
				visibility: item.visibility,
				createdBy: item.createdBy,
				n: sql<number>`count(*)::int`,
				lastChange: sql<Date | null>`max(${item.updatedAt})`
			})
			.from(item)
			.where(and(inArray(item.projectId, ids), isNull(item.deletedAt)))
			.groupBy(item.projectId, item.status, item.visibility, item.createdBy);
		const out = [];
		for (const { p, role } of visible) {
			const byStatus: Record<string, number> = {};
			let total = 0;
			let lastActivityAt: Date | null = null;
			for (const c of counts.filter((c) => c.projectId === p.id)) {
				if (!canSeeItem(role, c, ctx.actor.userId)) continue;
				byStatus[c.status] = (byStatus[c.status] ?? 0) + c.n;
				total += c.n;
				// Only items the person may see move this, so a private item never shows through
				const changed = c.lastChange ? new Date(c.lastChange) : null;
				if (changed && (!lastActivityAt || changed > lastActivityAt)) lastActivityAt = changed;
			}
			const running = await runningIn(tx, p.id, ctx.actor.userId);
			out.push({
				project: p,
				role: role!,
				total,
				byStatus,
				// An item in review that went quiet shows as idle, so it is not counted as running
				running: running.filter((r) => !r.reviewIdle).length,
				pinned: pins.has(p.id),
				createdAt: p.createdAt,
				lastActivityAt
			});
		}
		return out;
	});
}

/** The part of an item page that shows first: the plan, decisions, documents, who is running it, and the people's names. */
export async function itemCore(ctx: Ctx, nameOrId: string) {
	const detail = await getItem(ctx, nameOrId);
	const [summary, members] = await Promise.all([
		projectSummary(ctx, detail.item.projectId),
		listMembers(ctx.handle, ctx.orgId)
	]);
	return {
		...detail,
		project: summary.project,
		role: summary.role,
		caps: summary.caps,
		running: summary.running.filter((r) => r.itemId === detail.item.id),
		/** The person reading, so the page offers Edit only on their own comments. The server checks it again. */
		me: ctx.actor.userId,
		/** Names for the authors of comments and the people on the item. */
		people: Object.fromEntries(members.map((m) => [m.userId, m.name])),
		/** The version of each person's avatar, for those who have one. The picture is read from /pictures. */
		peopleV: Object.fromEntries(
			members.filter((m) => m.imageV).map((m) => [m.userId, m.imageV as number])
		)
	};
}

/** The part that can arrive after the first paint: discussion, files and recent activity. */
export async function itemExtras(ctx: Ctx, it: { id: string; projectId: string }) {
	const [comments, attachments, events] = await Promise.all([
		listComments(ctx, it.id),
		listAttachments(ctx, it.id),
		listEvents(ctx, { project: it.projectId, item: it.id, limit: 30 })
	]);
	return { comments, attachments, events };
}

/**
 * How many files and live comments the tab bar shows, in one tenant transaction and with the same filters as the
 * lists: deleted rows never count, and a viewer or guest counts only the public files. The caller has already
 * loaded the item, so it is one the caller may see.
 */
export async function itemTalkCounts(ctx: Ctx, it: { id: string; projectId: string }) {
	return run(ctx, async (tx) => {
		const { role } = await requireCap(tx, ctx, 'read', it.projectId);
		const [files, discussion] = await Promise.all([
			countAttachments(tx, it.id, role),
			countComments(tx, it.id)
		]);
		return { files, discussion };
	});
}

/** One item page in a single call, for callers that want everything at once. */
export async function itemPage(ctx: Ctx, nameOrId: string) {
	const core = await itemCore(ctx, nameOrId);
	const extras = await itemExtras(ctx, core.item);
	return { ...core, ...extras };
}

export type SearchResult = {
	kind: 'item' | 'section' | 'decision' | 'task' | 'note';
	id: string;
	title: string;
	/** Where the hit leads: an item reference and its project key, or a task number. */
	itemRef: string | null;
	/** The reference of a note hit (N-12), null for any other kind. */
	noteRef?: string | null;
	projectKey: string;
	rank: number;
};

/** Search across items, sections, decisions and tasks, limited to what the caller may see and to one project when given. */
export async function searchBoard(
	ctx: Ctx,
	query: string,
	options: { project?: string; limit?: number } = {}
): Promise<SearchResult[]> {
	return run(ctx, async (tx) => {
		const hits = await searchAll(tx, query, { limit: (options.limit ?? 30) * 3 });
		if (!hits.length) return [];
		const itemIds = [...new Set(hits.map((h) => h.itemId).filter((v): v is string => !!v))];
		const taskIds = hits.filter((h) => h.kind === 'task').map((h) => h.id);
		const items = itemIds.length
			? await tx
					.select({
						id: item.id,
						ref: item.ref,
						projectId: item.projectId,
						visibility: item.visibility,
						createdBy: item.createdBy,
						deletedAt: item.deletedAt
					})
					.from(item)
					.where(inArray(item.id, itemIds))
			: [];
		const tasks = taskIds.length
			? await tx
					.select({ id: task.id, projectId: task.projectId })
					.from(task)
					.where(inArray(task.id, taskIds))
			: [];
		// Notes the caller may see now: shared or their own, not in the trash, not under a trashed folder. A guest, who has
		// no role on the project's notes, is dropped below with noteRoleOf.
		const noteIds = hits.filter((h) => h.kind === 'note').map((h) => h.id);
		const notes = noteIds.length
			? await tx
					.select({ id: note.id, number: note.number, projectId: note.projectId })
					.from(note)
					.where(and(inArray(note.id, noteIds), visibleNoteSql(ctx.actor.userId)))
			: [];
		const projectIds = [...new Set([...items, ...tasks, ...notes].map((x) => x.projectId))];
		const projects = projectIds.length
			? await tx.select(projectCols).from(project).where(inArray(project.id, projectIds))
			: [];
		// The caller's role per project, once each. A project they cannot read drops every hit inside it.
		const roles = new Map<string, string | null>();
		for (const p of projects) {
			try {
				roles.set(p.id, (await requireCap(tx, ctx, 'read', p.id)).role);
			} catch {
				roles.set(p.id, null);
			}
		}
		const keyOf = new Map(projects.map((p) => [p.id, p.key]));
		const only = options.project?.toUpperCase();
		const out: SearchResult[] = [];
		// Whether the caller has a role other than guest on the notes of each project, once each
		const noteRoles = new Map<string, boolean>();
		for (const id of new Set(notes.map((n) => n.projectId)))
			noteRoles.set(id, !!(await noteRoleOf(tx, ctx, id)));
		for (const h of hits) {
			if (h.kind === 'note') {
				const n = notes.find((x) => x.id === h.id);
				if (!n || !noteRoles.get(n.projectId) || !roles.get(n.projectId)) continue;
				const projectKey = keyOf.get(n.projectId)!;
				if (only && projectKey.toUpperCase() !== only) continue;
				out.push({
					kind: 'note',
					id: h.id,
					title: h.title,
					itemRef: null,
					noteRef: `N-${n.number}`,
					projectKey,
					rank: h.rank
				});
				if (out.length >= (options.limit ?? 30)) break;
				continue;
			}
			const it = h.itemId ? items.find((i) => i.id === h.itemId) : undefined;
			// The sections and decisions of a trashed item are gone with it
			if (it?.deletedAt) continue;
			const tk = h.kind === 'task' ? tasks.find((t) => t.id === h.id) : undefined;
			const projectId = it?.projectId ?? tk?.projectId;
			const role = projectId ? roles.get(projectId) : null;
			if (!projectId || !role) continue;
			if (it && !canSeeItem(role as Role, it, ctx.actor.userId)) continue;
			const projectKey = keyOf.get(projectId)!;
			if (only && projectKey.toUpperCase() !== only) continue;
			out.push({
				kind: h.kind,
				id: h.id,
				title: h.title,
				itemRef: it?.ref ?? null,
				projectKey,
				rank: h.rank
			});
			if (out.length >= (options.limit ?? 30)) break;
		}
		return out;
	});
}

/**
 * May this person still read the project, and the item a change touched? Asked when a stream opens and on every change,
 * so a removed member or a demoted guest stops receiving at the next event (SPEC 11).
 */
export async function mayReceive(
	ctx: Ctx,
	projectId: string,
	itemId?: string | null,
	/** A change in the Notes area: the id of the note it touched, or 'area' for a folder (AFB-20261111-0035). */
	noteId?: string | null
) {
	try {
		return await run(ctx, async (tx) => {
			const { role } = await requireCap(tx, ctx, 'read', projectId);
			if (noteId) {
				// Notes are hidden from guests, a private note from everyone but its creator, and a note id nobody can find
				// is refused: the default here is no, never yes
				const noteRole = await noteRoleOf(tx, ctx, projectId);
				if (!noteRole) return false;
				if (noteId === 'area') return true;
				if (!isUuid(noteId)) return false;
				const [n] = await tx
					.select({ visibility: note.visibility, createdBy: note.createdBy })
					.from(note)
					.where(and(eq(note.id, noteId), eq(note.projectId, projectId)));
				return !!n && canSeeNote(noteRole, n, ctx.actor.userId);
			}
			if (!itemId) return true;
			const [it] = await tx
				.select({
					visibility: item.visibility,
					createdBy: item.createdBy
				})
				.from(item)
				.where(eq(item.id, itemId));
			// A deleted item is gone for everyone, and the stream only tells pages to refetch
			return !it || canSeeItem(role, it, ctx.actor.userId);
		});
	} catch (e) {
		if (e instanceof OpError) return false;
		throw e;
	}
}

/** The newest event id of a project, so a stream can tell a page where "now" is. */
export async function latestEventId(ctx: Ctx, projectId: string): Promise<number> {
	return run(ctx, async (tx) => {
		const [row] = await tx
			.select({ id: sql<number>`coalesce(max(${event.id}), 0)::int` })
			.from(event)
			.where(eq(event.projectId, projectId));
		return row?.id ?? 0;
	});
}

/** References of items by id, for pages that show links (tasks, the activity log). Private items stay hidden from people who may not see them. */
export async function refsFor(
	ctx: Ctx,
	projectKey: string,
	ids: string[]
): Promise<Record<string, string>> {
	const wanted = [...new Set(ids)];
	if (!wanted.length) return {};
	return run(ctx, async (tx) => {
		const proj = await findProject(tx, ctx, projectKey);
		const { role } = await requireCap(tx, ctx, 'read', proj.id);
		const rows = await tx
			.select({
				id: item.id,
				ref: item.ref,
				visibility: item.visibility,
				createdBy: item.createdBy
			})
			.from(item)
			.where(and(inArray(item.id, wanted), eq(item.projectId, proj.id)));
		return Object.fromEntries(
			rows.filter((r) => canSeeItem(role, r, ctx.actor.userId)).map((r) => [r.id, r.ref])
		);
	});
}
