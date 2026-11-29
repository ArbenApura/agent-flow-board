// THE APP'S BACKGROUND JOB RUNNER STARTED ONCE WHEN THE SERVER STARTS.

// IMPORTED TYPES
import type { JobRunner } from '../adapters/jobs';
// IMPORTED ENVS
import { BACKUP_KEY, DATABASE_OWNER_URL, DATABASE_URL } from '$app/env/private';
// IMPORTED MODULES
import { pgBossJobs } from '../adapters/jobs';
import { getStorage } from '../adapters/index';
import { backupStorage, registerBackups } from '../backup/index';
import { NIL_ORG } from '../backup/run';
import { getDb } from '../db/index';
import {
	ORG_PURGE_JOB,
	ORG_PURGE_SWEEP_JOB,
	PROJECT_PURGE_JOB,
	dueOrgPurges,
	dueProjectPurges,
	purgeOrg,
	purgeProject
} from '../orgs/purge';

// -- STATES -- //

let runner: Promise<JobRunner> | null = null;
/** Set when a shutdown began, so the workers are never started after it. */
let stopping = false;

// -- FUNCTIONS -- //

/**
 * Erases the orgs an owner deleted once the grace period is over. An hourly sweep lists the due orgs and queues one purge
 * job for each; the purge job carries its own org id and may touch a deleted org (`allowLocked`). Nothing is erased
 * unless the sweep finds an org past its date.
 */
function registerOrgPurge(jobs: JobRunner, handle: Awaited<ReturnType<typeof getDb>>) {
	jobs.register(ORG_PURGE_SWEEP_JOB, async () => {
		for (const orgId of await dueOrgPurges(handle))
			await jobs.enqueue(ORG_PURGE_JOB, { orgId, allowLocked: true });
		// Deleted projects of live orgs (AFB-20261129-1151): each job carries its org and project ids
		for (const { orgId, projectId } of await dueProjectPurges(handle))
			await jobs.enqueue(PROJECT_PURGE_JOB, { orgId, projectId });
	});
	jobs.register(PROJECT_PURGE_JOB, async (job) => {
		const result = await purgeProject(
			{ handle, storage: getStorage() },
			job.payload.orgId,
			job.payload.projectId!
		);
		if (result === 'purged') console.info(`Project ${job.payload.projectId} was erased.`);
	});
	jobs.register(ORG_PURGE_JOB, async (job) => {
		const result = await purgeOrg(
			{ handle, storage: getStorage(), backups: BACKUP_KEY ? backupStorage() : null },
			job.payload.orgId
		);
		if (result === 'purged') console.info(`Organisation ${job.payload.orgId} was erased.`);
	});
	return () => jobs.schedule(ORG_PURGE_SWEEP_JOB, '15 * * * *', { orgId: NIL_ORG });
}

async function open(): Promise<JobRunner> {
	const handle = await getDb();
	// pg-boss makes its own tables, so it connects as the owner when there is one
	const jobs = await pgBossJobs(handle, (DATABASE_OWNER_URL ?? DATABASE_URL)!);
	const scheduleBackups = await registerBackups(jobs);
	const scheduleOrgPurge = registerOrgPurge(jobs, handle);
	await jobs.start();
	await scheduleBackups?.();
	await scheduleOrgPurge();
	return jobs;
}

/** The runner, started on first use. */
export function getJobs(): Promise<JobRunner> {
	// A shutdown that began before the workers ever started must not be followed by workers that pick up jobs just before the exit
	if (!runner && stopping) return Promise.reject(new Error('The server is shutting down'));
	runner ??= open();
	return runner;
}

/**
 * Stops taking jobs and waits for the running ones (a backup, a purge) to finish, up to `timeoutMs`. Does nothing when the
 * runner never started, so a shutdown never starts workers just to stop them.
 */
export async function stopJobs(timeoutMs: number): Promise<void> {
	stopping = true;
	if (!runner) return;
	const jobs = await runner.catch(() => null);
	await jobs?.stop(timeoutMs);
}
