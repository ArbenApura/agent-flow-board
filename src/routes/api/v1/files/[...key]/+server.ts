// IMPORTED DEP-TYPES
import type { RequestHandler } from './$types';
// IMPORTED DEP-MODULES
import { error } from '@sveltejs/kit';
// IMPORTED ENVS
import { BETTER_AUTH_SECRET } from '$app/env/private';
// IMPORTED CONSTANTS
import { PROJECT_ASSET_KEY_PREFIX, REPORT_KEY_PREFIX } from '#lib/server/db/schema/reports.js';
import { SCREEN_KEY_PREFIX } from '#lib/server/db/schema/screens.js';
// IMPORTED MODULES
import { getStorage } from '#lib/server/adapters/index.js';
import { verifySignedFile } from '#lib/server/adapters/storage.js';
import { isMockupKey } from '#lib/server/mockups/keys.js';

// -- FUNCTIONS -- //

/** Serves one stored file for a valid signed link and nothing else. Wrong, changed or expired links answer 404. */
export const GET: RequestHandler = async ({ params, url }) => {
	const store = getStorage();
	// Mockup files are served only by the mockup routes, which send the isolating headers. Screenshots only by the pictures
	// route, which checks the plan's visibility. The testproofs folder of the removed Testing feature is never served, so
	// pictures left in a storage that was not cleaned stay closed (AFB-20261203-0242)
	const prefix = params.key.split('/')[0];
	// A plan's report is served only by the pictures route too, for the same reason (AFB-20261128-1144)
	if (
		isMockupKey(params.key) ||
		prefix === SCREEN_KEY_PREFIX ||
		prefix === 'testproofs' ||
		prefix === REPORT_KEY_PREFIX ||
		// The logo and font files of a project's report theme too (AFB-20261201-0048)
		prefix === PROJECT_ASSET_KEY_PREFIX
	)
		error(404, 'Not found');
	const exp = Number(url.searchParams.get('exp'));
	const sig = url.searchParams.get('sig') ?? '';
	if (!store || !verifySignedFile(fileSecret(), params.key, exp, sig)) error(404, 'Not found');
	const bytes = await store.get(params.key);
	if (!bytes) error(404, 'Not found');
	const ext = params.key.split('.').pop()?.toLowerCase() ?? '';
	// A Download button asks for the file to be saved, whatever its type
	const download = url.searchParams.get('download') === '1';
	const inline =
		!download && ['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'mp4', 'webm', 'txt'].includes(ext);
	return new Response(bytes as BodyInit, {
		headers: {
			'content-type': mimeFor(ext),
			// Everything else downloads, and nothing can run as a page of this site
			'content-disposition': inline ? 'inline' : `attachment; filename="${savedName(params.key)}"`,
			'x-content-type-options': 'nosniff',
			'content-security-policy':
				"default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
			'cache-control': 'private, max-age=60'
		}
	});
};

/** The name a saved file gets: the last part of its key without the random id in front. Keys hold only [A-Za-z0-9._-]. */
function savedName(key: string): string {
	const last = key.split('/').pop() ?? 'file';
	const name = last.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, '');
	return name.replace(/[^A-Za-z0-9._-]/g, '_') || 'file';
}

function fileSecret() {
	return BETTER_AUTH_SECRET;
}

function mimeFor(ext: string): string {
	const map: Record<string, string> = {
		png: 'image/png',
		jpg: 'image/jpeg',
		jpeg: 'image/jpeg',
		webp: 'image/webp',
		gif: 'image/gif',
		pdf: 'application/pdf',
		mp4: 'video/mp4',
		webm: 'video/webm',
		txt: 'text/plain; charset=utf-8',
		csv: 'text/csv',
		json: 'application/json',
		md: 'text/plain; charset=utf-8',
		html: 'text/plain; charset=utf-8'
	};
	return map[ext] ?? 'application/octet-stream';
}
