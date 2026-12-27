// THE OUTSIDE SERVICES A REQUEST OR A PAGE LOAD HANDS TO THE OPERATIONS LAYER, BUILT FROM THE ENVIRONMENT

// IMPORTED TYPES
import type { Ctx } from './ops/context';
// IMPORTED ENVS
import {
	AFB_BASE_URL,
	AFB_BRIDGE_CHECK,
	BACKUP_KEY,
	BETTER_AUTH_SECRET,
	MOCKUP_ORIGIN
} from '$app/env/private';
// IMPORTED MODULES
import { getStorage } from './adapters/index';
import { getMailer, googleEnv, resetAuth } from './auth/index';
import { backupStorage } from './backup/index';
import { getJobs } from './jobs/index';
import { latestBridgeReader } from './setup/latestBridge';

// -- STATES -- //

/** One reader for the process, so npm is asked once a day however many requests come in. */
const latestBridge = AFB_BRIDGE_CHECK ? latestBridgeReader() : () => null;

// -- FUNCTIONS -- //

/** File storage, the public address, mail and the job runner. */
export async function appServices(): Promise<NonNullable<Ctx['services']>> {
	// Any request warms it, so the first conversation after a deploy already has an answer
	latestBridge();
	return {
		storage: getStorage(),
		baseUrl: AFB_BASE_URL,
		mailer: getMailer(),
		jobs: await getJobs(),
		backups: Boolean(BACKUP_KEY),
		backupStorage: BACKUP_KEY ? backupStorage() : undefined,
		mockupSecret: BETTER_AUTH_SECRET,
		mockupOrigin: MOCKUP_ORIGIN,
		authSecret: BETTER_AUTH_SECRET,
		googleEnv: googleEnv(),
		onAuthMethodsChanged: resetAuth,
		latestBridge
	};
}
