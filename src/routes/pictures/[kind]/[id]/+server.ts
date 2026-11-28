// IMPORTED DEP-TYPES
import type { RequestHandler } from './$types';
// IMPORTED DEP-MODULES
import { error } from '@sveltejs/kit';
// IMPORTED CONSTANTS
import { MAX_REPORT_PAGES } from '#lib/server/db/schema/reports.js';
// IMPORTED MODULES
import { getStorage } from '#lib/server/adapters/index.js';
import { getDb } from '#lib/server/db/index.js';
import { readProjectPicture, readUserPicture } from '#lib/server/ops/pictures.js';
import { readReportFile } from '#lib/server/ops/reports.js';
import { readScreenImage } from '#lib/server/ops/screens.js';
import { readProofImage } from '#lib/server/ops/testing.js';

// -- CONSTANTS -- //

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// -- FUNCTIONS -- //

/**
 * Serves one avatar or project logo to a signed in person who may see it. A wrong kind, an unknown id, a picture the
 * caller may not see and a missing picture all answer 404, so an id cannot be used to probe other organisations.
 */
export const GET: RequestHandler = async ({ params, url, locals, request }) => {
	if (!locals.user) error(401, 'Sign in first');
	const handle = await getDb();
	// A plan's screenshot (AFB-20261124-0926) or a test proof (AFB-20261127-0438): a picture read through the plan's own
	// visibility, with the isolating headers. A guest never sees a test proof
	if (params.kind === 'screen' || params.kind === 'test-proof') {
		const store = getStorage();
		if (!store || !UUID.test(params.id)) error(404, 'Not found');
		const shot =
			params.kind === 'screen'
				? await readScreenImage(handle, store, locals.user.id, params.id)
				: await readProofImage(handle, store, locals.user.id, params.id);
		if (!shot) error(404, 'Not found');
		const tag = `"${shot.checksum}"`;
		const shotHeaders = {
			etag: tag,
			// The type read from the bytes when it was stored (PNG, JPEG, WebP or AVIF; older rows are PNG)
			'content-type': shot.mime,
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'; img-src 'self' data:; sandbox",
			// Every request is checked again; the ETag makes an unchanged picture a cheap 304
			'cache-control': 'private, no-cache',
			vary: 'cookie'
		};
		if (request.headers.get('if-none-match') === tag)
			return new Response(null, { status: 304, headers: shotHeaders });
		return new Response(shot.bytes as BodyInit, { status: 200, headers: shotHeaders });
	}
	// A plan's report (AFB-20261128-1144): the picture of one page, or the PDF itself as a download. Both are read through the
	// plan's own visibility. The PDF was made from agent-written text, so it is never shown inline as a page of this site
	if (params.kind === 'report' || params.kind === 'report-pdf') {
		const store = getStorage();
		const page = params.kind === 'report' ? Number(url.searchParams.get('page')) : null;
		if (!store || !UUID.test(params.id)) error(404, 'Not found');
		if (page !== null && (!Number.isInteger(page) || page < 1 || page > MAX_REPORT_PAGES))
			error(404, 'Not found');
		const file = await readReportFile(handle, store, locals.user.id, params.id, page);
		if (!file) error(404, 'Not found');
		const tag = `"${file.checksum}"`;
		const fileHeaders: Record<string, string> = {
			etag: tag,
			'content-type': file.mime,
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'; img-src 'self' data:; sandbox",
			'cache-control': 'private, no-cache',
			vary: 'cookie'
		};
		if (page === null)
			fileHeaders['content-disposition'] = `attachment; filename="${file.filename}"`;
		if (request.headers.get('if-none-match') === tag)
			return new Response(null, { status: 304, headers: fileHeaders });
		return new Response(file.bytes as BodyInit, { status: 200, headers: fileHeaders });
	}
	let picture = null;
	if (params.kind === 'user' && /^[A-Za-z0-9_-]{1,64}$/.test(params.id))
		picture = await readUserPicture(handle, locals.user.id, params.id);
	else if (params.kind === 'project' && UUID.test(params.id))
		picture = await readProjectPicture(handle, locals.user.id, params.id);
	if (!picture) error(404, 'Not found');
	const etag = `"${picture.version}"`;
	// The address carries the version, so a changed picture is a new address and the old one can stay cached for good
	const headers = {
		etag,
		'content-type': picture.mime,
		'x-content-type-options': 'nosniff',
		'content-security-policy': "default-src 'none'; img-src 'self' data:; sandbox",
		'cache-control': url.searchParams.has('v')
			? 'private, max-age=31536000, immutable'
			: 'private, no-cache',
		vary: 'cookie'
	};
	if (request.headers.get('if-none-match') === etag)
		return new Response(null, { status: 304, headers });
	return new Response(picture.bytes as BodyInit, { status: 200, headers });
};
