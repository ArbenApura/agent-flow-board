// PROJECT VERBS: LIST, CREATE, READ AND SETTINGS (SPEC 5)

// IMPORTED TYPES
import type { Ctx } from './context';
// IMPORTED CONSTANTS
import { REPORT_BYLINE_MAX, REPORT_FOOTER_MAX } from '../../report/spec';
// IMPORTED DEP-MODULES
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
// IMPORTED MODULES
import { standardStreams, streamsProblem } from '../../board/streams';
import { ORG_DELETE_GRACE_DAYS, purgeAt, sameProjectName } from '../../shared/orgDeletion';
import { appendEvent } from '../db/events';
import {
	item,
	member,
	project,
	projectCols,
	projectCounter,
	projectDeletionLog,
	projectLogoV,
	projectMember
} from '../db/schema';
import {
	OpError,
	projectAllowed,
	requireCap,
	requireOrgOwner,
	run,
	showDeletedProjects
} from './context';
import { actorFields, checkVersion } from './items';
import { findProject } from './resolve';
import { effectiveProjectRole } from '../orgs/roles';

// -- FUNCTIONS -- //

/** The streams a project files items under: names within the limits, none listed twice (without caring about case or spaces). */
function streamList() {
	return (
		z
			.array(
				z.object({
					stream: z.string().min(1).max(40),
					scopes: z.array(z.string().min(1).max(40)).max(20)
				})
			)
			.max(20)
			.superRefine((list, ctx) => {
				const problem = streamsProblem(list);
				if (problem) ctx.addIssue({ code: 'custom', message: problem });
			})
			// Saved the way people mean it: names without spaces at the ends, no blank stream or scope
			.transform((list) =>
				list
					.filter((s) => s.stream.trim())
					.map((s) => ({
						stream: s.stream.trim(),
						scopes: s.scopes.map((t) => t.trim()).filter(Boolean)
					}))
			)
	);
}

// -- CONSTANTS -- //

export const projectInput = z.object({
	key: z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/, 'A project key is 2 to 10 capitals or digits'),
	name: z.string().min(2).max(80),
	// Left out, a project starts with the standard set. An explicit empty list means none.
	streams: streamList().default(() => standardStreams())
});

/** One line of plain text: control characters and line breaks out, trimmed, at most `max` characters as sent. */
const reportLine = (max: number) =>
	z
		.string()
		.max(max)
		// eslint-disable-next-line no-control-regex
		.transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim());

export const projectUpdateInput = z.object({
	project: z.string().min(1),
	expectVersion: z.number().int().optional(),
	name: z.string().min(2).max(80).optional(),
	rules: z.string().max(100_000).optional(),
	streams: streamList().optional(),
	themes: z
		.array(z.object({ key: z.string().min(1).max(30), label: z.string().min(1).max(40) }))
		.max(8)
		.optional(),
	// The two lines a project sets for its PDF reports (AFB-20261128-1144): plain text, an empty line prints nothing
	reportByline: reportLine(REPORT_BYLINE_MAX).optional(),
	reportFooter: reportLine(REPORT_FOOTER_MAX).optional()
});

const PATCH = ['name', 'rules', 'streams', 'themes', 'reportByline', 'reportFooter'] as const;

// -- FUNCTIONS -- //

/** The projects this person can see: all of them for owners and admins, the ones with a role for everyone else. */
export async function listProjects(ctx: Ctx) {
	return run(ctx, async (tx) => {
		const [m] = await tx
			.select({ role: member.role })
			.from(member)
			.where(and(eq(member.orgId, ctx.orgId), eq(member.userId, ctx.actor.userId)));
		if (!m) throw new OpError('FORBIDDEN', 'You are not a member of this organisation.');
		const all = await tx
			.select({ ...projectCols, logoV: projectLogoV })
			.from(project)
			.where(and(eq(project.orgId, ctx.orgId), isNull(project.deletedAt)))
			.orderBy(asc(project.key));
		const overrides = await tx
			.select()
			.from(projectMember)
			.where(eq(projectMember.userId, ctx.actor.userId));
		return all.filter(
			(p) =>
				projectAllowed(ctx.actor, p.id) &&
				effectiveProjectRole(m.role, overrides.find((o) => o.projectId === p.id)?.role ?? null) !==
					null
		);
	});
}

export async function getProject(ctx: Ctx, keyOrId: string) {
	return run(ctx, async (tx) => {
		const p = await findProject(tx, ctx, keyOrId);
		await requireCap(tx, ctx, 'read', p.id);
		return p;
	});
}

/** Creating a project is a manage action (admins and owners). */
export async function createProject(ctx: Ctx, raw: z.input<typeof projectInput>) {
	const input = projectInput.parse(raw);
	return run(ctx, async (tx) => {
		await requireCap(tx, ctx, 'manage');
		const [dupe] = await tx
			.select({ id: project.id })
			.from(project)
			.where(and(eq(project.orgId, ctx.orgId), eq(project.key, input.key)));
		// A deleted project keeps its key until it is erased, so a restore never meets a project that took it. The answer is the same
		// as for a live one, so nobody who may not see the deleted list learns that one exists.
		if (dupe) throw new OpError('CONFLICT', `A project with the key ${input.key} already exists.`);
		const [row] = await tx
			.insert(project)
			.values({
				orgId: ctx.orgId,
				key: input.key,
				name: input.name,
				streams: input.streams
			})
			.returning({ ...projectCols, logoV: projectLogoV });
		await tx
			.insert(projectCounter)
			.values({ projectId: row.id, orgId: ctx.orgId, next: 1, nextTask: 1 });
		await appendEvent(tx, {
			orgId: ctx.orgId,
			projectId: row.id,
			...actorFields(ctx),
			verb: 'project.create',
			targetType: 'project',
			targetId: row.id,
			after: { key: row.key, name: row.name } as never,
			undoable: false
		});
		return row;
	});
}

// -- DELETING A PROJECT (AFB-20261129-1151) -- //

export const projectDeleteInput = z.object({
	project: z.string().min(1),
	/** The key or the name of the project, typed by the person. Checked here as well as in the dialog. */
	typedName: z.string().max(200)
});

export type DeletedProject = {
	id: string;
	key: string;
	name: string;
	deletedAt: Date;
	purgeAt: Date;
};

/** What deleting a project removes, for the confirmation dialog. Owner only. */
export async function projectDeletionSummary(ctx: Ctx, keyOrId: string) {
	return run(ctx, async (tx) => {
		await requireOrgOwner(tx, ctx);
		const p = await findProject(tx, ctx, keyOrId);
		const one = async (query: Promise<{ n: number }[]>) => (await query)[0].n;
		return {
			key: p.key,
			name: p.name,
			items: await one(
				tx
					.select({ n: sql<number>`count(*)::int` })
					.from(item)
					.where(eq(item.projectId, p.id))
			),
			graceDays: ORG_DELETE_GRACE_DAYS
		};
	});
}

/**
 * Deletes a project: it is hidden for everyone at once and erased once the grace period ends, unless an Owner restores it.
 * The live org role is read inside the transaction (a project override, the admin role and a token never pass), the typed
 * name is checked here, the project row is locked first, and a second call returns the first date and changes nothing.
 */
export async function deleteProject(ctx: Ctx, raw: z.input<typeof projectDeleteInput>) {
	const input = projectDeleteInput.parse(raw);
	return run(ctx, async (tx) => {
		const label = await requireOrgOwner(tx, ctx);
		await showDeletedProjects(tx);
		const p = await findProject(tx, ctx, input.project, { includeDeleted: true, lock: true });
		const [row] = await tx
			.select({ deletedAt: project.deletedAt })
			.from(project)
			.where(eq(project.id, p.id));
		if (row?.deletedAt) return { deletedAt: row.deletedAt, purgeAt: purgeAt(row.deletedAt) };
		if (!sameProjectName(input.typedName, p))
			throw new OpError('INVALID', 'Type the exact name of the project to delete it.');
		// The event is written first, while the project is still live to every other check
		await appendEvent(tx, {
			orgId: ctx.orgId,
			projectId: p.id,
			...actorFields(ctx),
			verb: 'project.delete',
			targetType: 'project',
			targetId: p.id,
			after: { key: p.key, name: p.name } as never,
			undoable: false
		});
		const [done] = await tx
			.update(project)
			.set({ deletedAt: sql`now()`, updatedAt: sql`now()`, version: sql`${project.version} + 1` })
			.where(and(eq(project.id, p.id), isNull(project.deletedAt)))
			.returning({ deletedAt: project.deletedAt });
		await tx.insert(projectDeletionLog).values({
			orgId: ctx.orgId,
			projectId: p.id,
			projectKey: p.key,
			projectName: p.name,
			event: 'deleted',
			actorUserId: ctx.actor.userId,
			actorLabel: label
		});
		return { deletedAt: done.deletedAt!, purgeAt: purgeAt(done.deletedAt!) };
	});
}

/** Brings a deleted project back. Refused once the purge has claimed it. */
export async function restoreProject(ctx: Ctx, keyOrId: string) {
	return run(ctx, async (tx) => {
		const label = await requireOrgOwner(tx, ctx);
		await showDeletedProjects(tx);
		const p = await findProject(tx, ctx, keyOrId, { includeDeleted: true, lock: true });
		const [row] = await tx
			.select({ deletedAt: project.deletedAt, purgeStartedAt: project.purgeStartedAt })
			.from(project)
			.where(eq(project.id, p.id));
		if (!row?.deletedAt) return { restored: false };
		if (row.purgeStartedAt)
			throw new OpError('INVALID', 'This project is being erased and can no longer be restored.');
		const done = await tx
			.update(project)
			.set({ deletedAt: null, updatedAt: sql`now()`, version: sql`${project.version} + 1` })
			.where(
				and(eq(project.id, p.id), isNotNull(project.deletedAt), isNull(project.purgeStartedAt))
			)
			.returning({ id: project.id });
		if (!done.length)
			throw new OpError('INVALID', 'This project is being erased and can no longer be restored.');
		await tx.insert(projectDeletionLog).values({
			orgId: ctx.orgId,
			projectId: p.id,
			projectKey: p.key,
			projectName: p.name,
			event: 'restored',
			actorUserId: ctx.actor.userId,
			actorLabel: label
		});
		await appendEvent(tx, {
			orgId: ctx.orgId,
			projectId: p.id,
			...actorFields(ctx),
			verb: 'project.restore',
			targetType: 'project',
			targetId: p.id,
			after: { key: p.key, name: p.name } as never,
			undoable: false
		});
		return { restored: true };
	});
}

/** The deleted projects of the org with the day each will be erased. Owner only, never the logo or any content. */
export async function listDeletedProjects(ctx: Ctx): Promise<DeletedProject[]> {
	return run(ctx, async (tx) => {
		await requireOrgOwner(tx, ctx);
		await showDeletedProjects(tx);
		const rows = await tx
			.select({
				id: project.id,
				key: project.key,
				name: project.name,
				deletedAt: project.deletedAt
			})
			.from(project)
			.where(and(eq(project.orgId, ctx.orgId), isNotNull(project.deletedAt)))
			.orderBy(asc(project.key));
		return rows.map((r) => ({
			id: r.id,
			key: r.key,
			name: r.name,
			deletedAt: r.deletedAt!,
			purgeAt: purgeAt(r.deletedAt!)
		}));
	});
}

export async function updateProject(ctx: Ctx, raw: z.input<typeof projectUpdateInput>) {
	const input = projectUpdateInput.parse(raw);
	return run(ctx, async (tx) => {
		const p = await findProject(tx, ctx, input.project);
		await requireCap(tx, ctx, 'manage', p.id);
		checkVersion(p, input.expectVersion);
		const before: Record<string, unknown> = {};
		const after: Record<string, unknown> = {};
		for (const k of PATCH) {
			const v = input[k];
			if (v !== undefined && JSON.stringify(v) !== JSON.stringify(p[k])) {
				before[k] = p[k];
				after[k] = v;
			}
		}
		if (Object.keys(after).length === 0) return { project: p, changed: false };
		const [row] = await tx
			.update(project)
			.set({ ...after, updatedAt: sql`now()`, version: sql`${project.version} + 1` })
			.where(eq(project.id, p.id))
			.returning({ ...projectCols, logoV: projectLogoV });
		await appendEvent(tx, {
			orgId: ctx.orgId,
			projectId: p.id,
			...actorFields(ctx),
			verb: 'project.update',
			targetType: 'project',
			targetId: p.id,
			before: before as never,
			after: after as never,
			undoable: false
		});
		return { project: row, changed: true };
	});
}
