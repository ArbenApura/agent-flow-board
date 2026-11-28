// PROJECT VERBS: LIST, CREATE, READ AND SETTINGS (SPEC 5)

// IMPORTED TYPES
import type { Ctx } from './context';
// IMPORTED CONSTANTS
import { REPORT_BYLINE_MAX, REPORT_FOOTER_MAX } from '../../report/spec';
// IMPORTED DEP-MODULES
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
// IMPORTED MODULES
import { standardStreams, streamsProblem } from '../../board/streams';
import { appendEvent } from '../db/events';
import {
	member,
	project,
	projectCols,
	projectCounter,
	projectLogoV,
	projectMember
} from '../db/schema';
import { OpError, projectAllowed, requireCap, run } from './context';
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
			.where(eq(project.orgId, ctx.orgId))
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
