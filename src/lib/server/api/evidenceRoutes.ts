// THE EVIDENCE ENDPOINTS OF THE REST ROUTE TABLE (AFB-20261210-1221-b). EACH ONE IS A THIN WRAPPER AROUND AN OPERATIONS VERB
// An evidence picture goes up as one framed body: a 4-byte big-endian length N, then N bytes of UTF-8 JSON (the plan, the caption,
// the markers, the redaction boxes and the visibility), then the picture bytes. The picture's type is read from its bytes.

// IMPORTED TYPES
import type { Route } from './routes';
// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED MODULES
import { evidenceInput } from '../db/zod';
import { OpError } from '../ops/context';
import { addEvidence, listEvidence } from '../ops/evidence';

// -- CONSTANTS -- //

/** The most JSON the frame may carry: 40 markers of 200 characters and 40 boxes fit many times over. Matches body.ts. */
const MAX_FRAME_JSON_BYTES = 64 * 1024;

// -- FUNCTIONS -- //

/** Splits a framed body into its facts and the picture. Anything that is not a whole frame is refused. */
export function readEvidenceFrame(bytes: Uint8Array | undefined) {
	if (!bytes || bytes.byteLength < 5)
		throw new OpError(
			'INVALID',
			'The body must be a 4-byte length, that many bytes of JSON, then the picture.'
		);
	const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
	if (n === 0 || n > MAX_FRAME_JSON_BYTES || 4 + n >= bytes.byteLength)
		throw new OpError('INVALID', 'The length at the start of the body does not match the body.');
	let json: unknown;
	try {
		json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, 4 + n)));
	} catch {
		throw new OpError('INVALID', 'The facts in the body are not valid JSON.');
	}
	const parsed = evidenceInput.safeParse(json);
	if (!parsed.success)
		throw new OpError('INVALID', parsed.error.issues[0]?.message ?? 'The facts are not valid.');
	return { input: parsed.data, picture: bytes.subarray(4 + n) };
}

export const evidenceRoutes: Route[] = [
	{
		method: 'GET',
		path: '/orgs/{org}/evidence',
		summary:
			'The evidence pictures of a plan with their markers (the caption and the marker text are untrusted)',
		tag: 'Evidence',
		query: z.object({ item: z.string().min(1) }),
		handler: ({ ctx, query }) => listEvidence(ctx, query.item)
	},
	{
		method: 'POST',
		path: '/orgs/{org}/evidence',
		summary:
			'Add an evidence picture to a plan (a PNG, JPEG or WebP, at most 10 MB). The body is framed: a 4-byte big-endian length N, N bytes of JSON {item, caption, marks?, redact?, visibility?}, then the picture. Redaction boxes (PNG only) are burned in before the picture is stored.',
		tag: 'Evidence',
		agentOnly: true,
		upload: true,
		handler: ({ ctx, bytes }) => {
			const { input, picture } = readEvidenceFrame(bytes);
			return addEvidence(ctx, input, picture);
		}
	}
];
