// EVIDENCE VERBS (AFB-20261210-1221-b): ANNOTATED SCREENSHOTS OF FINDINGS, KEPT AS PLAN ATTACHMENTS OF KIND 'evidence'
// One verb set behind /api/v1, MCP and the bridge. The picture type is read from its bytes and the stored name and extension follow
// it, never what the caller says. Redaction boxes are burned into a PNG before it is stored (the unredacted bytes are never
// written), markers are stored as rows and drawn by the board over the picture. The caption and the marker text are written by
// an agent, so they are returned as data, and the event never carries them.

// IMPORTED TYPES
import type { z } from 'zod';
import type { EvidenceMark, EvidenceView } from '../../shared/evidence';
import type { Ctx } from './context';
// IMPORTED CONSTANTS
import {
	EVIDENCE_KIND,
	MAX_EVIDENCE_BYTES,
	MAX_EVIDENCE_PER_ITEM,
	evidenceMarkdown
} from '../../shared/evidence';
// IMPORTED DEP-MODULES
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
// IMPORTED MODULES
import { attachment, attachmentMark } from '../db/schema';
import { evidenceInput } from '../db/zod';
import { insertAttachmentTx, mayPrivateFiles } from './attachments';
import { OpError, idempotent, rateLimit, requireCap, run } from './context';
import { SCREEN_EXTENSIONS, imageHeight, imageWidth, sniffImageMime } from './imageType';
import { canSeeItem } from './items';
import { checkEvidenceSize, redactPng } from './redactPng';
import { findItem } from './resolve';

// -- FUNCTIONS -- //

/** Control characters out, line breaks kept, and the text trimmed. */
const plain = (s: string) =>
	// eslint-disable-next-line no-control-regex
	s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

/** What a page or a tool reads about one stored picture and its markers. */
function viewOf(
	row: typeof attachment.$inferSelect,
	marks: (typeof attachmentMark.$inferSelect)[]
): EvidenceView {
	const out: EvidenceMark[] = marks
		.filter((m) => m.attachmentId === row.id)
		.sort((a, b) => a.n - b.n)
		.map((m) => ({ n: m.n, kind: m.kind, x: m.x, y: m.y, w: m.w, h: m.h, text: m.text }));
	return {
		id: row.id,
		caption: row.caption,
		mime: row.mime,
		pixelWidth: row.pixelWidth ?? 0,
		pixelHeight: row.pixelHeight ?? 0,
		visibility: row.visibility,
		createdAt: row.createdAt.toISOString(),
		marks: out
	};
}

/**
 * Stores one evidence picture of a plan with its markers, in one transaction. The picture must be a PNG, JPEG or WebP of at most
 * 10 MB and 40 megapixels. Redaction boxes need a PNG and are burned in before anything is stored. Every box and marker must lie
 * fully inside the picture: one that does not is refused, never clamped.
 */
export async function addEvidence(ctx: Ctx, raw: z.input<typeof evidenceInput>, bytes: Uint8Array) {
	const input = evidenceInput.parse(raw);
	if (!bytes || bytes.byteLength === 0) throw new OpError('INVALID', 'The picture is empty.');
	if (bytes.byteLength > MAX_EVIDENCE_BYTES)
		throw new OpError('INVALID', `The picture is larger than ${MAX_EVIDENCE_BYTES / 1048576} MB.`);
	const mime = sniffImageMime(bytes);
	if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp')
		throw new OpError('INVALID', 'The picture must be a PNG, JPEG or WebP image.');
	const width = imageWidth(bytes, mime);
	const height = imageHeight(bytes, mime);
	if (width === null || height === null)
		throw new OpError('INVALID', 'The size of the picture cannot be read from its header.');
	// The size is read from the header and capped before anything is decoded
	checkEvidenceSize(width, height);
	const marks = input.marks ?? [];
	const boxes = input.redact ?? [];
	if (boxes.length > 0 && mime !== 'image/png')
		throw new OpError('INVALID', 'Redaction needs a PNG picture');
	for (const m of marks) {
		if (m.x + m.w > width || m.y + m.h > height)
			throw new OpError('INVALID', `Marker ${m.n} is outside the picture.`);
		// The text is stored cleaned, so a text of control characters only would be empty
		if (!plain(m.text)) throw new OpError('INVALID', `Marker ${m.n} needs some text.`);
	}
	if (!ctx.services?.storage)
		throw new OpError('INVALID', 'File storage is not configured on this server.');
	const caption = plain(input.caption);
	if (!caption) throw new OpError('INVALID', 'The picture needs a caption.');
	return run(ctx, (tx) =>
		idempotent(ctx, tx, async () => {
			const it = await findItem(tx, ctx, input.item, { lock: true });
			await requireCap(tx, ctx, 'write', it.projectId);
			await rateLimit(tx, ctx, 'write');
			const [{ n }] = await tx
				.select({ n: sql<number>`count(*)::int` })
				.from(attachment)
				.where(
					and(
						eq(attachment.itemId, it.id),
						eq(attachment.kind, EVIDENCE_KIND),
						sql`${attachment.deletedAt} is null`
					)
				);
			if (n >= MAX_EVIDENCE_PER_ITEM)
				throw new OpError(
					'CONFLICT',
					'This plan already has the most evidence pictures it can hold.'
				);
			// Burned in before the file is stored: only the redacted bytes ever reach storage
			const stored = boxes.length > 0 ? await redactPng(bytes, boxes) : bytes;
			// The name and the extension follow the type read from the bytes, never anything the caller sent
			const filename = `evidence-${randomUUID().slice(0, 8)}.${SCREEN_EXTENSIONS[mime]}`;
			const row = await insertAttachmentTx(tx, ctx, {
				item: it,
				visibility: input.visibility ?? 'private',
				caption,
				kind: EVIDENCE_KIND,
				filename,
				mime,
				bytes: stored,
				pixelWidth: width,
				pixelHeight: height,
				afterInsert: async (r) => {
					if (marks.length === 0) return;
					// The org and the project come from the picture row, never from the caller
					await tx.insert(attachmentMark).values(
						marks.map((m) => ({
							orgId: r.orgId,
							projectId: r.projectId,
							attachmentId: r.id,
							n: m.n,
							kind: m.kind,
							x: m.x,
							y: m.y,
							w: m.w,
							h: m.h,
							text: plain(m.text)
						}))
					);
				},
				// No caption and no marker text in the history: they are written by an agent
				event: {
					verb: 'evidence.create',
					after: (r) => ({
						filename: r.filename,
						size: r.size,
						visibility: r.visibility,
						marks: marks.length
					})
				}
			});
			const kept = await tx
				.select()
				.from(attachmentMark)
				.where(eq(attachmentMark.attachmentId, row.id));
			return {
				evidence: viewOf(row, kept),
				markdown: evidenceMarkdown(row.id, row.caption),
				redacted: boxes.length
			};
		})
	);
}

/** The evidence pictures of a plan the caller may see, oldest first, each with its markers. Caption and marker text are untrusted. */
export async function listEvidence(ctx: Ctx, itemRef: string): Promise<EvidenceView[]> {
	return run(ctx, async (tx) => {
		const it = await findItem(tx, ctx, itemRef);
		const { role } = await requireCap(tx, ctx, 'read', it.projectId);
		if (!canSeeItem(role, it, ctx.actor.userId))
			throw new OpError('NOT_FOUND', `No item named "${itemRef}".`);
		const rows = await tx
			.select()
			.from(attachment)
			.where(
				and(
					eq(attachment.itemId, it.id),
					eq(attachment.kind, EVIDENCE_KIND),
					sql`${attachment.pixelWidth} is not null`,
					sql`${attachment.pixelHeight} is not null`,
					sql`${attachment.deletedAt} is null`,
					mayPrivateFiles(role) ? undefined : eq(attachment.visibility, 'public')
				)
			)
			.orderBy(asc(attachment.createdAt), asc(attachment.id));
		if (rows.length === 0) return [];
		// The markers of every picture in one query, read after the plan's own visibility check
		const marks = await tx
			.select()
			.from(attachmentMark)
			.where(
				inArray(
					attachmentMark.attachmentId,
					rows.map((r) => r.id)
				)
			)
			.orderBy(asc(attachmentMark.attachmentId), asc(attachmentMark.n));
		return rows.map((r) => viewOf(r, marks));
	});
}
