// HOW MUCH OF A REQUEST BODY THE API READS, BY ENDPOINT: THE DECLARED SIZE IS CHECKED FIRST AND THE STREAM IS CUT AT THE LIMIT

// IMPORTED MODULES
import { NOTE_LIMITS } from '../../shared/notes';
import { MAX_MOCKUP_BYTES, MAX_SCREENSHOT_BYTES } from '../ops/mockups';
import { MAX_SCREEN_BYTES } from '../ops/screens';
import { MAX_REPORT_PAGES } from '../db/schema/reports';
import { MAX_REPORT_PAGE_BYTES, MAX_REPORT_PDF_BYTES } from '../ops/reports';
import { MAX_PROJECT_ASSET_BYTES } from '../ops/reportThemes';
import { MAX_BODY_BYTES } from './dispatch';

// -- CONSTANTS -- //

/**
 * A report spec is at most 200,000 characters of JSON (AFB-20261201-0048); a letter outside ASCII takes up to three bytes,
 * and the envelope and a theme to preview add a little, so a valid spec always fits and its refusal names its path.
 */
const REPORT_JSON_BYTES = 1024 * 1024;
/** A report theme is at most 16 KB of JSON; the envelope adds a little. */
const THEME_JSON_BYTES = 64 * 1024;
/** A JSON body of a mockup call (notes, a pin, settings) is text, never a file. */
const MOCKUP_JSON_BYTES = 1024 * 1024;
/** The body of a live editing call: base64 of a few updates of 256 KB. */
const LIVE_JSON_BYTES = 2 * 1024 * 1024;
/** The markers of one screenshot as JSON. */
export const SCREEN_MARKS_JSON_BYTES = 64 * 1024;
/** A little room over the file cap for the request's own framing. */
const SLACK = 64 * 1024;

// -- FUNCTIONS -- //

/** The most bytes this endpoint reads. Everything else keeps the general limit. */
export function bodyLimit(method: string, path: string): number {
	if (method === 'GET' || method === 'DELETE') return 0;
	// A note picture goes up as the raw body; the cap is the picture limit, read while it streams in
	if (/^\/orgs\/[^/]+\/projects\/[^/]+\/notes\/[^/]+\/files\/?$/.test(path) && method === 'POST')
		return NOTE_LIMITS.pictureBytes + SLACK;
	// Live editing calls are small JSON; a few updates of the largest size still fit
	if (/^\/orgs\/[^/]+\/projects\/[^/]+\/notes\/[^/]+\/live\//.test(path)) return LIVE_JSON_BYTES;
	if (/^\/orgs\/[^/]+\/mockups\/?$/.test(path) && method === 'POST')
		return MAX_MOCKUP_BYTES + SLACK;
	// A screenshot of a plan goes up as the raw PNG; the cap is read while it streams in (AFB-20261124-0926)
	if (/^\/orgs\/[^/]+\/screens\/?$/.test(path) && method === 'POST')
		return MAX_SCREEN_BYTES + SLACK;
	// The markers of a screenshot are a small list: 40 boxes of 200 characters fit many times over (AFB-20261128-1126)
	if (/^\/orgs\/[^/]+\/screens\/[^/]+\/marks\/?$/.test(path) && method === 'PUT')
		return SCREEN_MARKS_JSON_BYTES;
	// A built report is one JSON body: the PDF and a picture of each page as base64 text, and the spec (AFB-20261128-1144)
	if (/^\/orgs\/[^/]+\/report\/?$/.test(path) && method === 'PUT')
		return (
			Math.ceil((MAX_REPORT_PDF_BYTES + MAX_REPORT_PAGES * MAX_REPORT_PAGE_BYTES) * 1.4) +
			REPORT_JSON_BYTES +
			SLACK
		);
	// A PDF made elsewhere goes up as the raw body; the cap is the PDF limit, read while it streams in (AFB-20261201-0048)
	if (/^\/orgs\/[^/]+\/report\/attach\/?$/.test(path) && method === 'PUT')
		return MAX_REPORT_PDF_BYTES + SLACK;
	// A logo or a font file of a project's report theme goes up as the raw body (AFB-20261201-0048)
	if (/^\/orgs\/[^/]+\/projects\/[^/]+\/report-assets\/?$/.test(path) && method === 'POST')
		return MAX_PROJECT_ASSET_BYTES + SLACK;
	// A report theme is a small closed set of JSON
	if (/^\/orgs\/[^/]+\/projects\/[^/]+\/report-theme(\/restore|\/preview)?\/?$/.test(path))
		return THEME_JSON_BYTES;
	// The spec alone, when its HTML is asked for
	if (/^\/orgs\/[^/]+\/report\/html\/?$/.test(path) && method === 'POST') return REPORT_JSON_BYTES;
	// A bundle is JSON that holds the parts as strings, so escaping makes it a little bigger than the page it makes
	if (/^\/orgs\/[^/]+\/mockups\/bundle\/?$/.test(path) && method === 'POST')
		return MAX_MOCKUP_BYTES * 2 + SLACK;
	if (/^\/orgs\/[^/]+\/projects\/[^/]+\/mockup-kit\/?$/.test(path) && method === 'PUT')
		return MAX_MOCKUP_BYTES + SLACK;
	if (/^\/orgs\/[^/]+\/mockups\/[^/]+\/versions\/\d+\/screenshot\/?$/.test(path))
		return MAX_SCREENSHOT_BYTES + SLACK;
	// A render is a picture as base64 text and the rendered tree, in one JSON body
	if (/^\/orgs\/[^/]+\/mockups\/[^/]+\/versions\/\d+\/renders\/?$/.test(path) && method === 'PUT')
		return Math.ceil(MAX_SCREENSHOT_BYTES * 1.4) + MOCKUP_JSON_BYTES + SLACK;
	if (/^\/orgs\/[^/]+\/(mockups|mockup-pins|projects\/[^/]+\/mockup-)/.test(path))
		return MOCKUP_JSON_BYTES;
	return MAX_BODY_BYTES + 1;
}

/** Reads the body up to the limit. Null means it was larger, which is decided from the declared size or while reading. */
export async function readBodyCapped(request: Request, limit: number): Promise<Uint8Array | null> {
	const declared = Number(request.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > limit) return null;
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.byteLength;
	}
	return out;
}
