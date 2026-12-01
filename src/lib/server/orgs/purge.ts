// ERASING AN ORGANISATION OR A PROJECT AFTER ITS GRACE PERIOD (FLOW-20261017-0007, ADR-014, AFB-20261129-1151)
// The purge claims the org or project first, so a restore can no longer race it. Files go before the row, because their keys
// live in the rows the cascade removes. Every step can run again after a failure.

// IMPORTED TYPES
import type { DbHandle, Tx } from '../db/client';
import type { Storage } from '../adapters/storage';
// IMPORTED DEP-MODULES
import { and, eq, isNotNull, sql } from 'drizzle-orm';
// IMPORTED MODULES
import {
	attachment,
	backupRun,
	deviceCode,
	mockupKit,
	mockupKitAsset,
	mockupPart,
	mockupVersion,
	noteFile,
	org,
	orgDeletionLog,
	project,
	projectAsset,
	projectDeletionLog,
	report,
	screen,
	testProof
} from '../db/schema';
import { withTenant } from '../db/tenant';
import { ORG_DELETE_GRACE_DAYS, purgeAt } from './deletion';

// -- TYPES -- //

export type PurgeResult = 'purged' | 'not-due' | 'restored' | 'gone';

// -- CONSTANTS -- //

export const ORG_PURGE_SWEEP_JOB = 'org.purge.sweep';
export const ORG_PURGE_JOB = 'org.purge';
/** A deleted project is erased by the same sweep, after the same grace period as an org (AFB-20261129-1151). */
export const PROJECT_PURGE_JOB = 'project.purge';

// -- FUNCTIONS -- //

/** The orgs whose grace period has ended. The sweep may read deleted orgs only (the `app.purge_sweep` setting), nothing else. */
export async function dueOrgPurges(handle: DbHandle, now = new Date()): Promise<string[]> {
	const cutoff = new Date(now.getTime() - ORG_DELETE_GRACE_DAYS * 24 * 60 * 60 * 1000);
	const rows = await withTenant(handle, { purgeSweep: true }, (tx) =>
		tx
			.select({ id: org.id })
			.from(org)
			.where(and(isNotNull(org.deletedAt), sql`${org.deletedAt} <= ${cutoff}`))
	);
	return rows.map((r) => r.id);
}

/** The deleted projects whose grace period has ended. The sweep reads deleted projects only, through its own select policy. */
export async function dueProjectPurges(
	handle: DbHandle,
	now = new Date()
): Promise<{ orgId: string; projectId: string }[]> {
	const cutoff = new Date(now.getTime() - ORG_DELETE_GRACE_DAYS * 24 * 60 * 60 * 1000);
	return withTenant(handle, { purgeSweep: true }, (tx) =>
		tx
			.select({ orgId: project.orgId, projectId: project.id })
			.from(project)
			.where(and(isNotNull(project.deletedAt), sql`${project.deletedAt} <= ${cutoff}`))
	);
}

/** Deletes a stored file. A file that is already gone counts as deleted. */
async function removeFile(storage: Storage, key: string) {
	await storage.delete(key);
}

/**
 * Every stored file key of the org, or of one project when `projectId` is given. One list for both purges, so a new kind of
 * stored file is added in one place. The transaction must be able to see deleted projects (`app.include_deleted`).
 */
export async function collectStoredFiles(tx: Tx, projectId?: string): Promise<string[]> {
	const only = <C>(column: C) => (projectId ? eq(column as never, projectId) : undefined);
	const files = await tx
		.select({ key: attachment.storageKey })
		.from(attachment)
		.where(only(attachment.projectId));
	// Mockup versions, their screenshots and the project kits are stored files too
	const mockupFiles = await tx
		.select({ key: mockupVersion.storageKey, shot: mockupVersion.screenshotKey })
		.from(mockupVersion)
		.where(only(mockupVersion.projectId));
	const kitFiles = await tx
		.select({ key: mockupKit.storageKey })
		.from(mockupKit)
		.where(only(mockupKit.projectId));
	const kitAssets = await tx
		.select({ key: mockupKitAsset.storageKey })
		.from(mockupKitAsset)
		.where(only(mockupKitAsset.projectId));
	// The parts of mockup versions, and the pictures and rendered trees a browser saved with them (AFB-20261114-0409)
	const partFiles = await tx
		.select({ key: mockupPart.storageKey })
		.from(mockupPart)
		.where(only(mockupPart.projectId));
	const renderFiles = await tx
		.select({
			shots: sql<{ storageKey?: string }[] | null>`${mockupVersion.derived}->'shots'`,
			trees: sql<{ storageKey?: string }[] | null>`${mockupVersion.derived}->'trees'`
		})
		.from(mockupVersion)
		.where(only(mockupVersion.projectId));
	// The pictures of notes
	const pictures = await tx
		.select({ key: noteFile.storageKey })
		.from(noteFile)
		.where(only(noteFile.projectId));
	// The screenshots of plans (AFB-20261124-0926): the nightly backup keeps their rows only, so purge is where the files go
	const screenFiles = await tx
		.select({ key: screen.storageKey })
		.from(screen)
		.where(only(screen.projectId));
	// The reports of plans (AFB-20261128-1144): each is a PDF and one picture for each page
	const reportFiles = await tx
		.select({ key: report.storageKey, pages: report.pageKeys })
		.from(report)
		.where(only(report.projectId));
	// The logo and font files of a project's report theme (AFB-20261201-0048)
	const themeFiles = await tx
		.select({ key: projectAsset.storageKey })
		.from(projectAsset)
		.where(only(projectAsset.projectId));
	// The proof pictures of test results (AFB-20261127-0438): rows only in the backup too, and a gone proof has no file left
	const proofFiles = await tx
		.select({ key: testProof.storageKey })
		.from(testProof)
		.where(and(isNotNull(testProof.storageKey), only(testProof.projectId)));
	return [
		...files.map((f) => f.key),
		...mockupFiles.flatMap((f) => (f.shot ? [f.key, f.shot] : [f.key])),
		...kitFiles.map((f) => f.key),
		...kitAssets.map((f) => f.key),
		...partFiles.map((f) => f.key),
		...renderFiles.flatMap((f) =>
			[...(Array.isArray(f.shots) ? f.shots : []), ...(Array.isArray(f.trees) ? f.trees : [])]
				.map((s) => s.storageKey)
				.filter((k): k is string => typeof k === 'string')
		),
		...pictures.map((f) => f.key),
		...screenFiles.map((f) => f.key),
		...reportFiles.flatMap((f) => [f.key, ...f.pages]),
		...themeFiles.map((f) => f.key),
		...proofFiles.map((f) => f.key).filter((k): k is string => !!k)
	];
}

/** Lets this transaction read the rows of deleted projects, which the purge must list and erase. */
async function seeDeletedProjects(tx: Tx) {
	await tx.execute(sql`select set_config('app.include_deleted', 'on', true)`);
}

/**
 * Erases one org. Safe to call again: an org that is already gone is a success, one that was restored is left alone, one
 * that is not due yet is left alone. A storage failure other than "already gone" throws and keeps the org in its claimed
 * state, so the next call picks up where this one stopped.
 */
export async function purgeOrg(
	deps: { handle: DbHandle; storage: Storage | null; backups: Storage | null },
	orgId: string,
	now = new Date()
): Promise<PurgeResult> {
	const { handle } = deps;
	// Step 1: claim the org and list what has to be erased from storage
	const claimed = await withTenant(handle, { orgId }, async (tx) => {
		await tx.execute(sql`select id from org where id = ${orgId} for update`);
		const [row] = await tx
			.select({ deletedAt: org.deletedAt, purgeStartedAt: org.purgeStartedAt })
			.from(org)
			.where(eq(org.id, orgId));
		if (!row) return 'gone' as const;
		if (!row.deletedAt) return 'restored' as const;
		// Read again from the clock here, never from a date stored at delete time (ADR-016)
		if (purgeAt(row.deletedAt) > now) return 'not-due' as const;
		if (!row.purgeStartedAt)
			await tx
				.update(org)
				.set({ purgeStartedAt: sql`now()` })
				.where(eq(org.id, orgId));
		// The files of projects that were deleted earlier go with the org
		await seeDeletedProjects(tx);
		const files = await collectStoredFiles(tx);
		const archives = await tx
			.select({ key: backupRun.location })
			.from(backupRun)
			.where(isNotNull(backupRun.location));
		return {
			files,
			archives: archives.map((a) => a.key!).filter(Boolean)
		};
	});
	if (typeof claimed === 'string') return claimed;

	// Step 2: erase the files, outside the database transaction because storage has none. Keys that cannot be erased fail loudly.
	if (!deps.storage && claimed.files.length)
		throw new Error(
			'This organisation has stored files but no file storage is configured to erase them'
		);
	if (!deps.backups && claimed.archives.length)
		throw new Error(
			'This organisation has backup archives but backup storage is not configured to erase them'
		);
	if (deps.storage) for (const key of claimed.files) await removeFile(deps.storage, key);
	if (deps.backups) for (const key of claimed.archives) await removeFile(deps.backups, key);

	// Step 3: delete the org row, guarded, and write the log row in the same transaction
	return withTenant(handle, { orgId }, async (tx) => {
		await tx.execute(sql`select id from org where id = ${orgId} for update`);
		const [row] = await tx
			.select({ name: org.name, slug: org.slug })
			.from(org)
			.where(and(eq(org.id, orgId), isNotNull(org.deletedAt), isNotNull(org.purgeStartedAt)));
		if (!row) return 'gone' as const;
		await tx.delete(org).where(and(eq(org.id, orgId), isNotNull(org.deletedAt)));
		// A device sign-in approved for this org has no foreign key, so it is cleared by hand
		await tx.delete(deviceCode).where(eq(deviceCode.approvedOrgId, orgId));
		await tx.insert(orgDeletionLog).values({
			orgId,
			orgName: row.name,
			orgSlug: row.slug,
			event: 'purged',
			actorUserId: null,
			actorLabel: 'Scheduled purge'
		});
		return 'purged' as const;
	});
}

/**
 * Erases one deleted project (AFB-20261129-1151), the way purgeOrg erases an org: claim it under a row lock, erase only this
 * project's stored files, then delete the row (every table below it cascades) and log it in the same transaction. Backup
 * archives are the org's and are never touched here. Safe to call again.
 */
export async function purgeProject(
	deps: { handle: DbHandle; storage: Storage | null },
	orgId: string,
	projectId: string,
	now = new Date()
): Promise<PurgeResult> {
	const { handle } = deps;
	const tenant = { orgId, projectId };
	// Step 1: claim the project and list its files
	const claimed = await withTenant(handle, tenant, async (tx) => {
		await seeDeletedProjects(tx);
		await tx.execute(sql`select id from project where id = ${projectId} for update`);
		const [row] = await tx
			.select({ deletedAt: project.deletedAt, purgeStartedAt: project.purgeStartedAt })
			.from(project)
			.where(and(eq(project.id, projectId), eq(project.orgId, orgId)));
		if (!row) return 'gone' as const;
		if (!row.deletedAt) return 'restored' as const;
		if (purgeAt(row.deletedAt) > now) return 'not-due' as const;
		if (!row.purgeStartedAt)
			await tx
				.update(project)
				.set({ purgeStartedAt: sql`now()` })
				.where(eq(project.id, projectId));
		return { files: await collectStoredFiles(tx, projectId) };
	});
	if (typeof claimed === 'string') return claimed;

	// Step 2: erase the files outside the transaction. Keys that cannot be erased fail loudly and the claim stays.
	if (!deps.storage && claimed.files.length)
		throw new Error(
			'This project has stored files but no file storage is configured to erase them'
		);
	if (deps.storage) for (const key of claimed.files) await removeFile(deps.storage, key);

	// Step 3: delete the project row, guarded, and write the log row in the same transaction
	return withTenant(handle, tenant, async (tx) => {
		await seeDeletedProjects(tx);
		await tx.execute(sql`select id from project where id = ${projectId} for update`);
		const [row] = await tx
			.select({ key: project.key, name: project.name })
			.from(project)
			.where(
				and(
					eq(project.id, projectId),
					eq(project.orgId, orgId),
					isNotNull(project.deletedAt),
					isNotNull(project.purgeStartedAt)
				)
			);
		if (!row) return 'gone' as const;
		await tx.delete(project).where(and(eq(project.id, projectId), isNotNull(project.deletedAt)));
		await tx.insert(projectDeletionLog).values({
			orgId,
			projectId,
			projectKey: row.key,
			projectName: row.name,
			event: 'purged',
			actorUserId: null,
			actorLabel: 'Scheduled purge'
		});
		return 'purged' as const;
	});
}
